import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname,join } from 'node:path'
import { Projects } from '../project/projects.js'
import { Runs } from '../run/runs.js'
import { Runner } from '../run/runner.js'
import type { Run } from '../run/model.js'
import { expand, loadDefinitions, object } from './definitions.js'

import type { Instance, Definition, Status } from './contract.js'

interface Saved { instance:Instance; definition:Definition }
@Injectable()
export class Workflows {
  readonly catalog:ReturnType<typeof loadDefinitions>
  private readonly records=new Map<string,Saved>()
  private readonly active=new Set<string>()
  private readonly index:string
  private stopping=false
  constructor(private readonly runs:Runs, runner:Runner, private readonly projects:Projects) {
    this.catalog=loadDefinitions(runner.home)
    this.index=join(runner.home,'gateway','workflows.json')
    if(existsSync(this.index)) for(const saved of JSON.parse(readFileSync(this.index,'utf8')) as Saved[]) this.records.set(saved.instance.id,saved)
  }
  onApplicationBootstrap() {
    this.runs.events.on('run',this.observe)
    for(const saved of this.records.values()) if(saved.instance.status==='running') void this.advance(saved)
  }
  onApplicationShutdown() { this.stopping=true;this.runs.events.off('run',this.observe) }
  private observe=(run:Run)=>{
    if(!run.finishedAt || this.stopping) return
    for(const saved of this.records.values()) {
      const i=saved.instance
      if(i.status==='running' && i.nodes[i.currentNode]?.runId===run.id) void this.advance(saved)
    }
  }
  list(){return [...this.records.values()].map(r=>r.instance).reverse()}
  private saved(id:string) {
    const saved=this.records.get(id)
    if(!saved) throw new NotFoundException('找不到流程实例。')
    return saved
  }
  get(id:string){return this.saved(id).instance}
  private persist(i:Instance) {
    mkdirSync(dirname(this.index),{recursive:true})
    writeFileSync(this.index+'.tmp',JSON.stringify([...this.records.values()]),'utf8');renameSync(this.index+'.tmp',this.index)
    this.runs.events.emit('workflow',i)
  }
  async start(name:string,body:unknown) {
    const def=this.catalog.definitions.get(name)
    if(!def) throw new NotFoundException('找不到流程定义。')
    if(!object(body) || Object.keys(body).some(k=>!['repo','inputs'].includes(k)) || !object(body.inputs)) throw new BadRequestException('流程实例字段无效。')
    const repo=this.projects.require(body.repo).id
    const input=body.inputs, inputs:Record<string,string>=Object.create(null)
    if(Object.keys(input).some(k=>!Object.hasOwn(def.inputs,k))) throw new BadRequestException('流程输入包含未知字段。')
    for(const [key,spec] of Object.entries(def.inputs)) {
      const value=input[key]
      if(typeof value!=='string' || value.length>spec.maxLength) throw new BadRequestException(`输入 ${key} 最多 ${spec.maxLength} 字。`)
      inputs[key]=Array.from(value).filter(c=>c==='\n' || c==='\t' || (c.charCodeAt(0)>=32 && c.charCodeAt(0)!==127)).join('')
    }
    const i:Instance={id:`wf_${Date.now()}_${randomUUID().slice(0,8)}`,workflow:name,repo,inputs,status:'running',currentNode:0,createdAt:Date.now(),nodes:def.nodes.map(n=>({id:n.id,type:n.type,status:'pending'}))}
    const saved={instance:i,definition:def};this.records.set(i.id,saved);this.persist(i);await this.advance(saved);return i
  }
  private render(i:Instance,template:string,max:number) {
    return expand(template,key=>{
      const [group,id,field]=key.split('.')
      if(group==='inputs')return i.inputs[id]
      const row=i.nodes.find(n=>n.id===id)!, run=row.runId ? this.runs.entries.get(row.runId)?.run : undefined
      switch(field){
        case 'status':return run?.status ?? row.status
        case 'runId':return row.runId ?? ''
        case 'prUrl':return run?.changes?.pr_url ?? ''
        case 'prNumber':return String(run?.changes?.pr_number ?? '')
        case 'branch':return run?.changes?.branch ?? ''
        default:throw Error('流程变量无效')
      }
    },max)
  }
  private finish(i:Instance,status:Status,reason?:string) {
    i.status=status;i.finishedAt=Date.now();i.reason=reason;this.persist(i)
  }
  private async advance(saved:Saved) {
    const i=saved.instance
    if(this.stopping || i.status!=='running' || this.active.has(i.id)) return
    this.active.add(i.id)
    try {
      while(i.status==='running' && !this.stopping) {
        const node=saved.definition.nodes[i.currentNode],row=i.nodes[i.currentNode]
        if(!node) {this.finish(i,'succeeded');return}
        if(node.type==='approval') {
          row.title=this.render(i,node.title,2000);row.status='waiting_approval';i.status='waiting_approval';this.persist(i);return
        }
        if(!row.runId) {
          if(row.status==='starting') throw Error('网关在启动节点时中断，运行状态待核实。')
          row.status='starting';this.persist(i)
          const result=node.mode==='run'
            ? await this.runs.create({repoId:i.repo,task:this.render(i,node.task!,4000),approvalMode:node.approvalMode,publish:node.publish})
            : await this.runs.followUp(i.nodes.find(r=>r.id===node.of)!.runId!,{note:this.render(i,node.note ?? '',2000),approvalMode:node.approvalMode,publish:node.publish})
          row.runId=result.id
          const entry=this.runs.entries.get(result.id)!
          entry.run.workflow={id:i.id,name:i.workflow,node:node.id};this.runs.changed(entry)
          if(this.get(i.id).status==='cancelled') {this.persist(i);if(!entry.run.finishedAt)await this.runs.cancel(result.id);return}
          row.status='running';this.persist(i)
        }
        const run=this.runs.entries.get(row.runId)?.run
        if(!run) throw Error('节点关联的运行记录缺失。')
        if(!run.finishedAt)return
        if(run.delivery?.reason.includes('网关重启时运行被中断')) throw Error('网关重启时运行被中断。')
        if(node.continueWhen==='delivered' && run.status!=='delivered') throw Error(`运行结束状态为 ${run.status}，未满足 delivered 条件。`)
        row.status='succeeded';i.currentNode++;this.persist(i)
      }
    } catch(error) {
      if(i.status==='running'){i.nodes[i.currentNode].status='failed';this.finish(i,'failed',(error as Error).message)}
    } finally {this.active.delete(i.id)}
  }
  async decide(id:string,nodeId:string,body:unknown) {
    if(!object(body) || Object.keys(body).length!==1 || (body.decision!=='approve' && body.decision!=='reject'))throw new BadRequestException('审批决定无效。')
    const saved=this.saved(id),i=saved.instance,row=i.nodes[i.currentNode]
    if(i.status!=='waiting_approval' || row?.id!==nodeId) throw new ConflictException('当前节点没有待处理审批。')
    row.decidedAt=Date.now()
    if(body.decision==='reject'){row.status='rejected';this.finish(i,'failed','人工审批被拒绝。');return i}
    row.status='approved';i.currentNode++;i.status='running';this.persist(i);await this.advance(saved);return i
  }
  async cancel(id:string) {
    const i=this.get(id),row=i.nodes[i.currentNode]
    if(i.finishedAt)throw new ConflictException('流程已经结束。')
    const run=row?.runId ? this.runs.entries.get(row.runId)?.run:undefined
    if(run && !run.finishedAt) {
      this.active.add(i.id)
      try {await this.runs.cancel(run.id)} finally {this.active.delete(i.id)}
    }
    if(row) row.status='cancelled'
    this.finish(i,'cancelled');return i
  }
}
