import 'reflect-metadata'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { request } from 'node:http'
import { Test } from '@nestjs/testing'
import { Runs } from '../run/runs.js'
import { Api } from '../app.js'
import { Projects, allowed } from './projects.js'
import { listen } from '../main.js'

test('decorator metadata injects Projects into Api', async () => {
  const module = await Test.createTestingModule({ controllers: [Api], providers: [{provide: Runs, useValue: {all: () => []}}, {provide: Projects, useValue: {repos: () => [], allowlist: ['local/*']}}] }).compile()
  assert.deepEqual(module.get(Api).state(), {repos: [], allowlist: ['local/*'], runs: []})
  await module.close()
})
test('allowlist exact match, owner boundary and empty rules', () => {
  assert.ok(allowed('local/a', ['local/a']))
  assert.ok(allowed('local/a', ['local/*']))
  assert.ok(!allowed('local2/a', ['local/*']))
  assert.ok(!allowed('local/a', []))
})
test('loopback listener, exact Host, client header and bounded parser', async t => {
  const app = await listen(0)
  t.after(() => app.close())
  const addr = app.getHttpServer().address()
  assert.ok(addr && typeof addr !== 'string')
  assert.equal(addr.address, '127.0.0.1')
  const url = `http://127.0.0.1:${addr.port}/api/state`
  const badHost = await new Promise<number | undefined>((resolve, reject) => request(url, {headers:{host:'elsewhere.invalid'}}, res => {res.resume(); resolve(res.statusCode)}).on('error', reject).end())
  assert.equal(badHost, 403)
  const ok = await fetch(url)
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('access-control-allow-origin'), null)
  assert.equal((await fetch(url, {method:'POST'})).status, 403)
  const oversized = await fetch(url, {method:'POST', headers:{'X-Puffin-Client':'web','Content-Type':'application/json'}, body:JSON.stringify({task:'x'.repeat(65536)})})
  assert.equal(oversized.status, 400)
})


test('HTTP and initial SSE snapshots carry the same configured notice', async t => {
  const previous = process.env.PUFFIN_DEMO_NOTICE
  process.env.PUFFIN_DEMO_NOTICE = 'scripted local fixture'
  t.after(() => {
    if (previous === undefined) delete process.env.PUFFIN_DEMO_NOTICE
    else process.env.PUFFIN_DEMO_NOTICE = previous
  })
  const app = await listen(0)
  t.after(() => app.close())
  const addr = app.getHttpServer().address()
  assert.ok(addr && typeof addr !== 'string')
  const { port } = addr
  const base = `http://127.0.0.1:${port}/api`
  const state = await (await fetch(`${base}/state`)).json()
  assert.equal(state.notice, 'scripted local fixture')
  const controller = new AbortController()
  try {
    const events = await fetch(`${base}/events`, { signal: controller.signal })
    const reader = events.body!.getReader()
    let frame = ''
    const decoder = new TextDecoder()
    while (!frame.includes('\n\n')) {
      const { done, value } = await reader.read()
      assert.ok(!done)
      frame += decoder.decode(value, { stream: true })
    }
    assert.equal(JSON.parse(frame.split('\n')[1].slice(6)).notice, state.notice)
  } finally {
    controller.abort()
  }
})


test('read-only settings endpoint exposes runtime policy without leaking credentials', async t => {
  const envKeys = ['PUFFIN_PROVIDER', 'PUFFIN_DEEPSEEK_MODEL', 'PUFFIN_DEEPSEEK_API_KEY', 'PUFFIN_GITLAB_TOKEN', 'PUFFIN_GITHUB_CLIENT_ID', 'PUFFIN_REQUIRE_SANDBOX'] as const
  const saved = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]))
  const secrets = ['sk-secret-deepseek-value-12345', 'glpat-secret-gitlab-value-67890', 'Iv1.secretClientId99999']
  process.env.PUFFIN_PROVIDER = 'deepseek'
  process.env.PUFFIN_DEEPSEEK_MODEL = 'deepseek-v4.1-flash'
  process.env.PUFFIN_DEEPSEEK_API_KEY = secrets[0]
  process.env.PUFFIN_GITLAB_TOKEN = secrets[1]
  process.env.PUFFIN_GITHUB_CLIENT_ID = secrets[2]
  process.env.PUFFIN_REQUIRE_SANDBOX = '0'
  t.after(() => {
    for (const k of envKeys) {
      if (saved[k] === undefined) delete process.env[k]
      else process.env[k] = saved[k]
    }
  })
  const app = await listen(0)
  t.after(() => app.close())
  const addr = app.getHttpServer().address()
  assert.ok(addr && typeof addr !== 'string')
  const res = await fetch(`http://127.0.0.1:${addr.port}/api/settings`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('cache-control'), 'no-store')
  const text = await res.text()
  for (const s of secrets) assert.equal(text.includes(s), false)
  const data = JSON.parse(text)
  assert.equal(data.provider, 'deepseek')
  assert.equal(data.model, 'deepseek-v4.1-flash')
  assert.equal(data.requireSandbox, false)
  assert.equal(data.sessionPersistence, 'memory')
  assert.equal(data.githubConfigured, true)
  assert.equal(data.gitlabConfigured, true)
  assert.equal(typeof data.repoSummary.total, 'number')
})
