import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { listen } from '../main.js'
import { fixture, pythonAvailable, root, until } from './fixture.js'
import { Runs } from './runs.js'

test('CLI archives a local run and a restarted gateway reads its full history', {skip: !pythonAvailable()}, async t => {
  const f = await fixture(t, 'real')
  f.input.approvalMode = 'auto'
  const entry = await f.create()
  await until(() => entry.run.finishedAt, 15000)
  const {run, tracePath, reportPath} = entry
  assert.equal(run.status, 'delivered_local')
  assert.equal((await f.post(`/runs/${run.id}/resume`,{})).status,409)
  const trace = readFileSync(tracePath), report = readFileSync(reportPath)
  const output = execFileSync(process.env.PUFFIN_PYTHON!, ['-m','puffin','--remove-worktree',run.id], {
    cwd: root, encoding: 'utf8', windowsHide: true,
  })
  assert.ok(output.includes('puffin/'+run.id)); assert.equal(existsSync(entry.worktree),false)
  assert.equal(f.git('rev-parse','puffin/'+run.id),run.changes?.head_sha)
  const restarted = await listen(0); t.after(()=>restarted.close())
  const restored = restarted.get(Runs).entries.get(run.id)!
  assert.equal(restored.reportPath,join(f.home,'archive',run.id,'runs','report.json'))
  assert.deepEqual(readFileSync(restored.reportPath), report)
  assert.deepEqual(readFileSync(restored.tracePath), trace)
  assert.deepEqual(restored.run.steps, run.steps)
  assert.equal(restored.run.status, run.status)
})
