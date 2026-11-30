import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Projects } from '../project/projects.js'
import { Runner } from '../run/runner.js'
import { PluginsService } from './plugins.js'

test('PluginsService installs templates, toggles, edits, dry-run tests, and deletes user plugins', () => {
  const prevHome = process.env.PUFFIN_HOME
  const tempHome = mkdtempSync(join(tmpdir(), 'puffin-plugins-gw-'))
  process.env.PUFFIN_HOME = tempHome
  try {
    const runner = new Runner()
    const projects = new Projects()
    const service = new PluginsService(runner, projects)

    const initial = service.list()
    assert.equal(initial.plugins.length, 0)
    assert.ok(initial.templates.some((t) => t.id === 'todo-radar'))
    assert.ok(initial.templates.some((t) => t.id === 'guard-rails'))

    const installed = service.installTemplate({ template: 'todo-radar' })
    const todo = installed.plugins.find((p) => p.name === 'todo-radar')
    assert.ok(todo)
    assert.equal(todo.loaded, true)
    assert.deepEqual(todo.tools, ['scan_todos'])
    assert.deepEqual(todo.commands, ['todos'])

    const tested = service.testPlugin('todo-radar', {})
    assert.equal(tested.ok, true)
    assert.deepEqual(tested.tools, ['scan_todos'])

    const disabled = service.toggle('todo-radar', { enabled: false })
    assert.equal(disabled.plugins.find((p) => p.name === 'todo-radar')?.enabled, false)
    assert.equal(disabled.plugins.find((p) => p.name === 'todo-radar')?.loaded, false)

    const reenabled = service.toggle('todo-radar', { enabled: true })
    assert.equal(reenabled.plugins.find((p) => p.name === 'todo-radar')?.loaded, true)

    const custom = service.saveUserPlugin('hello-ext', {
      description: 'Custom test plugin',
      code: [
        'def setup(api):',
        '    api.register_tool("greet_user", schema={"name": "string"}, description="Greet someone", run=lambda args: f"hi {args.get(\'name\', \'world\')}")',
      ].join('\n'),
    })
    const hello = custom.plugins.find((p) => p.name === 'hello-ext')
    assert.ok(hello)
    assert.equal(hello.loaded, true)
    assert.deepEqual(hello.tools, ['greet_user'])

    const afterDelete = service.deleteUserPlugin('hello-ext')
    assert.equal(afterDelete.plugins.some((p) => p.name === 'hello-ext'), false)
  } finally {
    if (prevHome === undefined) delete process.env.PUFFIN_HOME
    else process.env.PUFFIN_HOME = prevHome
    rmSync(tempHome, { recursive: true, force: true })
  }
})
