// Protocol fixture. Only test configuration selects the scenario and the executable.
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
const argv = process.argv.slice(2)
const scene = process.env.STUB_SCENE || 'changed'
const id = 'stub_' + randomUUID()
const workspace = join(process.env.PUFFIN_HOME, 'worktrees', id)
const dir = join(workspace, '.puffin/runs', id)
const trace = join(dir, 'trace.jsonl')
const report = join(dir, 'report.json')
const send = (type, fields = {}) => console.log(JSON.stringify({type,schema_version:1,run_id:id,...fields}))
const event = (name, fields = {}) => appendFileSync(trace, JSON.stringify({event:name,created_at:new Date().toISOString(),...fields})+'\n')
if (scene === 'early-error') { send('error',{error:'fixture 启动失败'}); process.exit(1) }
if (scene === 'early-exit') process.exit(2)
mkdirSync(dir,{recursive:true})
writeFileSync(join(dir,'argv.json'),JSON.stringify(argv))
send('run_started',{workspace,run_dir:dir,trace_path:trace,worktree:{path:workspace,branch:`puffin/${id}`,base_sha:'abc'}})
if (scene === 'error') { send('error',{error:'fixture 模型错误'}); process.exit(1) }
if (scene === 'exit') process.exit(3)
if (scene === 'slow') {
  const child=spawn(process.execPath,['-e','setInterval(()=>{},1000)'],{stdio:'ignore',windowsHide:true})
  writeFileSync(join(dir,'child.pid'),String(child.pid))
  await new Promise(() => {})
}
if (scene === 'trace') await delay(350)
event('run_started')
if (scene === 'trace') {
  const line=JSON.stringify({event:'tool_executed',created_at:new Date().toISOString(),name:'read_file',args:{path:'中文'},result:'result',tool_status:'ok'})
  appendFileSync(trace,line.slice(0,15)); await delay(400); appendFileSync(trace,line.slice(15)+'\n')
}
let planRejected = false
if (['approval','publish','plan'].includes(scene)) {
  if (scene === 'plan') event('phase_started',{phase:'plan',status:'running',stepLimit:8})
  const approval = {id:'appr_'+id,run_id:id,category:scene==='approval'?'tool':scene,tool:scene==='plan'?'plan':'write_file',title:scene==='plan'?'approve plan':'approve write_file',detail:'写样例',args:{path:'sample.txt'},requested_at:new Date().toISOString()}
  event('approval_requested',approval)
  const reader=createInterface({input:process.stdin})
  const line=await new Promise(resolve=>reader.once('line',resolve))
  writeFileSync(join(dir,'reply.txt'),line+'\n')
  reader.close(); process.stdin.pause()
  event('approval_decided',{id:approval.id,decision:line==='y'?'approved':'rejected'})
  if(scene==='plan') {
    planRejected = line !== 'y'
    event('phase_finished',{phase:'plan',status:planRejected?'blocked':'done',steps:1,tokens:24})
  } else if(scene==='publish') event('publish_decision',{decision:line==='y'?'approved':'rejected',reason:'审批决定'})
  else event('tool_executed',{name:'write_file',args:approval.args,result:'tool output',tool_status:line==='y'?'ok':'rejected',tool_error_code:line==='y'?'':'approval_denied'})
}
const summary={base_sha:'abc',worktree_path:workspace,branch:`puffin/${id}`,changed_files:[]}
if (['commit-error','commit-error-stopped'].includes(scene)) summary.commit_error='签名失败'
else if (scene !== 'empty' && !planRejected) summary.head_sha='123456789'
const result={status:scene==='stopped'||scene==='commit-error-stopped'?'stopped':scene==='failed'?'failed':'completed',stop_reason:'fixture_stop',final_answer:'结束',change_summary:scene==='missing'?null:summary}
if (planRejected) Object.assign(result,{status:'stopped',stop_reason:'plan_rejected'})
event('worktree_commit',{status:summary.commit_error?'failed':summary.head_sha?'committed':'no_changes',head_sha:summary.head_sha,error:summary.commit_error})
event('run_finished')
writeFileSync(report,JSON.stringify(result))
send('run_finished',{...result,report_path:report})
