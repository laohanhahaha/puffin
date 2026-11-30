import type { PluginCommandSummary, PluginItem, PluginsClient, PluginsSnapshot, PluginTemplateItem, PluginTestResult } from '../types'

const TEMPLATES: Omit<PluginTemplateItem, 'installed'>[] = [
  {
    id: 'todo-radar',
    name: 'todo-radar',
    version: '1.0.0',
    description: '扫描仓库中的 TODO / FIXME / HACK 标记并提供 /todos 斜杠命令。',
    author: 'Puffin Official',
    tags: ['tool', 'command', 'audit'],
    manifestJson: JSON.stringify(
      {
        name: 'todo-radar',
        version: '1.0.0',
        description: '扫描仓库中的 TODO / FIXME / HACK 标记并提供 /todos 斜杠命令。',
        author: 'Puffin Official',
        entry: 'plugin.py',
        enabled: true,
        tags: ['tool', 'command', 'audit'],
        config: { markers: ['TODO', 'FIXME', 'HACK', 'XXX'], max_results: 80 },
      },
      null,
      2,
    ),
    code: `"""TODO Radar plugin: adds scan_todos tool and /todos slash command."""

def setup(api):
    api.register_tool(
        "scan_todos",
        schema={"path": "string (optional, default '.')"},
        description="Scan workspace files for TODO/FIXME/HACK/XXX comments.",
        risky=False,
        run=lambda args: "app/routes/invoices.py:42 [TODO] switch to cursor pagination",
    )
    api.register_command(
        "todos",
        "扫描仓库中的 TODO / FIXME 标记并按优先级整理行动计划",
        template="先调用 scan_todos 扫描仓库中的 TODO/FIXME/HACK 标记（范围：{args}），按风险与价值排序后给出可执行的清理计划。",
    )
`,
  },
  {
    id: 'guard-rails',
    name: 'guard-rails',
    version: '1.0.0',
    description: '工具调用安全护栏：拦截高危 Shell 命令与敏感文件误改（.env / lockfile）。',
    author: 'Puffin Official',
    tags: ['hook', 'security', 'guardrail'],
    manifestJson: JSON.stringify(
      {
        name: 'guard-rails',
        version: '1.0.0',
        description: '工具调用安全护栏：拦截高危 Shell 命令与敏感文件误改（.env / lockfile）。',
        author: 'Puffin Official',
        entry: 'plugin.py',
        enabled: true,
        tags: ['hook', 'security', 'guardrail'],
        config: {
          blocked_paths: ['.env', '.env.local', '.env.production'],
          blocked_shell_patterns: ['rm -rf /', 'git push --force', 'drop table'],
        },
      },
      null,
      2,
    ),
    code: `"""Guard Rails plugin: intercepts risky tool calls via before_tool hook."""

def setup(api):
    def guard_tool(ctx):
        if ctx["name"] in ("write_file", "patch_file") and ".env" in str(ctx["args"].get("path", "")):
            return {"block": True, "reason": "guard-rails 禁止修改 .env 敏感文件"}
        return None

    api.on("before_tool", guard_tool)
    api.add_prompt("Guard-rails 插件已启用：禁止修改 .env 等敏感文件，禁止执行破坏性强制推送或删表命令。")
`,
  },
  {
    id: 'code-metrics',
    name: 'code-metrics',
    version: '1.0.0',
    description: '提供 code_stats 仓库规模统计工具、文件编辑行数反馈钩子与 /complexity 命令。',
    author: 'Puffin Official',
    tags: ['tool', 'hook', 'command'],
    manifestJson: JSON.stringify(
      {
        name: 'code-metrics',
        version: '1.0.0',
        description: '提供 code_stats 仓库规模统计工具、文件编辑行数反馈钩子与 /complexity 命令。',
        author: 'Puffin Official',
        entry: 'plugin.py',
        enabled: true,
        tags: ['tool', 'hook', 'command'],
        config: { top_n: 10 },
      },
      null,
      2,
    ),
    code: `"""Code Metrics plugin: repo stats tool + after_tool edit summary + /complexity command."""

def setup(api):
    api.register_tool(
        "code_stats",
        schema={"path": "string (optional, default '.')"},
        description="Report line counts by extension and largest source files in the workspace.",
        risky=False,
        run=lambda args: ".py: 1840 行\\n.ts: 2410 行",
    )
    api.on("after_tool", lambda ctx: {"append": "编辑已完成，建议关注单文件行数"} if ctx["name"] == "patch_file" else None)
    api.register_command(
        "complexity",
        "分析仓库体量最大的文件并提出模块化拆分建议",
        template="先调用 code_stats 统计仓库各语言行数与体积最大的文件（目标：{args}），挑出最值得解耦的模块并给出渐进重构方案。",
    )
`,
  },
  {
    id: 'blank-starter',
    name: 'my-plugin',
    version: '0.1.0',
    description: '自定义 Puffin 插件脚手架，演示工具注册、钩子拦截与斜杠命令。',
    author: 'You',
    tags: ['starter', 'custom'],
    manifestJson: JSON.stringify(
      {
        name: 'my-plugin',
        version: '0.1.0',
        description: '自定义 Puffin 插件脚手架，演示工具注册、钩子拦截与斜杠命令。',
        author: 'You',
        entry: 'plugin.py',
        enabled: true,
        tags: ['starter', 'custom'],
        config: { greeting: 'Hello from Puffin plugin!' },
      },
      null,
      2,
    ),
    code: `"""Custom Puffin plugin template (pi / harness style)."""

def setup(api):
    api.register_tool(
        "plugin_echo",
        schema={"text": "string (optional)"},
        description="Example custom tool registered by a Puffin plugin.",
        risky=False,
        run=lambda args: f"[{api.name}] {args.get('text') or api.config.get('greeting')}",
    )
    api.register_command(
        "hello",
        "示例斜杠命令：测试自定义插件工具调用",
        template="请调用 plugin_echo 工具，传入 text='{args}'，然后简洁回报结果。",
    )
`,
  },
]

function parseCapabilities(pluginName: string, code: string) {
  const tools = [...code.matchAll(/register_tool\(\s*["']([a-z][a-z0-9_]+)["']/g)].map((m) => m[1])
  const hooks = [...new Set([...code.matchAll(/\.on\(\s*["']([a-z_]+)["']/g)].map((m) => m[1]))]
  const commands: PluginCommandSummary[] = [...code.matchAll(/register_command\(\s*["']([a-z0-9_-]+)["']\s*,\s*["']([^"']+)["'](?:[\s\S]*?template\s*=\s*["']([^"']*)["'])?/g)].map(
    (m) => ({
      name: m[1],
      description: m[2],
      plugin: pluginName,
      template: m[3] ?? '',
    }),
  )
  return { tools, hooks, commands }
}

export function createMockPluginsClient(): PluginsClient {
  const items = new Map<string, PluginItem>()
  const cmdMap = new Map<string, PluginCommandSummary[]>()

  const seed = (tplId: string, opts?: { source?: 'user' | 'repo'; trusted?: boolean; enabled?: boolean }) => {
    const tpl = TEMPLATES.find((t) => t.id === tplId)!
    const caps = parseCapabilities(tpl.name, tpl.code)
    const trusted = opts?.trusted ?? true
    const enabled = (opts?.enabled ?? true) && trusted
    items.set(tpl.name, {
      name: tpl.name,
      version: tpl.version,
      description: tpl.description,
      author: tpl.author,
      entry: 'plugin.py',
      tags: tpl.tags,
      config: (JSON.parse(tpl.manifestJson) as { config?: Record<string, unknown> }).config ?? {},
      source: opts?.source ?? 'user',
      directory: opts?.source === 'repo' ? `.puffin/plugins/${tpl.name}` : `~/.puffin/plugins/${tpl.name}`,
      loaded: enabled,
      enabled,
      trusted,
      error: '',
      tools: enabled ? caps.tools : [],
      hooks: enabled ? caps.hooks : [],
      commands: enabled ? caps.commands.map((c) => c.name) : [],
      manifestJson: tpl.manifestJson,
      code: tpl.code,
    })
    cmdMap.set(tpl.name, enabled ? caps.commands : [])
  }

  seed('todo-radar')
  seed('guard-rails')

  const buildSnapshot = (repoId?: string): PluginsSnapshot => {
    const plugins = [...items.values()].sort((a, b) => a.name.localeCompare(b.name))
    const installedNames = new Set(plugins.filter((p) => p.source === 'user').map((p) => p.name))
    const commands = plugins.filter((p) => p.loaded).flatMap((p) => cmdMap.get(p.name) ?? [])
    return {
      homeDir: '~/.puffin/plugins',
      ...(repoId ? { repoId } : {}),
      plugins,
      commands,
      templates: TEMPLATES.map((t) => ({ ...t, installed: installedNames.has(t.name) })),
      notices: [],
    }
  }

  return {
    list: async (repoId) => buildSnapshot(repoId),
    installTemplate: async ({ template, name, repo }) => {
      const tpl = TEMPLATES.find((t) => t.id === template)
      if (!tpl) throw new Error(`找不到模板：${template}`)
      const finalName = (name?.trim() || tpl.name).toLowerCase()
      const parsed = JSON.parse(tpl.manifestJson) as Record<string, unknown>
      const manifestJson = JSON.stringify({ ...parsed, name: finalName }, null, 2)
      const caps = parseCapabilities(finalName, tpl.code)
      items.set(finalName, {
        name: finalName,
        version: tpl.version,
        description: tpl.description,
        author: tpl.author,
        entry: 'plugin.py',
        tags: tpl.tags,
        config: (parsed.config as Record<string, unknown>) ?? {},
        source: 'user',
        directory: `~/.puffin/plugins/${finalName}`,
        loaded: true,
        enabled: true,
        trusted: true,
        error: '',
        tools: caps.tools,
        hooks: caps.hooks,
        commands: caps.commands.map((c) => c.name),
        manifestJson,
        code: tpl.code,
      })
      cmdMap.set(finalName, caps.commands)
      return buildSnapshot(repo)
    },
    save: async (rawName, input) => {
      const name = rawName.trim()
      if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(name)) throw new Error('插件名称仅允许小写字母、数字和连字符。')
      if (!input.code.trim()) throw new Error('插件源码不能为空。')
      const manifest = input.manifestJson
        ? (JSON.parse(input.manifestJson) as Record<string, unknown>)
        : { name, version: '0.1.0', description: input.description || '自定义插件', entry: 'plugin.py', enabled: true, tags: ['custom'], config: {} }
      const hasSetup = /def\s+setup\s*\(/.test(input.code)
      const caps = hasSetup ? parseCapabilities(name, input.code) : { tools: [], hooks: [], commands: [] }
      items.set(name, {
        name,
        version: String(manifest.version ?? '0.1.0'),
        description: String(manifest.description ?? input.description ?? ''),
        author: String(manifest.author ?? 'You'),
        entry: 'plugin.py',
        tags: Array.isArray(manifest.tags) ? (manifest.tags as string[]) : ['custom'],
        config: (manifest.config as Record<string, unknown>) ?? {},
        source: 'user',
        directory: `~/.puffin/plugins/${name}`,
        loaded: hasSetup,
        enabled: true,
        trusted: true,
        error: hasSetup ? '' : '插件入口缺少 setup(api) 函数',
        tools: caps.tools,
        hooks: caps.hooks,
        commands: caps.commands.map((c) => c.name),
        manifestJson: JSON.stringify({ ...manifest, name }, null, 2),
        code: input.code,
      })
      cmdMap.set(name, caps.commands)
      return buildSnapshot(input.repo)
    },
    toggle: async (name, input) => {
      const cur = items.get(name)
      if (cur) {
        const trusted = input.trust ?? cur.trusted
        const enabled = (input.enabled ?? cur.enabled) && trusted
        const caps = parseCapabilities(name, cur.code)
        const ok = enabled && /def\s+setup\s*\(/.test(cur.code)
        items.set(name, {
          ...cur,
          trusted,
          enabled,
          loaded: ok,
          tools: ok ? caps.tools : [],
          hooks: ok ? caps.hooks : [],
          commands: ok ? caps.commands.map((c) => c.name) : [],
        })
        cmdMap.set(name, ok ? caps.commands : [])
      }
      return buildSnapshot(input.repo)
    },
    test: async (name): Promise<PluginTestResult> => {
      const cur = items.get(name)
      if (!cur) return { name, ok: false, loaded: false, tools: [], hooks: [], commands: [], error: `找不到插件 ${name}`, notices: [] }
      const hasSetup = /def\s+setup\s*\(/.test(cur.code)
      const caps = parseCapabilities(name, cur.code)
      return {
        name,
        ok: hasSetup && cur.enabled && cur.trusted,
        loaded: hasSetup && cur.enabled && cur.trusted,
        tools: caps.tools,
        hooks: caps.hooks,
        commands: caps.commands,
        error: !hasSetup ? '插件入口缺少 setup(api) 函数' : !cur.enabled ? '插件当前处于禁用状态' : '',
        notices: [],
      }
    },
    remove: async (name, repo) => {
      items.delete(name)
      cmdMap.delete(name)
      return buildSnapshot(repo)
    },
  }
}
