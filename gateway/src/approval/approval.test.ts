import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fixture, pythonAvailable, until } from '../run/fixture.js'
import { listen } from '../main.js'
import { Runs } from '../run/runs.js'

for(const decision of ['approved','rejected','timed_out']) test(`approval ${decision} writes exactly one line`,async t=>{
  const f=await fixture(t,'approval');const entry=await f.create();const writes:string[]=[]
  const stdin=entry.child!.stdin,write=stdin.write.bind(stdin);t.mock.method(stdin,'write',(chunk:string)=>{writes.push(chunk);return write(chunk)})
  assert.equal((await f.post('/approvals/unknown',{approve:true})).status,404);assert.deepEqual(writes,[])
  await until(()=>entry.run.status==='awaiting_approval');const a=entry.run.approvals[0];const url='/approvals/'+a.id
  assert.equal(a.category,'tool');assert.equal((await f.post(url,{approve:1})).status,400)
  if(decision!=='timed_out') assert.equal((await f.post(url,{approve:decision==='approved'})).status,201)
  await until(()=>entry.run.finishedAt);assert.equal(a.status,decision);assert.ok(a.decidedAt)
  assert.equal((await f.post(url,{approve:true})).status,409);assert.deepEqual(writes,[decision==='approved'?'y\n':'n\n'])
  assert.equal(readFileSync(join(dirname(entry.tracePath),'reply.txt'),'utf8'),writes[0]);assert.equal(entry.run.status,'delivered_local')
  if(decision!=='approved') assert.equal(entry.run.steps.find(s=>s.kind==='tool')?.output,'审批被拒绝')
  const restarted=await listen(0);t.after(()=>restarted.close());assert.deepEqual(restarted.get(Runs).all()[0].approvals,[a])
})
test('real runner scripted approval produces a commit matching git numstat',{skip:pythonAvailable()?false:'PUFFIN_PYTHON 没有指向可用解释器'},async t=>{
  const f=await fixture(t,'real');const entry=await f.create();await until(()=>entry.run.status==='awaiting_approval')
  assert.equal((await f.post('/approvals/'+entry.run.approvals[0].id,{approve:true})).status,201)
  await until(()=>entry.run.finishedAt,12000)
  assert.equal(entry.run.status,'delivered_local');const changes=entry.run.changes!
  assert.equal(f.git('rev-parse','puffin/'+entry.run.id),changes.head_sha)
  assert.deepEqual(changes.changed_files.map(row=>{const f=row as {path:string;additions:number;deletions:number};return `${f.additions}\t${f.deletions}\t${f.path}`}),f.git('diff','--numstat',changes.base_sha,changes.head_sha!).split('\n'))
  assert.equal(entry.run.finalAnswer,'Done');assert.equal(f.git('status','--porcelain'),'')
})
