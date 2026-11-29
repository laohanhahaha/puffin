import type { Instance } from '../../../gateway/src/workflows/contract'
import type { Definition } from '../../../gateway/src/workflows/contract'
import { MockGateway } from './gateway'
import { gateway } from '../store'
import example from '../../../demo/workflows/fix-and-review.json'

export const demoWorkflow=example as Definition
export const mockFlows:Instance[]=[]
export function mockStart(repo:string,inputs:Record<string,string>) {
  const id='wf_demo_'+Date.now()
  const first=(gateway as MockGateway).workflowRun(repo,inputs.task,{id,name:demoWorkflow.name,node:'fix'})
  const i:Instance={id,workflow:demoWorkflow.name,repo,inputs,status:'waiting_approval',currentNode:1,createdAt:Date.now(),nodes:[
    {id:'fix',type:'agent',status:'succeeded',runId:first},
    {id:'review',type:'approval',title:'确认已查看演示草稿 PR？',status:'waiting_approval'},
    {id:'round1',type:'agent',status:'pending'}]}
  mockFlows.unshift(i);return i
}
export function mockDecision(i:Instance,action:'approve'|'reject'|'cancel') {
  i.nodes[1].status=action==='approve'?'approved':action==='reject'?'rejected':'cancelled';i.nodes[1].decidedAt=Date.now()
  if(action==='approve') {i.nodes[2].status='succeeded';i.nodes[2].runId=(gateway as MockGateway).workflowRun(i.repo,'处理评审意见',{id:i.id,name:i.workflow,node:'round1'},i.nodes[0].runId);i.currentNode=3}
  i.status=action==='approve'?'succeeded':action==='reject'?'failed':'cancelled';i.finishedAt=Date.now();return {...i}
}
