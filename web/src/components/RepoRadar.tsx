import { useEffect, useState } from 'react'
import { ago, shortAgo, STATUS_LABEL } from '../format'
import { getSettings } from '../settings'
import { gateway, go, href, realMode, setPendingDraft, setWorkspace, useGateway, useNow } from '../store'
import type { CiFailureRun, CiFailuresResponse, RadarIssue, RadarPull, RepoRadar as RepoRadarData, Run, RunStatus } from '../types'

type RadarTab = 'issues' | 'pulls' | 'ci'

function statusText(status?: string) {
  if (!status) return ''
  return STATUS_LABEL[status as RunStatus] ?? status
}

function liveIssueRun(issue: RadarIssue, repoRuns: Run[]) {
  const local = repoRuns.find((r) => (r.issueNumber ?? r.trigger?.issue) === issue.number)
  if (local) {
    return {
      id: local.id,
      status: local.status,
      ...(local.changes?.pr_number && { prNumber: local.changes.pr_number }),
      ...(local.changes?.pr_url && { prUrl: local.changes.pr_url }),
    }
  }
  return issue.linkedRun
}

function livePullMeta(pull: RadarPull, repoRuns: Run[]) {
  const local = repoRuns.find((r) => !r.followUpOf && r.changes?.pr_number === pull.number)
  if (local) {
    const canFollowUp = realMode
      ? Boolean(local.phased && local.status === 'delivered' && local.delivery?.kind === 'pr')
      : local.status === 'delivered'
    return {
      puffinRunId: local.id,
      puffinStatus: local.status,
      canFollowUp,
      roundsCount: local.rounds?.length ?? pull.roundsCount,
    }
  }
  return {
    puffinRunId: pull.puffinRunId,
    puffinStatus: pull.puffinStatus,
    canFollowUp: pull.canFollowUp,
    roundsCount: pull.roundsCount,
  }
}

function ExternalIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M9.5 3H13v3.5M13 3 7.5 8.5M6.5 4.5H4.2A1.2 1.2 0 0 0 3 5.7v6.1A1.2 1.2 0 0 0 4.2 13h6.1a1.2 1.2 0 0 0 1.2-1.2V9.5" />
    </svg>
  )
}

function RefreshIcon() {
  return (
    <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M13 8a5 5 0 1 1-1.35-3.42M13 2.8v2.6h-2.6" />
    </svg>
  )
}

export function RepoRadar({ repoId, compact = false }: { repoId?: string; compact?: boolean }) {
  const { repos, runs } = useGateway()
  const now = useNow(30_000)

  const githubRepos = repos.filter((r) => r.host !== 'local' && r.provider !== 'gitlab')
  const selectedRepo = compact
    ? (repoId ?? '')
    : (repoId && repos.some((r) => r.id === repoId) ? repoId : (githubRepos[0]?.id ?? repos[0]?.id ?? ''))

  const [tab, setTab] = useState<RadarTab>('issues')
  const [query, setQuery] = useState('')
  const [refreshTick, setRefreshTick] = useState(0)
  const [expanded, setExpanded] = useState<Set<number>>(() => new Set())
  const [claiming, setClaiming] = useState<number | null>(null)
  const [following, setFollowing] = useState<number | null>(null)
  const [diagnosing, setDiagnosing] = useState<number | null>(null)
  const [actionError, setActionError] = useState('')
  const [result, setResult] = useState<{ key: string; repoId: string; data?: RepoRadarData; error?: string }>({
    key: '',
    repoId: '',
  })
  const [ciState, setCiState] = useState<{ key: string; repoId: string; data?: CiFailuresResponse; error?: string }>({
    key: '',
    repoId: '',
  })

  const fetchKey = selectedRepo ? `${selectedRepo}@${refreshTick}` : ''

  useEffect(() => {
    if (!selectedRepo || !gateway.radar) return
    let cancelled = false
    gateway.radar
      .summary(selectedRepo)
      .then((data) => {
        if (!cancelled) setResult({ key: fetchKey, repoId: selectedRepo, data })
      })
      .catch((err: unknown) => {
        if (!cancelled) {
          setResult({
            key: fetchKey,
            repoId: selectedRepo,
            error: err instanceof Error ? err.message : '读取 GitHub 雷达数据失败。',
          })
        }
      })
    if (gateway.studio) {
      gateway.studio
        .ciFailures(selectedRepo)
        .then((data) => {
          if (!cancelled) setCiState({ key: fetchKey, repoId: selectedRepo, data })
        })
        .catch((err: unknown) => {
          if (!cancelled) {
            setCiState({
              key: fetchKey,
              repoId: selectedRepo,
              error: err instanceof Error ? err.message : '读取 CI 告警失败。',
            })
          }
        })
    }
    return () => {
      cancelled = true
    }
  }, [selectedRepo, fetchKey])

  const loading = Boolean(fetchKey && gateway.radar && result.key !== fetchKey)
  const data = result.repoId === selectedRepo ? result.data : undefined
  const error = result.key === fetchKey ? result.error : undefined
  const ciData = ciState.repoId === selectedRepo ? ciState.data : undefined
  const ciError = ciState.key === fetchKey ? ciState.error : undefined

  const repoRuns = runs.filter((r) => !r.parentId && r.repoId === selectedRepo)
  const q = query.trim().toLowerCase()

  const issues = (data?.issues ?? []).filter((item) => {
    if (!q) return true
    return (
      String(item.number).includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q) ||
      item.labels.some((l) => l.name.toLowerCase().includes(q))
    )
  })

  const pulls = (data?.pulls ?? []).filter((item) => {
    if (!q) return true
    return (
      String(item.number).includes(q) ||
      item.title.toLowerCase().includes(q) ||
      item.author.toLowerCase().includes(q) ||
      item.headRef.toLowerCase().includes(q) ||
      item.baseRef.toLowerCase().includes(q)
    )
  })

  const ciRuns = (ciData?.runs ?? []).filter((item) => {
    if (!q) return true
    return (
      String(item.id).includes(q) ||
      item.name.toLowerCase().includes(q) ||
      item.displayTitle.toLowerCase().includes(q) ||
      item.headBranch.toLowerCase().includes(q)
    )
  })

  const totalIssues = data?.issues.length ?? 0
  const totalPulls = data?.pulls.length ?? 0
  const totalCiFailures = ciData?.runs.length ?? 0
  const managedPulls = (data?.pulls ?? []).filter((p) => Boolean(livePullMeta(p, repoRuns).puffinRunId)).length

  const healCiRun = async (runItem: CiFailureRun) => {
    if (!selectedRepo || !gateway.studio || diagnosing !== null) return
    setDiagnosing(runItem.id)
    setActionError('')
    try {
      const diag = await gateway.studio.ciDiagnosis(selectedRepo, runItem.id)
      setWorkspace(selectedRepo)
      setPendingDraft({
        repoId: selectedRepo,
        base: diag.headBranch || undefined,
        task: diag.suggestedTask,
        sourceLabel: `CI 自愈 · ${diag.workflowName}`,
      })
      go({ view: 'new', repo: selectedRepo })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `拉取 CI 运行 #${runItem.id} 诊断日志失败。`)
    } finally {
      setDiagnosing(null)
    }
  }

  const toggleExpand = (num: number) => {
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(num)) next.delete(num)
      else next.add(num)
      return next
    })
  }

  const claimIssue = async (issue: RadarIssue) => {
    if (!selectedRepo || claiming !== null) return
    setClaiming(issue.number)
    setActionError('')
    try {
      const detail = gateway.radar ? await gateway.radar.issue(selectedRepo, issue.number) : undefined
      const fallbackTask = [
        `处理 GitHub Issue #${issue.number}：${issue.title}`,
        ...(issue.bodyExcerpt ? ['', 'Issue 摘要：', issue.bodyExcerpt] : []),
        '',
        '请先分析根因与影响范围，实施修改并补充或更新必要测试与文档，确认验证通过。',
      ].join('\n')
      setWorkspace(selectedRepo)
      setPendingDraft({
        repoId: selectedRepo,
        task: detail?.suggestedTask ?? fallbackTask,
        issueNumber: issue.number,
        issueTitle: detail?.title ?? issue.title,
        issueUrl: detail?.url ?? issue.url,
      })
      go({ view: 'new', repo: selectedRepo })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `拉取 Issue #${issue.number} 失败。`)
    } finally {
      setClaiming(null)
    }
  }

  const startFromPull = (pull: RadarPull) => {
    if (!selectedRepo) return
    setWorkspace(selectedRepo)
    setPendingDraft({
      repoId: selectedRepo,
      base: pull.headRef || undefined,
      task: `基于 PR #${pull.number}（${pull.title}）的分支 \`${pull.headRef}\` 继续修改：\n`,
      sourceLabel: `PR #${pull.number} · ${pull.headRef}`,
    })
    go({ view: 'new', repo: selectedRepo })
  }

  const followUpPull = async (pull: RadarPull, puffinRunId: string) => {
    if (!gateway.followUp || following !== null) return
    setFollowing(pull.number)
    setActionError('')
    try {
      const settings = getSettings()
      const res = await gateway.followUp(puffinRunId, {
        approvalMode: settings.defaultApprovalMode,
        publish: settings.defaultAutoPublish,
      })
      go({ view: 'run', id: res.id, tab: 'steps' })
    } catch (err) {
      setActionError(err instanceof Error ? err.message : `发起 PR #${pull.number} 评审回合失败。`)
    } finally {
      setFollowing(null)
    }
  }

  const panelBody = (
    <>
      {!selectedRepo ? (
        <div className="rd-empty">
          <p>当前还没有可监控的仓库。先在左侧连接 GitHub App 或同步仓库。</p>
        </div>
      ) : error ? (
        <div className="rd-empty rd-error" role="alert">
          <p>{error}</p>
          <div className="rd-empty-actions">
            <button type="button" className="btn" onClick={() => setRefreshTick((n) => n + 1)}>
              重试拉取
            </button>
            <a className="btn" href="#/settings/workspace">
              检查 GitHub 连接
            </a>
          </div>
        </div>
      ) : data && !data.supported ? (
        <div className="rd-empty">
          <p>{data.reason ?? '当前仓库暂不支持 GitHub 实时雷达。'}</p>
        </div>
      ) : (
        <>
          <div className="rd-toolbar">
            <div className="rd-tabs" role="tablist" aria-label="雷达分类">
              <button
                type="button"
                role="tab"
                className="rd-tab"
                aria-selected={tab === 'issues'}
                onClick={() => setTab('issues')}
              >
                Open Issues
                <span className="rd-count">{totalIssues}</span>
              </button>
              <button
                type="button"
                role="tab"
                className="rd-tab"
                aria-selected={tab === 'pulls'}
                onClick={() => setTab('pulls')}
              >
                Open PRs
                <span className="rd-count">{totalPulls}</span>
              </button>
              {gateway.studio && (
                <button
                  type="button"
                  role="tab"
                  className="rd-tab"
                  aria-selected={tab === 'ci'}
                  onClick={() => setTab('ci')}
                >
                  CI 告警
                  <span className="rd-count" data-bad={totalCiFailures > 0 || undefined}>
                    {totalCiFailures}
                  </span>
                </button>
              )}
            </div>
            <div className="rd-tools">
              <div className="rd-search">
                <input
                  type="search"
                  aria-label="筛选 Issue 或 PR"
                  placeholder={tab === 'issues' ? '按编号、标题、标签或作者筛选' : '按编号、标题、分支或作者筛选'}
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </div>
              <button
                type="button"
                className="btn rd-refresh"
                disabled={loading}
                onClick={() => {
                  setActionError('')
                  setRefreshTick((n) => n + 1)
                }}
              >
                <RefreshIcon />
                {loading ? '同步中…' : '刷新'}
              </button>
            </div>
          </div>

          {actionError && (
            <p className="rd-alert" role="alert">
              {actionError}
            </p>
          )}

          {loading && !data ? (
            <div className="rd-empty">
              <p>正在从 GitHub 拉取 {selectedRepo} 的 Open Issues 与 PR…</p>
            </div>
          ) : tab === 'issues' ? (
            issues.length === 0 ? (
              <div className="rd-empty">
                <p>{q ? '没有匹配筛选条件的 Open Issue。' : `${selectedRepo} 当前没有未关闭的 Issue。`}</p>
              </div>
            ) : (
              <ul className="rd-list" aria-label="Open Issues 列表">
                {issues.map((issue) => {
                  const linked = liveIssueRun(issue, repoRuns)
                  const isExpanded = expanded.has(issue.number)
                  const isClaiming = claiming === issue.number
                  return (
                    <li key={issue.number} className="rd-card" data-linked={Boolean(linked) || undefined}>
                      <div className="rd-card-main">
                        <div className="rd-card-top">
                          <a className="rd-num" href={issue.url} target="_blank" rel="noreferrer" title="在 GitHub 打开">
                            #{issue.number}
                            <ExternalIcon />
                          </a>
                          <strong className="rd-card-title">{issue.title}</strong>
                        </div>
                        <div className="rd-meta">
                          <span>@{issue.author}</span>
                          <span>更新于 {shortAgo(issue.updatedAt, now)}</span>
                          {issue.comments > 0 && <span>{issue.comments} 条讨论</span>}
                          {issue.labels.map((label) => (
                            <span key={label.name} className="rd-label">
                              {label.name}
                            </span>
                          ))}
                          {linked && (
                            <a
                              className="rd-linked"
                              data-status={linked.status}
                              href={href({ view: 'run', id: linked.id, tab: 'steps' })}
                            >
                              Puffin：{statusText(linked.status)}
                              {linked.prNumber ? ` · PR #${linked.prNumber}` : ''}
                            </a>
                          )}
                        </div>
                        {issue.bodyExcerpt && (
                          <div className="rd-excerpt-wrap">
                            <p className="rd-excerpt" data-expanded={isExpanded || undefined}>
                              {issue.bodyExcerpt}
                            </p>
                            {issue.bodyExcerpt.length > 100 && (
                              <button type="button" className="rd-more" onClick={() => toggleExpand(issue.number)}>
                                {isExpanded ? '收起摘要' : '展开摘要'}
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="rd-card-actions">
                        <button
                          type="button"
                          className="btn btn-primary rd-act-primary"
                          disabled={claiming !== null}
                          onClick={() => void claimIssue(issue)}
                        >
                          {isClaiming ? '拉取上下文…' : linked ? '再次交给 Puffin' : '交给 Puffin 处理'}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )
          ) : tab === 'ci' ? (
            ciError ? (
              <div className="rd-empty rd-error" role="alert">
                <p>{ciError}</p>
              </div>
            ) : ciData && !ciData.supported ? (
              <div className="rd-empty">
                <p>{ciData.reason ?? '当前仓库暂无法读取 GitHub Actions 失败记录。'}</p>
              </div>
            ) : ciRuns.length === 0 ? (
              <div className="rd-empty">
                <p>{q ? '没有匹配筛选条件的 CI 失败记录。' : `${selectedRepo} 最近没有失败的 GitHub Actions 运行，构建全部绿灯。`}</p>
              </div>
            ) : (
              <ul className="rd-list" aria-label="CI 失败列表">
                {ciRuns.map((ci) => {
                  const isDiag = diagnosing === ci.id
                  return (
                    <li key={ci.id} className="rd-card rd-card-ci">
                      <div className="rd-card-main">
                        <div className="rd-card-top">
                          <a className="rd-num" href={ci.url} target="_blank" rel="noreferrer" title="在 GitHub Actions 查看">
                            #{ci.id}
                            <ExternalIcon />
                          </a>
                          <strong className="rd-card-title">{ci.displayTitle}</strong>
                        </div>
                        <div className="rd-meta">
                          <span className="rd-ci-fail">{ci.name} · {ci.conclusion}</span>
                          <code className="rd-branch">{ci.headBranch}</code>
                          {ci.headSha && <code>{ci.headSha.slice(0, 7)}</code>}
                          <span>{ci.event}</span>
                          <span>更新于 {shortAgo(ci.updatedAt, now)}</span>
                        </div>
                      </div>
                      <div className="rd-card-actions">
                        <button
                          type="button"
                          className="btn btn-primary rd-act-primary"
                          disabled={diagnosing !== null}
                          onClick={() => void healCiRun(ci)}
                        >
                          {isDiag ? '提取日志中…' : '拉取日志并让 Puffin 修复'}
                        </button>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )
          ) : pulls.length === 0 ? (
            <div className="rd-empty">
              <p>{q ? '没有匹配筛选条件的 Open PR。' : `${selectedRepo} 当前没有开启中的 Pull Request。`}</p>
            </div>
          ) : (
            <ul className="rd-list" aria-label="Open PRs 列表">
              {pulls.map((pull) => {
                const meta = livePullMeta(pull, repoRuns)
                const isFollowing = following === pull.number
                return (
                  <li key={pull.number} className="rd-card" data-managed={Boolean(meta.puffinRunId) || undefined}>
                    <div className="rd-card-main">
                      <div className="rd-card-top">
                        <a className="rd-num" href={pull.url} target="_blank" rel="noreferrer" title="在 GitHub 打开 PR">
                          #{pull.number}
                          <ExternalIcon />
                        </a>
                        <strong className="rd-card-title">{pull.title}</strong>
                      </div>
                      <div className="rd-meta">
                        <span className="rd-state" data-draft={pull.draft || undefined}>
                          {pull.draft ? 'Draft' : 'Open'}
                        </span>
                        {meta.puffinRunId && (
                          <span className="rd-puffin-tag">
                            Puffin 托管{meta.roundsCount > 0 ? ` · ${meta.roundsCount} 轮评审` : ''}
                          </span>
                        )}
                        <code className="rd-branch">
                          {pull.headRef || 'head'} → {pull.baseRef || 'main'}
                        </code>
                        <span>@{pull.author}</span>
                        <span>更新于 {shortAgo(pull.updatedAt, now)}</span>
                      </div>
                    </div>
                    <div className="rd-card-actions">
                      {meta.puffinRunId && (
                        <a className="btn" href={href({ view: 'run', id: meta.puffinRunId, tab: 'pr' })}>
                          查看原会话
                        </a>
                      )}
                      {meta.puffinRunId && meta.canFollowUp && gateway.followUp && (
                        <button
                          type="button"
                          className="btn btn-primary rd-act-primary"
                          disabled={following !== null}
                          onClick={() => void followUpPull(pull, meta.puffinRunId!)}
                        >
                          {isFollowing ? '拉取评审…' : '发起评审回合'}
                        </button>
                      )}
                      <button type="button" className="btn" onClick={() => startFromPull(pull)}>
                        基于此分支开任务
                      </button>
                    </div>
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </>
  )

  if (compact) {
    return (
      <section className="rp-group rd-embedded" aria-label="GitHub 实时雷达">
        <div className="rd-embedded-head">
          <div>
            <h2>GitHub 实时雷达</h2>
            <p className="rd-embedded-sub">
              直接认领 Open Issue 交给 Puffin 编写草稿 PR，或针对 Puffin 托管的 PR 发起评审回合。
            </p>
          </div>
          {selectedRepo && (
            <a className="btn" href={href({ view: 'radar', repo: selectedRepo })}>
              全屏雷达
            </a>
          )}
        </div>
        {panelBody}
      </section>
    )
  }

  return (
    <section className="t rd-shell" aria-label="GitHub 仓库雷达">
      <div className="t-scroll">
        <div className="rd-wrap">
          <header className="rd-head">
            <div className="rd-title-block">
              <h1>GitHub 仓库雷达</h1>
              <p>实时巡检 Open Issues 与 Pull Requests，一键拉取讨论上下文交给 Puffin 自动修复或续跑评审回合。</p>
            </div>
            <div className="rd-head-actions">
              <label className="rd-repo-picker">
                <span className="sr-only">选择仓库</span>
                <select
                  className="st-select"
                  value={selectedRepo}
                  onChange={(e) => {
                    const next = e.target.value
                    setActionError('')
                    setQuery('')
                    setWorkspace(next || undefined)
                    go({ view: 'radar', repo: next || undefined })
                  }}
                >
                  {repos.length === 0 && <option value="">暂无仓库</option>}
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id}
                      {r.host === 'local' ? '（本地）' : r.provider === 'gitlab' ? '（GitLab）' : ''}
                    </option>
                  ))}
                </select>
              </label>
              {selectedRepo && (
                <a className="btn" href={href({ view: 'repo', id: selectedRepo })}>
                  仓库详情
                </a>
              )}
              {selectedRepo && (
                <a className="btn btn-primary" href={href({ view: 'new', repo: selectedRepo })}>
                  新建任务
                </a>
              )}
            </div>
          </header>

          {data?.supported && (
            <div className="rd-stats" aria-label="雷达概览">
              <div className="rd-stat">
                <span>Open Issues</span>
                <strong>{totalIssues}</strong>
              </div>
              <div className="rd-stat">
                <span>Open PRs</span>
                <strong>{totalPulls}</strong>
              </div>
              <div className="rd-stat">
                <span>Puffin 托管 PR</span>
                <strong>{managedPulls}</strong>
              </div>
              <div className="rd-stat">
                <span>最近同步</span>
                <strong className="rd-stat-time">{ago(data.fetchedAt, now)}</strong>
              </div>
            </div>
          )}

          <div className="rd-panel">{panelBody}</div>
        </div>
      </div>
    </section>
  )
}
