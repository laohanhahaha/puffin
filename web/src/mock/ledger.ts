import { getSettings } from '../settings'
import type { Beat, ScenarioCtx } from './beats'
import { profileBeats, publishBeats } from './beats'
import { ledgerDiff } from './diffs'

const pick = (paths: string[]) => ledgerDiff.filter((f) => paths.includes(f.path))

// 完整路径：计划审批 → 3 个子任务 → 首轮测试失败 → 修 1 轮通过 → 同步检查通过 → 草稿 PR。
export function ledgerScenario(ctx: ScenarioCtx): Beat[] {
  return [
    ...profileBeats(ctx, 'Python 3.12，uv', 'configured'),
    { t: 'phase', phase: 'plan', status: 'running' },
    { t: 'step', phase: 'plan', ms: 500, tokens: 310, step: { kind: 'tool', tool: 'list_files', title: 'app/', output: 'app/main.py\napp/models.py\napp/routes/\napp/services/' } },
    { t: 'step', phase: 'plan', ms: 600, tokens: 280, step: { kind: 'tool', tool: 'search', title: '"def list_invoices"', output: 'app/routes/invoices.py:15: def list_invoices(page: int = Query(1, ge=1), size: int = Query(50, le=200)):' } },
    { t: 'step', phase: 'plan', ms: 700, tokens: 640, step: { kind: 'tool', tool: 'read_file', title: 'app/routes/invoices.py', output: '（38 行）' } },
    { t: 'step', phase: 'plan', ms: 700, tokens: 590, step: { kind: 'tool', tool: 'read_file', title: 'app/services/invoices.py', output: '（52 行）' } },
    { t: 'step', phase: 'plan', ms: 500, tokens: 420, step: { kind: 'tool', tool: 'read_file', title: 'docs/api.md', output: '（118 行）' } },
    {
      t: 'step',
      phase: 'plan',
      ms: 1800,
      tokens: 1460,
      step: { kind: 'model', title: '输出计划', detail: '3 个子任务；改动公开接口（新增 cursor 参数、page 弃用），需要更新 docs/api.md 和 CHANGELOG.md' },
    },
    {
      t: 'plan',
      plan: {
        goal: '/v1/invoices 改为游标分页，保留 page 参数一个版本作为兼容',
        test_command: ctx.testCommand,
        docs_to_update: ['docs/api.md', 'CHANGELOG.md'],
        subtasks: [
          { id: 's1', title: '新增游标编解码模块', files: ['app/services/pagination.py'], acceptance: 'encode / decode 往返一致，token 可放进 URL', status: 'pending' },
          { id: 's2', title: '路由与仓储层支持 cursor', files: ['app/routes/invoices.py', 'app/services/invoices.py'], acceptance: '按 (created_at, id) 排序取下一页；page 参数仍可用并标记 deprecated', status: 'pending' },
          { id: 's3', title: '补测试与文档', files: ['tests/test_invoices_pagination.py', 'docs/api.md', 'CHANGELOG.md'], acceptance: '覆盖往返、翻页不重叠、旧参数兼容；文档写明弃用计划', status: 'pending' },
        ],
      },
    },
    { t: 'approval', category: 'plan', title: '确认计划后开始改代码', detail: '3 个子任务，预计改动 6 个文件，其中 2 个是文档。', timeoutSec: 300 },
    { t: 'phase', phase: 'plan', status: 'done' },

    { t: 'phase', phase: 'execute', status: 'running' },
    { t: 'subtask', id: 's1', status: 'running' },
    { t: 'step', phase: 'execute', ms: 1600, tokens: 980, step: { kind: 'tool', tool: 'write_file', subtaskId: 's1', title: 'app/services/pagination.py', output: '已写入 21 行' } },
    { t: 'files', files: pick(['app/services/pagination.py']) },
    { t: 'subtask', id: 's1', status: 'done', changedFiles: ['app/services/pagination.py'] },
    { t: 'subtask', id: 's2', status: 'running' },
    { t: 'step', phase: 'execute', ms: 600, tokens: 360, step: { kind: 'tool', tool: 'read_file', subtaskId: 's2', title: 'tests/conftest.py', output: '（fixture：client、seed_invoices）' } },
    { t: 'step', phase: 'execute', ms: 1700, tokens: 1220, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's2', title: 'app/routes/invoices.py', output: '+21 −3' } },
    { t: 'step', phase: 'execute', ms: 1200, tokens: 740, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's2', title: 'app/services/invoices.py', output: '+6 −0' } },
    { t: 'files', files: pick(['app/routes/invoices.py', 'app/services/invoices.py']) },
    { t: 'subtask', id: 's2', status: 'done', changedFiles: ['app/routes/invoices.py', 'app/services/invoices.py'] },
    { t: 'subtask', id: 's3', status: 'running' },
    { t: 'step', phase: 'execute', ms: 1500, tokens: 910, step: { kind: 'tool', tool: 'write_file', subtaskId: 's3', title: 'tests/test_invoices_pagination.py', output: '已写入 17 行，新增 3 个用例' } },
    { t: 'step', phase: 'execute', ms: 800, tokens: 430, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's3', title: 'docs/api.md', output: '+3 −1' } },
    { t: 'step', phase: 'execute', ms: 500, tokens: 260, step: { kind: 'tool', tool: 'patch_file', subtaskId: 's3', title: 'CHANGELOG.md', output: '+2 −0' } },
    { t: 'files', files: pick(['tests/test_invoices_pagination.py', 'docs/api.md', 'CHANGELOG.md']) },
    { t: 'subtask', id: 's3', status: 'done', changedFiles: ['tests/test_invoices_pagination.py', 'docs/api.md', 'CHANGELOG.md'] },
    { t: 'phase', phase: 'execute', status: 'done' },

    { t: 'phase', phase: 'verify', status: 'running' },
    { t: 'verify', patch: { test_command: ctx.testCommand, status: 'running', maxFixRounds: 3, testsBefore: 44, suspicious: false } },
    {
      t: 'step',
      phase: 'verify',
      ms: 3200,
      step: {
        kind: 'tool',
        tool: 'run_shell',
        title: ctx.testCommand,
        status: 'error',
        output: 'FAILED tests/test_invoices_pagination.py::test_cursor_pages_do_not_overlap\nE   NameError: name \'tuple_\' is not defined\n1 failed, 46 passed in 3.08s',
      },
    },
    {
      t: 'round',
      round: {
        n: 0,
        exitCode: 1,
        durationMs: 3080,
        passed: 46,
        failed: 1,
        failing: ['tests/test_invoices_pagination.py::test_cursor_pages_do_not_overlap'],
        outputTail: "app/services/invoices.py:37: in list_after\n    q = q.filter(tuple_(Invoice.created_at, Invoice.id) > (after.created_at, after.id))\nE   NameError: name 'tuple_' is not defined\n\n=========================== short test summary info ===========================\nFAILED tests/test_invoices_pagination.py::test_cursor_pages_do_not_overlap - NameError\n1 failed, 46 passed in 3.08s",
      },
    },
    { t: 'step', phase: 'verify', ms: 1300, tokens: 620, step: { kind: 'model', title: '修复第 1 轮', detail: '把测试输出最后 200 行（已脱敏）交给模型；只允许改代码，不允许改测试命令' } },
    { t: 'step', phase: 'verify', ms: 900, tokens: 210, step: { kind: 'tool', tool: 'patch_file', title: 'app/services/invoices.py', output: '+1 −0：from sqlalchemy import tuple_' } },
    { t: 'step', phase: 'verify', ms: 3100, step: { kind: 'tool', tool: 'run_shell', title: ctx.testCommand, output: '47 passed in 3.11s' } },
    { t: 'round', round: { n: 1, exitCode: 0, durationMs: 3110, passed: 47, failed: 0, failing: [], outputTail: '47 passed in 3.11s' } },
    { t: 'verify', patch: { status: 'passed', testsAfter: 47 } },
    { t: 'step', phase: 'verify', ms: 400, step: { kind: 'system', title: '同步检查', output: '测试：新增 tests/test_invoices_pagination.py\n文档：docs/api.md、CHANGELOG.md 已更新' } },
    { t: 'sync', sync: { tests: 'added', docs: 'updated', rounds: 0 } },
    ...(getSettings().expTestLock
      ? ([
          {
            t: 'step',
            phase: 'verify',
            ms: 850,
            step: {
              kind: 'system',
              title: '零信任测试锁：红→绿变异证明通过',
              detail: '基线锁 untouched · 红绿检验 proven（回退源码后 3 项新增游标用例必红，恢复源码后 47 项全绿）',
            },
          },
          {
            t: 'verify',
            patch: {
              test_lock: {
                mode: getSettings().defaultTestLock,
                verdict: 'verified',
                blocked: false,
                violations: [],
                baselineLock: {
                  status: 'untouched',
                  touchedFiles: [],
                  tamperedAssertions: [],
                  detail: '未修改或删除任何存量基线测试文件。',
                },
                redGreen: {
                  status: 'proven',
                  source: 'mutation_replay',
                  exitCode: 1,
                  durationMs: 790,
                  failingOnBase: [
                    'tests/test_invoices_pagination.py::test_cursor_roundtrip',
                    'tests/test_invoices_pagination.py::test_cursor_pages_do_not_overlap',
                  ],
                  outputTail: "ModuleNotFoundError: No module named 'app.services.pagination'\n3 errors during collection in 0.41s",
                  detail: '回退本次源码改动后测试必红（失败），恢复源码后转绿（通过）。',
                },
              },
            },
          },
        ] as Beat[])
      : []),
    ...(getSettings().expBlindReview
      ? ([
          {
            t: 'step',
            phase: 'verify',
            ms: 920,
            step: {
              kind: 'system',
              title: '异构红军盲审（claude-sonnet-4-6）：盲审通过',
              detail: '健康分 92 · 独立校验游标编解码与旧版 page 参数兼容契约，发现 1 项提示建议',
            },
          },
          {
            t: 'verify',
            patch: {
              blind_review: {
                mode: getSettings().defaultBlindReview,
                status: 'completed',
                verdict: 'approve',
                score: 92,
                provider: 'anthropic',
                model: 'claude-sonnet-4-6',
                durationMs: 920,
                tokens: 1180,
                blocked: false,
                summary: '游标解码与 (created_at, id) 复合过滤逻辑严谨，旧版 page 弃用兼容保留完整。',
                findings: [
                  {
                    severity: 'info',
                    file: 'app/services/pagination.py',
                    line: 14,
                    title: '非法 Base64 游标异常映射建议明确化',
                    detail: '当前 decode 对损坏的游标抛出 ValueError，建议确认全局异常处理器已映射为 HTTP 400。',
                    suggestion: '在路由层或统一异常拦截器中补充损坏 cursor 返回 400 Bad Request 的断言。',
                  },
                ],
              },
            },
          },
        ] as Beat[])
      : []),
    ...publishBeats(ctx, '5d1e07c4b2a9f8e360c71d4a2b9e0f53c8a14d6e', 'feat(invoices): /v1/invoices 支持游标分页', 214),
  ]
}
