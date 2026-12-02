import 'reflect-metadata'
import { testDirectory } from './test-temp.js'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { delimiter, dirname, join } from 'node:path'
import { test } from 'node:test'
import { pathToFileURL } from 'node:url'
import { listen } from '../main.js'
import { appendStep } from '../events/trace.js'
import { Projects } from '../project/projects.js'
import { fixture, pythonAvailable, root, until } from './fixture.js'
import { finish, newRun, validate, type Finish, type Input } from './model.js'
import { Runner } from './runner.js'
import { Runs } from './runs.js'

const input: Input = {repoId:'demo-org/sample', task:'--phases', base:'main', approvalMode:'ask', publish:false}
const source = {id:input.repoId, url:'https://github.com/'+input.repoId}

test('phases defaults on in trusted config; the browser cannot override argv', t => {
  const file = join(testDirectory(t, 'p1v-gateway-'), 'projects.json')
  process.env.PUFFIN_PROJECTS = file
  process.env.PUFFIN_REPO_ALLOWLIST = input.repoId
  for (const phases of [undefined, false, true]) {
    writeFileSync(file,JSON.stringify([{...source,phases}]))
    const project = new Projects().require(input.repoId)
    const runner = new Runner()
    let argv: string[] = []
    runner.launch = args => { argv = args; throw Error('captured') }
    assert.throws(() => runner.start(project,input), /captured/)
    assert.equal(argv.slice(0,argv.indexOf('--')).includes('--phases'), phases !== false)
    assert.deepEqual(argv.slice(argv.indexOf('--')), ['--','--phases'])
  }
  assert.throws(() => validate({...input, phases:false} as Input))
  writeFileSync(file,JSON.stringify([{...source,phases:'yes'}]))
  assert.throws(() => new Projects(), /phases/)
})

for (const decision of ['approved','rejected','timed_out']) test(`plan approval ${decision} writes exactly one decision`, async t => {
  const f = await fixture(t,'plan',true,true)
  const e = await f.create()
  const stdin = e.child!.stdin, write = stdin.write.bind(stdin), writes: string[] = []
  t.mock.method(stdin,'write',(value:string) => { writes.push(value); return write(value) })
  await until(() => e.run.status === 'awaiting_approval')
  const [a] = e.run.approvals
  assert.equal(a.category,'plan')
  assert.equal(e.run.phases[1].status,'running')
  const endpoint = `/approvals/${a.id}`
  if (decision !== 'timed_out') assert.equal((await f.post(endpoint,{approve:decision === 'approved'})).status,201)
  await until(() => e.run.finishedAt)
  assert.equal((await f.post(endpoint,{approve:true})).status,409)
  assert.deepEqual(writes,[decision === 'approved' ? 'y\n' : 'n\n'])
  assert.equal(a.status,decision)
  assert.equal(e.run.phases[1].steps,1)
  assert.equal(e.run.status,decision === 'approved' ? 'delivered_local' : 'cancelled')
  if (decision !== 'approved') {
    assert.match(e.run.delivery!.reason,/没有改动任何文件/)
    assert.ok(!e.run.changes?.head_sha)
    const restarted = await listen(0)
    t.after(() => restarted.close())
    const restored = restarted.get(Runs).entries.get(e.run.id)!.run
    assert.deepEqual(restored.changes,e.run.changes)
    assert.deepEqual(restored.approvals,e.run.approvals)
    assert.equal(restored.status,'cancelled')
  }
})

test('live verification keeps unknown counts separate from a known zero', () => {
  const run = newRun(input,'main',6)
  run.phased = true
  appendStep(run,{event:'verify_round',created_at:'2026-11-20T00:00:00Z',phase:'verify',n:0,exitCode:0,countsKnown:false})
  assert.equal(run.verification?.rounds[0].countsKnown,false)
  assert.equal(run.steps[0].phase,'verify')
})

test('testLock validates, forwards --test-lock to phased runner, and maps trace step', t => {
  for (const mode of ['audit', 'strict', 'off'] as const) validate({ ...input, testLock: mode })
  assert.throws(() => validate({ ...input, testLock: 'invalid' as 'audit' }), /测试锁/)

  const file = join(testDirectory(t, 'p1v-lock-'), 'projects.json')
  process.env.PUFFIN_PROJECTS = file
  process.env.PUFFIN_REPO_ALLOWLIST = input.repoId
  writeFileSync(file, JSON.stringify([{ ...source, phases: true }]))
  const project = new Projects().require(input.repoId)
  const runner = new Runner()
  let argv: string[] = []
  runner.launch = args => { argv = args; throw Error('captured') }
  assert.throws(() => runner.start(project, { ...input, testLock: 'strict' }), /captured/)
  const flagIdx = argv.indexOf('--test-lock')
  assert.ok(flagIdx > 0 && flagIdx < argv.indexOf('--'))
  assert.equal(argv[flagIdx + 1], 'strict')

  const run = newRun({ ...input, testLock: 'strict' }, 'main', 6)
  run.phased = true
  appendStep(run, {
    event: 'test_lock_checked',
    created_at: '2026-11-20T00:00:01Z',
    phase: 'verify',
    mode: 'strict',
    verdict: 'blocked',
    blocked: true,
    violations: ['存量基线测试回放失败'],
  })
  assert.equal(run.steps.at(-1)?.status, 'error')
  assert.match(run.steps.at(-1)?.title ?? '', /零信任测试锁.*严格拦截/)
})

test('budget exhaustion retains the resume command; commit errors take precedence', () => {
  const run = newRun(input,'main',6)
  run.id = 'run_sample'
  const event: Finish = {status:'stopped',stop_reason:'run_budget_exhausted',final_answer:'已用 3 步',
    change_summary:{base_sha:'base',worktree_path:root,changed_files:[]}}
  finish(run,event)
  assert.equal(run.status,'failed')
  assert.match(run.delivery!.reason,/已用 3 步.*puffin --resume run_sample/)
  finish(run,{...event,change_summary:{...event.change_summary!,commit_error:'commit error'}})
  assert.match(run.delivery!.reason,/自动提交失败/)
})

for (const blocked of ['verification','sync']) test(`${blocked} block preserves runner local delivery`, () => {
  const run = newRun(input,'main',6)
  const delivery = {kind:'local' as const,reason:blocked === 'sync' ? '缺少测试' : 'test_value 失败',manualCommands:['review']}
  finish(run,{status:'completed',stop_reason:'final',final_answer:'done',delivery,
    verification:{status:blocked === 'sync' ? 'passed' : 'failed',test_command:'pytest',maxFixRounds:3,testsBefore:1,rounds:[],suspicious:false},
    sync_check:blocked === 'sync' ? {tests:'missing',docs:'unchanged_with_reason',rounds:1} : undefined,
    change_summary:{head_sha:'head',base_sha:'base',worktree_path:root,changed_files:[]}})
  assert.equal(run.status,'delivered_local')
  assert.deepEqual(run.delivery,delivery)
  assert.equal(run.verification!.status,blocked === 'sync' ? 'passed' : 'failed')
  if (blocked === 'sync') assert.equal(run.syncCheck!.tests,'missing')
})

test('phased runner fixes once, opens one draft and restores the complete run', {skip:pythonAvailable()?false:'PUFFIN_PYTHON unavailable'}, async t => {
  const drafts: {body:string;draft:boolean}[] = []
  const api = createServer(async (req,res) => {
    assert.equal(req.url,'/repos/demo-org/sample/pulls')
    let data = ''
    for await (const chunk of req) data += chunk
    drafts.push(JSON.parse(data))
    res.writeHead(201,{'Content-Type':'application/json'})
    res.end(JSON.stringify({number:12,html_url:process.env.PUFFIN_GITHUB_API+'/pull/12'}))
  })
  api.listen(0,'127.0.0.1'); await once(api,'listening'); t.after(() => api.close())
  const addr = api.address(); assert.ok(addr && typeof addr === 'object')
  process.env.PUFFIN_GITHUB_API = `http://127.0.0.1:${addr.port}`
  process.env.PATH = dirname(process.env.PUFFIN_PYTHON!)+delimiter+process.env.PATH
  const f = await fixture(t,'real',true,true)
  writeFileSync(join(f.repo,'pyproject.toml'),'')
  writeFileSync(join(f.repo,'calc.py'),'value = 1\n')
  writeFileSync(join(f.repo,'test_calc.py'),'from calc import value\ndef test_value(): assert value == 2\n')
  writeFileSync(join(f.repo,'.gitignore'),'__pycache__/\n.pytest_cache/\n')
  f.git('add','.'); f.git('commit','-qm','sample'); f.git('push',pathToFileURL(f.bare).href,'main')
  const sub = {id:'s1',title:'Correct value',files:['calc.py'],acceptance:'tests pass',status:'pending'}
  const plan = {goal:'Correct value',subtasks:[sub],test_command:'python -m pytest -q',docs_to_update:[]}
  const change = (value:number) => ['<tool>'+JSON.stringify({name:'write_file',args:{path:'calc.py',content:`value = ${value}\n`}})+'</tool>','<final>done</final>']
  writeFileSync(join(f.home,'steps.json'),JSON.stringify({plan:[JSON.stringify(plan)],execute:{s1:change(0)},fix:[change(2)],sync:['<final>{"tests_reason":"Existing assertion covers value"}</final>']}))
  const e = await f.create()
  // Inspect live trace projections, before report.json can fill them in.
  for (const category of ['plan','tool','tool','publish']) {
    await until(() => e.run.approvals.some(a => a.status === 'pending'),30000)
    const a = e.run.approvals.at(-1)!
    assert.equal(a.category,category)
    assert.equal(e.run.plan?.goal,plan.goal)
    const [repo] = f.app.get(Projects).repos()
    assert.deepEqual(repo.profile?.languages,['Python']); assert.equal(repo.baseSha,f.git('rev-parse','HEAD'))
    if (category === 'publish') {
      assert.match(e.run.prBody ?? '',/修复 1 轮/)
      assert.deepEqual(e.run.plan?.subtasks[0].changedFiles,['calc.py'])
      assert.deepEqual(e.run.verification?.rounds.map(r => r.exitCode),[1,0])
      assert.equal(e.run.syncCheck?.tests,'unchanged_with_reason')
    }
    assert.equal((await f.post(`/approvals/${a.id}`,{approve:true})).status,201)
  }
  await until(() => e.run.finishedAt,15000)
  assert.equal(e.run.status,'delivered'); assert.equal(drafts.length,1)
  assert.equal(drafts[0].draft,true); assert.match(drafts[0].body,/修复 1 轮/)
  assert.equal(e.run.prBody,drafts[0].body)
  assert.equal(e.run.changes?.head_sha,f.git('--git-dir',f.bare,'rev-parse','puffin/'+e.run.id))
  assert.deepEqual(e.run.steps.filter(s=>s.tool==='write_file').map(s=>s.phase),['execute','verify'])
  assert.deepEqual(e.run.phases.map(p=>p.status),['done','done','done','done'])
  const restarted = await listen(0); t.after(() => restarted.close())
  const restored = restarted.get(Runs).entries.get(e.run.id)!.run
  // JSON snapshots also check whether replay duplicated tool steps or rounds.
  assert.deepEqual(JSON.parse(JSON.stringify(restored)),JSON.parse(JSON.stringify(e.run)))
  assert.deepEqual(restarted.get(Projects).repos()[0].profile,e.run.profile)
})
