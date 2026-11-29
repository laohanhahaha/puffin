import assert from 'node:assert/strict'
import {test} from 'node:test'
import {testDirectory} from '../run/test-temp.js'
import {TriggerStore} from './store.js'

test('claimed events survive a restart and each repository keeps a bounded window', t => {
  const dir = testDirectory(t, 'puffin-trigger-state-')
  const store = new TriggerStore(dir)
  const state = store.forProject('a/b', new Date(0).toISOString())
  state.seen = Array.from({length:1000},(_,i)=>`comment:${i}`)
  assert.equal(store.claim(state,'event:1'),true)
  const restarted = new TriggerStore(dir)
  const resumed = restarted.forProject('a/b','ignored')
  assert.equal(resumed.seen.length,1000)
  assert.equal(resumed.seen.includes('comment:0'),false)
  assert.equal(restarted.claim(resumed,'event:1'),false)
  assert.equal(restarted.claim(restarted.forProject('a/c','now'),'event:1'),true)
})
