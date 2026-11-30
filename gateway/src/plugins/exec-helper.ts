import { spawnSync, type SpawnSyncOptionsWithStringEncoding } from 'node:child_process'

export function spawnFileSyncCompat(
  executable: string,
  argv: string[],
  options: Omit<SpawnSyncOptionsWithStringEncoding, 'encoding'>,
): { status: number; stdout: string; stderr: string } {
  const res = spawnSync(executable, argv, {
    ...options,
    encoding: 'utf8',
    windowsHide: true,
  })
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? '',
    stderr: res.stderr ?? (res.error ? String(res.error) : ''),
  }
}
