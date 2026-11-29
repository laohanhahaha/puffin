import 'reflect-metadata'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { Projects } from '../project/projects.js'
import { Runner } from './runner.js'
import { validate, type Input } from './model.js'
import { testDirectory } from './test-temp.js'

test('project options select the sandbox for ordinary runs and PR rounds', t => {
  const dir = testDirectory(t, 'puffin-sandbox-')
  const file = join(dir, 'projects.json')
  t.mock.method(Runner.prototype, 'launch', (argv: string[]) => argv)
  const saved = {projects:process.env.PUFFIN_PROJECTS, allow:process.env.PUFFIN_REPO_ALLOWLIST, required:process.env.PUFFIN_REQUIRE_SANDBOX}
  t.after(() => {
    for (const [key, value] of Object.entries({PUFFIN_PROJECTS:saved.projects, PUFFIN_REPO_ALLOWLIST:saved.allow, PUFFIN_REQUIRE_SANDBOX:saved.required})) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.PUFFIN_PROJECTS = file
  process.env.PUFFIN_REPO_ALLOWLIST = 'local/*'
  const project = {id:'local/one', path:dir, defaultBranch:'main'}
  process.env.PUFFIN_REQUIRE_SANDBOX = '1'
  writeFileSync(file, JSON.stringify([project, {...project, id:'local/two'}]))
  assert.throws(() => new Projects(), /local\/one, local\/two/)
  for (const extra of [{sandbox:'podman'}, {sandbox:'docker', runnerArgs:['--sandbox=none']}]) {
    writeFileSync(file, JSON.stringify([{...project, ...extra}]))
    assert.throws(() => new Projects(), /sandbox/)
  }
  writeFileSync(file, JSON.stringify([{...project, sandbox:'docker'}]))
  const selected = new Projects().require(project.id)
  const input: Input = {repoId:project.id, task:'--sandbox none', approvalMode:'ask', publish:false}
  const runner = new Runner()
  assert.deepEqual(runner.start(selected, input), ['-m','puffin','--json','--sandbox','docker','--phases','--worktree','--approval','ask','--cwd',dir,'--',input.task])
  assert.deepEqual(runner.followUp(selected, 'root', input), ['-m','puffin','--json','--follow-up','root','--approval','ask','--sandbox','docker'])
  assert.throws(() => validate({...input, sandbox:'none'} as Input))
})
