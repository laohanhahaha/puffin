import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export type ModelProvider = 'openai' | 'anthropic' | 'deepseek' | 'ollama'
export type DeepSeekProtocol = 'messages' | 'responses'

export interface StoredModel {
  id: string
  name: string
  provider: ModelProvider
  model: string
  baseUrl: string
  protocol?: DeepSeekProtocol
  apiKey?: string
  updatedAt: number
}

export interface PublicModel {
  id: string
  name: string
  provider: ModelProvider
  model: string
  baseUrl: string
  protocol?: DeepSeekProtocol
  hasApiKey: boolean
  apiKeyHint?: string
  isDefault: boolean
  updatedAt: number
}

interface StoreFile {
  defaultModelId?: string
  models: StoredModel[]
}

const PROVIDERS = new Set<ModelProvider>(['openai', 'anthropic', 'deepseek', 'ollama'])
const PROTOCOLS = new Set<DeepSeekProtocol>(['messages', 'responses'])
const DEFAULT_BASE_URL: Record<ModelProvider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  deepseek: 'https://api.deepseek.com/anthropic',
  ollama: 'http://127.0.0.1:11434',
}

function system32(name: string) {
  const root = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
  return join(root, 'System32', name)
}

function maskKey(key?: string) {
  if (!key) return undefined
  if (key.length <= 8) return '****'
  return `****${key.slice(-4)}`
}

function validateUrl(raw: unknown, provider: ModelProvider) {
  const text = typeof raw === 'string' ? raw.trim() : ''
  const candidate = text || DEFAULT_BASE_URL[provider]
  if (/[\r\n\0]/.test(candidate) || candidate.length > 512) throw new BadRequestException('接口地址格式无效。')
  let parsed: URL
  try {
    parsed = new URL(candidate)
  } catch {
    throw new BadRequestException('接口地址必须是合法的 http:// 或 https:// URL。')
  }
  if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password) {
    throw new BadRequestException('接口地址仅支持不含账号密码的 http:// 或 https:// 地址。')
  }
  return candidate.replace(/\/+$/, '')
}

function parseInput(raw: unknown, existing?: StoredModel) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('模型配置格式无效。')
  const data = raw as Record<string, unknown>
  const allowedKeys = new Set(['name', 'provider', 'model', 'baseUrl', 'protocol', 'apiKey', 'clearApiKey', 'setDefault'])
  if (Object.keys(data).some((k) => !allowedKeys.has(k))) throw new BadRequestException('包含不支持的模型配置字段。')

  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name || name.length > 80 || /[\r\n\0]/.test(name)) throw new BadRequestException('模型显示名称必须为 1 至 80 字。')

  const provider = data.provider as ModelProvider
  if (!PROVIDERS.has(provider)) throw new BadRequestException('模型服务商仅支持 openai、anthropic、deepseek 或 ollama。')

  const model = typeof data.model === 'string' ? data.model.trim() : ''
  if (!model || model.length > 160 || /[\s\0]/.test(model) || model.startsWith('-')) {
    throw new BadRequestException('模型 ID 不能为空，不能包含空白或以 - 开头。')
  }

  const baseUrl = validateUrl(data.baseUrl, provider)

  let protocol: DeepSeekProtocol | undefined
  if (provider === 'deepseek') {
    const p = (data.protocol === undefined || data.protocol === '' ? 'messages' : data.protocol) as DeepSeekProtocol
    if (!PROTOCOLS.has(p)) throw new BadRequestException('DeepSeek 协议仅支持 messages 或 responses。')
    protocol = p
  }

  let apiKey = existing?.apiKey
  if (data.clearApiKey === true) {
    apiKey = undefined
  } else if (data.apiKey !== undefined) {
    if (typeof data.apiKey !== 'string') throw new BadRequestException('API Key 格式无效。')
    const trimmed = data.apiKey.trim()
    if (trimmed) {
      if (trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) throw new BadRequestException('API Key 不能包含换行或超过 512 字符。')
      apiKey = trimmed
    }
  }
  if (provider === 'ollama') apiKey = undefined

  const setDefault = data.setDefault === true
  return { name, provider, model, baseUrl, protocol, apiKey, setDefault }
}

@Injectable()
export class Models {
  private readonly path = resolve(process.env.PUFFIN_HOME || join(homedir(), '.puffin'), 'gateway/models.json')
  private defaultModelId?: string
  private readonly items = new Map<string, StoredModel>()

  constructor() {
    this.load()
  }

  private load() {
    if (!existsSync(this.path)) return
    try {
      const parsed = JSON.parse(readFileSync(this.path, 'utf8')) as Partial<StoreFile>
      if (Array.isArray(parsed.models)) {
        for (const item of parsed.models) {
          if (item && typeof item.id === 'string' && typeof item.name === 'string' && PROVIDERS.has(item.provider) && typeof item.model === 'string' && typeof item.baseUrl === 'string') {
            this.items.set(item.id, item)
          }
        }
      }
      if (typeof parsed.defaultModelId === 'string' && this.items.has(parsed.defaultModelId)) {
        this.defaultModelId = parsed.defaultModelId
      }
    } catch {
      // Ignore corrupt file; user can save fresh model settings.
    }
  }

  private save() {
    const dir = dirname(this.path)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    const probe = spawnSync('git', ['-C', dir, 'rev-parse', '--git-dir'], {
      windowsHide: true,
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    })
    if (probe.status !== 128 || !probe.stderr?.includes('not a git repository')) {
      throw new Error('模型配置目录必须位于 Git 仓库外。')
    }
    const payload: StoreFile = {
      ...(this.defaultModelId && { defaultModelId: this.defaultModelId }),
      models: [...this.items.values()],
    }
    const tmp = `${this.path}.${randomUUID()}`
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      try {
        if (process.platform === 'win32') {
          const opts = { windowsHide: true, encoding: 'utf8' as const }
          const sid = execFileSync(system32('whoami.exe'), ['/user', '/fo', 'csv', '/nh'], opts).match(/S-1-[\d-]+/)?.[0]
          if (!sid) throw new Error('无法设置模型配置文件 ACL。')
          execFileSync(system32('icacls.exe'), [tmp, '/inheritance:r', '/grant:r', `*${sid}:F`], opts)
        }
        writeFileSync(fd, JSON.stringify(payload, null, 2), 'utf8')
      } finally {
        closeSync(fd)
      }
      renameSync(tmp, this.path)
    } finally {
      rmSync(tmp, { force: true })
    }
  }

  private toPublic(item: StoredModel): PublicModel {
    return {
      id: item.id,
      name: item.name,
      provider: item.provider,
      model: item.model,
      baseUrl: item.baseUrl,
      ...(item.protocol && { protocol: item.protocol }),
      hasApiKey: Boolean(item.apiKey),
      ...(item.apiKey && { apiKeyHint: maskKey(item.apiKey) }),
      isDefault: this.defaultModelId === item.id,
      updatedAt: item.updatedAt,
    }
  }

  list() {
    const models = [...this.items.values()].map((item) => this.toPublic(item))
    return { ...(this.defaultModelId && { defaultModelId: this.defaultModelId }), models }
  }

  defaultPublic() {
    if (!this.defaultModelId) return undefined
    const item = this.items.get(this.defaultModelId)
    return item ? this.toPublic(item) : undefined
  }

  resolve(id?: string): StoredModel | undefined {
    if (id !== undefined) {
      if (typeof id !== 'string' || !this.items.has(id)) throw new BadRequestException('找不到指定的模型配置。')
      return this.items.get(id)
    }
    return this.defaultModelId ? this.items.get(this.defaultModelId) : undefined
  }

  create(raw: unknown) {
    if (this.items.size >= 50) throw new BadRequestException('最多支持配置 50 个模型。')
    const parsed = parseInput(raw)
    const id = `mdl_${randomUUID().slice(0, 8)}`
    const stored: StoredModel = {
      id,
      name: parsed.name,
      provider: parsed.provider,
      model: parsed.model,
      baseUrl: parsed.baseUrl,
      ...(parsed.protocol && { protocol: parsed.protocol }),
      ...(parsed.apiKey && { apiKey: parsed.apiKey }),
      updatedAt: Date.now(),
    }
    this.items.set(id, stored)
    if (parsed.setDefault) this.defaultModelId = id
    this.save()
    return { id, ...this.list() }
  }

  update(id: string, raw: unknown) {
    const existing = this.items.get(id)
    if (!existing) throw new NotFoundException('找不到这个模型配置。')
    const parsed = parseInput(raw, existing)
    const updated: StoredModel = {
      id,
      name: parsed.name,
      provider: parsed.provider,
      model: parsed.model,
      baseUrl: parsed.baseUrl,
      ...(parsed.protocol && { protocol: parsed.protocol }),
      ...(parsed.apiKey && { apiKey: parsed.apiKey }),
      updatedAt: Date.now(),
    }
    this.items.set(id, updated)
    if (parsed.setDefault) this.defaultModelId = id
    this.save()
    return this.list()
  }

  remove(id: string) {
    if (!this.items.has(id)) throw new NotFoundException('找不到这个模型配置。')
    this.items.delete(id)
    if (this.defaultModelId === id) this.defaultModelId = undefined
    this.save()
    return this.list()
  }

  setDefault(raw: unknown) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('请求格式无效。')
    const id = (raw as Record<string, unknown>).id
    if (id === null || id === '' || id === undefined) {
      this.defaultModelId = undefined
      this.save()
      return this.list()
    }
    if (typeof id !== 'string' || !this.items.has(id)) throw new NotFoundException('找不到这个模型配置。')
    this.defaultModelId = id
    this.save()
    return this.list()
  }
}
