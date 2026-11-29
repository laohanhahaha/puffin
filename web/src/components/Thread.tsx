import { useEffect, useRef, useState } from 'react'
import { STATUS_LABEL } from '../format'
import { useApprovalKeys } from '../keys'
import { gateway, go, href, useNow } from '../store'
import { buildThread, type Msg } from '../thread'
import type { Repo, Run } from '../types'
import { ApprovalBlock } from './ApprovalCard'
import { Activity, ChangesCard, ResultCard, Working } from './Cards'
import { TeamLanes } from './TeamLanes'
import { Composer } from './Composer'

export function ThreadView({ run, repo, reviewing }: { run: Run; repo?: Repo; reviewing: boolean }) {
  const now = useNow()
  const msgs = buildThread(run, repo)
  const pending = run.approvals.find((a) => a.status === 'pending')
  useApprovalKeys(pending?.id)
  const waiting = run.status === 'awaiting_approval'
  const busy = waiting || run.status === 'running' || run.status === 'queued'
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const size = msgs.length + run.steps.length

  // 只有用户本来就停在底部时，新消息才把视图带到底部；往上翻看历史时不打断。
  useEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTo({ top: el.scrollHeight })
  }, [size])

  // 追加要求目前等于基于同一仓库开一次新的运行；在同一分支上续跑属于路线图里的「PR 回合」。
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const follow = async (text: string) => {
    if (sending) return
    setSending(true)
    setError('')
    const res = await gateway.create({ repoId: run.repoId, base: run.base, task: text, approvalMode: run.approvalMode, publish: run.publish })
    setSending(false)
    if (res.ok) go({ view: 'run', id: res.id, tab: 'steps' })
    else setError(res.error)
  }

  const render = (m: Msg) => {
    switch (m.kind) {
      case 'user':
        return (
          <div key={m.id} className="t-user">
            <p>{m.text}</p>
          </div>
        )
      case 'say':
        return (
          <p key={m.id} className="t-say" data-tone={m.tone}>
            {m.text}
          </p>
        )
      case 'activity':
        return <Activity key={m.id} m={m} />
      case 'changes':
        return <ChangesCard key={m.id} run={run} files={m.files} />
      case 'approval':
        return <ApprovalBlock key={m.id} a={m.approval} now={now} run={run} />
      case 'result':
        return <ResultCard key={m.id} run={run} />
      case 'working':
        return <Working key={m.id} run={run} />
    }
  }

  const canReview = Boolean(run.plan || run.changes || run.verification)

  return (
    <section className="t" aria-label="对话">
      <header className="t-head">
        {run.workflow && <a href={`#/workflows/${run.workflow.id}`}>属于流程 {run.workflow.name} 的 {run.workflow.node} 节点</a>}
        {run.parentId && <a href={href({view:'run',id:run.parentId,tab:'steps'})}>返回父运行</a>}
        {run.followUpOf && <a href={href({view:'run', id:run.followUpOf, tab:'pr'})}>
          PR #{run.prNumber} 第 {run.round} 轮评审回合 · 返回原会话
        </a>}
        <a className="t-repo" href={href({ view: 'repo', id: run.repoId })}>
          {run.repoId}
        </a>
        {run.trigger && <span className="t-status">来自 {run.trigger.kind === 'pr_comment' ? 'PR' : 'issue'} #{run.trigger.issue}，@{run.trigger.author}</span>}
        {!run.trigger && run.issueNumber && <span className="t-status">关联 Issue #{run.issueNumber}</span>}
        <span className="t-status">{run.sandbox === 'docker' ? 'Docker 隔离，无网络' : '未隔离（宿主机执行）'}</span>
        <span className="t-status" data-status={run.status}>
          {run.status==='delivered' && (run.provider ?? run.changes?.provider)==='gitlab' ? '已开草稿 MR' : STATUS_LABEL[run.status]}
        </span>
        {canReview && (
          <a className="t-toggle" aria-pressed={reviewing} href={href({ view: 'run', id: run.id, tab: reviewing ? 'steps' : 'diff' })}>
            {reviewing ? '收起审阅' : '审阅'}
          </a>
        )}
      </header>
      <div
        className="t-scroll"
        ref={scroller}
        onScroll={(e) => {
          const el = e.currentTarget
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
        }}
      >
        <div className="t-col">{msgs.map(render)}<TeamLanes run={run} /></div>
      </div>
      {!run.parentId && <div className="t-foot">
        {error && <p role="alert">{error}</p>}
        <Composer
          busy={busy}
          disabled={busy || sending}
          placeholder={waiting ? '先在上面批准或拒绝' : busy ? 'puffin 正在处理…' : '继续提要求，会基于同一仓库开一次新的运行'}
          onSubmit={follow}
          onStop={() => gateway.cancel(run.id)}
        />
      </div>}
    </section>
  )
}
