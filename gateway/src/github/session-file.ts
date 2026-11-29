import { execFileSync, spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

export interface Session {
  access: string
  refresh?: string
  expires?: number
  login: string
}
function system32(name: string) {
  const root = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
  return join(root, 'System32', name)
}

export class SessionFile {
  private readonly path = resolve(process.env.PUFFIN_HOME || join(homedir(), '.puffin'), 'gateway/github-auth.json')
  constructor(private readonly binding: string) {}
  load(): Session | undefined {
    if (!existsSync(this.path)) return
    const data = JSON.parse(readFileSync(this.path, 'utf8'))
    if (data.binding === this.binding && typeof data.access === 'string' && typeof data.login === 'string') return data
  }
  save(session: Session) {
    const dir = dirname(this.path)
    mkdirSync(dir, {recursive:true, mode:0o700})
    const probe = spawnSync('git', ['-C', dir, 'rev-parse', '--git-dir'], {windowsHide:true, encoding:'utf8', env:{...process.env, LC_ALL:'C'}})
    if (probe.status !== 128 || !probe.stderr?.includes('not a git repository')) throw Error('凭据目录必须位于 Git 仓库外。')
    const tmp = this.path + '.' + randomUUID()
    const fd = openSync(tmp, 'wx', 0o600)
    try {
      try {
        if (process.platform === 'win32') {
          const opts = {windowsHide:true, encoding:'utf8' as const}
          const sid = execFileSync(system32('whoami.exe'), ['/user','/fo','csv','/nh'], opts).match(/S-1-[\d-]+/)?.[0]
          if (!sid) throw Error('无法设置凭据 ACL。')
          execFileSync(system32('icacls.exe'), [tmp,'/inheritance:r','/grant:r',`*${sid}:F`], opts)
        }
        writeFileSync(fd, JSON.stringify({...session, binding:this.binding}))
      } finally { closeSync(fd) }
      renameSync(tmp, this.path)
    } finally { rmSync(tmp, {force:true}) }
  }
  clear() { rmSync(this.path, {force:true}) }
}
