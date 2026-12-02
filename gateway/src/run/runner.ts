import { GitHubAuthService } from '../github/auth.js'
import { Models, type ModelReasoningEffort, type StoredModel } from '../models/models.js'
import { ConflictException, Injectable, Optional } from '@nestjs/common'
import { execFile, spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { homedir } from 'node:os'
import { join, posix, resolve, win32 } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { Projects, type Project } from '../project/projects.js'
import type { ResumeLimits } from './resume.js'
import type { FollowInput } from './follow-up.js'
import type { Input } from './model.js'

export function defaultPython(root: string, platform: NodeJS.Platform) {
  return platform === 'win32' ? win32.join(root, '.venv', 'Scripts', 'python.exe') : posix.join(root, '.venv', 'bin', 'python')
}

export function modelLaunchConfig(profile: StoredModel, reasoningEffort?: ModelReasoningEffort) {
  const argv = ['--provider', profile.provider, '--model', profile.model]
  if (profile.provider === 'ollama') argv.push('--host', profile.baseUrl)
  else argv.push('--base-url', profile.baseUrl)

  const effectiveEffort = reasoningEffort ?? profile.defaultEffort
  if (effectiveEffort) argv.push('--reasoning-effort', effectiveEffort)

  const env: NodeJS.ProcessEnv = { PUFFIN_PROVIDER: profile.provider }
  if (effectiveEffort) env.PUFFIN_REASONING_EFFORT = effectiveEffort
  if (profile.provider === 'openai') {
    env.PUFFIN_OPENAI_MODEL = profile.model
    env.PUFFIN_OPENAI_API_BASE = profile.baseUrl
    if (profile.protocol === 'chat' || profile.protocol === 'responses') env.PUFFIN_OPENAI_PROTOCOL = profile.protocol
    if (profile.apiKey) env.PUFFIN_OPENAI_API_KEY = profile.apiKey
  } else if (profile.provider === 'anthropic') {
    env.PUFFIN_ANTHROPIC_MODEL = profile.model
    env.PUFFIN_ANTHROPIC_API_BASE = profile.baseUrl
    if (profile.apiKey) env.PUFFIN_ANTHROPIC_API_KEY = profile.apiKey
  } else if (profile.provider === 'deepseek') {
    env.PUFFIN_DEEPSEEK_MODEL = profile.model
    env.PUFFIN_DEEPSEEK_API_BASE = profile.baseUrl
    env.PUFFIN_DEEPSEEK_PROTOCOL = profile.protocol ?? 'messages'
    if (profile.apiKey) env.PUFFIN_DEEPSEEK_API_KEY = profile.apiKey
  }
  return { argv, env }
}

export function refereeLaunchConfig(profile: StoredModel) {
  const argv = ['--referee-provider', profile.provider, '--referee-model', profile.model]
  if (profile.provider === 'ollama') argv.push('--referee-host', profile.baseUrl)
  else argv.push('--referee-base-url', profile.baseUrl)

  const env: NodeJS.ProcessEnv = {}
  if (profile.apiKey) env.PUFFIN_REFEREE_API_KEY = profile.apiKey
  if (profile.provider === 'deepseek') env.PUFFIN_REFEREE_PROTOCOL = profile.protocol ?? 'messages'
  return { argv, env }
}

const root = fileURLToPath(new URL('../../../', import.meta.url))
@Injectable()
export class Runner {
  constructor(@Optional() private readonly auth?:GitHubAuthService, @Optional() private readonly projects?:Projects, @Optional() private readonly models?:Models) {}
  readonly home = resolve(process.env.PUFFIN_HOME || join(homedir(), '.puffin'))
  readonly executable = process.env.PUFFIN_PYTHON || defaultPython(root, process.platform)
  private selectModel(project?: Project, modelId?: string) {
    if (modelId !== undefined) return this.models?.resolve(modelId)
    const fixedProvider = (project?.runnerArgs ?? []).some((arg) => arg === '--provider' || arg.startsWith('--provider='))
    if (fixedProvider) return undefined
    return this.models?.resolve()
  }
  start(project: Project, input: Input, issue?:number) {
    const argv = ['-m', 'puffin', '--json']
    for (const name of project.skills ?? []) argv.push('--skill', name)
    if (project.sandbox === 'docker') argv.push('--sandbox', 'docker')
    if (issue !== undefined) {
      if (!Number.isSafeInteger(issue) || issue < 1) throw new Error('issue 编号无效。')
      argv.push('--issue', String(issue))
    }
    if(project.phases)argv.push('--phases')
    if(project.phases && input.testLock)argv.push('--test-lock',input.testLock)
    if(project.phases && input.blindReview)argv.push('--blind-review',input.blindReview)
    if(project.phases && input.planWithReferee)argv.push('--plan-with-referee')
    if(project.team)argv.push('--team',String(project.team))
    if (project.url !== undefined) argv.push('--repo', project.url, '--approval', input.approvalMode)
    else argv.push('--worktree', '--approval', input.approvalMode, '--cwd', project.path)
    if (input.base) argv.push('--base', input.base)
    else if (project.url && project.defaultBranch) argv.push('--base', project.defaultBranch)
    if (project.url && input.publish) argv.push('--publish')
    const selected = this.selectModel(project, input.modelId)
    const modelCfg = selected ? modelLaunchConfig(selected, input.reasoningEffort) : undefined
    const standaloneEffortArgv = !modelCfg && input.reasoningEffort ? ['--reasoning-effort', input.reasoningEffort] : []
    const standaloneEffortEnv = !modelCfg && input.reasoningEffort ? { PUFFIN_REASONING_EFFORT: input.reasoningEffort } : undefined
    const referee = project.phases && input.refereeModelId ? this.models?.resolve(input.refereeModelId) : undefined
    const refCfg = referee ? refereeLaunchConfig(referee) : undefined
    const mergedEnv = (modelCfg?.env || refCfg?.env || standaloneEffortEnv)
      ? { ...modelCfg?.env, ...standaloneEffortEnv, ...refCfg?.env }
      : undefined
    return this.launch(
      [...argv, ...(project.runnerArgs ?? []), ...(modelCfg?.argv ?? []), ...standaloneEffortArgv, ...(refCfg?.argv ?? []), '--', input.task],
      project,
      mergedEnv,
    )
  }
  followUp(project: Project, id: string, input: FollowInput, modelId?: string) {
    const argv = ['-m', 'puffin', '--json', '--follow-up', id, '--approval', input.approvalMode]
    for (const name of project.skills ?? []) argv.push('--skill', name)
    if (project.sandbox === 'docker') argv.push('--sandbox', 'docker')
    if (input.publish) argv.push('--publish')
    argv.push(...(project.runnerArgs ?? []))
    const selected = this.selectModel(project, modelId)
    const modelCfg = selected ? modelLaunchConfig(selected) : undefined
    if (modelCfg) argv.push(...modelCfg.argv)
    if (input.note) argv.push('--', input.note)
    return this.launch(argv, project, modelCfg?.env)
  }
  resume(id: string, limits: ResumeLimits, project?:Project, modelId?: string) {
    const argv = ['-m', 'puffin', '--json', '--resume', id]
    if (limits.maxRunSteps !== undefined) argv.push('--max-run-steps', String(limits.maxRunSteps))
    if (limits.maxRunTokens !== undefined) argv.push('--max-run-tokens', String(limits.maxRunTokens))
    const selected = this.selectModel(project, modelId)
    const modelCfg = selected ? modelLaunchConfig(selected) : undefined
    if (modelCfg) argv.push(...modelCfg.argv)
    return this.launch(argv, project, modelCfg?.env)
  }
  launch(argv: string[], project?:Project, extraEnv?: NodeJS.ProcessEnv):ChildProcessWithoutNullStreams | Promise<ChildProcessWithoutNullStreams> {
    if (!project?.url?.startsWith('https://github.com/')) return this.spawn(argv,this.childEnv(extraEnv))
    return this.launchGitHub(argv,project,extraEnv)
  }
  private async launchGitHub(argv:string[], project:Project, extraEnv?: NodeJS.ProcessEnv) {
    const token = await this.auth?.getValidToken()
    if (!token || this.auth?.status().source!=='oauth') throw new ConflictException('请先通过 Gateway 连接 GitHub App。')
    const current = this.projects!.require(project.id)
    const env = this.childEnv(extraEnv)
    if (!current.permissions) throw new ConflictException('此仓库尚未获得 GitHub App 授权。')
    env.PUFFIN_GITHUB_OAUTH_TOKEN=token
    if (current.permissions?.push===false) env.PUFFIN_GITHUB_READ_ONLY='1'
    return this.spawn(argv,env)
  }
  private childEnv(extraEnv?: NodeJS.ProcessEnv) {
    const env = {...process.env}
    // Drop inherited credentials before injecting the session for this one GitHub run.
    const reserved = new Set(['PUFFIN_GITHUB_OAUTH_TOKEN','PUFFIN_GITHUB_TOKEN','PUFFIN_GIT_ASKPASS_TOKEN','GH_PAT','GITHUB_PAT'])
    for (const name of Object.keys(env)) if (reserved.has(name.toUpperCase())) delete env[name]
    if (extraEnv) {
      const modelKeys = new Set([
        'PUFFIN_PROVIDER',
        'PUFFIN_REASONING_EFFORT',
        'PUFFIN_OPENAI_MODEL', 'OPENAI_MODEL', 'PUFFIN_OPENAI_API_BASE', 'OPENAI_API_BASE', 'PUFFIN_OPENAI_PROTOCOL',
        'PUFFIN_ANTHROPIC_MODEL', 'ANTHROPIC_MODEL', 'PUFFIN_ANTHROPIC_API_BASE', 'ANTHROPIC_API_BASE',
        'PUFFIN_DEEPSEEK_MODEL', 'DEEPSEEK_MODEL', 'PUFFIN_DEEPSEEK_API_BASE', 'DEEPSEEK_API_BASE', 'PUFFIN_DEEPSEEK_PROTOCOL',
        'PUFFIN_REFEREE_API_KEY', 'PUFFIN_REFEREE_PROTOCOL',
      ])
      for (const name of Object.keys(env)) if (modelKeys.has(name.toUpperCase())) delete env[name]
      Object.assign(env, extraEnv)
    }
    return env
  }
  private spawn(argv:string[], env:NodeJS.ProcessEnv) {
    return spawn(this.executable, argv, {cwd:root, env:{...env, PUFFIN_HOME:this.home}, windowsHide:true,
      detached:process.platform !== 'win32', shell:false, stdio:'pipe'})
  }
  async stop(child: ChildProcessWithoutNullStreams) {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return
    if (process.platform === 'win32') {
      try {
        await promisify(execFile)(join(process.env.SystemRoot!, 'System32/taskkill.exe'), ['/T','/F','/PID',String(child.pid)], {windowsHide:true,timeout:10000})
      } catch (error) {
        // Git helpers can exit between taskkill's enumeration and its termination request.
        const detail = error as {stderr?:string; code?:number}
        const missed = [...(detail.stderr ?? '').matchAll(/\bPID\s+(\d+)/gi)].map(match=>Number(match[1]))
        if ((detail.code !== 255 && detail.code !== 128) || !missed.length) throw error
        for (const pid of [child.pid, ...missed]) {
          try { process.kill(pid, 0) }
          catch (probe) { if ((probe as NodeJS.ErrnoException).code === 'ESRCH') continue; throw error }
          throw error
        }
      }
    } else process.kill(-child.pid, 'SIGKILL')
  }
}
