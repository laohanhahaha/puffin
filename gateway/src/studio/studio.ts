import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common'
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { GitHubAuthService } from '../github/auth.js'
import { Projects } from '../project/projects.js'
import { isWithinDirectory } from '../run/open-local.js'
import { Runner } from '../run/runner.js'
import { Runs } from '../run/runs.js'

export type DurableTopicSlug = 'project-conventions' | 'key-decisions' | 'dependency-facts' | 'user-preferences'

export const DURABLE_TOPICS: Record<DurableTopicSlug, { title: string; label: string; summary: string; tags: string[] }> = {
  'project-conventions': {
    title: 'Project Conventions',
    label: '项目规范与架构约束',
    summary: 'Stable repository conventions.',
    tags: ['convention'],
  },
  'key-decisions': {
    title: 'Key Decisions',
    label: '关键架构决策',
    summary: 'Long-lived decisions and rationale anchors.',
    tags: ['decision'],
  },
  'dependency-facts': {
    title: 'Dependency Facts',
    label: '依赖与环境事实',
    summary: 'Stable dependency and environment facts.',
    tags: ['dependency'],
  },
  'user-preferences': {
    title: 'User Preferences',
    label: '开发者偏好约定',
    summary: 'Stable user preferences.',
    tags: ['preference'],
  },
}

export interface CiFailureRun {
  id: number
  name: string
  displayTitle: string
  headBranch: string
  headSha: string
  event: string
  conclusion: string
  updatedAt: number
  url: string
}

export interface CiFailuresResponse {
  repoId: string
  supported: boolean
  reason?: string
  fetchedAt: number
  runs: CiFailureRun[]
}

export interface CiFailedJob {
  id: number
  name: string
  conclusion: string
  failedSteps: string[]
  url?: string
}

export interface CiDiagnosisResponse {
  repoId: string
  runId: number
  workflowName: string
  headBranch: string
  headSha: string
  url: string
  failedJobs: CiFailedJob[]
  logExcerpt: string
  suggestedTask: string
}

export interface MemoryTopicView {
  slug: DurableTopicSlug
  label: string
  summary: string
  notes: string[]
}

export interface SkillView {
  name: string
  description: string
  body: string
  source: 'user' | 'repo'
}

export interface RepoKnowledgeResponse {
  repoId: string
  isLocal: boolean
  topics: MemoryTopicView[]
  skills: SkillView[]
}

export interface ReleaseEntry {
  repoId: string
  kind: 'pr' | 'issue' | 'puffin_run'
  category: 'feat' | 'fix' | 'perf' | 'docs'
  title: string
  ref: string
  author: string
  url?: string
  at: number
}

export interface ReleaseNotesResponse {
  generatedAt: number
  sinceDays: number
  repoIds: string[]
  stats: {
    mergedPrs: number
    closedIssues: number
    puffinRuns: number
    contributors: string[]
  }
  entries: ReleaseEntry[]
  markdown: string
}

const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,39}$/
const REPO_SLUG = /^([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+)$/
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, 'g')

function safeRepoKey(repoId: string) {
  return repoId.replace(/[^A-Za-z0-9._-]/g, '__')
}

function stripAnsi(text: string) {
  return text.replace(ANSI_ESCAPE, '').replace(/\r\n/g, '\n')
}

function parseSkillMarkdown(text: string, expectedName: string, source: 'user' | 'repo'): SkillView | null {
  const lines = text.replace(/^\uFEFF/, '').split(/\r?\n/)
  if (lines[0] !== '---') return null
  const end = lines.indexOf('---', 1)
  if (end < 0) return null
  const fields: Record<string, string> = {}
  for (const line of lines.slice(1, end)) {
    const idx = line.indexOf(':')
    if (idx < 0) continue
    const key = line.slice(0, idx).trim()
    const val = line.slice(idx + 1).trim()
    if (key === 'name' || key === 'description') fields[key] = val
  }
  const name = fields.name ?? ''
  const description = fields.description ?? ''
  const body = lines.slice(end + 1).join('\n').trim()
  if (!SKILL_NAME.test(name) || name !== expectedName || !description || !body) return null
  return { name, description, body, source }
}

function parseTopicNotesMarkdown(text: string): string[] {
  const lines = text.split(/\r?\n/)
  const notes: string[] = []
  let capture = false
  for (const raw of lines) {
    const line = raw.trim()
    if (line === '## Notes') {
      capture = true
      continue
    }
    if (capture && line.startsWith('- ')) {
      const val = line.slice(2).trim()
      if (val) notes.push(val)
    }
  }
  return notes
}

function classifyReleaseItem(title: string, labels: string[] = []): ReleaseEntry['category'] {
  const lower = title.toLowerCase()
  const labelSet = new Set(labels.map((l) => l.toLowerCase()))
  if (labelSet.has('bug') || labelSet.has('fix') || /^fix(?:\([^)]*\))?[:：]/.test(lower) || /修复|修正|bug/.test(lower)) {
    return 'fix'
  }
  if (labelSet.has('feature') || labelSet.has('enhancement') || /^feat(?:\([^)]*\))?[:：]/.test(lower) || /新增|支持|实现/.test(lower)) {
    return 'feat'
  }
  if (labelSet.has('performance') || labelSet.has('refactor') || /^(?:perf|refactor)(?:\([^)]*\))?[:：]/.test(lower) || /优化|重构/.test(lower)) {
    return 'perf'
  }
  return 'docs'
}

function buildReleaseMarkdown(repoIds: string[], sinceDays: number, entries: ReleaseEntry[], contributors: string[]) {
  const today = new Date().toISOString().slice(0, 10)
  const heading = repoIds.length === 1 ? `# ${repoIds[0]} 变更与发版说明` : `# 多项目工程周报（${repoIds.length} 个仓库）`
  const lines: string[] = [
    heading,
    '',
    `> 统计周期：近 ${sinceDays} 天（截至 ${today}） · 共收录 ${entries.length} 项变更${contributors.length ? ` · 贡献者：${contributors.map((c) => `@${c}`).join('、')}` : ''}`,
    '',
  ]

  const sections: { key: ReleaseEntry['category']; title: string }[] = [
    { key: 'feat', title: '## 新功能（Features）' },
    { key: 'fix', title: '## 问题修复（Bug Fixes）' },
    { key: 'perf', title: '## 性能优化与重构（Improvements）' },
    { key: 'docs', title: '## 文档与工程维护（Docs & Maintenance）' },
  ]

  let anySection = false
  for (const sec of sections) {
    const rows = entries.filter((e) => e.category === sec.key)
    if (rows.length === 0) continue
    anySection = true
    lines.push(sec.title)
    for (const row of rows) {
      const scope = repoIds.length > 1 ? `\`${row.repoId}\` ` : ''
      const refText = row.url ? `[${row.ref}](${row.url})` : `\`${row.ref}\``
      lines.push(`- ${scope}${row.title}（${refText} · @${row.author}）`)
    }
    lines.push('')
  }

  if (!anySection) {
    lines.push('本周期内暂无已合并 PR、已关闭 Issue 或已交付的 Puffin 运行记录。', '')
  }

  return lines.join('\n').trim() + '\n'
}

@Injectable()
export class StudioService {
  private readonly memoryDir: string
  private readonly userSkillsDir: string

  constructor(
    private readonly auth: GitHubAuthService,
    private readonly projects: Projects,
    private readonly runs: Runs,
    private readonly runner: Runner,
  ) {
    this.memoryDir = join(this.runner.home, 'repo-memory')
    this.userSkillsDir = join(this.runner.home, 'skills')
  }

  private async ghRequest(path: string, token: string): Promise<{ status: number; data?: unknown }> {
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
      throw new BadGatewayException('请求 GitHub API 超时或网络失败。')
    }
    if (res.status === 401) {
      this.auth.expire()
      throw new ConflictException('GitHub 登录已过期，请重新连接。')
    }
    if (!res.ok) return { status: res.status }
    return { status: res.status, data: await res.json() }
  }

  private async fetchJobLogTail(owner: string, name: string, jobId: number, token: string): Promise<string> {
    const origin = this.auth.api
    if (!origin) return ''
    const url = new URL(`/repos/${owner}/${name}/actions/jobs/${jobId}/logs`, origin)
    if (url.origin !== origin) return ''
    try {
      // Never forward Authorization headers across redirects: read Location manually and fetch signed blob without Authorization.
      const res = await fetch(url, {
        redirect: 'manual',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
        },
      })
      let rawText = ''
      if (res.status === 200) {
        rawText = await res.text()
      } else if (res.status >= 300 && res.status < 400) {
        const location = res.headers.get('location')
        if (!location) return ''
        const blobUrl = new URL(location)
        const sameOrigin = blobUrl.origin === origin
        if (!sameOrigin && blobUrl.protocol !== 'https:') return ''
        const blobRes = await fetch(blobUrl, {
          redirect: 'error',
          signal: AbortSignal.timeout(8000),
        })
        if (!blobRes.ok) return ''
        rawText = await blobRes.text()
      } else {
        return ''
      }
      const cleaned = stripAnsi(rawText.slice(-131072)).replaceAll(token, '[REDACTED]')
      const tailLines = cleaned
        .split('\n')
        .map((line) => line.replace(/^\d{4}-\d{2}-\d{2}T[\d:.]+Z\s+/, ''))
        .filter((line) => line.trim().length > 0)
      return tailLines.slice(-80).join('\n').slice(-3600)
    } catch {
      return ''
    }
  }

  private async requireGitHubRepo(repoId: string) {
    if (typeof repoId !== 'string' || !repoId.trim()) throw new BadRequestException('请指定仓库名称。')
    const id = repoId.trim()
    const project = this.projects.require(id)
    if (!('url' in project) || !project.url?.startsWith('https://github.com/')) {
      return { supported: false as const, repoId: id, reason: 'CI 自愈目前仅支持 GitHub 仓库。' }
    }
    const m = REPO_SLUG.exec(id)
    if (!m || ['.', '..'].includes(m[2])) throw new BadRequestException('GitHub 仓库名称无效。')
    const token = await this.auth.getValidToken()
    if (!token || this.auth.status().source !== 'oauth') {
      throw new ConflictException('请先连接 GitHub App 后查看 CI 状态。')
    }
    return { supported: true as const, repoId: id, owner: m[1], name: m[2], token }
  }

  async ciFailures(repoId: string): Promise<CiFailuresResponse> {
    const fetchedAt = Date.now()
    const check = await this.requireGitHubRepo(repoId)
    if (!check.supported) {
      return { repoId: check.repoId, supported: false, reason: check.reason, fetchedAt, runs: [] }
    }
    const res = await this.ghRequest(`/repos/${check.owner}/${check.name}/actions/runs?status=failure&per_page=10`, check.token)
    if (res.status === 403 || res.status === 404) {
      return {
        repoId: check.repoId,
        supported: false,
        reason: '当前 GitHub App 尚未授予 Actions 读取权限（actions:read），或仓库未启用 GitHub Actions。',
        fetchedAt,
        runs: [],
      }
    }
    if (res.status !== 200 || !res.data || typeof res.data !== 'object') {
      throw new BadGatewayException(`读取 GitHub Actions 失败（状态 ${res.status}）。`)
    }
    const rawRuns = Array.isArray((res.data as { workflow_runs?: unknown }).workflow_runs)
      ? ((res.data as { workflow_runs: unknown[] }).workflow_runs)
      : []

    const runs: CiFailureRun[] = []
    for (const item of rawRuns) {
      if (!item || typeof item !== 'object') continue
      const row = item as Record<string, unknown>
      const id = Number(row.id)
      if (!Number.isSafeInteger(id) || id < 1) continue
      runs.push({
        id,
        name: typeof row.name === 'string' ? row.name : 'Workflow',
        displayTitle: typeof row.display_title === 'string' ? row.display_title : typeof row.name === 'string' ? row.name : `Run #${id}`,
        headBranch: typeof row.head_branch === 'string' ? row.head_branch : 'main',
        headSha: typeof row.head_sha === 'string' ? row.head_sha : '',
        event: typeof row.event === 'string' ? row.event : 'push',
        conclusion: typeof row.conclusion === 'string' ? row.conclusion : 'failure',
        updatedAt: typeof row.updated_at === 'string' ? Date.parse(row.updated_at) || fetchedAt : fetchedAt,
        url: typeof row.html_url === 'string' ? row.html_url : `https://github.com/${check.owner}/${check.name}/actions/runs/${id}`,
      })
    }
    return { repoId: check.repoId, supported: true, fetchedAt, runs }
  }

  async ciDiagnosis(repoId: string, rawRunId: string): Promise<CiDiagnosisResponse> {
    const runId = Number(rawRunId)
    if (!Number.isSafeInteger(runId) || runId < 1) throw new BadRequestException('Workflow Run ID 无效。')
    const check = await this.requireGitHubRepo(repoId)
    if (!check.supported) throw new ConflictException(check.reason)

    const [runRes, jobsRes] = await Promise.all([
      this.ghRequest(`/repos/${check.owner}/${check.name}/actions/runs/${runId}`, check.token),
      this.ghRequest(`/repos/${check.owner}/${check.name}/actions/runs/${runId}/jobs?per_page=20`, check.token),
    ])
    if (runRes.status === 403 || jobsRes.status === 403) {
      throw new ConflictException('当前 GitHub App 缺少 Actions 读取权限，无法拉取失败日志。')
    }
    if (runRes.status !== 200 || !runRes.data || typeof runRes.data !== 'object') {
      throw new BadGatewayException(`无法读取 CI 运行详情（${runRes.status}）。`)
    }
    const runRow = runRes.data as Record<string, unknown>
    const workflowName = typeof runRow.name === 'string' ? runRow.name : `Workflow #${runId}`
    const headBranch = typeof runRow.head_branch === 'string' ? runRow.head_branch : 'main'
    const headSha = typeof runRow.head_sha === 'string' ? runRow.head_sha : ''
    const url = typeof runRow.html_url === 'string' ? runRow.html_url : `https://github.com/${check.owner}/${check.name}/actions/runs/${runId}`

    const rawJobs =
      jobsRes.status === 200 && jobsRes.data && typeof jobsRes.data === 'object' && Array.isArray((jobsRes.data as { jobs?: unknown }).jobs)
        ? ((jobsRes.data as { jobs: unknown[] }).jobs)
        : []

    const failedJobs: CiFailedJob[] = []
    for (const item of rawJobs) {
      if (!item || typeof item !== 'object') continue
      const job = item as Record<string, unknown>
      const conclusion = typeof job.conclusion === 'string' ? job.conclusion : ''
      if (!['failure', 'timed_out', 'cancelled', 'action_required'].includes(conclusion)) continue
      const jobId = Number(job.id)
      const steps = Array.isArray(job.steps) ? job.steps : []
      const failedSteps = steps
        .filter((s): s is Record<string, unknown> => Boolean(s && typeof s === 'object' && (s as Record<string, unknown>).conclusion === 'failure'))
        .map((s) => (typeof s.name === 'string' ? s.name : 'failed step'))
      failedJobs.push({
        id: Number.isSafeInteger(jobId) ? jobId : 0,
        name: typeof job.name === 'string' ? job.name : 'job',
        conclusion,
        failedSteps,
        ...(typeof job.html_url === 'string' && { url: job.html_url }),
      })
    }

    const firstJobId = failedJobs.find((j) => j.id > 0)?.id
    const logExcerpt = firstJobId ? await this.fetchJobLogTail(check.owner, check.name, firstJobId, check.token) : ''

    const taskLines = [
      `修复 GitHub Actions CI 失败：${workflowName}（分支 \`${headBranch}\`${headSha ? `，提交 ${headSha.slice(0, 7)}` : ''}）`,
    ]
    if (failedJobs.length > 0) {
      taskLines.push('', '失败的 Job 与步骤：')
      for (const j of failedJobs.slice(0, 5)) {
        taskLines.push(`- ${j.name}（${j.conclusion}）${j.failedSteps.length ? `：${j.failedSteps.join(' -> ')}` : ''}`)
      }
    }
    if (logExcerpt) {
      taskLines.push('', '关键日志尾部摘要：', '```text', logExcerpt, '```')
    }
    taskLines.push('', '请先在本地复现上述 CI 报错，定位根因并实施最小必要修复，确保相关测试与静态检查全部通过。')

    return {
      repoId: check.repoId,
      runId,
      workflowName,
      headBranch,
      headSha,
      url,
      failedJobs,
      logExcerpt,
      suggestedTask: taskLines.join('\n').slice(0, 9000),
    }
  }

  private readSkillsFrom(folder: string, source: 'user' | 'repo'): SkillView[] {
    if (!existsSync(folder)) return []
    let entries
    try {
      entries = readdirSync(folder, { withFileTypes: true })
    } catch {
      return []
    }
    const out: SkillView[] = []
    for (const entry of entries) {
      if (!SKILL_NAME.test(entry.name)) continue
      const dir = join(folder, entry.name)
      const file = join(dir, 'SKILL.md')
      try {
        if (lstatSync(dir).isSymbolicLink() || !existsSync(file) || lstatSync(file).isSymbolicLink()) continue
        const raw = readFileSync(file, 'utf8')
        if (raw.length > 36000) continue
        const parsed = parseSkillMarkdown(raw, entry.name, source)
        if (parsed) out.push(parsed)
      } catch {
        // Ignore unreadable entries.
      }
    }
    return out.sort((a, b) => a.name.localeCompare(b.name))
  }

  private readRepoMemoryFile(repoId: string): Partial<Record<DurableTopicSlug, string[]>> {
    const file = join(this.memoryDir, `${safeRepoKey(repoId)}.json`)
    if (!existsSync(file)) return {}
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
      const out: Partial<Record<DurableTopicSlug, string[]>> = {}
      for (const slug of Object.keys(DURABLE_TOPICS) as DurableTopicSlug[]) {
        if (Array.isArray(raw[slug])) {
          out[slug] = raw[slug].filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        }
      }
      return out
    } catch {
      return {}
    }
  }

  private syncLocalDurableMemory(localPath: string, store: Partial<Record<DurableTopicSlug, string[]>>) {
    const memRoot = join(localPath, '.puffin', 'memory')
    const topicsDir = join(memRoot, 'topics')
    mkdirSync(topicsDir, { recursive: true })
    const activeSlugs = (Object.keys(DURABLE_TOPICS) as DurableTopicSlug[]).filter((slug) => (store[slug]?.length ?? 0) > 0)
    const indexLines = ['# Durable Memory Index', '']
    for (const slug of activeSlugs) {
      const meta = DURABLE_TOPICS[slug]
      indexLines.push(`- [${slug}](topics/${slug}.md): ${meta.title}`)
      indexLines.push(`  - summary: ${meta.summary}`)
      indexLines.push(`  - tags: ${meta.tags.join(', ')}`)
      const topicLines = [
        `# ${meta.title}`,
        '',
        `- topic: ${slug}`,
        `- summary: ${meta.summary}`,
        `- tags: ${meta.tags.join(', ')}`,
        `- updated_at: ${new Date().toISOString()}`,
        '',
        '## Notes',
        ...(store[slug] ?? []).map((note) => `- ${note}`),
      ]
      writeFileSync(join(topicsDir, `${slug}.md`), `${topicLines.join('\n')}\n`, 'utf8')
    }
    writeFileSync(join(memRoot, 'MEMORY.md'), `${indexLines.join('\n').trimEnd()}\n`, 'utf8')
  }

  getKnowledge(repoId: string): RepoKnowledgeResponse {
    if (typeof repoId !== 'string' || !repoId.trim()) throw new BadRequestException('请指定仓库名称。')
    const id = repoId.trim()
    const project = this.projects.require(id)
    const isLocal = 'path' in project && Boolean(project.path)
    const localPath = isLocal ? project.path : undefined

    const stored = this.readRepoMemoryFile(id)
    const topics: MemoryTopicView[] = (Object.keys(DURABLE_TOPICS) as DurableTopicSlug[]).map((slug) => {
      const fromJson = stored[slug] ?? []
      let fromLocal: string[] = []
      if (localPath) {
        const mdPath = join(localPath, '.puffin', 'memory', 'topics', `${slug}.md`)
        if (existsSync(mdPath)) {
          try {
            fromLocal = parseTopicNotesMarkdown(readFileSync(mdPath, 'utf8'))
          } catch {
            fromLocal = []
          }
        }
      }
      const notes = [...new Set([...fromJson, ...fromLocal])]
      return {
        slug,
        label: DURABLE_TOPICS[slug].label,
        summary: DURABLE_TOPICS[slug].summary,
        notes,
      }
    })

    const userSkills = this.readSkillsFrom(this.userSkillsDir, 'user')
    const repoSkills = localPath ? this.readSkillsFrom(join(localPath, '.puffin', 'skills'), 'repo') : []
    const userNames = new Set(userSkills.map((s) => s.name))
    const skills = [...userSkills, ...repoSkills.filter((s) => !userNames.has(s.name))]

    return { repoId: id, isLocal, topics, skills }
  }

  saveMemory(body: unknown): RepoKnowledgeResponse {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('记忆参数无效。')
    const raw = body as Record<string, unknown>
    const repoId = typeof raw.repoId === 'string' ? raw.repoId.trim() : ''
    const topic = typeof raw.topic === 'string' ? raw.topic.trim() : ''
    if (!repoId) throw new BadRequestException('请指定仓库名称。')
    if (!(topic in DURABLE_TOPICS)) throw new BadRequestException('记忆主题无效。')
    if (!Array.isArray(raw.notes)) throw new BadRequestException('notes 必须为字符串数组。')
    const notes = [
      ...new Set(
        raw.notes
          .filter((x): x is string => typeof x === 'string')
          .map((x) => x.replace(/\r?\n/g, ' ').trim())
          .filter(Boolean)
          .map((x) => x.slice(0, 300)),
      ),
    ].slice(0, 30)

    const project = this.projects.require(repoId)
    const current = this.readRepoMemoryFile(repoId)
    const next: Partial<Record<DurableTopicSlug, string[]>> = { ...current, [topic as DurableTopicSlug]: notes }

    mkdirSync(this.memoryDir, { recursive: true })
    const target = join(this.memoryDir, `${safeRepoKey(repoId)}.json`)
    writeFileSync(`${target}.tmp`, JSON.stringify(next, null, 2), 'utf8')
    renameSync(`${target}.tmp`, target)

    if ('path' in project && project.path && existsSync(project.path)) {
      this.syncLocalDurableMemory(project.path, next)
    }
    return this.getKnowledge(repoId)
  }

  saveUserSkill(body: unknown): SkillView {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('Skill 参数无效。')
    const raw = body as Record<string, unknown>
    const name = typeof raw.name === 'string' ? raw.name.trim() : ''
    const description = typeof raw.description === 'string' ? raw.description.replace(/\r?\n/g, ' ').trim() : ''
    const content = typeof raw.body === 'string' ? raw.body.replace(/\r\n/g, '\n').trim() : ''

    if (!SKILL_NAME.test(name)) {
      throw new BadRequestException('Skill 名称仅允许小写字母、数字与连字符，长度 1-40 位。')
    }
    if (description.length < 1 || description.length > 200) {
      throw new BadRequestException('Skill 描述长度需在 1-200 字之间。')
    }
    if (content.length < 1 || content.length > 8000) {
      throw new BadRequestException('Skill 正文长度需在 1-8000 字之间。')
    }

    mkdirSync(this.userSkillsDir, { recursive: true })
    const realRoot = realpathSync(this.userSkillsDir)
    const skillDir = join(realRoot, name)
    if (!isWithinDirectory(skillDir, realRoot) || skillDir === realRoot) {
      throw new BadRequestException('Skill 目录路径无效。')
    }
    mkdirSync(skillDir, { recursive: true })
    const md = `---\nname: ${name}\ndescription: ${description}\n---\n\n${content}\n`
    writeFileSync(join(skillDir, 'SKILL.md'), md, 'utf8')
    return { name, description, body: content, source: 'user' }
  }

  deleteUserSkill(name: string): { ok: true; name: string } {
    const clean = typeof name === 'string' ? name.trim() : ''
    if (!SKILL_NAME.test(clean)) throw new BadRequestException('Skill 名称无效。')
    if (!existsSync(this.userSkillsDir)) return { ok: true, name: clean }
    const realRoot = realpathSync(this.userSkillsDir)
    const skillDir = join(realRoot, clean)
    if (!existsSync(skillDir)) return { ok: true, name: clean }
    if (lstatSync(skillDir).isSymbolicLink()) throw new BadRequestException('不允许删除符号链接目录。')
    const realTarget = realpathSync(skillDir)
    if (!isWithinDirectory(realTarget, realRoot) || realTarget === realRoot) {
      throw new BadRequestException('Skill 路径超出用户技能根目录。')
    }
    rmSync(realTarget, { recursive: true, force: true })
    return { ok: true, name: clean }
  }

  async releaseNotes(body: unknown): Promise<ReleaseNotesResponse> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('发版说明参数无效。')
    const raw = body as Record<string, unknown>
    const rawIds = Array.isArray(raw.repoIds) ? raw.repoIds : []
    const repoIds = [...new Set(rawIds.filter((x): x is string => typeof x === 'string' && x.trim().length > 0).map((x) => x.trim()))]
    if (repoIds.length === 0) throw new BadRequestException('请至少选择一个仓库。')
    if (repoIds.length > 12) throw new BadRequestException('单次最多汇总 12 个仓库。')
    const sinceDays = Math.max(1, Math.min(90, Number.isFinite(Number(raw.sinceDays)) ? Math.round(Number(raw.sinceDays)) : 7))
    const generatedAt = Date.now()
    const cutoff = generatedAt - sinceDays * 86_400_000
    const sinceIso = new Date(cutoff).toISOString()

    let token: string | undefined
    try {
      const candidate = await this.auth.getValidToken()
      if (candidate && this.auth.status().source === 'oauth') token = candidate
    } catch {
      token = undefined
    }

    const entries: ReleaseEntry[] = []
    const seenPrKey = new Set<string>()
    let mergedPrs = 0
    let closedIssues = 0
    let puffinRuns = 0

    for (const repoId of repoIds) {
      const project = this.projects.require(repoId)
      const isGitHub = 'url' in project && Boolean(project.url?.startsWith('https://github.com/'))
      const slug = isGitHub ? REPO_SLUG.exec(repoId) : null

      if (slug && token) {
        const [, owner, name] = slug
        try {
          const [pullsRes, issuesRes] = await Promise.all([
            this.ghRequest(`/repos/${owner}/${name}/pulls?state=closed&sort=updated&direction=desc&per_page=30`, token),
            this.ghRequest(`/repos/${owner}/${name}/issues?state=closed&since=${encodeURIComponent(sinceIso)}&per_page=30`, token),
          ])
          if (pullsRes.status === 200 && Array.isArray(pullsRes.data)) {
            for (const item of pullsRes.data) {
              if (!item || typeof item !== 'object') continue
              const row = item as Record<string, unknown>
              const mergedAt = typeof row.merged_at === 'string' ? Date.parse(row.merged_at) : Number.NaN
              if (!Number.isFinite(mergedAt) || mergedAt < cutoff) continue
              const num = Number(row.number)
              const title = typeof row.title === 'string' ? row.title : `PR #${num}`
              const author = String((row.user && typeof row.user === 'object' ? (row.user as Record<string, unknown>).login : '') || 'unknown')
              const labels = Array.isArray(row.labels)
                ? row.labels
                    .map((l) => (l && typeof l === 'object' && typeof (l as Record<string, unknown>).name === 'string' ? String((l as Record<string, unknown>).name) : ''))
                    .filter(Boolean)
                : []
              mergedPrs += 1
              seenPrKey.add(`${repoId}#${num}`)
              entries.push({
                repoId,
                kind: 'pr',
                category: classifyReleaseItem(title, labels),
                title,
                ref: `PR #${num}`,
                author,
                url: typeof row.html_url === 'string' ? row.html_url : undefined,
                at: mergedAt,
              })
            }
          }
          if (issuesRes.status === 200 && Array.isArray(issuesRes.data)) {
            for (const item of issuesRes.data) {
              if (!item || typeof item !== 'object') continue
              const row = item as Record<string, unknown>
              if (row.pull_request) continue
              const closedAt = typeof row.closed_at === 'string' ? Date.parse(row.closed_at) : Number.NaN
              if (!Number.isFinite(closedAt) || closedAt < cutoff) continue
              const num = Number(row.number)
              const title = typeof row.title === 'string' ? row.title : `Issue #${num}`
              const author = String((row.user && typeof row.user === 'object' ? (row.user as Record<string, unknown>).login : '') || 'unknown')
              const labels = Array.isArray(row.labels)
                ? row.labels
                    .map((l) => (l && typeof l === 'object' && typeof (l as Record<string, unknown>).name === 'string' ? String((l as Record<string, unknown>).name) : ''))
                    .filter(Boolean)
                : []
              closedIssues += 1
              entries.push({
                repoId,
                kind: 'issue',
                category: classifyReleaseItem(title, labels),
                title,
                ref: `Issue #${num}`,
                author,
                url: typeof row.html_url === 'string' ? row.html_url : undefined,
                at: closedAt,
              })
            }
          }
        } catch {
          // Best-effort remote fetch; local runs are still included.
        }
      }

      const localRuns = this.runs
        .all()
        .filter((r) => !r.parentId && r.repoId === repoId && (r.status === 'delivered' || r.status === 'delivered_local') && (r.finishedAt ?? r.createdAt) >= cutoff)
      for (const run of localRuns) {
        const prNum = run.changes?.pr_number
        if (prNum && seenPrKey.has(`${repoId}#${prNum}`)) continue
        puffinRuns += 1
        const title = run.task.split('\n')[0].trim().slice(0, 90)
        entries.push({
          repoId,
          kind: 'puffin_run',
          category: classifyReleaseItem(title),
          title,
          ref: prNum ? `PR #${prNum}` : run.id,
          author: 'puffin',
          url: run.changes?.pr_url,
          at: run.finishedAt ?? run.createdAt,
        })
      }
    }

    entries.sort((a, b) => b.at - a.at)
    const contributors = [...new Set(entries.map((e) => e.author).filter((a) => a && a !== 'unknown'))]
    const markdown = buildReleaseMarkdown(repoIds, sinceDays, entries, contributors)

    return {
      generatedAt,
      sinceDays,
      repoIds,
      stats: { mergedPrs, closedIssues, puffinRuns, contributors },
      entries,
      markdown,
    }
  }
}
