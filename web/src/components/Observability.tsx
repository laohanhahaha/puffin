import { useEffect, useState } from 'react'
import { aggregate, measure, type Range } from '../../../gateway/src/observability/metrics'
import { realMode, useGateway } from '../store'
import '../styles/metrics.css'

type Summary = ReturnType<typeof aggregate>

const STATUS_LABELS: Record<string, string> = {
  delivered: '远端交付',
  delivered_local: '本地交付',
  failed: '失败',
  cancelled: '已取消',
  queued: '排队',
  running: '运行中',
  awaiting_approval: '等待审批',
}

const PHASE_LABELS: Record<string, string> = {
  profile: '画像 Profile',
  plan: '计划 Plan',
  execute: '执行 Execute',
  verify: '验证 Verify',
}

const FAILURE_LABELS: Record<string, string> = {
  plan_rejected: '计划被拒绝',
  plan_invalid: '计划格式无效',
  run_budget_exhausted: '步数或 Token 预算耗尽',
  model_error: '模型调用异常',
  commit_error: 'Git 提交失败',
  verification_failed: '测试验证未通过',
  sync_missing: '缺失测试或文档同步',
  publish_failed: '远端推送或开 PR 失败',
  cancelled: '用户手动取消',
  interrupted: '网关重启或进程中断',
  other: '其他失败',
}

const fmtNum = (n: number | null) => (n === null ? '—' : n.toLocaleString('zh-CN', { maximumFractionDigits: 1 }))

const fmtMs = (n: number | null) => {
  if (n === null) return '—'
  if (n >= 60_000) return `${(n / 60_000).toFixed(1)}m`
  if (n >= 1000) return `${(n / 1000).toFixed(1)}s`
  return `${Math.round(n)}ms`
}

function statusBucket(status: string): 'good' | 'warn' | 'bad' | 'neutral' {
  if (status === 'delivered' || status === 'delivered_local') return 'good'
  if (status === 'awaiting_approval') return 'warn'
  if (status === 'failed') return 'bad'
  return 'neutral'
}

export function Observability() {
  const { repos, runs } = useGateway()
  const [repo, setRepo] = useState('')
  const [range, setRange] = useState<Range>('7d')
  const [fetched, setFetched] = useState<{ key: string; data?: Summary; error?: string }>({ key: '' })

  const fetchKey = realMode ? `${range}|${repo}|${runs.length}` : ''

  useEffect(() => {
    if (!realMode) return
    const controller = new AbortController()
    const params = new URLSearchParams({ range })
    if (repo) params.set('repo', repo)
    fetch(`/api/metrics?${params}`, { signal: controller.signal, cache: 'no-store' })
      .then(async (response) => {
        if (!response.ok) throw new Error(`指标读取失败（${response.status}）`)
        const result: Summary = await response.json()
        if (!controller.signal.aborted) setFetched({ key: fetchKey, data: result })
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) {
          setFetched({ key: fetchKey, error: reason instanceof Error ? reason.message : String(reason) })
        }
      })
    return () => controller.abort()
  }, [range, repo, fetchKey])

  const summary = realMode ? fetched.data : aggregate(runs.map((run) => measure(run)), range, repo || undefined)
  const error = realMode && fetched.key === fetchKey ? fetched.error : undefined
  const loading = realMode && !summary && !error

  const days = Object.entries(summary?.days ?? {}).sort(([a], [b]) => a.localeCompare(b))
  const dayTotals = days.map(([date, counts]) => {
    const good = (counts.delivered ?? 0) + (counts.delivered_local ?? 0)
    const warn = counts.awaiting_approval ?? 0
    const bad = counts.failed ?? 0
    const total = Object.values(counts).reduce((a, b) => a + b, 0)
    const other = Math.max(0, total - good - warn - bad)
    return { date, counts, good, warn, bad, other, total }
  })
  const maxDay = Math.max(1, ...dayTotals.map((d) => d.total))
  const maxPhaseMs = Math.max(1, ...(summary?.phases ?? []).map((p) => p.p90 ?? p.median ?? 0))
  const maxToolMs = Math.max(1, ...(summary?.slowTools ?? []).map((t) => t.durationMs))
  const maxFail = Math.max(1, ...(summary?.failures ?? []).map(([, n]) => n))
  const totalStatuses = Object.values(summary?.statuses ?? {}).reduce((a, b) => a + b, 0)

  const chartW = Math.max(360, dayTotals.length * 42 + 24)
  const chartH = 148

  return (
    <main className="ob-shell" aria-label="工程观测大盘">
      <div className="ob-wrap">
        <header className="ob-head">
          <div className="ob-title">
            <div className="ob-title-row">
              <h1>工程观测大盘</h1>
              {!realMode && <span className="ob-pill">演示数据</span>}
              {summary?.smallSample && <span className="ob-pill">样本量少于 5 次</span>}
            </div>
            <p>追踪 Agent 交付率、阶段耗时分位（P50 / P90）、工具瓶颈与失败根因分布。</p>
          </div>

          <div className="ob-filters">
            <label className="ob-select-wrap">
              <span className="sr-only">按仓库筛选</span>
              <select className="st-select" value={repo} onChange={(e) => setRepo(e.target.value)}>
                <option value="">全部仓库</option>
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id}
                  </option>
                ))}
              </select>
            </label>
            <div className="st-seg" role="group" aria-label="时间范围">
              {([
                ['7d', '近 7 天'],
                ['30d', '近 30 天'],
                ['all', '全部'],
              ] as [Range, string][]).map(([id, label]) => (
                <button key={id} type="button" aria-pressed={range === id} onClick={() => setRange(id)}>
                  {label}
                </button>
              ))}
            </div>
          </div>
        </header>

        {error ? (
          <div className="ob-card ob-empty" role="alert">
            <p>{error}</p>
          </div>
        ) : loading || !summary ? (
          <div className="ob-card ob-empty">
            <p>正在聚合运行指标…</p>
          </div>
        ) : (
          <>
            <section className="ob-kpis" aria-label="核心指标">
              <div className="ob-kpi">
                <span className="ob-kpi-label">运行总数</span>
                <strong className="ob-kpi-val">{summary.count}</strong>
                <span className="ob-kpi-sub">
                  耗时中位 {fmtMs(summary.durationMs.median)} · P90 {fmtMs(summary.durationMs.p90)}
                </span>
              </div>
              <div className="ob-kpi">
                <span className="ob-kpi-label">有效交付率</span>
                <strong
                  className="ob-kpi-val"
                  data-tone={summary.deliveryRate !== null && summary.deliveryRate >= 0.7 ? 'good' : undefined}
                >
                  {summary.deliveryRate === null ? '—' : `${fmtNum(100 * summary.deliveryRate)}%`}
                </strong>
                <div className="ob-kpi-bar" aria-hidden>
                  <i style={{ width: `${summary.deliveryRate === null ? 0 : Math.round(summary.deliveryRate * 100)}%` }} />
                </div>
              </div>
              <div className="ob-kpi">
                <span className="ob-kpi-label">验证修复轮数</span>
                <strong className="ob-kpi-val">{fmtNum(summary.fixRounds.median)}</strong>
                <span className="ob-kpi-sub">中位数 · P90 {fmtNum(summary.fixRounds.p90)} 轮</span>
              </div>
              <div className="ob-kpi">
                <span className="ob-kpi-label">单次 Token 消耗</span>
                <strong className="ob-kpi-val">{fmtNum(summary.tokens.median)}</strong>
                <span className="ob-kpi-sub">中位数 · P90 {fmtNum(summary.tokens.p90)}</span>
              </div>
            </section>

            <div className="ob-grid">
              <section className="ob-card" aria-label="每日运行与交付趋势">
                <div className="ob-card-head">
                  <h2>每日运行趋势</h2>
                  <div className="ob-legend">
                    <span><i data-tone="good" />交付</span>
                    <span><i data-tone="warn" />待审批</span>
                    <span><i data-tone="bad" />失败</span>
                    <span><i data-tone="neutral" />其他</span>
                  </div>
                </div>

                {dayTotals.length === 0 ? (
                  <p className="ob-muted">当前时间范围内暂无运行记录。</p>
                ) : (
                  <div className="ob-chart-scroll">
                    <svg className="ob-chart" viewBox={`0 0 ${chartW} ${chartH}`} role="img" aria-label="每日运行堆叠柱状图">
                      {[0.25, 0.5, 0.75, 1].map((frac) => {
                        const y = 14 + (1 - frac) * 102
                        return <line key={frac} x1={8} x2={chartW - 8} y1={y} y2={y} className="ob-gridline" />
                      })}
                      {dayTotals.map((d, idx) => {
                        const barW = 24
                        const x = 16 + idx * 42
                        const baseY = 116
                        const scale = 102 / maxDay
                        const segs: { tone: 'good' | 'warn' | 'bad' | 'neutral'; count: number }[] = [
                          { tone: 'good', count: d.good },
                          { tone: 'warn', count: d.warn },
                          { tone: 'bad', count: d.bad },
                          { tone: 'neutral', count: d.other },
                        ]
                        let cursorY = baseY
                        const tooltip = `${d.date}\n${Object.entries(d.counts)
                          .map(([k, v]) => `${STATUS_LABELS[k] ?? k}: ${v}`)
                          .join(' · ')}`
                        return (
                          <g key={d.date}>
                            <title>{tooltip}</title>
                            {segs
                              .filter((s) => s.count > 0)
                              .map((s) => {
                                const h = Math.max(3, s.count * scale)
                                cursorY -= h
                                return <rect key={s.tone} x={x} y={cursorY} width={barW} height={h} rx={2} className="ob-bar" data-tone={s.tone} />
                              })}
                            <text x={x + barW / 2} y={baseY - d.total * scale - 4} textAnchor="middle" className="ob-axis-val">
                              {d.total}
                            </text>
                            <text x={x + barW / 2} y={136} textAnchor="middle" className="ob-axis-lbl">
                              {d.date.slice(5)}
                            </text>
                          </g>
                        )
                      })}
                    </svg>
                  </div>
                )}

                {totalStatuses > 0 && (
                  <div className="ob-status-strip">
                    <div className="ob-status-track" aria-hidden>
                      {Object.entries(summary.statuses).map(([status, n]) => (
                        <i
                          key={status}
                          data-tone={statusBucket(status)}
                          style={{ width: `${(n / totalStatuses) * 100}%` }}
                          title={`${STATUS_LABELS[status] ?? status}：${n}`}
                        />
                      ))}
                    </div>
                    <div className="ob-status-items">
                      {Object.entries(summary.statuses).map(([status, n]) => (
                        <span key={status}>
                          {STATUS_LABELS[status] ?? status} <strong>{n}</strong>
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </section>

              <section className="ob-card" aria-label="四阶段耗时分位">
                <div className="ob-card-head">
                  <h2>阶段耗时（P50 / P90）</h2>
                  <div className="ob-legend">
                    <span><i data-tone="p50" />中位 P50</span>
                    <span><i data-tone="p90" />P90</span>
                  </div>
                </div>
                {summary.phases.length === 0 ? (
                  <p className="ob-muted">暂无已完成的阶段计时数据。</p>
                ) : (
                  <div className="ob-phases">
                    {summary.phases.map((p) => {
                      const medPct = p.median === null ? 0 : Math.min(100, (p.median / maxPhaseMs) * 100)
                      const p90Pct = p.p90 === null ? 0 : Math.min(100, (p.p90 / maxPhaseMs) * 100)
                      return (
                        <div key={p.id} className="ob-phase-row">
                          <div className="ob-phase-meta">
                            <span>{PHASE_LABELS[p.id] ?? p.id}</span>
                            <code>
                              {fmtMs(p.median)} / {fmtMs(p.p90)}
                            </code>
                          </div>
                          <div className="ob-phase-track">
                            <span className="ob-phase-p90" style={{ width: `${Math.max(2, p90Pct)}%` }} />
                            <span className="ob-phase-p50" style={{ width: `${Math.max(2, medPct)}%` }} />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                )}
              </section>
            </div>

            <div className="ob-grid">
              <section className="ob-card" aria-label="最慢工具排行">
                <div className="ob-card-head">
                  <h2>工具调用延迟与稳定性</h2>
                  <span className="ob-muted">{summary.slowTools.length} 种工具</span>
                </div>
                {summary.slowTools.length === 0 ? (
                  <p className="ob-muted">暂无工具调用记录。</p>
                ) : (
                  <div className="ob-table-wrap">
                    <table className="ob-table">
                      <thead>
                        <tr>
                          <th>工具</th>
                          <th>调用</th>
                          <th>失败</th>
                          <th>均耗</th>
                          <th>总耗时</th>
                        </tr>
                      </thead>
                      <tbody>
                        {summary.slowTools.map((t) => (
                          <tr key={t.name}>
                            <td>
                              <div className="ob-tool-cell">
                                <code>{t.name}</code>
                                <div className="ob-mini-bar">
                                  <i style={{ width: `${Math.max(3, (t.durationMs / maxToolMs) * 100)}%` }} />
                                </div>
                              </div>
                            </td>
                            <td>{t.calls}</td>
                            <td data-bad={t.errors > 0 || undefined}>{t.errors}</td>
                            <td>{fmtMs(t.calls > 0 ? t.durationMs / t.calls : 0)}</td>
                            <td>{fmtMs(t.durationMs)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>

              <section className="ob-card" aria-label="失败根因与指令包使用">
                <div className="ob-card-head">
                  <h2>失败根因分布</h2>
                  <span className="ob-muted">{summary.failures.reduce((s, [, n]) => s + n, 0)} 次失败</span>
                </div>
                {summary.failures.length === 0 ? (
                  <p className="ob-muted">当前范围内零失败记录。</p>
                ) : (
                  <ul className="ob-fails">
                    {summary.failures.map(([name, n]) => (
                      <li key={name}>
                        <div className="ob-fail-top">
                          <span>{FAILURE_LABELS[name] ?? name}</span>
                          <code>{n} 次</code>
                        </div>
                        <div className="ob-fail-track">
                          <i style={{ width: `${Math.max(4, (n / maxFail) * 100)}%` }} />
                        </div>
                      </li>
                    ))}
                  </ul>
                )}

                {summary.skillRuns.length > 0 && (
                  <div className="ob-skills">
                    <h3>已调用指令包（Skills）的运行</h3>
                    <ul>
                      {summary.skillRuns.slice(0, 8).map((r) => (
                        <li key={r.id}>
                          <a href={`#/run/${r.id}/report`}>
                            <code>{r.id}</code>
                            <span>{r.skills.join(' · ')}</span>
                          </a>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </section>
            </div>
          </>
        )}
      </div>
    </main>
  )
}
