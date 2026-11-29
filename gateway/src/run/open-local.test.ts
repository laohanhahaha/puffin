import 'reflect-metadata'
import assert from 'node:assert/strict'
import { mkdirSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { listen } from '../main.js'
import { newRun } from './model.js'
import { isWithinDirectory, planLocalLaunch } from './open-local.js'
import { Runs } from './runs.js'
import { testDirectory } from './test-temp.js'

test('planLocalLaunch resolves Windows VS Code and terminal commands without shell interpolation', () => {
  const dir = 'C:\\Users\\demo\\.puffin\\worktrees\\run_1'
  const codePath = 'C:\\Users\\demo\\AppData\\Local\\Programs\\Microsoft VS Code\\Code.exe'
  const wtPath = 'C:\\Users\\demo\\AppData\\Local\\Microsoft\\WindowsApps\\wt.exe'

  const vscode = planLocalLaunch(
    'vscode',
    dir,
    'win32',
    { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' },
    (p) => p === codePath,
  )
  assert.equal(vscode.command, codePath)
  assert.deepEqual(vscode.args, [dir])

  const term = planLocalLaunch(
    'terminal',
    dir,
    'win32',
    { LOCALAPPDATA: 'C:\\Users\\demo\\AppData\\Local' },
    (p) => p === wtPath,
  )
  assert.equal(term.command, wtPath)
  assert.deepEqual(term.args, ['-d', dir])

  const fallback = planLocalLaunch('terminal', dir, 'win32', { SystemRoot: 'C:\\Windows' }, () => false)
  assert.equal(fallback.command, 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe')
  assert.equal(fallback.extraEnv?.PUFFIN_OPEN_DIR, dir)
})

test('isWithinDirectory blocks directory traversal and accepts nested paths', () => {
  assert.equal(isWithinDirectory('/tmp/puffin/worktrees/r1', '/tmp/puffin', 'linux'), true)
  assert.equal(isWithinDirectory('/tmp/puffin/../etc', '/tmp/puffin', 'linux'), false)
  assert.equal(isWithinDirectory('C:\\Users\\a\\.puffin\\worktrees\\r1', 'c:\\users\\a\\.puffin', 'win32'), true)
})

test('POST /api/runs/:id/open enforces target validation, containment, and dry-run handoff', async (t) => {
  const home = testDirectory(t, 'puffin-open-home-')
  const outside = testDirectory(t, 'puffin-open-outside-')
  const worktree = join(home, 'worktrees', 'run_valid')
  mkdirSync(worktree, { recursive: true })

  const prevHome = process.env.PUFFIN_HOME
  const prevDry = process.env.PUFFIN_OPEN_DRY_RUN
  const prevProjects = process.env.PUFFIN_PROJECTS
  process.env.PUFFIN_HOME = home
  process.env.PUFFIN_OPEN_DRY_RUN = '1'
  delete process.env.PUFFIN_PROJECTS

  const app = await listen(0)
  try {
    const addr = app.getHttpServer().address()
    assert.ok(addr && typeof addr !== 'string')
    const base = `http://127.0.0.1:${addr.port}`

    const runs = app.get(Runs)
    const validRun = newRun({ repoId: 'demo/repo', task: 'check', approvalMode: 'never', publish: false }, 'main', 4)
    validRun.id = 'run_valid'
    runs.entries.set(validRun.id, {
      run: validRun,
      worktree,
      tracePath: join(home, 't1.jsonl'),
      reportPath: join(home, 'r1.json'),
    })

    const escapedRun = newRun({ repoId: 'demo/repo', task: 'escape', approvalMode: 'never', publish: false }, 'main', 4)
    escapedRun.id = 'run_escaped'
    runs.entries.set(escapedRun.id, {
      run: escapedRun,
      worktree: outside,
      tracePath: join(home, 't2.jsonl'),
      reportPath: join(home, 'r2.json'),
    })

    const post = (id: string, body: unknown) =>
      fetch(`${base}/api/runs/${id}/open`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' },
        body: JSON.stringify(body),
      })

    const badTarget = await post('run_valid', { target: 'calc.exe' })
    assert.equal(badTarget.status, 400)

    const missing = await post('run_missing', { target: 'vscode' })
    assert.equal(missing.status, 404)

    const escaped = await post('run_escaped', { target: 'terminal' })
    assert.equal(escaped.status, 409)

    const ok = await post('run_valid', { target: 'vscode' })
    assert.equal(ok.status, 201)
    const payload = (await ok.json()) as { ok: boolean; target: string; path: string }
    assert.equal(payload.ok, true)
    assert.equal(payload.target, 'vscode')
    assert.equal(payload.path, realpathSync(worktree))
  } finally {
    await app.close()
    if (prevHome === undefined) delete process.env.PUFFIN_HOME
    else process.env.PUFFIN_HOME = prevHome
    if (prevDry === undefined) delete process.env.PUFFIN_OPEN_DRY_RUN
    else process.env.PUFFIN_OPEN_DRY_RUN = prevDry
    if (prevProjects === undefined) delete process.env.PUFFIN_PROJECTS
    else process.env.PUFFIN_PROJECTS = prevProjects
  }
})
