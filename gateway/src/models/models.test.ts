import 'reflect-metadata'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { listen } from '../main.js'
import { testDirectory } from '../run/test-temp.js'
import { Models } from './models.js'

test('models API persists multi-provider relay configs without leaking API keys', async t => {
  const home = testDirectory(t, 'puffin-models-')
  const savedHome = process.env.PUFFIN_HOME
  process.env.PUFFIN_HOME = home
  t.after(() => {
    if (savedHome === undefined) delete process.env.PUFFIN_HOME
    else process.env.PUFFIN_HOME = savedHome
  })

  const secretA = 'sk-relay-alpha-9876543210abcd'
  const secretB = 'sk-ant-beta-1122334455wxyz'

  const first = await listen(0)
  let relayId = ''
  try {
    const addr = first.getHttpServer().address()
    assert.ok(addr && typeof addr !== 'string')
    const base = `http://127.0.0.1:${addr.port}/api/models`
    const headers = { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' }

    // Reject missing client header and bad inputs
    assert.equal((await fetch(base, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 403)
    assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify({ name: 'Bad', provider: 'openai', model: '--inject', baseUrl: 'https://relay.example/v1' }) })).status, 400)
    assert.equal((await fetch(base, { method: 'POST', headers, body: JSON.stringify({ name: 'Bad URL', provider: 'openai', model: 'gpt-5', baseUrl: 'file:///etc/passwd' }) })).status, 400)

    // Create relay DeepSeek Responses model and set as default
    const createdRes = await fetch(base, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: '中转 DeepSeek Flash',
        provider: 'deepseek',
        protocol: 'responses',
        baseUrl: 'https://relay.example.com/v1/',
        model: 'deepseek-v4.1-flash',
        apiKey: secretA,
        setDefault: true,
      }),
    })
    assert.equal(createdRes.status, 201)
    const createdText = await createdRes.text()
    assert.equal(createdText.includes(secretA), false)
    const created = JSON.parse(createdText)
    relayId = created.id
    assert.equal(created.defaultModelId, relayId)
    assert.equal(created.models[0].baseUrl, 'https://relay.example.com/v1')
    assert.equal(created.models[0].hasApiKey, true)
    assert.equal(created.models[0].apiKeyHint, '****abcd')

    // Create second Anthropic relay model
    const secondRes = await fetch(base, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Claude 中转',
        provider: 'anthropic',
        baseUrl: 'https://claude-proxy.example.com/v1',
        model: 'claude-sonnet-4-6',
        apiKey: secretB,
      }),
    })
    assert.equal(secondRes.status, 201)
    assert.equal((await secondRes.text()).includes(secretB), false)

    // Update first model without passing apiKey -> keeps original secret
    const updatedRes = await fetch(`${base}/${relayId}`, {
      method: 'PUT',
      headers,
      body: JSON.stringify({
        name: '中转 DeepSeek Flash v2',
        provider: 'deepseek',
        protocol: 'responses',
        baseUrl: 'https://relay.example.com/v1',
        model: 'deepseek-v4.1-flash',
      }),
    })
    assert.equal(updatedRes.status, 200)
    const updated = await updatedRes.json()
    assert.equal(updated.models.find((m: { id: string }) => m.id === relayId).apiKeyHint, '****abcd')
    assert.equal(first.get(Models).resolve(relayId)?.apiKey, secretA)
    assert.equal(existsSync(join(home, 'gateway/models.json')), true)
  } finally {
    await first.close()
  }

  // Restart gateway and verify persistence + default clearing + deletion
  const second = await listen(0)
  t.after(() => second.close())
  const addr = second.getHttpServer().address()
  assert.ok(addr && typeof addr !== 'string')
  const base = `http://127.0.0.1:${addr.port}/api/models`
  const headers = { 'Content-Type': 'application/json', 'X-Puffin-Client': 'web' }

  const listRes = await fetch(base)
  const listText = await listRes.text()
  assert.equal(listText.includes(secretA) || listText.includes(secretB), false)
  const list = JSON.parse(listText)
  assert.equal(list.models.length, 2)
  assert.equal(list.defaultModelId, relayId)
  assert.equal(second.get(Models).resolve()?.apiKey, secretA)

  // Clear default back to environment fallback
  const clearDefault = await fetch(`${base}/default`, { method: 'POST', headers, body: JSON.stringify({ id: null }) })
  assert.equal(clearDefault.status, 201)
  assert.equal((await clearDefault.json()).defaultModelId, undefined)

  // Delete model
  const del = await fetch(`${base}/${relayId}`, { method: 'DELETE', headers })
  assert.equal(del.status, 200)
  assert.equal((await del.json()).models.length, 1)
})

test('modelLaunchConfig maps relay endpoints to CLI flags and keeps API keys in env only', async () => {
  const { modelLaunchConfig } = await import('../run/runner.js')
  const key = 'sk-never-in-argv-9999'
  const deepseek = modelLaunchConfig({
    id: 'mdl_1',
    name: '中转 Flash',
    provider: 'deepseek',
    protocol: 'responses',
    baseUrl: 'https://relay.example.com/v1',
    model: 'deepseek-v4.1-flash',
    apiKey: key,
    updatedAt: 1,
  })
  assert.deepEqual(deepseek.argv, ['--provider', 'deepseek', '--model', 'deepseek-v4.1-flash', '--base-url', 'https://relay.example.com/v1'])
  assert.equal(deepseek.argv.join(' ').includes(key), false)
  assert.equal(deepseek.env.PUFFIN_DEEPSEEK_API_KEY, key)
  assert.equal(deepseek.env.PUFFIN_DEEPSEEK_PROTOCOL, 'responses')

  const ollama = modelLaunchConfig({
    id: 'mdl_2',
    name: '本机 Ollama',
    provider: 'ollama',
    baseUrl: 'http://127.0.0.1:11434',
    model: 'qwen3.5:4b',
    updatedAt: 2,
  })
  assert.deepEqual(ollama.argv, ['--provider', 'ollama', '--model', 'qwen3.5:4b', '--host', 'http://127.0.0.1:11434'])
  assert.equal(ollama.env.PUFFIN_PROVIDER, 'ollama')
})
