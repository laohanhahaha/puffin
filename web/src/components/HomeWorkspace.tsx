import { useEffect, useRef, useState } from 'react'
import { clampEffortToPreset, resolveModelEffortPreset } from '../modelEffort'
import { enabledLabsCount, getSettings, updateSettings, useSettings } from '../settings'
import { gateway, go, href, realMode, setWorkspace, useGateway } from '../store'
import type { ApprovalMode, ModelProfile, ModelReasoningEffort, PluginCommandSummary, TestLockMode } from '../types'
import { ModelEffortPicker } from './ModelEffortPicker'

const RECOMMENDED_PROMPTS = [
  '排查最近失败的测试并补全边界用例',
  '梳理核心模块依赖并整理重构优化建议',
  '核对关键接口实现与 README 文档是否一致',
  '审查近期高风险改动并补充回归测试',
]

export function HomeWorkspace({ activeRepo }: { activeRepo?: string }) {
  const { repos, connected } = useGateway()
  const settings = useSettings()
  const labsOn = enabledLabsCount(settings)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const [selectedRepo, setSelectedRepo] = useState('')
  const [task, setTask] = useState('')
  const [mode, setMode] = useState<ApprovalMode>(() => getSettings().defaultApprovalMode)
  const [testLock, setTestLock] = useState<TestLockMode>(() => getSettings().defaultTestLock)
  const [models, setModels] = useState<ModelProfile[]>([])
  const [modelId, setModelId] = useState('')
  const [fallbackModel, setFallbackModel] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [pluginCommands, setPluginCommands] = useState<PluginCommandSummary[]>([])

  useEffect(() => {
    let cancelled = false
    if (gateway.plugins) {
      void gateway.plugins
        .list(activeRepo)
        .then((snap) => {
          if (!cancelled) setPluginCommands(snap.commands)
        })
        .catch(() => {})
    }
    if (gateway.models) {
      void gateway.models
        .list()
        .then((res) => {
          if (cancelled) return
          setModels(res.models)
          const def = res.models.find((m) => m.isDefault)
          if (def) setModelId((cur) => cur || def.id)
        })
        .catch(() => {})
    }
    if (gateway.getSettings) {
      void gateway
        .getSettings()
        .then((rt) => {
          if (!cancelled) setFallbackModel(rt.modelName ?? rt.model ?? '')
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
    }
  }, [activeRepo])

  const repoId = selectedRepo || activeRepo || repos[0]?.id || ''
  const targetRepo = repos.find((r) => r.id === repoId)
  const readOnly = targetRepo?.permissions?.push === false
  const canSubmit = Boolean(!sending && task.trim() && targetRepo)
  const activeModel = models.find((m) => m.id === modelId) ?? models.find((m) => m.isDefault) ?? models[0]
  const activePreset = resolveModelEffortPreset(activeModel)
  const effectiveEffort: ModelReasoningEffort = clampEffortToPreset(settings.reasoningEffort, activePreset, activeModel?.defaultEffort)

  const submit = async () => {
    if (sending) return
    if (!task.trim()) return setError('请先输入想让 Puffin 完成的任务描述。')
    if (!targetRepo) return setError('请先选择项目仓库，或在左下角连接 GitHub 同步仓库。')
    setSending(true)
    setError('')
    const willPublish = !readOnly && (mode === 'ask' || (mode === 'auto' && getSettings().defaultAutoPublish))
    const res = await gateway.create({
      repoId: targetRepo.id,
      base: targetRepo.defaultBranch || 'main',
      task: task.trim(),
      approvalMode: mode,
      publish: willPublish,
      ...(modelId && { modelId }),
      ...(activePreset !== 'none' && { reasoningEffort: effectiveEffort }),
      ...(settings.expTestLock && testLock !== 'off' && { testLock }),
      ...(settings.expBlindReview && settings.defaultBlindReview !== 'off' && { blindReview: settings.defaultBlindReview }),
    })
    setSending(false)
    if (!res.ok) return setError(res.error)
    setTask('')
    go({ view: 'run', id: res.id, tab: 'steps' })
  }

  const pickRecommendation = (text: string) => {
    setTask(text)
    setError('')
    inputRef.current?.focus()
  }

  const recommendations: { key: string; label: string; prefix?: string; fill: string }[] = [
    ...pluginCommands.slice(0, 2).map((cmd) => ({
      key: `cmd:${cmd.plugin}:${cmd.name}`,
      prefix: `/${cmd.name}`,
      label: cmd.description,
      fill: `/${cmd.name} `,
    })),
    ...RECOMMENDED_PROMPTS.map((prompt) => ({
      key: prompt,
      label: prompt,
      fill: prompt,
    })),
  ].slice(0, 4)

  return (
    <main className="ob-shell hm-shell" aria-label="工作台首页">
      <div className="hm-stage">
        <h1 className="hm-heading">我们要做什么？</h1>

        <div className="hm-dock">
          <form
            className="hm-dock-card"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <textarea
              ref={inputRef}
              rows={2}
              value={task}
              placeholder="向 Puffin 描述你的研发任务…"
              aria-label="任务描述"
              onChange={(e) => {
                setTask(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />

            <div className="hm-dock-bar">
              <div className="hm-dock-left">
                <a
                  className="hm-dock-plus"
                  href={href({ view: 'new', repo: repoId || undefined })}
                  title="打开完整任务表单（可指定分支、粘贴报错日志、选审查模型）"
                  aria-label="打开完整任务表单"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                    <path d="M8 3.2v9.6M3.2 8h9.6" />
                  </svg>
                </a>

                <label className="hm-inline-pick" title="审批策略">
                  <span className="sr-only">审批策略</span>
                  <select value={mode} onChange={(e) => setMode(e.target.value as ApprovalMode)}>
                    <option value="ask">每步确认</option>
                    <option value="auto">自动推进</option>
                    <option value="never">仅本地提交</option>
                  </select>
                </label>

                {settings.expTestLock && (
                  <label className="hm-inline-pick" title="提交前复核旧测试并检查新测试是否有效">
                    <span className="sr-only">防假测试检查</span>
                    <select value={testLock} onChange={(e) => setTestLock(e.target.value as TestLockMode)}>
                      <option value="audit">防假测试 · 提醒</option>
                      <option value="strict">防假测试 · 拦截</option>
                      <option value="off">防假测试 · 跳过</option>
                    </select>
                  </label>
                )}
              </div>

              <div className="hm-dock-right">
                <ModelEffortPicker
                  models={models}
                  selectedModelId={modelId}
                  effort={effectiveEffort}
                  fallbackLabel={fallbackModel || (realMode ? '默认模型' : 'mock-script')}
                  onSelectModel={(nextId, nextEffort) => {
                    setModelId(nextId)
                    updateSettings({ reasoningEffort: nextEffort })
                  }}
                  onSelectEffort={(nextEffort) => updateSettings({ reasoningEffort: nextEffort })}
                />

                <button
                  type="submit"
                  className="hm-send-btn"
                  data-ready={canSubmit || undefined}
                  disabled={!canSubmit}
                  aria-label="发送任务"
                  title={targetRepo ? '发送（Enter）' : '请先选择项目仓库'}
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M8 12.5V3.8M4.2 7.4 8 3.6l3.8 3.8" />
                  </svg>
                </button>
              </div>
            </div>
          </form>

          <div className="hm-dock-tray">
            <div className="hm-tray-left">
              {repos.length > 0 ? (
                <label className="hm-tray-item hm-tray-select" title="选择目标项目仓库">
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M2 4.4A1.3 1.3 0 0 1 3.3 3.1h3l1.3 1.4h5.1A1.3 1.3 0 0 1 14 5.8v5.8a1.3 1.3 0 0 1-1.3 1.3H3.3A1.3 1.3 0 0 1 2 11.6V4.4Z" />
                  </svg>
                  <select
                    value={repoId}
                    onChange={(e) => {
                      setSelectedRepo(e.target.value)
                      setWorkspace(e.target.value || undefined)
                    }}
                  >
                    {repos.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.id}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <a className="hm-tray-item" href="#/settings/workspace" title="配置工作空间或连接 GitHub 仓库">
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                    <path d="M2 4.4A1.3 1.3 0 0 1 3.3 3.1h3l1.3 1.4h5.1A1.3 1.3 0 0 1 14 5.8v5.8a1.3 1.3 0 0 1-1.3 1.3H3.3A1.3 1.3 0 0 1 2 11.6V4.4Z" />
                  </svg>
                  <span>选择项目</span>
                </a>
              )}

              <a className="hm-tray-item" href="#/plugins">
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <circle cx="8" cy="8" r="2.3" />
                  <path d="M10.3 8v.9a1.6 1.6 0 1 0 3.2 0V8a5.5 5.5 0 1 0-1.9 4.2" />
                </svg>
                <span>插件</span>
              </a>

              {settings.expWorktreeArena && (
                <a className="hm-tray-item" href="#/arena">
                  <span>双模型对比</span>
                </a>
              )}

              {labsOn > 0 && (
                <a className="hm-tray-item" href="#/settings/labs">
                  <span>Labs {labsOn}/3</span>
                </a>
              )}
            </div>

            <a
              className="hm-tray-env"
              href="#/settings/gateway"
              title={realMode ? (connected ? '本地工作空间 · Gateway 在线' : 'Gateway 重连中') : '本地演示模式'}
              aria-label="运行环境状态"
            >
              <span className="hm-env-dot" data-online={realMode ? connected : true} aria-hidden />
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <rect x="2.2" y="3" width="11.6" height="8" rx="1.2" />
                <path d="M1.5 13h13" />
              </svg>
            </a>
          </div>
        </div>

        {error && (
          <p className="hm-error" role="alert">
            {error}
          </p>
        )}

        <section className="hm-rec" aria-label="为你推荐">
          <p className="hm-rec-label">为你推荐</p>
          <div className="hm-rec-list">
            {recommendations.map((item) => (
              <button
                key={item.key}
                type="button"
                className="hm-rec-item"
                onClick={() => pickRecommendation(item.fill)}
              >
                {item.prefix && <code>{item.prefix}</code>}
                <span>{item.label}</span>
              </button>
            ))}
          </div>
        </section>
      </div>
    </main>
  )
}
