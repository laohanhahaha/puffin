import { EventEmitter } from 'node:events'
import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { isAbsolute } from 'node:path'
import type { Profile } from '../run/phase-events.js'

import { gitlabId, gitlabUrl } from './gitlab.js'
import type { TriggerConfig } from '../triggers/policy.js'

interface ProjectFields {
  source?: 'config' | 'github_sync'
  private?: boolean
  permissions?: {push:boolean}
  triggers?: TriggerConfig
  id: string
  defaultBranch?: string
  runnerArgs?: string[]
  sandbox?: 'none' | 'docker'
  skills?: string[]
  team?: number
  phases?: boolean
}
export type Project = ProjectFields & ({path:string; url?:never} | {url:string; path?:never})
const remoteUrl = /^https:\/\/github\.com\/([A-Za-z0-9-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?\/?$/
function validSource(item: Project) {
  if ('path' in item && !('url' in item)) return projectId.test(item.id) && typeof item.path === 'string' && isAbsolute(item.path) && validRef(item.defaultBranch)
  if ('path' in item || typeof item.url !== 'string') return false
  const gl = gitlabUrl(item.url)
  if (gl) return gl===item.id && (item.defaultBranch===undefined || validRef(item.defaultBranch))
  const m = remoteUrl.exec(item.url)
  return m && m[0] === item.url && !['.', '..'].includes(m[2]) && `${m[1]}/${m[2]}` === item.id
    && (item.defaultBranch === undefined || validRef(item.defaultBranch))
}
const projectId = /^[\w.-]+\/[\w.-]+$/
const ref = /^[A-Za-z0-9._/-]+$/
export function validRef(value: unknown): value is string {
  return typeof value === 'string' && ref.test(value) && !value.startsWith('-')
}
export function allowed(id: string, rules: string[]) {
  if (gitlabId(id)) return rules.includes(id)
  if (!projectId.test(id)) return false
  return rules.includes(id) || rules.includes(id.split('/')[0] + '/*')
}

@Injectable()
export class Projects {
  private readonly explicitRules = process.env.PUFFIN_REPO_ALLOWLIST !== undefined
  private readonly rules = (process.env.PUFFIN_REPO_ALLOWLIST ?? '').split(',').map(s => s.trim()).filter(Boolean)
  private readonly items = new Map<string, Project>()
  readonly changes = new EventEmitter()
  private synced = new Map<string, Project>()
  get allowlist():string[] {
    if (this.explicitRules) return this.rules
    return [...this.synced.keys()].filter(id => !this.items.get(id)?.path)
  }
  isAllowed(id:string) {
    // A global wildcard is scoped to the authenticated discovery snapshot only.
    return allowed(id,this.allowlist) || (this.rules.includes('*') && this.synced.has(id) && !this.items.get(id)?.path)
  }
  replaceSynced(projects:Project[]) {
    this.synced = new Map(projects.filter(p=>validSource(p)).map(p=>[p.id,p]))
    this.changes.emit('repos')
  }
  private lookup(id:string) {
    const config=this.items.get(id), discovered=this.synced.get(id)
    if (config?.path) return config
    if (!discovered) return config
    if (!config) return discovered
    return {...config,defaultBranch:config.defaultBranch ?? discovered.defaultBranch,permissions:discovered.permissions,private:discovered.private,source:'config' as const}
  }
  private readonly observed = new Map<string,{baseSha:string;profile?:Profile}>()
  observe(id:string,baseSha:string,profile?:Profile) {
    this.observed.set(id,{baseSha,profile})
  }
  constructor() {
    if (!process.env.PUFFIN_PROJECTS) return
    const projects: Project[] = JSON.parse(readFileSync(process.env.PUFFIN_PROJECTS, 'utf8').replace(/^\uFEFF/, ''))
    for (const item of projects) {
      if (typeof item.id !== 'string' || !(projectId.test(item.id) || gitlabId(item.id)) || !validSource(item) || this.items.has(item.id)
          || (item.runnerArgs !== undefined && (!Array.isArray(item.runnerArgs) || !item.runnerArgs.every(v => typeof v === 'string')))) {
        throw new Error('本地项目配置无效。')
      }
      if(item.phases!==undefined && typeof item.phases!=='boolean')throw new Error('phases 必须为布尔值。')
      if (item.team !== undefined && (![2,3,4].includes(item.team) || item.phases === false)) {
        throw new Error(`项目 ${item.id} 的 team 需要四阶段模式，数量为 2 至 4。`)
      }
      if (item.skills !== undefined && (!Array.isArray(item.skills) || item.skills.length > 20 ||
          !item.skills.every(name => typeof name === 'string' && /^[a-z0-9][a-z0-9-]{0,39}$/.test(name)))) {
        throw new Error(`项目 ${item.id} 的 skills 配置无效。`)
      }
      const config = item.triggers
      if (config !== undefined && (!config || typeof config !== 'object' || Array.isArray(config)
        || Object.keys(config).some(k => !['label','approvalMode','publish','comments'].includes(k))
        || config.label !== undefined && (typeof config.label !== 'string' || !config.label.trim())
        || config.approvalMode !== undefined && !['auto','ask','never'].includes(config.approvalMode)
        || config.publish !== undefined && typeof config.publish !== 'boolean'
        || config.comments !== undefined && typeof config.comments !== 'boolean')) throw new Error(`项目 ${item.id} 的 triggers 配置无效。`)
      if (item.sandbox !== undefined && item.sandbox !== 'none' && item.sandbox !== 'docker') {
        throw new Error(`项目 ${item.id} 的 sandbox 配置无效。`)
      }
      if (item.runnerArgs?.some(arg => arg === '--sandbox' || arg.startsWith('--sandbox='))) {
        throw new Error(`请在项目 ${item.id} 的 sandbox 字段配置隔离模式。`)
      }
      this.items.set(item.id, {...item, source:'config', permissions:undefined, private:undefined, sandbox:item.sandbox ?? 'none', phases:item.phases ?? true})
    }
    if (process.env.PUFFIN_REQUIRE_SANDBOX === '1') {
      const hostProjects = [...this.items.values()].filter(project => project.sandbox !== 'docker')
      if (hostProjects.length) throw new Error(`以下项目需要配置 Docker 隔离：${hostProjects.map(p => p.id).join(', ')}`)
    }
  }
  require(id: unknown): Project {
    if (typeof id !== 'string' || !(projectId.test(id) || gitlabId(id))) throw new BadRequestException('仓库名称格式无效。')
    if (!this.isAllowed(id)) throw new ForbiddenException(`${id} 不在仓库白名单内。请在 PUFFIN_REPO_ALLOWLIST 中加入它，或换一个仓库。`)
    const project = this.lookup(id)
    if (!project) throw new NotFoundException('找不到这个本地项目。')
    return project
  }
  configured() { return [...new Set([...this.items.keys(), ...this.synced.keys()])].map(id=>this.lookup(id)!) }
  readonly triggerStatus = new Map<string, {enabled:boolean; label:string; lastPoll?:number; error?:string; lastRun?:string}>()
  repos() {
    return this.configured().map(({ id, path, defaultBranch, source = 'config', private:isPrivate, permissions }) => {
      const parts=id.split('/')
      const lab=path===undefined && gitlabId(id)
      const name=parts.at(-1)!, owner=parts.slice(lab?1:0,-1).join('/')
      const observed=this.observed.get(id)
      if (path === undefined) return {id, source, private:isPrivate, permissions, triggerStatus:lab?undefined:this.triggerStatus.get(id), ...(lab?{provider:'gitlab' as const}:{}), host:lab?parts[0]:'github.com', owner, name, baseSha:observed?.baseSha??'',profile:observed?.profile, defaultBranch:defaultBranch ?? '', fetchedAt:Date.now(), allowlisted:this.isAllowed(id)}
      const baseSha = execFileSync('git', ['-C', path, 'rev-parse', '--verify', '--end-of-options', `${defaultBranch}^{commit}`],
        { encoding: 'utf8', timeout: 5000, windowsHide: true }).trim()
      return { id, source, triggerStatus:this.triggerStatus.get(id), path, defaultBranch, baseSha, profile:observed?.baseSha===baseSha?observed.profile:undefined, owner, name, host: 'local' as const, fetchedAt: Date.now(), allowlisted: this.isAllowed(id) }
    })
  }
}
