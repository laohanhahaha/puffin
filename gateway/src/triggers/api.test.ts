import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { apiOrigin, PollError, TriggerApi } from './api.js'

test('poll transport handles cached pages, throttling and redirects without sharing credentials', async t => {
  const auth: boolean[] = []
  const server = createServer((req, res) => {
    auth.push(req.headers.authorization === 'Bearer test-fixture')
    if (req.url?.endsWith('/limited')) res.writeHead(429, {'Retry-After':'3'})
    else if (req.url?.endsWith('/redirect')) res.writeHead(302, {Location:'https://example.invalid'})
    else if (req.headers['if-none-match'] === '"v1"') res.writeHead(304)
    else res.writeHead(200, {ETag:'"v1"'})
    res.end('[]')
  })
  server.listen(0, '127.0.0.1'); await once(server,'listening'); t.after(()=>server.close())
  const address = server.address(); assert.ok(address && typeof address !== 'string')
  const api = new TriggerApi(`http://127.0.0.1:${address.port}`, ()=>'test-fixture')
  const result = await api.request('/repos/org/repo/issues'); assert.deepEqual(result.data, [])
  assert.equal((await api.request('/repos/org/repo/issues',{etag:result.etag})).unchanged, true)
  await assert.rejects(api.request('/repos/org/repo/limited'), e => e instanceof PollError && e.retryMs === 3000)
  await assert.rejects(api.request('/repos/org/repo/redirect'), /HTTP 302/)
  await assert.rejects(api.request('//example.invalid/repos/org/repo/issues'), /路径无效/)
  assert.deepEqual(auth,[true,true,true,true])
  assert.throws(()=>apiOrigin('http://user@127.0.0.1:80'))
})
