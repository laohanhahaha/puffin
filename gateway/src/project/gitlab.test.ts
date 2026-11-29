import 'reflect-metadata'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Projects, allowed } from './projects.js'
import { Runs } from '../run/runs.js'
import { fixture, pythonAvailable, until } from '../run/fixture.js'
import { listen } from '../main.js'

test('GitLab allowlist selects the full registered project',()=>{
  const id='gitlab.com/company/tools/example'
  assert.ok(allowed(id,[id]));assert.equal(allowed(id,['company/*']),false);assert.equal(allowed(id,['gitlab.com/*']),false)
  assert.equal(allowed('unregistered.invalid/company/tools/example',['unregistered.invalid/company/tools/example']),false)
})
test('draft MR card from local Git and loopback API; follow-up and triggers disabled',{skip:!pythonAvailable()},async t=>{
  const f=await fixture(t,'real',false,false)
  const path='group/sub/demo', id='127.0.0.1/'+path
  const api=createServer(async(req,res)=>{
    let body='';for await(const item of req)body+=item
    assert.ok(req.headers.authorization);assert.equal(req.url,'/api/v4/projects/group%2Fsub%2Fdemo/merge_requests');assert.ok(JSON.parse(body).title.startsWith('Draft: '))
    res.writeHead(201,{'Content-Type':'application/json'});res.end(JSON.stringify({iid:8,web_url:`${process.env.PUFFIN_GITLAB_URL}/${path}/-/merge_requests/8`}))
  });api.listen(0,'127.0.0.1');await once(api,'listening');t.after(()=>api.close());const addr=api.address();assert.ok(addr&&typeof addr==='object')
  const remotes=join(f.home,'remotes'), bare=join(remotes,path);mkdirSync(join(remotes,'group/sub'),{recursive:true});f.git('clone','-q','--bare',f.repo,bare);f.git('--git-dir',bare,'config','uploadpack.allowFilter','true')
  Object.assign(process.env,{PUFFIN_GITLAB_URL:`http://127.0.0.1:${addr.port}`,PUFFIN_GITLAB_TOKEN:'offline-gitlab-fixture',PUFFIN_GITLAB_GIT_BASE:pathToFileURL(remotes).href,PUFFIN_REPO_ALLOWLIST:id})
  const file=process.env.PUFFIN_PROJECTS!,project=JSON.parse(readFileSync(file,'utf8'))[0];delete project.path;Object.assign(project,{id,url:'https://'+id,triggers:{label:'puffin'}});writeFileSync(file,JSON.stringify([project]))
  const app=await listen(0);t.after(()=>app.close());const service=app.get(Runs);assert.equal(app.get(Projects).repos()[0].triggerStatus,undefined)
  const {id:runId}=await service.create({...f.input,repoId:id,publish:true,approvalMode:'auto'});const run=service.entries.get(runId)!.run;await until(()=>run.finishedAt,60000)
  assert.equal(run.delivery?.kind,'pr',run.delivery?.reason);assert.equal(run.changes?.provider,'gitlab');assert.equal(run.changes?.pr_number,8)
  await assert.rejects(service.followUp(runId,{approvalMode:'auto',publish:true}),/GitLab 暂不支持/)
})
