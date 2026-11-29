import { useEffect, useRef, useState } from 'react'
import { allowed } from '../mock/gateway'
import { getSettings } from '../settings'
import { consumePendingDraft, gateway, go, realMode, useGateway } from '../store'
import type { ApprovalMode, ModelProfile } from '../types'

const MODES: { id: ApprovalMode; title: string; text: string }[] = [
  { id: 'ask', title: '每步确认', text: '计划和发布前都停下来等你批准' },
  { id: 'auto', title: '自动推进', text: '计划自动放行，发布要另外勾选' },
  { id: 'never', title: '只在本地提交', text: '不推送、不开 PR，改动留在 worktree' },
]

const EXAMPLES = [
  '把 GET /v1/invoices 从页码分页改成游标分页，旧参数保留一个版本并标记弃用',
  '给导出 CSV 的接口加上按日期范围过滤，并补测试',
  '修复 README 里过时的本地启动步骤',
]

// 新任务：页面中间一个问题、一个输入框。仓库、分支和审批方式是输入框里的一行小选项。
export function NewTask({ preset }: { preset?: string }) {
  const { repos, allowlist } = useGateway()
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
      ...(modelId && { modelId }),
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
          <p className="nt-sub">在独立 Git worktree 中规划、改动、验证并交付草稿 PR</p>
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
            {models.length > 0 && (
              <label className="nt-opt nt-model" title="工作模型（可在「设置 → 模型配置」增删或修改中转地址）">
                <span className="sr-only">工作模型</span>
                <select value={modelId} onChange={(e) => setModelId(e.target.value)}>
                  <option value="">
                    {models.find((x) => x.isDefault) ? `默认 · ${models.find((x) => x.isDefault)!.name}` : '默认模型'}
                  </option>
                  {models.map((item) => (
                    <option key={item.id} value={item.id}>
                      {item.name}（{item.model}）
                    </option>
                  ))}
                </select>
              </label>
            )}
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
