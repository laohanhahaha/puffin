import { BadRequestException, Body, ConflictException, Controller, Injectable, NotFoundException, Param, Post } from '@nestjs/common'
import type { Entry } from '../run/runs.js'
import type { TraceEvent } from '../events/trace.js'
import type { Approval } from '../run/model.js'

interface Pending { entry: Entry; record: Approval; timer: NodeJS.Timeout; changed: () => void }
@Injectable()
export class Approvals {
  private readonly records = new Map<string, Approval>()
  private readonly pending = new Map<string, Pending>()
  readonly timeoutSec = Number(process.env.PUFFIN_APPROVAL_TIMEOUT_SEC ?? 300)
  constructor() {
    if (!Number.isSafeInteger(this.timeoutSec) || this.timeoutSec < 1 || this.timeoutSec * 1000 > 2147483647) throw new Error('审批时限无效。')
  }
  observe(entry: Entry, event: TraceEvent, replay: boolean, changed: () => void) {
    const run = entry.run
    if (!event.id) return
    if (event.event === 'approval_decided') {
      const record = run.approvals.find(a => a.id === event.id)
      if (!record) return
      const decision = event.decision === 'approved' ? 'approved' : 'rejected'
      if (record.status === 'pending') {
        this.clear(record.id)
        record.status = decision
        record.decidedAt = Date.parse(event.created_at)
        if (!replay) { run.status = 'running'; changed() }
      } else if (decision !== (record.status === 'timed_out' ? 'rejected' : record.status)) console.warn('runner 审批记录与网关决定不一致。')
      return
    }
    if (event.event !== 'approval_requested' || (event.category !== 'tool' && event.category !== 'publish' && event.category !== 'plan') || event.run_id !== run.id || this.records.has(event.id)) return
    if (!replay && (entry.cancelling || run.status !== 'running' || run.approvalMode !== 'ask' || !entry.child?.stdin.writable)) return
    const record = run.approvals.find(a => a.id === event.id) ?? {
      id:event.id, runId:run.id, category:event.category, title:event.title ?? '', detail:event.detail ?? '',
      requestedAt:Date.parse(event.requested_at ?? event.created_at), timeoutSec:this.timeoutSec, status:'pending'
    }
    if (!run.approvals.includes(record)) run.approvals.push(record)
    this.records.set(record.id,record)
    if (replay) return
    run.status = 'awaiting_approval'
    const remaining = Math.max(0, record.requestedAt + this.timeoutSec * 1000 - Date.now())
    const timer = setTimeout(() => this.resolve(record.id,'timed_out'),remaining)
    this.pending.set(record.id,{entry,record,timer,changed})
    changed()
  }
  private clear(id:string) {
    const pending = this.pending.get(id)
    if (pending) { clearTimeout(pending.timer); this.pending.delete(id) }
    return pending
  }
  resolve(id:string, decision:'approved'|'rejected'|'timed_out') {
    const pending = this.pending.get(id)
    if (!this.records.has(id)) throw new NotFoundException('找不到审批记录。')
    if (!pending || pending.entry.cancelling || pending.entry.run.status !== 'awaiting_approval' || !pending.entry.child?.stdin.writable) {
      if (decision === 'timed_out') return
      throw new ConflictException('审批已经处理或运行已经结束。')
    }
    this.clear(id)
    pending.entry.child.stdin.write(decision === 'approved' ? 'y\n' : 'n\n')
    pending.record.status = decision
    pending.record.decidedAt = Date.now()
    pending.entry.run.status = 'running'
    pending.changed()
  }
  close(entry:Entry) {
    for (const record of entry.run.approvals) {
      this.records.set(record.id,record)
      this.clear(record.id)
      if (record.status === 'pending') { record.status = 'rejected'; record.decidedAt = Date.now() }
    }
  }
}
@Controller('api/approvals')
export class ApprovalApi {
  constructor(private readonly approvals:Approvals) {}
  @Post(':id') decide(@Param('id') id:string,@Body() body:{approve?:unknown}) {
    if (typeof body?.approve !== 'boolean') throw new BadRequestException('审批决定必须为布尔值。')
    this.approvals.resolve(id,body.approve ? 'approved' : 'rejected')
    return {ok:true}
  }
}
