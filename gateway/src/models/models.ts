import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export type ModelProvider = 'openai' | 'anthropic' | 'deepseek' | 'ollama'
export type ModelProtocol = 'responses' | 'chat' | 'messages'
export type DeepSeekProtocol = 'messages' | 'responses'
export type ModelReasoningEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh'
export type ModelEffortPreset = 'none' | 'off-low-high' | 'low-high' | 'off-high' | 'low-xhigh' | 'off-xhigh'

export interface StoredModel {
  id: string
  providerId?: string
  name: string
  provider: ModelProvider
  model: string
  baseUrl: string
  protocol?: ModelProtocol
  effortPreset?: ModelEffortPreset
  defaultEffort?: ModelReasoningEffort
  apiKey?: string
  updatedAt: number
}

export interface PublicModel {
  id: string
  providerId?: string
  name: string
  provider: ModelProvider
  model: string
  baseUrl: string
  protocol?: ModelProtocol
  effortPreset?: ModelEffortPreset
  defaultEffort?: ModelReasoningEffort
  hasApiKey: boolean
  apiKeyHint?: string
  isDefault: boolean
  updatedAt: number
}

export interface ProbeResult {
  id?: string
  ok: boolean
  status: number
  latencyMs: number
  endpoint: string
  message: string
  errorLog?: string
  models?: string[]
}

interface StoreFile {
  defaultModelId?: string
  models: StoredModel[]
}

const PROVIDERS = new Set<ModelProvider>(['openai', 'anthropic', 'deepseek', 'ollama'])
const DEEPSEEK_PROTOCOLS = new Set<ModelProtocol>(['messages', 'responses', 'chat'])
const OPENAI_PROTOCOLS = new Set<ModelProtocol>(['responses', 'chat'])
const EFFORT_LEVELS = new Set<ModelReasoningEffort>(['off', 'minimal', 'low', 'medium', 'high', 'xhigh'])
const EFFORT_PRESETS = new Set<ModelEffortPreset>(['none', 'off-low-high', 'low-high', 'off-high', 'low-xhigh', 'off-xhigh'])
const DEFAULT_BASE_URL: Record<ModelProvider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  deepseek: 'https://api.deepseek.com/anthropic',
  ollama: 'http://127.0.0.1:11434',
}

function redactSecret(text: string, secret?: string): string {
  if (!secret || secret.length < 4) return text
  return text.split(secret).join('[REDACTED]')
}

function extractDiscoveredModels(provider: ModelProvider, bodyText: string): string[] {
  try {
    const parsed = JSON.parse(bodyText) as Record<string, unknown>
    const out: string[] = []
    const seen = new Set<string>()
    const add = (candidate: unknown) => {
      if (typeof candidate !== 'string') return
      const trimmed = candidate.trim()
      if (!trimmed || trimmed.length > 160 || /[\s\0]/.test(trimmed) || trimmed.startsWith('-') || seen.has(trimmed)) return
      seen.add(trimmed)
      out.push(trimmed)
    }
    if (provider === 'ollama' && Array.isArray(parsed.models)) {
      for (const item of parsed.models) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          add(rec.name ?? rec.model)
        }
      }
    } else {
      const list = Array.isArray(parsed.data) ? parsed.data : Array.isArray(parsed.models) ? parsed.models : []
      for (const item of list) {
        if (typeof item === 'string') add(item)
        else if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          add(rec.id ?? rec.name ?? rec.model)
        }
      }
    }
    return out.slice(0, 200)
  } catch {
    return []
  }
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
  const allowedKeys = new Set([
    'providerId',
    'name',
    'provider',
    'model',
    'baseUrl',
    'protocol',
    'effortPreset',
    'defaultEffort',
    'apiKey',
    'clearApiKey',
    'setDefault',
  ])
  if (Object.keys(data).some((k) => !allowedKeys.has(k))) throw new BadRequestException('包含不支持的模型配置字段。')

  let providerId: string | undefined
  if (data.providerId !== undefined && data.providerId !== '') {
    if (typeof data.providerId !== 'string') throw new BadRequestException('Provider ID 格式无效。')
    const slug = data.providerId.trim().toLowerCase()
    if (slug && !/^[a-z][a-z0-9_-]{0,47}$/.test(slug)) {
      throw new BadRequestException('Provider ID 须以小写字母开头，仅含小写字母、数字、- 或 _。')
    }
    providerId = slug || undefined
  }

  const name = typeof data.name === 'string' ? data.name.trim() : ''
  if (!name || name.length > 80 || /[\r\n\0]/.test(name)) throw new BadRequestException('模型显示名称必须为 1 至 80 字。')

  const provider = data.provider as ModelProvider
  if (!PROVIDERS.has(provider)) throw new BadRequestException('模型服务商仅支持 openai、anthropic、deepseek 或 ollama。')

  const model = typeof data.model === 'string' ? data.model.trim() : ''
  if (!model || model.length > 160 || /[\s\0]/.test(model) || model.startsWith('-')) {
    throw new BadRequestException('模型 ID 不能为空，不能包含空白或以 - 开头。')
  }

  const baseUrl = validateUrl(data.baseUrl, provider)

  let protocol: ModelProtocol | undefined
  if (provider === 'deepseek') {
    const p = (data.protocol === undefined || data.protocol === '' ? 'messages' : data.protocol) as ModelProtocol
    if (!DEEPSEEK_PROTOCOLS.has(p)) throw new BadRequestException('DeepSeek 协议仅支持 messages、responses 或 chat。')
    protocol = p
  } else if (provider === 'openai' && data.protocol !== undefined && data.protocol !== '') {
    const p = data.protocol as ModelProtocol
    if (!OPENAI_PROTOCOLS.has(p)) throw new BadRequestException('OpenAI 协议仅支持 responses 或 chat。')
    protocol = p
  } else if (provider === 'anthropic' && data.protocol !== undefined && data.protocol !== '') {
    if (data.protocol !== 'messages') throw new BadRequestException('Anthropic 协议仅支持 messages。')
    protocol = 'messages'
  }

  let effortPreset: ModelEffortPreset | undefined
  if (data.effortPreset !== undefined && data.effortPreset !== '') {
    if (typeof data.effortPreset !== 'string' || !EFFORT_PRESETS.has(data.effortPreset as ModelEffortPreset)) {
      throw new BadRequestException('思考强度档位预设无效。')
    }
    effortPreset = data.effortPreset as ModelEffortPreset
  }

  let defaultEffort: ModelReasoningEffort | undefined
  if (data.defaultEffort !== undefined && data.defaultEffort !== '') {
    if (typeof data.defaultEffort !== 'string' || !EFFORT_LEVELS.has(data.defaultEffort as ModelReasoningEffort)) {
      throw new BadRequestException('默认思考强度值无效。')
    }
    defaultEffort = data.defaultEffort as ModelReasoningEffort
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
  return { providerId, name, provider, model, baseUrl, protocol, effortPreset, defaultEffort, apiKey, setDefault }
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
      ...(item.providerId && { providerId: item.providerId }),
      name: item.name,
      provider: item.provider,
      model: item.model,
      baseUrl: item.baseUrl,
      ...(item.protocol && { protocol: item.protocol }),
      ...(item.effortPreset && { effortPreset: item.effortPreset }),
      ...(item.defaultEffort && { defaultEffort: item.defaultEffort }),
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
      ...(parsed.providerId && { providerId: parsed.providerId }),
      name: parsed.name,
      provider: parsed.provider,
      model: parsed.model,
      baseUrl: parsed.baseUrl,
      ...(parsed.protocol && { protocol: parsed.protocol }),
      ...(parsed.effortPreset && { effortPreset: parsed.effortPreset }),
      ...(parsed.defaultEffort && { defaultEffort: parsed.defaultEffort }),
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
      ...(parsed.providerId && { providerId: parsed.providerId }),
      name: parsed.name,
      provider: parsed.provider,
      model: parsed.model,
      baseUrl: parsed.baseUrl,
      ...(parsed.protocol && { protocol: parsed.protocol }),
      ...(parsed.effortPreset && { effortPreset: parsed.effortPreset }),
      ...(parsed.defaultEffort && { defaultEffort: parsed.defaultEffort }),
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

  private async runProbe(opts: {
    id?: string
    provider: ModelProvider
    protocol?: ModelProtocol
    baseUrl: string
    apiKey?: string
  }): Promise<ProbeResult> {
    const base = opts.baseUrl.replace(/\/+$/, '')
    const candidates: string[] = []
    if (opts.provider === 'ollama') {
      candidates.push(`${base}/api/tags`)
    } else {
      const primary = `${base.endsWith('/v1') ? base : `${base}/v1`}/models`
      candidates.push(primary)
      if (opts.provider === 'deepseek' && /\/anthropic$/i.test(base)) {
        candidates.push(`${base.replace(/\/anthropic$/i, '')}/v1/models`)
      }
    }

    const headers: Record<string, string> = { Accept: 'application/json' }
    if (opts.apiKey && opts.provider !== 'ollama') {
      headers.Authorization = `Bearer ${opts.apiKey}`
      if (opts.provider === 'anthropic' || (opts.provider === 'deepseek' && opts.protocol !== 'responses' && opts.protocol !== 'chat')) {
        headers['x-api-key'] = opts.apiKey
        headers['anthropic-version'] = '2023-06-01'
      }
    }

    let lastResult: ProbeResult | undefined
    for (let idx = 0; idx < candidates.length; idx++) {
      const endpoint = candidates[idx]
      const started = performance.now()
      try {
        const response = await fetch(endpoint, {
          method: 'GET',
          headers,
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        })
        const latencyMs = Math.max(1, Math.round(performance.now() - started))
        const st = response.status
        const rawBody = await response.text().catch(() => '')
        if (st >= 200 && st < 300) {
          const models = extractDiscoveredModels(opts.provider, rawBody)
          return {
            ...(opts.id && { id: opts.id }),
            ok: true,
            status: st,
            latencyMs,
            endpoint,
            message: models.length > 0 ? `连接正常 · 发现 ${models.length} 个模型` : '连接正常',
            ...(models.length > 0 && { models }),
          }
        }
        if (st === 404 && idx < candidates.length - 1) continue

        const bodyExcerpt = redactSecret(rawBody.trim().slice(0, 2000), opts.apiKey)
        const statusLine = `${st}${response.statusText ? ` ${response.statusText}` : ''}`
        const errorLog = [
          `Request: GET ${endpoint}`,
          `Status: HTTP ${statusLine} (${latencyMs}ms)`,
          ...(bodyExcerpt ? ['', 'Response Body:', bodyExcerpt] : []),
        ].join('\n')
        const message =
          st === 401 || st === 403
            ? `鉴权失败（HTTP ${st}）`
            : st === 404
              ? `接口未找到（HTTP 404）`
              : `请求失败（HTTP ${st}）`
        lastResult = {
          ...(opts.id && { id: opts.id }),
          ok: false,
          status: st,
          latencyMs,
          endpoint,
          message,
          errorLog,
        }
        return lastResult
      } catch (err) {
        const latencyMs = Math.max(1, Math.round(performance.now() - started))
        const errorObj = err as { name?: string; message?: string; cause?: { code?: string; message?: string } }
        const causeParts = [errorObj?.cause?.code, errorObj?.cause?.message].filter(Boolean).join(' ')
        const rawMsg = redactSecret(errorObj?.message || String(err), opts.apiKey)
        const errorLog = [
          `Request: GET ${endpoint}`,
          `Error: ${errorObj?.name || 'Error'}: ${rawMsg} (${latencyMs}ms)`,
          ...(causeParts ? [`Cause: ${redactSecret(causeParts, opts.apiKey)}`] : []),
        ].join('\n')
        const isTimeout = errorObj?.name === 'TimeoutError' || /timeout/i.test(rawMsg)
        lastResult = {
          ...(opts.id && { id: opts.id }),
          ok: false,
          status: 0,
          latencyMs,
          endpoint,
          message: isTimeout ? `请求超时（${latencyMs}ms）` : '无法连接目标地址',
          errorLog,
        }
        return lastResult
      }
    }
    return (
      lastResult ?? {
        ...(opts.id && { id: opts.id }),
        ok: false,
        status: 0,
        latencyMs: 1,
        endpoint: candidates[0] ?? base,
        message: '测速未执行',
      }
    )
  }

  async probe(raw: unknown): Promise<ProbeResult> {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new BadRequestException('测速参数无效。')
    const data = raw as Record<string, unknown>
    const allowedKeys = new Set(['id', 'provider', 'protocol', 'baseUrl', 'apiKey'])
    if (Object.keys(data).some((k) => !allowedKeys.has(k))) throw new BadRequestException('包含不支持的测速字段。')

    const existing = typeof data.id === 'string' && data.id ? this.items.get(data.id) : undefined
    const provider = (data.provider ?? existing?.provider) as ModelProvider
    if (!PROVIDERS.has(provider)) throw new BadRequestException('模型服务商仅支持 openai、anthropic、deepseek 或 ollama。')
    const baseUrl = validateUrl(data.baseUrl ?? existing?.baseUrl, provider)
    const protocol = typeof data.protocol === 'string' && data.protocol ? (data.protocol as ModelProtocol) : existing?.protocol
    let apiKey = existing?.apiKey
    if (typeof data.apiKey === 'string' && data.apiKey.trim()) {
      const trimmed = data.apiKey.trim()
      if (trimmed.length > 512 || /[\r\n\0]/.test(trimmed)) throw new BadRequestException('API Key 格式无效。')
      apiKey = trimmed
    }
    if (provider === 'ollama') apiKey = undefined
    return this.runProbe({ id: existing?.id, provider, protocol, baseUrl, apiKey })
  }

  async ping(id: string): Promise<ProbeResult> {
    const existing = this.items.get(id)
    if (!existing) throw new NotFoundException('找不到这个模型配置。')
    return this.runProbe({
      id,
      provider: existing.provider,
      protocol: existing.protocol,
      baseUrl: existing.baseUrl,
      apiKey: existing.apiKey,
    })
  }
}
