import { test } from 'node:test'
import { defaultPython } from './runner.js'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fixture, json, until } from './fixture.js'
import { Runs } from './runs.js'
import { listen } from '../main.js'
import { newRun } from './model.js'

for(const scene of ['changed','empty','failed','stopped','commit-error','commit-error-stopped','missing','error','exit']) test(`runner finish: ${scene}`,async t=>{
  const f=await fixture(t,scene)
  const {run,worktree,tracePath}=await f.create();await until(()=>run.finishedAt)
  const argv=json(join(dirname(tracePath),'argv.json'));assert.deepEqual(argv.slice(-2),['--','--approval auto']);assert.equal(argv[argv.indexOf('--approval')+1],'ask')
  assert.equal(run.status,['changed','empty'].includes(scene)?'delivered_local':'failed')
  if(scene.startsWith('commit-error')) {
    assert.ok(run.delivery!.reason.includes('签名失败') && run.delivery!.reason.includes(worktree));assert.deepEqual(run.delivery!.manualCommands,[`git -C "${worktree}" status`]);assert.deepEqual(run.changes!.changed_files,[])
    if(scene.endsWith('stopped')) assert.match(run.delivery!.reason,/fixture_stop/)
  } else if(scene==='missing') assert.match(run.delivery!.reason,/runner 没有返回变更摘要/)
  else if(scene==='empty') assert.match(run.delivery!.reason,/没有产生改动/)
  else if(scene==='failed'||scene==='stopped') assert.match(run.delivery!.reason,/fixture_stop/)
  else if(scene==='error') assert.match(run.delivery!.reason,/模型错误/)
  else if(scene==='exit') assert.match(run.delivery!.reason,/3/)
  else assert.equal(run.changes!.head_sha,'123456789')
})
for(const scene of ['early-error','early-exit']) test(`before run_started: ${scene}`,async t=>{
  const f=await fixture(t,scene);const res=await f.post('/runs',f.input);assert.equal(res.status,502);assert.match((await res.json()).error,/runner/)
})
test('validation and server allowlist run before spawn',async t=>{
  const f=await fixture(t,'changed');assert.equal(newRun({...f.input,approvalMode:'ask'},'HEAD',6).status,'queued')
  for(const patch of [{base:'-x'},{base:'x@x'},{approvalMode:'ok'},{task:'x'.repeat(4001)},{runnerArgs:[]},{provider:'scripted'}]) assert.equal((await f.post('/runs',{...f.input,...patch})).status,400)
  assert.equal((await f.post('/runs',{...f.input,repoId:'local2/x'})).status,403)
  assert.equal((await f.post('/runs',{...f.input,repoId:'local/unknown'})).status,404)
})
test('cancel terminates the child tree and keeps cancelled status',async t=>{
  const f=await fixture(t,'slow');const e=await f.create();const pidFile=join(dirname(e.tracePath),'child.pid')
  await until(()=>existsSync(pidFile));const pid=Number(readFileSync(pidFile));process.kill(pid,0)
  assert.equal((await f.post(`/runs/${e.run.id}/cancel`,{})).status,201)
  await until(()=>{try {process.kill(pid,0);return false} catch{return true}})
  await until(()=>!e.child);assert.equal(e.run.status,'cancelled')
})
test('restore delivered history and mark interrupted run',async t=>{
  const f=await fixture(t,'changed');const e=await f.create();await until(()=>e.run.finishedAt)
  const path=join(f.home,'gateway/runs.json');const rows=json(path)
  rows.push({...rows[0],id:'lost',status:'running',finishedAt:undefined,pid:Number.MAX_SAFE_INTEGER,reportPath:join(f.home,'lost.json'),tracePath:join(f.home,'lost-trace')});writeFileSync(path,JSON.stringify(rows))
  const again=await listen(0);t.after(()=>again.close());const runs=again.get(Runs).entries
  assert.equal(runs.get(e.run.id)?.run.changes?.head_sha,'123456789');assert.equal(runs.get('lost')?.run.status,'failed');assert.match(runs.get('lost')!.run.delivery!.reason,/重启时运行被中断/)
})
test('restart observes a live runner until its report arrives without taking over stdin', async t => {
  const f = await fixture(t, 'approval')
  const original = await f.create()
  await until(() => original.run.status === 'awaiting_approval')
  const current = await listen(0)
  t.after(() => current.close())
  const restored = current.get(Runs).entries.get(original.run.id)!
  assert.equal(restored.run.status, 'awaiting_approval')
  assert.equal(restored.run.approvals[0].status, 'pending')
  assert.equal(restored.child, undefined)
  const id = original.run.approvals[0].id
  const addr = current.getHttpServer().address()
  assert.ok(addr && typeof addr !== 'string')
  const decide = () => fetch(`http://127.0.0.1:${addr.port}/api/approvals/${id}`, {method:'POST', headers:{'Content-Type':'application/json','X-Puffin-Client':'web'}, body:JSON.stringify({approve:true})})
  const cancel = () => fetch(`http://127.0.0.1:${addr.port}/api/runs/${original.run.id}/cancel`, {method:'POST', headers:{'Content-Type':'application/json','X-Puffin-Client':'web'}, body:'{}'})
  assert.equal((await decide()).status, 409)
  assert.equal((await cancel()).status, 409)
  assert.equal(restored.run.approvals[0].status, 'pending')
  assert.equal((await f.post(`/approvals/${id}`, {approve: true})).status, 201)
  await until(() => restored.run.finishedAt)
  assert.equal(restored.run.status, 'delivered_local')
  assert.equal(restored.run.changes?.head_sha, original.run.changes?.head_sha)
  assert.equal(restored.run.approvals[0].status, 'approved')
})

test('default interpreter follows the runner platform', () => {
  assert.equal(defaultPython('C:/puffin', 'win32'), String.raw`C:\puffin\.venv\Scripts\python.exe`)
  assert.equal(defaultPython('/puffin', 'linux'), '/puffin/.venv/bin/python')
})
