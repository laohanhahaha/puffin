import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common'
import { Projects } from '../project/projects.js'
import { Runs } from '../run/runs.js'
import { GitHubAuthService } from './auth.js'

export interface RadarLabel {
  name: string
  color?: string
}

export interface RadarLinkedRun {
  id: string
  status: string
  prNumber?: number
  prUrl?: string
}

export interface RadarIssue {
  number: number
  title: string
  bodyExcerpt: string
  author: string
  labels: RadarLabel[]
  comments: number
  updatedAt: number
  url: string
  linkedRun?: RadarLinkedRun
}

export interface RadarPull {
  number: number
  title: string
  draft: boolean
  headRef: string
  baseRef: string
  author: string
  updatedAt: number
  url: string
  puffinRunId?: string
  puffinStatus?: string
  canFollowUp: boolean
  roundsCount: number
}

export interface RepoRadar {
  repoId: string
  supported: boolean
  reason?: string
  fetchedAt: number
  issues: RadarIssue[]
  pulls: RadarPull[]
}

export interface IssueComment {
  author: string
  body: string
  updatedAt: number
}

export interface IssueDetail {
  repoId: string
  number: number
  title: string
  body: string
  author: string
  labels: RadarLabel[]
  url: string
  comments: IssueComment[]
  suggestedTask: string
}

function excerpt(text: unknown, limit = 240) {
  if (typeof text !== 'string') return ''
  const compact = text.replace(/\r\n/g, '\n').trim()
  if (compact.length <= limit) return compact
  return `${compact.slice(0, limit).trimEnd()}…`
}

function parseRepoSlug(repoId: string) {
  const m = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/.exec(repoId)
  if (!m || ['.', '..'].includes(m[2])) throw new BadRequestException('GitHub 仓库名称无效。')
  return { owner: m[1], name: m[2] }
}

function parseLabels(raw: unknown): RadarLabel[] {
  if (!Array.isArray(raw)) return []
  return raw
    .map((item) => {
      if (!item || typeof item !== 'object') return null
      const row = item as Record<string, unknown>
      if (typeof row.name !== 'string' || !row.name.trim()) return null
      const color = typeof row.color === 'string' && /^[0-9a-fA-F]{6}$/.test(row.color) ? `#${row.color}` : undefined
      return { name: row.name.trim().slice(0, 50), ...(color && { color }) }
    })
    .filter((x): x is RadarLabel => x !== null)
    .slice(0, 8)
}

function buildSuggestedTask(num: number, title: string, body: string, comments: IssueComment[]) {
  const lines = [`处理 GitHub Issue #${num}：${title}`]
  const cleanBody = body.replace(/\r\n/g, '\n').trim()
  if (cleanBody) {
    lines.push('', 'Issue 描述：', cleanBody.slice(0, 4000))
  }
  if (comments.length > 0) {
    lines.push('', '相关讨论摘要：')
    for (const c of comments.slice(-6)) {
      const piece = c.body.replace(/\r\n/g, '\n').trim().slice(0, 600)
      if (piece) lines.push(`- @${c.author}：${piece}`)
    }
  }
  lines.push('', '请先分析根因与影响范围，实施修改并补充或更新必要测试与文档，确认验证通过。')
  return lines.join('\n').slice(0, 9000)
}

@Injectable()
export class GitHubRadar {
  constructor(
    private readonly auth: GitHubAuthService,
    private readonly projects: Projects,
    private readonly runs: Runs,
  ) {}

  private async fetchJson(path: string, token: string): Promise<unknown> {
    const origin = this.auth.api
    if (!origin) throw new ConflictException('请先配置并连接 GitHub App。')
    const url = new URL(path, origin)
    if (url.origin !== origin) throw new BadRequestException('请求地址无效。')
    let res: Response
    try {
      res = await fetch(url, {
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
        },
      })
    } catch {
      throw new BadGatewayException('读取 GitHub 雷达数据失败，请检查网络后重试。')
    }
    if (res.status === 401) {
      this.auth.expire()
      throw new ConflictException('GitHub 登录已过期，请重新连接。')
    }
    if (!res.ok) throw new BadGatewayException(`GitHub API 返回状态 ${res.status}。`)
    return await res.json()
  }

  private async requireGitHubToken(repoId: string) {
    const project = this.projects.require(repoId)
    if (!project.url?.startsWith('https://github.com/')) {
      return { supported: false as const, reason: '雷达视图目前仅支持 GitHub 仓库。' }
    }
    const token = await this.auth.getValidToken()
    if (!token || this.auth.status().source !== 'oauth') {
      throw new ConflictException('请先连接 GitHub App 后查看仓库雷达。')
    }
    return { supported: true as const, token, slug: parseRepoSlug(project.id) }
  }

  async summary(repoId: string): Promise<RepoRadar> {
    if (typeof repoId !== 'string' || !repoId.trim()) throw new BadRequestException('请指定仓库名称。')
    const check = await this.requireGitHubToken(repoId.trim())
    const fetchedAt = Date.now()
    if (!check.supported) {
      return { repoId: repoId.trim(), supported: false, reason: check.reason, fetchedAt, issues: [], pulls: [] }
    }
    const { owner, name } = check.slug
    const [rawIssues, rawPulls] = await Promise.all([
      this.fetchJson(`/repos/${owner}/${name}/issues?state=open&per_page=30&sort=updated`, check.token),
      this.fetchJson(`/repos/${owner}/${name}/pulls?state=open&per_page=30&sort=updated`, check.token),
    ])
    if (!Array.isArray(rawIssues) || !Array.isArray(rawPulls)) {
      throw new BadGatewayException('GitHub 返回的雷达数据格式无效。')
    }

    const repoRuns = this.runs.all().filter((r) => !r.parentId && r.repoId === repoId.trim())
    const runByIssue = new Map<number, RadarLinkedRun>()
    const rootByPr = new Map<number, { id: string; status: string; canFollowUp: boolean; roundsCount: number }>()

    for (const run of repoRuns) {
      const issueNum = run.issueNumber ?? run.trigger?.issue
      if (issueNum && !runByIssue.has(issueNum)) {
        runByIssue.set(issueNum, {
          id: run.id,
          status: run.status,
          ...(run.changes?.pr_number && { prNumber: run.changes.pr_number }),
          ...(run.changes?.pr_url && { prUrl: run.changes.pr_url }),
        })
      }
      const prNum = run.changes?.pr_number
      if (prNum && !run.followUpOf && !rootByPr.has(prNum)) {
        const canFollowUp = Boolean(run.phased && run.status === 'delivered' && run.delivery?.kind === 'pr')
        rootByPr.set(prNum, {
          id: run.id,
          status: run.status,
          canFollowUp,
          roundsCount: run.rounds?.length ?? 0,
        })
      }
    }

    const issues: RadarIssue[] = []
    for (const item of rawIssues) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      // GitHub's /issues endpoint includes PRs; filter them out so Issues and PRs stay distinct.
      if (row.pull_request) continue
      const number = Number(row.number)
      if (!Number.isSafeInteger(number) || number < 1) continue
      const user = (row.user && typeof row.user === 'object' ? (row.user as Record<string, unknown>).login : '') || 'unknown'
      const linkedRun = runByIssue.get(number)
      issues.push({
        number,
        title: typeof row.title === 'string' ? row.title : `#${number}`,
        bodyExcerpt: excerpt(row.body, 220),
        author: String(user),
        labels: parseLabels(row.labels),
        comments: Number.isFinite(Number(row.comments)) ? Number(row.comments) : 0,
        updatedAt: typeof row.updated_at === 'string' ? Date.parse(row.updated_at) || fetchedAt : fetchedAt,
        url: typeof row.html_url === 'string' ? row.html_url : `https://github.com/${owner}/${name}/issues/${number}`,
        ...(linkedRun && { linkedRun }),
      })
    }

    const pulls: RadarPull[] = []
    for (const item of rawPulls) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const number = Number(row.number)
      if (!Number.isSafeInteger(number) || number < 1) continue
      const user = (row.user && typeof row.user === 'object' ? (row.user as Record<string, unknown>).login : '') || 'unknown'
      const head = row.head && typeof row.head === 'object' ? (row.head as Record<string, unknown>).ref : ''
      const base = row.base && typeof row.base === 'object' ? (row.base as Record<string, unknown>).ref : ''
      const match = rootByPr.get(number)
      pulls.push({
        number,
        title: typeof row.title === 'string' ? row.title : `PR #${number}`,
        draft: row.draft === true,
        headRef: typeof head === 'string' ? head : '',
        baseRef: typeof base === 'string' ? base : '',
        author: String(user),
        updatedAt: typeof row.updated_at === 'string' ? Date.parse(row.updated_at) || fetchedAt : fetchedAt,
        url: typeof row.html_url === 'string' ? row.html_url : `https://github.com/${owner}/${name}/pull/${number}`,
        ...(match && { puffinRunId: match.id, puffinStatus: match.status }),
        canFollowUp: match?.canFollowUp ?? false,
        roundsCount: match?.roundsCount ?? 0,
      })
    }

    return { repoId: repoId.trim(), supported: true, fetchedAt, issues, pulls }
  }

  async issueDetail(repoId: string, rawNumber: string): Promise<IssueDetail> {
    if (typeof repoId !== 'string' || !repoId.trim()) throw new BadRequestException('请指定仓库名称。')
    const number = Number(rawNumber)
    if (!Number.isSafeInteger(number) || number < 1) throw new BadRequestException('Issue 编号无效。')
    const check = await this.requireGitHubToken(repoId.trim())
    if (!check.supported) throw new ConflictException(check.reason)
    const { owner, name } = check.slug

    const [rawIssue, rawComments] = await Promise.all([
      this.fetchJson(`/repos/${owner}/${name}/issues/${number}`, check.token),
      this.fetchJson(`/repos/${owner}/${name}/issues/${number}/comments?per_page=10`, check.token),
    ])
    if (!rawIssue || typeof rawIssue !== 'object' || Array.isArray(rawIssue)) {
      throw new BadGatewayException('GitHub 返回的 Issue 数据格式无效。')
    }
    const row = rawIssue as Record<string, unknown>
    const title = typeof row.title === 'string' ? row.title : `Issue #${number}`
    const body = typeof row.body === 'string' ? row.body : ''
    const author = String((row.user && typeof row.user === 'object' ? (row.user as Record<string, unknown>).login : '') || 'unknown')
    const comments: IssueComment[] = Array.isArray(rawComments)
      ? rawComments
          .map((c) => {
            if (!c || typeof c !== 'object') return null
            const item = c as Record<string, unknown>
            const who = String((item.user && typeof item.user === 'object' ? (item.user as Record<string, unknown>).login : '') || 'unknown')
            return {
              author: who,
              body: typeof item.body === 'string' ? item.body : '',
              updatedAt: typeof item.updated_at === 'string' ? Date.parse(item.updated_at) || Date.now() : Date.now(),
            }
          })
          .filter((x): x is IssueComment => x !== null)
      : []

    return {
      repoId: repoId.trim(),
      number,
      title,
      body,
      author,
      labels: parseLabels(row.labels),
      url: typeof row.html_url === 'string' ? row.html_url : `https://github.com/${owner}/${name}/issues/${number}`,
      comments,
      suggestedTask: buildSuggestedTask(number, title, body, comments),
    }
  }
}
