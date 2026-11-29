import type {
  ApprovalCategory,
  ChangedFile,
  Delivery,
  PhaseId,
  Plan,
  RunStatus,
  Step,
  Subtask,
  SyncCheck,
  Verification,
  VerifyRound,
} from '../types'

// 剧本里的一拍。引擎按顺序执行，ms 是这一拍占用的演示时长。
export type Beat =
  | { t: 'phase'; phase: PhaseId; status: 'running' | 'done' | 'failed' | 'blocked' | 'skipped' }
  | {
      t: 'step'
      phase: PhaseId
      ms: number
      tokens?: number
      step: Pick<Step, 'kind' | 'title'> & Partial<Pick<Step, 'tool' | 'detail' | 'output' | 'status' | 'subtaskId'>>
    }
  | { t: 'plan'; plan: Plan }
  | { t: 'subtask'; id: string; status: Subtask['status']; changedFiles?: string[] }
  | { t: 'files'; files: ChangedFile[] }
  | { t: 'verify'; patch: Partial<Verification> }
  | { t: 'round'; round: VerifyRound }
  | { t: 'sync'; sync: SyncCheck }
  | { t: 'commit'; head_sha: string; message: string }
  | {
      t: 'approval'
      category: ApprovalCategory
      title: string
      detail: string
      timeoutSec: number
    }
  | { t: 'push' }
  | { t: 'pr'; number: number }
  | { t: 'finish'; status: RunStatus; delivery?: Delivery }

export interface ScenarioCtx {
  runId: string
  repoId: string
  base: string
  baseSha: string
  testCommand: string
}

// 交付流程（§9.4）对所有剧本相同：本地 commit → publish 审批 → push → 草稿 PR。
export function publishBeats(ctx: ScenarioCtx, headSha: string, message: string, prNumber: number): Beat[] {
  const branch = `puffin/${ctx.runId}`
  return [
    {
      t: 'step',
      phase: 'verify',
      ms: 700,
      step: { kind: 'system', title: '在 worktree 内提交', detail: `git commit -m "${message}"`, output: `[${branch} ${headSha.slice(0, 7)}] ${message}` },
    },
    { t: 'commit', head_sha: headSha, message },
    {
      t: 'approval',
      category: 'publish',
      title: `推送 ${branch} 并开草稿 PR`,
      detail: `将向 github.com/${ctx.repoId} 推送新分支，并以草稿形式打开 PR。这是对外可见的动作。`,
      timeoutSec: 600,
    },
    {
      t: 'step',
      phase: 'verify',
      ms: 1400,
      step: { kind: 'system', title: '推送分支', detail: `git push origin ${branch}`, output: `To https://github.com/${ctx.repoId}.git\n * [new branch]      ${branch} -> ${branch}` },
    },
    { t: 'push' },
    {
      t: 'step',
      phase: 'verify',
      ms: 900,
      step: {
        kind: 'system',
        title: '开草稿 PR',
        detail: `POST /repos/${ctx.repoId}/pulls  {"draft": true, "head": "${branch}", "base": "${ctx.base}"}`,
        output: `201 Created\nhtml_url: https://github.com/${ctx.repoId}/pull/${prNumber}`,
      },
    },
    { t: 'pr', number: prNumber },
    { t: 'phase', phase: 'verify', status: 'done' },
    { t: 'finish', status: 'delivered', delivery: { kind: 'pr' } },
  ]
}

export function profileBeats(ctx: ScenarioCtx, langs: string, source: 'configured' | 'inferred'): Beat[] {
  const branch = `puffin/${ctx.runId}`
  return [
    { t: 'phase', phase: 'profile', status: 'running' },
    {
      t: 'step',
      phase: 'profile',
      ms: 900,
      step: { kind: 'system', title: '更新 bare 缓存', detail: `git fetch origin ${ctx.base}`, output: `From https://github.com/${ctx.repoId}\n * branch            ${ctx.base}     -> FETCH_HEAD` },
    },
    {
      t: 'step',
      phase: 'profile',
      ms: 600,
      step: {
        kind: 'system',
        title: '创建 worktree',
        detail: `git worktree add -b ${branch} ~/.puffin/worktrees/${ctx.runId} origin/${ctx.base}`,
        output: `Preparing worktree (new branch '${branch}')\nHEAD is now at ${ctx.baseSha.slice(0, 7)}`,
      },
    },
    {
      t: 'step',
      phase: 'profile',
      ms: 500,
      step: {
        kind: 'system',
        title: '生成仓库画像',
        detail: '确定性扫描，不调用模型；按 (repo, base_sha) 缓存',
        output: `语言：${langs}\n测试命令：${ctx.testCommand}（${source === 'configured' ? '来自 .puffin/project.json' : '按画像推断，待计划阶段确认'}）`,
      },
    },
    { t: 'phase', phase: 'profile', status: 'done' },
  ]
}

// 没有自动发布时给人的手动命令。PR 正文由 Runner 写入 pr_body.md（§9.4 第 5 步）。
export function manualCommands(runId: string, base: string, title: string) {
  return [
    `cd ~/.puffin/worktrees/${runId}`,
    `git push origin puffin/${runId}`,
    `gh pr create --draft --base ${base} --head puffin/${runId} --title "${title.replace(/"/g, '\\"')}" --body-file .puffin/runs/${runId}/pr_body.md`,
  ]
}
