import type { Beat, ScenarioCtx } from './beats'
import { manualCommands, profileBeats } from './beats'
import { consoleDiff, edgeDiff } from './diffs'

const localCommit = (ctx: ScenarioCtx, headSha: string, message: string): Beat[] => [
  {
    t: 'step',
    phase: 'verify',
    ms: 600,
    step: { kind: 'system', title: '在 worktree 内提交', detail: `git commit -m "${message}"`, output: `[puffin/${ctx.runId} ${headSha.slice(0, 7)}] ${message}` },
  },
  { t: 'commit', head_sha: headSha, message },
]


// 同步检查阻断：只改组件，补齐 1 轮后仍没有测试，也没有给出不需要的理由。
export function consoleScenario(ctx: ScenarioCtx): Beat[] {
  return [
    ...profileBeats(ctx, 'TypeScript，pnpm', 'inferred'),
    { t: 'phase', phase: 'plan', status: 'running' },
    { t: 'step', phase: 'plan', ms: 500, tokens: 300, step: { kind: 'tool', tool: 'search', title: '"EmptyState title="No invoices""', output: 'src/components/InvoiceTable.tsx:45' } },
    { t: 'step', phase: 'plan', ms: 600, tokens: 520, step: { kind: 'tool', tool: 'read_file', title: 'src/components/InvoiceTable.tsx', output: '（96 行）' } },
    { t: 'step', phase: 'plan', ms: 1200, tokens: 980, step: { kind: 'model', title: '输出计划', detail: '1 个子任务；不涉及公开接口，docs_to_update 为空；确认测试命令 pnpm test --run' } },
    {
      t: 'plan',
      plan: {
        goal: '发票表格隐藏已归档发票，空态加「新建发票」入口',
        test_command: ctx.testCommand,
        docs_to_update: [],
        subtasks: [{ id: 's1', title: '过滤归档行并更新空态', files: ['src/components/InvoiceTable.tsx'], acceptance: '归档发票不出现在列表；空态有新建按钮', status: 'pending' }],
      },
    },
    { t: 'approval', category: 'plan', title: '确认计划后开始改代码', detail: '1 个子任务，预计改动 1 个文件。', timeoutSec: 300 },
    { t: 'phase', phase: 'plan', status: 'done' },
    { t: 'phase', phase: 'execute', status: 'running' },
    { t: 'subtask', id: 's1', status: 'running' },
    { t: 'step', phase: 'execute', ms: 1400, tokens: 760, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's1', title: 'src/components/InvoiceTable.tsx', output: '+2 −2' } },
    { t: 'files', files: consoleDiff },
    { t: 'subtask', id: 's1', status: 'done', changedFiles: ['src/components/InvoiceTable.tsx'] },
    { t: 'phase', phase: 'execute', status: 'done' },
    { t: 'phase', phase: 'verify', status: 'running' },
    { t: 'verify', patch: { test_command: ctx.testCommand, status: 'running', maxFixRounds: 3, testsBefore: 128, suspicious: false } },
    { t: 'step', phase: 'verify', ms: 2600, step: { kind: 'tool', tool: 'run_shell', title: ctx.testCommand, output: 'Test Files  31 passed (31)\n     Tests  128 passed (128)' } },
    { t: 'round', round: { n: 0, exitCode: 0, durationMs: 2580, passed: 128, failed: 0, failing: [], outputTail: 'Test Files  31 passed (31)\n     Tests  128 passed (128)' } },
    { t: 'verify', patch: { status: 'passed', testsAfter: 128 } },
    { t: 'step', phase: 'verify', ms: 400, step: { kind: 'system', title: '同步检查', status: 'error', output: '改了非测试源文件 src/components/InvoiceTable.tsx，但没有新增或修改测试文件' } },
    { t: 'step', phase: 'verify', ms: 1500, tokens: 640, step: { kind: 'model', title: '补齐第 1 轮', detail: '要求补测试，或在 report 中写明不需要的理由', output: '模型回复：改动很小，现有快照测试应能覆盖。（未说明哪条测试覆盖了归档过滤）' } },
    { t: 'step', phase: 'verify', ms: 400, step: { kind: 'system', title: '同步检查', status: 'error', output: '补了一轮，仍然没有测试改动，也没有给出不需要测试的理由' } },
    { t: 'sync', sync: { tests: 'missing', docs: 'unchanged_with_reason', docsReason: '计划判断未改公开接口，docs_to_update 为空', rounds: 1 } },
    ...localCommit(ctx, 'a92f40c1de7b3856f01c2e9d4b7a6835e0c19f2d', 'fix(invoice-table): 隐藏已归档发票'),
    { t: 'phase', phase: 'verify', status: 'blocked' },
    {
      t: 'finish',
      status: 'delivered_local',
      delivery: { kind: 'local', reason: '改了源码，但没有补测试，也没说明为什么不需要。改动已在本地提交；补上测试后可以用下面的命令手动发布。', manualCommands: manualCommands(ctx.runId, ctx.base, 'fix(invoice-table): 隐藏已归档发票') },
    },
  ]
}

// 验证阻断：修 3 轮仍有失败用例。
export function edgeScenario(ctx: ScenarioCtx): Beat[] {
  const fail = (n: number, ms: number): Beat[] => [
    ...(n > 0
      ? ([
          { t: 'step', phase: 'verify', ms: 1200, tokens: 700 + n * 90, step: { kind: 'model', title: `修复第 ${n} 轮`, detail: '把测试输出尾部交给模型；只允许改代码' } },
          { t: 'step', phase: 'verify', ms: 900, tokens: 300, step: { kind: 'tool', tool: 'patch_file', title: 'internal/ratelimit/bucket.go', output: n === 1 ? '时钟回拨时跳过 refill' : n === 2 ? '回拨时补发 1 个令牌' : '改用单调时钟读数' } },
        ] as Beat[])
      : []),
    { t: 'step', phase: 'verify', ms, step: { kind: 'tool', tool: 'run_shell', title: ctx.testCommand, status: 'error', output: '--- FAIL: TestBucketClockSkew (0.00s)\n    bucket_test.go:66: expected request to pass under backwards clock\nFAIL\tgithub.com/lumen-labs/edge-proxy/internal/ratelimit' } },
    {
      t: 'round',
      round: {
        n,
        exitCode: 1,
        durationMs: ms - 40,
        passed: 61,
        failed: 1,
        failing: ['internal/ratelimit TestBucketClockSkew'],
        outputTail: '=== RUN   TestBucketClockSkew\n    bucket_test.go:66: expected request to pass under backwards clock\n--- FAIL: TestBucketClockSkew (0.00s)\nFAIL\nFAIL\tgithub.com/lumen-labs/edge-proxy/internal/ratelimit\t0.214s\nok  \tgithub.com/lumen-labs/edge-proxy/internal/proxy\t0.388s',
      },
    },
  ]
  return [
    ...profileBeats(ctx, 'Go 1.23', 'inferred'),
    { t: 'phase', phase: 'plan', status: 'running' },
    { t: 'step', phase: 'plan', ms: 600, tokens: 480, step: { kind: 'tool', tool: 'read_file', title: 'internal/ratelimit/bucket.go', output: '（74 行）' } },
    { t: 'step', phase: 'plan', ms: 1100, tokens: 860, step: { kind: 'model', title: '输出计划', detail: '1 个子任务，先写复现用例再改实现' } },
    {
      t: 'plan',
      plan: {
        goal: '修复系统时钟回拨时令牌桶拒绝所有请求的问题',
        test_command: ctx.testCommand,
        docs_to_update: ['CHANGELOG.md'],
        subtasks: [{ id: 's1', title: '复现并修复时钟回拨', files: ['internal/ratelimit/bucket.go', 'internal/ratelimit/bucket_test.go'], acceptance: 'TestBucketClockSkew 通过，其余用例不受影响', status: 'pending' }],
      },
    },
    { t: 'approval', category: 'plan', title: '确认计划后开始改代码', detail: '1 个子任务，预计改动 2 个文件。', timeoutSec: 300 },
    { t: 'phase', phase: 'plan', status: 'done' },
    { t: 'phase', phase: 'execute', status: 'running' },
    { t: 'subtask', id: 's1', status: 'running' },
    { t: 'step', phase: 'execute', ms: 1200, tokens: 690, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's1', title: 'internal/ratelimit/bucket_test.go', output: '+8 −0' } },
    { t: 'step', phase: 'execute', ms: 1100, tokens: 540, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's1', title: 'internal/ratelimit/bucket.go', output: '+3 −1' } },
    { t: 'files', files: edgeDiff },
    { t: 'subtask', id: 's1', status: 'done', changedFiles: edgeDiff.map((f) => f.path) },
    { t: 'phase', phase: 'execute', status: 'done' },
    { t: 'phase', phase: 'verify', status: 'running' },
    { t: 'verify', patch: { test_command: ctx.testCommand, status: 'running', maxFixRounds: 3, testsBefore: 61, suspicious: false } },
    ...fail(0, 1900),
    ...fail(1, 1800),
    ...fail(2, 1850),
    ...fail(3, 1800),
    { t: 'verify', patch: { status: 'failed', testsAfter: 62 } },
    ...localCommit(ctx, 'e4c81b07f93d2a5c6e10b8d47f2a9c3e5b06d18a', 'fix(ratelimit): 时钟回拨时不再拒绝所有请求（验证未通过）'),
    { t: 'phase', phase: 'verify', status: 'failed' },
    {
      t: 'finish',
      status: 'delivered_local',
      delivery: { kind: 'local', reason: '修了 3 轮，TestBucketClockSkew 还是失败。改动已在本地提交；修好后可以用下面的命令手动发布。', manualCommands: manualCommands(ctx.runId, ctx.base, 'fix(ratelimit): 时钟回拨时不再拒绝所有请求') },
    },
  ]
}
