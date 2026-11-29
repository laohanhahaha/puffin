export type FlowNode = {id:string; type:'approval'; title:string} | {
  id:string; type:'agent'; mode:'run'|'follow_up'; of?:string; task?:string; note?:string
  approvalMode:'auto'|'ask'|'never'; publish:boolean; continueWhen:'delivered'|'finished'
}
export interface Definition {name:string; description:string; inputs:Record<string,{maxLength:number}>; nodes:FlowNode[]}

export type Status='running'|'waiting_approval'|'succeeded'|'failed'|'cancelled'
export interface Instance {
  id:string; workflow:string; repo:string; inputs:Record<string,string>; status:Status; currentNode:number
  nodes:{id:string; type:FlowNode['type']; status:string; runId?:string; title?:string; decidedAt?:number}[]
  createdAt:number; finishedAt?:number; reason?:string
}
