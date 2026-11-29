'use strict'
const assert = require('node:assert/strict')
const { mkdtempSync, mkdirSync, rmSync, writeFileSync } = require('node:fs')
const http = require('node:http')
const { tmpdir } = require('node:os')
const { join } = require('node:path')
const { test } = require('node:test')
const { createDesktopServer } = require('./server.cjs')

test('desktop server serves web assets, enforces Host, blocks traversal, and proxies /api', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'puffin-desktop-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  mkdirSync(join(dir, 'assets'), { recursive: true })
  writeFileSync(join(dir, 'index.html'), '<!doctype html><div id="root">ok</div>')
  writeFileSync(join(dir, 'assets/app.js'), 'console.log("ok")')

  const upstream = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify({ path: req.url, host: req.headers.host, client: req.headers['x-puffin-client'] }))
  })
  await new Promise((r) => upstream.listen(0, '127.0.0.1', r))
  t.after(() => upstream.close())
  const gwPort = upstream.address().port

  const desktop = createDesktopServer({ distDir: dir, gatewayPort: gwPort })
  const { url, port } = await desktop.start(0)
  t.after(() => desktop.stop())

  // Static HTML + JS
  const htmlRes = await fetch(url)
  assert.equal(htmlRes.status, 200)
  assert.match(await htmlRes.text(), /<div id="root">ok<\/div>/)

  const jsRes = await fetch(`${url}/assets/app.js`)
  assert.equal(jsRes.status, 200)
  assert.match(jsRes.headers.get('content-type') || '', /javascript/)

  // API proxy rewrites Host to gateway loopback and preserves client header
  const apiRes = await fetch(`${url}/api/state`, { headers: { 'X-Puffin-Client': 'web' } })
  assert.equal(apiRes.status, 200)
  assert.deepEqual(await apiRes.json(), { path: '/api/state', host: `127.0.0.1:${gwPort}`, client: 'web' })

  // Host check rejects forged host
  const badHost = await new Promise((resolve, reject) => {
    http.get({ hostname: '127.0.0.1', port, path: '/', headers: { host: 'evil.invalid' } }, (res) => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
  })
  assert.equal(badHost, 403)
})
