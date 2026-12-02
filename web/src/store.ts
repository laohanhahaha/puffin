import { useEffect, useState, useSyncExternalStore } from 'react'
import { MockGateway } from './mock/gateway'
import { RealGateway } from './real/gateway'
import { getSettings } from './settings'
import type { GatewayClient } from './types'

export const realMode = import.meta.env.VITE_GATEWAY === 'real'
export const gateway: GatewayClient = realMode ? new RealGateway() : new MockGateway()

export function useGateway() {
  return useSyncExternalStore(gateway.subscribe, gateway.snapshot)
}

const WORKSPACE_KEY = 'puffin.workspace'
const workspaceListeners = new Set<() => void>()
let workspaceRepo: string | undefined = (() => {
  try {
    return window.localStorage.getItem(WORKSPACE_KEY) || getSettings().defaultWorkspace || undefined
  } catch {
    return getSettings().defaultWorkspace || undefined
  }
})()

export function setWorkspace(repoId?: string) {
  const next = repoId || undefined
  if (next === workspaceRepo) return
  workspaceRepo = next
  try {
    if (next) window.localStorage.setItem(WORKSPACE_KEY, next)
    else window.localStorage.removeItem(WORKSPACE_KEY)
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  workspaceListeners.forEach((listener) => listener())
}

export function useWorkspace() {
  return useSyncExternalStore(
    (listener) => {
      workspaceListeners.add(listener)
      return () => workspaceListeners.delete(listener)
    },
    () => workspaceRepo,
  )
}

// 每秒刷新一次，用于倒计时和「x 分钟前」。
export function useNow(ms = 1000) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), ms)
    return () => window.clearInterval(t)
  }, [ms])
  return now
}

export type SettingsSection = 'appearance' | 'labs' | 'models' | 'tasks' | 'workspace' | 'gateway'
export type FleetTab = 'matrix' | 'batch' | 'worktrees' | 'release'
export type PluginsTab = 'installed' | 'templates' | 'guide'

export interface PendingDraft {
  repoId: string
  base?: string
  task: string
  issueNumber?: number
  issueTitle?: string
  issueUrl?: string
  sourceLabel?: string
}

let pendingDraft: PendingDraft | undefined

export function setPendingDraft(draft: PendingDraft) {
  pendingDraft = draft
}

export function consumePendingDraft(expectedRepo?: string): PendingDraft | undefined {
  if (!pendingDraft) return undefined
  if (expectedRepo && pendingDraft.repoId !== expectedRepo) return undefined
  const draft = pendingDraft
  pendingDraft = undefined
  return draft
}

export type Route =
  | { view: 'fleet'; tab?: FleetTab }
  | { view: 'arena'; id?: string }
  | { view: 'radar'; repo?: string }
  | { view: 'workflows'; id?: string }
  | { view: 'metrics' }
  | { view: 'plugins'; tab?: PluginsTab }
  | { view: 'settings'; section?: SettingsSection }
  | { view: 'run'; id?: string; tab: RunTab }
  | { view: 'new'; repo?: string }
  | { view: 'repo'; id: string }

export type RunTab = 'steps' | 'plan' | 'diff' | 'verify' | 'pr' | 'report'
const TABS: RunTab[] = ['steps', 'plan', 'diff', 'verify', 'pr', 'report']
const SECTIONS: SettingsSection[] = ['appearance', 'labs', 'models', 'tasks', 'workspace', 'gateway']
const FLEET_TABS: FleetTab[] = ['matrix', 'batch', 'worktrees', 'release']
const PLUGIN_TABS: PluginsTab[] = ['installed', 'templates', 'guide']

function parse(hash: string): Route {
  const parts = hash.replace(/^#\/?/, '').split('/').filter(Boolean).map(decodeURIComponent)
  if (parts[0] === 'fleet') {
    const tab = FLEET_TABS.includes(parts[1] as FleetTab) ? (parts[1] as FleetTab) : 'matrix'
    return { view: 'fleet', tab }
  }
  if (parts[0] === 'arena') return { view: 'arena', id: parts[1] }
  if (parts[0] === 'radar') return { view: 'radar', repo: parts[1] && parts[2] ? parts.slice(1).join('/') : undefined }
  if (parts[0] === 'workflows') return { view: 'workflows', id: parts[1] }
  if (parts[0] === 'metrics') return { view: 'metrics' }
  if (parts[0] === 'plugins') {
    const tab = PLUGIN_TABS.includes(parts[1] as PluginsTab) ? (parts[1] as PluginsTab) : 'installed'
    return { view: 'plugins', tab }
  }
  if (parts[0] === 'settings') {
    const section = SECTIONS.includes(parts[1] as SettingsSection) ? (parts[1] as SettingsSection) : 'appearance'
    return { view: 'settings', section }
  }
  if (parts[0] === 'new') return { view: 'new', repo: parts[1] && parts[2] ? parts.slice(1).join('/') : undefined }
  if (parts[0] === 'repo' && parts[1] && parts[2]) return { view: 'repo', id: parts.slice(1).join('/') }
  const tab = TABS.includes(parts[2] as RunTab) ? (parts[2] as RunTab) : 'steps'
  return { view: 'run', id: parts[0] === 'run' ? parts[1] : undefined, tab }
}

export function href(r: Route) {
  if (r.view === 'fleet') return r.tab && r.tab !== 'matrix' ? `#/fleet/${r.tab}` : '#/fleet'
  if (r.view === 'arena') return r.id ? `#/arena/${r.id}` : '#/arena'
  if (r.view === 'radar') return r.repo ? `#/radar/${r.repo}` : '#/radar'
  if (r.view === 'workflows') return r.id ? `#/workflows/${r.id}` : '#/workflows'
  if (r.view === 'metrics') return '#/metrics'
  if (r.view === 'plugins') return r.tab && r.tab !== 'installed' ? `#/plugins/${r.tab}` : '#/plugins'
  if (r.view === 'settings') return r.section && r.section !== 'appearance' ? `#/settings/${r.section}` : '#/settings'
  if (r.view === 'new') return r.repo ? `#/new/${r.repo}` : '#/new'
  if (r.view === 'repo') return `#/repo/${r.id}`
  return r.id ? `#/run/${r.id}/${r.tab}` : '#/'
}

export function parentRoute(r: Route): Route | undefined {
  if (r.view === 'fleet') {
    return r.tab && r.tab !== 'matrix' ? { view: 'fleet', tab: 'matrix' } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'arena') {
    return r.id ? { view: 'arena' } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'radar') {
    return r.repo ? { view: 'radar' } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'workflows') {
    return r.id ? { view: 'workflows' } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'metrics') return { view: 'run', tab: 'steps' }
  if (r.view === 'plugins') {
    return r.tab && r.tab !== 'installed' ? { view: 'plugins', tab: 'installed' } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'settings') {
    return r.section && r.section !== 'appearance' ? { view: 'settings', section: 'appearance' } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'repo') return { view: 'fleet', tab: 'matrix' }
  if (r.view === 'new') {
    return r.repo ? { view: 'repo', id: r.repo } : { view: 'run', tab: 'steps' }
  }
  if (r.view === 'run' && r.tab !== 'steps') {
    return { view: 'run', id: r.id, tab: 'steps' }
  }
  return undefined
}

function normalizeHash(raw: string): string {
  return href(parse(raw))
}

interface NavHistorySnapshot {
  canGoBackHistory: boolean
  canGoForwardHistory: boolean
  prevHash?: string
}

const navListeners = new Set<() => void>()
let navStack: string[] = [typeof window === 'undefined' ? '#/' : normalizeHash(window.location.hash)]
let navCursor = 0
let pendingCursor: number | null = null
let navSnapshot: NavHistorySnapshot = { canGoBackHistory: false, canGoForwardHistory: false, prevHash: undefined }

function emitNav() {
  navSnapshot = {
    canGoBackHistory: navCursor > 0,
    canGoForwardHistory: navCursor < navStack.length - 1,
    prevHash: navCursor > 0 ? navStack[navCursor - 1] : undefined,
  }
  navListeners.forEach((l) => l())
}

if (typeof window !== 'undefined') {
  window.addEventListener('hashchange', () => {
    const cur = normalizeHash(window.location.hash)
    if (pendingCursor !== null && pendingCursor >= 0 && pendingCursor < navStack.length && navStack[pendingCursor] === cur) {
      navCursor = pendingCursor
    } else if (navCursor > 0 && navStack[navCursor - 1] === cur) {
      navCursor -= 1
    } else if (navCursor < navStack.length - 1 && navStack[navCursor + 1] === cur) {
      navCursor += 1
    } else if (navStack[navCursor] !== cur) {
      navStack = navStack.slice(0, navCursor + 1)
      navStack.push(cur)
      if (navStack.length > 100) {
        navStack = navStack.slice(navStack.length - 100)
      }
      navCursor = navStack.length - 1
    }
    pendingCursor = null
    emitNav()
  })
}

export function useNavHistory(): NavHistorySnapshot {
  return useSyncExternalStore(
    (listener) => {
      navListeners.add(listener)
      return () => navListeners.delete(listener)
    },
    () => navSnapshot,
  )
}

export function go(r: Route) {
  window.location.hash = href(r)
}

export function goBack(current?: Route) {
  if (navCursor > 0) {
    pendingCursor = navCursor - 1
    window.history.back()
    return
  }
  const fallback = current ? parentRoute(current) : undefined
  if (fallback) go(fallback)
}

export function goForward() {
  if (navCursor < navStack.length - 1) {
    pendingCursor = navCursor + 1
    window.history.forward()
  }
}

export function exitView(viewToLeave: Route['view']) {
  for (let i = navCursor - 1; i >= 0; i -= 1) {
    if (parse(navStack[i]).view !== viewToLeave) {
      const delta = i - navCursor
      pendingCursor = i
      window.history.go(delta)
      return
    }
  }
  go({ view: 'run', tab: 'steps' })
}

export function useRoute() {
  const [route, setRoute] = useState(() => parse(window.location.hash))
  useEffect(() => {
    const on = () => setRoute(parse(window.location.hash))
    window.addEventListener('hashchange', on)
    return () => window.removeEventListener('hashchange', on)
  }, [])
  return route
}
