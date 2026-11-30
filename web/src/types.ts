// 前端视图模型。字段名尽量对齐 Runner 工件：report.json / task_state.json / trace.jsonl。
// 设计依据见 docs/architecture/cloud-platform-v1.md §9、§10。

export type PhaseId = 'profile' | 'plan' | 'execute' | 'verify'

export type RunStatus =
  | 'queued'
  | 'running'
  | 'awaiting_approval'
  | 'delivered' // 已 push 并开草稿 PR
  | 'delivered_local' // 只做了本地 commit
  | 'failed'
  | 'cancelled'

export type ApprovalMode = 'ask' | 'auto' | 'never'
export type ApprovalCategory = 'tool' | 'plan' | 'publish'
export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'timed_out'

export interface RepoProfile {
  languages: string[]
  packageManager: string
  testCommand: string
  testCommandSource: 'configured' | 'inferred'
  docs: string[]
  tree: string[]
}

export interface GitHubDeviceFlow {
  deviceFlowId:string; userCode:string; verificationUri:string; expiresIn:number; interval:number
}
export interface GitHubAuthState {
  configured:boolean; authenticated:boolean; source:'oauth'|'none'; user?:{login:string}; tokenExpiresAt?:number
  pendingFlow?:{status:'pending'|'approved'|'denied'|'expired'|'error'; userCode?:string; verificationUri?:string; expiresAt?:number}
  syncError?:string
}
export interface GitHubClient {
  start():Promise<GitHubDeviceFlow>
  status():Promise<GitHubAuthState>
  logout():Promise<unknown>
  sync():Promise<unknown>
}
export interface Repo {
  source?:'config'|'github_sync'
  private?:boolean
  permissions?:{push:boolean}
  triggerStatus?: {enabled:boolean; label:string; lastPoll?:number; error?:string; lastRun?:string}
  id: string // owner/name
  host: string
  provider?:'github'|'gitlab'
  path?: string
  owner: string
  name: string
  defaultBranch: string
  baseSha: string
  allowlisted: boolean
  fetchedAt: number
  profile?: RepoProfile
}

export interface PhaseState {
  id: PhaseId
  status: 'pending' | 'running' | 'done' | 'blocked' | 'failed' | 'skipped'
  startedAt?: number
  finishedAt?: number
  steps: number
  stepLimit: number
  tokens: number
  tokenLimit: number
}

export interface Subtask {
  kind?:'edit' | 'investigate'
  depends_on?:string[]
  id: string
  title: string
  files: string[]
  acceptance: string
  status: 'pending' | 'running' | 'done'
  changedFiles?: string[]
}

export interface Plan {
  goal: string
  subtasks: Subtask[]
  test_command: string
  docs_to_update: string[]
}

export type ToolName = 'load_skill' | 'list_files' | 'read_file' | 'search' | 'patch_file' | 'write_file' | 'run_shell'

export interface Step {
  id: string
  phase: PhaseId
  at: number
  kind: 'tool' | 'model' | 'system'
  tool?: ToolName
  title: string
  detail?: string
  output?: string
  status: 'ok' | 'error' | 'blocked' | 'running'
  durationMs?: number
  tokens?: number
  subtaskId?: string
}

export interface Approval {
  id: string
  runId: string
  category: ApprovalCategory
  title: string
  detail: string
  requestedAt: number
  timeoutSec: number
  status: ApprovalStatus
  decidedAt?: number
}

export type DiffLine = { kind: ' ' | '+' | '-'; text: string; old?: number; new?: number }
export interface Hunk {
  header: string
  lines: DiffLine[]
}
export interface ChangedFile {
  path: string
  status: 'A' | 'M' | 'D'
  additions: number
  deletions: number
  isTest: boolean
  isDoc: boolean
  hunks: Hunk[]
}

export interface ChangeSummary {
  provider?:'github'|'gitlab'
  base_sha: string
  head_sha?: string
  branch: string
  worktree_path: string
  changed_files: ChangedFile[]
  commit_message?: string
  remote?: string
  pr_url?: string
  pr_number?: number
  pushed_at?: number
}

export interface VerifyRound {
  purpose?: 'initial' | 'fix' | 'sync'
  countsKnown?: boolean
  n: number // 0 = 首次运行，1..max = 修复轮
  exitCode: number
  durationMs: number
  passed: number
  failed: number
  failing: string[]
  outputTail: string
}

export interface Verification {
  baseline?: { countsKnown: boolean; exitCode: number }
  reason?: string
  test_command: string
  status: 'pending' | 'running' | 'passed' | 'failed'
  maxFixRounds: number
  rounds: VerifyRound[]
  testsBefore: number
  testsAfter?: number
  suspicious: boolean
  suspiciousReason?: string
}

export type SyncValue = 'added' | 'updated' | 'unchanged_with_reason' | 'missing'
export interface SyncCheck {
  tests: SyncValue
  docs: SyncValue
  testsReason?: string
  docsReason?: string
  rounds: number
}

export interface Delivery {
  kind: 'pr' | 'pr_update' | 'local'
  reason?: string
  manualCommands?: string[]
}

export interface TeamChild {
  runId:string; subtaskId:string; kind:string; status:string; steps:number; tokens:number
  changedFiles:string[]; head?:string; merged:boolean; conflictFiles?:string[]
}
export interface Run {
  provider?:'github'|'gitlab'
  workflow?:{id:string;name:string;node:string}
  skills?: {available:{name:string; source:string}[]; loaded:string[]; preloaded:string[]}
  team?:{enabled:boolean; reason?:string; size?:number; batches?:string[][]; children?:TeamChild[]; findings?:string[]}
  parentId?:string
  subtaskId?:string
  trigger?: {kind:'label'|'issue_comment'|'pr_comment'; issue:number; author:string; url:string}
  issueNumber?: number
  followUpOf?: string
  round?: number
  prNumber?: number
  rounds?: {runId:string; round:number; status:string; head?:string; commentUrl?:string}[]
  prBody?: string
  phased?: boolean
  profile?: RepoProfile
  id: string
  repoId: string
  base: string
  baseSha: string
  task: string
  status: RunStatus
  approvalMode: ApprovalMode
  publish: boolean
  createdAt: number
  finishedAt?: number
  sandbox: 'none' | 'docker'
  phases: PhaseState[]
  plan?: Plan
  steps: Step[]
  approvals: Approval[]
  changes?: ChangeSummary
  verification?: Verification
  syncCheck?: SyncCheck
  finalAnswer?: string
  delivery?: Delivery
  resumeBudget?: {steps:number; tokens:number; stepLimit:number; tokenLimit:number}
  checkpoint?: { phase: PhaseId; at: number }
}

export interface GatewayState {
  notice?: string
  repos: Repo[]
  runs: Run[]
  allowlist: string[]
  speed: number
  connected: boolean
}

export type ModelProvider = 'openai' | 'anthropic' | 'deepseek' | 'ollama'
export type DeepSeekProtocol = 'messages' | 'responses'

export interface ModelProfile {
  id: string
  name: string
  provider: ModelProvider
  model: string
  baseUrl: string
  protocol?: DeepSeekProtocol
  hasApiKey: boolean
  apiKeyHint?: string
  isDefault: boolean
  updatedAt: number
}

export interface ModelInput {
  name: string
  provider: ModelProvider
  model: string
  baseUrl: string
  protocol?: DeepSeekProtocol
  apiKey?: string
  clearApiKey?: boolean
  setDefault?: boolean
}

export interface ModelsResponse {
  defaultModelId?: string
  models: ModelProfile[]
}

export interface ModelsClient {
  list: () => Promise<ModelsResponse>
  create: (input: ModelInput) => Promise<ModelsResponse & { id: string }>
  update: (id: string, input: ModelInput) => Promise<ModelsResponse>
  remove: (id: string) => Promise<ModelsResponse>
  setDefault: (id?: string) => Promise<ModelsResponse>
}

export interface RadarLabel {
  name: string
  color?: string
}

export interface RadarLinkedRun {
  id: string
  status: RunStatus | string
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
  puffinStatus?: RunStatus | string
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

export interface RadarClient {
  summary: (repoId: string) => Promise<RepoRadar>
  issue: (repoId: string, num: number) => Promise<IssueDetail>
}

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

export interface BatchCampaignInput {
  title?: string
  repoIds: string[]
  task: string
  approvalMode: ApprovalMode
  publish: boolean
  modelId?: string
}

export interface CampaignItemView {
  repoId: string
  runId?: string
  error?: string
  status?: string
  prNumber?: number
  prUrl?: string
  pendingApprovals?: number
  finishedAt?: number
}

export interface CampaignView {
  id: string
  title: string
  task: string
  approvalMode: ApprovalMode
  publish: boolean
  modelId?: string
  createdAt: number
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

export interface FleetClient {
  health: () => Promise<FleetHealthResponse>
  campaigns: () => Promise<CampaignView[]>
  batch: (input: BatchCampaignInput) => Promise<CampaignView>
  worktrees: () => Promise<WorktreeListResponse>
  cleanupWorktrees: (input: { ids?: string[]; mode?: 'reclaimable' }) => Promise<WorktreeCleanupResponse>
}

export type DurableTopicSlug = 'project-conventions' | 'key-decisions' | 'dependency-facts' | 'user-preferences'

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

export interface StudioClient {
  ciFailures: (repoId: string) => Promise<CiFailuresResponse>
  ciDiagnosis: (repoId: string, runId: number) => Promise<CiDiagnosisResponse>
  knowledge: (repoId: string) => Promise<RepoKnowledgeResponse>
  saveMemory: (input: { repoId: string; topic: DurableTopicSlug; notes: string[] }) => Promise<RepoKnowledgeResponse>
  saveSkill: (input: { name: string; description: string; body: string }) => Promise<SkillView>
  deleteSkill: (name: string) => Promise<{ ok: true; name: string }>
  releaseNotes: (input: { repoIds: string[]; sinceDays?: number }) => Promise<ReleaseNotesResponse>
}

export interface CreateRunInput {
  repoId: string
  base: string
  task: string
  approvalMode: ApprovalMode
  publish: boolean
  modelId?: string
  issueNumber?: number
}

export type CreateRunResult = { ok: true; id: string } | { ok: false; error: string }

export interface GatewayRuntimeSettings {
  requireSandbox: boolean
  sessionPersistence: 'disk' | 'memory'
  sessionPersistenceMode?: 'sandbox' | 'host_opt_in' | 'memory'
  provider: string
  model?: string
  modelName?: string
  baseUrl?: string
  modelCount?: number
  allowlist: string[]
  githubConfigured: boolean
  gitlabConfigured: boolean
  repoSummary: { total: number; local: number; github: number; gitlab: number; synced: number }
  notice?: string
}

export interface PluginCommandSummary {
  name: string
  description: string
  plugin: string
  template: string
}

export interface PluginItem {
  name: string
  version: string
  description: string
  author: string
  entry: string
  tags: string[]
  config: Record<string, unknown>
  source: 'user' | 'repo'
  directory: string
  loaded: boolean
  enabled: boolean
  trusted: boolean
  error: string
  tools: string[]
  hooks: string[]
  commands: string[]
  manifestJson: string
  code: string
}

export interface PluginTemplateItem {
  id: string
  name: string
  version: string
  description: string
  author: string
  tags: string[]
  installed: boolean
  manifestJson: string
  code: string
}

export interface PluginsSnapshot {
  homeDir: string
  repoId?: string
  plugins: PluginItem[]
  commands: PluginCommandSummary[]
  templates: PluginTemplateItem[]
  notices: { plugin?: string; source?: string; event?: string; reason: string }[]
}

export interface PluginTestResult {
  name: string
  ok: boolean
  loaded: boolean
  tools: string[]
  hooks: string[]
  commands: PluginCommandSummary[]
  error: string
  notices: { plugin?: string; source?: string; event?: string; reason: string }[]
}

export interface PluginsClient {
  list: (repoId?: string) => Promise<PluginsSnapshot>
  installTemplate: (input: { template: string; name?: string; repo?: string }) => Promise<PluginsSnapshot>
  save: (name: string, input: { manifestJson?: string; description?: string; code: string; repo?: string }) => Promise<PluginsSnapshot>
  toggle: (name: string, input: { enabled?: boolean; trust?: boolean; repo?: string }) => Promise<PluginsSnapshot>
  test: (name: string, input?: { repo?: string; allowRepo?: boolean }) => Promise<PluginTestResult>
  remove: (name: string, repo?: string) => Promise<PluginsSnapshot>
}

export interface GatewayClient {
  github?:GitHubClient
  radar?: RadarClient
  fleet?: FleetClient
  studio?: StudioClient
  models?: ModelsClient
  plugins?: PluginsClient
  getSettings?: () => Promise<GatewayRuntimeSettings>
  subscribe: (listener: () => void) => () => void
  snapshot: () => GatewayState
  create: (input: CreateRunInput) => Promise<CreateRunResult>
  decide: (approvalId: string, approve: boolean) => void | Promise<void>
  cancel: (runId: string) => void | Promise<void>
  followUp?: (id: string, input: {approvalMode:ApprovalMode; publish:boolean; note?:string}) => Promise<{id:string}>
  openLocal?: (runId: string, target: 'vscode' | 'terminal') => Promise<{ ok: true; target: 'vscode' | 'terminal'; path: string }>
  resume: (runId: string, limits?: {maxRunSteps?:number; maxRunTokens?:number}) => void | Promise<void>
  setSpeed: (speed: number) => void
  sweep: () => void
}
