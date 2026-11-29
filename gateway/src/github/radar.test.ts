import 'reflect-metadata'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { listen } from '../main.js'
import { until } from '../run/fixture.js'
import { testDirectory } from '../run/test-temp.js'
import { GitHubAuthService } from './auth.js'

test('GitHub radar returns open issues, pulls, and issue detail without leaking credentials', async t => {
  const secret = 'ghu_radar_' + randomUUID().replaceAll('-', '')
  let origin = ''
  const server = createServer(async (req, res) => {
    const send = (data: unknown, status = 200) => {
      res.writeHead(status, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(data))
    }
    const url = new URL(req.url!, origin)
    if (req.method === 'POST' && url.pathname === '/login/device/code') {
      return send({ device_code: 'dev1', user_code: 'ABCD-5678', verification_uri: `${origin}/login/device`, expires_in: 60, interval: 1 })
    }
    if (req.method === 'POST' && url.pathname === '/login/oauth/access_token') {
      return send({ access_token: secret, expires_in: 3600 })
    }
    if (req.headers.authorization !== `Bearer ${secret}`) return send({}, 401)
    if (url.pathname === '/user') return send({ login: 'radar-user' })
    if (url.pathname === '/user/repos') {
      return send([{ full_name: 'radar-org/app', default_branch: 'main', private: false, permissions: { push: true } }])
    }
    if (url.pathname === '/user/installations') {
      return send({ installations: [{ id: 9, permissions: { contents: 'write', pull_requests: 'write', issues: 'write', metadata: 'read' } }] })
    }
    if (url.pathname === '/user/installations/9/repositories') {
      return send({ repositories: [{ full_name: 'radar-org/app' }] })
    }
    if (url.pathname === '/repos/radar-org/app/issues') {
      return send([
        {
          number: 42,
          title: 'Fix pagination edge case',
          body: 'Page 0 crashes with KeyError',
          user: { login: 'alice' },
          labels: [{ name: 'bug', color: 'd73a4a' }],
          comments: 2,
          updated_at: '2026-11-28T10:00:00Z',
          html_url: 'https://github.com/radar-org/app/issues/42',
        },
        {
          number: 43,
          title: 'PR item should be filtered out',
          pull_request: { url: 'https://api.github.com/repos/radar-org/app/pulls/43' },
        },
      ])
    }
    if (url.pathname === '/repos/radar-org/app/pulls') {
      return send([
        {
          number: 43,
          title: 'Draft: add cursor pagination',
          draft: true,
          head: { ref: 'puffin/run_1' },
          base: { ref: 'main' },
          user: { login: 'radar-user' },
          updated_at: '2026-11-28T11:00:00Z',
          html_url: 'https://github.com/radar-org/app/pull/43',
        },
      ])
    }
    if (url.pathname === '/repos/radar-org/app/issues/42') {
      return send({
        number: 42,
        title: 'Fix pagination edge case',
        body: 'Repro: pass page=0 to GET /items',
        user: { login: 'alice' },
        labels: [{ name: 'bug', color: 'd73a4a' }],
        html_url: 'https://github.com/radar-org/app/issues/42',
      })
    }
    if (url.pathname === '/repos/radar-org/app/issues/42/comments') {
      return send([{ user: { login: 'bob' }, body: 'Should return 400 with clear message.', updated_at: '2026-11-28T10:30:00Z' }])
    }
    send({}, 404)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const addr = server.address()
  assert.ok(addr && typeof addr !== 'string')
  origin = `http://127.0.0.1:${addr.port}`

  const home = testDirectory(t, 'puffin-radar-')
  const saved = {
    PUFFIN_HOME: process.env.PUFFIN_HOME,
    PUFFIN_GITHUB_API: process.env.PUFFIN_GITHUB_API,
    PUFFIN_GITHUB_OAUTH_URL: process.env.PUFFIN_GITHUB_OAUTH_URL,
    PUFFIN_GITHUB_CLIENT_ID: process.env.PUFFIN_GITHUB_CLIENT_ID,
    PUFFIN_PROJECTS: process.env.PUFFIN_PROJECTS,
    PUFFIN_REPO_ALLOWLIST: process.env.PUFFIN_REPO_ALLOWLIST,
  }
  Object.assign(process.env, {
    PUFFIN_HOME: home,
    PUFFIN_GITHUB_API: origin,
    PUFFIN_GITHUB_OAUTH_URL: origin,
    PUFFIN_GITHUB_CLIENT_ID: 'radar-client',
  })
  delete process.env.PUFFIN_PROJECTS
  delete process.env.PUFFIN_REPO_ALLOWLIST
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })

  const app = await listen(0)
  t.after(() => app.close())
  const gw = app.getHttpServer().address()
  assert.ok(gw && typeof gw !== 'string')
  const base = `http://127.0.0.1:${gw.port}/api`

  const auth = app.get(GitHubAuthService)
  await auth.start()
  await until(() => auth.status().pendingFlow?.status === 'approved', 15000)

  // Non-allowlisted repo is rejected
  const denied = await fetch(`${base}/github/radar?repo=evil/repo`)
  assert.equal(denied.status, 403)

  // Radar summary filters PRs from /issues and returns both lists cleanly
  const radarRes = await fetch(`${base}/github/radar?repo=radar-org/app`)
  assert.equal(radarRes.status, 200)
  assert.equal(radarRes.headers.get('cache-control'), 'no-store')
  const radarText = await radarRes.text()
  assert.equal(radarText.includes(secret), false)
  const radar = JSON.parse(radarText)
  assert.equal(radar.supported, true)
  assert.equal(radar.issues.length, 1)
  assert.equal(radar.issues[0].number, 42)
  assert.equal(radar.issues[0].labels[0].color, '#d73a4a')
  assert.equal(radar.pulls.length, 1)
  assert.equal(radar.pulls[0].number, 43)
  assert.equal(radar.pulls[0].draft, true)
  assert.equal(radar.pulls[0].headRef, 'puffin/run_1')

  // Issue detail builds suggested task including comments
  const detailRes = await fetch(`${base}/github/issue?repo=radar-org/app&number=42`)
  assert.equal(detailRes.status, 200)
  const detailText = await detailRes.text()
  assert.equal(detailText.includes(secret), false)
  const detail = JSON.parse(detailText)
  assert.equal(detail.number, 42)
  assert.equal(detail.comments.length, 1)
  assert.match(detail.suggestedTask, /Issue #42/)
  assert.match(detail.suggestedTask, /Should return 400/)
})
