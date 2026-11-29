import 'reflect-metadata'
import { testDirectory } from './test-temp.js'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { GitHubAuthService } from '../github/auth.js'
import { Projects } from '../project/projects.js'
import { fixture, pythonAvailable, root, until } from './fixture.js'
import { finish, newRun, type Input } from './model.js'
import { appendStep } from '../events/trace.js'
import { Runner } from './runner.js'

const id='demo-org/sample'
const url=`https://github.com/${id}`
const input:Input={repoId:id,task:'--approval auto',base:'trunk',approvalMode:'ask',publish:true}

test('remote project registration validates identity and exclusive source', t => {
  const config=join(testDirectory(t, 'p1r-project-'),'projects.json')
  process.env.PUFFIN_PROJECTS=config
  process.env.PUFFIN_REPO_ALLOWLIST='demo-org/*'
  for(const source of [{id}, {id,path:root,url}, {id,url:url+'2'}, {id,url:'http://github.com/'+id}, {id,url,defaultBranch:'-bad'}]) {
    writeFileSync(config,JSON.stringify([source]))
    assert.throws(()=>new Projects())
  }
  writeFileSync(config,JSON.stringify([{id,url:url+'.git/'}]))
  const projects=new Projects()
  assert.equal(projects.require(id).id,id)
  const [remote]=projects.repos()
  assert.equal(remote.host,'github.com'); assert.equal(remote.baseSha,''); assert.ok(remote.allowlisted)
})

test('a static GitHub remote requires both a session and a synced repository grant', async t => {
  const f=await fixture(t,'real',true,false,undefined,false)
  const runner=f.app.get(Runner), project=f.app.get(Projects).require(id)
  await assert.rejects(async ()=>runner.start(project,input), /连接 GitHub App/)
  const auth=f.app.get(GitHubAuthService)
  t.mock.method(auth,'getValidToken',async ()=>'ghu_fixture')
  t.mock.method(auth,'status',()=>({source:'oauth'}))
  await assert.rejects(async ()=>runner.start(project,input), /尚未获得 GitHub App 授权/)
})

for(const publish of [true,false]) test(`remote argv with publish=${publish}`, () => {
  let argv:string[]=[]
  const runner=new Runner()
  runner.launch=args=>{argv=args; throw Error('captured')}
  assert.throws(()=>runner.start({id,url,runnerArgs:['--provider','scripted']},{...input,publish}), /captured/)
  assert.deepEqual(argv,['-m','puffin','--json','--repo',url,'--approval','ask','--base','trunk',...(publish?['--publish']:[]),'--provider','scripted','--','--approval auto'])
})

for(const decision of ['approved','rejected','timed_out']) test(`publish approval: ${decision}`,async t=>{
  const f=await fixture(t,'publish',true)
  const e=await f.create(); await until(()=>e.run.status==='awaiting_approval')
  const [a]=e.run.approvals
  assert.equal(a.category,'publish');assert.equal(e.run.phases[3].status,'running')
  if(decision!=='timed_out') assert.equal((await f.post(`/approvals/${a.id}`,{approve:decision==='approved'})).status,201)
  await until(()=>e.run.finishedAt)
  assert.equal(a.status,decision);assert.equal(e.run.phases[3].status,'done')
  assert.equal(readFileSync(join(dirname(e.tracePath),'reply.txt'),'utf8'),decision==='approved'?'y\n':'n\n')
  assert.equal((await f.post(`/approvals/${a.id}`,{approve:true})).status,409)
  if(decision!=='approved') assert.ok(e.run.steps.some(s=>s.phase==='verify' && s.title.startsWith('未发布')))
})

test('remote delivery follows protocol and commit failure precedence',()=>{
  const run=newRun(input,'trunk',6)
  const changes={worktree_path:root,base_sha:'abc',changed_files:[],pushed_at:'2026-11-01T00:00:00Z',pr_number:7}
  const event={status:'completed',stop_reason:'fixture stop',final_answer:'done',change_summary:changes}
  for(const reason of ['缺少 GitHub App 会话凭据，请通过 Gateway 连接 GitHub App 后运行','发布审批被拒绝','GitHub HTTP 422']) {
    finish(run,{...event,delivery:{kind:'local',reason,manualCommands:['review']}})
    assert.equal(run.status,'delivered_local');assert.deepEqual(run.delivery,{kind:'local',reason,manualCommands:['review']})
  }
  const delivery={kind:'pr'} as const
  finish(run,{...event, delivery}); assert.equal(run.status,'delivered');assert.equal(run.changes?.pushed_at,Date.parse(changes.pushed_at))
  finish(run,{...event, delivery, status:'stopped'});assert.equal(run.status,'failed');assert.match(run.delivery!.reason,/fixture stop/)
  finish(run,{...event, delivery, change_summary:{...changes,commit_error:'error'}});assert.equal(run.status,'failed');assert.match(run.delivery!.reason,/自动提交失败/)
  finish(run,{...event, delivery, change_summary:null});assert.equal(run.status,'failed');assert.match(run.delivery!.reason,/没有返回变更摘要/)
  appendStep(run,{event:'publish_failed',stage:'api',error:'422',created_at:changes.pushed_at});assert.equal(run.steps.at(-1)?.phase,'verify')
})

test('real remote runner publishes a local draft and Git ref', {skip:pythonAvailable()?false:'PUFFIN_PYTHON unavailable'}, async t=>{
  let calls=0
  const api=createServer((req,res)=>{
    calls++;assert.equal(req.url,'/repos/demo-org/sample/pulls')
    res.writeHead(201,{'Content-Type':'application/json'});res.end(JSON.stringify({number:7,html_url:process.env.PUFFIN_GITHUB_API+'/pull/7'}))
  })
  api.listen(0,'127.0.0.1');await once(api,'listening');t.after(()=>api.close())
  const address=api.address();assert.ok(address && typeof address==='object')
  process.env.PUFFIN_GITHUB_API=`http://127.0.0.1:${address.port}`
  const f=await fixture(t,'real',true)
  const entry=await f.create()
  for(const category of ['tool','publish']) {
    await until(()=>entry.run.approvals.some(a=>a.category===category && a.status==='pending'),20000)
    assert.equal((await f.post(`/approvals/${entry.run.approvals.at(-1)!.id}`,{approve:true})).status,201)
  }
  await until(()=>entry.run.finishedAt,20000)
  assert.equal(entry.run.status,'delivered');assert.equal(calls,1)
  const report=JSON.parse(readFileSync(entry.reportPath,'utf8'))
  assert.equal(report.change_summary.pr_url,process.env.PUFFIN_GITHUB_API+'/pull/7')
  assert.equal(entry.run.changes?.head_sha,f.git('--git-dir',f.bare,'rev-parse',`refs/heads/puffin/${entry.run.id}`))
  assert.deepEqual(entry.run.steps.filter(s=>s.phase==='verify').map(s=>s.title),[`推送 puffin/${entry.run.id} 到 demo-org/sample`,'已开草稿 PR #7'])
})
