import { GitHubAuthService } from '../github/auth.js'
import { Injectable } from '@nestjs/common'
import { Projects, type Project } from '../project/projects.js'
import { Runs } from '../run/runs.js'
import { Runner } from '../run/runner.js'
import type { Run } from '../run/model.js'
import { gitlabId } from '../project/gitlab.js'
import { TriggerApi, PollError } from './api.js'
import { TriggerStore, type PollState } from './store.js'
import { commentCommand, labelActor, triggerUsers, type TriggerSource } from './policy.js'

interface Issue {number:number; state:string; title:string; body?:string; pull_request?:unknown}
interface LabelEvent {id:number; event:string; label?:{name:string}; actor?:{login:string}; created_at:string}
interface Comment {id:number; body:string; user:{login:string}; author_association:string; issue_url:string; created_at:string}
interface Status {enabled:boolean; label:string; lastPoll?:number; lastRun?:string; error?:string}

@Injectable()
export class Triggers {
  private timer?:NodeJS.Timeout
  private busy = false
  private readonly users = triggerUsers(process.env.PUFFIN_TRIGGER_USERS)
  private readonly startTime = new Date().toISOString()
  private readonly backoff = new Map<string,{until:number; delay:number}>()
  private store?:TriggerStore
  private api?:TriggerApi
  private readonly interval = Math.max(15,Number(process.env.PUFFIN_TRIGGER_POLL_SEC) || 60)*1000
  constructor(private readonly projects:Projects, private readonly runs:Runs, private readonly runner:Runner, private readonly auth:GitHubAuthService) {}
  private eligible(p:Project) { return Boolean(p.url && !gitlabId(p.id) && p.triggers && p.sandbox === 'docker' && this.projects.isAllowed(p.id) && this.users.size) }
  onApplicationBootstrap() {
    for (const p of this.projects.configured()) {
      if (gitlabId(p.id)) continue
      const enabled = this.auth.status().source==='oauth' && !!p.permissions && this.eligible(p)
      const status:Status = {enabled, label:p.triggers?.label ?? 'puffin'}
      if (p.triggers && !enabled) { status.error=this.auth.status().source==='none'?'需要连接 GitHub App':'需要配置授权用户、白名单和 Docker 远程项目'; console.info(`${p.id} 的事件触发已关闭`) }
      this.projects.triggerStatus.set(p.id,status)
    }
    if (!this.projects.configured().some(p=>this.eligible(p) || (this.auth.client && p.triggers && p.sandbox==='docker' && this.users.size))) return
    this.store = new TriggerStore(this.runner.home)
    this.api = new TriggerApi(process.env.PUFFIN_GITHUB_API, ()=>this.auth.getValidToken())
    void this.poll()
    this.timer = setInterval(()=>void this.poll(),this.interval)
    this.timer.unref()
  }
  onApplicationShutdown() { clearInterval(this.timer) }
  async poll() {
    if (this.busy || !this.store || !this.api) return
    this.busy=true
    try {
      for (const project of this.projects.configured()) {
        if (!project.triggers || gitlabId(project.id)) continue
        const eligible=this.eligible(project) && this.auth.status().source==='oauth' && !!project.permissions
        const status=this.projects.triggerStatus.get(project.id)!
        status.enabled=eligible
        if (!eligible) {
          status.error=this.auth.status().source==='none'?'需要连接 GitHub App':'需要已授权的 Docker 仓库、白名单和触发用户'
          continue
        }
        const prior=this.backoff.get(project.id)
        if (prior && prior.until>Date.now()) continue
        const state=this.store.forProject(project.id,this.startTime)
        status.lastRun ??= state.lastRun
        status.lastPoll=Date.now()
        try {
          await this.pollProject(project,state,status)
          this.backoff.delete(project.id)
        } catch (e) {
          status.error=e instanceof PollError ? e.message : '轮询或处理事件失败'
          const delay=Math.max(Math.min(900000,(prior?.delay ?? this.interval/2)*2),e instanceof PollError ? e.retryMs : 0)
          this.backoff.set(project.id,{until:Date.now()+delay,delay})
        } finally {
          state.lastRun=status.lastRun; state.lastPoll=status.lastPoll; state.error=status.error
          this.store.save()
        }
      }
    } finally { this.busy=false }
  }
  private async list<T>(path:string, state?:PollState, key?:string):Promise<T[]> {
    let next:string|undefined=path
    const rows:T[]=[]
    const seen=new Set<string>()
    while(next) {
      if (seen.has(next) || seen.size>=100) throw new Error('分页未完成')
      seen.add(next)
      const page=await this.api!.request(next,{etag:next===path && key ? state?.etags[key] : undefined})
      if (page.unchanged) return []
      if (!Array.isArray(page.data)) throw new Error('事件列表无效')
      rows.push(...page.data)
      if (state && key && next===path && page.etag && !page.next) state.etags[key]=page.etag
      next=page.next
    }
    return rows
  }
  private async pollProject(project:Project,state:PollState,status:Status) {
    delete status.error
    const before=new Date().toISOString(), base=`/repos/${project.id}`, since=encodeURIComponent(state.since)
    const staged={...state,etags:{...state.etags}}
    const issues=await this.list<Issue>(`${base}/issues?labels=${encodeURIComponent(status.label)}&state=open&sort=updated&direction=desc&since=${since}`,staged,'issues')
    for (const issue of issues.filter(i=>!i.pull_request && Number.isSafeInteger(i.number) && i.number>0)) {
      const events=await this.list<LabelEvent>(`${base}/issues/${issue.number}/events`)
      const actor=labelActor(this.users,status.label,events)
      if (actor && Date.parse(actor.created_at)>=Date.parse(state.since)) await this.launch(project,state,status,issue,actor.actor!.login!,'label',actor.id)
    }
    const comments=await this.list<Comment>(`${base}/issues/comments?since=${since}&sort=created&direction=asc`,staged,'comments')
    for (const comment of comments) {
      const command=commentCommand(this.users,comment)
      if (!command || state.seen.includes('comment:'+comment.id) || Date.parse(comment.created_at)<Date.parse(state.since)) continue
      const path=new URL(comment.issue_url).pathname
      const suffix=path.slice((base+'/issues/').length)
      if (!path.startsWith(base+'/issues/') || !/^[1-9]\d*$/.test(suffix)) continue
      const issue=(await this.api!.request(path)).data as Issue
      if (issue.state!=='open' || issue.number!==Number(suffix)) continue
      await this.launch(project,state,status,issue,comment.user.login,issue.pull_request?'pr_comment':'issue_comment',comment.id,command)
    }
    state.since=before; state.etags=staged.etags; this.store!.save()
  }
  private async launch(project:Project,state:PollState,status:Status,issue:Issue,author:string,kind:TriggerSource['kind'],id:number,command='') {
    if (!Number.isSafeInteger(id) || id<1) return
    let rootId:string|undefined
    if (kind==='pr_comment') {
      const pr=(await this.api!.request(`/repos/${project.id}/pulls/${issue.number}`)).data as {head:{ref:string;repo?:{full_name:string}}}
      rootId=pr.head.ref.match(/^puffin\/([\w-]+)$/)?.[1]
      const root=rootId && this.runs.entries.get(rootId)?.run
      if (!root || root.repoId!==project.id || root.delivery?.kind!=='pr' || root.changes?.pr_number!==issue.number || pr.head.repo?.full_name!==project.id) return
    }
    const key=(kind==='label'?'event:':'comment:')+id
    if (!this.store!.claim(state,key)) return
    const source:TriggerSource={kind,issue:issue.number,author,url:`https://github.com/${project.id}/${kind==='pr_comment'?'pull':'issues'}/${issue.number}`}
    const options={approvalMode:project.triggers?.approvalMode ?? 'ask',publish:project.triggers?.publish ?? false}
    const task=[command.slice(0,8000),`#${issue.number} ${issue.title.slice(0,1000)}`,issue.body?.slice(0,8000)].filter(Boolean).join('\n\n')
    const result=rootId ? await this.runs.followUp(rootId,{...options,note:command.slice(0,2000)},source)
      : await this.runs.create({repoId:project.id,task,...options},source)
    status.lastRun=state.lastRun=result.id
    this.store!.save()
    if (project.triggers?.comments===false) return
    const reply=async (text:string) => {
      try { await this.api!.request(`/repos/${project.id}/issues/${issue.number}/comments`,{comment:text+`\n\n<!-- puffin:trigger run=${result.id} -->`}) }
      catch { status.error='触发评论发送失败' }
    }
    await reply(`puffin 已接手：run ${result.id}，${options.approvalMode==='ask'?'等待审批':'正在运行'}。`)
    const done=(run:Run) => {
      if (run.id!==result.id || !run.finishedAt) return
      this.runs.events.off('run',done)
      const number=run.changes?.pr_number
      const reason=run.verification?.status==='failed'?'测试失败':run.syncCheck?.tests==='missing'?'缺少同步测试':'交付停在本地'
      void reply(run.status==='delivered' && number ? `已交付 https://github.com/${project.id}/pull/${number}` : run.status==='delivered_local' ? `已在本地处理，${reason}。` : `运行已结束（${run.status}）。`)
    }
    this.runs.events.on('run',done)
    const current=this.runs.entries.get(result.id)?.run
    if (current) done(current)
  }
}
