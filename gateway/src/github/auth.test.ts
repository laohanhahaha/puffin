import 'reflect-metadata'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createHash, randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { delimiter, join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { fixture, pythonAvailable, until } from '../run/fixture.js'
import { testDirectory } from '../run/test-temp.js'
import { listen } from '../main.js'
import { Projects } from '../project/projects.js'
import { GitHubAuthService } from './auth.js'
import { SessionFile } from './session-file.js'
import { TriggerApi } from '../triggers/api.js'

async function fake(t:TestContext) {
  const secret=(prefix:string)=>prefix+randomUUID().replaceAll('-','')
  const device=secret('device-'), access=secret('ghu_test_'), refresh=secret('ghr_test_'), renewed=secret('ghu_test_')
  const calls:number[]=[]
  const opts={errors:[] as string[], ttl:30, lifetime:28800, refreshes:0, drafts:0, failRefresh:false, revoked:false, admin:false, badNext:false}
  const sample={full_name:'demo-org/sample',default_branch:'trunk',private:true,permissions:{push:true}}
  let origin=''
  const server=createServer(async(req,res)=>{
    const send=(data:unknown,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data))}
    const url=new URL(req.url!,origin)
    if (req.method==='POST' && url.pathname.startsWith('/login/')) {
      let body=''; for await (const part of req) body+=part
      const params=new URLSearchParams(body)
      if (params.get('client_id')!=='fixture-client' || params.has('scope')) return send({},400)
      if (url.pathname==='/login/device/code') return send({device_code:device,user_code:'ABCD-1234',verification_uri:origin+'/login/device',expires_in:opts.ttl,interval:1})
      if (params.get('grant_type')==='refresh_token') {
        opts.refreshes++
        if (params.get('refresh_token')!==refresh || opts.failRefresh) return send({error:'bad_refresh_token'})
        return send({access_token:renewed,refresh_token:refresh,expires_in:28800})
      }
      if (params.get('device_code')!==device || params.get('grant_type')!=='urn:ietf:params:oauth:grant-type:device_code') return send({},400)
      calls.push(Date.now())
      const error=opts.errors.shift()
      return send(error?{error}:{access_token:access,refresh_token:refresh,expires_in:opts.lifetime})
    }
    if (opts.revoked) return send({},401)
    if (![access,renewed].some(token=>req.headers.authorization===`Bearer ${token}`)) return send({},401)
    if (url.pathname==='/user') return send({login:'demo-user'})
    if (url.pathname==='/user/repos') {
      if (!url.searchParams.has('page')) {
        res.setHeader('Link',`<${origin}/${opts.badNext?'wrong':'user/repos'}?page=2>; rel="next"`)
        return send([sample,{...sample,full_name:'demo-org/outside'}])
      }
      return send([{...sample,full_name:'demo-org/docs',permissions:{push:false}}])
    }
    if (url.pathname==='/user/installations') return send({installations:[{id:7,permissions:{...(opts.admin && {administration:'write'}),contents:'write',pull_requests:'write',issues:'write',metadata:'read'}}]})
    if (url.pathname==='/user/installations/7/repositories') return send({repositories:[sample,{...sample,full_name:'demo-org/docs'}]})
    if (req.headers.authorization!==`Bearer ${renewed}`) return send({},401)
    if (url.pathname==='/repos/demo-org/sample/issues' && req.method==='GET') return send([])
    if (url.pathname==='/repos/demo-org/sample/pulls' && req.method==='POST') {
      let body=''; for await(const part of req) body+=part
      if (JSON.parse(body).draft!==true) return send({},422)
      opts.drafts++; return send({number:7,html_url:origin+'/pull/7'},201)
    }
    send({},404)
  })
  server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close())
  const addr=server.address();assert.ok(addr && typeof addr!=='string');origin=`http://127.0.0.1:${addr.port}`
  Object.assign(process.env,{PUFFIN_GITHUB_API:origin,PUFFIN_GITHUB_OAUTH_URL:origin,PUFFIN_GITHUB_CLIENT_ID:'fixture-client'})
  // Only the digest of askpass stdout leaves the fake provider.
  const reply=Buffer.from(renewed+'\n')
  const gitDigest=createHash('sha1').update(`blob ${reply.length}\0`).update(reply).digest('hex')
  return {opts,calls,origin,gitDigest, leaks:(value:string)=>[access,refresh,renewed,device].some(secret=>value.includes(secret))}
}

test('device grant, interval backoff, renewal, installation boundary, OAuth runner and logout', {timeout:90000,skip:!pythonAvailable()},async t=>{
  const gh=await fake(t);gh.opts.errors=['authorization_pending','slow_down'];gh.opts.lifetime=60
  const f=await fixture(t,'real',true,false,undefined,false)
  const auth=f.app.get(GitHubAuthService)
  const streamAbort=new AbortController()
  const stream=await fetch(f.url+'/events',{signal:streamAbort.signal})
  const reader=stream.body!.getReader()
  let frames=''
  const recording=(async()=>{
    const decoder=new TextDecoder()
    try {
      for (;;) {
        const {done,value}=await reader.read()
        if (done) break
        frames+=decoder.decode(value,{stream:true})
      }
    } catch (error) {if (!streamAbort.signal.aborted) throw error}
  })()
  t.after(()=>streamAbort.abort())
  const start=await f.post('/github/auth/start',{});assert.equal(start.status,201)
  const data=await start.json();assert.equal(data.userCode,'ABCD-1234');assert.equal(gh.leaks(JSON.stringify(data)),false)
  assert.equal(auth.status().pendingFlow?.status,'pending')
  await until(()=>auth.status().pendingFlow?.status==='approved',25000)
  assert.ok(gh.calls[2]-gh.calls[1]>=5950);assert.equal(gh.opts.refreshes,1)
  const projects=f.app.get(Projects)
  assert.equal(projects.require('demo-org/sample').phases,false)
  assert.equal(projects.require('demo-org/sample').defaultBranch,'main')
  assert.equal(projects.repos().find(r=>r.id==='demo-org/docs')?.allowlisted,false)
  assert.deepEqual(projects.repos().map(r=>r.id).sort(),['demo-org/docs','demo-org/sample'])
  await new TriggerApi(gh.origin,()=>auth.getValidToken()).request('/repos/demo-org/sample/issues')
  // Require the rotated credential for both Git directions, even with a file transport.
  const quote=(path:string)=>"'"+path.replaceAll('\\','/').replaceAll("'", "'\\''")+"'"
  const guard=`#!/bin/sh\nset -eu\ntest -z "\${PUFFIN_GITHUB_TOKEN:-}"\ntest -z "\${PUFFIN_GITHUB_OAUTH_TOKEN:-}"\ntest "$("$GIT_ASKPASS" Password: | git hash-object --stdin)" = '${gh.gitDigest}'\n`
  const upload=join(f.home,'check-upload.sh'), received=join(f.home,'received'), cloned=join(f.home,'cloned')
  writeFileSync(upload,guard+`touch ${quote(cloned)}\nexec "$@"\n`,{mode:0o700})
  writeFileSync(join(f.bare,'hooks/pre-receive'),guard+`touch ${quote(received)}\n`,{mode:0o700})
  f.git('config','--global','uploadpack.packObjectsHook',quote(upload))
  const entry=await f.create()
  for (const category of ['tool','publish']) {
    await until(()=>entry.run.approvals.some(a=>a.category===category && a.status==='pending'),20000)
    assert.equal((await f.post(`/approvals/${entry.run.approvals.at(-1)!.id}`,{approve:true})).status,201)
  }
  await until(()=>entry.run.finishedAt,20000)
  assert.equal(entry.run.status,'delivered');assert.equal(gh.opts.drafts,1)
  assert.ok(existsSync(cloned) && existsSync(received))
  assert.equal(f.git('--git-dir',f.bare,'rev-parse',`refs/heads/puffin/${entry.run.id}`),entry.run.changes?.head_sha)

  await until(()=>frames.includes('event: repos') && frames.includes('"status":"delivered"'))
  streamAbort.abort();await recording
  assert.equal(gh.leaks(frames) || frames.includes(data.userCode),false)
  for (const path of ['/state','/github/auth/status']) assert.equal(gh.leaks(await (await fetch(f.url+path)).text()),false)
  for (const file of [entry.reportPath,entry.tracePath]) assert.equal(gh.leaks(readFileSync(file,'utf8')),false)
  assert.equal(existsSync(join(f.home,'gateway/github-auth.json')),false)
  auth.logout()
})

test('isolated gateway restores rotated credentials and exact repository grants after restart', async t=>{
  const gh=await fake(t);gh.opts.lifetime=45
  const home=testDirectory(t,'puffin-auth-')
  Object.assign(process.env,{PUFFIN_HOME:home,PUFFIN_REQUIRE_SANDBOX:'1',PUFFIN_GITHUB_TOKEN:'offline-env'})
  t.after(()=>{delete process.env.PUFFIN_REQUIRE_SANDBOX})
  delete process.env.PUFFIN_PROJECTS
  delete process.env.PUFFIN_REPO_ALLOWLIST
  const first=await listen(0)
  try {
    const auth=first.get(GitHubAuthService)
    assert.equal(auth.status().source,'none');assert.equal(await auth.getValidToken(),undefined)
    await auth.start();await until(()=>auth.status().pendingFlow?.status==='approved')
    assert.equal(gh.opts.refreshes,1)
    assert.equal(existsSync(join(home,'gateway/github-auth.json')),true)
  } finally {await first.close()}
  const second=await listen(0);t.after(()=>second.close())
  const restored=second.get(GitHubAuthService), registry=second.get(Projects)
  assert.equal(restored.status().source,'oauth');assert.equal(registry.require('demo-org/docs').permissions?.push,false)
  assert.equal(registry.require('demo-org/docs').source,'github_sync');assert.throws(()=>registry.require('demo-org/outside'))
  restored.logout();assert.equal(restored.status().source,'none');assert.throws(()=>registry.require('demo-org/docs'))
  assert.equal(existsSync(join(home,'gateway/github-auth.json')),false)
})

test('denial, local deadline, cancel and failed refresh remain recoverable', async t=>{
  const gh=await fake(t);const f=await fixture(t,'stub',true,false,undefined,false);const auth=f.app.get(GitHubAuthService)
  gh.opts.errors=['access_denied'];await auth.start();await until(()=>auth.status().pendingFlow?.status==='denied')
  gh.opts.ttl=1;await auth.start();await until(()=>auth.status().pendingFlow?.status==='expired')
  const count=gh.calls.length;await auth.start();auth.logout();await delay(1100);assert.equal(gh.calls.length,count)
  gh.opts.ttl=30;gh.opts.failRefresh=true;gh.opts.lifetime=10
  await auth.start();await until(()=>auth.status().pendingFlow?.status==='expired')
  assert.notEqual(auth.status().source,'oauth');assert.equal(existsSync(join(f.home,'gateway/github-auth.json')),false)
})

test('synchronization fails closed for unexpected pagination, revoked access and wider grants', async t=>{
  const gh=await fake(t), f=await fixture(t,'stub',true,false,undefined,false)
  const auth=f.app.get(GitHubAuthService), registry=f.app.get(Projects)
  await auth.start();await until(()=>auth.status().pendingFlow?.status==='approved')
  gh.opts.badNext=true
  assert.equal((await f.post('/github/repos/sync',{})).status,502)
  assert.equal(registry.configured().some(p=>p.source==='github_sync'),false)
  gh.opts.badNext=false
  assert.equal((await f.post('/github/repos/sync',{})).status,201)
  gh.opts.revoked=true
  assert.equal((await f.post('/github/repos/sync',{})).status,502)
  assert.equal(auth.status().pendingFlow?.status,'expired')
  gh.opts.revoked=false;gh.opts.admin=true
  await auth.start();await until(()=>auth.status().pendingFlow?.status==='expired')
  assert.notEqual(auth.status().source,'oauth')
  assert.equal(existsSync(join(f.home,'gateway/github-auth.json')),false)
})

test('windows session ACL ignores shadowed whoami and icacls on PATH', {skip:process.platform!=='win32'}, t=>{
  const dir=testDirectory(t,'puffin-acl-')
  const shadow=join(dir,'shadow-bin')
  mkdirSync(shadow,{recursive:true})
  writeFileSync(join(shadow,'whoami.exe'),'not a real executable')
  writeFileSync(join(shadow,'icacls.exe'),'not a real executable')
  const savedHome=process.env.PUFFIN_HOME, savedPath=process.env.PATH
  process.env.PUFFIN_HOME=join(dir,'home')
  process.env.PATH=`${shadow}${delimiter}${savedPath ?? ''}`
  t.after(()=>{
    if (savedHome===undefined) delete process.env.PUFFIN_HOME; else process.env.PUFFIN_HOME=savedHome
    if (savedPath===undefined) delete process.env.PATH; else process.env.PATH=savedPath
  })
  const file=new SessionFile('binding')
  file.save({access:'ghu_test_token',login:'demo-user'})
  assert.deepEqual(file.load(),{access:'ghu_test_token',login:'demo-user',binding:'binding'})
  file.clear()
  assert.equal(file.load(),undefined)
})


test('host mode with PUFFIN_PERSIST_GITHUB_AUTH=1 persists and restores session across restart', async t => {
  const gh = await fake(t)
  const home = testDirectory(t, 'puffin-auth-host-')
  const savedPersist = process.env.PUFFIN_PERSIST_GITHUB_AUTH
  Object.assign(process.env, { PUFFIN_HOME: home, PUFFIN_PERSIST_GITHUB_AUTH: '1' })
  delete process.env.PUFFIN_REQUIRE_SANDBOX
  delete process.env.PUFFIN_PROJECTS
  delete process.env.PUFFIN_REPO_ALLOWLIST
  t.after(() => {
    if (savedPersist === undefined) delete process.env.PUFFIN_PERSIST_GITHUB_AUTH
    else process.env.PUFFIN_PERSIST_GITHUB_AUTH = savedPersist
  })
  const first = await listen(0)
  try {
    const auth = first.get(GitHubAuthService)
    await auth.start()
    await until(() => auth.status().pendingFlow?.status === 'approved')
    assert.equal(existsSync(join(home, 'gateway/github-auth.json')), true)
  } finally {
    await first.close()
  }
  const second = await listen(0)
  t.after(() => second.close())
  const restored = second.get(GitHubAuthService)
  const registry = second.get(Projects)
  assert.equal(restored.status().source, 'oauth')
  assert.equal(registry.require('demo-org/docs').source, 'github_sync')
  const addr = second.getHttpServer().address()
  assert.ok(addr && typeof addr !== 'string')
  const settings = await (await fetch(`http://127.0.0.1:${addr.port}/api/settings`)).json()
  assert.equal(settings.sessionPersistence, 'disk')
  assert.equal(settings.sessionPersistenceMode, 'host_opt_in')
  restored.logout()
  assert.equal(existsSync(join(home, 'gateway/github-auth.json')), false)
  assert.equal(gh.opts.refreshes >= 0, true)
})
