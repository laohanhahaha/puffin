import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const gatewayPort = process.env.PUFFIN_GATEWAY_PORT || '8787'
export default defineConfig({
  plugins: [react()],
  server: {
    host: '127.0.0.1',
    cors: false,
    proxy: {
      '/api': {
        target: `http://127.0.0.1:${gatewayPort}`,
        // Only translate the two local frontend Host values into the Gateway's Host.
        // Forwarding an arbitrary Host as localhost would bypass the Gateway check.
        configure(proxy) {
          proxy.on('proxyReq', (out, req) => {
            const port = req.socket.localPort
            const allowed = [`localhost:${port}`, `127.0.0.1:${port}`].includes(req.headers.host ?? '')
            out.setHeader('Host', allowed ? `127.0.0.1:${gatewayPort}` : 'invalid')
          })
          proxy.on('proxyRes', (upstream, req, res) => {
            if (req.url === '/api/events') upstream.once('aborted', () => res.destroy())
          })
        },
      },
    },
  },
})
