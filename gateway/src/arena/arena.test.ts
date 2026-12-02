import 'reflect-metadata'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { ArenaService } from './arena.js'
import { Models } from '../models/models.js'
import { Projects } from '../project/projects.js'
import { fixture, until } from '../run/fixture.js'
import { refereeLaunchConfig, Runner } from '../run/runner.js'
import { Runs } from '../run/runs.js'
import { testDirectory } from '../run/test-temp.js'

test('ArenaService launches two isolated runs, hydrates stats, and selects a winner', async (t) => {
  const f = await fixture(t, 'slow')
  const projects = f.app.get(Projects)
  const runs = f.app.get(Runs)
  const runner = f.app.get(Runner)
  const arena = new ArenaService(runner, projects, runs)

  const created = await arena.create({
    repoId: f.input.repoId,
    task: 'Compare two approaches for rate limiting',
    approvalMode: 'ask',
    slotA: { label: '方案 A · 保守', strategy: '最小侵入修改' },
    slotB: { label: '方案 B · 重构', strategy: '彻底模块解耦' },
  })
  assert.equal(created.contestants.length, 2)
  assert.ok(created.contestants[0].runId)
  assert.ok(created.contestants[1].runId)
  assert.notEqual(created.contestants[0].runId, created.contestants[1].runId)

  const list = arena.list()
  assert.equal(list.length, 1)
  assert.equal(list[0].id, created.id)

  const decided = await arena.selectWinner(created.id, { winner: 'A', cancelOther: true })
  assert.equal(decided.winnerSlot, 'A')
  const loserId = decided.contestants[1].runId!
  await until(() => runs.entries.get(loserId)?.run.status === 'cancelled')
  await runs.cancel(decided.contestants[0].runId!)
})

test('Models.ping probes local relay latency without leaking API keys, and refereeLaunchConfig isolates credentials', async (t) => {
  const seenHeaders: Record<string, string | string[] | undefined>[] = []
  const srv = createServer((req, res) => {
    seenHeaders.push(req.headers)
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ data: [] }))
  })
  srv.listen(0, '127.0.0.1')
  await once(srv, 'listening')
  t.after(() => srv.close())
  const addr = srv.address()
  assert.ok(addr && typeof addr === 'object')

  process.env.PUFFIN_HOME = testDirectory(t, 'models-ping-')
  const models = new Models()
  const created = models.create({
    name: 'Relay Claude',
    provider: 'anthropic',
    model: 'claude-sonnet-4-6',
    baseUrl: `http://127.0.0.1:${addr.port}/v1`,
    apiKey: 'sk-secret-referee-token-9999',
    setDefault: false,
  })

  const ping = await models.ping(created.id)
  assert.equal(ping.ok, true)
  assert.equal(ping.status, 200)
  assert.ok(ping.latencyMs >= 1)
  assert.ok(!JSON.stringify(ping).includes('sk-secret-referee-token-9999'))
  assert.equal(seenHeaders[0]?.['x-api-key'], 'sk-secret-referee-token-9999')

  const resolved = models.resolve(created.id)!
  const refCfg = refereeLaunchConfig(resolved)
  assert.deepEqual(refCfg.argv, [
    '--referee-provider',
    'anthropic',
    '--referee-model',
    'claude-sonnet-4-6',
    '--referee-base-url',
    `http://127.0.0.1:${addr.port}/v1`,
  ])
  assert.ok(!refCfg.argv.join(' ').includes('sk-secret-referee-token-9999'))
  assert.equal(refCfg.env.PUFFIN_REFEREE_API_KEY, 'sk-secret-referee-token-9999')
})
