import { useEffect, useState } from 'react'
import { ago, shortAgo, STATUS_LABEL } from '../format'
import { PRESET_GROUPS, toggleRepoPin, updateRepoMeta, useRepoMetaMap } from '../repoMeta'
import { getSettings } from '../settings'
import { gateway, go, href, realMode, setWorkspace, useGateway, useNow, type FleetTab } from '../store'
import type {
  ApprovalMode,
  CampaignView,
  CiStatus,
  FleetHealthResponse,
  ModelProfile,
  ReleaseNotesResponse,
  Run,
  RunStatus,
  WorktreeCleanupResponse,
  WorktreeListResponse,
} from '../types'
import { CopyButton } from './ui'

const BATCH_TEMPLATES = [
  {
    label: '升级依赖并跑通测试',
    title: '统一升级核心依赖并验证',
    task: '检查项目核心依赖的安全更新与过时版本，小步升级兼容版本，修复可能产生的弃用告警并确认测试与 lint 全部通过。',
  },
  {
    label: '统一 CI / Lint 规范',
    title: '统一 CI 检查与代码规范',
    task: '检查仓库的 lint 与测试配置，消除现有告警，确保 CI 工作流覆盖测试与静态检查并更新相关说明文档。',
  },
  {
    label: '同步 README 文档',
    title: '同步 README 与本地启动文档',
    task: '对照当前代码、依赖脚本与环境变量，更新 README 中的本地安装、启动与测试命令说明，修正过时描述。',
  },
]

const CI_LABELS: Record<CiStatus, string> = {
  success: 'CI 通过',
  failure: 'CI 失败',
  in_progress: 'CI 运行中',
  neutral: 'CI 中性',
  none: '无 CI 记录',
  unavailable: '未拉取 CI',
}

function fmtBytes(bytes: number) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  if (bytes >= 1024 ** 2) return `${(bytes / 1024 ** 2).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

function statusText(status?: string) {
  if (!status) return '已创建'
  return STATUS_LABEL[status as RunStatus] ?? status
}

function liveCampaign(c: CampaignView, runs: Run[]): CampaignView {
  const byId = new Map(runs.map((r) => [r.id, r]))
  return {
    ...c,
    items: c.items.map((item) => {
      const run = item.runId ? byId.get(item.runId) : undefined
      if (!run) return item
      return {
        ...item,
        status: run.status,
        ...(run.changes?.pr_number && { prNumber: run.changes.pr_number }),
        ...(run.changes?.pr_url && { prUrl: run.changes.pr_url }),
        pendingApprovals: run.approvals.filter((a) => a.status === 'pending').length,
        ...(run.finishedAt && { finishedAt: run.finishedAt }),
      }
    }),
  }
}

export function FleetPage({ tab = 'matrix' }: { tab?: FleetTab }) {
  const { repos: liveRepos, runs } = useGateway()
  const metaMap = useRepoMetaMap()
  const now = useNow(30_000)

  const [refreshTick, setRefreshTick] = useState(0)
  const [healthState, setHealthState] = useState<{ tick: number; data?: FleetHealthResponse; error?: string }>({ tick: -1 })
  const [campaignsState, setCampaignsState] = useState<{ tick: number; items: CampaignView[]; error?: string }>({ tick: -1, items: [] })
  const [wtState, setWtState] = useState<{ tick: number; data?: WorktreeListResponse; error?: string }>({ tick: -1 })
  const [models, setModels] = useState<ModelProfile[]>([])

  // Matrix filters & inline editor
  const [groupFilter, setGroupFilter] = useState<string>('all')
  const [search, setSearch] = useState('')
  const [editingRepo, setEditingRepo] = useState<string | null>(null)
  const [editGroup, setEditGroup] = useState('')
  const [editNote, setEditNote] = useState('')

  // Batch campaign form
  const [selectedRepos, setSelectedRepos] = useState<Set<string>>(() => new Set())
  const [campTitle, setCampTitle] = useState('')
  const [campTask, setCampTask] = useState('')
  const [campMode, setCampMode] = useState<ApprovalMode>(() => getSettings().defaultApprovalMode)
  const [campPublish, setCampPublish] = useState(() => getSettings().defaultAutoPublish)
  const [campModel, setCampModel] = useState('')
  const [dispatching, setDispatching] = useState(false)
  const [batchMsg, setBatchMsg] = useState('')
  const [batchErr, setBatchErr] = useState('')

  // Worktree cleanup
  const [cleaning, setCleaning] = useState<string | null>(null)
  const [cleanResult, setCleanResult] = useState<WorktreeCleanupResponse | null>(null)
  const [cleanErr, setCleanErr] = useState('')

  // Release Notes / Weekly Digest composer
  const [relDays, setRelDays] = useState(7)
  const [relLoading, setRelLoading] = useState(false)
  const [relData, setRelData] = useState<ReleaseNotesResponse | null>(null)
  const [relErr, setRelErr] = useState('')

  useEffect(() => {
    if (!gateway.fleet) return
    let cancelled = false
    void gateway.fleet
      .health()
      .then((data) => {
        if (!cancelled) setHealthState({ tick: refreshTick, data })
      })
      .catch((err: unknown) => {
        if (!cancelled) setHealthState({ tick: refreshTick, error: err instanceof Error ? err.message : '读取舰队状态失败。' })
      })
    void gateway.fleet
      .campaigns()
      .then((items) => {
        if (!cancelled) setCampaignsState({ tick: refreshTick, items })
      })
      .catch((err: unknown) => {
        if (!cancelled) setCampaignsState((prev) => ({ ...prev, tick: refreshTick, error: err instanceof Error ? err.message : '读取批量记录失败。' }))
      })
    void gateway.fleet
      .worktrees()
      .then((data) => {
        if (!cancelled) setWtState({ tick: refreshTick, data })
      })
      .catch((err: unknown) => {
        if (!cancelled) setWtState({ tick: refreshTick, error: err instanceof Error ? err.message : '读取 Worktree 失败。' })
      })
    return () => {
      cancelled = true
    }
  }, [refreshTick, liveRepos.length])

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

  const loadingHealth = Boolean(gateway.fleet && healthState.tick !== refreshTick && !healthState.data)
  const health = healthState.data
  const wt = wtState.data
  const campaigns = campaignsState.items.map((c) => liveCampaign(c, runs))

  const allGroups = [...new Set([...PRESET_GROUPS, ...Object.values(metaMap).map((m) => m.group).filter((g): g is string => Boolean(g))])]
  const usedGroups = [...new Set(Object.values(metaMap).map((m) => m.group).filter((g): g is string => Boolean(g)))]

  const q = search.trim().toLowerCase()
  const matrixRepos = (health?.repos ?? [])
    .slice()
    .sort((a, b) => {
      const pa = metaMap[a.repoId]?.pinned ? 1 : 0
      const pb = metaMap[b.repoId]?.pinned ? 1 : 0
      if (pa !== pb) return pb - pa
      if (a.pendingApprovals !== b.pendingApprovals) return b.pendingApprovals - a.pendingApprovals
      if ((a.ciStatus === 'failure') !== (b.ciStatus === 'failure')) return a.ciStatus === 'failure' ? -1 : 1
      return (b.lastRunAt ?? 0) - (a.lastRunAt ?? 0)
    })
    .filter((repo) => {
      const m = metaMap[repo.repoId]
      if (groupFilter === 'pinned' && !m?.pinned) return false
      if (groupFilter !== 'all' && groupFilter !== 'pinned' && m?.group !== groupFilter) return false
      if (!q) return true
      return (
        repo.repoId.toLowerCase().includes(q) ||
        (m?.group ?? '').toLowerCase().includes(q) ||
        (m?.note ?? '').toLowerCase().includes(q)
      )
    })

  const toggleSelectRepo = (repoId: string) => {
    setSelectedRepos((prev) => {
      const next = new Set(prev)
      if (next.has(repoId)) next.delete(repoId)
      else next.add(repoId)
      return next
    })
  }

  const openEditor = (repoId: string) => {
    if (editingRepo === repoId) {
      setEditingRepo(null)
      return
    }
    const cur = metaMap[repoId]
    setEditingRepo(repoId)
    setEditGroup(cur?.group ?? '')
    setEditNote(cur?.note ?? '')
  }

  const saveEditor = (repoId: string) => {
    updateRepoMeta(repoId, { group: editGroup.trim() || undefined, note: editNote.trim() || undefined })
    setEditingRepo(null)
  }

  const dispatchBatch = async () => {
    if (!gateway.fleet || dispatching) return
    const ids = [...selectedRepos]
    if (ids.length === 0) return setBatchErr('请先勾选至少一个目标仓库。')
    if (!campTask.trim()) return setBatchErr('请填写要跨仓库执行的统一任务说明。')
    setDispatching(true)
    setBatchErr('')
    setBatchMsg('')
    try {
      const willPublish = campMode === 'ask' || (campMode === 'auto' && campPublish)
      const created = await gateway.fleet.batch({
        title: campTitle.trim() || undefined,
        repoIds: ids,
        task: campTask.trim(),
        approvalMode: campMode,
        publish: willPublish,
        ...(campModel && { modelId: campModel }),
      })
      setCampaignsState((prev) => ({ ...prev, items: [created, ...prev.items.filter((x) => x.id !== created.id)] }))
      const okCount = created.items.filter((i) => Boolean(i.runId)).length
      const errCount = created.items.length - okCount
      setBatchMsg(`已向 ${okCount} 个仓库派发任务${errCount > 0 ? `（${errCount} 个因权限或白名单跳过）` : ''}。`)
      setCampTitle('')
      setCampTask('')
      setRefreshTick((n) => n + 1)
    } catch (err) {
      setBatchErr(err instanceof Error ? err.message : '批量派发失败。')
    } finally {
      setDispatching(false)
    }
  }

  const runCleanup = async (mode: 'reclaimable' | 'single', id?: string) => {
    if (!gateway.fleet || cleaning) return
    setCleaning(mode === 'reclaimable' ? '__all__' : (id ?? ''))
    setCleanErr('')
    setCleanResult(null)
    try {
      const res = await gateway.fleet.cleanupWorktrees(mode === 'reclaimable' ? { mode: 'reclaimable' } : { ids: [id!] })
      setCleanResult(res)
      setRefreshTick((n) => n + 1)
    } catch (err) {
      setCleanErr(err instanceof Error ? err.message : '清理 Worktree 失败。')
    } finally {
      setCleaning(null)
    }
  }

  const allowlistedList = (health?.repos ?? []).filter((r) => r.allowlisted)
  const maxWtBytes = Math.max(1, ...(wt?.items ?? []).map((i) => i.sizeBytes))

  const generateRelease = async () => {
    if (!gateway.studio || relLoading) return
    const targetIds = selectedRepos.size > 0 ? [...selectedRepos] : allowlistedList.map((r) => r.repoId).slice(0, 12)
    if (targetIds.length === 0) return setRelErr('请先勾选至少一个仓库。')
    setRelLoading(true)
    setRelErr('')
    try {
      const res = await gateway.studio.releaseNotes({ repoIds: targetIds, sinceDays: relDays })
      setRelData(res)
    } catch (err) {
      setRelErr(err instanceof Error ? err.message : '生成发版说明失败。')
    } finally {
      setRelLoading(false)
    }
  }

  return (
    <main className="ob-shell" aria-label="多项目舰队中心">
      <div className="ob-wrap">
        <header className="ob-head">
          <div className="ob-title">
            <div className="ob-title-row">
              <h1>多项目舰队中心</h1>
              {!realMode && <span className="ob-pill">演示数据</span>}
            </div>
            <p>一屏巡检多个仓库的 CI / Issue / PR 健康度，按分组与星标归档项目，跨仓批量派发任务并回收本地 Worktree。</p>
          </div>
          <div className="fl-head-actions">
            <div className="st-seg" role="tablist" aria-label="舰队功能切换">
              <button type="button" role="tab" aria-selected={tab === 'matrix'} aria-pressed={tab === 'matrix'} onClick={() => go({ view: 'fleet', tab: 'matrix' })}>
                健康矩阵
              </button>
              <button type="button" role="tab" aria-selected={tab === 'batch'} aria-pressed={tab === 'batch'} onClick={() => go({ view: 'fleet', tab: 'batch' })}>
                批量编排{campaigns.length > 0 ? ` · ${campaigns.length}` : ''}
              </button>
              <button type="button" role="tab" aria-selected={tab === 'worktrees'} aria-pressed={tab === 'worktrees'} onClick={() => go({ view: 'fleet', tab: 'worktrees' })}>
                磁盘管家{wt ? ` · ${wt.reclaimableCount}` : ''}
              </button>
              {gateway.studio && (
                <button type="button" role="tab" aria-selected={tab === 'release'} aria-pressed={tab === 'release'} onClick={() => go({ view: 'fleet', tab: 'release' })}>
                  发版与周报
                </button>
              )}
            </div>
            <button type="button" className="btn" onClick={() => setRefreshTick((n) => n + 1)}>
              刷新
            </button>
          </div>
        </header>

        {health && (
          <section className="fl-kpis" aria-label="舰队总览">
            <div className="ob-kpi">
              <span className="ob-kpi-label">纳管仓库</span>
              <strong className="ob-kpi-val">{health.summary.totalRepos}</strong>
              <span className="ob-kpi-sub">白名单可用 {health.summary.allowlistedRepos} 个</span>
            </div>
            <div className="ob-kpi">
              <span className="ob-kpi-label">Open Issues / PR</span>
              <strong className="ob-kpi-val">
                {health.summary.totalOpenIssues} / {health.summary.totalOpenPulls}
              </strong>
              <span className="ob-kpi-sub">{health.authenticated ? `同步于 ${ago(health.fetchedAt, now)}` : '未连接 GitHub App'}</span>
            </div>
            <div className="ob-kpi">
              <span className="ob-kpi-label">待审批 / CI 告警</span>
              <strong
                className="ob-kpi-val"
                data-tone={health.summary.failingCi > 0 ? 'bad' : health.summary.totalPendingApprovals > 0 ? 'warn' : 'good'}
              >
                {health.summary.totalPendingApprovals} / {health.summary.failingCi}
              </strong>
              <span className="ob-kpi-sub">
                {health.summary.failingCi > 0 ? `${health.summary.failingCi} 个仓库 CI 失败` : '全部 CI 正常或无失败'}
              </span>
            </div>
            <div className="ob-kpi">
              <span className="ob-kpi-label">本地 Worktree 占用</span>
              <strong className="ob-kpi-val">{fmtBytes(health.summary.worktreeBytes)}</strong>
              <span className="ob-kpi-sub">
                共 {health.summary.totalWorktrees} 个 · 可安全回收 {health.summary.reclaimableWorktrees} 个
              </span>
            </div>
          </section>
        )}

        {tab === 'matrix' && (
          <section className="ob-card fl-panel" aria-label="多仓库健康矩阵">
            <div className="fl-toolbar">
              <div className="fl-group-pills" role="group" aria-label="按分组筛选仓库">
                <button type="button" aria-pressed={groupFilter === 'all'} onClick={() => setGroupFilter('all')}>
                  全部
                </button>
                <button type="button" aria-pressed={groupFilter === 'pinned'} onClick={() => setGroupFilter('pinned')}>
                  ★ 星标置顶
                </button>
                {usedGroups.map((g) => (
                  <button key={g} type="button" aria-pressed={groupFilter === g} onClick={() => setGroupFilter(g)}>
                    {g}
                  </button>
                ))}
              </div>
              <div className="fl-tools-right">
                <input
                  type="search"
                  className="fl-search"
                  value={search}
                  placeholder="搜索仓库、分组或备注…"
                  aria-label="搜索仓库、分组或备注"
                  onChange={(e) => setSearch(e.target.value)}
                />
                {selectedRepos.size > 0 && (
                  <button type="button" className="btn btn-primary" onClick={() => go({ view: 'fleet', tab: 'batch' })}>
                    对已选 {selectedRepos.size} 个仓库批量派发 →
                  </button>
                )}
              </div>
            </div>

            {healthState.error ? (
              <p className="wf-alert" role="alert">
                {healthState.error}
              </p>
            ) : loadingHealth ? (
              <p className="ob-muted">正在汇总各仓库健康状态与 GitHub 指标…</p>
            ) : matrixRepos.length === 0 ? (
              <p className="ob-muted">当前筛选条件下没有仓库。</p>
            ) : (
              <ul className="fl-repo-list" aria-label="仓库健康列表">
                {matrixRepos.map((repo) => {
                  const meta = metaMap[repo.repoId]
                  const checked = selectedRepos.has(repo.repoId)
                  const isEditing = editingRepo === repo.repoId
                  return (
                    <li key={repo.repoId} className="fl-repo-row" data-pinned={meta?.pinned || undefined}>
                      <div className="fl-repo-main">
                        <div className="fl-repo-top">
                          <label className="fl-check" title="勾选加入跨仓批量派发">
                            <input
                              type="checkbox"
                              disabled={!repo.allowlisted}
                              checked={checked}
                              onChange={() => toggleSelectRepo(repo.repoId)}
                            />
                            <span className="sr-only">选择 {repo.repoId}</span>
                          </label>
                          <button
                            type="button"
                            className="fl-pin"
                            aria-pressed={Boolean(meta?.pinned)}
                            aria-label={meta?.pinned ? `取消置顶 ${repo.repoId}` : `置顶 ${repo.repoId}`}
                            title={meta?.pinned ? '取消星标置顶' : '星标置顶（同步到左侧栏顶部）'}
                            onClick={() => toggleRepoPin(repo.repoId)}
                          >
                            {meta?.pinned ? '★' : '☆'}
                          </button>
                          <a
                            className="fl-repo-slug"
                            href={href({ view: 'repo', id: repo.repoId })}
                            onClick={() => setWorkspace(repo.repoId)}
                          >
                            {repo.repoId}
                          </a>
                          <code className="fl-branch">{repo.defaultBranch}</code>
                          {meta?.group && <span className="fl-group-tag">{meta.group}</span>}
                          {repo.readOnly && <span className="fl-soft-tag">只读</span>}
                          {!repo.allowlisted && <span className="fl-soft-tag">未加白</span>}
                          {repo.host === 'local' && <span className="fl-soft-tag">本地</span>}
                        </div>

                        {meta?.note && <p className="fl-repo-note">{meta.note}</p>}

                        <div className="fl-signals">
                          {repo.ciUrl && repo.ciStatus !== 'none' && repo.ciStatus !== 'unavailable' ? (
                            <a className="fl-ci" data-status={repo.ciStatus} href={repo.ciUrl} target="_blank" rel="noreferrer">
                              <i aria-hidden />
                              {CI_LABELS[repo.ciStatus]}
                              {repo.ciName ? ` · ${repo.ciName}` : ''}
                            </a>
                          ) : (
                            <span className="fl-ci" data-status={repo.ciStatus}>
                              <i aria-hidden />
                              {CI_LABELS[repo.ciStatus]}
                            </span>
                          )}

                          {repo.host !== 'local' && repo.provider !== 'gitlab' && (
                            <a
                              className="fl-metric-link"
                              href={href({ view: 'radar', repo: repo.repoId })}
                              onClick={() => setWorkspace(repo.repoId)}
                            >
                              Issues {repo.openIssues ?? '—'} · PR {repo.openPulls ?? '—'}
                            </a>
                          )}

                          <span className="fl-metric-text">
                            会话 {repo.totalRuns}（交付 {repo.deliveredRuns}）
                          </span>

                          {repo.pendingApprovals > 0 && repo.lastRunId && (
                            <a className="fl-pending" href={href({ view: 'run', id: repo.lastRunId, tab: 'steps' })}>
                              {repo.pendingApprovals} 项待审批
                            </a>
                          )}

                          {repo.lastRunAt && (
                            <span className="fl-metric-text">最近活动 {shortAgo(repo.lastRunAt, now)}</span>
                          )}
                        </div>

                        {isEditing && (
                          <div className="fl-edit-box">
                            <div className="fl-edit-grid">
                              <label className="md-field">
                                <span>所属分组</span>
                                <input
                                  list="fleet-groups"
                                  value={editGroup}
                                  placeholder="如：核心服务、前端应用…"
                                  onChange={(e) => setEditGroup(e.target.value)}
                                />
                              </label>
                              <datalist id="fleet-groups">
                                {allGroups.map((g) => (
                                  <option key={g} value={g} />
                                ))}
                              </datalist>
                              <label className="md-field">
                                <span>项目备注</span>
                                <input
                                  value={editNote}
                                  placeholder="一句话记录架构约束或负责人"
                                  onChange={(e) => setEditNote(e.target.value)}
                                />
                              </label>
                            </div>
                            <div className="fl-edit-actions">
                              <button type="button" className="btn" onClick={() => setEditingRepo(null)}>
                                取消
                              </button>
                              <button type="button" className="btn btn-primary" onClick={() => saveEditor(repo.repoId)}>
                                保存标签
                              </button>
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="fl-repo-actions">
                        <button type="button" className="btn" onClick={() => openEditor(repo.repoId)}>
                          {isEditing ? '收起' : '分组/备注'}
                        </button>
                        {repo.host !== 'local' && repo.provider !== 'gitlab' && (
                          <a className="btn" href={href({ view: 'radar', repo: repo.repoId })} onClick={() => setWorkspace(repo.repoId)}>
                            雷达
                          </a>
                        )}
                        <a className="btn btn-primary" href={href({ view: 'new', repo: repo.repoId })} onClick={() => setWorkspace(repo.repoId)}>
                          新任务
                        </a>
                      </div>
                    </li>
                  )
                })}
              </ul>
            )}
          </section>
        )}

        {tab === 'batch' && (
          <div className="fl-batch-layout">
            <section className="ob-card" aria-label="跨仓库批量派发">
              <div className="ob-card-head">
                <h2>跨仓库批量派发任务</h2>
                <span className="ob-muted">已选 {selectedRepos.size} / 12 个仓库</span>
              </div>

              <div className="fl-templates">
                <span className="ob-muted">快捷模板：</span>
                {BATCH_TEMPLATES.map((tpl) => (
                  <button
                    key={tpl.label}
                    type="button"
                    className="md-preset"
                    onClick={() => {
                      setCampTitle(tpl.title)
                      setCampTask(tpl.task)
                    }}
                  >
                    {tpl.label}
                  </button>
                ))}
              </div>

              <div className="fl-repo-selector">
                <div className="fl-sel-bar">
                  <span>选择目标仓库</span>
                  <div className="fl-sel-shortcuts">
                    <button
                      type="button"
                      onClick={() => setSelectedRepos(new Set(allowlistedList.filter((r) => metaMap[r.repoId]?.pinned).map((r) => r.repoId).slice(0, 12)))}
                    >
                      全选星标
                    </button>
                    {usedGroups.map((g) => (
                      <button
                        key={g}
                        type="button"
                        onClick={() => setSelectedRepos(new Set(allowlistedList.filter((r) => metaMap[r.repoId]?.group === g).map((r) => r.repoId).slice(0, 12)))}
                      >
                        选「{g}」
                      </button>
                    ))}
                    <button
                      type="button"
                      onClick={() => setSelectedRepos(new Set(allowlistedList.map((r) => r.repoId).slice(0, 12)))}
                    >
                      全选可用
                    </button>
                    <button type="button" onClick={() => setSelectedRepos(new Set())}>
                      清空
                    </button>
                  </div>
                </div>
                <div className="fl-sel-grid">
                  {allowlistedList.map((repo) => {
                    const checked = selectedRepos.has(repo.repoId)
                    return (
                      <label key={repo.repoId} className="fl-sel-chip" data-checked={checked || undefined}>
                        <input type="checkbox" checked={checked} onChange={() => toggleSelectRepo(repo.repoId)} />
                        <span>{repo.repoId}</span>
                        {repo.readOnly && <small>只读</small>}
                      </label>
                    )
                  })}
                  {allowlistedList.length === 0 && <p className="ob-muted">暂无白名单内的可派发仓库。</p>}
                </div>
              </div>

              <label className="md-field">
                <span>批次标题（可选）</span>
                <input value={campTitle} placeholder="例如：Q4 升级 Node 22 与 ESLint 9" onChange={(e) => setCampTitle(e.target.value)} />
              </label>

              <label className="md-field">
                <span>统一执行任务</span>
                <textarea
                  className="wf-textarea"
                  value={campTask}
                  placeholder="写下要在上述所有仓库执行的统一修改目标、兼容性要求与验证标准…"
                  onChange={(e) => {
                    setCampTask(e.target.value)
                    setBatchErr('')
                  }}
                />
              </label>

              <div className="fl-batch-opts">
                <label className="nt-opt">
                  <span className="sr-only">审批方式</span>
                  <select value={campMode} onChange={(e) => setCampMode(e.target.value as ApprovalMode)}>
                    <option value="ask">每步确认</option>
                    <option value="auto">自动推进</option>
                    <option value="never">仅本地提交</option>
                  </select>
                </label>
                {campMode === 'auto' && (
                  <label className="nt-check">
                    <input type="checkbox" checked={campPublish} onChange={(e) => setCampPublish(e.target.checked)} />
                    验证通过后自动开 PR
                  </label>
                )}
                {models.length > 0 && (
                  <label className="nt-opt nt-model">
                    <span className="sr-only">模型</span>
                    <select value={campModel} onChange={(e) => setCampModel(e.target.value)}>
                      <option value="">默认模型</option>
                      {models.map((m) => (
                        <option key={m.id} value={m.id}>
                          {m.name}（{m.model}）
                        </option>
                      ))}
                    </select>
                  </label>
                )}
                <button
                  type="button"
                  className="btn btn-primary fl-dispatch-btn"
                  disabled={dispatching || selectedRepos.size === 0 || !campTask.trim()}
                  onClick={() => void dispatchBatch()}
                >
                  {dispatching ? '派发中…' : `向 ${selectedRepos.size} 个仓库并行派发`}
                </button>
              </div>

              {batchErr && <p className="wf-alert" role="alert">{batchErr}</p>}
              {batchMsg && <p className="md-ok" role="status">{batchMsg}</p>}
            </section>

            <section className="ob-card" aria-label="批量编排进度看板">
              <div className="ob-card-head">
                <h2>批量编排看板</h2>
                <span className="ob-muted">{campaigns.length} 个批次</span>
              </div>
              {campaigns.length === 0 ? (
                <p className="ob-muted">还没有发起过跨仓库批量任务。在上方勾选多个仓库即可一键派发并在此聚合追踪。</p>
              ) : (
                <div className="fl-campaigns">
                  {campaigns.map((camp) => {
                    const total = camp.items.length
                    const done = camp.items.filter((i) => i.status === 'delivered' || i.status === 'delivered_local').length
                    const waiting = camp.items.filter((i) => i.status === 'awaiting_approval').length
                    const failed = camp.items.filter((i) => i.error || i.status === 'failed' || i.status === 'cancelled').length
                    const pct = total > 0 ? Math.round((done / total) * 100) : 0
                    return (
                      <article key={camp.id} className="fl-camp-card">
                        <header className="fl-camp-head">
                          <div>
                            <strong>{camp.title}</strong>
                            <small>
                              发起于 {ago(camp.createdAt, now)} · {total} 个仓库 · 交付 {done}
                              {waiting > 0 ? ` · 待审批 ${waiting}` : ''}
                              {failed > 0 ? ` · 失败/跳过 ${failed}` : ''}
                            </small>
                          </div>
                          <code className="fl-camp-pct">{pct}%</code>
                        </header>
                        <div className="ob-kpi-bar" aria-hidden>
                          <i style={{ width: `${pct}%` }} />
                        </div>
                        <ul className="fl-camp-items">
                          {camp.items.map((item) => (
                            <li key={item.repoId} className="fl-camp-item">
                              <code>{item.repoId}</code>
                              {item.error ? (
                                <span className="fl-camp-err">{item.error}</span>
                              ) : item.runId ? (
                                <a className="fl-camp-run" data-status={item.status} href={href({ view: 'run', id: item.runId, tab: 'steps' })}>
                                  {statusText(item.status)}
                                  {item.prNumber ? ` · PR #${item.prNumber}` : ''}
                                  {' →'}
                                </a>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      </article>
                    )
                  })}
                </div>
              )}
            </section>
          </div>
        )}

        {tab === 'worktrees' && (
          <section className="ob-card fl-panel" aria-label="Worktree 本地磁盘管家">
            <div className="fl-wt-head">
              <div>
                <h2>本地 Worktree 磁盘管家</h2>
                <p className="ob-muted">
                  根目录：<code>{wt?.root ?? '~/.puffin/worktrees'}</code> · 受保护的活跃运行与可续跑断点不会被删除，已完成运行会在清理前自动归档历史报告。
                </p>
              </div>
              <button
                type="button"
                className="btn btn-primary"
                disabled={cleaning !== null || !wt || wt.reclaimableCount === 0}
                onClick={() => void runCleanup('reclaimable')}
              >
                {cleaning === '__all__'
                  ? '安全回收中…'
                  : wt && wt.reclaimableCount > 0
                    ? `一键回收 ${wt.reclaimableCount} 个（释放 ${fmtBytes(wt.reclaimableBytes)}）`
                    : '暂无可回收目录'}
              </button>
            </div>

            {cleanErr && <p className="wf-alert" role="alert">{cleanErr}</p>}
            {cleanResult && (
              <p className="md-ok" role="status">
                已安全回收 {cleanResult.removed.length} 个 worktree，释放 {fmtBytes(cleanResult.freedBytes)}
                {cleanResult.skipped.length > 0 ? `；跳过 ${cleanResult.skipped.length} 个受保护项。` : '。'}
              </p>
            )}
            {wtState.error && <p className="wf-alert" role="alert">{wtState.error}</p>}

            {!wt ? (
              <p className="ob-muted">正在扫描本地 Worktree 磁盘占用…</p>
            ) : wt.items.length === 0 ? (
              <p className="ob-muted">本地 worktrees 目录非常干净，当前没有任何残留工作区。</p>
            ) : (
              <ul className="fl-wt-list" aria-label="Worktree 目录列表">
                {wt.items.map((item) => (
                  <li key={item.id} className="fl-wt-row" data-reclaimable={item.reclaimable || undefined}>
                    <div className="fl-wt-main">
                      <div className="fl-wt-top">
                        <code>{item.id}</code>
                        {item.repoId && <span className="fl-group-tag">{item.repoId}</span>}
                        {item.active && <span className="fl-wt-badge" data-tone="warn">运行中保护</span>}
                        {!item.active && item.hasCheckpoint && <span className="fl-wt-badge" data-tone="warn">断点保护</span>}
                        {item.orphan && <span className="fl-wt-badge">孤儿目录</span>}
                        {item.archived && <span className="fl-wt-badge" data-tone="good">已归档</span>}
                        {!item.active && !item.hasCheckpoint && !item.orphan && !item.archived && (
                          <span className="fl-wt-badge">清理前自动归档</span>
                        )}
                      </div>
                      {item.task && <p className="fl-repo-note">{item.task}</p>}
                      <div className="fl-wt-meta">
                        <span>{item.files.toLocaleString('zh-CN')} 个文件</span>
                        <span>更新于 {shortAgo(item.updatedAt, now)}</span>
                        {item.branch && <code>{item.branch}</code>}
                        {item.reason && <span className="fl-wt-reason">{item.reason}</span>}
                      </div>
                    </div>
                    <div className="fl-wt-side">
                      <div className="fl-wt-size">
                        <strong>{fmtBytes(item.sizeBytes)}</strong>
                        <div className="ob-mini-bar">
                          <i style={{ width: `${Math.max(4, (item.sizeBytes / maxWtBytes) * 100)}%` }} />
                        </div>
                      </div>
                      <button
                        type="button"
                        className="btn"
                        disabled={!item.reclaimable || cleaning !== null}
                        title={item.reason ?? '清理此 worktree 释放磁盘空间'}
                        onClick={() => void runCleanup('single', item.id)}
                      >
                        {cleaning === item.id ? '清理中…' : item.reclaimable ? '安全清理' : '受保护'}
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}

        {tab === 'release' && gateway.studio && (
          <section className="ob-card fl-panel" aria-label="发版说明与工程周报生成器">
            <div className="fl-wt-head">
              <div>
                <h2>Release Notes 与跨仓工程周报</h2>
                <p className="ob-muted">
                  汇总选定仓库周期内已合并 PR、已关闭 Issue 与 Puffin 本地交付记录，自动按特性/修复/优化/文档归类生成可发布 Markdown。
                </p>
              </div>
              <div className="fl-head-actions">
                <div className="st-seg" role="group" aria-label="统计周期">
                  {[7, 14, 30].map((d) => (
                    <button key={d} type="button" aria-pressed={relDays === d} onClick={() => setRelDays(d)}>
                      近 {d} 天
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  disabled={relLoading || allowlistedList.length === 0}
                  onClick={() => void generateRelease()}
                >
                  {relLoading
                    ? '聚合中…'
                    : selectedRepos.size > 0
                      ? `生成（已选 ${selectedRepos.size} 仓）`
                      : `生成（全部 ${allowlistedList.length} 仓）`}
                </button>
              </div>
            </div>

            <div className="fl-repo-selector">
              <div className="fl-sel-bar">
                <span>选择纳入汇总的仓库（不勾选时默认汇总全部可用仓库）</span>
                <div className="fl-sel-shortcuts">
                  <button type="button" onClick={() => setSelectedRepos(new Set(allowlistedList.map((r) => r.repoId).slice(0, 12)))}>
                    全选
                  </button>
                  <button type="button" onClick={() => setSelectedRepos(new Set())}>
                    清空
                  </button>
                </div>
              </div>
              <div className="fl-sel-grid">
                {allowlistedList.map((repo) => {
                  const checked = selectedRepos.has(repo.repoId)
                  return (
                    <label key={repo.repoId} className="fl-sel-chip" data-checked={checked || undefined}>
                      <input type="checkbox" checked={checked} onChange={() => toggleSelectRepo(repo.repoId)} />
                      <span>{repo.repoId}</span>
                    </label>
                  )
                })}
              </div>
            </div>

            {relErr && <p className="wf-alert" role="alert">{relErr}</p>}

            {relData && (
              <div className="fl-rel-out">
                <div className="fl-rel-bar">
                  <div className="br-chips">
                    <span className="br-chip" data-tone="good">合并 PR {relData.stats.mergedPrs}</span>
                    <span className="br-chip">关闭 Issue {relData.stats.closedIssues}</span>
                    <span className="br-chip">Puffin 交付 {relData.stats.puffinRuns}</span>
                    <span className="br-chip">贡献者 {relData.stats.contributors.length}</span>
                  </div>
                  <CopyButton text={relData.markdown} label="复制 Markdown" />
                </div>
                <pre className="pr-md fl-rel-md">{relData.markdown}</pre>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
