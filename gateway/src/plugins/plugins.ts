import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common'
import { spawnFileSyncCompat } from './exec-helper.js'
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { Projects } from '../project/projects.js'
import { isWithinDirectory } from '../run/open-local.js'
import { Runner } from '../run/runner.js'

const PLUGIN_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/

export interface PluginCommandSummary {
  name: string
  description: string
  plugin: string
  template: string
}

export interface PluginItem {
  name: string
  version: string
  description: string
  author: string
  entry: string
  tags: string[]
  config: Record<string, unknown>
  source: 'user' | 'repo'
  directory: string
  loaded: boolean
  enabled: boolean
  trusted: boolean
  error: string
  tools: string[]
  hooks: string[]
  commands: string[]
  manifestJson: string
  code: string
}

export interface PluginTemplateItem {
  id: string
  name: string
  version: string
  description: string
  author: string
  tags: string[]
  installed: boolean
  manifestJson: string
  code: string
}

export interface PluginsSnapshot {
  homeDir: string
  repoId?: string
  plugins: PluginItem[]
  commands: PluginCommandSummary[]
  templates: PluginTemplateItem[]
  notices: { plugin?: string; source?: string; event?: string; reason: string }[]
}

export interface PluginTestResult {
  name: string
  ok: boolean
  loaded: boolean
  tools: string[]
  hooks: string[]
  commands: PluginCommandSummary[]
  error: string
  notices: { plugin?: string; source?: string; event?: string; reason: string }[]
}

interface PluginStateFile {
  disabled: string[]
  trusted_repo_plugins: string[]
}

interface PythonInspectReport {
  loaded?: Array<{
    name: string
    version?: string
    description?: string
    author?: string
    entry?: string
    tags?: string[]
    config?: Record<string, unknown>
    source?: 'user' | 'repo'
    directory?: string
    loaded?: boolean
    enabled?: boolean
    trusted?: boolean
    error?: string
    tools?: string[]
    hooks?: string[]
    commands?: string[]
  }>
  discovered?: Array<{
    name: string
    version?: string
    description?: string
    author?: string
    entry?: string
    tags?: string[]
    config?: Record<string, unknown>
    source?: 'user' | 'repo'
    directory?: string
    loaded?: boolean
    enabled?: boolean
    trusted?: boolean
    error?: string
    tools?: string[]
    hooks?: string[]
    commands?: string[]
  }>
  tools?: string[]
  commands?: PluginCommandSummary[]
  notices?: { plugin?: string; source?: string; event?: string; reason: string }[]
}

interface RawStarterTemplate {
  manifest: Record<string, unknown>
  code: string
}

const REPO_ROOT = resolve(import.meta.dirname, '..', '..', '..')

function normalizeName(raw: unknown): string {
  const name = typeof raw === 'string' ? raw.trim() : ''
  if (!PLUGIN_NAME.test(name)) {
    throw new BadRequestException('插件名称仅允许小写字母、数字和连字符（1-40 字符，且以字母或数字开头）。')
  }
  return name
}

function readJsonSafe<T>(filePath: string, fallback: T): T {
  try {
    return JSON.parse(readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '')) as T
  } catch {
    return fallback
  }
}

@Injectable()
export class PluginsService {
  private templateCache?: Record<string, RawStarterTemplate>

  constructor(
    private readonly runner: Runner,
    private readonly projects: Projects,
  ) {}

  private pluginsDir(): string {
    return join(this.runner.home, 'plugins')
  }

  private statePath(): string {
    return join(this.pluginsDir(), 'state.json')
  }

  private readState(): PluginStateFile {
    const raw = readJsonSafe<Partial<PluginStateFile>>(this.statePath(), {})
    return {
      disabled: Array.isArray(raw.disabled) ? raw.disabled.filter((x): x is string => typeof x === 'string') : [],
      trusted_repo_plugins: Array.isArray(raw.trusted_repo_plugins)
        ? raw.trusted_repo_plugins.filter((x): x is string => typeof x === 'string')
        : [],
    }
  }

  private writeState(state: PluginStateFile): void {
    const dir = this.pluginsDir()
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      this.statePath(),
      JSON.stringify(
        {
          disabled: [...new Set(state.disabled)].sort(),
          trusted_repo_plugins: [...new Set(state.trusted_repo_plugins)].sort(),
        },
        null,
        2,
      ) + '\n',
      'utf8',
    )
  }

  private resolveRepoRoot(repoId?: string): string | undefined {
    if (!repoId) return undefined
    const project = this.projects.configured().find((p) => p.id === repoId)
    if (!project) return undefined
    if (project.path && existsSync(project.path)) {
      return resolve(project.path)
    }
    return undefined
  }

  private loadStarterTemplates(): Record<string, RawStarterTemplate> {
    if (this.templateCache) return this.templateCache
    const res = spawnFileSyncCompat(
      this.runner.executable,
      ['-c', 'import json; from puffin.plugin_templates import STARTER_TEMPLATES; print(json.dumps(STARTER_TEMPLATES, ensure_ascii=False))'],
      { cwd: REPO_ROOT, env: { ...process.env, PUFFIN_HOME: this.runner.home, PYTHONIOENCODING: 'utf-8' }, timeout: 8000 },
    )
    if (res.status === 0 && res.stdout.trim()) {
      try {
        this.templateCache = JSON.parse(res.stdout) as Record<string, RawStarterTemplate>
        return this.templateCache
      } catch {
        // Fall through to empty cache.
      }
    }
    return {}
  }

  private inspectWithPython(cwd: string, options?: { plugin?: string; allowRepo?: boolean }): PythonInspectReport {
    const argv = ['-m', 'puffin.plugins', '--cwd', cwd, '--home', this.runner.home]
    if (options?.allowRepo) argv.push('--allow-repo-plugins')
    if (options?.plugin) argv.push('--plugin', options.plugin)
    const res = spawnFileSyncCompat(this.runner.executable, argv, {
      cwd: REPO_ROOT,
      env: { ...process.env, PUFFIN_HOME: this.runner.home, PYTHONIOENCODING: 'utf-8' },
      timeout: 8000,
    })
    if (res.status !== 0 || !res.stdout.trim()) {
      return {
        loaded: [],
        discovered: [],
        tools: [],
        commands: [],
        notices: res.stderr.trim() ? [{ reason: res.stderr.trim().slice(0, 400) }] : [],
      }
    }
    try {
      return JSON.parse(res.stdout) as PythonInspectReport
    } catch {
      return { loaded: [], discovered: [], tools: [], commands: [], notices: [{ reason: '无法解析插件检查输出。' }] }
    }
  }

  list(repoId?: string): PluginsSnapshot {
    const userDir = this.pluginsDir()
    const repoRoot = this.resolveRepoRoot(repoId)
    const inspectCwd = repoRoot ?? REPO_ROOT
    const report = this.inspectWithPython(inspectCwd)
    const discovered = report.discovered ?? []

    const plugins: PluginItem[] = discovered.map((item) => {
      const dir = item.directory || join(userDir, item.name)
      const entry = item.entry || 'plugin.py'
      let manifestJson = ''
      let code = ''
      try {
        manifestJson = readFileSync(join(dir, 'plugin.json'), 'utf8')
      } catch {
        manifestJson = JSON.stringify(
          { name: item.name, version: item.version ?? '0.1.0', description: item.description ?? '', entry, enabled: item.enabled ?? true },
          null,
          2,
        )
      }
      try {
        code = readFileSync(join(dir, entry), 'utf8')
      } catch {
        code = ''
      }
      return {
        name: item.name,
        version: item.version ?? '0.1.0',
        description: item.description ?? '',
        author: item.author ?? '',
        entry,
        tags: Array.isArray(item.tags) ? item.tags : [],
        config: item.config ?? {},
        source: item.source === 'repo' ? 'repo' : 'user',
        directory: dir,
        loaded: Boolean(item.loaded),
        enabled: Boolean(item.enabled),
        trusted: Boolean(item.trusted),
        error: item.error ?? '',
        tools: Array.isArray(item.tools) ? item.tools : [],
        hooks: Array.isArray(item.hooks) ? item.hooks : [],
        commands: Array.isArray(item.commands) ? item.commands : [],
        manifestJson,
        code,
      }
    })

    // Also surface any user folders whose manifest failed parsing so the user can fix them in the UI.
    if (existsSync(userDir)) {
      const seen = new Set(plugins.map((p) => p.name))
      for (const entry of readdirSync(userDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !PLUGIN_NAME.test(entry.name) || seen.has(entry.name)) continue
        const dir = join(userDir, entry.name)
        const notice = (report.notices ?? []).find((n) => n.plugin === entry.name)
        let manifestJson = ''
        let code = ''
        try { manifestJson = readFileSync(join(dir, 'plugin.json'), 'utf8') } catch { /* ignore */ }
        try { code = readFileSync(join(dir, 'plugin.py'), 'utf8') } catch { /* ignore */ }
        plugins.push({
          name: entry.name,
          version: '0.0.0',
          description: '清单存在格式错误，请编辑修正',
          author: '',
          entry: 'plugin.py',
          tags: ['invalid'],
          config: {},
          source: 'user',
          directory: dir,
          loaded: false,
          enabled: false,
          trusted: true,
          error: notice?.reason ?? 'plugin.json 缺失或格式无效',
          tools: [],
          hooks: [],
          commands: [],
          manifestJson,
          code,
        })
      }
    }

    const installedNames = new Set(plugins.filter((p) => p.source === 'user').map((p) => p.name))
    const rawTemplates = this.loadStarterTemplates()
    const templates: PluginTemplateItem[] = Object.entries(rawTemplates).map(([id, tpl]) => {
      const m = tpl.manifest
      const name = typeof m.name === 'string' ? m.name : id
      return {
        id,
        name,
        version: typeof m.version === 'string' ? m.version : '1.0.0',
        description: typeof m.description === 'string' ? m.description : '',
        author: typeof m.author === 'string' ? m.author : 'Puffin Official',
        tags: Array.isArray(m.tags) ? m.tags.filter((x): x is string => typeof x === 'string') : [],
        installed: installedNames.has(name),
        manifestJson: JSON.stringify(m, null, 2),
        code: tpl.code,
      }
    })

    return {
      homeDir: userDir,
      ...(repoId ? { repoId } : {}),
      plugins: plugins.sort((a, b) => a.name.localeCompare(b.name)),
      commands: report.commands ?? [],
      templates,
      notices: report.notices ?? [],
    }
  }

  saveUserPlugin(rawName: string, body: unknown): PluginsSnapshot {
    const name = normalizeName(rawName)
    if (!body || typeof body !== 'object') throw new BadRequestException('请求体必须是 JSON 对象。')
    const data = body as Record<string, unknown>
    const code = typeof data.code === 'string' ? data.code : ''
    if (!code.trim()) throw new BadRequestException('插件源码（plugin.py）不能为空。')
    if (Buffer.byteLength(code, 'utf8') > 120_000) throw new BadRequestException('插件源码不能超过 120 KB。')

    let manifestObj: Record<string, unknown>
    if (typeof data.manifestJson === 'string' && data.manifestJson.trim()) {
      try {
        const parsed = JSON.parse(data.manifestJson) as unknown
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          throw new Error('plugin.json 必须是 JSON 对象')
        }
        manifestObj = { ...(parsed as Record<string, unknown>), name }
      } catch (err) {
        throw new BadRequestException(`plugin.json 格式错误：${err instanceof Error ? err.message : String(err)}`)
      }
    } else {
      const desc = typeof data.description === 'string' ? data.description.trim() : ''
      if (!desc) throw new BadRequestException('请填写插件描述（description）。')
      manifestObj = {
        name,
        version: typeof data.version === 'string' && data.version.trim() ? data.version.trim() : '0.1.0',
        description: desc,
        author: typeof data.author === 'string' ? data.author.trim() : '',
        entry: 'plugin.py',
        enabled: data.enabled !== false,
        tags: Array.isArray(data.tags) ? data.tags.filter((x): x is string => typeof x === 'string') : ['custom'],
        config: data.config && typeof data.config === 'object' && !Array.isArray(data.config) ? data.config : {},
      }
    }

    const entry = typeof manifestObj.entry === 'string' && manifestObj.entry.trim() ? manifestObj.entry.trim() : 'plugin.py'
    if (entry.includes('/') || entry.includes('\\') || entry.includes('..') || !entry.endsWith('.py')) {
      throw new BadRequestException('plugin.json 中的 entry 必须是当前目录下的 .py 文件名。')
    }
    manifestObj.entry = entry

    const userDir = this.pluginsDir()
    mkdirSync(userDir, { recursive: true })
    const targetDir = resolve(userDir, name)
    if (!isWithinDirectory(targetDir, userDir)) {
      throw new BadRequestException('插件路径越界。')
    }
    mkdirSync(targetDir, { recursive: true })
    writeFileSync(join(targetDir, 'plugin.json'), JSON.stringify(manifestObj, null, 2) + '\n', 'utf8')
    writeFileSync(join(targetDir, entry), code, 'utf8')

    return this.list(typeof data.repo === 'string' ? data.repo : undefined)
  }

  installTemplate(body: unknown): PluginsSnapshot {
    if (!body || typeof body !== 'object') throw new BadRequestException('请求体必须是 JSON 对象。')
    const data = body as Record<string, unknown>
    const templateId = typeof data.template === 'string' ? data.template.trim() : ''
    const templates = this.loadStarterTemplates()
    const tpl = templates[templateId]
    if (!tpl) throw new NotFoundException(`找不到插件模板：${templateId}`)
    const name = normalizeName(typeof data.name === 'string' && data.name.trim() ? data.name : tpl.manifest.name)
    const manifest = { ...tpl.manifest, name }
    return this.saveUserPlugin(name, {
      manifestJson: JSON.stringify(manifest, null, 2),
      code: tpl.code,
      repo: data.repo,
    })
  }

  toggle(rawName: string, body: unknown): PluginsSnapshot {
    const name = normalizeName(rawName)
    const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
    const repoId = typeof data.repo === 'string' ? data.repo : undefined
    const state = this.readState()

    if (typeof data.trust === 'boolean') {
      const repoRoot = this.resolveRepoRoot(repoId) ?? REPO_ROOT
      const key = `${repoRoot.toLowerCase()}:${name}`
      const set = new Set(state.trusted_repo_plugins)
      if (data.trust) set.add(key)
      else set.delete(key)
      state.trusted_repo_plugins = [...set]
    }

    if (typeof data.enabled === 'boolean') {
      const disabled = new Set(state.disabled)
      if (data.enabled) disabled.delete(name)
      else disabled.add(name)
      state.disabled = [...disabled]
    }

    this.writeState(state)
    return this.list(repoId)
  }

  testPlugin(rawName: string, body: unknown): PluginTestResult {
    const name = normalizeName(rawName)
    const data = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
    const repoId = typeof data.repo === 'string' ? data.repo : undefined
    const allowRepo = data.allowRepo === true
    const cwd = this.resolveRepoRoot(repoId) ?? REPO_ROOT
    const report = this.inspectWithPython(cwd, { plugin: name, allowRepo })
    const item = (report.discovered ?? []).find((p) => p.name === name)
    if (!item) {
      const notice = (report.notices ?? []).find((n) => n.plugin === name)
      return {
        name,
        ok: false,
        loaded: false,
        tools: [],
        hooks: [],
        commands: [],
        error: notice?.reason ?? `未发现插件 ${name}`,
        notices: report.notices ?? [],
      }
    }
    return {
      name,
      ok: Boolean(item.loaded) && !item.error,
      loaded: Boolean(item.loaded),
      tools: item.tools ?? [],
      hooks: item.hooks ?? [],
      commands: (report.commands ?? []).filter((c) => c.plugin === name),
      error: item.error || (!item.trusted ? '来自仓库的插件尚未信任，请先点击「信任并启用」' : !item.enabled ? '插件当前处于禁用状态' : ''),
      notices: report.notices ?? [],
    }
  }

  deleteUserPlugin(rawName: string, repoId?: string): PluginsSnapshot {
    const name = normalizeName(rawName)
    const userDir = this.pluginsDir()
    const targetDir = resolve(userDir, name)
    if (!isWithinDirectory(targetDir, userDir) || !existsSync(targetDir)) {
      throw new NotFoundException(`找不到用户插件：${name}`)
    }
    rmSync(targetDir, { recursive: true, force: true })
    const state = this.readState()
    state.disabled = state.disabled.filter((x) => x !== name)
    this.writeState(state)
    return this.list(repoId)
  }
}
