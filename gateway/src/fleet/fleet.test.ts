import 'reflect-metadata'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { GitHubAuthService } from '../github/auth.js'
import { listen } from '../main.js'
import { Projects } from '../project/projects.js'
import { newRun } from '../run/model.js'
import { Runs } from '../run/runs.js'
import { testDirectory } from '../run/test-temp.js'

test('Fleet health aggregates GitHub signals (with 403 Actions fallback), campaigns, and safe worktree cleanup', async (t) => {
  const home = testDirectory(t, 'puffin-fleet-home-')
  const worktreesDir = join(home, 'worktrees')
  const finishedWt = join(worktreesDir, 'run_finished')
  const activeWt = join(worktreesDir, 'run_active')
  const orphanWt = join(worktreesDir, 'orphan_tmp')

  mkdirSync(join(finishedWt, '.puffin', 'runs', 'run_finished'), { recursive: true })
  writeFileSync(join(finishedWt, '.puffin', 'runs', 'run_finished', 'report.json'), JSON.stringify({ run_id: 'run_finished', status: 'completed' }))
  writeFileSync(join(finishedWt, 'payload.txt'), 'x'.repeat(2048))

  mkdirSync(activeWt, { recursive: true })
  writeFileSync(join(activeWt, 'busy.txt'), 'y'.repeat(1024))

  mkdirSync(orphanWt, { recursive: true })
  writeFileSync(join(orphanWt, 'trash.txt'), 'z'.repeat(512))

  const fakeGh = createServer((req, res) => {
    res.setHeader('Content-Type', 'application/json')
    if (req.url?.startsWith('/repos/acme/api/issues')) {
      res.end(
        JSON.stringify([
          { number: 1, title: 'Real issue' },
          { number: 2, title: 'PR disguised as issue', pull_request: { url: 'x' } },
        ]),
      )
      return
    }
    if (req.url?.startsWith('/repos/acme/api/pulls')) {
      res.end(JSON.stringify([{ number: 2, title: 'Fix PR' }]))
      return
    }
    if (req.url?.startsWith('/repos/acme/api/actions/runs')) {
      // Simulate GitHub App without actions:read permission -> should fallback cleanly.
      res.statusCode = 403
      res.end(JSON.stringify({ message: 'Resource not accessible by integration' }))
      return
    }
    if (req.url?.startsWith('/repos/acme/api/commits/main/status')) {
      res.end(JSON.stringify({ state: 'success', total_count: 1 }))
      return
    }
    res.statusCode = 404
    res.end('{}')
  })

  await new Promise<void>((resolve) => fakeGh.listen(0, '127.0.0.1', resolve))
  const ghAddr = fakeGh.address()
  assert.ok(ghAddr && typeof ghAddr !== 'string')
  const ghBase = `http://127.0.0.1:${ghAddr.port}`

  const prev = {
    PUFFIN_HOME: process.env.PUFFIN_HOME,
    PUFFIN_GITHUB_API: process.env.PUFFIN_GITHUB_API,
    PUFFIN_GITHUB_CLIENT_ID: process.env.PUFFIN_GITHUB_CLIENT_ID,
    PUFFIN_GITHUB_OAUTH_URL: process.env.PUFFIN_GITHUB_OAUTH_URL,
    PUFFIN_PROJECTS: process.env.PUFFIN_PROJECTS,
    PUFFIN_REPO_ALLOWLIST: process.env.PUFFIN_REPO_ALLOWLIST,
  }
  process.env.PUFFIN_HOME = home
  process.env.PUFFIN_GITHUB_API = ghBase
  process.env.PUFFIN_GITHUB_CLIENT_ID = 'puffin-fleet-test'
  process.env.PUFFIN_GITHUB_OAUTH_URL = ghBase
  process.env.PUFFIN_REPO_ALLOWLIST = 'acme/*'
  delete process.env.PUFFIN_PROJECTS

  const app = await listen(0)
  try {
    const auth = app.get(GitHubAuthService)
    t.mock.method(auth, 'getValidToken', async () => 'ghu_secret_fleet_token')
    t.mock.method(auth, 'status', () => ({ configured: true, authenticated: true, source: 'oauth' as const }))
    app.get(Projects).replaceSynced([
      { id: 'acme/api', url: 'https://github.com/acme/api.git', defaultBranch: 'main', permissions: { push: true }, source: 'github_sync' },
      { id: 'acme/readonly', url: 'https://github.com/acme/readonly.git', defaultBranch: 'main', permissions: { push: false }, source: 'github_sync' },
    ])

    const runs = app.get(Runs)
    const finRun = newRun({ repoId: 'acme/api', task: 'finished work', approvalMode: 'never', publish: false }, 'main', 4)
    finRun.id = 'run_finished'
    finRun.status = 'delivered'
    finRun.finishedAt = Date.now()
    runs.entries.set(finRun.id, { run: finRun, worktree: finishedWt, tracePath: join(finishedWt, 't'), reportPath: join(finishedWt, 'r') })

    const actRun = newRun({ repoId: 'acme/api', task: 'active work', approvalMode: 'ask', publish: false }, 'main', 4)
    actRun.id = 'run_active'
    actRun.status = 'running'
    runs.entries.set(actRun.id, { run: actRun, worktree: activeWt, tracePath: join(activeWt, 't'), reportPath: join(activeWt, 'r') })

    const addr = app.getHttpServer().address()
    assert.ok(addr && typeof addr !== 'string')
    const base = `http://127.0.0.1:${addr.port}/api/fleet`

    // 1. Health endpoint aggregates GitHub counts, 403 Actions fallback to commit status, and local run counts.
    const healthRes = await fetch(`${base}/health`)
    assert.equal(healthRes.status, 200)
    assert.equal(healthRes.headers.get('cache-control'), 'no-store')
    const healthText = await healthRes.text()
    assert.equal(healthText.includes('ghu_secret_fleet_token'), false)
    const health = JSON.parse(healthText) as {
      authenticated: boolean
      summary: { totalRepos: number; totalOpenIssues: number; totalOpenPulls: number; totalWorktrees: number; reclaimableWorktrees: number }
      repos: Array<{ repoId: string; openIssues?: number; openPulls?: number; ciStatus: string; activeRuns: number; deliveredRuns: number }>
    }
    assert.equal(health.authenticated, true)
    assert.equal(health.summary.totalRepos, 2)
    assert.equal(health.summary.totalWorktrees, 3)
    assert.equal(health.summary.reclaimableWorktrees, 2)
    const apiRepo = health.repos.find((r) => r.repoId === 'acme/api')
    assert.ok(apiRepo)
    assert.equal(apiRepo.openIssues, 1)
    assert.equal(apiRepo.openPulls, 1)
    assert.equal(apiRepo.ciStatus, 'success')
    assert.equal(apiRepo.activeRuns, 1)
    assert.equal(apiRepo.deliveredRuns, 1)

    // 2. Batch endpoint validates inputs and records per-repo errors without crashing on partial failure.
    const badBatch = await fetch(`${base}/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' },
      body: JSON.stringify({ repoIds: [], task: 'upgrade', approvalMode: 'auto', publish: false }),
    })
    assert.equal(badBatch.status, 400)

    const partialBatch = await fetch(`${base}/batch`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' },
      body: JSON.stringify({
        title: '批量升级测试',
        repoIds: ['acme/readonly', 'blocked/other'],
        task: '更新文档与测试',
        approvalMode: 'auto',
        publish: true,
      }),
    })
    assert.equal(partialBatch.status, 201)
    const campaign = (await partialBatch.json()) as { id: string; title: string; items: Array<{ repoId: string; error?: string }> }
    assert.equal(campaign.title, '批量升级测试')
    assert.equal(campaign.items.length, 2)
    assert.ok(campaign.items[0].error?.includes('只读'))
    assert.ok(campaign.items[1].error?.includes('白名单'))

    const listCamp = await (await fetch(`${base}/campaigns`)).json() as Array<{ id: string }>
    assert.equal(listCamp[0]?.id, campaign.id)

    // 3. Worktree list & safe cleanup: refuses traversal & active runs, archives finished report before deletion.
    const wtList = await (await fetch(`${base}/worktrees`)).json() as {
      totalCount: number
      reclaimableCount: number
      items: Array<{ id: string; active: boolean; reclaimable: boolean; orphan: boolean }>
    }
    assert.equal(wtList.totalCount, 3)
    assert.equal(wtList.reclaimableCount, 2)
    assert.equal(wtList.items.find((i) => i.id === 'run_active')?.reclaimable, false)
    assert.equal(wtList.items.find((i) => i.id === 'orphan_tmp')?.orphan, true)

    const cleanupRes = await fetch(`${base}/worktrees/cleanup`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' },
      body: JSON.stringify({ ids: ['../escape', 'run_active', 'run_finished', 'orphan_tmp'] }),
    })
    assert.equal(cleanupRes.status, 201)
    const cleanup = (await cleanupRes.json()) as { removed: string[]; skipped: Array<{ id: string }>; freedBytes: number }
    assert.deepEqual(cleanup.removed.sort(), ['orphan_tmp', 'run_finished'])
    assert.equal(cleanup.skipped.length, 2)
    assert.ok(cleanup.freedBytes >= 2560)
    assert.equal(existsSync(activeWt), true)
    assert.equal(existsSync(finishedWt), false)
    assert.equal(existsSync(orphanWt), false)
    assert.equal(existsSync(join(home, 'archive', 'run_finished', 'runs', 'report.json')), true)
  } finally {
    await app.close()
    await new Promise<void>((resolve) => fakeGh.close(() => resolve()))
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})
