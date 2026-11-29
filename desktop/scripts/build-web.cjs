'use strict'
const { execFileSync } = require('node:child_process')
const { resolve } = require('node:path')

const root = resolve(__dirname, '../..')
const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
execFileSync(npm, ['--prefix', resolve(root, 'web'), 'run', 'build'], {
  cwd: root,
  stdio: 'inherit',
  env: { ...process.env, VITE_GATEWAY: 'real' },
})
