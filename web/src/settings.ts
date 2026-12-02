import { useSyncExternalStore } from 'react'
import type { ApprovalMode, ModelReasoningEffort, TestLockMode } from './types'

export type ThemeMode = 'dark' | 'light' | 'system'
export type PaperTone = 'matte' | 'mist' | 'stone' | 'white'
export type DensityMode = 'compact' | 'standard' | 'comfortable'

const EFFORT_VALUES: readonly ModelReasoningEffort[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']

export interface AppSettings {
  theme: ThemeMode
  paperTone: PaperTone
  density: DensityMode
  expandStepsByDefault: boolean
  defaultApprovalMode: ApprovalMode
  defaultTestLock: TestLockMode
  defaultBlindReview: TestLockMode
  defaultAutoPublish: boolean
  approvalShortcuts: boolean
  desktopNotifications: boolean
  autoSyncOnStart: boolean
  defaultWorkspace: string
  reasoningEffort: ModelReasoningEffort
  // 实验性特性开关：全部默认内置、默认关闭，由用户自主开启
  expTestLock: boolean
  expBlindReview: boolean
  expWorktreeArena: boolean
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  paperTone: 'matte',
  density: 'standard',
  expandStepsByDefault: false,
  defaultApprovalMode: 'ask',
  defaultTestLock: 'audit',
  defaultBlindReview: 'audit',
  defaultAutoPublish: true,
  approvalShortcuts: true,
  desktopNotifications: false,
  autoSyncOnStart: true,
  defaultWorkspace: '',
  reasoningEffort: 'medium',
  expTestLock: false,
  expBlindReview: false,
  expWorktreeArena: false,
}

export function enabledLabsCount(s: AppSettings): number {
  return [s.expTestLock, s.expBlindReview, s.expWorktreeArena].filter(Boolean).length
}

const STORAGE_KEY = 'puffin.settings.v1'
const listeners = new Set<() => void>()

function sanitize(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS }
  const data = raw as Record<string, unknown>
  return {
    theme: data.theme === 'light' || data.theme === 'dark' || data.theme === 'system' ? data.theme : DEFAULT_SETTINGS.theme,
    paperTone:
      data.paperTone === 'matte' || data.paperTone === 'mist' || data.paperTone === 'stone' || data.paperTone === 'white'
        ? data.paperTone
        : DEFAULT_SETTINGS.paperTone,
    density: data.density === 'compact' || data.density === 'standard' || data.density === 'comfortable' ? data.density : DEFAULT_SETTINGS.density,
    expandStepsByDefault: typeof data.expandStepsByDefault === 'boolean' ? data.expandStepsByDefault : DEFAULT_SETTINGS.expandStepsByDefault,
    defaultApprovalMode:
      data.defaultApprovalMode === 'ask' || data.defaultApprovalMode === 'auto' || data.defaultApprovalMode === 'never'
        ? data.defaultApprovalMode
        : DEFAULT_SETTINGS.defaultApprovalMode,
    defaultTestLock:
      data.defaultTestLock === 'audit' || data.defaultTestLock === 'strict' || data.defaultTestLock === 'off'
        ? data.defaultTestLock
        : DEFAULT_SETTINGS.defaultTestLock,
    defaultBlindReview:
      data.defaultBlindReview === 'audit' || data.defaultBlindReview === 'strict' || data.defaultBlindReview === 'off'
        ? data.defaultBlindReview
        : DEFAULT_SETTINGS.defaultBlindReview,
    defaultAutoPublish: typeof data.defaultAutoPublish === 'boolean' ? data.defaultAutoPublish : DEFAULT_SETTINGS.defaultAutoPublish,
    approvalShortcuts: typeof data.approvalShortcuts === 'boolean' ? data.approvalShortcuts : DEFAULT_SETTINGS.approvalShortcuts,
    desktopNotifications: typeof data.desktopNotifications === 'boolean' ? data.desktopNotifications : DEFAULT_SETTINGS.desktopNotifications,
    autoSyncOnStart: typeof data.autoSyncOnStart === 'boolean' ? data.autoSyncOnStart : DEFAULT_SETTINGS.autoSyncOnStart,
    defaultWorkspace: typeof data.defaultWorkspace === 'string' ? data.defaultWorkspace : DEFAULT_SETTINGS.defaultWorkspace,
    reasoningEffort:
      typeof data.reasoningEffort === 'string' && (EFFORT_VALUES as readonly string[]).includes(data.reasoningEffort)
        ? (data.reasoningEffort as ModelReasoningEffort)
        : DEFAULT_SETTINGS.reasoningEffort,
    expTestLock: typeof data.expTestLock === 'boolean' ? data.expTestLock : DEFAULT_SETTINGS.expTestLock,
    expBlindReview: typeof data.expBlindReview === 'boolean' ? data.expBlindReview : DEFAULT_SETTINGS.expBlindReview,
    expWorktreeArena: typeof data.expWorktreeArena === 'boolean' ? data.expWorktreeArena : DEFAULT_SETTINGS.expWorktreeArena,
  }
}

function loadSettings(): AppSettings {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? sanitize(JSON.parse(raw)) : { ...DEFAULT_SETTINGS }
  } catch {
    return { ...DEFAULT_SETTINGS }
  }
}

let current: AppSettings = loadSettings()
const systemLight = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
  ? window.matchMedia('(prefers-color-scheme: light)')
  : undefined

interface PuffinDesktopBridge {
  isDesktop?: boolean
  platform?: string
  setTitleBarTheme?: (opts: { theme: 'dark' | 'light'; paperTone: PaperTone }) => void
}

function getDesktopBridge(): PuffinDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined
  return (window as Window & { puffinDesktop?: PuffinDesktopBridge }).puffinDesktop
}

export function applyAppearance(settings: AppSettings = current) {
  if (typeof document === 'undefined') return
  const resolvedTheme = settings.theme === 'system' ? (systemLight?.matches ? 'light' : 'dark') : settings.theme
  document.documentElement.dataset.theme = resolvedTheme
  document.documentElement.dataset.paper = settings.paperTone
  document.documentElement.dataset.density = settings.density
  const bridge = getDesktopBridge()
  if (bridge?.isDesktop) {
    document.documentElement.dataset.desktop = 'true'
    if (bridge.platform) document.documentElement.dataset.platform = bridge.platform
    bridge.setTitleBarTheme?.({ theme: resolvedTheme, paperTone: settings.paperTone })
  }
}

systemLight?.addEventListener?.('change', () => {
  if (current.theme === 'system') applyAppearance(current)
})
applyAppearance(current)

export function getSettings(): AppSettings {
  return current
}

export function updateSettings(patch: Partial<AppSettings>) {
  const next = sanitize({ ...current, ...patch })
  current = next
  applyAppearance(next)
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(next))
  } catch {
    // Ignore storage failures in restricted browser contexts.
  }
  listeners.forEach((listener) => listener())
}

export function resetSettings() {
  current = { ...DEFAULT_SETTINGS }
  applyAppearance(current)
  try {
    window.localStorage.removeItem(STORAGE_KEY)
  } catch {
    // Ignore storage failures in restricted browser contexts.
  }
  listeners.forEach((listener) => listener())
}

export function useSettings(): AppSettings {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => current,
  )
}
