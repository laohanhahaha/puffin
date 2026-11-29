import 'reflect-metadata'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { GitHubAuthService } from '../github/auth.js'
import { listen } from '../main.js'
import { Projects } from '../project/projects.js'
import { newRun } from '../run/model.js'
import { Runs } from '../run/runs.js'
import { testDirectory } from '../run/test-temp.js'

test('Studio API handles CI failure diagnosis (without leaking token), Repo Memory & Skills CRUD, and Release Notes', async (t) => {
  const home = testDirectory(t, 'puffin-studio-home-')
  const localRepo = testDirectory(t, 'puffin-studio-local-')
  mkdirSync(join(localRepo, '.puffin', 'skills', 'repo-check'), { recursive: true })
  writeFileSync(
    join(localRepo, '.puffin', 'skills', 'repo-check', 'SKILL.md'),
    '---\nname: repo-check\ndescription: Repo local checklist\n---\n\nAlways run pytest before commit.\n',
    'utf8',
  )
  const projectsFile = join(home, 'projects.json')
  writeFileSync(projectsFile, JSON.stringify([{ id: 'local/demo', path: localRepo, defaultBranch: 'main' }]), 'utf8')

  let sawAuthOnBlob = false
  const fakeGh = createServer((req, res) => {
    const url = req.url ?? ''
    if (url.startsWith('/blob/log-501')) {
      sawAuthOnBlob = Boolean(req.headers.authorization)
      res.setHeader('Content-Type', 'text/plain; charset=utf-8')
      res.end('2026-11-28T10:00:00Z \x1b[31mFAILED tests/test_auth.py::test_refresh - AssertionError: expected 200\x1b[0m\n')
      return
    }
    res.setHeader('Content-Type', 'application/json')
    if (url.startsWith('/repos/acme/app/actions/runs?status=failure')) {
      res.end(
        JSON.stringify({
          workflow_runs: [
            {
              id: 501,
              name: 'CI Tests',
              display_title: 'fix: refresh token',
              head_branch: 'feat/refresh',
              head_sha: 'abcdef1234567',
              event: 'push',
              conclusion: 'failure',
              updated_at: '2026-11-28T12:00:00Z',
              html_url: 'https://github.com/acme/app/actions/runs/501',
            },
          ],
        }),
      )
      return
    }
    if (url === '/repos/acme/app/actions/runs/501') {
      res.end(
        JSON.stringify({
          id: 501,
          name: 'CI Tests',
          head_branch: 'feat/refresh',
          head_sha: 'abcdef1234567',
          html_url: 'https://github.com/acme/app/actions/runs/501',
        }),
      )
      return
    }
    if (url.startsWith('/repos/acme/app/actions/runs/501/jobs')) {
      res.end(
        JSON.stringify({
          jobs: [
            {
              id: 9001,
              name: 'pytest',
              conclusion: 'failure',
              steps: [
                { name: 'Checkout', conclusion: 'success' },
                { name: 'Run pytest', conclusion: 'failure' },
              ],
            },
          ],
        }),
      )
      return
    }
    if (url === '/repos/acme/app/actions/jobs/9001/logs') {
      const host = req.headers.host ?? '127.0.0.1'
      res.statusCode = 302
      res.setHeader('Location', `http://${host}/blob/log-501`)
      res.end()
      return
    }
    if (url.startsWith('/repos/acme/app/pulls?state=closed')) {
      res.end(
        JSON.stringify([
          {
            number: 88,
            title: 'feat(api): add cursor pagination',
            merged_at: new Date().toISOString(),
            user: { login: 'alice' },
            labels: [{ name: 'feature' }],
            html_url: 'https://github.com/acme/app/pull/88',
          },
        ]),
      )
      return
    }
    if (url.startsWith('/repos/acme/app/issues?state=closed')) {
      res.end(
        JSON.stringify([
          {
            number: 77,
            title: '修复空页码报错',
            closed_at: new Date().toISOString(),
            user: { login: 'bob' },
            labels: [{ name: 'bug' }],
            html_url: 'https://github.com/acme/app/issues/77',
          },
        ]),
      )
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
    PUFFIN_PROJECTS: process.env.PUFFIN_PROJECTS,
    PUFFIN_REPO_ALLOWLIST: process.env.PUFFIN_REPO_ALLOWLIST,
    PUFFIN_GITHUB_API: process.env.PUFFIN_GITHUB_API,
    PUFFIN_GITHUB_CLIENT_ID: process.env.PUFFIN_GITHUB_CLIENT_ID,
    PUFFIN_GITHUB_OAUTH_URL: process.env.PUFFIN_GITHUB_OAUTH_URL,
  }
  process.env.PUFFIN_HOME = home
  process.env.PUFFIN_PROJECTS = projectsFile
  process.env.PUFFIN_REPO_ALLOWLIST = 'acme/*,local/*'
  process.env.PUFFIN_GITHUB_API = ghBase
  process.env.PUFFIN_GITHUB_CLIENT_ID = 'puffin-studio-test'
  process.env.PUFFIN_GITHUB_OAUTH_URL = ghBase

  const app = await listen(0)
  try {
    const auth = app.get(GitHubAuthService)
    t.mock.method(auth, 'getValidToken', async () => 'ghu_studio_secret_token')
    t.mock.method(auth, 'status', () => ({ configured: true, authenticated: true, source: 'oauth' as const }))
    app.get(Projects).replaceSynced([
      { id: 'acme/app', url: 'https://github.com/acme/app.git', defaultBranch: 'main', permissions: { push: true }, source: 'github_sync' },
    ])

    const runs = app.get(Runs)
    const delivered = newRun({ repoId: 'local/demo', task: '优化构建脚本速度', approvalMode: 'never', publish: false }, 'main', 4)
    delivered.id = 'run_rel_1'
    delivered.status = 'delivered_local'
    delivered.finishedAt = Date.now()
    runs.entries.set(delivered.id, { run: delivered, worktree: localRepo, tracePath: join(home, 't'), reportPath: join(home, 'r') })

    const addr = app.getHttpServer().address()
    assert.ok(addr && typeof addr !== 'string')
    const base = `http://127.0.0.1:${addr.port}/api/studio`
    const headers = { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' }

    // 1. CI Failures & Diagnosis (ensuring Authorization is stripped on redirect to blob)
    const ciList = (await (await fetch(`${base}/ci-failures?repo=acme/app`)).json()) as {
      supported: boolean
      runs: Array<{ id: number; name: string }>
    }
    assert.equal(ciList.supported, true)
    assert.equal(ciList.runs[0]?.id, 501)

    const diagRes = await fetch(`${base}/ci-diagnosis?repo=acme/app&runId=501`)
    assert.equal(diagRes.status, 200)
    const diagText = await diagRes.text()
    assert.equal(diagText.includes('ghu_studio_secret_token'), false)
    assert.equal(sawAuthOnBlob, false)
    const diag = JSON.parse(diagText) as { failedJobs: Array<{ failedSteps: string[] }>; logExcerpt: string; suggestedTask: string }
    assert.deepEqual(diag.failedJobs[0]?.failedSteps, ['Run pytest'])
    assert.ok(diag.logExcerpt.includes('FAILED tests/test_auth.py::test_refresh'))
    assert.ok(diag.suggestedTask.includes('CI Tests'))

    // 2. Repo Memory & User Skills Studio
    const saveMemRes = await fetch(`${base}/memory`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ repoId: 'local/demo', topic: 'project-conventions', notes: ['所有 API 响应保持向后兼容', '禁止引入紫色样式'] }),
    })
    assert.equal(saveMemRes.status, 200)
    assert.equal(existsSync(join(localRepo, '.puffin', 'memory', 'MEMORY.md')), true)
    const topicMd = readFileSync(join(localRepo, '.puffin', 'memory', 'topics', 'project-conventions.md'), 'utf8')
    assert.ok(topicMd.includes('- 所有 API 响应保持向后兼容'))

    const badSkill = await fetch(`${base}/skills`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ name: '../bad', description: 'oops', body: 'hack' }),
    })
    assert.equal(badSkill.status, 400)

    const saveSkill = await fetch(`${base}/skills`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({ name: 'strict-review', description: '发布前严格安全检查', body: '检查 SQL 拼接与硬编码密钥。' }),
    })
    assert.equal(saveSkill.status, 200)
    const skillMd = readFileSync(join(home, 'skills', 'strict-review', 'SKILL.md'), 'utf8')
    assert.ok(skillMd.startsWith('---\nname: strict-review\ndescription: 发布前严格安全检查\n---'))

    const knowledge = (await (await fetch(`${base}/knowledge?repo=local/demo`)).json()) as {
      topics: Array<{ slug: string; notes: string[] }>
      skills: Array<{ name: string; source: string }>
    }
    assert.equal(knowledge.topics.find((x) => x.slug === 'project-conventions')?.notes.length, 2)
    assert.ok(knowledge.skills.some((s) => s.name === 'strict-review' && s.source === 'user'))
    assert.ok(knowledge.skills.some((s) => s.name === 'repo-check' && s.source === 'repo'))

    const delSkill = await fetch(`${base}/skills/strict-review`, { method: 'DELETE', headers: { 'X-Puffin-Client': 'web' } })
    assert.equal(delSkill.status, 200)
    assert.equal(existsSync(join(home, 'skills', 'strict-review')), false)

    // 3. Release Notes combining GitHub merged PRs, closed Issues, and local Puffin runs
    const relRes = await fetch(`${base}/release-notes`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ repoIds: ['acme/app', 'local/demo'], sinceDays: 7 }),
    })
    assert.equal(relRes.status, 201)
    const rel = (await relRes.json()) as {
      stats: { mergedPrs: number; closedIssues: number; puffinRuns: number }
      markdown: string
    }
    assert.equal(rel.stats.mergedPrs, 1)
    assert.equal(rel.stats.closedIssues, 1)
    assert.equal(rel.stats.puffinRuns, 1)
    assert.ok(rel.markdown.includes('add cursor pagination'))
    assert.ok(rel.markdown.includes('修复空页码报错'))
    assert.ok(rel.markdown.includes('优化构建脚本速度'))
  } finally {
    await app.close()
    await new Promise<void>((resolve) => fakeGh.close(() => resolve()))
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
})
