import type {
  ApprovalMode,
  ArenaClient,
  ArenaSlot,
  ArenaView,
  BatchCampaignInput,
  CampaignView,
  CiDiagnosisResponse,
  CiFailuresResponse,
  CreateArenaInput,
  CreateRunInput,
  CreateRunResult,
  DurableTopicSlug,
  FleetClient,
  FleetHealthResponse,
  GatewayClient,
  GatewayRuntimeSettings,
  GatewayState,
  GitHubAuthState,
  GitHubClient,
  IssueDetail,
  ModelInput,
  ModelPingResult,
  ModelProbeInput,
  ModelsClient,
  ModelsResponse,
  PluginsClient,
  PluginsSnapshot,
  PluginTestResult,
  RadarClient,
  ReleaseNotesResponse,
  RepoKnowledgeResponse,
  RepoRadar,
  Run,
  SkillView,
  StudioClient,
  WorktreeCleanupResponse,
  WorktreeListResponse,
} from '../types'

type ApiError = { error?: unknown; message?: unknown }

function apiErrorMessage(data: ApiError, fallback: string) {
  if (typeof data.error === 'string' && data.error.trim()) return data.error
  if (typeof data.message === 'string' && data.message.trim()) return data.message
  if (Array.isArray(data.message) && typeof data.message[0] === 'string') return data.message[0]
  return fallback
}

export class RealGateway implements GatewayClient {
  private state: GatewayState = { repos: [], runs: [], allowlist: [], speed: 1, connected: false }
  private readonly listeners = new Set<() => void>()

  private catalogVersion = 0
  private authIdentity?:string

  private async refreshRepos() {
    const version=++this.catalogVersion
    const response=await fetch('/api/state',{cache:'no-store'})
    if (!response.ok) throw Error('无法刷新仓库列表。')
    const {repos,allowlist}:Pick<GatewayState,'repos'|'allowlist'>=await response.json()
    if (version===this.catalogVersion) this.set({...this.state,repos,allowlist})
  }
  readonly github:GitHubClient = {
    start:()=>this.post('/api/github/auth/start',{}),
    status:async()=>{
      const response=await fetch('/api/github/auth/status',{cache:'no-store'})
      if (!response.ok) throw Error('无法读取登录状态。')
      const auth:GitHubAuthState=await response.json()
      const identity=[auth.source,auth.user?.login,auth.pendingFlow?.status].join('/')
      if (identity!==this.authIdentity && (auth.source==='oauth' || this.authIdentity?.startsWith('oauth/'))) {
        await this.refreshRepos()
      }
      this.authIdentity=identity
      return auth
    },
    logout:()=>this.post('/api/github/auth/logout',{}),
    sync:async()=>{
      await this.post('/api/github/repos/sync',{})
      await this.refreshRepos()
    },
  }
  constructor() {
    this.connect()
  }

  private connect() {
    const events = new EventSource('/api/events')
    events.addEventListener('state', (event) => {
      const snapshot = JSON.parse((event as MessageEvent<string>).data) as Pick<GatewayState, 'repos' | 'runs' | 'allowlist' | 'notice'>
      this.catalogVersion++
      this.set({ ...snapshot, speed: this.state.speed, connected: true })
    })
    events.addEventListener('repos',event=>{
      this.catalogVersion++
      this.set({...this.state,...JSON.parse(event.data)})
    })
    events.addEventListener('workflow',()=>window.dispatchEvent(new Event('puffin-workflow')))
    events.addEventListener('run', (event) => {
      const run = JSON.parse((event as MessageEvent<string>).data) as Run
      const runs = this.state.runs.some((item) => item.id === run.id)
        ? this.state.runs.map((item) => (item.id === run.id ? run : item))
        : [run, ...this.state.runs]
      const repos = this.state.repos.map(repo => repo.id === run.repoId && run.baseSha ? {...repo,baseSha:run.baseSha,profile:run.profile ?? (repo.baseSha === run.baseSha ? repo.profile : undefined)} : repo)
      this.set({ ...this.state, runs, repos })
    })
    events.onopen = () => this.set({ ...this.state, connected: true })
    events.onerror = () => {
      this.set({ ...this.state, connected: false })
      // Browsers reconnect after a dropped stream, but close permanently on an HTTP error.
      if (events.readyState === EventSource.CLOSED) {
        events.onerror = null
        window.setTimeout(() => this.connect(), 3000)
      }
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  snapshot = () => this.state

  private set(state: GatewayState) {
    this.state = state
    this.listeners.forEach((listener) => listener())
  }

  private async request<T>(method: 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
    const response = await fetch(path, {
      method,
      headers: { ...(body !== undefined && { 'Content-Type': 'application/json' }), 'X-Puffin-Client': 'web' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
    const data = (await response.json()) as T & ApiError
    if (!response.ok) throw new Error(apiErrorMessage(data, `Gateway 请求失败（${response.status}）。`))
    return data
  }

  private post<T>(path: string, body: unknown): Promise<T> {
    return this.request<T>('POST', path, body)
  }

  readonly radar: RadarClient = {
    summary: async (repoId: string) => {
      const response = await fetch(`/api/github/radar?repo=${encodeURIComponent(repoId)}`, { cache: 'no-store' })
      const data = (await response.json().catch(() => ({}))) as RepoRadar & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取仓库雷达失败（${response.status}）。`))
      return data
    },
    issue: async (repoId: string, num: number) => {
      const response = await fetch(`/api/github/issue?repo=${encodeURIComponent(repoId)}&number=${encodeURIComponent(String(num))}`, { cache: 'no-store' })
      const data = (await response.json().catch(() => ({}))) as IssueDetail & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取 Issue #${num} 详情失败（${response.status}）。`))
      return data
    },
  }

  readonly fleet: FleetClient = {
    health: async () => {
      const response = await fetch('/api/fleet/health', { cache: 'no-store' })
      const data = (await response.json().catch(() => ({}))) as FleetHealthResponse & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取舰队健康状态失败（${response.status}）。`))
      return data
    },
    campaigns: async () => {
      const response = await fetch('/api/fleet/campaigns', { cache: 'no-store' })
      const data = (await response.json().catch(() => [])) as CampaignView[] & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取批量任务记录失败（${response.status}）。`))
      return data
    },
    batch: (input: BatchCampaignInput) => this.post<CampaignView>('/api/fleet/batch', input),
    worktrees: async () => {
      const response = await fetch('/api/fleet/worktrees', { cache: 'no-store' })
      const data = (await response.json().catch(() => ({}))) as WorktreeListResponse & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取本地 Worktree 失败（${response.status}）。`))
      return data
    },
    cleanupWorktrees: (input) => this.post<WorktreeCleanupResponse>('/api/fleet/worktrees/cleanup', input),
  }

  readonly studio: StudioClient = {
    ciFailures: async (repoId: string) => {
      const response = await fetch(`/api/studio/ci-failures?repo=${encodeURIComponent(repoId)}`, { cache: 'no-store' })
      const data = (await response.json().catch(() => ({}))) as CiFailuresResponse & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取 CI 失败列表失败（${response.status}）。`))
      return data
    },
    ciDiagnosis: async (repoId: string, runId: number) => {
      const response = await fetch(
        `/api/studio/ci-diagnosis?repo=${encodeURIComponent(repoId)}&runId=${encodeURIComponent(String(runId))}`,
        { cache: 'no-store' },
      )
      const data = (await response.json().catch(() => ({}))) as CiDiagnosisResponse & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `拉取 CI 诊断日志失败（${response.status}）。`))
      return data
    },
    knowledge: async (repoId: string) => {
      const response = await fetch(`/api/studio/knowledge?repo=${encodeURIComponent(repoId)}`, { cache: 'no-store' })
      const data = (await response.json().catch(() => ({}))) as RepoKnowledgeResponse & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取仓库记忆与技能失败（${response.status}）。`))
      return data
    },
    saveMemory: (input: { repoId: string; topic: DurableTopicSlug; notes: string[] }) =>
      this.request<RepoKnowledgeResponse>('PUT', '/api/studio/memory', input),
    saveSkill: (input: { name: string; description: string; body: string }) =>
      this.request<SkillView>('PUT', '/api/studio/skills', input),
    deleteSkill: (name: string) => this.request<{ ok: true; name: string }>('DELETE', `/api/studio/skills/${encodeURIComponent(name)}`),
    releaseNotes: (input: { repoIds: string[]; sinceDays?: number }) =>
      this.post<ReleaseNotesResponse>('/api/studio/release-notes', input),
  }

  readonly arena: ArenaClient = {
    list: async () => {
      const response = await fetch('/api/arenas', { cache: 'no-store' })
      const data = (await response.json().catch(() => [])) as ArenaView[] & ApiError
      if (!response.ok) throw new Error(apiErrorMessage(data, `读取赛马竞技场失败（${response.status}）。`))
      return data
    },
    create: (input: CreateArenaInput) => this.post<ArenaView>('/api/arenas', input),
    selectWinner: (id: string, winner: ArenaSlot, cancelOther = true) =>
      this.post<ArenaView>(`/api/arenas/${encodeURIComponent(id)}/select`, { winner, cancelOther }),
  }

  readonly models: ModelsClient = {
    list: async () => {
      const response = await fetch('/api/models', { cache: 'no-store' })
      if (!response.ok) throw new Error('无法读取模型列表。')
      return (await response.json()) as ModelsResponse
    },
    create: (input: ModelInput) => this.request<ModelsResponse & { id: string }>('POST', '/api/models', input),
    update: (id: string, input: ModelInput) => this.request<ModelsResponse>('PUT', `/api/models/${encodeURIComponent(id)}`, input),
    remove: (id: string) => this.request<ModelsResponse>('DELETE', `/api/models/${encodeURIComponent(id)}`),
    setDefault: (id?: string) => this.request<ModelsResponse>('POST', '/api/models/default', { id: id ?? null }),
    ping: (id: string) => this.post<ModelPingResult>(`/api/models/${encodeURIComponent(id)}/ping`, {}),
    probe: (input: ModelProbeInput) => this.post<ModelPingResult>('/api/models/probe', input),
  }

  readonly plugins: PluginsClient = {
    list: async (repoId?: string) => {
      const qs = repoId ? `?repo=${encodeURIComponent(repoId)}` : ''
      const response = await fetch(`/api/plugins${qs}`, { cache: 'no-store' })
      if (!response.ok) throw new Error('无法读取插件列表。')
      return (await response.json()) as PluginsSnapshot
    },
    installTemplate: (input) => this.post<PluginsSnapshot>('/api/plugins/install-template', input),
    save: (name, input) => this.request<PluginsSnapshot>('PUT', `/api/plugins/${encodeURIComponent(name)}`, input),
    toggle: (name, input) => this.post<PluginsSnapshot>(`/api/plugins/${encodeURIComponent(name)}/toggle`, input),
    test: (name, input) => this.post<PluginTestResult>(`/api/plugins/${encodeURIComponent(name)}/test`, input ?? {}),
    remove: (name, repo) => {
      const qs = repo ? `?repo=${encodeURIComponent(repo)}` : ''
      return this.request<PluginsSnapshot>('DELETE', `/api/plugins/${encodeURIComponent(name)}${qs}`)
    },
  }

  create = async (input: CreateRunInput): Promise<CreateRunResult> => {
    try {
      const { id } = await this.post<{ id: string }>('/api/runs', {
        ...input,
        base: input.base || undefined,
        modelId: input.modelId || undefined,
        reasoningEffort: input.reasoningEffort || undefined,
        issueNumber: input.issueNumber || undefined,
        testLock: input.testLock || undefined,
        blindReview: input.blindReview || undefined,
        refereeModelId: input.refereeModelId || undefined,
        planWithReferee: input.planWithReferee || undefined,
      })
      return { ok: true, id }
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) }
    }
  }

  decide = async (approvalId: string, approve: boolean) => {
    try {
      await this.post<{ ok: true }>(`/api/approvals/${encodeURIComponent(approvalId)}`, { approve })
    } catch (error) {
      console.error('Gateway 审批失败：', error)
    }
  }

  cancel = async (runId: string) => {
    try {
      await this.post<{ ok: true }>(`/api/runs/${encodeURIComponent(runId)}/cancel`, {})
    } catch (error) {
      console.error('Gateway 取消运行失败：', error)
    }
  }

  followUp = (id: string, input: {approvalMode:ApprovalMode; publish:boolean; note?:string}) =>
    this.post<{id:string}>(`/api/runs/${encodeURIComponent(id)}/follow-up`, input)

  openLocal = (runId: string, target: 'vscode' | 'terminal') =>
    this.post<{ ok: true; target: 'vscode' | 'terminal'; path: string }>(`/api/runs/${encodeURIComponent(runId)}/open`, { target })

  resume = async (runId: string, limits = {}) => {
    await this.post(`/api/runs/${encodeURIComponent(runId)}/resume`, limits)
  }
  getSettings = async (): Promise<GatewayRuntimeSettings> => {
    const response = await fetch('/api/settings', { cache: 'no-store' })
    if (!response.ok) throw new Error('无法读取网关配置状态。')
    return (await response.json()) as GatewayRuntimeSettings
  }

  setSpeed = (_speed: number) => {}
  sweep = () => {}
}
