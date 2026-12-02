import { BadRequestException } from '@nestjs/common'
import type { ModelReasoningEffort } from '../models/models.js'
import type { Round } from './follow-up.js'
import type { Budget } from './resume.js'
import { validRef } from '../project/projects.js'
import type { PhaseId, PhaseReport, PhaseState, Plan, Profile, Verification, Sync, TestLockMode } from './phase-events.js'

export type Mode = 'ask' | 'auto' | 'never'
export interface Input {
  repoId: string; base?: string; task: string; approvalMode: Mode; publish: boolean
  modelId?: string; reasoningEffort?: ModelReasoningEffort; issueNumber?: number
  testLock?: TestLockMode; blindReview?: TestLockMode; refereeModelId?: string; planWithReferee?: boolean
}
export type Status = 'queued' | 'running' | 'awaiting_approval' | 'delivered' | 'delivered_local' | 'failed' | 'cancelled'
export interface Summary { provider?:'github'|'gitlab'; branch?:string; pr_url?:string; pr_number?: number; pushed_at?: number; base_sha: string; worktree_path: string; head_sha?: string; commit_error?: string; changed_files: unknown[] }
export interface Skills { available: {name:string; source:'user'|'repo'}[]; loaded:string[]; preloaded:string[] }
export interface Finish extends PhaseReport { skills?:Skills; team?:import('./team.js').Team; sandbox?: 'none' | 'docker'; follow_up?: {of:string; round:number; pr_number:number}; status: string; stop_reason: string; final_answer: string; change_summary?: (Omit<Summary,"pushed_at"> & {pushed_at?:string}) | null; delivery?: {kind:"pr_update"; comment_url:string} | {kind:"pr"} | {kind:"local"; reason:string; manualCommands?:string[]} }
export interface Step { id: string; phase: PhaseId; kind: 'tool'|'system'|'model'; at: number; title: string; status: 'ok'|'error'; tool?: string; detail?: string; output?: string; durationMs?: number }
export interface Approval { id: string; runId: string; category: 'tool'|'publish'|'plan'; title: string; detail: string; requestedAt: number; timeoutSec: number; status: 'pending'|'approved'|'rejected'|'timed_out'; decidedAt?: number }
export interface Run extends Input {
  provider?:'github'|'gitlab'
  workflow?:{id:string;name:string;node:string}
  skills?:Skills
  parentId?:string; subtaskId?:string; team?:import('./team.js').Team
  trigger?: import('../triggers/policy.js').TriggerSource
  id: string; base: string; baseSha: string; createdAt: number; status: Status; sandbox: 'none' | 'docker'; steps: Step[]; approvals: Approval[];
  phases: PhaseState[]; phased?:boolean; profile?:Profile; plan?:Plan; verification?:Verification; syncCheck?:Sync;
  checkpoint?: {phase:PhaseId; at:number}; resumeBudget?: Budget;
  followUpOf?:string; round?:number; prNumber?:number; rounds?:Round[];
  prBody?: string;
  finishedAt?: number; finalAnswer?: string; changes?: Summary; delivery?: {kind: 'pr'|'pr_update'|'local'; reason: string; manualCommands?: string[]}
}
export function validate(input: Input, taskLimit = 4000) {
  const allowed = ['repoId','base','task','approvalMode','publish','modelId','reasoningEffort','issueNumber','testLock','blindReview','refereeModelId','planWithReferee']
  if (!input || typeof input !== 'object' || Object.keys(input).some(k => !allowed.includes(k))) throw new BadRequestException('任务字段无效。')
  if (typeof input.task !== 'string' || !input.task.trim() || input.task.includes('\0') || input.task.length > taskLimit) throw new BadRequestException(`任务文本必须为 1 至 ${taskLimit} 字。`)
  if (input.base !== undefined && !validRef(input.base)) throw new BadRequestException('基线引用无效。')
  if (input.modelId !== undefined && (typeof input.modelId !== 'string' || !/^[\w-]{1,64}$/.test(input.modelId))) throw new BadRequestException('模型标识无效。')
  if (input.reasoningEffort !== undefined && !['off','minimal','low','medium','high','xhigh'].includes(input.reasoningEffort)) throw new BadRequestException('思考强度参数无效。')
  if (input.refereeModelId !== undefined && (typeof input.refereeModelId !== 'string' || !/^[\w-]{1,64}$/.test(input.refereeModelId))) throw new BadRequestException('盲审模型标识无效。')
  if (input.issueNumber !== undefined && (!Number.isSafeInteger(input.issueNumber) || input.issueNumber < 1 || input.issueNumber > 100000000)) throw new BadRequestException('Issue 编号无效。')
  if (input.testLock !== undefined && !['audit','strict','off'].includes(input.testLock)) throw new BadRequestException('测试锁策略无效。')
  if (input.blindReview !== undefined && !['audit','strict','off'].includes(input.blindReview)) throw new BadRequestException('盲审策略无效。')
  if (input.planWithReferee !== undefined && typeof input.planWithReferee !== 'boolean') throw new BadRequestException('阶段混排选项无效。')
  if (!['ask','auto','never'].includes(input.approvalMode) || typeof input.publish !== 'boolean') throw new BadRequestException('审批模式或发布选项无效。')
}
export function newRun(input: Input, base: string, stepLimit: number): Run {
  return { ...input, base, id:'', baseSha:'', status:'queued', sandbox:'none', createdAt:Date.now(), steps:[], approvals:[],
    phases: ['profile','plan','execute','verify'].map(id => ({ id, status:id === 'execute' ? 'pending' : 'skipped', steps:0, stepLimit:id === 'execute' ? stepLimit : 0, tokens:0, tokenLimit:0 })) }
}
export function end(run: Run, status: Status, reason: string) {
  run.status = status
  run.finishedAt ??= Date.now()
  run.finalAnswer ??= ''
  run.delivery = {kind:'local', reason}
  if (!run.phased) {
    run.phases[2].status = 'done'
    if (run.phases[3].status === 'running') run.phases[3].status = 'done'
  } else for(const p of run.phases)if(p.status==='running')p.status=status==='failed'?'failed':'blocked'
}
export function finish(run: Run, event: Finish) {
  if (event.skills) run.skills = event.skills
  if (event.team) run.team = event.team
  if (event.sandbox) run.sandbox = event.sandbox
  run.finalAnswer = event.final_answer ?? ''
  if(event.phases){run.phased=true;run.phases=event.phases}
  if(event.profile)run.profile=event.profile
  if(event.plan)run.plan=event.plan
  if(event.verification)run.verification=event.verification
  if(event.sync_check)run.syncCheck=event.sync_check
  if (event.follow_up) {
    run.followUpOf = event.follow_up.of
    run.round = event.follow_up.round
    run.prNumber = event.follow_up.pr_number
    if (!event.change_summary) {
      return end(run, event.stop_reason === 'no_new_feedback' ? 'delivered_local' : 'failed', event.stop_reason)
    }
  }
  const changes = event.change_summary
  if (!changes) return end(run, 'failed', event.sandbox === 'docker' ? run.finalAnswer || event.stop_reason : 'runner 没有返回变更摘要。')
  const {pushed_at: pushedAt, ...fields} = changes
  run.changes = pushedAt ? {...fields, pushed_at: Date.parse(pushedAt)} : fields
  if (changes.commit_error !== undefined) {
    run.changes = { ...run.changes, changed_files: [] }
    const reason = `自动提交失败：${changes.commit_error}。改动留在 worktree ${changes.worktree_path} 里，没有提交。`
    end(run, 'failed', event.status === 'completed' ? reason : `${reason} ${event.stop_reason}`)
    run.delivery!.manualCommands = [`git -C "${changes.worktree_path}" status`]
  } else if(event.stop_reason==='plan_rejected')end(run,'cancelled','计划审批被拒绝（或超时），没有改动任何文件。')
  else if(event.stop_reason==='run_budget_exhausted')end(run,'failed',`${event.final_answer} 可用 puffin --resume ${run.id} 续跑。`)
  else if (event.status !== 'completed') end(run, 'failed', event.stop_reason)
  else if (event.delivery?.kind === 'pr_update') {
    const reason = `已更新 PR #${changes.pr_number} 并发布汇总评论。`
    end(run, 'delivered', reason)
    run.delivery = {kind:'pr_update', reason}
  } else if (event.delivery?.kind === 'pr') {
    const label = changes.provider==='gitlab' ? 'MR !' : 'PR #'
    const reason = `已开草稿 ${label}${changes.pr_number}。`
    end(run, 'delivered', reason)
    run.delivery = {kind:'pr', reason}
  } else if (event.delivery?.kind === 'local') {
    end(run, 'delivered_local', event.delivery.reason)
    run.delivery = event.delivery
  } else end(run, 'delivered_local', changes.head_sha ? '本地项目只做本地提交。' : '这次运行没有产生改动，没有提交。')
}
