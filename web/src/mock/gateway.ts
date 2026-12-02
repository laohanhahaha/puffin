import { createMockPluginsClient } from './plugins'
import type {
  ApprovalMode,
  ArenaClient,
  ArenaContestantView,
  ArenaSlot,
  ArenaView,
  BatchCampaignInput,
  CampaignView,
  CiDiagnosisResponse,
  CiFailuresResponse,
  CiStatus,
  CreateArenaInput,
  CreateRunInput,
  CreateRunResult,
  DurableTopicSlug,
  FleetClient,
  FleetHealthResponse,
  GatewayClient,
  GatewayRuntimeSettings,
  GatewayState,
  IssueDetail,
  ModelInput,
  ModelPingResult,
  ModelProbeInput,
  ModelProfile,
  ModelsClient,
  PhaseId,
  RadarClient,
  RadarIssue,
  RadarPull,
  ReleaseEntry,
  ReleaseNotesResponse,
  RepoKnowledgeResponse,
  RepoRadar,
  Run,
  SkillView,
  StudioClient,
  WorktreeCleanupResponse,
  WorktreeItem,
  WorktreeListResponse,
} from '../types'
import type { Beat } from './beats'
import { applyBeat, approvalDecision, closeRejected, ctxFor, newRun, openApproval } from './engine'
import { teamReplay } from './team'
import { ledgerScenario } from './ledger'
import { consoleScenario, edgeScenario } from './others'
import { ALLOWLIST, seedRepos } from './repos'

// 内存里的假 Gateway。接口形状对应 §4 的 run / approval 模块，接真实后端时换掉这个文件即可。
const scenarioFor = (repoId: string) =>
  repoId.endsWith('console-web') ? consoleScenario : repoId.endsWith('edge-proxy') ? edgeScenario : ledgerScenario

function runId(at: number) {
  const d = new Date(at)
  const p = (n: number) => String(n).padStart(2, '0')
  const hex = Math.floor(Math.random() * 0xffffff).toString(16).padStart(6, '0')
  return `run_${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}-${hex}`
}

export function allowed(repoId: string, allowlist: string[]) {
  return allowlist.some((rule) => rule === repoId || (rule.endsWith('/*') && repoId.startsWith(rule.slice(0, -1))))
}

export class MockGateway implements GatewayClient {
  state: GatewayState = { repos: seedRepos, runs: [], allowlist: ALLOWLIST, speed: 1, connected: true }
  private listeners = new Set<() => void>()
  // inflight：有一步正在执行；waiting：停在某个审批上。取消时据此决定续跑从哪一拍重来。
  private queues = new Map<string, { beats: Beat[]; i: number; timer?: number; waiting?: string; inflight?: boolean }>()

  constructor() {
    window.setInterval(this.sweep, 1000)
    const now = Date.now()
    this.state.runs = teamReplay(seedRepos[0], now - 4 * 3600_000)
    this.replay(
      { repoId: 'lumen-labs/edge-proxy', base: 'develop', task: '修复系统时钟回拨时限流器拒绝所有请求的问题', approvalMode: 'ask', publish: false },
      now - 3 * 3600_000,
    )
    this.replay(
      { repoId: 'lumen-labs/console-web', base: 'main', task: '发票表格不要显示已归档的发票，空状态加一个新建发票的入口', approvalMode: 'ask', publish: false },
      now - 40 * 60_000,
    )
    void this.create({
      repoId: 'lumen-labs/ledger-api',
      base: 'main',
      task: '把 GET /v1/invoices 从页码分页改成游标分页。旧的 page 参数保留一个版本，标记弃用，并更新 API 文档。',
      approvalMode: 'ask',
      publish: true,
    })
  }

  subscribe = (fn: () => void) => {
    this.listeners.add(fn)
    return () => this.listeners.delete(fn)
  }
  snapshot = () => this.state

  private mockModels: ModelProfile[] = [
    {
      id: 'mdl_demo_ds',
      providerId: 'deepseek-official',
      name: 'DeepSeek 官方',
      provider: 'deepseek',
      protocol: 'messages',
      effortPreset: 'off-low-high',
      defaultEffort: 'medium',
      model: 'deepseek-v4-pro',
      baseUrl: 'https://api.deepseek.com/anthropic',
      hasApiKey: true,
      apiKeyHint: '****demo',
      isDefault: true,
      updatedAt: Date.now() - 3600_000,
    },
    {
      id: 'mdl_demo_oai',
      providerId: 'openai-relay',
      name: 'OpenAI 中转',
      provider: 'openai',
      protocol: 'responses',
      effortPreset: 'low-xhigh',
      defaultEffort: 'high',
      model: 'gpt-5.4',
      baseUrl: 'https://relay.example.invalid/v1',
      hasApiKey: true,
      apiKeyHint: '****oai1',
      isDefault: false,
      updatedAt: Date.now() - 2400_000,
    },
    {
      id: 'mdl_demo_relay',
      providerId: 'claude-relay',
      name: '中转 Claude',
      provider: 'anthropic',
      protocol: 'messages',
      effortPreset: 'off-xhigh',
      defaultEffort: 'medium',
      model: 'claude-sonnet-4-6',
      baseUrl: 'https://relay.example.invalid/v1',
      hasApiKey: true,
      apiKeyHint: '****mock',
      isDefault: false,
      updatedAt: Date.now() - 1800_000,
    },
  ]

  private modelsResponse() {
    const def = this.mockModels.find((m) => m.isDefault)
    return { ...(def && { defaultModelId: def.id }), models: this.mockModels.map((m) => ({ ...m })) }
  }

  readonly models: ModelsClient = {
    list: async () => this.modelsResponse(),
    create: async (input: ModelInput) => {
      const id = `mdl_${Math.random().toString(16).slice(2, 10)}`
      if (input.setDefault) this.mockModels = this.mockModels.map((m) => ({ ...m, isDefault: false }))
      const key = input.provider === 'ollama' ? '' : (input.apiKey?.trim() ?? '')
      this.mockModels = [
        ...this.mockModels,
        {
          id,
          ...(input.providerId?.trim() && { providerId: input.providerId.trim().toLowerCase() }),
          name: input.name.trim(),
          provider: input.provider,
          model: input.model.trim(),
          baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
          ...(input.protocol && { protocol: input.protocol }),
          ...(input.effortPreset && { effortPreset: input.effortPreset }),
          ...(input.defaultEffort && { defaultEffort: input.defaultEffort }),
          hasApiKey: Boolean(key),
          ...(key && { apiKeyHint: key.length <= 8 ? '****' : `****${key.slice(-4)}` }),
          isDefault: Boolean(input.setDefault),
          updatedAt: Date.now(),
        },
      ]
      return { id, ...this.modelsResponse() }
    },
    update: async (id: string, input: ModelInput) => {
      if (input.setDefault) this.mockModels = this.mockModels.map((m) => ({ ...m, isDefault: false }))
      this.mockModels = this.mockModels.map((m) => {
        if (m.id !== id) return m
        const key = input.provider === 'ollama' ? '' : (input.apiKey?.trim() ?? '')
        const hasApiKey = input.provider === 'ollama' ? false : input.clearApiKey ? false : key ? true : m.hasApiKey
        const apiKeyHint = !hasApiKey ? undefined : key ? (key.length <= 8 ? '****' : `****${key.slice(-4)}`) : m.apiKeyHint
        return {
          ...m,
          providerId: input.providerId?.trim() ? input.providerId.trim().toLowerCase() : undefined,
          name: input.name.trim(),
          provider: input.provider,
          model: input.model.trim(),
          baseUrl: input.baseUrl.trim().replace(/\/+$/, ''),
          protocol: input.protocol,
          effortPreset: input.effortPreset,
          defaultEffort: input.defaultEffort,
          hasApiKey,
          apiKeyHint,
          isDefault: input.setDefault ? true : m.isDefault,
          updatedAt: Date.now(),
        }
      })
      return this.modelsResponse()
    },
    remove: async (id: string) => {
      this.mockModels = this.mockModels.filter((m) => m.id !== id)
      return this.modelsResponse()
    },
    setDefault: async (id?: string) => {
      this.mockModels = this.mockModels.map((m) => ({ ...m, isDefault: Boolean(id && m.id === id) }))
      return this.modelsResponse()
    },
    ping: async (id: string): Promise<ModelPingResult> => {
      const m = this.mockModels.find((x) => x.id === id)
      if (!m) throw new Error('找不到模型配置。')
      return this.models.probe!({ id: m.id, provider: m.provider, protocol: m.protocol, baseUrl: m.baseUrl })
    },
    probe: async (input: ModelProbeInput): Promise<ModelPingResult> => {
      const base = input.baseUrl.trim().replace(/\/+$/, '')
      const endpoint = input.provider === 'ollama' ? `${base}/api/tags` : `${base.endsWith('/v1') ? base : `${base}/v1`}/models`
      if (/fail|invalid-err|bad|offline/i.test(base)) {
        return {
          ...(input.id && { id: input.id }),
          ok: false,
          status: 401,
          latencyMs: 284,
          endpoint,
          message: '鉴权失败（HTTP 401）',
          errorLog: `Request: GET ${endpoint}\nStatus: HTTP 401 Unauthorized (284ms)\n\nResponse Body:\n{"error":{"message":"Invalid API key provided.","type":"invalid_request_error"}}`,
        }
      }
      const latencyMs = input.provider === 'ollama' ? 18 : input.provider === 'deepseek' ? 126 : 168
      const discovered =
        input.provider === 'ollama'
          ? ['qwen3.5:4b', 'qwen3.5:14b', 'deepseek-r1:8b']
          : input.provider === 'anthropic'
            ? ['claude-sonnet-4-6', 'claude-opus-4-6', 'claude-haiku-4-5']
            : input.provider === 'deepseek'
              ? ['deepseek-v4-pro', 'deepseek-v4.1-flash', 'deepseek-reasoner']
              : ['gpt-5.4', 'gpt-5.4-mini', 'o4-mini', 'claude-sonnet-4-6']
      return {
        ...(input.id && { id: input.id }),
        ok: true,
        status: 200,
        latencyMs,
        endpoint,
        message: `连接正常 · 发现 ${discovered.length} 个模型`,
        models: discovered,
      }
    },
  }

  private mockArenas: Array<{
    id: string
    title: string
    repoId: string
    base?: string
    task: string
    approvalMode: ApprovalMode
    testLock?: CreateArenaInput['testLock']
    createdAt: number
    winnerSlot?: ArenaSlot
    decidedAt?: number
    slots: [
      { slot: 'A'; label: string; modelId?: string; modelName?: string; strategy?: string; runId?: string },
      { slot: 'B'; label: string; modelId?: string; modelName?: string; strategy?: string; runId?: string },
    ]
  }> = []

  private hydrateMockArena(rec: (typeof this.mockArenas)[number]): ArenaView {
    const mapSlot = (s: (typeof rec.slots)[number]): ArenaContestantView => {
      const run = s.runId ? this.state.runs.find((r) => r.id === s.runId) : undefined
      const files = run?.changes?.changed_files ?? []
      return {
        slot: s.slot,
        label: s.label,
        modelId: s.modelId,
        modelName: s.modelName,
        strategy: s.strategy,
        runId: s.runId,
        status: run?.status,
        verifyStatus: run?.verification?.status,
        testLockVerdict: run?.verification?.test_lock?.verdict,
        blindVerdict: run?.verification?.blind_review?.verdict,
        filesChanged: files.length,
        additions: files.reduce((n, f) => n + f.additions, 0),
        deletions: files.reduce((n, f) => n + f.deletions, 0),
        totalSteps: run ? run.phases.reduce((n, p) => n + p.steps, 0) : 0,
        totalTokens: run ? run.phases.reduce((n, p) => n + p.tokens, 0) : 0,
        durationMs: run ? Math.max(0, (run.finishedAt ?? Date.now()) - run.createdAt) : undefined,
        branch: run?.changes?.branch,
        worktreePath: run?.changes?.worktree_path,
        prNumber: run?.changes?.pr_number,
        prUrl: run?.changes?.pr_url,
        pendingApprovals: run ? run.approvals.filter((a) => a.status === 'pending').length : 0,
      }
    }
    return {
      id: rec.id,
      title: rec.title,
      repoId: rec.repoId,
      base: rec.base,
      task: rec.task,
      approvalMode: rec.approvalMode,
      testLock: rec.testLock,
      createdAt: rec.createdAt,
      winnerSlot: rec.winnerSlot,
      decidedAt: rec.decidedAt,
      contestants: [mapSlot(rec.slots[0]), mapSlot(rec.slots[1])],
    }
  }

  readonly arena: ArenaClient = {
    list: async () => this.mockArenas.map((a) => this.hydrateMockArena(a)),
    create: async (input: CreateArenaInput) => {
      const modelNameFor = (id?: string) => (id ? this.mockModels.find((m) => m.id === id)?.name ?? id : '默认模型')
      const [resA, resB] = await Promise.all([
        this.create({
          repoId: input.repoId,
          base: input.base ?? 'main',
          task: input.slotA.strategy ? `${input.task}\n\n【实施策略约束】\n${input.slotA.strategy}` : input.task,
          approvalMode: input.approvalMode,
          publish: false,
          modelId: input.slotA.modelId,
          testLock: input.testLock,
        }),
        this.create({
          repoId: input.repoId,
          base: input.base ?? 'main',
          task: input.slotB.strategy ? `${input.task}\n\n【实施策略约束】\n${input.slotB.strategy}` : input.task,
          approvalMode: input.approvalMode,
          publish: false,
          modelId: input.slotB.modelId,
          testLock: input.testLock,
        }),
      ])
      const rec: (typeof this.mockArenas)[number] = {
        id: `arn_${Math.random().toString(16).slice(2, 10)}`,
        title: input.title?.trim() || input.task.slice(0, 64),
        repoId: input.repoId,
        base: input.base,
        task: input.task,
        approvalMode: input.approvalMode,
        testLock: input.testLock,
        createdAt: Date.now(),
        slots: [
          {
            slot: 'A',
            label: input.slotA.label || '方案 A',
            modelId: input.slotA.modelId,
            modelName: modelNameFor(input.slotA.modelId),
            strategy: input.slotA.strategy,
            runId: resA.ok ? resA.id : undefined,
          },
          {
            slot: 'B',
            label: input.slotB.label || '方案 B',
            modelId: input.slotB.modelId,
            modelName: modelNameFor(input.slotB.modelId),
            strategy: input.slotB.strategy,
            runId: resB.ok ? resB.id : undefined,
          },
        ],
      }
      this.mockArenas = [rec, ...this.mockArenas]
      return this.hydrateMockArena(rec)
    },
    selectWinner: async (id: string, winner: ArenaSlot, cancelOther = true) => {
      const rec = this.mockArenas.find((a) => a.id === id)
      if (!rec) throw new Error('找不到赛马记录。')
      rec.winnerSlot = winner
      rec.decidedAt = Date.now()
      if (cancelOther) {
        const loser = rec.slots.find((s) => s.slot !== winner)
        if (loser?.runId) this.cancel(loser.runId)
      }
      return this.hydrateMockArena(rec)
    },
  }

  getSettings = async (): Promise<GatewayRuntimeSettings> => {
    const active = this.mockModels.find((m) => m.isDefault)
    return {
      requireSandbox: false,
      sessionPersistence: 'memory',
      provider: active?.provider ?? 'mock-script',
      model: active?.model ?? '演示剧本',
      ...(active && { modelName: active.name, baseUrl: active.baseUrl }),
      modelCount: this.mockModels.length,
      allowlist: this.state.allowlist,
      githubConfigured: false,
      gitlabConfigured: false,
      repoSummary: {
        total: this.state.repos.length,
        local: this.state.repos.filter((r) => r.host === 'local').length,
        github: this.state.repos.filter((r) => r.host !== 'local' && r.provider !== 'gitlab').length,
        gitlab: this.state.repos.filter((r) => r.provider === 'gitlab').length,
        synced: 0,
      },
      notice: '演示模式：所有数据均来自浏览器内预置剧本，未连接 Gateway。',
    }
  }

  private mockIssuesFor(repoId: string): Array<Omit<RadarIssue, 'linkedRun'> & { body: string; thread: { author: string; body: string; updatedAt: number }[] }> {
    const now = Date.now()
    if (repoId === 'lumen-labs/console-web') {
      return [
        {
          number: 84,
          title: '发票列表筛选条件在切换状态后未重置分页游标',
          bodyExcerpt: '当用户从第 2 页切换「已归档 / 全部」筛选时，请求仍携带上一页的 cursor，导致空列表闪烁。',
          body: '当用户从第 2 页切换「已归档 / 全部」筛选时，请求仍携带上一页的 `cursor`，导致空列表闪烁。\n\n期望：每次变更筛选条件时重置游标并保留空状态下的新建入口。',
          author: 'lin-ux',
          labels: [{ name: 'bug' }, { name: 'ui' }],
          comments: 2,
          updatedAt: now - 35 * 60_000,
          url: `https://github.com/${repoId}/issues/84`,
          thread: [
            { author: 'lin-ux', body: '复现路径：打开 /invoices -> 点下一页 -> 切换到「待支付」。', updatedAt: now - 50 * 60_000 },
            { author: 'chen-fe', body: '顺便补一个组件测试防止后续回归。', updatedAt: now - 35 * 60_000 },
          ],
        },
        {
          number: 79,
          title: '支持导出当前筛选结果为 CSV 报表',
          bodyExcerpt: '财务同事希望在控制台直接导出当前日期范围内的发票 CSV，文件名带上日期区间。',
          body: '财务同事希望在控制台直接导出当前日期范围内的发票 CSV，文件名带上日期区间，避免手工拼接。',
          author: 'finance-ops',
          labels: [{ name: 'enhancement' }],
          comments: 1,
          updatedAt: now - 5 * 3600_000,
          url: `https://github.com/${repoId}/issues/79`,
          thread: [{ author: 'chen-fe', body: '注意对包含逗号的备注字段做 RFC 4180 转义。', updatedAt: now - 4 * 3600_000 }],
        },
      ]
    }
    if (repoId === 'lumen-labs/edge-proxy') {
      return [
        {
          number: 51,
          title: '热重载路由表时偶发丢失上游健康检查状态',
          bodyExcerpt: 'SIGHUP 重载路由配置后，已有节点的健康状态被重置为 unknown，引发短暂 502 抖动。',
          body: 'SIGHUP 重载路由配置后，已有节点的健康状态被重置为 `unknown`，引发短暂 502 抖动。\n\n建议保留同地址上游的现有探活状态，并补充并发重载单测。',
          author: 'sre-oncall',
          labels: [{ name: 'bug' }, { name: 'reliability' }],
          comments: 1,
          updatedAt: now - 90 * 60_000,
          url: `https://github.com/${repoId}/issues/51`,
          thread: [{ author: 'net-eng', body: '可以按 upstream addr 作为 key 复用健康状态快照。', updatedAt: now - 75 * 60_000 }],
        },
      ]
    }
    return [
      {
        number: 214,
        title: '为 GET /v1/invoices 补充按日期范围过滤参数',
        bodyExcerpt: '对账任务需要按 created_from / created_to 查询账单，同时兼容现有游标分页参数与旧版 page 弃用头。',
        body: '对账任务需要按 `created_from` / `created_to` 查询账单，同时兼容现有游标分页参数与旧版 `page` 弃用头。\n\n验收标准：\n1. 非法 ISO 日期返回 400 并附带清晰错误字段。\n2. 补充单元测试与 OpenAPI 文档说明。',
        author: 'billing-core',
        labels: [{ name: 'feature' }, { name: 'api' }],
        comments: 2,
        updatedAt: now - 22 * 60_000,
        url: `https://github.com/${repoId}/issues/214`,
        thread: [
          { author: 'billing-core', body: '时间区间建议采用左闭右开 `[from, to)`，避免跨日重复统计。', updatedAt: now - 40 * 60_000 },
          { author: 'api-review', body: '请在 `docs/api/invoices.md` 里补充查询参数示例。', updatedAt: now - 22 * 60_000 },
        ],
      },
      {
        number: 209,
        title: '批量核销接口遇到幂等键冲突时返回 409 而非 500',
        bodyExcerpt: '并发重复提交相同 Idempotency-Key 时目前触发了未捕获的唯一索引异常。',
        body: '并发重复提交相同 `Idempotency-Key` 时目前触发了未捕获的唯一索引异常，导致客户端误判为服务端故障并持续重试。\n\n期望捕获冲突后返回 `409 Conflict` 并附带原请求 ID。',
        author: 'payments-qa',
        labels: [{ name: 'bug' }, { name: 'priority:high' }],
        comments: 1,
        updatedAt: now - 3 * 3600_000,
        url: `https://github.com/${repoId}/issues/209`,
        thread: [{ author: 'payments-qa', body: '已有最小复现脚本放在 `tests/test_idempotency.py`。', updatedAt: now - 2 * 3600_000 }],
      },
      {
        number: 198,
        title: '更新 README 中过时的本地测试环境变量说明',
        bodyExcerpt: '文档里仍写着已废弃的 LEDGER_TEST_DSN，新成员按文档跑 pytest 会直接失败。',
        body: '文档里仍写着已废弃的 `LEDGER_TEST_DSN`，新成员按文档跑 `pytest` 会直接失败，请同步改为 `DATABASE_URL` 并补充 SQLite 快速模式。',
        author: 'devex',
        labels: [{ name: 'docs' }],
        comments: 0,
        updatedAt: now - 19 * 3600_000,
        url: `https://github.com/${repoId}/issues/198`,
        thread: [],
      },
    ]
  }

  readonly radar: RadarClient = {
    summary: async (repoId: string): Promise<RepoRadar> => {
      const repo = this.state.repos.find((r) => r.id === repoId)
      const fetchedAt = Date.now()
      if (!repo) throw new Error(`没有找到仓库 ${repoId}。`)
      if (repo.host === 'local' || repo.provider === 'gitlab') {
        return { repoId, supported: false, reason: '雷达视图目前仅支持 GitHub 仓库。', fetchedAt, issues: [], pulls: [] }
      }
      const repoRuns = this.state.runs.filter((r) => !r.parentId && r.repoId === repoId)
      const issues: RadarIssue[] = this.mockIssuesFor(repoId).map(({ body: _b, thread: _t, ...item }) => {
        const match = repoRuns.find((r) => (r.issueNumber ?? r.trigger?.issue) === item.number)
        return {
          ...item,
          ...(match && {
            linkedRun: {
              id: match.id,
              status: match.status,
              ...(match.changes?.pr_number && { prNumber: match.changes.pr_number }),
              ...(match.changes?.pr_url && { prUrl: match.changes.pr_url }),
            },
          }),
        }
      })

      const pulls: RadarPull[] = []
      const seenPr = new Set<number>()
      for (const run of repoRuns) {
        const prNum = run.changes?.pr_number
        if (!prNum || run.followUpOf || seenPr.has(prNum)) continue
        seenPr.add(prNum)
        pulls.push({
          number: prNum,
          title: run.task.slice(0, 72),
          draft: true,
          headRef: run.changes?.branch ?? `puffin/${run.id}`,
          baseRef: run.base,
          author: 'puffin[bot]',
          updatedAt: run.finishedAt ?? run.createdAt,
          url: run.changes?.pr_url ?? `https://github.com/${repoId}/pull/${prNum}`,
          puffinRunId: run.id,
          puffinStatus: run.status,
          canFollowUp: run.status === 'delivered',
          roundsCount: run.rounds?.length ?? 0,
        })
      }
      if (!seenPr.has(312) && repoId === 'lumen-labs/ledger-api') {
        pulls.push({
          number: 312,
          title: 'chore(deps): 升级 pydantic 至 2.10 并修复弃用告警',
          draft: false,
          headRef: 'chore/pydantic-2.10',
          baseRef: repo.defaultBranch,
          author: 'lin-backend',
          updatedAt: fetchedAt - 2 * 3600_000,
          url: `https://github.com/${repoId}/pull/312`,
          canFollowUp: false,
          roundsCount: 0,
        })
      }
      if (!seenPr.has(91) && repoId === 'lumen-labs/console-web') {
        pulls.push({
          number: 91,
          title: 'feat(invoices): 表格空状态支持快捷创建发票',
          draft: true,
          headRef: 'feat/empty-state-cta',
          baseRef: repo.defaultBranch,
          author: 'chen-fe',
          updatedAt: fetchedAt - 45 * 60_000,
          url: `https://github.com/${repoId}/pull/91`,
          canFollowUp: false,
          roundsCount: 0,
        })
      }
      return { repoId, supported: true, fetchedAt, issues, pulls }
    },
    issue: async (repoId: string, num: number): Promise<IssueDetail> => {
      const found = this.mockIssuesFor(repoId).find((item) => item.number === num)
      if (!found) throw new Error(`未找到 Issue #${num}。`)
      const lines = [`处理 GitHub Issue #${found.number}：${found.title}`, '', 'Issue 描述：', found.body]
      if (found.thread.length > 0) {
        lines.push('', '相关讨论摘要：')
        for (const c of found.thread) lines.push(`- @${c.author}：${c.body}`)
      }
      lines.push('', '请先分析根因与影响范围，实施修改并补充或更新必要测试与文档，确认验证通过。')
      return {
        repoId,
        number: found.number,
        title: found.title,
        body: found.body,
        author: found.author,
        labels: found.labels,
        url: found.url,
        comments: found.thread,
        suggestedTask: lines.join('\n'),
      }
    },
  }

  private mockCampaigns: CampaignView[] = []
  private removedWorktrees = new Set<string>()
  private mockOrphanWorktrees: WorktreeItem[] = [
    {
      id: 'run_20261124-142010-9a1b2c',
      path: '~/.puffin/worktrees/run_20261124-142010-9a1b2c',
      sizeBytes: 38 * 1024 * 1024,
      files: 412,
      updatedAt: Date.now() - 4 * 86_400_000,
      repoId: 'lumen-labs/ledger-api',
      branch: 'puffin/run_20261124-142010-9a1b2c',
      task: '旧版账单导出接口清理（已合并残留工作区）',
      runStatus: 'delivered',
      active: false,
      hasCheckpoint: false,
      archived: true,
      orphan: true,
      reclaimable: true,
    },
    {
      id: 'run_20261122-091244-7f3e11',
      path: '~/.puffin/worktrees/run_20261122-091244-7f3e11',
      sizeBytes: 64 * 1024 * 1024,
      files: 1284,
      updatedAt: Date.now() - 6 * 86_400_000,
      repoId: 'lumen-labs/console-web',
      branch: 'puffin/run_20261122-091244-7f3e11',
      task: '前端表格虚拟滚动实验（已放弃）',
      runStatus: 'cancelled',
      active: false,
      hasCheckpoint: false,
      archived: false,
      orphan: true,
      reclaimable: true,
    },
  ]

  private buildMockWorktrees(): WorktreeListResponse {
    const activeSet = new Set(['queued', 'running', 'awaiting_approval'])
    const fromRuns: WorktreeItem[] = this.state.runs
      .filter((r) => !r.parentId && !this.removedWorktrees.has(r.id))
      .map((r, idx) => {
        const active = activeSet.has(r.status)
        const hasCheckpoint = Boolean(r.checkpoint)
        const reclaimable = !active && !hasCheckpoint
        return {
          id: r.id,
          path: r.changes?.worktree_path ?? `~/.puffin/worktrees/${r.id}`,
          sizeBytes: (18 + idx * 11) * 1024 * 1024,
          files: 220 + idx * 95,
          updatedAt: r.finishedAt ?? r.createdAt,
          repoId: r.repoId,
          branch: r.changes?.branch ?? `puffin/${r.id}`,
          task: r.task,
          runStatus: r.status,
          ...(r.changes?.pr_number && { prNumber: r.changes.pr_number }),
          active,
          hasCheckpoint,
          archived: false,
          orphan: false,
          reclaimable,
          ...(active ? { reason: '运行尚未结束，已保护' } : hasCheckpoint ? { reason: '存在可续跑断点，已保护' } : {}),
        }
      })
    const orphans = this.mockOrphanWorktrees.filter((w) => !this.removedWorktrees.has(w.id))
    const items = [...fromRuns, ...orphans].sort((a, b) => b.sizeBytes - a.sizeBytes)
    return {
      root: '~/.puffin/worktrees',
      totalCount: items.length,
      reclaimableCount: items.filter((i) => i.reclaimable).length,
      totalBytes: items.reduce((s, i) => s + i.sizeBytes, 0),
      reclaimableBytes: items.filter((i) => i.reclaimable).reduce((s, i) => s + i.sizeBytes, 0),
      items,
    }
  }

  readonly fleet: FleetClient = {
    health: async (): Promise<FleetHealthResponse> => {
      const activeSet = new Set(['queued', 'running', 'awaiting_approval'])
      const rootRuns = this.state.runs.filter((r) => !r.parentId)
      const ciByRepo: Record<string, { status: CiStatus; name: string }> = {
        'lumen-labs/ledger-api': { status: 'success', name: 'pytest & lint' },
        'lumen-labs/console-web': { status: 'failure', name: 'vitest & build' },
        'lumen-labs/edge-proxy': { status: 'in_progress', name: 'cargo test' },
      }
      const repos = await Promise.all(
        this.state.repos.map(async (repo) => {
          const radar = await this.radar.summary(repo.id)
          const repoRuns = rootRuns.filter((r) => r.repoId === repo.id)
          const latest = repoRuns[0]
          const ci = ciByRepo[repo.id] ?? { status: 'none' as CiStatus, name: 'CI' }
          return {
            repoId: repo.id,
            owner: repo.owner,
            name: repo.name,
            host: repo.host,
            provider: repo.provider ?? 'github',
            defaultBranch: repo.defaultBranch,
            allowlisted: repo.allowlisted,
            readOnly: repo.permissions?.push === false,
            source: repo.source,
            openIssues: radar.issues.length,
            openPulls: radar.pulls.length,
            ciStatus: ci.status,
            ciName: ci.name,
            ciUrl: `https://github.com/${repo.id}/actions`,
            ciUpdatedAt: Date.now() - 18 * 60_000,
            totalRuns: repoRuns.length,
            activeRuns: repoRuns.filter((r) => activeSet.has(r.status)).length,
            pendingApprovals: repoRuns.reduce((n, r) => n + r.approvals.filter((a) => a.status === 'pending').length, 0),
            deliveredRuns: repoRuns.filter((r) => r.status === 'delivered' || r.status === 'delivered_local').length,
            failedRuns: repoRuns.filter((r) => r.status === 'failed').length,
            ...(latest && { lastRunAt: latest.finishedAt ?? latest.createdAt, lastRunId: latest.id, lastRunStatus: latest.status }),
          }
        }),
      )
      const wt = this.buildMockWorktrees()
      return {
        fetchedAt: Date.now(),
        authenticated: true,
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
    },
    campaigns: async (): Promise<CampaignView[]> =>
      this.mockCampaigns.map((c) => ({
        ...c,
        items: c.items.map((item) => {
          const run = item.runId ? this.get(item.runId) : undefined
          if (!run) return item
          return {
            ...item,
            status: run.status,
            ...(run.changes?.pr_number && { prNumber: run.changes.pr_number }),
            ...(run.changes?.pr_url && { prUrl: run.changes.pr_url }),
            pendingApprovals: run.approvals.filter((a) => a.status === 'pending').length,
            ...(run.finishedAt && { finishedAt: run.finishedAt }),
          }
        }),
      })),
    batch: async (input: BatchCampaignInput): Promise<CampaignView> => {
      const items = []
      for (const repoId of input.repoIds) {
        const repo = this.state.repos.find((r) => r.id === repoId)
        const res = await this.create({
          repoId,
          base: repo?.defaultBranch ?? 'main',
          task: input.task,
          approvalMode: input.approvalMode,
          publish: input.publish,
          ...(input.modelId && { modelId: input.modelId }),
        })
        if (res.ok) items.push({ repoId, runId: res.id, status: 'queued' })
        else items.push({ repoId, error: res.error })
      }
      const campaign: CampaignView = {
        id: `cmp_demo_${Date.now().toString(36)}`,
        title: input.title?.trim() || input.task.split('\n')[0].slice(0, 60),
        task: input.task.trim(),
        approvalMode: input.approvalMode,
        publish: input.publish,
        ...(input.modelId && { modelId: input.modelId }),
        createdAt: Date.now(),
        items,
      }
      this.mockCampaigns = [campaign, ...this.mockCampaigns]
      return campaign
    },
    worktrees: async () => this.buildMockWorktrees(),
    cleanupWorktrees: async (input): Promise<WorktreeCleanupResponse> => {
      const current = this.buildMockWorktrees()
      const targets =
        input.mode === 'reclaimable'
          ? current.items.filter((i) => i.reclaimable).map((i) => i.id)
          : (input.ids ?? [])
      const removed: string[] = []
      const skipped: { id: string; reason: string }[] = []
      let freedBytes = 0
      for (const id of targets) {
        const item = current.items.find((x) => x.id === id)
        if (!item) {
          skipped.push({ id, reason: 'worktree 不存在。' })
          continue
        }
        if (!item.reclaimable) {
          skipped.push({ id, reason: item.reason ?? '受保护，无法清理。' })
          continue
        }
        this.removedWorktrees.add(id)
        removed.push(id)
        freedBytes += item.sizeBytes
      }
      return { removed, skipped, freedBytes }
    },
  }

  private mockRepoMemory: Record<string, Partial<Record<DurableTopicSlug, string[]>>> = {
    'lumen-labs/ledger-api': {
      'project-conventions': ['公开 HTTP 接口的旧版查询参数至少保留一个大版本并附带 Deprecation 响应头', '所有金额与税率计算禁止使用浮点数，统一采用 Decimal'],
      'key-decisions': ['分页接口优先采用不透明 Base64 游标以规避深分页全表扫描'],
      'dependency-facts': ['Python 3.12 + pytest -q，离线测试默认走内存 SQLite'],
      'user-preferences': ['修改接口后必须同步更新 docs/api/invoices.md'],
    },
    'lumen-labs/console-web': {
      'project-conventions': ['UI 配色严禁引入紫色或靛蓝，保持黑白灰高对比体系'],
      'dependency-facts': ['React 19 + Vite + Vitest'],
    },
  }

  private mockUserSkills: SkillView[] = [
    {
      name: 'api-compat-guard',
      description: '修改公开接口时强制核对旧版参数兼容性与 API 文档同步',
      body: '在修改任何 HTTP / RPC 接口前：\n1. 列出受影响的旧版字段与调用方；\n2. 保持向后兼容或添加弃用头；\n3. 补充回归测试与接口文档示例。',
      source: 'user',
    },
    {
      name: 'zero-flaky-tests',
      description: '禁止使用真实时钟 sleep，统一注入虚拟时钟编写确定性单测',
      body: '所有涉及超时、重试、限流或日期边界的测试，必须通过注入时钟或固定时间戳保证 100% 确定性。',
      source: 'user',
    },
  ]

  readonly studio: StudioClient = {
    ciFailures: async (repoId: string): Promise<CiFailuresResponse> => {
      const now = Date.now()
      const runs =
        repoId === 'lumen-labs/console-web'
          ? [
              {
                id: 882104,
                name: 'vitest & build',
                displayTitle: 'feat(invoices): filter archived rows in table',
                headBranch: 'feat/filter-archived',
                headSha: 'c4e91a2f80d12b',
                event: 'pull_request',
                conclusion: 'failure',
                updatedAt: now - 16 * 60_000,
                url: `https://github.com/${repoId}/actions/runs/882104`,
              },
            ]
          : repoId === 'lumen-labs/ledger-api'
            ? [
                {
                  id: 774209,
                  name: 'pytest & ruff',
                  displayTitle: 'fix(invoices): cursor edge case on empty page',
                  headBranch: 'fix/cursor-empty',
                  headSha: '9a10bc772fe11a',
                  event: 'push',
                  conclusion: 'failure',
                  updatedAt: now - 54 * 60_000,
                  url: `https://github.com/${repoId}/actions/runs/774209`,
                },
              ]
            : []
      return { repoId, supported: true, fetchedAt: now, runs }
    },
    ciDiagnosis: async (repoId: string, runId: number): Promise<CiDiagnosisResponse> => {
      const isWeb = repoId === 'lumen-labs/console-web'
      const workflowName = isWeb ? 'vitest & build' : 'pytest & ruff'
      const headBranch = isWeb ? 'feat/filter-archived' : 'fix/cursor-empty'
      const headSha = isWeb ? 'c4e91a2f80d12b' : '9a10bc772fe11a'
      const logExcerpt = isWeb
        ? 'FAIL src/pages/InvoicesTable.test.tsx > renders empty CTA when all rows archived\nAssertionError: expected button "新建发票" to be visible, received null\n  at InvoicesTable.test.tsx:48:21'
        : 'FAILED tests/test_invoices.py::test_cursor_empty_result - KeyError: "next_cursor"\nE   assert resp.json()["next_cursor"] is None\n1 failed, 24 passed in 0.41s'
      const failedJobs = [
        {
          id: runId * 10 + 1,
          name: isWeb ? 'unit-tests' : 'pytest',
          conclusion: 'failure',
          failedSteps: [isWeb ? 'Run vitest' : 'Run pytest'],
        },
      ]
      const suggestedTask = [
        `修复 GitHub Actions CI 失败：${workflowName}（分支 \`${headBranch}\`，提交 ${headSha.slice(0, 7)}）`,
        '',
        '失败的 Job 与步骤：',
        `- ${failedJobs[0].name}（failure）：${failedJobs[0].failedSteps.join(' -> ')}`,
        '',
        '关键日志尾部摘要：',
        '```text',
        logExcerpt,
        '```',
        '',
        '请先在本地复现上述 CI 报错，定位根因并实施最小必要修复，确保相关测试与静态检查全部通过。',
      ].join('\n')
      return {
        repoId,
        runId,
        workflowName,
        headBranch,
        headSha,
        url: `https://github.com/${repoId}/actions/runs/${runId}`,
        failedJobs,
        logExcerpt,
        suggestedTask,
      }
    },
    knowledge: async (repoId: string): Promise<RepoKnowledgeResponse> => {
      const mem = this.mockRepoMemory[repoId] ?? {}
      const defs: Array<{ slug: DurableTopicSlug; label: string; summary: string }> = [
        { slug: 'project-conventions', label: '项目规范与架构约束', summary: 'Stable repository conventions.' },
        { slug: 'key-decisions', label: '关键架构决策', summary: 'Long-lived decisions and rationale anchors.' },
        { slug: 'dependency-facts', label: '依赖与环境事实', summary: 'Stable dependency and environment facts.' },
        { slug: 'user-preferences', label: '开发者偏好约定', summary: 'Stable user preferences.' },
      ]
      return {
        repoId,
        isLocal: false,
        topics: defs.map((d) => ({ ...d, notes: [...(mem[d.slug] ?? [])] })),
        skills: this.mockUserSkills.map((s) => ({ ...s })),
      }
    },
    saveMemory: async (input) => {
      this.mockRepoMemory[input.repoId] = {
        ...this.mockRepoMemory[input.repoId],
        [input.topic]: input.notes.map((n) => n.trim()).filter(Boolean),
      }
      return this.studio.knowledge(input.repoId)
    },
    saveSkill: async (input) => {
      const next: SkillView = { name: input.name.trim(), description: input.description.trim(), body: input.body.trim(), source: 'user' }
      this.mockUserSkills = [next, ...this.mockUserSkills.filter((s) => s.name !== next.name)].sort((a, b) => a.name.localeCompare(b.name))
      return next
    },
    deleteSkill: async (name) => {
      this.mockUserSkills = this.mockUserSkills.filter((s) => s.name !== name)
      return { ok: true, name }
    },
    releaseNotes: async (input): Promise<ReleaseNotesResponse> => {
      const sinceDays = input.sinceDays ?? 7
      const now = Date.now()
      const entries: ReleaseEntry[] = []
      let mergedPrs = 0
      let closedIssues = 0
      let puffinRuns = 0
      for (const repoId of input.repoIds) {
        if (repoId === 'lumen-labs/ledger-api') {
          mergedPrs += 1
          closedIssues += 1
          entries.push(
            {
              repoId,
              kind: 'pr',
              category: 'feat',
              title: 'feat(invoices): 支持 GET /v1/invoices 游标分页并保留旧版 page 弃用头',
              ref: 'PR #318',
              author: 'puffin',
              url: `https://github.com/${repoId}/pull/318`,
              at: now - 3 * 3600_000,
            },
            {
              repoId,
              kind: 'issue',
              category: 'fix',
              title: '修复并发批量核销时幂等键冲突返回 500 的问题',
              ref: 'Issue #205',
              author: 'payments-qa',
              url: `https://github.com/${repoId}/issues/205`,
              at: now - 14 * 3600_000,
            },
          )
        } else if (repoId === 'lumen-labs/console-web') {
          mergedPrs += 1
          entries.push({
            repoId,
            kind: 'pr',
            category: 'fix',
            title: 'fix(table): 发票表格默认过滤已归档项并补充空状态新建入口',
            ref: 'PR #94',
            author: 'chen-fe',
            url: `https://github.com/${repoId}/pull/94`,
            at: now - 5 * 3600_000,
          })
        } else {
          puffinRuns += 1
          entries.push({
            repoId,
            kind: 'puffin_run',
            category: 'perf',
            title: '优化系统时钟回拨场景下的令牌桶限流器恢复逻辑',
            ref: 'PR #62',
            author: 'puffin',
            at: now - 7 * 3600_000,
          })
        }
      }
      const contributors = [...new Set(entries.map((e) => e.author))]
      const today = new Date(now).toISOString().slice(0, 10)
      const head = input.repoIds.length === 1 ? `# ${input.repoIds[0]} 变更与发版说明` : `# 多项目工程周报（${input.repoIds.length} 个仓库）`
      const sections: Array<{ key: ReleaseEntry['category']; title: string }> = [
        { key: 'feat', title: '## 新功能（Features）' },
        { key: 'fix', title: '## 问题修复（Bug Fixes）' },
        { key: 'perf', title: '## 性能优化与重构（Improvements）' },
        { key: 'docs', title: '## 文档与工程维护（Docs & Maintenance）' },
      ]
      const lines = [head, '', `> 统计周期：近 ${sinceDays} 天（截至 ${today}） · 共收录 ${entries.length} 项变更 · 贡献者：${contributors.map((c) => `@${c}`).join('、')}`, '']
      for (const sec of sections) {
        const rows = entries.filter((e) => e.category === sec.key)
        if (!rows.length) continue
        lines.push(sec.title)
        for (const r of rows) {
          const scope = input.repoIds.length > 1 ? `\`${r.repoId}\` ` : ''
          lines.push(`- ${scope}${r.title}（${r.url ? `[${r.ref}](${r.url})` : `\`${r.ref}\``} · @${r.author}）`)
        }
        lines.push('')
      }
      return {
        generatedAt: now,
        sinceDays,
        repoIds: input.repoIds,
        stats: { mergedPrs, closedIssues, puffinRuns, contributors },
        entries,
        markdown: lines.join('\n').trim() + '\n',
      }
    },
  }

  followUp = async (id: string, input: { approvalMode: ApprovalMode; publish: boolean; note?: string }) => {
    const parent = this.get(id)
    if (!parent) throw new Error('未找到原始会话。')
    const prNumber = parent.changes?.pr_number
    if (!prNumber) throw new Error('该会话尚未关联 PR。')
    const round = (parent.rounds?.length ?? 0) + 1
    const task = input.note?.trim() || `处理 PR #${prNumber} 的第 ${round} 轮评审反馈并验证通过。`
    const created = await this.create({
      repoId: parent.repoId,
      base: parent.changes?.branch ?? parent.base,
      task,
      approvalMode: input.approvalMode,
      publish: input.publish,
    })
    if (!created.ok) throw new Error(created.error)
    const child = this.get(created.id)
    if (child) this.put({ ...child, followUpOf: parent.id, round, prNumber })
    this.put({
      ...parent,
      rounds: [...(parent.rounds ?? []), { runId: created.id, round, status: 'running' }],
    })
    return { id: created.id }
  }

  private set(patch: Partial<GatewayState>) {
    this.state = { ...this.state, ...patch }
    this.listeners.forEach((l) => l())
  }
  private put(run: Run) {
    this.set({ runs: this.state.runs.map((r) => (r.id === run.id ? run : r)) })
  }
  private get(id: string) {
    return this.state.runs.find((r) => r.id === id)
  }
  private repo(id: string) {
    return this.state.repos.find((r) => r.id === id)!
  }

  // 历史 run：用虚拟时钟一次跑完，审批视为 40 秒后批准。
  private replay(input: CreateRunInput, start: number) {
    const repo = this.repo(input.repoId)
    let at = start
    let run = newRun(runId(start), repo, input.task, input, at)
    for (const b of scenarioFor(repo.id)(ctxFor(run, repo))) {
      if (b.t === 'approval') {
        run = openApproval(run, b, at)
        at += 40_000
        run = this.resolve(run, run.approvals.at(-1)!.id, true, at)
        continue
      }
      run = applyBeat(run, b, at)
      if (b.t === 'step') at += b.ms
    }
    this.set({ runs: [run, ...this.state.runs] })
    return run
  }

  workflowRun(repoId:string, task:string, workflow:NonNullable<Run['workflow']>, parent?:string) {
    const repo=this.repo(repoId)
    const run=this.replay({repoId, task, base:repo.defaultBranch, approvalMode:'auto', publish:true},Date.now())
    const previous=parent ? this.get(parent) : undefined
    this.put({...run, workflow, followUpOf:previous?.id, round:previous?1:undefined})
    return run.id
  }

  async create(input: CreateRunInput): Promise<CreateRunResult> {
    if (!allowed(input.repoId, this.state.allowlist))
      return { ok: false, error: `${input.repoId} 不在仓库白名单内。请在 PUFFIN_REPO_ALLOWLIST 中加入它，或换一个仓库。` }
    if (!input.task.trim()) return { ok: false, error: '写一句要 puffin 完成的任务。' }
    const repo = this.repo(input.repoId)
    const at = Date.now()
    const run = newRun(runId(at), repo, input.task.trim(), input, at)
    this.set({ runs: [run, ...this.state.runs] })
    this.queues.set(run.id, { beats: scenarioFor(repo.id)(ctxFor(run, repo)), i: 0 })
    this.schedule(run.id, 600)
    return { ok: true, id: run.id }
  }

  private schedule(id: string, ms: number) {
    const q = this.queues.get(id)
    if (!q) return
    q.timer = window.setTimeout(() => this.next(id), ms / this.state.speed)
  }

  private next(id: string) {
    const q = this.queues.get(id)
    let run = this.get(id)
    if (!q || !run) return
    const b = q.beats[q.i++]
    if (!b) return void this.queues.delete(id)
    const now = Date.now()
    if (b.t === 'approval') {
      const how = approvalDecision(run, b)
      if (how === 'skip') {
        this.put(closeRejected(run, { id: '', runId: id, category: 'publish', title: '', detail: '', requestedAt: now, timeoutSec: 0, status: 'rejected' }, now))
        this.patchDelivery(id, run.approvalMode === 'never' ? '审批模式为 never，只生成本地提交。' : '没有勾选「验证通过后自动发布」，只生成本地提交。')
        return void this.queues.delete(id)
      }
      run = openApproval(run, b, now)
      if (how === 'approve') run = this.resolve(run, run.approvals.at(-1)!.id, true, now)
      else q.waiting = run.approvals.at(-1)!.id
      this.put(run)
      if (how === 'approve') this.schedule(id, 400)
      return
    }
    if (b.t === 'step') {
      const final = b.step.status ?? 'ok'
      run = applyBeat(run, { ...b, step: { ...b.step, status: 'running' } }, now)
      const stepId = run.steps.at(-1)!.id
      this.put(run)
      q.inflight = true
      q.timer = window.setTimeout(() => {
        const cur = this.get(id)
        if (!cur || cur.status === 'cancelled') return
        q.inflight = false
        this.put({ ...cur, steps: cur.steps.map((s) => (s.id === stepId ? { ...s, status: final } : s)) })
        this.schedule(id, 120)
      }, b.ms / this.state.speed)
      return
    }
    this.put(applyBeat(run, b, now))
    this.schedule(id, b.t === 'phase' ? 350 : 150)
  }

  private patchDelivery(id: string, reason: string) {
    const run = this.get(id)
    if (run?.delivery) this.put({ ...run, delivery: { ...run.delivery, reason } })
  }

  private resolve(run: Run, approvalId: string, approve: boolean, at: number, timedOut = false): Run {
    const approvals = run.approvals.map((a) =>
      a.id === approvalId ? { ...a, status: timedOut ? ('timed_out' as const) : approve ? ('approved' as const) : ('rejected' as const), decidedAt: at } : a,
    )
    const a = approvals.find((x) => x.id === approvalId)!
    const steps = run.steps.map((s) => (s.status === 'blocked' && s.title.endsWith(a.title) ? { ...s, status: approve ? ('ok' as const) : ('error' as const), durationMs: at - s.at } : s))
    const next = { ...run, approvals, steps, status: approve ? ('running' as const) : run.status }
    return approve ? next : closeRejected(next, a, at)
  }

  decide = (approvalId: string, approve: boolean, timedOut = false) => {
    const run = this.state.runs.find((r) => r.approvals.some((a) => a.id === approvalId && a.status === 'pending'))
    if (!run) return
    this.put(this.resolve(run, approvalId, approve, Date.now(), timedOut))
    const q = this.queues.get(run.id)
    if (!q) return
    q.waiting = undefined
    if (approve) this.schedule(run.id, 400)
    else this.queues.delete(run.id)
  }

  // 取消：保留队列和检查点。被打断的那一步、或正在等的审批，续跑时重新执行。
  cancel = (id: string) => {
    const q = this.queues.get(id)
    const run = this.get(id)
    if (!run) return
    if (q) {
      if (q.timer) window.clearTimeout(q.timer)
      if (q.inflight || q.waiting) q.i -= 1
      q.inflight = false
      q.waiting = undefined
    }
    const at = Date.now()
    const phase = run.phases.find((p) => p.status === 'running')?.id ?? 'profile'
    this.put({
      ...run,
      status: 'cancelled',
      finishedAt: at,
      checkpoint: q ? { phase, at } : undefined,
      approvals: run.approvals.map((a) => (a.status === 'pending' ? { ...a, status: 'rejected' as const, decidedAt: at } : a)),
      phases: run.phases.map((p) => (p.status === 'running' ? { ...p, status: 'blocked' as const, finishedAt: at } : p)),
      steps: run.steps.map((s) =>
        s.status === 'running' || s.status === 'blocked' ? { ...s, status: 'error' as const, output: [s.output, '已中断'].filter(Boolean).join('\n') } : s,
      ),
      delivery: { kind: 'local', reason: '运行被手动取消。已有改动留在 worktree 里，没有提交，可以从检查点续跑。' },
    })
  }

  openLocal = async (runId: string, target: 'vscode' | 'terminal') => {
    const run = this.get(runId)
    return { ok: true as const, target, path: run?.changes?.worktree_path ?? `~/.puffin/worktrees/${runId}` }
  }

  resume = (id: string) => {
    const q = this.queues.get(id)
    const run = this.get(id)
    if (!q || !run || run.status !== 'cancelled' || !run.checkpoint) return
    const at = Date.now()
    const phase: PhaseId = run.checkpoint.phase
    const NAME: Record<PhaseId, string> = { profile: '画像', plan: '计划', execute: '执行', verify: '验证与交付' }
    this.put({
      ...run,
      status: 'running',
      finishedAt: undefined,
      delivery: undefined,
      checkpoint: undefined,
      phases: run.phases.map((p) => (p.id === phase && p.status === 'blocked' ? { ...p, status: 'running' as const, finishedAt: undefined } : p)),
      steps: [
        ...run.steps,
        {
          id: `resume-${at}`,
          phase,
          at,
          kind: 'system',
          title: '从检查点续跑',
          detail: `puffin --resume ${id}`,
          output: `回到「${NAME[phase]}」阶段。task_state 与 worktree 保持取消时的状态，被中断的那一步重新执行。`,
          status: 'ok',
        },
      ],
    })
    this.schedule(id, 500)
  }

  readonly plugins = createMockPluginsClient()

  setSpeed = (speed: number) => this.set({ speed })

  // 审批超时即拒绝（§4 approval 模块）。
  sweep = () => {
    const now = Date.now()
    for (const run of this.state.runs)
      for (const a of run.approvals)
        if (a.status === 'pending' && now - a.requestedAt > a.timeoutSec * 1000) this.decide(a.id, false, true)
  }
}
