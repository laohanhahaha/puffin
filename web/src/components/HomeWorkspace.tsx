import { useEffect, useState } from 'react'
import { shortAgo, STATUS_LABEL } from '../format'
import { getSettings } from '../settings'
import { gateway, go, href, realMode, setWorkspace, useGateway, useNow } from '../store'
import type { ApprovalMode, PluginCommandSummary } from '../types'

const QUICK_PROMPTS = [
  '排查最近失败的测试并补全边界用例',
  '梳理核心模块依赖并整理优化建议',
  '核对接口实现与 README 文档是否一致',
]

export function HomeWorkspace({ activeRepo }: { activeRepo?: string }) {
  const { repos, runs, connected } = useGateway()
  const now = useNow(30_000)
  const [selectedRepo, setSelectedRepo] = useState('')
  const [task, setTask] = useState('')
  const [mode, setMode] = useState<ApprovalMode>(() => getSettings().defaultApprovalMode)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [pluginCommands, setPluginCommands] = useState<PluginCommandSummary[]>([])

  useEffect(() => {
    if (!gateway.plugins) return
    let cancelled = false
    void gateway.plugins
      .list(activeRepo)
      .then((snap) => {
        if (!cancelled) setPluginCommands(snap.commands)
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [activeRepo])

  const repoId = selectedRepo || activeRepo || repos[0]?.id || ''
  const targetRepo = repos.find((r) => r.id === repoId)
  const readOnly = targetRepo?.permissions?.push === false

  const parentRuns = runs.filter((r) => !r.parentId)
  const recentRuns = parentRuns
    .filter((r) => !activeRepo || r.repoId === activeRepo)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 4)
  const runningCount = parentRuns.filter((r) => r.status === 'running' || r.status === 'queued').length
  const pendingCount = parentRuns.reduce((n, r) => n + r.approvals.filter((a) => a.status === 'pending').length, 0)
  const deliveredCount = parentRuns.filter((r) => r.status === 'delivered').length

  const visibleRepos = activeRepo ? repos.filter((r) => r.id === activeRepo) : repos

  const submit = async () => {
    if (sending) return
    if (!task.trim()) return setError('请先输入想让 Puffin 完成的任务描述。')
    if (!targetRepo) return setError('请先选择一个已接入的仓库，或在左下角连接 GitHub 同步仓库。')
    setSending(true)
    setError('')
    const willPublish = !readOnly && (mode === 'ask' || (mode === 'auto' && getSettings().defaultAutoPublish))
    const res = await gateway.create({
      repoId: targetRepo.id,
      base: targetRepo.defaultBranch || 'main',
      task: task.trim(),
      approvalMode: mode,
      publish: willPublish,
    })
    setSending(false)
    if (!res.ok) return setError(res.error)
    setTask('')
    go({ view: 'run', id: res.id, tab: 'steps' })
  }

  return (
    <main className="ob-shell hm-shell" aria-label="工作台首页">
      <div className="hm-wrap">
        <header className="hm-hero">
          <div className="hm-hero-main">
            <span className="hm-logo" aria-hidden>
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
            <div className="hm-hero-copy">
              <div className="hm-hero-title-row">
                <h1>{activeRepo ? activeRepo : 'Puffin 工作台'}</h1>
                <span className="hm-pill" data-online={realMode ? connected : true}>
                  <span className="hm-pill-dot" aria-hidden />
                  {realMode ? (connected ? 'Gateway 在线' : '正在重连') : '演示模式'}
                </span>
              </div>
              <p>
                {activeRepo
                  ? recentRuns.length > 0
                    ? `当前工作空间共有 ${recentRuns.length} 条近期会话，可快速继续或直接发起新任务。`
                    : '当前工作空间还没有会话，可以直接在下方发起任务，或浏览雷达与仓库画像。'
                  : '在独立 Git worktree 中规划、改动、验证并交付草稿 PR，全流程本地可控。'}
              </p>
            </div>
          </div>

          <div className="hm-stats" aria-label="工作台概览">
            <a className="hm-stat" href="#/fleet">
              <span>纳管仓库</span>
              <strong>{repos.length}</strong>
            </a>
            <a className="hm-stat" href="#/metrics">
              <span>进行中</span>
              <strong>{runningCount}</strong>
            </a>
            <a className="hm-stat" href="#/fleet" data-accent={pendingCount > 0 || undefined}>
              <span>待审批</span>
              <strong>{pendingCount}</strong>
            </a>
            <a className="hm-stat" href="#/metrics">
              <span>已交付</span>
              <strong>{deliveredCount}</strong>
            </a>
          </div>
        </header>

        <section className="hm-launch" aria-label="快速发起任务">
          <form
            className="composer hm-composer"
            onSubmit={(e) => {
              e.preventDefault()
              void submit()
            }}
          >
            <textarea
              rows={2}
              value={task}
              placeholder="直接描述要交给 Puffin 的研发任务，按 Enter 立即启动（Shift+Enter 换行）…"
              aria-label="快速任务描述"
              onChange={(e) => {
                setTask(e.target.value)
                setError('')
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  void submit()
                }
              }}
            />
            <div className="hm-composer-bar">
              <label className="nt-opt hm-repo-select" title="目标仓库">
                <span className="sr-only">目标仓库</span>
                <select value={repoId} onChange={(e) => setSelectedRepo(e.target.value)} disabled={repos.length === 0}>
                  {repos.length === 0 ? (
                    <option value="">暂未同步仓库</option>
                  ) : (
                    repos.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.id}
                      </option>
                    ))
                  )}
                </select>
              </label>
              <label className="nt-opt" title="审批策略">
                <span className="sr-only">审批策略</span>
                <select value={mode} onChange={(e) => setMode(e.target.value as ApprovalMode)}>
                  <option value="ask">每步确认</option>
                  <option value="auto">自动推进</option>
                  <option value="never">仅本地提交</option>
                </select>
              </label>
              <a className="btn-text hm-full-new" href={href({ view: 'new', repo: repoId || undefined })}>
                完整表单 ↗
              </a>
              <button
                type="submit"
                className="btn btn-primary hm-submit"
                disabled={sending || !task.trim() || !targetRepo}
              >
                {sending ? '创建中…' : '开始任务'}
              </button>
            </div>
          </form>
          {error && (
            <p className="nt-note" data-warn role="alert">
              {error}
            </p>
          )}
          <div className="hm-chips" aria-label="快捷任务模板">
            {pluginCommands.map((cmd) => (
              <button
                key={`${cmd.plugin}:${cmd.name}`}
                type="button"
                className="hm-chip hm-chip-cmd"
                title={`${cmd.description}（插件 ${cmd.plugin}）`}
                onClick={() => setTask(`/${cmd.name} `)}
              >
                <code>/{cmd.name}</code> {cmd.description}
              </button>
            ))}
            {QUICK_PROMPTS.map((prompt) => (
              <button key={prompt} type="button" className="hm-chip" onClick={() => setTask(prompt)}>
                {prompt}
              </button>
            ))}
          </div>
        </section>

        <section className="hm-bento" aria-label="快捷入口">
          <a className="hm-card" href="#/fleet">
            <span className="hm-card-icon" aria-hidden>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2.2" y="2.2" width="4.6" height="4.6" rx="1.1" />
                <rect x="9.2" y="2.2" width="4.6" height="4.6" rx="1.1" />
                <rect x="2.2" y="9.2" width="4.6" height="4.6" rx="1.1" />
                <rect x="9.2" y="9.2" width="4.6" height="4.6" rx="1.1" />
              </svg>
            </span>
            <div className="hm-card-body">
              <strong>多项目舰队中心</strong>
              <span>健康矩阵、跨仓批量派发、Worktree 磁盘管家与周报</span>
            </div>
          </a>
          <a className="hm-card" href={href({ view: 'radar', repo: repoId || undefined })}>
            <span className="hm-card-icon" aria-hidden>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="8" cy="8" r="5.8" />
                <circle cx="8" cy="8" r="2.6" />
                <path d="M8 8l4-4" />
              </svg>
            </span>
            <div className="hm-card-body">
              <strong>Issue & PR 实时雷达</strong>
              <span>一键认领 GitHub Issue、跟进评审与 CI 失败自愈</span>
            </div>
          </a>
          <a className="hm-card" href="#/workflows">
            <span className="hm-card-icon" aria-hidden>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                <circle cx="4.2" cy="4.2" r="1.7" />
                <circle cx="11.8" cy="4.2" r="1.7" />
                <circle cx="8" cy="12" r="1.7" />
                <path d="M4.2 5.9v1.1a2.1 2.1 0 0 0 2.1 2.1h3.4a2.1 2.1 0 0 0 2.1-2.1V5.9M8 9.1v1.2" />
              </svg>
            </span>
            <div className="hm-card-body">
              <strong>自动化流程编排</strong>
              <span>声明式串行流水线与可持久化恢复的人工审批节点</span>
            </div>
          </a>
          <a className="hm-card" href="#/metrics">
            <span className="hm-card-icon" aria-hidden>
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2 9.2h2.5l1.7-4.5 2.5 6.6 1.8-3.4H14" />
              </svg>
            </span>
            <div className="hm-card-body">
              <strong>工程观测大盘</strong>
              <span>追踪交付成功率、Token 成本分布与失败归因分析</span>
            </div>
          </a>
        </section>

        {recentRuns.length > 0 && (
          <section className="hm-recent" aria-label="最近会话">
            <div className="hm-section-head">
              <h2>最近会话</h2>
              <a className="btn-text" href="#/metrics">
                查看全部观测 →
              </a>
            </div>
            <div className="hm-recent-grid">
              {recentRuns.map((run) => (
                <a
                  key={run.id}
                  className="hm-recent-card"
                  href={href({ view: 'run', id: run.id, tab: 'steps' })}
                  onClick={() => setWorkspace(run.repoId)}
                >
                  <div className="hm-recent-top">
                    <span className="hm-recent-repo">{run.repoId}</span>
                    <span className="t-status" data-status={run.status}>
                      {STATUS_LABEL[run.status]}
                    </span>
                  </div>
                  <strong className="hm-recent-task">{run.task}</strong>
                  <span className="hm-recent-time">{shortAgo(run.finishedAt ?? run.createdAt, now)}</span>
                </a>
              ))}
            </div>
          </section>
        )}

        <section className="hm-repos" aria-label="仓库快速入口">
          <div className="hm-section-head">
            <h2>{activeRepo ? '当前工作空间仓库' : `已接入仓库（${visibleRepos.length}）`}</h2>
            {activeRepo ? (
              <button type="button" className="btn-text" onClick={() => setWorkspace(undefined)}>
                查看全部仓库
              </button>
            ) : (
              <a className="btn-text" href="#/settings/workspace">
                管理工作空间 →
              </a>
            )}
          </div>

          {visibleRepos.length === 0 ? (
            <div className="hm-empty-card">
              <p>还没有同步仓库。你可以在左下角点击「连接 GitHub App」授权同步，或在设置中配置模型与工作空间。</p>
              <div className="hm-empty-actions">
                <a className="btn btn-primary" href="#/settings/models">
                  配置工作模型
                </a>
                <a className="btn" href="#/settings/workspace">
                  工作空间设置
                </a>
              </div>
            </div>
          ) : (
            <div className="hm-repo-grid">
              {visibleRepos.slice(0, 9).map((repo) => {
                const count = parentRuns.filter((r) => r.repoId === repo.id).length
                return (
                  <article key={repo.id} className="hm-repo-card">
                    <div className="hm-repo-top">
                      <a
                        className="hm-repo-name"
                        href={href({ view: 'repo', id: repo.id })}
                        onClick={() => setWorkspace(repo.id)}
                        title={repo.id}
                      >
                        {repo.name}
                      </a>
                      <span className="hm-repo-branch">{repo.defaultBranch || 'main'}</span>
                    </div>
                    <p className="hm-repo-meta">
                      <span>{repo.owner || 'local'}</span>
                      <span>·</span>
                      <span>{count > 0 ? `${count} 条会话` : '尚未运行'}</span>
                      {repo.permissions?.push === false && <span className="ws-badge">只读</span>}
                    </p>
                    <div className="hm-repo-actions">
                      <a
                        className="btn"
                        href={href({ view: 'new', repo: repo.id })}
                        onClick={() => setWorkspace(repo.id)}
                      >
                        新任务
                      </a>
                      {repo.host !== 'local' && repo.provider !== 'gitlab' && (
                        <a
                          className="btn"
                          href={href({ view: 'radar', repo: repo.id })}
                          onClick={() => setWorkspace(repo.id)}
                        >
                          雷达
                        </a>
                      )}
                      <a
                        className="btn-text hm-repo-detail"
                        href={href({ view: 'repo', id: repo.id })}
                        onClick={() => setWorkspace(repo.id)}
                      >
                        详情 →
                      </a>
                    </div>
                  </article>
                )
              })}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
