import { StartReview } from './StartReview'
import { compactSeconds, diffStat, shortSha } from '../format'
import { useSettings } from '../settings'
import { gateway, href } from '../store'
import type { Msg } from '../thread'
import type { ChangedFile, Run, Step } from '../types'
import { CopyButton } from './ui'
import { useState } from 'react'

const TOOL: Record<NonNullable<Step['tool']>, string> = {
  load_skill: '读取指令包',
  list_files: '列出',
  read_file: '读取',
  search: '搜索',
  patch_file: '修改',
  write_file: '写入',
  run_shell: '运行',
}

const verb = (s: Step) => (s.tool ? TOOL[s.tool] : s.kind === 'model' ? '思考' : '')

// 一个阶段的原始步骤收成一行，点开看明细。进行中的阶段或开启设置时默认展开。
export function Activity({ m }: { m: Extract<Msg, { kind: 'activity' }> }) {
  const { expandStepsByDefault } = useSettings()
  const [open, setOpen] = useState<boolean | null>(null)
  const shown = open ?? (m.live || expandStepsByDefault)
  const failed = m.steps.filter((s) => s.status === 'error').length
  return (
    <div className="t-act" data-live={m.live}>
      <button className="t-act-head" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        {m.title}
        <span className="t-act-count">
          {m.steps.length} 步{failed ? `，${failed} 步出错` : ''}
        </span>
        <span className="t-chev" aria-hidden />
      </button>
      {shown && (
        <ol className="t-act-list">
          {m.steps.map((s) => (
            <li key={s.id} data-status={s.status}>
              <span className="t-act-verb">{verb(s)}</span>
              <span className="t-act-title" data-code={Boolean(s.tool)}>
                {s.title}
              </span>
              <span className="t-act-dur">{s.status === 'running' ? '' : compactSeconds(s.durationMs)}</span>
              {s.status === 'error' && s.output && <pre className="t-act-out">{s.output}</pre>}
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

// 改动摘要：一行字，点开右侧审阅面板。
export function ChangesCard({ run, files }: { run: Run; files: ChangedFile[] }) {
  const st = diffStat(files)
  return (
    <a className="t-changes" href={href({ view: 'run', id: run.id, tab: 'diff' })}>
      <span>
        改了 {st.files} 个文件
        <span className="t-changes-stat">
          <ins>+{st.add}</ins> <del>−{st.del}</del>
        </span>
      </span>
      <span className="t-changes-go">查看改动</span>
    </a>
  )
}

function ResumeControl({ run }: { run: Run }) {
  const budget = run.resumeBudget
  const [steps, setSteps] = useState(String((budget?.stepLimit ?? 0) + 60))
  const [tokens, setTokens] = useState(String((budget?.tokenLimit ?? 0) + 200000))
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  return <form onSubmit={async event => {
    event.preventDefault()
    setBusy(true); setError('')
    try { await gateway.resume(run.id, budget ? {maxRunSteps:Number(steps), maxRunTokens:Number(tokens)} : {}) }
    catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy(false) }
  }}>
    {budget && <><label>总步数上限 <input type="number" min="1" max="100000" required value={steps} onChange={e=>setSteps(e.target.value)} /></label>
      <label>总 token 上限 <input type="number" min="1" max="50000000" required value={tokens} onChange={e=>setTokens(e.target.value)} /></label></>}
    <button type="submit" className="btn btn-primary" disabled={busy}>从检查点续跑</button>
    {error && <p role="alert">{error}</p>}
  </form>
}

export function ResultCard({ run }: { run: Run }) {
  const c = run.changes
  const d = run.delivery
  const lab = (c?.provider ?? run.provider)==='gitlab'
  if (c?.pr_url && (d?.kind === 'pr' || d?.kind === 'pr_update' || !run.followUpOf))
    return (
      <div className="t-result" data-tone="good">
        <p className="t-result-title">{d?.kind === 'pr_update' ? '已更新' : '已开草稿'} {lab?'MR !':'PR #'}{c.pr_number}</p>
        <p className="t-result-meta">
          分支 <code>puffin/{run.followUpOf ?? run.id}</code> 已推送到 {run.repoId}，合并前由你在 {lab?'GitLab':'GitHub'} 上把它转为正式 {lab?'MR':'PR'}。
        </p>
        <div className="t-result-actions">
          <a className="btn btn-primary" href={c.pr_url} target="_blank" rel="noreferrer">
            在 {lab?'GitLab':'GitHub'} 打开
          </a>
          <a className="btn" href={href({ view: 'run', id: run.id, tab: 'pr' })}>
            查看 {lab?'MR':'PR'} 描述
          </a>
          {!lab && gateway.followUp && run.phased && run.status === 'delivered' && d?.kind === 'pr' && <StartReview run={run} />}
        </div>
      </div>
    )
  const tone = run.status === 'delivered_local' ? 'warn' : 'bad'
  return (
    <div className="t-result" data-tone={tone}>
      <p className="t-result-title">{run.status === 'cancelled' ? '已停止' : run.status === 'failed' ? '运行失败' : c?.pushed_at ? `分支已推送，草稿 ${lab?'MR':'PR'} 未创建` : '只做了本地提交，没有推送'}</p>
      <p className="t-result-meta">{d?.reason ?? '这次运行已结束。'}</p>
      {c?.head_sha && (
        <p className="t-result-meta">
          本地提交 <code>{shortSha(c.head_sha)}</code>，分支 <code>puffin/{run.id}</code>
        </p>
      )}
      {d?.manualCommands && <pre className="t-cmds">{d.manualCommands.join('\n')}</pre>}
      <div className="t-result-actions">
        {run.checkpoint && <ResumeControl key={`${run.id}-${run.checkpoint.at}`} run={run} />}
        {d?.manualCommands && <CopyButton text={d.manualCommands.join('\n')} label="复制发布命令" />}
      </div>
    </div>
  )
}

export function Working({ run }: { run: Run }) {
  const cur = [...run.steps].reverse().find((s) => s.status === 'running')
  return (
    <p className="t-working" role="status">
      <span className="t-dot" aria-hidden />
      {cur ? (
        <>
          {verb(cur)} <span className="t-working-code">{cur.title}</span>
        </>
      ) : (
        '正在准备…'
      )}
    </p>
  )
}
