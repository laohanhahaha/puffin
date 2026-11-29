import { BadRequestException, Injectable } from '@nestjs/common'
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { GitHubAuthService } from '../github/auth.js'
import { Projects, type Project } from '../project/projects.js'
import { isWithinDirectory } from '../run/open-local.js'
import { Runner } from '../run/runner.js'
import { Runs } from '../run/runs.js'
import type { Input } from '../run/model.js'

type ApprovalMode = Input['approvalMode']

export type CiStatus = 'success' | 'failure' | 'in_progress' | 'neutral' | 'none' | 'unavailable'

export interface FleetRepoHealth {
  repoId: string
  owner: string
  name: string
  host: string
  provider?: 'github' | 'gitlab'
  defaultBranch: string
  allowlisted: boolean
  readOnly: boolean
  source?: 'config' | 'github_sync'
  openIssues?: number
  openPulls?: number
  ciStatus: CiStatus
  ciName?: string
  ciUrl?: string
  ciUpdatedAt?: number
  remoteError?: string
  totalRuns: number
  activeRuns: number
  pendingApprovals: number
  deliveredRuns: number
  failedRuns: number
  lastRunAt?: number
  lastRunId?: string
  lastRunStatus?: string
}

export interface FleetHealthResponse {
  fetchedAt: number
  authenticated: boolean
  summary: {
    totalRepos: number
    allowlistedRepos: number
    totalOpenIssues: number
    totalOpenPulls: number
    totalPendingApprovals: number
    failingCi: number
    totalWorktrees: number
    reclaimableWorktrees: number
    worktreeBytes: number
  }
  repos: FleetRepoHealth[]
}

export interface CampaignItemRecord {
  repoId: string
  runId?: string
  error?: string
}

export interface CampaignRecord {
  id: string
  title: string
  task: string
  approvalMode: ApprovalMode
  publish: boolean
  modelId?: string
  createdAt: number
  items: CampaignItemRecord[]
}

export interface CampaignItemView extends CampaignItemRecord {
  status?: string
  prNumber?: number
  prUrl?: string
  pendingApprovals?: number
  finishedAt?: number
}

export interface CampaignView extends Omit<CampaignRecord, 'items'> {
  items: CampaignItemView[]
}

export interface WorktreeItem {
  id: string
  path: string
  sizeBytes: number
  files: number
  updatedAt: number
  repoId?: string
  branch?: string
  task?: string
  runStatus?: string
  prNumber?: number
  active: boolean
  hasCheckpoint: boolean
  archived: boolean
  orphan: boolean
  reclaimable: boolean
  reason?: string
}

export interface WorktreeListResponse {
  root: string
  totalCount: number
  reclaimableCount: number
  totalBytes: number
  reclaimableBytes: number
  items: WorktreeItem[]
}

export interface WorktreeCleanupResponse {
  removed: string[]
  skipped: { id: string; reason: string }[]
  freedBytes: number
}

const ACTIVE_STATUSES = new Set(['queued', 'running', 'awaiting_approval'])
const SAFE_WORKTREE_ID = /^[A-Za-z0-9._-]+$/

function parseSlug(repoId: string) {
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(repoId)
  if (!m || ['.', '..'].includes(m[2])) return null
  return { owner: m[1], name: m[2] }
}

function measureDir(dir: string, limitDepth = 16): { bytes: number; files: number; mtimeMs: number } {
  let bytes = 0
  let files = 0
  let mtimeMs = 0
  const walk = (current: string, depth: number) => {
    if (depth > limitDepth) return
    let entries
    try {
      entries = readdirSync(current, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      const full = join(current, entry.name)
      try {
        const st = lstatSync(full)
        if (st.mtimeMs > mtimeMs) mtimeMs = st.mtimeMs
        if (st.isSymbolicLink()) continue
        if (st.isDirectory()) walk(full, depth + 1)
        else if (st.isFile()) {
          bytes += st.size
          files += 1
        }
      } catch {
        // Ignore vanished files during scan.
      }
    }
  }
  try {
    mtimeMs = lstatSync(dir).mtimeMs
  } catch {
    return { bytes: 0, files: 0, mtimeMs: 0 }
  }
  walk(dir, 0)
  return { bytes, files, mtimeMs }
}

function readGitCommonDir(worktreeDir: string): string | undefined {
  const dotGit = join(worktreeDir, '.git')
  if (!existsSync(dotGit)) return undefined
  try {
    const st = lstatSync(dotGit)
    if (!st.isFile()) return undefined
    const text = readFileSync(dotGit, 'utf8')
    const match = /^gitdir:\s*(.+)$/m.exec(text)
    if (!match) return undefined
    const gitDir = resolve(worktreeDir, match[1].trim())
    const commonPointer = join(gitDir, 'commondir')
    if (existsSync(commonPointer)) {
      const rel = readFileSync(commonPointer, 'utf8').trim()
      return resolve(gitDir, rel)
    }
    return dirname(dirname(gitDir))
  } catch {
    return undefined
  }
}

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = Array.from<R>({ length: items.length })
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const idx = next++
      out[idx] = await fn(items[idx])
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => worker())
  await Promise.all(workers)
  return out
}

@Injectable()
export class FleetService {
  private readonly campaignFile: string
  private campaignsStore: CampaignRecord[] = []

  constructor(
    private readonly auth: GitHubAuthService,
    private readonly projects: Projects,
    private readonly runs: Runs,
    private readonly runner: Runner,
  ) {
    this.campaignFile = join(this.runner.home, 'gateway', 'campaigns.json')
    this.campaignsStore = this.loadCampaigns()
  }

  private loadCampaigns(): CampaignRecord[] {
    if (!existsSync(this.campaignFile)) return []
    try {
      const raw = JSON.parse(readFileSync(this.campaignFile, 'utf8'))
      return Array.isArray(raw) ? (raw as CampaignRecord[]).slice(0, 50) : []
    } catch {
      return []
    }
  }

  private saveCampaigns() {
    mkdirSync(dirname(this.campaignFile), { recursive: true })
    writeFileSync(`${this.campaignFile}.tmp`, JSON.stringify(this.campaignsStore.slice(0, 50)), 'utf8')
    renameSync(`${this.campaignFile}.tmp`, this.campaignFile)
  }

  private async ghGet(path: string, token: string): Promise<{ status: number; data?: unknown }> {
    const origin = this.auth.api
    if (!origin) return { status: 0 }
    const url = new URL(path, origin)
    if (url.origin !== origin) return { status: 0 }
    try {
      const res = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(5000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
        },
      })
      if (res.status === 401) {
        this.auth.expire()
        return { status: 401 }
      }
      if (!res.ok) return { status: res.status }
      return { status: res.status, data: await res.json() }
    } catch {
      return { status: 0 }
    }
  }

  private async fetchRemoteSignals(project: Project, token: string) {
    const slug = parseSlug(project.id)
    if (!slug) return { ciStatus: 'unavailable' as CiStatus }
    const { owner, name } = slug
    const branch = project.defaultBranch || 'main'

    const [issuesRes, pullsRes, actionsRes] = await Promise.all([
      this.ghGet(`/repos/${owner}/${name}/issues?state=open&per_page=30`, token),
      this.ghGet(`/repos/${owner}/${name}/pulls?state=open&per_page=30`, token),
      this.ghGet(`/repos/${owner}/${name}/actions/runs?per_page=1&branch=${encodeURIComponent(branch)}`, token),
    ])

    let openIssues: number | undefined
    if (issuesRes.status === 200 && Array.isArray(issuesRes.data)) {
      openIssues = issuesRes.data.filter((item) => item && typeof item === 'object' && !(item as Record<string, unknown>).pull_request).length
    }

    let openPulls: number | undefined
    if (pullsRes.status === 200 && Array.isArray(pullsRes.data)) {
      openPulls = pullsRes.data.length
    }

    let ciStatus: CiStatus = 'none'
    let ciName: string | undefined
    let ciUrl: string | undefined
    let ciUpdatedAt: number | undefined

    if (actionsRes.status === 200 && actionsRes.data && typeof actionsRes.data === 'object') {
      const runs = (actionsRes.data as { workflow_runs?: unknown }).workflow_runs
      if (Array.isArray(runs) && runs.length > 0 && runs[0] && typeof runs[0] === 'object') {
        const latest = runs[0] as Record<string, unknown>
        const status = String(latest.status ?? '')
        const conclusion = String(latest.conclusion ?? '')
        ciName = typeof latest.name === 'string' ? latest.name : 'Actions'
        ciUrl = typeof latest.html_url === 'string' ? latest.html_url : undefined
        ciUpdatedAt = typeof latest.updated_at === 'string' ? Date.parse(latest.updated_at) || undefined : undefined
        if (status !== 'completed') ciStatus = 'in_progress'
        else if (conclusion === 'success') ciStatus = 'success'
        else if (conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'action_required') ciStatus = 'failure'
        else ciStatus = 'neutral'
      } else {
        ciStatus = 'none'
      }
    } else if (actionsRes.status === 403 || actionsRes.status === 404) {
      // Fallback to commit combined status when GitHub App does not hold actions:read permission.
      const statusRes = await this.ghGet(`/repos/${owner}/${name}/commits/${encodeURIComponent(branch)}/status`, token)
      if (statusRes.status === 200 && statusRes.data && typeof statusRes.data === 'object') {
        const row = statusRes.data as { state?: unknown; total_count?: unknown; statuses?: unknown[] }
        const total = Number(row.total_count ?? 0)
        if (total === 0) ciStatus = 'none'
        else if (row.state === 'success') ciStatus = 'success'
        else if (row.state === 'failure' || row.state === 'error') ciStatus = 'failure'
        else if (row.state === 'pending') ciStatus = 'in_progress'
        else ciStatus = 'neutral'
      } else {
        ciStatus = 'unavailable'
      }
    } else if (actionsRes.status === 0 || actionsRes.status === 401) {
      ciStatus = 'unavailable'
    }

    const remoteError =
      issuesRes.status === 401 || pullsRes.status === 401
        ? 'GitHub 登录已过期'
        : issuesRes.status === 0 && pullsRes.status === 0
          ? '无法连接 GitHub API'
          : undefined

    return { openIssues, openPulls, ciStatus, ciName, ciUrl, ciUpdatedAt, remoteError }
  }

  async health(): Promise<FleetHealthResponse> {
    const fetchedAt = Date.now()
    const configured = this.projects.configured()
    const allRuns = this.runs.all().filter((r) => !r.parentId)
    let token: string | undefined
    try {
      const candidate = await this.auth.getValidToken()
      if (candidate && this.auth.status().source === 'oauth') token = candidate
    } catch {
      token = undefined
    }

    const repos = await mapLimit(configured, 4, async (project): Promise<FleetRepoHealth> => {
      const parts = project.id.split('/')
      const owner = parts.length > 1 ? parts.slice(0, -1).join('/') : ''
      const name = parts.at(-1) ?? project.id
      const isGitHub = Boolean('url' in project && project.url?.startsWith('https://github.com/'))
      const isGitLab = Boolean('url' in project && project.url && !isGitHub)
      const allowlisted = this.projects.isAllowed(project.id)
      const repoRuns = allRuns.filter((r) => r.repoId === project.id)
      const activeRuns = repoRuns.filter((r) => ACTIVE_STATUSES.has(r.status)).length
      const pendingApprovals = repoRuns.reduce((n, r) => n + r.approvals.filter((a) => a.status === 'pending').length, 0)
      const deliveredRuns = repoRuns.filter((r) => r.status === 'delivered' || r.status === 'delivered_local').length
      const failedRuns = repoRuns.filter((r) => r.status === 'failed').length
      const latest = repoRuns[0]

      const remote = isGitHub && allowlisted && token ? await this.fetchRemoteSignals(project, token) : { ciStatus: (isGitHub ? 'unavailable' : 'none') as CiStatus }

      return {
        repoId: project.id,
        owner,
        name,
        host: 'path' in project ? 'local' : isGitLab ? 'gitlab' : 'github.com',
        provider: isGitLab ? 'gitlab' : isGitHub ? 'github' : undefined,
        defaultBranch: project.defaultBranch ?? 'main',
        allowlisted,
        readOnly: project.permissions?.push === false,
        source: project.source,
        ...remote,
        totalRuns: repoRuns.length,
        activeRuns,
        pendingApprovals,
        deliveredRuns,
        failedRuns,
        ...(latest && { lastRunAt: latest.finishedAt ?? latest.createdAt, lastRunId: latest.id, lastRunStatus: latest.status }),
      }
    })

    const wt = this.listWorktrees()
    return {
      fetchedAt,
      authenticated: Boolean(token),
      summary: {
        totalRepos: repos.length,
        allowlistedRepos: repos.filter((r) => r.allowlisted).length,
        totalOpenIssues: repos.reduce((n, r) => n + (r.openIssues ?? 0), 0),
        totalOpenPulls: repos.reduce((n, r) => n + (r.openPulls ?? 0), 0),
        totalPendingApprovals: repos.reduce((n, r) => n + r.pendingApprovals, 0),
        failingCi: repos.filter((r) => r.ciStatus === 'failure').length,
        totalWorktrees: wt.totalCount,
        reclaimableWorktrees: wt.reclaimableCount,
        worktreeBytes: wt.totalBytes,
      },
      repos,
    }
  }

  private enrichCampaign(record: CampaignRecord): CampaignView {
    return {
      ...record,
      items: record.items.map((item) => {
        if (!item.runId) return item
        const entry = this.runs.entries.get(item.runId)
        if (!entry) return item
        const run = entry.run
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

  listCampaigns(): CampaignView[] {
    return this.campaignsStore.map((c) => this.enrichCampaign(c))
  }

  async createBatch(body: unknown): Promise<CampaignView> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('批量任务参数无效。')
    }
    const raw = body as Record<string, unknown>
    const rawIds = Array.isArray(raw.repoIds) ? raw.repoIds : []
    const repoIds = [...new Set(rawIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))]
    if (repoIds.length === 0) throw new BadRequestException('请至少选择一个目标仓库。')
    if (repoIds.length > 12) throw new BadRequestException('单次批量派发最多选择 12 个仓库。')

    const task = typeof raw.task === 'string' ? raw.task.trim() : ''
    if (!task) throw new BadRequestException('请填写批量任务说明。')
    if (task.length > 4000) throw new BadRequestException('批量任务说明不能超过 4000 字。')

    const approvalMode = raw.approvalMode
    if (approvalMode !== 'ask' && approvalMode !== 'auto' && approvalMode !== 'never') {
      throw new BadRequestException('审批模式无效。')
    }
    if (typeof raw.publish !== 'boolean') {
      throw new BadRequestException('publish 参数必须为布尔值。')
    }
    const modelId = typeof raw.modelId === 'string' && raw.modelId.trim() ? raw.modelId.trim() : undefined
    const title =
      typeof raw.title === 'string' && raw.title.trim()
        ? raw.title.trim().slice(0, 80)
        : task.split('\n')[0].slice(0, 60)

    const items: CampaignItemRecord[] = []
    for (const repoId of repoIds) {
      try {
        const created = await this.runs.create({
          repoId,
          task,
          approvalMode,
          publish: raw.publish,
          ...(modelId && { modelId }),
        })
        items.push({ repoId, runId: created.id })
      } catch (err) {
        const message = err instanceof Error ? err.message : '创建任务失败。'
        items.push({ repoId, error: message })
      }
    }

    const record: CampaignRecord = {
      id: `cmp_${Date.now().toString(36)}_${Math.random().toString(16).slice(2, 6)}`,
      title,
      task,
      approvalMode,
      publish: raw.publish,
      ...(modelId && { modelId }),
      createdAt: Date.now(),
      items,
    }
    this.campaignsStore = [record, ...this.campaignsStore].slice(0, 50)
    this.saveCampaigns()
    return this.enrichCampaign(record)
  }

  private hasResumableCheckpoint(runId: string): boolean {
    const boundaryFile = join(this.runner.home, 'phase-runs', runId, 'boundary.json')
    if (!existsSync(boundaryFile)) return false
    try {
      const parsed = JSON.parse(readFileSync(boundaryFile, 'utf8')) as { state?: { status?: string; stop_reason?: string } }
      const state = parsed.state
      return Boolean(state && (state.status === 'running' || state.stop_reason === 'run_budget_exhausted'))
    } catch {
      return false
    }
  }

  listWorktrees(): WorktreeListResponse {
    const root = join(this.runner.home, 'worktrees')
    if (!existsSync(root)) {
      return { root, totalCount: 0, reclaimableCount: 0, totalBytes: 0, reclaimableBytes: 0, items: [] }
    }
    let dirEntries
    try {
      dirEntries = readdirSync(root, { withFileTypes: true })
    } catch {
      return { root, totalCount: 0, reclaimableCount: 0, totalBytes: 0, reclaimableBytes: 0, items: [] }
    }

    const items: WorktreeItem[] = []
    for (const entry of dirEntries) {
      if (!SAFE_WORKTREE_ID.test(entry.name)) continue
      const fullPath = join(root, entry.name)
      try {
        const st = lstatSync(fullPath)
        if (st.isSymbolicLink() || !st.isDirectory()) continue
      } catch {
        continue
      }

      const stats = measureDir(fullPath)
      const runEntry = this.runs.entries.get(entry.name)
      const run = runEntry?.run
      const active = Boolean(run && (ACTIVE_STATUSES.has(run.status) || runEntry?.child))
      const hasCheckpoint = this.hasResumableCheckpoint(entry.name)
      const archived = existsSync(join(this.runner.home, 'archive', entry.name))
      const orphan = !run
      const reclaimable = !active && !hasCheckpoint
      const reason = active ? '运行尚未结束，已保护' : hasCheckpoint ? '存在可续跑断点，已保护' : undefined

      items.push({
        id: entry.name,
        path: fullPath,
        sizeBytes: stats.bytes,
        files: stats.files,
        updatedAt: Math.round(stats.mtimeMs),
        ...(run && {
          repoId: run.repoId,
          branch: run.changes?.branch ?? `puffin/${run.id}`,
          task: run.task,
          runStatus: run.status,
          ...(run.changes?.pr_number && { prNumber: run.changes.pr_number }),
        }),
        active,
        hasCheckpoint,
        archived,
        orphan,
        reclaimable,
        ...(reason && { reason }),
      })
    }

    items.sort((a, b) => b.sizeBytes - a.sizeBytes || b.updatedAt - a.updatedAt)
    return {
      root,
      totalCount: items.length,
      reclaimableCount: items.filter((i) => i.reclaimable).length,
      totalBytes: items.reduce((s, i) => s + i.sizeBytes, 0),
      reclaimableBytes: items.filter((i) => i.reclaimable).reduce((s, i) => s + i.sizeBytes, 0),
      items,
    }
  }

  cleanupWorktrees(body: unknown): WorktreeCleanupResponse {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请指定要清理的 worktree 列表或模式。')
    }
    const raw = body as { ids?: unknown; mode?: unknown }
    const listed = this.listWorktrees()
    const byId = new Map(listed.items.map((item) => [item.id, item]))

    let targets: string[]
    if (raw.mode === 'reclaimable') {
      targets = listed.items.filter((i) => i.reclaimable).map((i) => i.id)
    } else if (Array.isArray(raw.ids)) {
      targets = [...new Set(raw.ids.filter((x): x is string => typeof x === 'string'))]
      if (targets.length === 0) throw new BadRequestException('未提供可清理的 worktree ID。')
    } else {
      throw new BadRequestException('请指定 ids 数组或 mode: "reclaimable"。')
    }

    const worktreesRoot = join(this.runner.home, 'worktrees')
    const realRoot = existsSync(worktreesRoot) ? realpathSync(worktreesRoot) : resolve(worktreesRoot)

    const removed: string[] = []
    const skipped: { id: string; reason: string }[] = []
    let freedBytes = 0

    for (const id of targets) {
      if (!SAFE_WORKTREE_ID.test(id) || id === '.' || id === '..') {
        skipped.push({ id, reason: '目录名称无效，已拒绝清理。' })
        continue
      }
      const candidate = join(worktreesRoot, id)
      if (!existsSync(candidate)) {
        skipped.push({ id, reason: 'worktree 不存在。' })
        continue
      }
      try {
        const st = lstatSync(candidate)
        if (st.isSymbolicLink() || !st.isDirectory()) {
          skipped.push({ id, reason: '非普通目录或符号链接，已拒绝清理。' })
          continue
        }
        const realCandidate = realpathSync(candidate)
        if (!isWithinDirectory(realCandidate, realRoot) || realCandidate === realRoot) {
          skipped.push({ id, reason: '路径超出 worktrees 根目录，已拒绝清理。' })
          continue
        }
      } catch {
        skipped.push({ id, reason: '无法访问目录。' })
        continue
      }

      const info = byId.get(id)
      if (info && !info.reclaimable) {
        skipped.push({ id, reason: info.reason ?? '该 worktree 受保护，无法清理。' })
        continue
      }

      // Archive report/trace artifacts before deleting a finished run worktree so Gateway history remains readable.
      const runArtifacts = join(candidate, '.puffin', 'runs', id)
      const archiveDir = join(this.runner.home, 'archive', id)
      if (existsSync(join(runArtifacts, 'report.json')) && !existsSync(archiveDir)) {
        try {
          mkdirSync(join(archiveDir, 'runs'), { recursive: true })
          cpSync(runArtifacts, join(archiveDir, 'runs'), { recursive: true })
        } catch {
          skipped.push({ id, reason: '归档运行报告失败，已取消删除以保留现场。' })
          continue
        }
      }

      const commonDir = readGitCommonDir(candidate)
      try {
        rmSync(candidate, { recursive: true, force: true })
        removed.push(id)
        freedBytes += info?.sizeBytes ?? 0
        if (commonDir && existsSync(commonDir)) {
          try {
            execFileSync('git', ['--git-dir', commonDir, 'worktree', 'prune'], {
              stdio: 'ignore',
              timeout: 5000,
              windowsHide: true,
            })
          } catch {
            // Prune is best-effort cleanup of git admin files.
          }
        }
      } catch {
        skipped.push({ id, reason: '删除目录失败（可能正被外部编辑器或终端占用）。' })
      }
    }

    return { removed, skipped, freedBytes }
  }
}
