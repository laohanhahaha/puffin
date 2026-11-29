import 'reflect-metadata'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { Projects } from '../project/projects.js'
import { listen } from '../main.js'
import { fixture, pythonAvailable, until } from './fixture.js'
import { Runs } from './runs.js'
import { childArtifacts } from './team.js'
import { testDirectory } from './test-temp.js'

test('child trace must match the registered parent, child and physical directory', t => {
  const home = testDirectory(t,'puffin-team-path-')
  const id = 'run_parent-a-01'
  const valid = childArtifacts(home,'run_parent',id)!
  assert.ok(valid)
  assert.ok(childArtifacts(home,'run_parent',id,valid.tracePath))
  assert.equal(childArtifacts(home,'run_other',id),undefined)
  assert.equal(childArtifacts(home,'run_parent',id,join(home,'elsewhere')),undefined)
  const outside = join(home,'other'); mkdirSync(outside)
  mkdirSync(join(home,'worktrees'))
  symlinkSync(outside,valid.worktree,'junction')
  assert.equal(childArtifacts(home,'run_parent',id,valid.tracePath),undefined)
})

test('Team opens a draft with one commit per task and replays archived children', {skip:!pythonAvailable()}, async t=>{
  const requests: string[]=[]
  const api=createServer(async(req,res)=>{
    let data=''; for await (const chunk of req) data+=chunk
    requests.push(JSON.parse(data).head)
    res.writeHead(201,{'Content-Type':'application/json'})
    res.end(JSON.stringify({number:7, html_url:`${process.env.PUFFIN_GITHUB_API}/pull/7`}))
  })
  api.listen(0,'127.0.0.1'); await once(api,'listening'); t.after(()=>api.close())
  const address=api.address(); assert.ok(address && typeof address==='object')
  process.env.PUFFIN_GITHUB_API=`http://127.0.0.1:${address.port}`
  const f=await fixture(t,'real',true,true,2)
  const subtasks=['a','b','c'].map(id=>({id,title:id,files:[id+'.md'],status:'pending',acceptance:'written',depends_on:id==='c'?['a','b']:[]}))
  const execute=Object.fromEntries(subtasks.map(s=>[s.id,[`<tool>${JSON.stringify({name:'write_file',args:{path:s.files[0],content:s.title}})}</tool>`,'<final>ok</final>']]))
  writeFileSync(join(f.home,'steps.json'),JSON.stringify({plan:[JSON.stringify({goal:'Team docs',subtasks,docs_to_update:[],test_command:'echo 1 passed in 0.01s'})],execute}))
  const response=await f.post('/runs',{...f.input,approvalMode:'auto',publish:true})
  assert.equal(response.status,201)
  const {id}=await response.json()
  const runs=f.app.get(Runs);const parent=runs.entries.get(id)!.run
  await until(()=>parent.finishedAt,90000)
  assert.equal(parent.status,'delivered',JSON.stringify(parent.delivery));assert.equal(requests.length,1)
  assert.deepEqual(f.git('--git-dir',f.bare,'log','--reverse','--format=%s','main..puffin/'+id).split('\n'),['puffin(a): a','puffin(b): b','puffin(c): c'])
  const restarted=await listen(0); t.after(()=>restarted.close())
  for(const row of parent.team!.children!) {
    assert.equal(row.merged,true)
    const child=runs.entries.get(row.runId)!.run
    const recovered=restarted.get(Runs).entries.get(row.runId)!.run
    assert.equal(child.parentId,id);assert.equal(child.subtaskId,row.subtaskId)
    assert.equal(child.steps.filter(s=>s.tool==='write_file').length,1)
    const raw=readFileSync(join(f.home,'archive',row.runId,'runs','trace.jsonl'),'utf8').trim().split('\n').map(line=>JSON.parse(line))
    const expected=raw.flatMap(e=>e.event==='tool_executed'?[`tool:${e.name}`]:e.event==='model_parsed'?['model']:[])
    assert.deepEqual(child.steps.flatMap(s=>s.kind==='tool'?[`tool:${s.tool}`]:s.kind==='model'?['model']:[]),expected)
    assert.deepEqual(child.steps,recovered.steps)
  }
})

test('cancelling a live Team marks each active child cancelled, including after restart', {skip:!pythonAvailable()}, async t=>{
  const f=await fixture(t,'real',false,true,2)
  const project=f.app.get(Projects).require(f.input.repoId)
  project.runnerArgs!.push('--script-delay-ms','1800')
  const subtasks=['left','right'].map(id=>({id,title:id,kind:'investigate',files:[],status:'pending',acceptance:'read'}))
  const execute=Object.fromEntries(subtasks.map(s=>[s.id,['<tool>{"name":"list_files","args":{}}</tool>','<final>ok</final>']]))
  writeFileSync(join(f.home,'steps.json'),JSON.stringify({plan:[JSON.stringify({goal:'inspect',subtasks,docs_to_update:[],test_command:'echo 1 passed'})],execute}))
  const runs=f.app.get(Runs)
  const {id}=await runs.create({...f.input,approvalMode:'auto'})
  const parent=runs.entries.get(id)!.run
  await until(()=>parent.team?.children?.length===2,30000)
  await runs.cancel(id)
  assert.equal(parent.status,'cancelled')
  const restarted=await listen(0);t.after(()=>restarted.close())
  for(const row of parent.team!.children!) {
    assert.equal(row.status,'cancelled')
    assert.equal(runs.entries.get(row.runId)!.run.status,'cancelled')
    assert.equal(restarted.get(Runs).entries.get(row.runId)!.run.status,'cancelled')
  }
})
