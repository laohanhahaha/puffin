import 'reflect-metadata'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { listen } from '../main.js'
import { fixture, pythonAvailable, root, until } from './fixture.js'
import { Runner } from './runner.js'
import { Runs } from './runs.js'

test('follow-up validates the body and root before starting a runner', async t => {
  const f = await fixture(t, 'stub')
  const endpoint = '/runs/absent/follow-up'
  const input = {publish:false, approvalMode:'ask'}
  for (const extra of [{note:'x'.repeat(2001)}, {note:42}, {base:'main'}, {approvalMode:'other'}, {publish:'true'}]) {
    assert.equal((await f.post(endpoint, {...input,...extra})).status,400)
  }
  assert.equal((await f.post(endpoint,input)).status,409)
  const runner = f.app.get(Runner)
  let argv: string[] = []
  runner.launch = args => {argv = args; throw Error('captured')}
  assert.throws(() => runner.followUp({id:'demo-org/sample', url:'https://github.com/demo-org/sample',runnerArgs:['--provider','scripted']},
    'root', {publish:true, approvalMode:'auto', note:'--repo wrong'}),/captured/)
  assert.deepEqual(argv,['-m','puffin','--json','--follow-up','root','--approval','auto','--publish','--provider','scripted','--','--repo wrong'])
})

test('gateway runs a PR round, preserves its branch and restores the round list', {skip:!pythonAvailable()}, async t => {
  const f = await fixture(t,'real',true,true)
  let head = '', branch = '', created = ''
  const comments: {body:string}[] = []
  const api = createServer(async (req,res) => {
    const path = req.url!.split('?')[0]
    let data = ''
    for await (const chunk of req) data += chunk
    const repository = {full_name:'demo-org/sample', owner:{login:'demo-org'}}
    let result: unknown
    if (req.method === 'POST' && path.endsWith('/pulls')) {
      branch=JSON.parse(data).head; result={number:1,html_url:process.env.PUFFIN_GITHUB_API+'/pull/1'}
    } else if (req.method === 'GET' && path.endsWith('/pulls/1')) {
      result={state:'open',head:{sha:head,ref:branch,repo:repository},base:{ref:'main',repo:repository}}
    } else if (req.method === 'POST') {
      comments.push(JSON.parse(data)); result={html_url:process.env.PUFFIN_GITHUB_API+'/pull/1#comment'}
    } else if (path.endsWith('/reviews')) {
      result=[{state:'COMMENTED',user:{login:'demo-org'},submitted_at:created,body:'Add a docstring'}]
    } else result=[]
    res.writeHead(req.method === 'POST' ? 201 : 200, {'Content-Type':'application/json'})
    res.end(JSON.stringify(result))
  })
  api.listen(0,'127.0.0.1'); await once(api,'listening'); t.after(() => api.close())
  const addr=api.address(); assert.ok(addr && typeof addr === 'object')
  process.env.PUFFIN_GITHUB_API=`http://127.0.0.1:${addr.port}`
  const script=JSON.parse(readFileSync(join(root,'demo/scenarios/fixed.json'),'utf8'))
  writeFileSync(join(f.repo,'calc.py'),'def value(): return 1\n')
  writeFileSync(join(f.repo,'check.py'),'from calc import value\nassert value() == 2\nprint("1 passed")\n')
  writeFileSync(join(f.repo,'test_calc.py'),'from calc import value\ndef test_value(): assert value() == 2\n')
  writeFileSync(join(f.repo,'.gitignore'),'__pycache__/\n')
  const {mkdirSync} = await import('node:fs'); mkdirSync(join(f.repo,'.puffin'),{recursive:true})
  writeFileSync(join(f.repo,'.puffin/project.json'),JSON.stringify({test_command:'python check.py'}))
  f.git('add','.'); f.git('add','-f','.puffin/project.json'); f.git('commit','-qm','sample'); f.git('push',pathToFileURL(f.bare).href,'main')
  const steps=join(f.home,'steps.json'); writeFileSync(steps,JSON.stringify(script))
  const runs=f.app.get(Runs)
  const input={approvalMode:'auto',publish:true}
  const first=await f.post('/runs',{...f.input,...input}); const {id}=await first.json()
  assert.equal(first.status,201)
  const original=runs.entries.get(id)!.run
  await until(()=>original.finishedAt,60000); assert.equal(original.delivery?.kind,'pr',original.delivery?.reason)
  created=new Date().toISOString(); head=original.changes!.head_sha!
  script.execute.s1[0]='<tool>'+JSON.stringify({name:'write_file',args:{path:'calc.py',content:'"""Calculator."""\ndef value(): return 2\n'}})+'</tool>'
  writeFileSync(steps,JSON.stringify(script))
  const endpoint=`/runs/${id}/follow-up`
  const response=await f.post(endpoint,{...input,note:'--base is literal text'});const child=await response.json()
  assert.equal(response.status,201,JSON.stringify(child));const updated=runs.entries.get(child.id)!.run
  await until(()=>updated.finishedAt,60000)
  assert.equal(updated.delivery?.kind,'pr_update',updated.delivery?.reason)
  assert.equal(f.git('--git-dir',f.bare,'rev-parse',branch+'^'),head)
  head=f.git('--git-dir',f.bare,'rev-parse',branch)
  assert.equal(updated.followUpOf,id); assert.equal(updated.round,1); assert.equal(original.rounds?.[0].head,head)
  assert.equal(comments.length,1); assert.match(comments[0].body,/puffin:follow-up/)
  const emptyResponse=await f.post(endpoint,input);const empty=await emptyResponse.json()
  assert.equal(emptyResponse.status,201,JSON.stringify(empty));const skipped=runs.entries.get(empty.id)!.run
  await until(()=>skipped.finishedAt,30000);assert.equal(skipped.delivery?.reason,'no_new_feedback')
  assert.equal(comments.length,1);assert.equal(skipped.round,2)
  const restarted=await listen(0); t.after(()=>restarted.close())
  const restored=restarted.get(Runs).entries
  assert.deepEqual(restored.get(id)!.run.rounds,original.rounds)
  assert.equal(restored.get(child.id)!.run.followUpOf,id)
})
