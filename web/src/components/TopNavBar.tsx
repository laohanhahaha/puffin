import { goBack, goForward, href, parentRoute, useNavHistory, type FleetTab, type PluginsTab, type Route, type RunTab, type SettingsSection } from '../store'
import type { Run } from '../types'

interface Crumb {
  label: string
  to?: string
}

const FLEET_LABELS: Record<FleetTab, string> = {
  matrix: '健康矩阵',
  batch: '批量编排',
  worktrees: '磁盘管家',
  release: '发版与周报',
}

const PLUGIN_LABELS: Record<PluginsTab, string> = {
  installed: '已安装',
  templates: '官方模板',
  guide: '开发指南',
}

const SETTINGS_LABELS: Record<SettingsSection, string> = {
  appearance: '外观与界面',
  labs: '实验性功能',
  models: '模型配置',
  tasks: '任务与审批',
  workspace: '工作空间与同步',
  gateway: '网关与安全',
}

const RUN_TAB_LABELS: Record<RunTab, string> = {
  steps: '对话',
  plan: '计划',
  diff: '改动',
  verify: '测试',
  pr: 'PR 描述',
  report: '报告',
}

function buildCrumbs(route: Route, run?: Run): Crumb[] {
  const root: Crumb = { label: '工作台', to: '#/' }

  if (route.view === 'fleet') {
    const tab = route.tab ?? 'matrix'
    if (tab === 'matrix') return [root, { label: '舰队' }]
    return [root, { label: '舰队', to: '#/fleet' }, { label: FLEET_LABELS[tab] }]
  }

  if (route.view === 'arena') {
    if (route.id) return [root, { label: '双模型对比', to: '#/arena' }, { label: route.id }]
    return [root, { label: '双模型对比' }]
  }

  if (route.view === 'radar') {
    if (route.repo) return [root, { label: '雷达', to: '#/radar' }, { label: route.repo }]
    return [root, { label: '雷达' }]
  }

  if (route.view === 'workflows') {
    if (route.id) return [root, { label: '流程', to: '#/workflows' }, { label: route.id }]
    return [root, { label: '流程' }]
  }

  if (route.view === 'metrics') {
    return [root, { label: '观测' }]
  }

  if (route.view === 'plugins') {
    const tab = route.tab ?? 'installed'
    if (tab === 'installed') return [root, { label: '插件' }]
    return [root, { label: '插件', to: '#/plugins' }, { label: PLUGIN_LABELS[tab] }]
  }

  if (route.view === 'settings') {
    const section = route.section ?? 'appearance'
    return [root, { label: '设置', to: '#/settings' }, { label: SETTINGS_LABELS[section] }]
  }

  if (route.view === 'repo') {
    return [root, { label: '舰队', to: '#/fleet' }, { label: route.id }]
  }

  if (route.view === 'new') {
    if (route.repo) {
      return [root, { label: route.repo, to: href({ view: 'repo', id: route.repo }) }, { label: '新任务' }]
    }
    return [root, { label: '新任务' }]
  }

  // run / default workspace view
  if (!run) return [{ label: '工作台' }]
  const crumbs: Crumb[] = [
    root,
    { label: run.repoId, to: href({ view: 'repo', id: run.repoId }) },
  ]
  if (run.parentId) {
    crumbs.push({ label: '父运行', to: href({ view: 'run', id: run.parentId, tab: 'steps' }) })
  }
  if (route.tab !== 'steps') {
    crumbs.push({ label: run.task, to: href({ view: 'run', id: run.id, tab: 'steps' }) })
    crumbs.push({ label: RUN_TAB_LABELS[route.tab] })
  } else {
    crumbs.push({ label: run.task })
  }
  return crumbs
}

export function TopNavBar({ route, run }: { route: Route; run?: Run }) {
  const { canGoBackHistory, canGoForwardHistory } = useNavHistory()
  const fallbackParent = parentRoute(route)
  const canBack = canGoBackHistory || Boolean(fallbackParent)
  const crumbs = buildCrumbs(route, run)

  return (
    <div className="main-nav" role="navigation" aria-label="页面导航">
      <div className="main-nav-hist">
        <button
          type="button"
          className="main-nav-btn main-nav-back"
          disabled={!canBack}
          onClick={() => goBack(route)}
          title="返回上一级（Alt+←）"
          aria-label="返回上一级"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M9.8 3.5 5.3 8l4.5 4.5" />
          </svg>
          <span>返回</span>
        </button>
        <button
          type="button"
          className="main-nav-btn"
          disabled={!canGoForwardHistory}
          onClick={() => goForward()}
          title="前进（Alt+→）"
          aria-label="前进"
        >
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
            <path d="M6.2 3.5 10.7 8l-4.5 4.5" />
          </svg>
        </button>
      </div>

      <span className="main-nav-sep" aria-hidden />

      <ol className="main-crumbs" aria-label="当前位置">
        {crumbs.map((c, idx) => {
          const isLast = idx === crumbs.length - 1
          return (
            <li key={`${idx}-${c.label}`} className="main-crumb">
              {idx > 0 && (
                <svg className="main-crumb-sep" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M4.5 2.5 8 6l-3.5 3.5" />
                </svg>
              )}
              {!isLast && c.to ? (
                <a className="main-crumb-link" href={c.to} title={c.label}>
                  {c.label}
                </a>
              ) : (
                <span className="main-crumb-cur" aria-current={isLast ? 'page' : undefined} title={c.label}>
                  {c.label}
                </span>
              )}
            </li>
          )
        })}
      </ol>
    </div>
  )
}
