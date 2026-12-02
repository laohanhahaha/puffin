import { useEffect, useState } from 'react'
import { shortAgo } from '../format'
import { useRepoMetaMap } from '../repoMeta'
import { useSettings } from '../settings'
import { href, realMode, setWorkspace, useGateway, useNow, useWorkspace, type Route } from '../store'
import type { Repo, Run, RunStatus } from '../types'
import { GitHubConnection } from './GitHubConnection'

const ACTIVE = new Set<RunStatus>(['queued', 'running', 'awaiting_approval'])
const COLLAPSED_KEY = 'puffin.collapsedRepos'
const MAX_VISIBLE_RUNS = 6

function loadCollapsed(): Set<string> {
  try {
    const raw = window.localStorage.getItem(COLLAPSED_KEY)
    const parsed = raw ? (JSON.parse(raw) as unknown) : []
    return Array.isArray(parsed) ? new Set(parsed.filter((x): x is string => typeof x === 'string')) : new Set()
  } catch {
    return new Set()
  }
}

function saveCollapsed(next: Set<string>) {
  try {
    window.localStorage.setItem(COLLAPSED_KEY, JSON.stringify([...next]))
  } catch {
    // Ignore storage failures in restricted contexts.
  }
}

function FolderIcon() {
  return (
    <svg className="ws-folder-icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M1.8 4.4A1.4 1.4 0 0 1 3.2 3h3.1l1.3 1.5h5.2a1.4 1.4 0 0 1 1.4 1.4v5.7a1.4 1.4 0 0 1-1.4 1.4H3.2a1.4 1.4 0 0 1-1.4-1.4V4.4Z" />
    </svg>
  )
}

function RunItem({ run, current, now }: { run: Run; current: boolean; now: number }) {
  const showDot = ACTIVE.has(run.status) || run.status === 'failed'
  return (
    <a
      className="s-item"
      data-status={run.status}
      aria-current={current ? 'page' : undefined}
      href={href({ view: 'run', id: run.id, tab: 'steps' })}
      title={run.task}
      onClick={() => setWorkspace(run.repoId)}
    >
      <span className="s-task">{run.task}</span>
      {showDot ? <span className="s-dot" aria-hidden /> : <span className="s-time">{shortAgo(run.finishedAt ?? run.createdAt, now)}</span>}
    </a>
  )
}

interface RepoGroup {
  id: string
  name: string
  owner: string
  repo?: Repo
  runs: Run[]
  latestAt: number
  hasActive: boolean
  hasAwaiting: boolean
}

export function SessionList({ route, onOpenPalette }: { route: Route; onOpenPalette?: () => void }) {
  const { runs, repos, connected, notice } = useGateway()
  const settings = useSettings()
  const metaMap = useRepoMetaMap()
  const rawWorkspace = useWorkspace()
  const now = useNow(30_000)
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState<string>('all')
  const [collapsed, setCollapsed] = useState<Set<string>>(() => loadCollapsed())
  const [expandedAll, setExpandedAll] = useState<Set<string>>(() => new Set())

  const activeRepo = rawWorkspace && repos.some((r) => r.id === rawWorkspace) ? rawWorkspace : undefined

  useEffect(() => {
    if (rawWorkspace && repos.length > 0 && !activeRepo) setWorkspace(undefined)
  }, [rawWorkspace, repos.length, activeRepo])

  const parents = runs.filter((r) => !r.parentId)
  const currentId = route.view === 'run' ? route.id : undefined
  const currentRunRepo = route.view === 'run' ? runs.find((r) => r.id === currentId)?.repoId : route.view === 'repo' ? route.id : route.view === 'new' || route.view === 'radar' ? route.repo : undefined

  const runsByRepo = new Map<string, Run[]>()
  for (const run of parents) {
    const list = runsByRepo.get(run.repoId)
    if (list) list.push(run)
    else runsByRepo.set(run.repoId, [run])
  }

  const nameCounts = new Map<string, number>()
  for (const repo of repos) nameCounts.set(repo.name, (nameCounts.get(repo.name) ?? 0) + 1)

  const seenRepoIds = new Set<string>()
  const groups: RepoGroup[] = []

  const addGroup = (id: string, name: string, owner: string, repo?: Repo) => {
    seenRepoIds.add(id)
    const repoRuns = (runsByRepo.get(id) ?? []).slice().sort((a, b) => b.createdAt - a.createdAt)
    groups.push({
      id,
      name,
      owner,
      repo,
      runs: repoRuns,
      latestAt: repoRuns[0]?.createdAt ?? 0,
      hasActive: repoRuns.some((r) => ACTIVE.has(r.status)),
      hasAwaiting: repoRuns.some((r) => r.status === 'awaiting_approval'),
    })
  }

  for (const repo of repos) addGroup(repo.id, repo.name, repo.owner, repo)
  for (const repoId of runsByRepo.keys()) {
    if (seenRepoIds.has(repoId)) continue
    const parts = repoId.split('/')
    addGroup(repoId, parts.at(-1) ?? repoId, parts.slice(0, -1).join('/'))
  }

  // 星标置顶优先，其次按待审批、活跃状态和最近会话排序。
  groups.sort((a, b) => {
    const pinA = metaMap[a.id]?.pinned ? 1 : 0
    const pinB = metaMap[b.id]?.pinned ? 1 : 0
    if (pinA !== pinB) return pinB - pinA
    if (a.hasAwaiting !== b.hasAwaiting) return a.hasAwaiting ? -1 : 1
    if (a.hasActive !== b.hasActive) return a.hasActive ? -1 : 1
    if (Boolean(a.runs.length) !== Boolean(b.runs.length)) return a.runs.length ? -1 : 1
    return b.latestAt - a.latestAt
  })

  const customGroups = [...new Set(groups.map((g) => metaMap[g.id]?.group).filter((x): x is string => Boolean(x)))]
  const hasPinned = groups.some((g) => metaMap[g.id]?.pinned)
  const activeGroupFilter = groupFilter !== 'all' && groupFilter !== 'pinned' && !customGroups.includes(groupFilter) ? 'all' : groupFilter

  const query = search.trim().toLowerCase()
  const visibleGroups = groups
    .filter((group) => {
      const m = metaMap[group.id]
      if (activeGroupFilter === 'pinned') return Boolean(m?.pinned)
      if (activeGroupFilter !== 'all') return m?.group === activeGroupFilter
      return true
    })
    .map((group) => {
      if (!query) return group
      const m = metaMap[group.id]
      const repoMatch =
        group.id.toLowerCase().includes(query) ||
        group.name.toLowerCase().includes(query) ||
        (m?.group ?? '').toLowerCase().includes(query)
      const matchedRuns = group.runs.filter((r) => r.task.toLowerCase().includes(query))
      if (!repoMatch && matchedRuns.length === 0) return null
      return { ...group, runs: repoMatch ? group.runs : matchedRuns }
    })
    .filter((g): g is RepoGroup => g !== null)

  const toggleGroup = (repoId: string) => {
    setWorkspace(repoId)
    setCollapsed((prev) => {
      const next = new Set(prev)
      if (next.has(repoId)) next.delete(repoId)
      else next.add(repoId)
      saveCollapsed(next)
      return next
    })
  }

  const toggleExpandAll = (repoId: string) => {
    setExpandedAll((prev) => {
      const next = new Set(prev)
      if (next.has(repoId)) next.delete(repoId)
      else next.add(repoId)
      return next
    })
  }

  return (
    <nav className="side" aria-label="会话">
      <div className="side-top">
        <a className="brand" href="#/">
          <span className="brand-mark" aria-hidden>
            <svg viewBox="12.5 12 40 40" fill="none">
              <path
                fillRule="evenodd"
                clipRule="evenodd"
                d="M16.5 14H29.2A12.3 12.3 0 0 1 29.2 38.6H24.1V50H16.5ZM24.1 20.85V31.75H29.8A5.45 5.45 0 0 0 29.8 20.85Z"
                fill="#ffffff"
              />
              <path
                d="M40.08 17.65L50.8 27L40.08 34.95A13.9 13.9 0 0 0 40.08 17.65Z"
                fill="#f59e0b"
              />
            </svg>
          </span>
          puffin
        </a>
        <div className="side-actions">
          {onOpenPalette && (
            <button
              type="button"
              className="side-cmd-btn"
              onClick={onOpenPalette}
              aria-label="打开命令面板（Ctrl+K）"
              title="命令面板（Ctrl+K）"
            >
              <kbd>⌘K</kbd>
            </button>
          )}
          <a className="side-new" href={href({ view: 'new', repo: activeRepo ?? currentRunRepo })} aria-current={route.view === 'new' ? 'page' : undefined}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
              <path d="M8 3v10M3 8h10" />
            </svg>
            新任务
          </a>
        </div>
      </div>

      <div className="side-nav" aria-label="视图导航">
        <a className="side-nav-item" href="#/fleet" aria-current={route.view === 'fleet' ? 'page' : undefined}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1.1" />
            <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1.1" />
            <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1.1" />
            <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1.1" />
          </svg>
          <span>舰队</span>
        </a>
        <a className="side-nav-item" href={href({ view: 'radar', repo: activeRepo ?? currentRunRepo })} aria-current={route.view === 'radar' ? 'page' : undefined}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="8" cy="8" r="5.8" />
            <circle cx="8" cy="8" r="2.6" />
            <path d="M8 8l4-4" />
          </svg>
          <span>雷达</span>
        </a>
        <a className="side-nav-item" href="#/workflows" aria-current={route.view === 'workflows' ? 'page' : undefined}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="4.2" cy="4.2" r="1.7" />
            <circle cx="11.8" cy="4.2" r="1.7" />
            <circle cx="8" cy="12" r="1.7" />
            <path d="M4.2 5.9v1.1a2.1 2.1 0 0 0 2.1 2.1h3.4a2.1 2.1 0 0 0 2.1-2.1V5.9M8 9.1v1.2" />
          </svg>
          <span>流程</span>
        </a>
        <a className="side-nav-item" href="#/metrics" aria-current={route.view === 'metrics' ? 'page' : undefined}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M2 9.2h2.5l1.7-4.5 2.5 6.6 1.8-3.4H14" />
          </svg>
          <span>观测</span>
        </a>
        <a className="side-nav-item" href="#/plugins" aria-current={route.view === 'plugins' ? 'page' : undefined}>
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6 2.5v3M10 2.5v3M4.2 5.5h7.6v2.1a3.8 3.8 0 0 1-7.6 0V5.5ZM8 11.4V14" />
          </svg>
          <span>插件</span>
        </a>
        {settings.expWorktreeArena && (
          <a className="side-nav-item" href="#/arena" aria-current={route.view === 'arena' ? 'page' : undefined}>
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M2.5 12.5V5.2l3.8 2.4L8 3.5l1.7 4.1 3.8-2.4v7.3H2.5Z" />
            </svg>
            <span>对比</span>
          </a>
        )}
      </div>

      {(realMode || groups.length > 3 || parents.length > 5) && (
        <div className="ws-search ws-search-top">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input type="search" aria-label="搜索仓库或会话" placeholder="搜索仓库或会话" value={search} onChange={(e) => setSearch(e.target.value)} />
        </div>
      )}

      {(hasPinned || customGroups.length > 0) && (
        <div className="ws-groups" aria-label="按分组筛选侧栏仓库">
          <button type="button" aria-pressed={activeGroupFilter === 'all'} onClick={() => setGroupFilter('all')}>
            全部
          </button>
          {hasPinned && (
            <button type="button" aria-pressed={activeGroupFilter === 'pinned'} onClick={() => setGroupFilter('pinned')}>
              ★ 星标
            </button>
          )}
          {customGroups.map((g) => (
            <button key={g} type="button" aria-pressed={activeGroupFilter === g} onClick={() => setGroupFilter(g)}>
              {g}
            </button>
          ))}
        </div>
      )}

      {groups.length > 0 && (
        <div className="ws-section-label">
          <span>工作空间</span>
          <span className="ws-section-count">{visibleGroups.length}</span>
        </div>
      )}

      <div className="s-scroll" aria-label="仓库与会话">
        {visibleGroups.length === 0 ? (
          <p className="s-empty">{groups.length === 0 ? '暂无仓库，连接 GitHub 后自动同步。' : '没有匹配的仓库或会话。'}</p>
        ) : (
          visibleGroups.map((group) => {
            const isCollapsed = !query && collapsed.has(group.id)
            const isFocused = currentRunRepo === group.id || activeRepo === group.id
            const showOwner = (nameCounts.get(group.name) ?? 0) > 1
            const showAll = Boolean(query) || expandedAll.has(group.id)
            const visibleRuns = showAll ? group.runs : group.runs.slice(0, MAX_VISIBLE_RUNS)
            const hiddenCount = group.runs.length - visibleRuns.length

            return (
              <section key={group.id} className="ws-tree-group" data-active={isFocused || undefined} aria-label={group.id}>
                <div className="ws-tree-head">
                  <button
                    type="button"
                    className="ws-tree-toggle"
                    aria-expanded={!isCollapsed}
                    onClick={() => toggleGroup(group.id)}
                    title={group.id}
                  >
                    <svg className="ws-chevron" data-open={!isCollapsed || undefined} viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M4.2 2.8 7.6 6 4.2 9.2" />
                    </svg>
                    <FolderIcon />
                    <span className="ws-tree-name">{group.name}</span>
                    {metaMap[group.id]?.pinned && <span className="ws-pin" aria-label="已置顶" title="星标置顶">★</span>}
                    {showOwner && group.owner && <span className="ws-owner">{group.owner}</span>}
                    {group.repo?.permissions?.push === false && <span className="ws-badge">只读</span>}
                    {isCollapsed && group.hasAwaiting && <span className="ws-dot" aria-label="有待审批" />}
                    {isCollapsed && !group.hasAwaiting && group.runs.length > 0 && <span className="ws-meta">{group.runs.length}</span>}
                  </button>
                  <div className="ws-tree-actions">
                    <a
                      className="ws-tree-act"
                      href={href({ view: 'new', repo: group.id })}
                      onClick={() => setWorkspace(group.id)}
                      aria-label={`在 ${group.id} 新建任务`}
                      title={`在 ${group.id} 新建任务`}
                    >
                      <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
                        <path d="M8 3.5v9M3.5 8h9" />
                      </svg>
                    </a>
                    {group.repo && (
                      <a
                        className="ws-tree-act s-repo"
                        href={href({ view: 'repo', id: group.id })}
                        aria-current={route.view === 'repo' && route.id === group.id ? 'page' : undefined}
                        onClick={() => setWorkspace(group.id)}
                        aria-label={`查看 ${group.id} 详情`}
                        title={`${group.id} 仓库详情`}
                      >
                        <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <circle cx="8" cy="8" r="6" />
                          <path d="M8 7.5v3M8 5.2h.01" />
                        </svg>
                      </a>
                    )}
                  </div>
                </div>

                <div className="ws-tree-collapse" data-open={!isCollapsed || undefined}>
                  <div className="ws-tree-collapse-inner">
                    <div className="ws-tree-children">
                      {visibleRuns.length === 0 ? (
                        <a
                          className="ws-tree-empty"
                          href={href({ view: 'new', repo: group.id })}
                          onClick={() => setWorkspace(group.id)}
                        >
                          还没有会话
                        </a>
                      ) : (
                        <>
                          {visibleRuns.map((run) => (
                            <RunItem key={run.id} run={run} current={run.id === currentId} now={now} />
                          ))}
                          {hiddenCount > 0 && (
                            <button type="button" className="ws-tree-more" onClick={() => toggleExpandAll(group.id)}>
                              展开其余 {hiddenCount} 条会话
                            </button>
                          )}
                          {showAll && !query && group.runs.length > MAX_VISIBLE_RUNS && (
                            <button type="button" className="ws-tree-more" onClick={() => toggleExpandAll(group.id)}>
                              收起部分会话
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </div>
              </section>
            )
          })
        )}
      </div>

      <div className="side-bottom">
        {realMode && <GitHubConnection />}
        <a
          className="side-nav-item side-settings"
          href="#/settings"
          aria-current={route.view === 'settings' ? 'page' : undefined}
          title="设置"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <circle cx="8" cy="8" r="2.3" />
            <path d="M13.2 8a5.2 5.2 0 0 0-.08-.9l1.38-1.08-1.2-2.08-1.66.52a5.2 5.2 0 0 0-1.56-.9L9.7 1.8H7.3l-.38 1.76a5.2 5.2 0 0 0-1.56.9l-1.66-.52L2.5 6.02 3.88 7.1a5.2 5.2 0 0 0 0 1.8L2.5 9.98l1.2 2.08 1.66-.52a5.2 5.2 0 0 0 1.56.9l.38 1.76h2.4l.38-1.76a5.2 5.2 0 0 0 1.56-.9l1.66.52 1.2-2.08-1.38-1.08c.05-.3.08-.6.08-.9Z" />
          </svg>
          <span>设置</span>
        </a>
      </div>

      {notice && <p className="s-foot s-notice">{notice}</p>}
      <p className="s-foot">
        <span className="s-conn-dot" data-state={realMode ? (connected ? 'online' : 'offline') : 'mock'} aria-hidden />
        <span>{realMode ? (connected ? '已连接 Gateway' : 'Gateway 未连接，正在重连') : '演示模式：未连接 Gateway，会话内容来自预置剧本'}</span>
      </p>
    </nav>
  )
}
