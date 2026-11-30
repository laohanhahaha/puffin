import { useCallback, useEffect, useState } from 'react'
import { gateway, go, realMode, setPendingDraft, useGateway, useWorkspace, type PluginsTab } from '../store'
import type { PluginItem, PluginsSnapshot, PluginTestResult } from '../types'

const BLANK_CODE = `"""Custom Puffin plugin (pi / harness style)."""


def setup(api):
    # 1. 注册一个只读工具（risky=True 时自动走审批门禁）
    def my_tool(args):
        text = str(args.get("text", "")).strip() or "hello"
        return f"[{api.name}] {text}"

    api.register_tool(
        "my_tool",
        schema={"text": "string (optional)"},
        description="Describe what this custom tool does.",
        risky=False,
        run=my_tool,
    )

    # 2. 注册斜杠命令（可在新建任务、首页或 Ctrl+K 中一键触发）
    api.register_command(
        "mycmd",
        "示例斜杠命令：调用自定义工具",
        template="请调用 my_tool，传入 text='{args}'，并简明总结结果。",
    )
`

const API_COOKBOOK = `def setup(api):
    # A. 注册自定义工具（自动写入系统 Prompt 与工具校验链路）
    api.register_tool(
        "scan_todos",
        schema={"path": "string (optional)"},
        description="Scan workspace for TODO/FIXME comments.",
        risky=False,           # True 时执行前强制人工审批 + Worktree 快照追踪
        run=lambda args: "...",
    )

    # B. 注册生命周期钩子（拦截/改写参数、丰富工具输出、记录事件）
    # 支持事件: before_prompt / before_tool / after_tool / before_model / after_model / on_run_start / on_run_finish
    def guard(ctx):
        if ctx["name"] == "write_file" and ".env" in str(ctx["args"].get("path", "")):
            return {"block": True, "reason": "禁止修改敏感文件"}
        return None
    api.on("before_tool", guard)

    # C. 注册斜杠命令（CLI / Web 首页 / Ctrl+K 命令面板通用）
    api.register_command(
        "todos",
        "扫描仓库 TODO 并按优先级整理修复计划",
        template="先调用 scan_todos 扫描 {args}，再给出清理建议。",
    )

    # D. 注入持久化系统规则（自动受上下文预算限制保护）
    api.add_prompt("修改公共 API 时必须附带回归测试。")`

export function PluginsPage({ tab = 'installed' }: { tab?: PluginsTab }) {
  const { repos } = useGateway()
  const activeRepo = useWorkspace()
  const [snap, setSnap] = useState<PluginsSnapshot>()
  const [loading, setLoading] = useState(true)
  const [refreshTick, setRefreshTick] = useState(0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [selectedName, setSelectedName] = useState<string>('')
  const [creating, setCreating] = useState(false)

  // Editor state
  const [newName, setNewName] = useState('')
  const [newDesc, setNewDesc] = useState('')
  const [codeDraft, setCodeDraft] = useState('')
  const [manifestDraft, setManifestDraft] = useState('')
  const [showManifest, setShowManifest] = useState(false)
  const [testResult, setTestResult] = useState<PluginTestResult | null>(null)
  const [previewTpl, setPreviewTpl] = useState<string | null>(null)

  const syncEditor = useCallback((item?: PluginItem) => {
    if (!item) return
    setCreating(false)
    setSelectedName(item.name)
    setCodeDraft(item.code)
    setManifestDraft(item.manifestJson)
    setTestResult(null)
  }, [])

  useEffect(() => {
    if (!gateway.plugins) return
    let cancelled = false
    void gateway.plugins
      .list(activeRepo)
      .then((data) => {
        if (cancelled) return
        setSnap(data)
        setError('')
        setLoading(false)
        setSelectedName((prev) => {
          const match = data.plugins.find((p) => p.name === prev) ?? data.plugins[0]
          if (match) {
            setCodeDraft(match.code)
            setManifestDraft(match.manifestJson)
            return match.name
          }
          return ''
        })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setError(err instanceof Error ? err.message : '无法加载插件列表。')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [activeRepo, refreshTick])

  const plugins = snap?.plugins ?? []
  const templates = snap?.templates ?? []
  const commands = snap?.commands ?? []
  const current = !creating ? plugins.find((p) => p.name === selectedName) : undefined

  const loadedCount = plugins.filter((p) => p.loaded).length
  const toolCount = plugins.reduce((n, p) => n + p.tools.length, 0)
  const hookCount = plugins.reduce((n, p) => n + p.hooks.length, 0)

  const startCreate = () => {
    setCreating(true)
    setSelectedName('')
    setNewName('')
    setNewDesc('')
    setCodeDraft(BLANK_CODE)
    setManifestDraft('')
    setShowManifest(false)
    setTestResult(null)
    setError('')
    setNotice('')
    if (tab !== 'installed') go({ view: 'plugins', tab: 'installed' })
  }

  const handleSave = async () => {
    if (!gateway.plugins || busy) return
    const targetName = creating ? newName.trim() : current?.name ?? ''
    if (!targetName) {
      setError('请先填写插件名称（仅允许小写字母、数字和连字符，如 my-plugin）。')
      return
    }
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await gateway.plugins.save(targetName, {
        ...(creating ? { description: newDesc.trim() || '自定义 Puffin 扩展插件' } : { manifestJson: manifestDraft }),
        code: codeDraft,
        repo: activeRepo,
      })
      setSnap(next)
      const saved = next.plugins.find((p) => p.name === targetName)
      if (saved) syncEditor(saved)
      setNotice(saved?.loaded ? `已保存并热加载插件 ${targetName}。` : `已保存插件 ${targetName}（请检查下方加载状态）。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存插件失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleToggle = async (item: PluginItem, opts: { enabled?: boolean; trust?: boolean }) => {
    if (!gateway.plugins || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await gateway.plugins.toggle(item.name, { ...opts, repo: activeRepo })
      setSnap(next)
      const updated = next.plugins.find((p) => p.name === item.name)
      if (updated && selectedName === item.name) syncEditor(updated)
      setNotice(
        opts.trust === true
          ? `已信任并启用仓库插件 ${item.name}。`
          : opts.enabled
            ? `已启用插件 ${item.name}。`
            : `已禁用插件 ${item.name}。`,
      )
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换插件状态失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleTest = async (item: PluginItem) => {
    if (!gateway.plugins || busy) return
    setBusy(true)
    setError('')
    try {
      const res = await gateway.plugins.test(item.name, { repo: activeRepo, allowRepo: item.trusted })
      setTestResult(res)
    } catch (err) {
      setError(err instanceof Error ? err.message : '插件验证失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleDelete = async (item: PluginItem) => {
    if (!gateway.plugins || busy || item.source !== 'user') return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await gateway.plugins.remove(item.name, activeRepo)
      setSnap(next)
      const fallback = next.plugins[0]
      if (fallback) syncEditor(fallback)
      else setSelectedName('')
      setNotice(`已卸载用户插件 ${item.name}。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '卸载插件失败。')
    } finally {
      setBusy(false)
    }
  }

  const handleInstallTemplate = async (templateId: string) => {
    if (!gateway.plugins || busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const next = await gateway.plugins.installTemplate({ template: templateId, repo: activeRepo })
      setSnap(next)
      const tpl = next.templates.find((t) => t.id === templateId)
      const installed = next.plugins.find((p) => p.name === (tpl?.name ?? templateId))
      if (installed) syncEditor(installed)
      setNotice(`已安装模板插件 ${tpl?.name ?? templateId}，可直接在工作台编辑源码或触发命令。`)
      go({ view: 'plugins', tab: 'installed' })
    } catch (err) {
      setError(err instanceof Error ? err.message : '安装模板失败。')
    } finally {
      setBusy(false)
    }
  }

  const triggerCommand = (cmdName: string, description: string) => {
    const repoId = activeRepo ?? repos[0]?.id ?? ''
    if (repoId) {
      setPendingDraft({
        repoId,
        task: `/${cmdName} `,
        sourceLabel: `插件命令 /${cmdName} · ${description}`,
      })
    }
    go({ view: 'new', repo: repoId || undefined })
  }

  return (
    <main className="ob-shell" aria-label="插件扩展中心">
      <div className="ob-wrap">
        <header className="ob-head">
          <div className="ob-title">
            <div className="ob-title-row">
              <h1>插件扩展中心</h1>
              {!realMode && <span className="ob-pill">演示模式</span>}
              {snap?.homeDir && <code className="plg-dir">{snap.homeDir}</code>}
            </div>
            <p>
              像 pi / Harness 一样用纯 Python <code>setup(api)</code> 注册自定义工具、生命周期钩子与斜杠命令，无需重启网关即改即生效。
            </p>
          </div>
          <div className="fl-head-actions">
            <div className="st-seg" role="tablist" aria-label="插件视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'installed'}
                aria-pressed={tab === 'installed'}
                onClick={() => go({ view: 'plugins', tab: 'installed' })}
              >
                已安装 · {plugins.length}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'templates'}
                aria-pressed={tab === 'templates'}
                onClick={() => go({ view: 'plugins', tab: 'templates' })}
              >
                官方模板 · {templates.length}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={tab === 'guide'}
                aria-pressed={tab === 'guide'}
                onClick={() => go({ view: 'plugins', tab: 'guide' })}
              >
                开发指南
              </button>
            </div>
            <button
              type="button"
              className="btn"
              disabled={loading || busy}
              onClick={() => {
                setLoading(true)
                setRefreshTick((n) => n + 1)
              }}
            >
              刷新
            </button>
            <button type="button" className="btn btn-primary" onClick={startCreate}>
              + 新建插件
            </button>
          </div>
        </header>

        <section className="fl-kpis" aria-label="插件运行指标">
          <div className="ob-kpi">
            <span className="ob-kpi-label">已加载插件</span>
            <strong className="ob-kpi-val">
              {loadedCount} / {plugins.length}
            </strong>
          </div>
          <div className="ob-kpi">
            <span className="ob-kpi-label">扩展工具</span>
            <strong className="ob-kpi-val">{toolCount}</strong>
          </div>
          <div className="ob-kpi">
            <span className="ob-kpi-label">生命周期钩子</span>
            <strong className="ob-kpi-val">{hookCount}</strong>
          </div>
          <div className="ob-kpi">
            <span className="ob-kpi-label">斜杠命令</span>
            <strong className="ob-kpi-val">{commands.length}</strong>
          </div>
        </section>

        {error && (
          <p className="st-alert" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="plg-notice" role="status">
            {notice}
          </p>
        )}

        {commands.length > 0 && (
          <section className="plg-cmd-strip" aria-label="已启用插件斜杠命令">
            <span className="plg-cmd-label">快捷斜杠命令</span>
            <div className="plg-cmd-list">
              {commands.map((cmd) => (
                <button
                  key={`${cmd.plugin}:${cmd.name}`}
                  type="button"
                  className="plg-cmd-pill"
                  title={`${cmd.description}（来自 ${cmd.plugin}）`}
                  onClick={() => triggerCommand(cmd.name, cmd.description)}
                >
                  <code>/{cmd.name}</code>
                  <span>{cmd.description}</span>
                </button>
              ))}
            </div>
          </section>
        )}

        {tab === 'installed' && (
          <section className="plg-grid" aria-label="已安装插件工作台">
            <aside className="plg-list-card">
              <div className="plg-list-head">
                <strong>已发现插件</strong>
                <button type="button" className="btn-text" onClick={() => go({ view: 'plugins', tab: 'templates' })}>
                  浏览模板库 →
                </button>
              </div>
              {loading && plugins.length === 0 ? (
                <p className="ob-empty">正在扫描插件目录…</p>
              ) : plugins.length === 0 ? (
                <div className="plg-empty">
                  <p>还没有安装任何插件。</p>
                  <div className="plg-empty-actions">
                    <button type="button" className="btn btn-primary" onClick={() => go({ view: 'plugins', tab: 'templates' })}>
                      一键安装示例插件
                    </button>
                    <button type="button" className="btn" onClick={startCreate}>
                      手写插件
                    </button>
                  </div>
                </div>
              ) : (
                <div className="plg-items">
                  {plugins.map((item) => {
                    const active = !creating && selectedName === item.name
                    const statusTone = item.error ? 'bad' : item.loaded ? 'good' : !item.trusted ? 'warn' : 'muted'
                    const statusText = item.error ? '错误' : item.loaded ? '已加载' : !item.trusted ? '未信任' : '已禁用'
                    return (
                      <div
                        key={item.name}
                        className="plg-item"
                        data-active={active || undefined}
                        onClick={() => syncEditor(item)}
                        role="button"
                        tabIndex={0}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' || e.key === ' ') {
                            e.preventDefault()
                            syncEditor(item)
                          }
                        }}
                      >
                        <div className="plg-item-top">
                          <strong>{item.name}</strong>
                          <span className="plg-badge" data-tone={statusTone}>
                            {statusText}
                          </span>
                          <span className="plg-source">{item.source === 'repo' ? '仓库' : '用户'}</span>
                        </div>
                        <p className="plg-item-desc">{item.description || '无描述'}</p>
                        <div className="plg-item-caps">
                          {item.tools.map((t) => (
                            <code key={`t:${t}`} className="plg-cap" data-kind="tool">
                              tool:{t}
                            </code>
                          ))}
                          {item.hooks.map((h) => (
                            <code key={`h:${h}`} className="plg-cap" data-kind="hook">
                              hook:{h}
                            </code>
                          ))}
                          {item.commands.map((c) => (
                            <code key={`c:${c}`} className="plg-cap" data-kind="cmd">
                              /{c}
                            </code>
                          ))}
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </aside>

            <div className="plg-editor-card">
              {creating ? (
                <>
                  <header className="plg-ed-head">
                    <div>
                      <h2>新建用户插件</h2>
                      <p>将自动写入 <code>~/.puffin/plugins/&lt;name&gt;/plugin.py</code> 并立即热加载验证。</p>
                    </div>
                    <div className="plg-ed-actions">
                      <button type="button" className="btn" onClick={() => setCreating(false)}>
                        取消
                      </button>
                      <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
                        {busy ? '保存中…' : '创建并加载'}
                      </button>
                    </div>
                  </header>
                  <div className="plg-new-fields">
                    <label className="plg-field">
                      <span>插件名称（目录名）</span>
                      <input
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="例如：my-linter"
                        spellCheck={false}
                      />
                    </label>
                    <label className="plg-field">
                      <span>一句话描述</span>
                      <input
                        value={newDesc}
                        onChange={(e) => setNewDesc(e.target.value)}
                        placeholder="例如：提交前检查代码规范与注释覆盖率"
                      />
                    </label>
                  </div>
                  <label className="plg-code-wrap">
                    <span>plugin.py</span>
                    <textarea
                      className="plg-code"
                      value={codeDraft}
                      onChange={(e) => setCodeDraft(e.target.value)}
                      spellCheck={false}
                      rows={18}
                    />
                  </label>
                </>
              ) : current ? (
                <>
                  <header className="plg-ed-head">
                    <div>
                      <div className="plg-ed-title-row">
                        <h2>{current.name}</h2>
                        <code>v{current.version}</code>
                        <span className="plg-source">{current.source === 'repo' ? '仓库插件（默认隔离）' : '用户插件'}</span>
                      </div>
                      <p>{current.description}</p>
                    </div>
                    <div className="plg-ed-actions">
                      {!current.trusted ? (
                        <button
                          type="button"
                          className="btn btn-primary"
                          disabled={busy}
                          onClick={() => void handleToggle(current, { trust: true, enabled: true })}
                        >
                          信任并启用
                        </button>
                      ) : (
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => void handleToggle(current, { enabled: !current.enabled })}
                        >
                          {current.enabled ? '禁用' : '启用'}
                        </button>
                      )}
                      <button type="button" className="btn" disabled={busy} onClick={() => void handleTest(current)}>
                        Dry-Run 验证
                      </button>
                      {current.source === 'user' && (
                        <>
                          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void handleSave()}>
                            {busy ? '保存中…' : '保存修改'}
                          </button>
                          <button type="button" className="btn plg-danger" disabled={busy} onClick={() => void handleDelete(current)}>
                            卸载
                          </button>
                        </>
                      )}
                    </div>
                  </header>

                  {current.error && (
                    <p className="st-alert" role="alert">
                      加载错误：{current.error}
                    </p>
                  )}

                  {testResult && testResult.name === current.name && (
                    <div className="plg-test-box" data-ok={testResult.ok}>
                      <strong>{testResult.ok ? '✓ Dry-Run 验证通过' : '✕ Dry-Run 验证未通过'}</strong>
                      {testResult.error ? (
                        <p>{testResult.error}</p>
                      ) : (
                        <p>
                          注册工具：{testResult.tools.length > 0 ? testResult.tools.join('、') : '无'} · 钩子：
                          {testResult.hooks.length > 0 ? testResult.hooks.join('、') : '无'} · 命令：
                          {testResult.commands.length > 0 ? testResult.commands.map((c) => `/${c.name}`).join('、') : '无'}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="plg-ed-tabs">
                    <button
                      type="button"
                      className="plg-ed-tab"
                      aria-pressed={!showManifest}
                      onClick={() => setShowManifest(false)}
                    >
                      {current.entry}
                    </button>
                    <button
                      type="button"
                      className="plg-ed-tab"
                      aria-pressed={showManifest}
                      onClick={() => setShowManifest(true)}
                    >
                      plugin.json（清单与配置）
                    </button>
                    <span className="plg-ed-path" title={current.directory}>
                      {current.directory}
                    </span>
                  </div>

                  {!showManifest ? (
                    <textarea
                      className="plg-code"
                      aria-label="插件 Python 源码"
                      value={codeDraft}
                      readOnly={current.source !== 'user'}
                      onChange={(e) => setCodeDraft(e.target.value)}
                      spellCheck={false}
                      rows={18}
                    />
                  ) : (
                    <textarea
                      className="plg-code"
                      aria-label="插件 plugin.json 配置"
                      value={manifestDraft}
                      readOnly={current.source !== 'user'}
                      onChange={(e) => setManifestDraft(e.target.value)}
                      spellCheck={false}
                      rows={18}
                    />
                  )}
                </>
              ) : (
                <div className="plg-empty">
                  <p>从左侧选择一个插件查看或编辑源码，或者从官方模板一键安装。</p>
                </div>
              )}
            </div>
          </section>
        )}

        {tab === 'templates' && (
          <section className="plg-tpl-grid" aria-label="官方插件模板库">
            {templates.map((tpl) => (
              <article key={tpl.id} className="plg-tpl-card">
                <div className="plg-tpl-head">
                  <div>
                    <h3>{tpl.name}</h3>
                    <small>
                      v{tpl.version} · {tpl.author}
                    </small>
                  </div>
                  <div className="plg-tpl-tags">
                    {tpl.tags.map((tag) => (
                      <span key={tag} className="plg-tag">
                        {tag}
                      </span>
                    ))}
                  </div>
                </div>
                <p className="plg-tpl-desc">{tpl.description}</p>
                {previewTpl === tpl.id && <pre className="plg-tpl-code">{tpl.code}</pre>}
                <div className="plg-tpl-actions">
                  <button
                    type="button"
                    className="btn-text"
                    onClick={() => setPreviewTpl((cur) => (cur === tpl.id ? null : tpl.id))}
                  >
                    {previewTpl === tpl.id ? '收起源码' : '预览源码'}
                  </button>
                  <button
                    type="button"
                    className={tpl.installed ? 'btn' : 'btn btn-primary'}
                    disabled={busy}
                    onClick={() => {
                      if (tpl.installed) {
                        const found = plugins.find((p) => p.name === tpl.name)
                        if (found) syncEditor(found)
                        go({ view: 'plugins', tab: 'installed' })
                      } else {
                        void handleInstallTemplate(tpl.id)
                      }
                    }}
                  >
                    {tpl.installed ? '已安装 · 去编辑' : '一键安装'}
                  </button>
                </div>
              </article>
            ))}
          </section>
        )}

        {tab === 'guide' && (
          <section className="plg-guide" aria-label="插件开发指南">
            <div className="ob-card">
              <h2>5 分钟写出你的第一个 Puffin 插件</h2>
              <p className="plg-guide-sub">
                Puffin 采用与 <strong>pi / DeepSeek Harness</strong> 一致的极简扩展模型：零第三方依赖，在{' '}
                <code>~/.puffin/plugins/&lt;name&gt;/</code>（或仓库内 <code>.puffin/plugins/&lt;name&gt;/</code>）放置{' '}
                <code>plugin.json</code> 与 <code>plugin.py</code>，导出一个 <code>setup(api)</code> 函数即可接入全部运行时能力。
              </p>
              <pre className="plg-tpl-code">{API_COOKBOOK}</pre>
            </div>
            <div className="plg-guide-cards">
              <article className="ob-card">
                <h3>安全隔离模型</h3>
                <p>
                  用户目录 <code>~/.puffin/plugins/</code> 下的插件默认信任；来自外部仓库的 <code>.puffin/plugins/</code> 默认{' '}
                  <strong>仅发现不执行</strong>，必须在界面点击「信任并启用」或通过 CLI 传入 <code>--allow-repo-plugins</code>{' '}
                  才会加载。插件不可覆盖内置工具，且四阶段运行期会锁定 <code>.puffin/plugins</code> 写入保护。
                </p>
              </article>
              <article className="ob-card">
                <h3>CLI 快捷参数</h3>
                <p>
                  <code>python -m puffin --list-plugins</code> 查看所有已加载扩展；
                  <code>--plugin todo-radar</code> 限定仅加载指定插件；
                  <code>--no-plugins</code> 临时关闭全部插件；REPL 交互模式下输入 <code>/plugins</code> 或任意插件斜杠命令即可触发。
                </p>
              </article>
            </div>
          </section>
        )}
      </div>
    </main>
  )
}
