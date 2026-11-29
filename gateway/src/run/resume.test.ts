import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, writeFileSync, renameSync } from 'node:fs'
import { createServer } from 'node:http'
import { delimiter, dirname, join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { listen } from '../main.js'
import { Approvals } from '../approval/approvals.js'
import { Projects } from '../project/projects.js'
import { fixture, grantTestSession, pythonAvailable, until } from './fixture.js'
import { Runs } from './runs.js'

for (const mode of ['budget','cancel']) test(`resume ${mode} to a draft PR`, {skip:!pythonAvailable()}, async t => {
  const drafts: unknown[] = []
  const api = createServer(async (req,res) => {
    let body = ''; for await (const chunk of req) body += chunk
    drafts.push(JSON.parse(body)); res.writeHead(201, {'Content-Type':'application/json'})
    res.end(JSON.stringify({number:10,html_url:process.env.PUFFIN_GITHUB_API+'/pull/10'}))
  })
  api.listen(0,'127.0.0.1'); await once(api,'listening'); t.after(()=>api.close())
  const addr = api.address(); assert.ok(addr && typeof addr==='object')
  process.env.PUFFIN_GITHUB_API=`http://127.0.0.1:${addr.port}`
  process.env.PATH=dirname(process.env.PUFFIN_PYTHON!)+delimiter+process.env.PATH
  const f=await fixture(t,'real',true,true)
  writeFileSync(join(f.repo,'test_value.py'),'from value import x\ndef test_value(): assert x == 2\n')
  writeFileSync(join(f.repo,'value.py'),'x=1\n'); writeFileSync(join(f.repo,'pyproject.toml'),'')
  writeFileSync(join(f.repo,'.gitignore'),'__pycache__/\n.pytest_cache/\n')
  f.git('add','.'); f.git('commit','-qm','sample'); f.git('push',pathToFileURL(f.bare).href,'main')
  const plan={goal:'fix value',subtasks:[{id:'s1',title:'fix',files:['value.py'],acceptance:'tests pass',status:'pending'}],test_command:'python -m pytest -q',docs_to_update:[]}
  writeFileSync(join(f.home,'steps.json'),JSON.stringify({plan:[JSON.stringify(plan)],execute:{s1:['<tool>{"name":"write_file","args":{"path":"value.py","content":"x=2\\n"}}</tool>','<final>ok</final>']},sync:['<final>{"tests_reason":"Existing assertion covers the change"}</final>']}))
  if(mode==='budget') f.app.get(Projects).require(f.input.repoId).runnerArgs!.push('--max-run-steps','1')
  f.input.publish=true
  let entry=await f.create()
  const route=`/runs/${entry.run.id}/resume`
  for(const body of [{task:'x'},{maxRunSteps:1.5},{maxRunSteps:100001},{maxRunTokens:50000001}]) assert.equal((await f.post(route,body)).status,400)
  assert.equal((await f.post('/runs/no-such-run/resume',{})).status,404)
  assert.equal((await f.post(route,{})).status,409)
  await until(()=>entry.run.approvals.some(a=>a.category==='plan'&&a.status==='pending'),20000)
  await f.post(`/approvals/${entry.run.approvals.at(-1)!.id}`,{approve:true})
  if(mode==='cancel') {
    await until(()=>entry.run.approvals.some(a=>a.category==='tool'&&a.status==='pending'),20000)
    assert.equal((await f.post(`/runs/${entry.run.id}/cancel`,{})).status,201)
  }
  await until(()=>entry.run.finishedAt,20000)
  assert.ok(entry.run.checkpoint)
  let app=f.app
  let runs=app.get(Runs)
  if(mode==='budget') {
    assert.equal((await f.post(route,{})).status,400)
    const projectRules = f.app.get(Projects).allowlist
    const previousRules = projectRules.splice(0)
    try { assert.equal((await f.post(route,{maxRunSteps:50})).status,409) }
    finally { projectRules.push(...previousRules) }
    const reportBytes = readFileSync(entry.reportPath)
    const report = JSON.parse(reportBytes.toString('utf8'))
    writeFileSync(entry.reportPath, JSON.stringify({...report, stop_reason:'plan_rejected'}))
    try { assert.equal((await f.post(route,{maxRunSteps:50})).status,409) }
    finally { writeFileSync(entry.reportPath,reportBytes) }
    const boundary=join(f.home,'phase-runs',entry.run.id,'boundary.json'); renameSync(boundary,boundary+'.saved')
    try { assert.equal((await f.post(route,{maxRunSteps:50})).status,409) } finally {renameSync(boundary+'.saved',boundary)}
    const restored=await listen(0); grantTestSession(t,restored); t.after(()=>restored.close()); app=restored; runs=app.get(Runs)
    entry=runs.entries.get(entry.run.id)!; assert.ok(entry.run.checkpoint)
  }
  const prior=entry.run.steps.map(s=>s.title)
  await runs.resume(entry.run.id,mode==='budget'?{maxRunSteps:50}:{})
  for(let i=0;i<8 && !entry.run.finishedAt;i++) {
    await until(()=>entry.run.finishedAt || entry.run.approvals.some(a=>a.status==='pending'),30000)
    const approval=entry.run.approvals.find(a=>a.status==='pending')
    if(approval) app.get(Approvals).resolve(approval.id,'approved')
  }
  assert.equal(entry.run.status,'delivered',entry.run.delivery?.reason); assert.equal(drafts.length,1)
  assert.deepEqual(entry.run.steps.slice(0,prior.length).map(s=>s.title),prior)
  assert.equal(entry.run.steps.filter(s=>s.title==='从检查点续跑').length,1)
  assert.equal(entry.run.steps.filter(s=>s.title==='开始运行').length,1)
  assert.equal(entry.run.checkpoint,undefined)
  assert.equal(JSON.parse(readFileSync(entry.reportPath,'utf8')).run_id,entry.run.id)
})
