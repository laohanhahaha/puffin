import { useEffect, useRef, useState } from 'react'
import { shortAgo, STATUS_LABEL } from '../format'
import { updateSettings, useSettings } from '../settings'
import { gateway, go, setPendingDraft, setWorkspace, useGateway, useNow, type Route } from '../store'
import type { PluginCommandSummary, Run } from '../types'

interface PaletteItem {
  id: string
  group: '操作' | '插件命令' | '当前会话' | '仓库' | '会话'
  title: string
  subtitle?: string
  badge?: string
  status?: string
  keywords: string
  run: () => void
}

export function CommandPalette({
  open,
  onClose,
  route,
  activeRepo,
  currentRun,
}: {
  open: boolean
  onClose: () => void
  route: Route
  activeRepo?: string
  currentRun?: Run
}) {
  const { repos, runs } = useGateway()
  const settings = useSettings()
  const now = useNow(30_000)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const [pluginCommands, setPluginCommands] = useState<PluginCommandSummary[]>([])
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => inputRef.current?.focus())
    let cancelled = false
    if (gateway.plugins) {
      void gateway.plugins
        .list(activeRepo)
        .then((snap) => {
          if (!cancelled) setPluginCommands(snap.commands)
        })
        .catch(() => {})
    }
    return () => {
      cancelled = true
      cancelAnimationFrame(frame)
    }
  }, [open, activeRepo])

  if (!open) return null

  const closeAnd = (fn: () => void) => {
    setQuery('')
    setCursor(0)
    onClose()
    fn()
  }

  const nextTheme = settings.theme === 'light' ? 'dark' : 'light'
  const items: PaletteItem[] = [
    {
      id: 'act-new',
      group: '操作',
      title: activeRepo ? `在 ${activeRepo} 新建任务` : '新建任务',
      subtitle: '打开任务输入框，创建新的隔离 worktree 运行',
      badge: 'New',
      keywords: 'new task 新建 任务 创建',
      run: () => closeAnd(() => go({ view: 'new', repo: activeRepo })),
    },
    ...(settings.expWorktreeArena
      ? [
          {
            id: 'act-arena',
            group: '操作' as const,
            title: '打开双模型并行对比',
            subtitle: '同一需求同时交给两个模型独立实现，左右对比改动、耗时和费用并择优',
            badge: '实验',
            keywords: 'arena 赛马 竞技场 pk 双模型 对比 worktree',
            run: () => closeAnd(() => go({ view: 'arena' })),
          },
        ]
      : []),
    {
      id: 'act-labs',
      group: '操作',
      title: '管理实验性功能',
      subtitle: '按需开启防偷改测试、独立模型审代码与双模型对比',
      badge: '实验',
      keywords: 'labs experimental 实验 功能 测试 审查 盲审 对比 赛马',
      run: () => closeAnd(() => go({ view: 'settings', section: 'labs' })),
    },
    {
      id: 'act-fleet',
      group: '操作',
      title: '打开多项目舰队中心',
      subtitle: '多仓库健康矩阵、星标分组、跨仓批量派发与 Worktree 磁盘清理',
      badge: 'Fleet',
      keywords: 'fleet 舰队 矩阵 批量 清理 worktree 磁盘 多项目',
      run: () => closeAnd(() => go({ view: 'fleet', tab: 'matrix' })),
    },
    {
      id: 'act-fleet-batch',
      group: '操作',
      title: '跨仓库批量派发任务',
      subtitle: '勾选多个仓库并行执行同一项升级或修复任务',
      badge: 'Batch',
      keywords: 'batch 批量 多仓 编排 campaign',
      run: () => closeAnd(() => go({ view: 'fleet', tab: 'batch' })),
    },
    {
      id: 'act-fleet-wt',
      group: '操作',
      title: 'Worktree 本地磁盘管家',
      subtitle: '查看本地 worktree 空间占用并一键安全回收',
      badge: 'Disk',
      keywords: 'worktree disk cleanup 磁盘 清理 回收',
      run: () => closeAnd(() => go({ view: 'fleet', tab: 'worktrees' })),
    },
    {
      id: 'act-fleet-release',
      group: '操作',
      title: '生成 Release Notes / 工程周报',
      subtitle: '按时间窗口自动聚合已合并 PR、Issue 与 Puffin 交付记录',
      badge: 'Release',
      keywords: 'release notes changelog 周报 发版 汇总',
      run: () => closeAnd(() => go({ view: 'fleet', tab: 'release' })),
    },
    {
      id: 'act-radar',
      group: '操作',
      title: '打开 GitHub 仓库雷达',
      subtitle: '实时巡检 Open Issues 与 Open PRs，一键交给 Puffin',
      badge: 'Radar',
      keywords: 'radar 雷达 issue pr github',
      run: () => closeAnd(() => go({ view: 'radar', repo: activeRepo })),
    },
    {
      id: 'act-workflows',
      group: '操作',
      title: '打开流程编排',
      subtitle: '多阶段审批流与串行任务管道',
      badge: 'Flow',
      keywords: 'workflow 流程 审批',
      run: () => closeAnd(() => go({ view: 'workflows' })),
    },
    {
      id: 'act-plugins',
      group: '操作',
      title: '打开插件扩展中心',
      subtitle: '管理 Python 扩展插件、自定义工具、生命周期钩子与斜杠命令',
      badge: 'Plugins',
      keywords: 'plugin extension 插件 扩展 钩子 hook tool 模板',
      run: () => closeAnd(() => go({ view: 'plugins', tab: 'installed' })),
    },
    ...pluginCommands.map(
      (cmd): PaletteItem => ({
        id: `plg-cmd-${cmd.plugin}-${cmd.name}`,
        group: '插件命令',
        title: `/${cmd.name}`,
        subtitle: `${cmd.description}（来自插件 ${cmd.plugin}）`,
        badge: 'Cmd',
        keywords: `/${cmd.name} ${cmd.name} ${cmd.plugin} ${cmd.description} plugin command 插件 命令`,
        run: () =>
          closeAnd(() => {
            const repoId = activeRepo ?? repos[0]?.id ?? ''
            if (repoId) {
              setPendingDraft({
                repoId,
                task: `/${cmd.name} `,
                sourceLabel: `插件命令 /${cmd.name} · ${cmd.description}`,
              })
            }
            go({ view: 'new', repo: repoId || undefined })
          }),
      }),
    ),
    {
      id: 'act-metrics',
      group: '操作',
      title: '打开工程观测大盘',
      subtitle: '查看交付率、每日热力、阶段耗时与工具性能',
      badge: 'Metrics',
      keywords: 'metrics 观测 统计 图表 指标 可视化',
      run: () => closeAnd(() => go({ view: 'metrics' })),
    },
    {
      id: 'act-models',
      group: '操作',
      title: '模型与中转站配置',
      subtitle: '管理 OpenAI / Anthropic / DeepSeek / Ollama 配置',
      badge: 'Models',
      keywords: 'settings models 模型 中转 api key',
      run: () => closeAnd(() => go({ view: 'settings', section: 'models' })),
    },
    {
      id: 'act-theme',
      group: '操作',
      title: nextTheme === 'light' ? '切换为浅色主题' : '切换为深色主题',
      subtitle: `当前：${settings.theme === 'system' ? '跟随系统' : settings.theme === 'light' ? '浅色' : '深色'}`,
      badge: 'Theme',
      keywords: 'theme 主题 深色 浅色 dark light',
      run: () => closeAnd(() => updateSettings({ theme: nextTheme })),
    },
    {
      id: 'act-settings',
      group: '操作',
      title: '打开设置中心',
      subtitle: '外观密度、默认审批策略、工作空间与网关状态',
      badge: 'Settings',
      keywords: 'settings 设置 外观 偏好',
      run: () => closeAnd(() => go({ view: 'settings', section: 'appearance' })),
    },
  ]

  if (currentRun && route.view === 'run') {
    const reviewTabs: { id: 'diff' | 'plan' | 'verify' | 'pr' | 'report'; label: string }[] = [
      { id: 'diff', label: '审阅改动（Diff & 影响面）' },
      { id: 'plan', label: '查看计划与拓扑图' },
      { id: 'verify', label: '查看测试验证' },
      { id: 'pr', label: '查看 PR 描述' },
      { id: 'report', label: '查看运行报告' },
    ]
    for (const tab of reviewTabs) {
      items.push({
        id: `cur-${tab.id}`,
        group: '当前会话',
        title: tab.label,
        subtitle: currentRun.task,
        badge: tab.id.toUpperCase(),
        keywords: `review 审阅 ${tab.id} ${tab.label}`,
        run: () => closeAnd(() => go({ view: 'run', id: currentRun.id, tab: tab.id })),
      })
    }
  }

  for (const repo of repos) {
    items.push({
      id: `repo-${repo.id}`,
      group: '仓库',
      title: repo.id,
      subtitle: `${repo.defaultBranch} 分支${repo.permissions?.push === false ? ' · 只读' : ''}${repo.host === 'local' ? ' · 本地' : ''}`,
      badge: repo.allowlisted ? '详情' : '未加白',
      keywords: `repo 仓库 ${repo.id} ${repo.name} ${repo.owner}`,
      run: () =>
        closeAnd(() => {
          setWorkspace(repo.id)
          go({ view: 'repo', id: repo.id })
        }),
    })
    if (repo.host !== 'local' && repo.provider !== 'gitlab') {
      items.push({
        id: `radar-${repo.id}`,
        group: '仓库',
        title: `${repo.id} · 实时雷达`,
        subtitle: '查看该仓库的 Open Issues 与 PR',
        badge: '雷达',
        keywords: `radar 雷达 issue pr ${repo.id} ${repo.name}`,
        run: () =>
          closeAnd(() => {
            setWorkspace(repo.id)
            go({ view: 'radar', repo: repo.id })
          }),
      })
    }
  }

  const rootRuns = runs
    .filter((r) => !r.parentId)
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, 30)

  for (const run of rootRuns) {
    const issueTag = run.issueNumber ? ` #${run.issueNumber}` : ''
    items.push({
      id: `run-${run.id}`,
      group: '会话',
      title: run.task,
      subtitle: `${run.repoId}${issueTag} · ${STATUS_LABEL[run.status]} · ${shortAgo(run.finishedAt ?? run.createdAt, now)}`,
      status: run.status,
      keywords: `run 会话 ${run.task} ${run.repoId} ${run.id} ${issueTag}`,
      run: () =>
        closeAnd(() => {
          setWorkspace(run.repoId)
          go({ view: 'run', id: run.id, tab: 'steps' })
        }),
    })
  }

  const q = query.trim().toLowerCase()
  const tokens = q ? q.split(/\s+/).filter(Boolean) : []
  const filtered = tokens.length === 0
    ? items.slice(0, 18)
    : items.filter((item) => {
        const hay = `${item.title} ${item.subtitle ?? ''} ${item.keywords}`.toLowerCase()
        return tokens.every((tok) => hay.includes(tok))
      })

  const safeIndex = filtered.length === 0 ? 0 : Math.min(cursor, filtered.length - 1)

  const grouped: { group: PaletteItem['group']; rows: { item: PaletteItem; index: number }[] }[] = []
  filtered.forEach((item, index) => {
    const existing = grouped.find((g) => g.group === item.group)
    if (existing) existing.rows.push({ item, index })
    else grouped.push({ group: item.group, rows: [{ item, index }] })
  })

  const move = (delta: number) => {
    if (filtered.length === 0) return
    const next = (safeIndex + delta + filtered.length) % filtered.length
    setCursor(next)
    requestAnimationFrame(() => {
      listRef.current?.querySelector<HTMLElement>(`[data-idx="${next}"]`)?.scrollIntoView({ block: 'nearest' })
    })
  }

  return (
    <div
      className="cmd-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="全局命令面板"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setQuery('')
          setCursor(0)
          onClose()
        }
      }}
    >
      <div className="cmd-modal">
        <div className="cmd-search">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
            <circle cx="7" cy="7" r="4.5" />
            <path d="m10.5 10.5 3 3" />
          </svg>
          <input
            ref={inputRef}
            type="search"
            value={query}
            placeholder="输入命令、仓库名、Issue 编号或历史会话…"
            aria-label="搜索命令、仓库与会话"
            onChange={(e) => {
              setQuery(e.target.value)
              setCursor(0)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setQuery('')
                setCursor(0)
                onClose()
              } else if (e.key === 'ArrowDown') {
                e.preventDefault()
                move(1)
              } else if (e.key === 'ArrowUp') {
                e.preventDefault()
                move(-1)
              } else if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                filtered[safeIndex]?.run()
              }
            }}
          />
          <kbd className="cmd-kbd">Esc</kbd>
        </div>

        <div className="cmd-list" ref={listRef} role="listbox" aria-label="匹配结果">
          {grouped.length === 0 ? (
            <p className="cmd-empty">没有找到与「{query}」匹配的命令、仓库或会话。</p>
          ) : (
            grouped.map((section) => (
              <div key={section.group} className="cmd-group">
                <p className="cmd-group-title">{section.group}</p>
                {section.rows.map(({ item, index }) => (
                  <button
                    key={item.id}
                    type="button"
                    role="option"
                    aria-selected={index === safeIndex}
                    data-idx={index}
                    className="cmd-item"
                    onMouseEnter={() => setCursor(index)}
                    onClick={() => item.run()}
                  >
                    {item.status && <span className="cmd-dot" data-status={item.status} aria-hidden />}
                    <span className="cmd-item-body">
                      <strong>{item.title}</strong>
                      {item.subtitle && <small>{item.subtitle}</small>}
                    </span>
                    {item.badge && <span className="cmd-badge">{item.badge}</span>}
                  </button>
                ))}
              </div>
            ))
          )}
        </div>

        <footer className="cmd-foot">
          <span>
            <kbd>↑</kbd> <kbd>↓</kbd> 选择
          </span>
          <span>
            <kbd>↵</kbd> 执行
          </span>
          <span>
            <kbd>Ctrl</kbd>+<kbd>K</kbd> 随时呼出
          </span>
        </footer>
      </div>
    </div>
  )
}
