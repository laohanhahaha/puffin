import { useSyncExternalStore } from 'react'
import type { ApprovalMode } from './types'

export type ThemeMode = 'dark' | 'light' | 'system'
export type DensityMode = 'compact' | 'standard' | 'comfortable'

export interface AppSettings {
  theme: ThemeMode
  density: DensityMode
  expandStepsByDefault: boolean
  defaultApprovalMode: ApprovalMode
  defaultAutoPublish: boolean
  approvalShortcuts: boolean
  desktopNotifications: boolean
  autoSyncOnStart: boolean
  defaultWorkspace: string
}

export const DEFAULT_SETTINGS: AppSettings = {
  theme: 'dark',
  density: 'standard',
  expandStepsByDefault: false,
  defaultApprovalMode: 'ask',
  defaultAutoPublish: true,
  approvalShortcuts: true,
  desktopNotifications: false,
  autoSyncOnStart: true,
  defaultWorkspace: '',
}

const STORAGE_KEY = 'puffin.settings.v1'
const listeners = new Set<() => void>()

function sanitize(raw: unknown): AppSettings {
  if (!raw || typeof raw !== 'object') return { ...DEFAULT_SETTINGS }
  const data = raw as Record<string, unknown>
  return {
    theme: data.theme === 'light' || data.theme === 'dark' || data.theme === 'system' ? data.theme : DEFAULT_SETTINGS.theme,
    density: data.density === 'compact' || data.density === 'standard' || data.density === 'comfortable' ? data.density : DEFAULT_SETTINGS.density,
    expandStepsByDefault: typeof data.expandStepsByDefault === 'boolean' ? data.expandStepsByDefault : DEFAULT_SETTINGS.expandStepsByDefault,
    defaultApprovalMode:
      data.defaultApprovalMode === 'ask' || data.defaultApprovalMode === 'auto' || data.defaultApprovalMode === 'never'
        ? data.defaultApprovalMode
        : DEFAULT_SETTINGS.defaultApprovalMode,
    defaultAutoPublish: typeof data.defaultAutoPublish === 'boolean' ? data.defaultAutoPublish : DEFAULT_SETTINGS.defaultAutoPublish,
    approvalShortcuts: typeof data.approvalShortcuts === 'boolean' ? data.approvalShortcuts : DEFAULT_SETTINGS.approvalShortcuts,
    desktopNotifications: typeof data.desktopNotifications === 'boolean' ? data.desktopNotifications : DEFAULT_SETTINGS.desktopNotifications,
    autoSyncOnStart: typeof data.autoSyncOnStart === 'boolean' ? data.autoSyncOnStart : DEFAULT_SETTINGS.autoSyncOnStart,
    defaultWorkspace: typeof data.defaultWorkspace === 'string' ? data.defaultWorkspace : DEFAULT_SETTINGS.defaultWorkspace,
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

export function applyAppearance(settings: AppSettings = current) {
  if (typeof document === 'undefined') return
  const resolvedTheme = settings.theme === 'system' ? (systemLight?.matches ? 'light' : 'dark') : settings.theme
  document.documentElement.dataset.theme = resolvedTheme
  document.documentElement.dataset.density = settings.density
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
