import type { Approval, PhaseId, PhaseState, Repo, Run, Step } from '../types'
import type { Beat, ScenarioCtx } from './beats'
import { manualCommands as manualPublish } from './beats'

const BUDGET: Record<PhaseId, { steps: number; tokens: number }> = {
  profile: { steps: 0, tokens: 0 }, // 画像由 Runner 确定性生成，不消耗模型预算
  plan: { steps: 8, tokens: 2048 },
  execute: { steps: 20, tokens: 4096 },
  verify: { steps: 10, tokens: 4096 },
}

export function newRun(id: string, repo: Repo, task: string, opts: Pick<Run, 'approvalMode' | 'publish' | 'base' | 'issueNumber'>, at: number): Run {
  return {
    id,
    repoId: repo.id,
    baseSha: repo.baseSha,
    task,
    status: 'queued',
    createdAt: at,
    sandbox: 'none',
    ...opts,
    phases: (['profile', 'plan', 'execute', 'verify'] as PhaseId[]).map(
      (p): PhaseState => ({ id: p, status: 'pending', steps: 0, stepLimit: BUDGET[p].steps, tokens: 0, tokenLimit: BUDGET[p].tokens }),
    ),
    steps: [],
    approvals: [],
  }
}

export function ctxFor(run: Run, repo: Repo): ScenarioCtx {
  return { runId: run.id, repoId: repo.id, base: run.base, baseSha: repo.baseSha, testCommand: repo.profile!.testCommand }
}

const phase = (run: Run, id: PhaseId) => run.phases.find((p) => p.id === id)!

// 审批点怎么处理（§9.4）：ask 逐次询问；auto 放行 plan，publish 还要带 --publish；never 不发布。
export function approvalDecision(run: Run, b: Extract<Beat, { t: 'approval' }>): 'ask' | 'approve' | 'skip' {
  if (b.category === 'publish') {
    if (run.approvalMode === 'never') return 'skip'
    if (run.approvalMode === 'auto') return run.publish ? 'approve' : 'skip'
    return 'ask'
  }
  return run.approvalMode === 'ask' ? 'ask' : 'approve'
}

let seq = 0
// 执行一拍并返回新的 run（不可变更新，方便 React 比较）。
export function applyBeat(run: Run, b: Beat, at: number): Run {
  const r: Run = { ...run, phases: run.phases.map((p) => ({ ...p })), steps: [...run.steps], approvals: [...run.approvals] }
  if (r.status === 'queued') r.status = 'running'
  switch (b.t) {
    case 'phase': {
      const p = phase(r, b.phase)
      p.status = b.status
      if (b.status === 'running') p.startedAt = at
      else p.finishedAt = at
      break
    }
    case 'step': {
      const step: Step = { id: `st${++seq}`, phase: b.phase, at, status: 'ok', durationMs: b.ms, tokens: b.tokens, ...b.step }
      r.steps.push(step)
      const p = phase(r, b.phase)
      if (step.kind !== 'system') p.steps += 1
      p.tokens += b.tokens ?? 0
      if (b.phase === 'execute') p.stepLimit = BUDGET.execute.steps * Math.max(1, r.plan?.subtasks.length ?? 1)
      if (b.phase === 'verify') p.stepLimit = BUDGET.verify.steps * Math.max(1, (r.verification?.rounds.length ?? 1))
      break
    }
    case 'plan':
      r.plan = b.plan
      break
    case 'subtask':
      if (r.plan)
        r.plan = { ...r.plan, subtasks: r.plan.subtasks.map((s) => (s.id === b.id ? { ...s, status: b.status, changedFiles: b.changedFiles ?? s.changedFiles } : s)) }
      break
    case 'files': {
      const prev = r.changes?.changed_files ?? []
      const merged = [...prev.filter((f) => !b.files.some((n) => n.path === f.path)), ...b.files]
      r.changes = {
        base_sha: r.baseSha,
        branch: `puffin/${r.id}`,
        worktree_path: `~/.puffin/worktrees/${r.id}`,
        ...r.changes,
        changed_files: merged,
      }
      break
    }
    case 'verify':
      r.verification = { test_command: '', status: 'pending', maxFixRounds: 3, rounds: [], testsBefore: 0, suspicious: false, ...r.verification, ...b.patch }
      break
    case 'round':
      if (r.verification) r.verification = { ...r.verification, rounds: [...r.verification.rounds, b.round] }
      break
    case 'sync':
      r.syncCheck = b.sync
      break
    case 'commit':
      if (r.changes) r.changes = { ...r.changes, head_sha: b.head_sha, commit_message: b.message }
      break
    case 'push':
      if (r.changes) r.changes = { ...r.changes, remote: 'origin', pushed_at: at }
      break
    case 'pr':
      if (r.changes) r.changes = { ...r.changes, pr_number: b.number, pr_url: `https://github.com/${r.repoId}/pull/${b.number}` }
      break
    case 'finish':
      r.status = b.status
      r.delivery = b.delivery
      r.finishedAt = at
      break
    case 'approval':
      break
  }
  return r
}

export function openApproval(run: Run, b: Extract<Beat, { t: 'approval' }>, at: number): Run {
  const a: Approval = {
    id: `ap${++seq}`,
    runId: run.id,
    category: b.category,
    title: b.title,
    detail: b.detail,
    requestedAt: at,
    timeoutSec: b.timeoutSec,
    status: 'pending',
  }
  const p = run.phases.find((x) => x.status === 'running')
  return {
    ...run,
    status: 'awaiting_approval',
    approvals: [...run.approvals, a],
    steps: [...run.steps, { id: `st${++seq}`, phase: p?.id ?? 'plan', at, kind: 'system', title: `等待审批：${b.title}`, status: 'blocked' }],
  }
}

// 审批被拒或超时后的收尾：plan 被拒即取消；publish 被拒停在本地提交。
export function closeRejected(run: Run, a: Approval, at: number): Run {
  const manualCommands = manualPublish(run.id, run.base, run.changes?.commit_message ?? run.task)
  const why = a.status === 'timed_out' ? `${Math.round(a.timeoutSec / 60)} 分钟内无人审批，按拒绝处理` : '审批被拒绝'
  const phases = run.phases.map((p) => (p.status === 'running' ? { ...p, status: 'blocked' as const, finishedAt: at } : p))
  if (a.category === 'plan')
    return { ...run, phases, status: 'cancelled', finishedAt: at, delivery: { kind: 'local', reason: `计划${why}，没有改动任何文件。` } }
  return { ...run, phases, status: 'delivered_local', finishedAt: at, delivery: { kind: 'local', reason: `发布${why}。本地提交已保留，可以手动推送。`, manualCommands } }
}
