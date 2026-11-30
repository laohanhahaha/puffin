import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common'
import { spawn } from 'node:child_process'
import { existsSync, realpathSync, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'
import { Projects } from '../project/projects.js'
import { Runner } from './runner.js'
import { Runs } from './runs.js'

export type OpenTarget = 'vscode' | 'terminal'

export interface LaunchSpec {
  command: string
  args: string[]
  extraEnv?: Record<string, string>
}

export function isWithinDirectory(candidate: string, parent: string, platform = process.platform): boolean {
  const pathApi = platform === 'win32' ? win32 : posix
  const norm = (p: string) => (platform === 'win32' ? pathApi.resolve(p).toLowerCase() : pathApi.resolve(p))
  const rel = pathApi.relative(norm(parent), norm(candidate))
  return rel === '' || (!rel.startsWith('..') && !pathApi.isAbsolute(rel))
}

function findWindowsVsCode(env: NodeJS.ProcessEnv, hasFile: (p: string) => boolean): string | undefined {
  const direct = [
    env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code', 'Code.exe') : '',
    env.ProgramFiles ? win32.join(env.ProgramFiles, 'Microsoft VS Code', 'Code.exe') : '',
    env['ProgramFiles(x86)'] ? win32.join(env['ProgramFiles(x86)'], 'Microsoft VS Code', 'Code.exe') : '',
    env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Programs', 'Microsoft VS Code Insiders', 'Code - Insiders.exe') : '',
  ].filter(Boolean)
  for (const exe of direct) {
    if (hasFile(exe)) return exe
  }
  const pathEntries = (env.PATH ?? env.Path ?? '').split(win32.delimiter).filter(Boolean)
  for (const entry of pathEntries) {
    const cmd = win32.join(entry, 'code.cmd')
    if (hasFile(cmd)) {
      const siblingExe = win32.resolve(win32.dirname(cmd), '..', 'Code.exe')
      if (hasFile(siblingExe)) return siblingExe
    }
    const exe = win32.join(entry, 'Code.exe')
    if (hasFile(exe)) return exe
  }
  return undefined
}

export function planLocalLaunch(
  target: OpenTarget,
  dir: string,
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  hasFile: (p: string) => boolean = existsSync,
): LaunchSpec {
  if (platform === 'win32') {
    if (target === 'vscode') {
      const exe = findWindowsVsCode(env, hasFile)
      if (!exe) throw new ConflictException('本机未检测到 VS Code（Code.exe），请先安装或手动打开 worktree 路径。')
      return { command: exe, args: [dir] }
    }
    const wt = env.LOCALAPPDATA ? win32.join(env.LOCALAPPDATA, 'Microsoft', 'WindowsApps', 'wt.exe') : ''
    if (wt && hasFile(wt)) return { command: wt, args: ['-d', dir] }
    const root = env.SystemRoot || 'C:\\Windows'
    const pwsh = win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
    return {
      command: pwsh,
      args: ['-NoExit', '-Command', 'Set-Location -LiteralPath $env:PUFFIN_OPEN_DIR'],
      extraEnv: { PUFFIN_OPEN_DIR: dir },
    }
  }
  if (platform === 'darwin') {
    return target === 'vscode'
      ? { command: 'open', args: ['-a', 'Visual Studio Code', dir] }
      : { command: 'open', args: ['-a', 'Terminal', dir] }
  }
  return target === 'vscode'
    ? { command: 'code', args: [dir] }
    : { command: 'x-terminal-emulator', args: ['--working-directory', dir] }
}

@Injectable()
export class LocalOpener {
  constructor(
    private readonly runs: Runs,
    private readonly projects: Projects,
    private readonly runner: Runner,
  ) {}

  open(runId: string, body: unknown): { ok: true; target: OpenTarget; path: string } {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请指定要打开的目标（vscode 或 terminal）。')
    }
    const target = (body as { target?: unknown }).target
    if (target !== 'vscode' && target !== 'terminal') {
      throw new BadRequestException('不支持的打开目标，仅允许 vscode 或 terminal。')
    }
    const entry = this.runs.entries.get(runId)
    if (!entry) throw new NotFoundException('找不到指定的运行记录。')

    const candidate = entry.worktree || entry.run.changes?.worktree_path
    if (!candidate || !existsSync(candidate)) {
      throw new ConflictException('该运行的本地 worktree 不存在或已被清理。')
    }
    let realDir: string
    try {
      realDir = realpathSync(candidate)
      if (!statSync(realDir).isDirectory()) {
        throw new ConflictException('该运行的本地 worktree 不是有效目录。')
      }
    } catch (error) {
      if (error instanceof ConflictException) throw error
      throw new ConflictException('无法访问该运行的本地 worktree 目录。')
    }

    const allowedRoots: string[] = []
    if (existsSync(this.runner.home)) {
      try {
        allowedRoots.push(realpathSync(this.runner.home))
      } catch {
        // Ignore if home cannot be resolved.
      }
    }
    for (const project of this.projects.configured()) {
      if ('path' in project && project.path && existsSync(project.path)) {
        try {
          allowedRoots.push(realpathSync(project.path))
        } catch {
          // Ignore unresolvable local paths.
        }
      }
    }
    if (!allowedRoots.some((root) => isWithinDirectory(realDir, root))) {
      throw new ConflictException('worktree 路径超出受信任的工作目录范围，已拒绝打开。')
    }

    if (process.env.PUFFIN_OPEN_DRY_RUN === '1') {
      return { ok: true, target, path: realDir }
    }

    const spec = planLocalLaunch(target, realDir)
    const child = spawn(spec.command, spec.args, {
      cwd: realDir,
      env: spec.extraEnv ? { ...process.env, ...spec.extraEnv } : process.env,
      detached: true,
      shell: false,
      windowsHide: false,
      stdio: 'ignore',
    })
    child.on('error', () => {
      // Detached desktop launcher errors cannot be surfaced after response.
    })
    child.unref()
    return { ok: true, target, path: realDir }
  }
}
