import type { ChangedFile, DiffLine, Hunk, RunStatus, Verification } from './types'

export const fixRounds = (v: Verification) => v.rounds.filter(r => r.purpose ? r.purpose === 'fix' : r.n > 0).length

export const shortSha = (sha?: string) => (sha ? sha.slice(0, 7) : '—')

export function ago(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.round((now - ts) / 1000))
  if (s < 60) return `${s} 秒前`
  const m = Math.round(s / 60)
  if (m < 60) return `${m} 分钟前`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} 小时前`
  return `${Math.round(h / 24)} 天前`
}

export function shortAgo(ts: number, now = Date.now()) {
  const s = Math.max(0, Math.floor((now - ts) / 1000))
  if (s < 60) return '1m'
  const m = Math.floor(s / 60)
  if (m < 60) return `${m}m`
  const h = Math.floor(m / 60)
  if (h < 24) return `${h}h`
  return `${Math.floor(h / 24)}d`
}

export function clock(ts: number) {
  const d = new Date(ts)
  return d.toLocaleTimeString('zh-CN', { hour12: false })
}

export function duration(ms?: number) {
  if (ms == null) return ''
  if (ms < 1000) return `${ms} ms`
  const s = ms / 1000
  if (s < 60) return `${s.toFixed(1)} s`
  return `${Math.floor(s / 60)} 分 ${Math.round(s % 60)} 秒`
}

export const kilo = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n))

export const STATUS_LABEL: Record<RunStatus, string> = {
  queued: '排队中',
  running: '运行中',
  awaiting_approval: '等待审批',
  delivered: '已开草稿 PR',
  delivered_local: '仅本地提交',
  failed: '失败',
  cancelled: '已取消',
}

// 把紧凑的 diff 文本（每行以 ' ' / '+' / '-' 开头）转成带行号的 hunk。
export function hunk(oldStart: number, newStart: number, body: string, context = ''): Hunk {
  const lines: DiffLine[] = []
  let o = oldStart
  let n = newStart
  for (const raw of body.replace(/^\n/, '').replace(/\n$/, '').split('\n')) {
    const kind = (raw[0] ?? ' ') as DiffLine['kind']
    const text = raw.slice(2)
    if (kind === '+') lines.push({ kind, text, new: n++ })
    else if (kind === '-') lines.push({ kind, text, old: o++ })
    else lines.push({ kind: ' ', text, old: o++, new: n++ })
  }
  const oc = lines.filter((l) => l.kind !== '+').length
  const nc = lines.filter((l) => l.kind !== '-').length
  return { header: `@@ -${oldStart},${oc} +${newStart},${nc} @@ ${context}`.trim(), lines }
}

export function file(path: string, status: ChangedFile['status'], hunks: Hunk[]): ChangedFile {
  const all = hunks.flatMap((h) => h.lines)
  return {
    path,
    status,
    hunks,
    additions: all.filter((l) => l.kind === '+').length,
    deletions: all.filter((l) => l.kind === '-').length,
    isTest: /(^|\/)tests?\/|(^|\/)test_[^/]+\.py$|\.test\.[jt]sx?$|_test\.go$/.test(path),
    isDoc: /(^|\/)docs\/|(^|\/)README|CHANGELOG/i.test(path),
  }
}

export function diffStat(files: ChangedFile[]) {
  return files.reduce(
    (acc, f) => ({ files: acc.files + 1, add: acc.add + f.additions, del: acc.del + f.deletions }),
    { files: 0, add: 0, del: 0 },
  )
}

export function mmss(ms: number) {
  const s = Math.max(0, Math.floor(ms / 1000))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  const p = (n: number) => String(n).padStart(2, '0')
  return h ? `${h}:${p(m)}:${p(s % 60)}` : `${m}:${p(s % 60)}`
}

export function compactSeconds(ms?: number) {
  if (ms == null) return ''
  return ms < 60_000 ? `${(ms / 1000).toFixed(1)}s` : mmss(ms)
}
