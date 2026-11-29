import { href } from '../store'
import type { Run } from '../types'

const STATES: Record<string, string> = {
  running: '进行中',
  completed: '已完成',
  failed: '失败',
  stopped: '已停止',
  cancelled: '已取消',
  conflict: '冲突，转父运行重做',
  abandoned: '中断，保留现场',
}

function laneTone(status: string): 'good' | 'warn' | 'bad' | 'active' | 'neutral' {
  if (status === 'completed') return 'good'
  if (status === 'conflict' || status === 'abandoned') return 'warn'
  if (status === 'failed' || status === 'cancelled') return 'bad'
  if (status === 'running') return 'active'
  return 'neutral'
}

export function TeamLanes({ run }: { run: Run }) {
  const team = run.team
  if (!team?.enabled) return null
  const batches = team.batches ?? []
  const totalChildren = team.children?.length ?? 0

  return (
    <section className="tl-card" aria-label="并行执行泳道">
      <header className="tl-head">
        <div>
          <strong>并行子代理执行拓扑</strong>
          <small>
            {batches.length} 个批次 · {totalChildren} 个子运行
            {team.size ? ` · 并发上限 ${team.size}` : ''}
          </small>
        </div>
      </header>

      <div className="tl-batches">
        {batches.map((ids, index) => (
          <div key={index} className="tl-batch-wrap">
            <section className="tl-batch">
              <div className="tl-batch-head">
                <h3>批次 {index + 1}</h3>
                <span>{ids.length > 1 ? `并行 ${ids.length} 路` : '单路'}</span>
              </div>
              <div className="tl-nodes">
                {ids.map((id) => {
                  const title = run.plan?.subtasks.find((task) => task.id === id)?.title ?? id
                  const rows = team.children?.filter((child) => child.subtaskId === id) ?? []
                  if (rows.length === 0) {
                    return (
                      <div key={id} className="tl-node tl-node-idle">
                        <strong>{title}</strong>
                        <small>{ids.length === 1 ? '由父运行直接执行' : '等待前序批次完成'}</small>
                      </div>
                    )
                  }
                  return rows.map((row) => (
                    <a
                      key={row.runId}
                      className="tl-node"
                      data-tone={laneTone(row.status)}
                      href={href({ view: 'run', id: row.runId, tab: 'steps' })}
                    >
                      <div className="tl-node-top">
                        <strong>{title}</strong>
                        <span className="tl-badge" data-tone={laneTone(row.status)}>
                          {STATES[row.status] ?? row.status}
                        </span>
                      </div>
                      <div className="tl-node-meta">
                        <span>{row.steps} 步</span>
                        <span>{row.tokens.toLocaleString('zh-CN')} token</span>
                        {row.merged && <span className="tl-merged">已合并</span>}
                      </div>
                      {row.changedFiles.length > 0 && (
                        <div className="tl-files">
                          {row.changedFiles.slice(0, 4).map((f) => (
                            <code key={f}>{f.split('/').pop()}</code>
                          ))}
                          {row.changedFiles.length > 4 && <small>+{row.changedFiles.length - 4}</small>}
                        </div>
                      )}
                      {row.conflictFiles && row.conflictFiles.length > 0 && (
                        <p className="tl-conflict">冲突文件：{row.conflictFiles.join('、')}</p>
                      )}
                    </a>
                  ))
                })}
              </div>
            </section>
            {index < batches.length - 1 && (
              <div className="tl-connector" aria-hidden>
                ↓
              </div>
            )}
          </div>
        ))}
      </div>
    </section>
  )
}
