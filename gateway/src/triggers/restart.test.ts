import 'reflect-metadata'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import {join} from 'node:path'
import {test} from 'node:test'
import {listen} from '../main.js'
import {Projects} from '../project/projects.js'
import {fixture, grantTestSession, until} from '../run/fixture.js'
import {Runs} from '../run/runs.js'
import {Triggers} from './triggers.js'

test('restarting a polling gateway restores the run and ignores the same comment', async t => {
  const f=await fixture(t,'stub',true)
  const file=join(f.home,'projects.json')
  const [project]=JSON.parse(readFileSync(file,'utf8'))
  writeFileSync(file,JSON.stringify([{...project,sandbox:'docker',triggers:{comments:false}}]))
  let queries=0,stamp=''
  const server=createServer((req,res)=>{
    const path=req.url!.split('?')[0]
    const comment={id:1,body:'/puffin check docs',user:{login:'owner'},author_association:'MEMBER',issue_url:'https://api.github.com/repos/demo-org/sample/issues/1',created_at:stamp}
    if(path.endsWith('/issues/comments')) queries++
    res.setHeader('Content-Type','application/json')
    res.end(JSON.stringify(path.endsWith('/issues/comments') ? (stamp?[comment]:[]) : path.endsWith('/issues/1') ? {number:1,title:'docs',body:'notes',state:'open'} : []))
  })
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close())
  const addr=server.address();assert.ok(addr && typeof addr!=='string')
  const original=Object.fromEntries(['PUFFIN_TRIGGER_USERS','PUFFIN_GITHUB_API'].map(k=>[k,process.env[k]]))
  t.after(()=>{for(const [k,v] of Object.entries(original)) {if(v===undefined)delete process.env[k];else process.env[k]=v}})
  Object.assign(process.env,{PUFFIN_TRIGGER_USERS:'owner',PUFFIN_GITHUB_API:`http://127.0.0.1:${addr.port}`})
  const first=await listen(0)
  try {
    assert.equal(queries,0);assert.match(first.get(Projects).triggerStatus.get(project.id)?.error ?? '',/连接 GitHub App/)
    grantTestSession(t,first);await first.get(Triggers).poll()
    const stored=join(f.home,'gateway/triggers.json')
    await until(()=>queries===1 && existsSync(stored) && JSON.parse(readFileSync(stored,'utf8'))[project.id]?.lastPoll)
    const runs=first.get(Runs)
    runs.create=async (_input,source)=>{assert.equal(source?.issue,1);return {id:'run-fixture'}}
    stamp=new Date().toISOString()
    await first.get(Triggers).poll()
    assert.equal(first.get(Projects).triggerStatus.get(project.id)?.lastRun,'run-fixture')
  } finally {await first.close()}
  const before=queries
  const second=await listen(0);t.after(()=>second.close())
  grantTestSession(t,second);await second.get(Triggers).poll()
  await until(()=>queries>before)
  assert.equal(second.get(Projects).triggerStatus.get(project.id)?.lastRun,'run-fixture')
  assert.equal(second.get(Runs).all().length,0)
  const fileText=readFileSync(join(f.home,'gateway/triggers.json'),'utf8')
  assert.deepEqual(JSON.parse(fileText)[project.id].seen,['comment:1'])
  assert.ok(!fileText.includes('ghu_gateway_fixture'))
})
