import { useEffect, useRef, useState } from 'react'
import { allowed } from '../mock/gateway'
import { clampEffortToPreset, resolveModelEffortPreset } from '../modelEffort'
import { getSettings, updateSettings, useSettings } from '../settings'
import { consumePendingDraft, gateway, go, realMode, useGateway } from '../store'
import type { ApprovalMode, ModelProfile, ModelReasoningEffort, TestLockMode } from '../types'
import { ModelEffortPicker } from './ModelEffortPicker'

function parseCrashToTask(raw: string): { summary: string; task: string } {
  const lines = raw.trim().split(/\r?\n/).filter((l) => l.trim())
  const locations = new Set<string>()
  for (const line of lines) {
    const py = line.match(/File "([^"]+)", line (\d+)/)
    if (py) locations.add(`${py[1].replace(/\\/g, '/')}:${py[2]}`)
    const js = line.match(/\(?([\w./\\-]+\.(?:ts|tsx|js|jsx|mjs|cjs|py|go|rs)):(\d+)(?::\d+)?\)?/)
    if (js) locations.add(`${js[1].replace(/\\/g, '/')}:${js[2]}`)
  }
  const errLine =
    [...lines].reverse().find((l) => /(?:Error|Exception|FAILED|panic:|error\[E\d+\]):?/i.test(l)) ??
    lines.at(-1) ??
    '运行时异常'
  const summary = errLine.trim().slice(0, 96)
  const locList = [...locations].slice(0, 6)
  const locText = locList.length > 0 ? `\n定位线索：${locList.map((x) => `\`${x}\``).join('、')}` : ''
  const excerpt = lines.slice(-18).join('\n').slice(0, 1600)
  return {
    summary,
    task: `定位并修复以下报错根因，补充针对性回归单元测试防止复发：${locText}\n\n关键报错摘要：${summary}\n\n原始堆栈/日志片段：\n\`\`\`\n${excerpt}\n\`\`\``,
  }
}

const MODES: { id: ApprovalMode; title: string; text: string }[] = [
  { id: 'ask', title: '每步确认', text: '计划和发布前都停下来等你批准' },
  { id: 'auto', title: '自动推进', text: '计划自动放行，发布要另外勾选' },
  { id: 'never', title: '只在本地提交', text: '不推送、不开 PR，改动留在 worktree' },
]

const LOCK_MODES: { id: TestLockMode; title: string; text: string }[] = [
  { id: 'audit', title: '防假测试：提醒', text: '发现偷改旧测试或新增无效假测试时在审阅页标出提醒' },
  { id: 'strict', title: '防假测试：拦截', text: '发现改坏旧测试或写假测试时，直接禁止推送和提 PR' },
  { id: 'off', title: '防假测试：跳过', text: '本次只跑项目常规测试，不做额外复核' },
]

const EXAMPLES = [
  '把 GET /v1/invoices 从页码分页改成游标分页，旧参数保留一个版本并标记弃用',
  '给导出 CSV 的接口加上按日期范围过滤，并补测试',
  '修复 README 里过时的本地启动步骤',
]

// 新任务：页面中间一个问题、一个输入框。仓库、分支和审批方式是输入框里的一行小选项。
export function NewTask({ preset }: { preset?: string }) {
  const { repos, allowlist } = useGateway()
  const settings = useSettings()
  const [initialDraft] = useState(() => consumePendingDraft(preset))
  const [typedUrl, setUrl] = useState<string | undefined>(() => initialDraft?.repoId)
  const url = typedUrl ?? preset ?? repos[0]?.id ?? ''
  const [sending, setSending] = useState(false)
  const [task, setTask] = useState(() => initialDraft?.task ?? '')
  const [issueRef, setIssueRef] = useState<{ number: number; title?: string; url?: string } | undefined>(() =>
    initialDraft?.issueNumber ? { number: initialDraft.issueNumber, title: initialDraft.issueTitle, url: initialDraft.issueUrl } : undefined,
  )
  const [sourceLabel, setSourceLabel] = useState<string | undefined>(() => initialDraft?.sourceLabel)
  const [mode, setMode] = useState<ApprovalMode>(() => getSettings().defaultApprovalMode)
  const [testLock, setTestLock] = useState<TestLockMode>(() => getSettings().defaultTestLock)
  const [blindReview, setBlindReview] = useState<TestLockMode>(() => getSettings().defaultBlindReview)
  const [refereeModelId, setRefereeModelId] = useState('')
  const [planWithReferee, setPlanWithReferee] = useState(false)
  const [showCrashBox, setShowCrashBox] = useState(false)
  const [crashRaw, setCrashRaw] = useState('')
  const [publish, setPublish] = useState(() => getSettings().defaultAutoPublish)
  const [base, setBase] = useState(() => initialDraft?.base ?? '')
  const [models, setModels] = useState<ModelProfile[]>([])
  const [modelId, setModelId] = useState('')
  const [error, setError] = useState('')
  const box = useRef<HTMLTextAreaElement>(null)

  useEffect(() => {
    if (!initialDraft?.task || !box.current) return
    box.current.style.height = 'auto'
    box.current.style.height = `${Math.min(box.current.scrollHeight, 220)}px`
  }, [initialDraft])

  useEffect(() => {
    if (!gateway.models) return
    let cancelled = false
    void gateway.models
      .list()
      .then((res) => {
        if (!cancelled) setModels(res.models)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  // 输入框里只显示 owner/repo，也接受粘贴完整的 https://github.com/... 地址。
  const m = url.trim().match(/^(?:https:\/\/github\.com\/)?([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/)
  const known = repos.find(r=>r.provider==='gitlab' && r.id===url.trim().replace(/^https:\/\//,'').replace(/\/?$/,'').replace(/\.git$/,''))
  const repoId = known?.id ?? (m ? `${m[1]}/${m[2]}` : '')
  const repo = repos.find((r) => r.id === repoId)
  const effectiveBase = base || repo?.defaultBranch || (realMode && repo && repo.host !== 'local' ? '' : 'main')
  const readOnly=repo?.permissions?.push===false
  const willPublish = !readOnly && (mode === 'ask' || (mode === 'auto' && publish))

  let urlNote = ''
  if (!repoId) urlNote = '填 owner/repo，或者粘贴 GitHub 仓库地址。'
  else if (!(repo?.allowlisted ?? allowed(repoId, allowlist))) urlNote = `${repoId} 不在白名单 ${allowlist.join('、')} 内，Gateway 会拒绝这次提交。`
  else if (!repo) urlNote = realMode ? 'Gateway 未注册这个项目。' : '演示环境只预置了左侧的三个仓库。'

  const ready = Boolean(task.trim()) && Boolean(repo) && (realMode || !urlNote) && !sending
  const fit = (el: HTMLTextAreaElement) => {
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 220)}px`
  }
  const pick = (x: string) => {
    setTask(x)
    requestAnimationFrame(() => {
      if (!box.current) return
      fit(box.current)
      box.current.focus()
    })
  }
  const activeModel = models.find((m) => m.id === modelId) ?? models.find((m) => m.isDefault) ?? models[0]
  const activePreset = resolveModelEffortPreset(activeModel)
  const effectiveEffort: ModelReasoningEffort = clampEffortToPreset(settings.reasoningEffort, activePreset, activeModel?.defaultEffort)

  const submit = async () => {
    if (sending) return
    if (!task.trim()) return setError('先写下要做什么。')
    if (!repoId || !repo) return setError(urlNote)
    setSending(true)
    const res = await gateway.create({
      repoId,
      base: effectiveBase,
      task: task.trim(),
      approvalMode: mode,
      publish: willPublish,
      ...(settings.expTestLock && testLock !== 'off' && { testLock }),
      ...(settings.expBlindReview && blindReview !== 'off' && { blindReview }),
      ...(settings.expBlindReview && refereeModelId && { refereeModelId }),
      ...(settings.expBlindReview && refereeModelId && planWithReferee && { planWithReferee: true }),
      ...(modelId && { modelId }),
      ...(activePreset !== 'none' && { reasoningEffort: effectiveEffort }),
      ...(issueRef && { issueNumber: issueRef.number }),
    })
    setSending(false)
    if (!res.ok) return setError(res.error)
    go({ view: 'run', id: res.id, tab: 'steps' })
  }
  const hint = error || urlNote || (readOnly?'仓库只读，改动将保留在本地。':'')
  return (
    <section className="t nt" aria-label="新任务">
      <div className="nt-center">
        <div className="nt-hero">
          <h1 className="nt-title">要 puffin 做什么？</h1>
          <p className="nt-sub">
            本地独立分支执行 · 自由切换模型 · 可控交付 PR
            {' · '}
            <a href="#/settings/labs" style={{ color: 'var(--text-2)', textDecoration: 'none' }}>
              实验性功能 ↗
            </a>
            {settings.expWorktreeArena && (
              <>
                {' · '}
                <a href="#/arena" style={{ color: 'var(--text-2)', textDecoration: 'none' }}>
                  双模型对比 ↗
                </a>
              </>
            )}
          </p>
        </div>
        <div style={{ marginBottom: 10 }}>
          <button type="button" className="btn" onClick={() => setShowCrashBox((v) => !v)}>
            {showCrashBox ? '收起报错输入框' : '粘贴报错日志自动建任务'}
          </button>
          {showCrashBox && (
            <div style={{ marginTop: 8, padding: 10, border: '1px solid var(--line)', borderRadius: 8, background: 'var(--surface)', display: 'flex', flexDirection: 'column', gap: 8 }}>
              <textarea
                rows={4}
                value={crashRaw}
                placeholder="粘贴 Python Traceback、Node/TS 堆栈、Go panic 或测试失败输出…"
                style={{ width: '100%', padding: 8, border: '1px solid var(--line)', borderRadius: 6, background: 'var(--bg)', color: 'var(--text)', fontSize: 12 }}
                onChange={(e) => setCrashRaw(e.target.value)}
              />
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={!crashRaw.trim()}
                  onClick={() => {
                    const parsed = parseCrashToTask(crashRaw)
                    pick(parsed.task)
                    setSourceLabel(`报错日志解析 · ${parsed.summary.slice(0, 36)}`)
                    setShowCrashBox(false)
                    setCrashRaw('')
                  }}
                >
                  提取文件行号并填入任务
                </button>
              </div>
            </div>
          )}
        </div>
        <form
          className="composer nt-composer"
          onSubmit={(e) => {
            e.preventDefault()
            submit()
          }}
        >
          {(issueRef || sourceLabel) && (
            <div className="nt-context">
              {issueRef ? (
                <span className="nt-context-chip">
                  <span>
                    关联 Issue #{issueRef.number}
                    {issueRef.title ? ` · ${issueRef.title}` : ''}
                  </span>
                  <button
                    type="button"
                    className="nt-context-clear"
                    aria-label="取消关联 Issue"
                    title="取消关联 Issue"
                    onClick={() => setIssueRef(undefined)}
                  >
                    ×
                  </button>
                </span>
              ) : (
                sourceLabel && (
                  <span className="nt-context-chip">
                    <span>来源：{sourceLabel}</span>
                    <button
                      type="button"
                      className="nt-context-clear"
                      aria-label="移除来源标记"
                      onClick={() => setSourceLabel(undefined)}
                    >
                      ×
                    </button>
                  </span>
                )
              )}
              {issueRef && <span className="nt-context-hint">交付草稿 PR 时自动附加 Issue 关联</span>}
            </div>
          )}
          <textarea
            ref={box}
            rows={3}
            value={task}
            autoFocus
            placeholder="描述目标和必须保留的旧行为，比如：把列表接口改成游标分页，旧参数保留一个版本"
            aria-label="要做什么"
            onChange={(e) => {
              setTask(e.target.value)
              setError('')
              fit(e.target)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault()
                submit()
              }
            }}
          />
          <div className="nt-row">
            <label className="nt-opt nt-repo" title="已注册仓库">
              <span className="sr-only">仓库</span>
              <input list="known-repos" value={url} onChange={(e) => { setUrl(e.target.value); setError('') }} spellCheck={false} autoComplete="off" aria-describedby="nt-note" />
            </label>
            <datalist id="known-repos">
              {repos.map((r) => (
                <option key={r.id} value={r.id} />
              ))}
            </datalist>
            <label className="nt-opt nt-base" title="从哪个分支切出">
              <span className="sr-only">基线分支</span>
              <input value={base} placeholder={repo?.defaultBranch || '默认分支'} onChange={(e) => setBase(e.target.value)} spellCheck={false} />
            </label>
            <label className="nt-opt" title={MODES.find((x) => x.id === mode)?.text}>
              <span className="sr-only">审批方式</span>
              <select value={mode} onChange={(e) => setMode(e.target.value as ApprovalMode)}>
                {MODES.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.title}
                  </option>
                ))}
              </select>
            </label>
            {settings.expTestLock && (
              <label className="nt-opt" title={LOCK_MODES.find((x) => x.id === testLock)?.text}>
                <span className="sr-only">防假测试检查</span>
                <select value={testLock} onChange={(e) => setTestLock(e.target.value as TestLockMode)}>
                  {LOCK_MODES.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.title}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {settings.expBlindReview && (
              <>
                <label className="nt-opt" title="用独立模型只看最终改动审查代码">
                  <span className="sr-only">独立审查</span>
                  <select value={blindReview} onChange={(e) => setBlindReview(e.target.value as TestLockMode)}>
                    <option value="audit">独立审查：提醒</option>
                    <option value="strict">独立审查：拦截</option>
                    <option value="off">独立审查：跳过</option>
                  </select>
                </label>
                {models.length > 0 && blindReview !== 'off' && (
                  <label className="nt-opt nt-model" title="选择用来独立审代码的模型（建议选和写代码不同的模型）">
                    <span className="sr-only">审查模型</span>
                    <select value={refereeModelId} onChange={(e) => setRefereeModelId(e.target.value)}>
                      <option value="">审查模型 · 同模型独立上下文</option>
                      {models.map((item) => (
                        <option key={item.id} value={item.id}>
                          审查 · {item.name}（{item.model}）
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                {refereeModelId && blindReview !== 'off' && (
                  <label className="nt-check" title="开启后做方案规划时也用审查模型，写代码仍用工作模型以省费用">
                    <input type="checkbox" checked={planWithReferee} onChange={(e) => setPlanWithReferee(e.target.checked)} />
                    规划也用审查模型
                  </label>
                )}
              </>
            )}
            <ModelEffortPicker
              models={models}
              selectedModelId={modelId}
              effort={effectiveEffort}
              fallbackLabel={realMode ? '默认模型' : 'mock-script'}
              onSelectModel={(nextId, nextEffort) => {
                setModelId(nextId)
                updateSettings({ reasoningEffort: nextEffort })
              }}
              onSelectEffort={(nextEffort) => updateSettings({ reasoningEffort: nextEffort })}
            />
            {mode === 'auto' && (
              <label className="nt-check">
                <input type="checkbox" disabled={readOnly} checked={!readOnly && publish} onChange={(e) => setPublish(e.target.checked)} />
                通过后开 {repo?.provider==='gitlab'?'MR':'PR'}
              </label>
            )}
            <button type="submit" className="composer-btn" data-ready={ready} disabled={!ready} aria-label="开始" title="开始（Enter）">
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M8 13V3M3.5 7.5 8 3l4.5 4.5" />
              </svg>
            </button>
          </div>
        </form>
        <p id="nt-note" className="nt-note" data-warn={Boolean(hint) || undefined} role={error ? 'alert' : undefined}>
          {hint || (realMode ? (repo && repo.host !== 'local' && willPublish ? `改动提交后可发布为草稿 ${repo.provider==='gitlab'?'MR':'PR'}。` : '改动保留在独立 worktree。') : willPublish ? `${MODES.find((x) => x.id === mode)?.text}。测试没通过、缺测试或缺文档时不会推送。` : `${MODES.find((x) => x.id === mode)?.text}。`)}
        </p>
        <ul className="nt-examples" aria-label="示例任务">
          {EXAMPLES.map((x) => (
            <li key={x}>
              <button type="button" onClick={() => pick(x)}>
                <span>{x}</span>
                <span className="nt-example-arrow" aria-hidden>→</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </section>
  )
}
