/** Team children are projections of their parent's trace. Only the parent controls the process tree. */
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { appendStep, TraceTail, type TraceEvent } from '../events/trace.js'
import { end, newRun } from './model.js'
import type { Entry } from './runs.js'

export interface TeamChild {
  runId:string; subtaskId:string; kind:string; status:string; steps:number; tokens:number
  changedFiles:string[]; head?:string; merged:boolean; conflictFiles?:string[]
}
export interface Team {enabled:boolean; reason?:string; size?:number; batches?:string[][]; children?:TeamChild[]; findings?:string[]}

export function childArtifacts(home:string, parent:string, child:string, trace?:string) {
  if (!/^run_[\w-]+$/.test(parent) || !/^run_[\w-]+-\d\d$/.test(child) || !child.startsWith(parent + '-')) return
  const worktree = join(home, 'worktrees', child)
  const live = join(worktree, '.puffin', 'runs', child)
  const archive = join(home, 'archive', child, 'runs')
  const allowed = [live, archive].map(dir => join(dir, 'trace.jsonl'))
  if (trace !== undefined && !allowed.includes(trace)) return
  const folder = existsSync(join(archive,'trace.jsonl')) ? archive : live
  for (const path of [join(folder,'trace.jsonl'), join(folder,'report.json')]) {
    for (let part = path; part !== dirname(home); part = dirname(part)) {
      if (existsSync(part) && realpathSync(part) !== resolve(part)) return
      if (part === home) break
    }
  }
  return {worktree, tracePath:join(folder,'trace.jsonl'), reportPath:join(folder,'report.json')}
}

export class TeamRuns {
  constructor(private home:string, private entries:Map<string,Entry>, private notify:(entry:Entry)=>void) {}

  observe(parent:Entry, e:TraceEvent) {
    const run = parent.run
    if (e.event === 'team_plan') {
      run.team = {enabled:true, size:e.size, batches:e.batches, children:[], findings:[]}
      return true
    }
    if (!run.team?.enabled || !e.child_id || !e.subtask_id) return false
    const paths = childArtifacts(this.home, run.id, e.child_id, e.trace_path)
    if (!paths) return false
    const rows = run.team.children ??= []
    let row = rows.find(r=>r.runId===e.child_id)
    let child = this.entries.get(e.child_id)
    if (e.event === 'child_run_started' && !child && typeof e.trace_path === 'string') {
      const task = run.plan?.subtasks.find(s=>s.id===e.subtask_id)
      const sub = newRun({repoId:run.repoId, task:task?.title ?? e.subtask_id, approvalMode:run.approvalMode, publish:false}, run.base, 20)
      Object.assign(sub, {id:e.child_id, parentId:run.id, subtaskId:e.subtask_id, baseSha:run.baseSha, sandbox:run.sandbox, status:'running'})
      sub.phases[2].status='running'
      child = {run:sub, ...paths}
      this.entries.set(sub.id,child)
      row = {runId:sub.id, subtaskId:e.subtask_id, kind:task?.kind ?? 'edit', status:'running', steps:0,tokens:0,changedFiles:[],merged:false}
      rows.push(row)
    }
    if (!child || child.run.parentId !== run.id || !row) return false
    if (e.event === 'child_run_finished') {
      Object.assign(row,{status:e.status, steps:e.steps, tokens:e.tokens, changedFiles:e.changed_files ?? [],head:e.head})
      this.read(child)
      end(child.run, e.status === 'completed' ? 'delivered_local' : 'failed', e.status ?? '')
      Object.assign(child.run.phases[2], {steps:e.steps, tokens:e.tokens})
    } else if (e.event === 'subtask_merged') row.merged=true
    else if (e.event === 'subtask_conflict') Object.assign(row,{status:'conflict',conflictFiles:e.files})
    else if (e.event === 'child_run_abandoned') row.status='abandoned'
    this.notify(child)
    return true
  }

  private read(child:Entry) {
    const paths=childArtifacts(this.home, child.run.parentId!, child.run.id)
    if (!paths || !existsSync(paths.tracePath)) return
    // The archived trace is a byte-for-byte copy. Replay from the beginning on relocation.
    if (!child.tail || child.tracePath !== paths.tracePath) {
      Object.assign(child,paths)
      child.run.steps=[]
      child.run.phases[2].steps=0
      child.tail=new TraceTail(paths.tracePath)
    }
    child.tail.read(e=>appendStep(child.run,e),true)
    if (existsSync(paths.reportPath)) {
      const report=JSON.parse(readFileSync(paths.reportPath,'utf8'))
      if (report.run_id===child.run.id && report.parent_run_id===child.run.parentId) {
        if (report.skills) child.run.skills=report.skills
        child.run.finalAnswer=report.final_answer
        child.run.changes=report.change_summary ?? undefined
      }
    }
  }

  refresh(parent:Entry) {
    for (const row of parent.run.team?.children ?? []) {
      const child=this.entries.get(row.runId)
      if (!child || child.run.parentId!==parent.run.id || child.run.finishedAt) continue
      const before=child.run.steps.length
      this.read(child)
      if (child.run.steps.length!==before) this.notify(child)
      if (parent.run.finishedAt) {
        row.status=parent.run.status==='cancelled'?'cancelled':'failed'
        end(child.run,parent.run.status==='cancelled'?'cancelled':'failed','父运行已结束')
        this.notify(child)
      }
    }
  }
}
