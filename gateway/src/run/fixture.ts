import 'reflect-metadata'
import { testDirectory } from './test-temp.js'
import { strict as assert } from 'node:assert'
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import type { TestContext } from 'node:test'
import type { INestApplication } from '@nestjs/common'
import { GitHubAuthService } from '../github/auth.js'
import { Projects } from '../project/projects.js'
import { listen } from '../main.js'
import { Runs } from './runs.js'
import { Runner } from './runner.js'
export const root=fileURLToPath(new URL('../../../',import.meta.url))
export async function until(check:()=>unknown,timeout=8000) {
  const deadline=Date.now()+timeout
  while(!check()) { if(Date.now()>deadline) assert.fail('等待状态超时'); await delay(20) }
}
// Transport-independent fixture for runner tests. Device grants are exercised in github/auth.test.
export function grantTestSession(t:TestContext, app:INestApplication) {
  const auth=app.get(GitHubAuthService)
  t.mock.method(auth,'getValidToken',async ()=>'ghu_gateway_fixture')
  t.mock.method(auth,'status',()=>({configured:true,authenticated:true,source:'oauth'}))
  app.get(Projects).replaceSynced([{id:'demo-org/sample',url:'https://github.com/demo-org/sample.git',permissions:{push:true}}])
}
export async function fixture(t:TestContext, scene:string, remote=false, phases=false, team?:number, grant=true) {
  // Close the gateway before the cleanup hook removes its active worktrees.
  let app:INestApplication|undefined
  t.after(async ()=>{await app?.close()})
  const home=testDirectory(t, 'p1g-node-')
  const repo=join(home,'repo'); mkdirSync(repo)
  const config=join(home,'empty.gitconfig'); writeFileSync(config,'')
  const env={...process.env,GIT_CONFIG_GLOBAL:config,GIT_CONFIG_NOSYSTEM:'1'}
  const git=(...args:string[])=>execFileSync('git',['-C',repo,'-c','core.autocrlf=false','-c','user.name=fixture','-c','user.email=test@example.invalid',...args],{encoding:'utf8',env}).trim()
  git('init','-q','-b','main');git('commit','--allow-empty','-qm','base')
  const script=join(home,'steps.json')
  writeFileSync(script,JSON.stringify(['<tool>{"name":"write_file","args":{"path":"new.txt","content":"hello"}}</tool>','<final>Done</final>']))
  const projects=join(home,'projects.json')
  const id=remote ? 'demo-org/sample' : 'local/sample'
  const source=remote ? {url:'https://github.com/'+id} : {path:repo}
  writeFileSync(projects,JSON.stringify([{id,...source,phases,team,defaultBranch:'main',runnerArgs:scene==='real'?['--provider','scripted','--script',script]:[]}]))
  Object.assign(process.env,{PUFFIN_HOME:home,PUFFIN_PROJECTS:projects,PUFFIN_REPO_ALLOWLIST:remote?id:'local/*',PUFFIN_APPROVAL_TIMEOUT_SEC:remote && scene==='real'?'15':'1',GIT_CONFIG_GLOBAL:config,GIT_CONFIG_NOSYSTEM:'1'})
  const bare=join(home,'remotes','demo-org','sample')
  if(remote && scene==='real') {
    mkdirSync(join(home,'remotes','demo-org'),{recursive:true})
    git('init','-q','--bare','-b','main',bare)
    git('--git-dir',bare,'config','uploadpack.allowFilter','true')
    git('push',pathToFileURL(bare).href,'main')
    process.env.PUFFIN_GITHUB_GIT_BASE=pathToFileURL(join(home,'remotes')).href
  }
  app=await listen(0)
  if (remote && grant) grantTestSession(t,app)
  const addr=app.getHttpServer().address();assert.ok(addr && typeof addr!=='string')
  const url=`http://127.0.0.1:${addr.port}/api`
  if(scene!=='real') app.get(Runner).launch=(argv:string[])=>spawn(process.execPath,[join(root,'gateway/test/fixtures/stub-runner.js'),...argv],{env:{...process.env,STUB_SCENE:scene},stdio:'pipe',windowsHide:true,detached:process.platform!=='win32'})
  const input={repoId:id,task:'--approval auto',base:'main',approvalMode:'ask',publish:false}
  const post=(path:string,body:unknown)=>fetch(url+path,{method:'POST',headers:{'Content-Type':'application/json','X-Puffin-Client':'web'},body:JSON.stringify(body)})
  const runs=app.get(Runs)
  const create=async()=>{const res=await post('/runs',input);const result=await res.json();assert.equal(res.status,201,JSON.stringify(result));return runs.entries.get(result.id)!}
  return {url,app,post,input,create,home,git,repo,bare}
}
export const json=(path:string)=>JSON.parse(readFileSync(path,'utf8'))
export const pythonAvailable=()=>!!process.env.PUFFIN_PYTHON && existsSync(process.env.PUFFIN_PYTHON)
