import { test } from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { listen } from '../main.js'
import { fixture, until } from '../run/fixture.js'
import { newRun, type Run } from '../run/model.js'
import { TraceTail, appendStep } from '../events/trace.js'
import { classify, measure, aggregate, failures } from './metrics.js'
import { RunMetrics } from './store.js'
import { testDirectory } from '../run/test-temp.js'

function sample():Run {
  return {...newRun({repoId:'local/demo',approvalMode:'auto',publish:false,task:'demo'},'main',10), id:'example', status:'delivered_local',createdAt:100,finishedAt:250}
}
test('each failure and first matching incident',()=>{
  for(const code of failures) assert.equal(classify(sample(),{stopReason:code}),code)
  const run=sample()
  run.status='cancelled';run.verification={rounds:[],suspicious:false,status:'failed',maxFixRounds:2,test_command:'check',testsBefore:0}
  assert.equal(classify(run,{}),'verification_failed')
  assert.equal(classify(run,{stopReason:'plan_rejected'}),'plan_rejected')
  delete run.verification
  run.delivery={kind:'local',reason:'网关重启时运行被中断'}
  assert.equal(classify(run,{}),'cancelled');run.status='failed';assert.equal(classify(run,{}),'interrupted')
})
test('fixed artifacts yield model and tool durations, phase costs, approval wait and child count',t=>{
  const dir=testDirectory(t,'puffin-metric-'), tracePath=join(dir,'trace.jsonl'),reportPath=join(dir,'report.json')
  const run=sample()
  run.team={enabled:true,children:[{runId:'child',subtaskId:'a',kind:'edit',status:'completed',steps:2,tokens:45,changedFiles:[],merged:true}]}
  Object.assign(run.phases[2],{startedAt:100,finishedAt:180,steps:3,tokens:99})
  run.approvals.push({id:'a',runId:run.id,category:'plan',title:'',detail:'',requestedAt:140,decidedAt:165,timeoutSec:5,status:'approved'})
  writeFileSync(tracePath,[{event:'model_parsed',duration_ms:12},{event:'tool_executed',name:'read_file',duration_ms:4,tool_status:'error'},
    {event:'run_finished',run_duration_ms:30},{event:'run_finished',run_duration_ms:80}].map(e=>JSON.stringify({...e,created_at:new Date(160).toISOString()})).join('\n')+'\n')
  writeFileSync(reportPath,JSON.stringify({run_id:run.id,budget:{steps:5,tokens:230},stop_reason:'completed'}))
  new TraceTail(tracePath).read(e=>appendStep(run,e),true)
  const store=new RunMetrics(),entry={run,tracePath,reportPath,worktree:dir}, row=store.get(entry)
  assert.equal(row,store.get(entry));assert.equal(run.steps[0].durationMs,12)
  assert.deepEqual([row.steps,row.tokens,row.durationMs,row.children,row.approvalWaitMs],[5,230,110,1,25])
  assert.deepEqual(row.tools,[{name:'read_file',calls:1,errors:1,durationMs:4}]);assert.equal(row.phases[2].durationMs,80)
  const child={...row,id:'child',parentId:row.id}
  const summary=aggregate([row,child,{...row,repoId:'other'},{...row,createdAt:-100*86400000}], '7d',run.repoId,300)
  assert.equal(summary.count,1);assert.equal(summary.deliveryRate,1);assert.equal(summary.tokens.p90,230)
  assert.equal(measure(run).approvals,1)
})
test('read-only query validation and replay after restart',async t=>{
  const f=await fixture(t,'changed'); const {run}=await f.create(); await until(()=>run.finishedAt)
  async function read(base:string,path:string) { const response=await fetch(base+path); assert.equal(response.status,200); return response.json() }
  const path=`/runs/${run.id}/metrics`;const before=await read(f.url,path)
  for(const query of ['range=8d','range=all&range=7d','unused=x','repo=invalid']) assert.equal((await fetch(`${f.url}/metrics?${query}`)).status,400)
  assert.equal((await fetch(`${f.url}/runs/missing/metrics`)).status,404)
  assert.equal((await fetch(`${f.url}${path}?x=1`)).status,400)
  const summary=await read(f.url,'/metrics?range=7d&repo=local/sample');assert.equal(summary.count,1)
  const next=await listen(0);t.after(()=>next.close());const addr=next.getHttpServer().address(); assert.ok(addr&&typeof addr==='object')
  assert.deepEqual(await read(`http://127.0.0.1:${addr.port}/api`,path),before)
})
