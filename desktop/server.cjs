'use strict'
const { createReadStream, existsSync, statSync } = require('node:fs')
const http = require('node:http')
const { extname, join, resolve, sep } = require('node:path')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
}

function createDesktopServer({ distDir, gatewayPort }) {
  const root = resolve(distDir)
  let boundPort = 0

  const server = http.createServer((req, res) => {
    const allowedHosts = new Set([`127.0.0.1:${boundPort}`, `localhost:${boundPort}`])
    if (!allowedHosts.has(req.headers.host || '')) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Forbidden Host')
      return
    }

    const reqUrl = req.url || '/'
    if (reqUrl === '/api' || reqUrl.startsWith('/api/') || reqUrl.startsWith('/api?')) {
      const headers = { ...req.headers, host: `127.0.0.1:${gatewayPort}` }
      const upstream = http.request(
        {
          hostname: '127.0.0.1',
          port: gatewayPort,
          path: reqUrl,
          method: req.method,
          headers,
        },
        (upRes) => {
          res.writeHead(upRes.statusCode || 502, upRes.headers)
          upRes.pipe(res)
        },
      )
      upstream.on('error', () => {
        if (!res.headersSent) res.writeHead(502, { 'Content-Type': 'application/json; charset=utf-8' })
        res.end(JSON.stringify({ error: '本地 Gateway 暂不可用。' }))
      })
      req.on('aborted', () => upstream.destroy())
      res.on('close', () => {
        if (!res.writableEnded) upstream.destroy()
      })
      req.pipe(upstream)
      return
    }

    if (!['GET', 'HEAD'].includes(req.method || '')) {
      res.writeHead(405)
      res.end()
      return
    }

    let pathname = '/'
    try {
      pathname = decodeURIComponent(new URL(reqUrl, 'http://127.0.0.1').pathname)
    } catch {
      res.writeHead(400)
      res.end()
      return
    }

    const rel = pathname.replace(/^\/+/, '')
    let filePath = resolve(root, rel || 'index.html')
    if (filePath !== root && !filePath.startsWith(root + sep)) {
      res.writeHead(403)
      res.end()
      return
    }
    if (!existsSync(filePath) || statSync(filePath).isDirectory()) {
      filePath = join(root, 'index.html')
    }
    if (!existsSync(filePath)) {
      res.writeHead(503, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Web dist not built. Run npm --prefix web run build.')
      return
    }

    const ext = extname(filePath).toLowerCase()
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=31536000, immutable',
    }
    if (ext === '.html') {
      headers['Content-Security-Policy'] =
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'"
    }
    res.writeHead(200, headers)
    if (req.method === 'HEAD') {
      res.end()
      return
    }
    createReadStream(filePath).pipe(res)
  })

  return {
    server,
    start(port = 0) {
      return new Promise((resolveStart, rejectStart) => {
        server.once('error', rejectStart)
        server.listen(port, '127.0.0.1', () => {
          server.off('error', rejectStart)
          const addr = server.address()
          boundPort = typeof addr === 'object' && addr ? addr.port : port
          resolveStart({ port: boundPort, url: `http://127.0.0.1:${boundPort}` })
        })
      })
    },
    stop() {
      return new Promise((resolveStop) => server.close(() => resolveStop()))
    },
  }
}

module.exports = { createDesktopServer }
