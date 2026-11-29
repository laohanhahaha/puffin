import { href } from '../store'
import { Fragment, useState, type ReactNode } from 'react'
import { shortSha } from '../format'
import { prMarkdown, prTitle } from '../pr'
import type { Run } from '../types'
import { PrRiskGate } from './PrRiskGate'
import { CopyButton } from './ui'

// 只支持 prMarkdown 会用到的子集：二级标题、引用、列表（含任务框）、分隔线、段落、行内代码与粗体。
function inline(text: string): ReactNode[] {
  return text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g).map((p, i) => {
    if (p.length > 2 && p.startsWith('`') && p.endsWith('`')) return <code key={i}>{p.slice(1, -1)}</code>
    if (p.length > 4 && p.startsWith('**') && p.endsWith('**')) return <strong key={i}>{p.slice(2, -2)}</strong>
    return <Fragment key={i}>{p}</Fragment>
  })
}

function renderMarkdown(md: string): ReactNode[] {
  const lines = md.split('\n')
  const out: ReactNode[] = []
  let i = 0
  const take = (test: (l: string) => boolean) => {
    const buf: string[] = []
    while (i < lines.length && test(lines[i])) buf.push(lines[i++])
    return buf
  }
  while (i < lines.length) {
    const l = lines[i]
    const at = i
    if (!l.trim()) {
      i++
    } else if (l.startsWith('## ')) {
      out.push(<h3 key={at}>{inline(l.slice(3))}</h3>)
      i++
    } else if (l === '---') {
      out.push(<hr key={at} />)
      i++
    } else if (l.startsWith('> ')) {
      const quote = take((x) => x.startsWith('> '))
      out.push(
        <blockquote key={at}>
          {quote.map((q, j) => (
            <p key={j}>{inline(q.slice(2))}</p>
          ))}
        </blockquote>,
      )
    } else if (l.startsWith('- ')) {
      const items = take((x) => x.startsWith('- '))
      out.push(
        <ul key={at}>
          {items.map((it, j) => {
            const m = it.slice(2).match(/^\[( |x)\] (.*)$/)
            if (!m) return <li key={j}>{inline(it.slice(2))}</li>
            return (
              <li key={j} className="task-item">
                <span className="taskbox" data-done={m[1] === 'x'} role="img" aria-label={m[1] === 'x' ? '已完成' : '未完成'} />
                <span>{inline(m[2])}</span>
              </li>
            )
          })}
        </ul>,
      )
    } else {
      const para = take((x) => Boolean(x.trim()) && !/^(## |> |- |---$)/.test(x))
      out.push(<p key={at}>{inline(para.join(' '))}</p>)
    }
  }
  return out
}

function where(run: Run) {
  const c = run.changes
  if (run.phased && run.prBody === undefined) return '根据本次运行记录生成的预览。'
  if (run.phased && run.prBody !== undefined && !run.finishedAt) return `即将提交给 ${run.provider==='gitlab'?'GitLab':'GitHub'} 的草稿正文。`
  if (c?.pr_url) return `已作为草稿 ${c.provider==='gitlab'?'MR !':'PR #'}${c.pr_number} 的描述发布。`
  if (run.status === 'delivered_local') return `没有发布。描述已写入 .puffin/runs/${run.id}/pr_body.md，手动发布时可以直接引用。`
  if (run.status === 'cancelled') return '运行已停止，下面是停止前生成的草稿。'
  return '随运行进度补全。批准发布时，发出去的就是这份。'
}

export function PrTab({ run }: { run: Run }) {
  const [raw, setRaw] = useState(false)
  if (run.changes?.remote && !run.plan) return <div className="pr"><h2 className="pr-title">{run.task.split('\n')[0].slice(0,72)}</h2>
    <p>{where(run)}</p><p><code>{run.changes.remote}</code> · <code>{run.changes.branch}</code></p>
    {run.changes.pushed_at && <p>推送于 {new Date(run.changes.pushed_at).toLocaleString()}</p>}
    {run.changes.pr_url && <a href={run.changes.pr_url} target="_blank" rel="noreferrer">打开草稿 {run.changes.provider==='gitlab'?'MR !':'PR #'}{run.changes.pr_number}</a>}
    {run.delivery?.reason && <p>{run.delivery.reason}</p>}
  </div>
  const publish = run.approvals.find(a => a.category === 'publish')
  if (!run.plan && publish) return <div className="pr"><h2 className="pr-title">{publish.title}</h2>
    <p style={{whiteSpace:'pre-line'}}>{publish.detail}</p>
  </div>
  if (!run.plan) return <p className="rv-empty">有了计划之后，这里会生成 {run.provider==='gitlab'?'MR':'PR'} 的标题和描述。</p>
  const md = run.prBody ?? prMarkdown(run)
  return (
    <div className="pr">
      {(run.changes || run.verification) && <PrRiskGate run={run} />}
      {Boolean(run.rounds?.length) && <section aria-label="评审回合"><h3>评审回合</h3><ol>
        {run.rounds?.map(r => <li key={r.runId}>
          <a href={href({view:'run', id:r.runId, tab:'steps'})}>第 {r.round} 轮</a> · {r.status}
          {r.head && <> · <code>{shortSha(r.head)}</code></>}
          {r.commentUrl && /^https?:\/\//i.test(r.commentUrl) && <> · <a href={r.commentUrl} target="_blank" rel="noreferrer">汇总评论</a></>}
        </li>)}
      </ol></section>}
      <div className="pr-bar">
        <p>{where(run)}</p>
        <button className="btn-text" onClick={() => setRaw(!raw)}>
          {raw ? '看排版效果' : '看 Markdown 原文'}
        </button>
        <CopyButton text={`${prTitle(run)}

${md}`} label="复制" />
      </div>
      <article className="pr-doc">
        <h2 className="pr-title">{prTitle(run)}</h2>
        <p className="pr-meta">
          草稿 · <code>puffin/{run.id}</code> → <code>{run.base}</code>
          {run.changes?.head_sha && (
            <>
              {' '}
              · <code>{shortSha(run.changes.head_sha)}</code>
            </>
          )}
        </p>
        {raw ? <pre className="pr-md">{md}</pre> : <div className="pr-body">{renderMarkdown(md)}</div>}
      </article>
    </div>
  )
}
