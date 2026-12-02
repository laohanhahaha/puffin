import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import type { Run, Step } from '../run/model.js'
import { applyPhase, type PhaseEvent, type PhaseId } from '../run/phase-events.js'

export interface TraceEvent extends PhaseEvent {
  completion_metadata?:{total_tokens?:number; input_tokens?:number; output_tokens?:number}
  child_id?:string; trace_path?:string; size?:number; batches?:string[][]; head?:string; files?:string[]
  event: string; created_at: string; name?: string; args?: Record<string,unknown>; result?: string;
  tool_status?: string; security_event_type?: string; tool_error_code?: string; duration_ms?: number;
  status?: string; head_sha?: string; error?: string; id?: string; run_id?: string; category?: string;
  remote?:string; branch?:string; pr_number?:number; reason?:string; stage?:string;
  provider?:'github'|'gitlab'; run_duration_ms?:number; stop_reason?: string; final_answer?: string;
  title?: string; detail?: string; requested_at?: string; decision?: string
}
// Reading and dispatching synchronously keeps ticks, final drain and replay in file order.
export class TraceTail {
  private offset = 0
  private partial = Buffer.alloc(0)
  constructor(private readonly path: string) {}
  read(consume: (event: TraceEvent) => void, drain = false) {
    let fd: number
    try { fd = openSync(this.path, 'r') } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
      throw error
    }
    try {
      const size = fstatSync(fd).size
      const end = drain ? size : Math.min(size, this.offset + 1024 * 1024)
      while (this.offset < end) {
        const buffer = Buffer.allocUnsafe(Math.min(65536, end - this.offset))
        const count = readSync(fd, buffer, 0, buffer.length, this.offset)
        if (!count) break
        this.offset += count
        const bytes = Buffer.concat([this.partial, buffer.subarray(0, count)])
        let first = 0
        for (let newline = bytes.indexOf(10); newline >= 0; newline = bytes.indexOf(10, first)) {
          const line = bytes.toString('utf8', first, newline).trim()
          first = newline + 1
          if (!line) continue
          let e: TraceEvent
          try { e = JSON.parse(line) } catch { console.warn('trace 包含无效 JSON 行。'); continue }
          if (e && typeof e.event === 'string') consume(e)
        }
        this.partial = Buffer.from(bytes.subarray(first))
      }
    } finally { closeSync(fd) }
  }
}
export function appendStep(run: Run, e: TraceEvent): boolean {
  const active = run.phases.find(p=>p.status==='running')?.id
  const last = run.phases.filter(p=>p.status!=='pending' && p.status!=='skipped').at(-1)?.id
  const phase = run.phased ? (e.phase ?? active ?? last ?? 'profile') as PhaseId : 'execute'
  const step: Step = {id:`${run.id}-${run.steps.length}`,phase,at:Date.parse(e.created_at),kind:'system',title:'',status:'ok'}
  const updated=applyPhase(run,e)
  if ((e.event === 'approval_requested' && e.category === 'publish') ||
      ['publish_decision','branch_pushed','pr_created','publish_failed'].includes(e.event)) {
    if(!run.phased)run.phases[3].status = run.finishedAt ? 'done' : 'running'
    step.phase = 'verify'
  }
  switch (e.event) {
    case 'subtask_started': step.title=`开始子任务：${e.title ?? e.subtask_id}`;break
    case 'subtask_finished': step.title=`完成子任务：${e.subtask_id}`;step.detail=e.changed_files?.join('\n');break
    case 'verify_round': step.title=`验证第 ${e.n} 轮：退出码 ${e.exitCode}`;step.status=e.exitCode===0?'ok':'error';break
    case 'test_lock_checked': {
      const label = e.verdict === 'verified'
        ? '红→绿变异证明通过'
        : e.verdict === 'blocked'
          ? '严格拦截（阻断远程发布）'
          : e.verdict === 'warning'
            ? '发现疑似刷绿灯信号'
            : '存量基线完整'
      step.title = `零信任测试锁：${label}`
      step.detail = e.violations?.length ? e.violations.join('\n') : `基线锁 ${e.baselineStatus ?? 'untouched'} · 红绿检验 ${e.redGreenStatus ?? 'skipped'}`
      step.status = e.verdict === 'blocked' || e.verdict === 'warning' ? 'error' : 'ok'
      break
    }
    case 'blind_review_finished': {
      const tag = e.verdict === 'approve' ? '盲审通过' : e.verdict === 'reject' ? (e.blocked ? '驳回并拦截发布' : '发现高危问题') : '存在关注项'
      step.title = `异构红军盲审（${e.model ?? '裁判'}）：${tag}`
      step.detail = e.summary ?? `健康分 ${e.score ?? '-'} · 发现 ${e.findingCount ?? 0} 项`
      step.status = e.verdict === 'reject' || e.blocked ? 'error' : 'ok'
      break
    }
    case 'branch_pushed': step.title = `推送 ${e.branch} 到 ${run.repoId}`; break
    case 'pr_created': step.title = `已开草稿 ${e.provider==='gitlab'?'MR !':'PR #'}${e.pr_number}`; break
    case 'publish_failed': step.title = `发布失败：${e.stage} ${e.error}`; step.status = 'error'; break
    case 'publish_decision':
      if (e.decision === 'approved') return false
      step.title = `未发布：${e.reason}`; break
    case 'tool_executed': {
      const args = e.args ?? {}
      step.kind = 'tool'; step.tool = e.name
      step.title = [e.name,args.path ?? args.command ?? args.pattern ?? (e.name === 'load_skill' ? args.name : undefined)].filter(Boolean).join(' ')
      step.detail = JSON.stringify(args)
      step.output = e.tool_error_code === 'approval_denied' ? '审批被拒绝' : String(e.result ?? '').slice(0,4000)
      step.status = e.tool_status === 'ok' ? 'ok' : 'error'
      if (e.duration_ms !== undefined) step.durationMs = e.duration_ms
      if(!run.phased)run.phases[2].steps++
      break
    }
    case 'run_resumed': step.title = '从检查点续跑'; break
    case 'run_started': step.title = '开始运行'; break
    case 'run_finished': step.title = '运行结束'; break
    case 'model_parsed': if (e.duration_ms !== undefined) step.durationMs = e.duration_ms; step.kind = 'model'; step.title = '模型选择下一步'; break
    case 'worktree_commit':
      step.status = e.status === 'failed' ? 'error' : 'ok'
      step.title = e.status === 'failed' ? `提交失败：${e.error}` : e.status === 'no_changes' ? '没有改动，未提交' : `提交 ${e.head_sha?.slice(0,7)} 到 puffin/${run.id}`
      break
    default: return updated
  }
  if (!run.phased && step.phase === 'verify') run.phases[3].steps++
  run.steps.push(step)
  return true
}
