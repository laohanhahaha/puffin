import 'reflect-metadata'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { Projects } from './projects.js'
import { Runner } from '../run/runner.js'
import { fixture } from '../run/fixture.js'

test('only the local project can select preloaded skills', async t => {
  const f = await fixture(t, 'ok')
  const file = process.env.PUFFIN_PROJECTS!
  const config = {id: f.input.repoId, path: f.repo, defaultBranch: 'main'}
  for (const skills of ['abc', ['../abc'], ['a b'], [5], ['a'.repeat(41)]]) {
    writeFileSync(file, JSON.stringify([{...config, skills}]))
    assert.throws(() => new Projects(), /skills/)
  }
  writeFileSync(file, JSON.stringify([{...config, skills: ['test-style', 'docs']}]))
  const project = new Projects().require(f.input.repoId)
  const runner = f.app.get(Runner)
  let argv: string[] = []
  runner.launch = args => { argv = args; throw new Error('capture') }
  assert.throws(() => runner.start(project, {...f.input, approvalMode:'auto'}), /capture/)
  assert.deepEqual(argv.slice(3, 7), ['--skill', 'test-style', '--skill', 'docs'])
  assert.equal((await f.post('/runs', {...f.input, skills: ['injected']})).status, 400)
})
