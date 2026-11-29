import { gateway, href } from '../store'
import type { Approval, Run } from '../types'

const NAME = { plan: '计划', publish: '发布', tool: '操作' } as const
const DONE = { pending: '', approved: '已批准', rejected: '已拒绝', timed_out: '超时未处理，已按拒绝处理' } as const

function Timer({ a, now }: { a: Approval; now: number }) {
  const left = Math.max(0, a.timeoutSec * 1000 - (now - a.requestedAt))
  const m = Math.floor(left / 60000)
  const s = String(Math.floor((left % 60000) / 1000)).padStart(2, '0')
  return (
    <span className="t-ask-timer" role="timer" aria-label={`剩余 ${m} 分 ${s} 秒，超时自动拒绝`}>
      {m}:{s} 后自动拒绝
    </span>
  )
}

function AskButtons({ a, now }: { a: Approval; now: number }) {
  return (
    <div className="t-ask-row">
      <button className="btn btn-primary" aria-keyshortcuts="Y" onClick={() => gateway.decide(a.id, true)}>
        {a.category === 'publish' ? '批准发布' : a.category === 'plan' ? '批准计划' : '批准'}
        <kbd>Y</kbd>
      </button>
      <button className="btn" aria-keyshortcuts="N" onClick={() => gateway.decide(a.id, false)}>
        拒绝
        <kbd>N</kbd>
      </button>
      <Timer a={a} now={now} />
    </div>
  )
}

// 审批卡是对话里唯一用琥珀色、唯一放主按钮的地方：轮到你做决定了。
export function ApprovalBlock({ a, now, run }: { a: Approval; now: number; run: Run }) {
  if (a.status !== 'pending')
    return (
      <p className="t-decided" data-status={a.status}>
        {NAME[a.category]}
        {DONE[a.status]}
      </p>
    )

  if (a.category === 'plan') {
    const plan = run.plan
    return (
      <section className="t-ask" aria-label="计划待你批准">
        <p className="t-ask-title">批准这个计划后，puffin 才会开始改代码</p>
        {run.phased && plan && <p className="t-ask-detail">{plan.goal}</p>}
        {plan ? (
          <ol className="t-ask-steps">
            {plan.subtasks.map((s) => (
              <li key={s.id}>
                <span>{s.title}</span>
                <span className="t-ask-meta">{run.phased ? `${s.files.join('、')} · 验收：${s.acceptance}` : `${s.files.length} 个文件`}</span>
              </li>
            ))}
          </ol>
        ) : (
          <p className="t-ask-detail">{a.detail}</p>
        )}
        {run.phased && plan && <p className="t-ask-detail">测试：<code>{plan.test_command}</code><br />文档：{plan.docs_to_update.join('、') || '无需更新'}</p>}
        <AskButtons a={a} now={now} />
        <a className="t-ask-link" href={href({ view: 'run', id: a.runId, tab: 'plan' })}>
          看每一步的验收标准
        </a>
      </section>
    )
  }

  if (a.category === 'publish') {
    return (
      <section className="t-ask" aria-label="发布待你批准">
        <p className="t-ask-title">批准后推送分支，并开一个草稿 {run.provider==='gitlab'?'MR':'PR'}</p>
        {run.plan ? (
          <p className="t-ask-detail">
            把 <code>puffin/{run.id}</code> 推到 {run.repoId}，目标分支 <code>{run.base}</code>。PR 始终是草稿，合并仍由你决定。
          </p>
        ) : <p className="t-ask-detail" style={{whiteSpace:'pre-line'}}>{a.detail}</p>}
        <AskButtons a={a} now={now} />
        <a className="t-ask-link" href={href({ view: 'run', id: a.runId, tab: 'pr' })}>
          先看 PR 描述
        </a>
      </section>
    )
  }

  return (
    <section className="t-ask" aria-label="操作待你批准">
      <p className="t-ask-title">{a.title}</p>
      <p className="t-ask-detail">{a.detail}</p>
      <AskButtons a={a} now={now} />
    </section>
  )
}
