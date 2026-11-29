import type { Repo, Run, TeamChild } from '../types'
import { newRun } from './engine'

export function teamReplay(repo:Repo, at:number):Run[] {
  const options={base:repo.defaultBranch, publish:false, approvalMode:'auto' as const}
  const parent=newRun('run_demo_team',repo,'并行核对分页接口与文档',options,at)
  const ids=['api','docs']
  const names=['检查分页接口','核对 API 文档']
  const files=['src/invoices.ts','docs/api.md']
  const findings=['分页接口支持游标参数。','文档包含游标分页示例。']
  const children=ids.map((id,i)=>{
    const child=newRun(`${parent.id}-${id}-01`,repo,names[i],options,at+i)
    child.parentId=parent.id; child.subtaskId=id; child.status='delivered_local'; child.finishedAt=at+1700+i
    child.finalAnswer=findings[i]
    child.steps=[{id:child.id+'-read',phase:'execute',at:at+400+i,kind:'tool',tool:'read_file',title:`读取 ${files[i]}`,status:'ok',output:findings[i]}]
    child.phases.forEach(p=>{p.status=p.id==='execute'?'done':'skipped'})
    return child
  })
  const rows:TeamChild[]=children.map((child,i)=>({runId:child.id,subtaskId:ids[i],kind:'investigate',status:'completed',steps:2,tokens:318+i*36,changedFiles:[],merged:true}))
  parent.team={enabled:true,size:2,batches:[ids],children:rows,findings}
  parent.plan={goal:parent.task,subtasks:ids.map((id,i)=>({id,title:names[i],files:[files[i]],acceptance:'记录调查结论',kind:'investigate',status:'done'})),test_command:repo.profile!.testCommand,docs_to_update:[]}
  parent.status='delivered_local';parent.finishedAt=at+2100;parent.finalAnswer=findings.join('\n')
  parent.phases.forEach(p=>{p.status='done'})
  parent.delivery={kind:'local',reason:'两项调查已完成。'}
  return [parent,...children]
}
