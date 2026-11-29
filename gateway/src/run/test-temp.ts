import { spawnSync } from 'node:child_process'
import { mkdtempSync, realpathSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { TestContext } from 'node:test'

export function testDirectory(t: TestContext, prefix: string) {
  const parent = realpathSync(tmpdir())
  const check = spawnSync('git', ['-C', parent, 'rev-parse', '--git-dir'], {
    encoding: 'utf8', windowsHide: true, env: {...process.env, LC_ALL: 'C'},
  })
  if (check.error || check.status !== 128 || !check.stderr.includes('not a git repository')) {
    throw new Error(`测试临时目录必须在仓库之外：${parent}`)
  }
  const path = mkdtempSync(join(parent, prefix))
  t.after(async () => {
    if (!('passed' in t && t.passed === true)) { t.diagnostic(`保留失败工件：${path}`); return }
    if (dirname(realpathSync(path)) !== parent) throw new Error(`临时目录路径已改变：${path}`)
    await rm(path, {recursive: true, force: true, maxRetries: 8, retryDelay: 150})
  })
  return path
}
