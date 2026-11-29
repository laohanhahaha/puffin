import { BadGatewayException, ConflictException, Injectable, NotFoundException, type OnApplicationShutdown } from '@nestjs/common'
import type { ChildProcessWithoutNullStreams } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { createInterface } from 'node:readline'
import { RunMetrics } from '../observability/store.js'
import { TraceTail, appendStep, type TraceEvent } from '../events/trace.js'
import { checkBudget, limitsFrom, refreshCheckpoint } from './resume.js'
import { gitlabId } from '../project/gitlab.js'
import { Projects, type Project } from '../project/projects.js'
import { end, finish, newRun, validate, type Finish, type Input, type Run } from './model.js'
import { Approvals } from '../approval/approvals.js'
import { followInput, readRounds } from './follow-up.js'
import { TeamRuns } from './team.js'
import { Runner } from './runner.js'

type Index = Omit<Run,'phases'|'steps'|'changes'> & {worktree:string; tracePath:string; reportPath:string; stepLimit:number; pid?:number}
export interface Entry { pid?:number; run:Run; worktree:string; tracePath:string; reportPath:string; child?:ChildProcessWithoutNullStreams; cancelling?:boolean; tail?:TraceTail; poll?:NodeJS.Timeout }
export function readJson(path:string) { return JSON.parse(readFileSync(path,'utf8')) }
function readDraft(entry: Entry) {
  if (!entry.run.phased || entry.run.prBody !== undefined) return
  const path = join(dirname(entry.reportPath), 'pr_body.md')
  if (existsSync(path) && realpathSync(path) === path) entry.run.prBody = readFileSync(path, 'utf8')
}
@Injectable()
export class Runs implements OnApplicationShutdown {
  readonly metrics = new RunMetrics()
  readonly events = new EventEmitter()
  readonly entries = new Map<string,Entry>()
  private readonly resuming = new Set<string>()
  private readonly children = new Set<ChildProcessWithoutNullStreams>()
  private readonly team: TeamRuns
  private readonly index: string
  constructor(private readonly projects:Projects, private readonly runner:Runner, private readonly approvals:Approvals) {
    this.team = new TeamRuns(runner.home,this.entries,entry=>{ this.metrics.update(entry); this.events.emit('run',entry.run) })
    this.index = join(runner.home,'gateway/runs.json')
    if (existsSync(this.index)) this.restore(readJson(this.index))
  }
  all() { return [...this.entries.values()].reverse().map(e => e.run) }
  private restore(items:Index[]) {
    for (const item of items) {
      const {worktree, stepLimit, pid, tracePath: originalTrace, reportPath: originalReport, ...saved} = item
      const archive = join(this.runner.home, 'archive', saved.id, 'runs')
      const historyPath = (original:string, filename:string) => {
        const archived = join(archive, filename)
        if (/^[\w-]+$/.test(saved.id) && !existsSync(original) && existsSync(archived)) return archived
        return original
      }
      const tracePath = historyPath(originalTrace, 'trace.jsonl')
      const reportPath = historyPath(originalReport, 'report.json')
      const run = Object.assign(newRun(saved, saved.base, stepLimit), saved)
      if(run.phased)for(const p of run.phases)p.status='pending'
      const entry: Entry = {run, worktree, tracePath, reportPath, pid}
      this.entries.set(run.id, entry)
      const tail = entry.tail = new TraceTail(tracePath)
      let finishedEvent: Finish | undefined
      const replay = () => tail.read(event => {
        this.consume(entry, event, true)
        if (event.event === 'run_finished') {
          finishedEvent = {status:event.status ?? 'failed', stop_reason:event.stop_reason ?? '', final_answer:event.final_answer ?? ''}
        }
      }, true)
      const inspect = () => {
        // The PID is only a liveness hint. Never send commands or signals to a recovered PID.
        let alive = false
        if (!saved.finishedAt && pid && Number.isSafeInteger(pid) && pid > 0) {
          try { process.kill(pid, 0); alive = true }
          catch (err) { alive = (err as NodeJS.ErrnoException).code === 'EPERM' }
        }
        replay()
        this.team.refresh(entry)
        if (alive && !saved.finishedAt) {
          if (!run.phased) run.phases[2].status = 'running'
          run.status = run.approvals.some(a => a.status === 'pending') ? 'awaiting_approval' : 'running'
          return false
        }
        const report: Finish | undefined = existsSync(reportPath) ? readJson(reportPath) : undefined
        // Plan rejection is a completed runner protocol exchange, including its report.
        if (report && (run.status !== 'cancelled' || report.stop_reason === 'plan_rejected')) {
          finish(run, report)
          readDraft(entry)
          if (saved.finishedAt) Object.assign(run, {status:saved.status, delivery:saved.delivery})
        } else if (!run.finishedAt) {
          if (finishedEvent) finish(run, finishedEvent)
          else end(run, 'failed', '网关重启时运行被中断')
        }
        if(!run.phased)run.phases[2].status = 'done'
        this.approvals.close(entry)
        refreshCheckpoint(this.runner.home, entry)
        return true
      }
      if (!inspect()) {
        entry.poll = setInterval(() => {
          const stepCount = run.steps.length, previousStatus = run.status
          if (inspect()) { clearInterval(entry.poll); this.changed(entry) }
          else if (run.steps.length !== stepCount || run.status !== previousStatus) this.changed(entry)
        }, 250)
      }
    }
    for (const entry of this.entries.values()) { this.refreshRounds(entry); this.metrics.update(entry) }
    this.save()
  }
  private refreshRounds(entry: Entry) {
    const root = entry.run.followUpOf ? this.entries.get(entry.run.followUpOf) : entry
    if (!root || root.run.delivery?.kind !== 'pr' || !root.run.phased) return
    const rounds = readRounds(this.runner.home, root.run.id)
    if (!rounds.length) return
    root.run.rounds = rounds
    for (const round of root.run.rounds) {
      const child = this.entries.get(round.runId)
      if (child) Object.assign(child.run, {followUpOf:root.run.id, round:round.round, prNumber:root.run.changes?.pr_number})
    }
  }
  private consume(entry:Entry, event:TraceEvent, replay=false) {
    const mapped = this.team.observe(entry,event)
    const added = appendStep(entry.run,event) || mapped
    if (event.event === 'approval_requested' && event.category === 'publish') readDraft(entry)
    if(event.event==='profile_ready' || (replay && event.event==='run_started'))this.projects.observe(entry.run.repoId,entry.run.baseSha,entry.run.profile)
    this.approvals.observe(entry,event,replay,() => this.changed(entry))
    if (added && !replay) this.events.emit('run',entry.run)
  }
  private drain(entry:Entry) {
    clearInterval(entry.poll)
    entry.tail?.read(e => this.consume(entry,e),true)
    this.approvals.close(entry)
    entry.poll = undefined
  }
  private watch(entry:Entry) {
    entry.tail ??= new TraceTail(entry.tracePath)
    entry.poll = setInterval(() => {entry.tail?.read(e => this.consume(entry,e)); this.team.refresh(entry)},250)
  }
  private save() {
    const rows = [...this.entries.values()].filter(entry=>!entry.run.parentId).map(({run,worktree,tracePath,reportPath,pid}) => {
      const {phases,steps:_steps,changes:_changes,prBody:_prBody,...fields} = run
      return {...fields,worktree,tracePath,reportPath,pid:run.finishedAt ? undefined : pid,stepLimit:phases[2].stepLimit}
    })
    mkdirSync(dirname(this.index),{recursive:true})
    writeFileSync(this.index+'.tmp',JSON.stringify(rows),'utf8')
    renameSync(this.index+'.tmp',this.index)
  }
  changed(entry:Entry) { this.team.refresh(entry); this.metrics.update(entry); this.refreshRounds(entry); if (entry.run.finishedAt) refreshCheckpoint(this.runner.home, entry); this.save(); this.events.emit('run',entry.run); if (entry.run.followUpOf) { const root=this.entries.get(entry.run.followUpOf); if (root) this.events.emit('run',root.run) } }
  async create(input:Input, trigger?:Run['trigger']):Promise<{id:string}> {
    validate(input,trigger ? 20000 : input.issueNumber ? 12000 : 4000)
    const project = this.projects.require(input.repoId)
    if (project.permissions?.push===false && input.publish) throw new ConflictException('仓库只读，无法发布。')
    const args = project.runnerArgs ?? []
    const n = args.lastIndexOf('--max-steps')
    const run = newRun(input, input.base ?? (project.url ? project.defaultBranch : undefined) ?? 'HEAD', n < 0 ? 6 : Number(args[n+1]))
    run.sandbox = project.sandbox ?? 'none'
    if (gitlabId(project.id)) {
      if(trigger) throw new ConflictException('GitLab 暂不支持事件触发。')
      run.provider='gitlab'
    }
    if (trigger) run.trigger = trigger
    const child = await this.runner.start(project,input,trigger?.issue ?? input.issueNumber)
    if(project.phases){run.phased=true;for(const p of run.phases)p.status='pending'}
    return this.attach(child, run, project)
  }
  async followUp(id: string, body: unknown, trigger?:Run['trigger']) {
    const input = followInput(body)
    const root = this.entries.get(id)?.run
    if (root && gitlabId(root.repoId)) throw new ConflictException('GitLab 暂不支持评审回合。')
    if (!root || root.status !== 'delivered' || root.delivery?.kind !== 'pr' || !root.phased || !root.changes?.pr_number) {
      throw new ConflictException('只有已交付草稿 PR 的远程四阶段运行可以发起评审回合。')
    }
    const project = this.projects.require(root.repoId)
    if (project.permissions?.push===false && input.publish) throw new ConflictException('仓库只读，无法发布。')
    if (!project.url) throw new ConflictException('评审回合需要远程项目。')
    const run = newRun({repoId:root.repoId, approvalMode:input.approvalMode, publish:input.publish,
      task:input.note?.trim() || `处理 PR #${root.changes.pr_number} 的评审意见`}, `puffin/${id}`, 0)
    if (trigger) run.trigger = trigger
    Object.assign(run, {phased:true, sandbox:project.sandbox ?? 'none', followUpOf:id, prNumber:root.changes.pr_number})
    for (const p of run.phases) p.status='pending'
    return this.attach(await this.runner.followUp(project, id, input), run, project)
  }
  async resume(id: string, body: unknown) {
    const limits = limitsFrom(body)
    const entry = this.entries.get(id)
    if (!entry) throw new NotFoundException('找不到这次运行。')
    refreshCheckpoint(this.runner.home, entry)
    if (!entry.run.checkpoint || this.resuming.has(id)) throw new ConflictException('这次运行没有可用的续跑检查点。')
    let project: Project
    try { project = this.projects.require(entry.run.repoId) } catch { throw new ConflictException('项目尚未注册或已移出白名单。') }
    if (project.sandbox === 'docker' && entry.run.sandbox !== 'docker') {
      throw new ConflictException('此检查点使用宿主机执行，当前项目要求 Docker 隔离。')
    }
    if (entry.run.resumeBudget) checkBudget(entry.run.resumeBudget, limits)
    this.resuming.add(id)
    try { return await this.attach(await this.runner.resume(id, limits, project), entry.run, project, entry) }
    finally { this.resuming.delete(id) }
  }
  private attach(child: ChildProcessWithoutNullStreams, run: Run, project: Project, previous?: Entry): Promise<{id:string}> {
    this.children.add(child)
    // Drain diagnostics: arbitrary runner/provider stderr may contain credentials.
    child.stderr.resume()
    child.stdin.on('error', err => console.warn('runner stdin:',err.message))
    return new Promise((accept,reject) => {
      let entry: Entry | undefined
      let terminal = false
      const failure = (message:string) => {
        clearTimeout(timer)
        if (terminal || entry?.cancelling || (entry && run.finishedAt)) return
        terminal = true
        if (!entry) reject(previous ? new ConflictException(message) : new BadGatewayException(`runner 启动失败：${message}`))
        else {
          this.drain(entry)
          if (existsSync(entry.reportPath)) finish(run, readJson(entry.reportPath))
          end(run,'failed',message)
          this.changed(entry)
        }
      }
      const timer = setTimeout(() => {
        failure('等待 run_started 超时。')
        void this.runner.stop(child).catch(err => console.error(err))
      },30000)
      child.on('error', err => failure(err.message))
      child.on('close', code => {
        this.children.delete(child)
        failure(`runner 已退出（${code}），没有返回完成事件。`)
        if (entry?.child === child) entry.child = undefined
      })
      createInterface({input:child.stdout,crlfDelay:Infinity}).on('line', line => {
        let data
        try { data = JSON.parse(line) } catch { console.warn('runner stdout 出现非 JSON 行。'); return }
        if (terminal || entry?.cancelling || (entry && run.finishedAt) || !data || data.schema_version !== 1) return
        try {
          if (data.type === 'error') return failure(String(data.error))
          if (data.type === 'run_started' && !entry) {
            const id = data.run_id
            if (typeof id !== 'string' || !/^[\w-]+$/.test(id) || (previous ? id !== previous.run.id : this.entries.has(id))) throw new Error('run_id 无效。')
            const worktree = join(this.runner.home,'worktrees',id)
            const localReview = Boolean(run.followUpOf && data.worktree === null && data.workspace === null)
            const dir = localReview ? join(this.runner.home,'follow-up-runs',id) : join(worktree,'.puffin/runs',id)
            const tracePath = join(dir,'trace.jsonl')
            if (resolve(data.trace_path) !== tracePath || resolve(data.run_dir) !== dir || (!localReview && (resolve(data.workspace) !== worktree || resolve(data.worktree.path) !== worktree || data.worktree.branch !== `puffin/${id}`))) throw new Error('runner 工件路径无效。')
            if (previous) {
              delete run.finishedAt; delete run.delivery; delete run.finalAnswer; delete run.checkpoint; delete run.resumeBudget; delete run.prBody
            }
            Object.assign(run,{id,baseSha:data.worktree?.base_sha ?? run.baseSha,status:'running'})
            if(!run.phased)run.phases[2].status = 'running'
            this.projects.observe(run.repoId,run.baseSha)
            entry = previous ?? {run,worktree,tracePath,reportPath:join(dir,'report.json')}
            Object.assign(entry, {child, pid:child.pid})
            this.watch(entry)
            this.entries.set(id,entry)
            this.changed(entry)
            clearTimeout(timer)
            accept({id})
          } else if (data.type === 'run_finished' && entry && data.run_id === run.id) {
            this.drain(entry)
            const report=project.url || run.phased ? readJson(entry.reportPath) : {}
            finish(run,{...report,...data} as Finish)
            if (project.url) readDraft(entry)
            this.changed(entry)
            terminal = true
          }
        } catch(err) { failure(String(err)); void this.runner.stop(child).catch(console.error) }
      })
    })
  }
  async cancel(id:string) {
    const entry = this.entries.get(id)
    if (!entry) throw new NotFoundException('找不到这次运行。')
    if (!entry.child && !entry.run.finishedAt) throw new ConflictException('网关重启后只能观察这次运行。')
    if (!entry.child || entry.run.finishedAt || entry.cancelling) throw new ConflictException('运行已经结束。')
    entry.cancelling = true
    try { await this.runner.stop(entry.child) } finally { entry.cancelling = false }
    this.drain(entry)
    end(entry.run,'cancelled','运行被取消。已有的改动留在 worktree 里，没有提交。')
    this.changed(entry)
  }
  async onApplicationShutdown() {
    for (const entry of this.entries.values()) if (!entry.child) clearInterval(entry.poll)
    await Promise.allSettled([...this.children].map(child => this.runner.stop(child)))
  }
}
