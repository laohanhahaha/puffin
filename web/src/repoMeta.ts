import { useSyncExternalStore } from 'react'

export interface RepoMeta {
  pinned?: boolean
  group?: string
  tags?: string[]
  note?: string
}

export type RepoMetaMap = Record<string, RepoMeta>

const STORAGE_KEY = 'puffin.repoMeta.v1'
const listeners = new Set<() => void>()

export const PRESET_GROUPS = ['核心服务', '前端应用', '基础库', '实验项目'] as const

function sanitize(raw: unknown): RepoMetaMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: RepoMetaMap = {}
  for (const [repoId, val] of Object.entries(raw as Record<string, unknown>)) {
    if (!val || typeof val !== 'object' || Array.isArray(val)) continue
    const row = val as Record<string, unknown>
    const pinned = row.pinned === true ? true : undefined
    const group = typeof row.group === 'string' && row.group.trim() ? row.group.trim().slice(0, 24) : undefined
    const tags = Array.isArray(row.tags)
      ? [...new Set(row.tags.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim().slice(0, 18)))].slice(0, 4)
      : undefined
    const note = typeof row.note === 'string' && row.note.trim() ? row.note.trim().slice(0, 120) : undefined
    if (pinned || group || (tags && tags.length > 0) || note) {
      out[repoId] = {
        ...(pinned && { pinned }),
        ...(group && { group }),
        ...(tags && tags.length > 0 && { tags }),
        ...(note && { note }),
      }
    }
  }
  return out
}

function load(): RepoMetaMap {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    return raw ? sanitize(JSON.parse(raw)) : {}
  } catch {
    return {}
  }
}

let state: RepoMetaMap = load()

function commit(next: RepoMetaMap) {
  state = sanitize(next)
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage errors in restricted contexts.
  }
  listeners.forEach((l) => l())
}

export function getRepoMeta(repoId: string): RepoMeta {
  return state[repoId] ?? {}
}

export function updateRepoMeta(repoId: string, patch: Partial<RepoMeta>) {
  commit({ ...state, [repoId]: { ...state[repoId], ...patch } })
}

export function toggleRepoPin(repoId: string) {
  const cur = Boolean(state[repoId]?.pinned)
  updateRepoMeta(repoId, { pinned: !cur })
}

export function useRepoMetaMap(): RepoMetaMap {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state,
  )
}
