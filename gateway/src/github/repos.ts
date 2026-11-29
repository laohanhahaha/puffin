import { BadGatewayException, ConflictException, Injectable } from '@nestjs/common'
import { Projects, validRef, type Project } from '../project/projects.js'
import { GitHubAuthService } from './auth.js'

class InvalidSession extends Error {}

// Keep authorization on the original endpoint even if an upstream Link is malformed.
async function pages(origin:string, endpoint:string, token:string, signal:AbortSignal, field?:string) {
  const first = new URL(endpoint,origin)
  let url = first
  const result = []
  for (let page=0; page<5; page++) {
    if (url.origin!==origin || url.pathname!==first.pathname || url.username || url.password) throw Error('分页地址无效')
    const res = await fetch(url,{redirect:'error',headers:{Authorization:`Bearer ${token}`, Accept:'application/vnd.github+json'},signal:AbortSignal.any([signal,AbortSignal.timeout(10000)])})
    if (res.status===401) throw new InvalidSession()
    if (!res.ok) throw Error('读取失败')
    const json = await res.json()
    const rows = field ? json[field] : json
    if (!Array.isArray(rows)) throw Error('列表格式无效')
    result.push(...rows.slice(0,100))
    const next = res.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1]
    if (!next) break
    url = new URL(next,url)
  }
  return result
}

@Injectable()
export class GitHubRepos {
  private scope = new AbortController()
  private active?:Promise<{count:number}>
  constructor(private readonly auth:GitHubAuthService, private readonly projects:Projects) {
    auth.onClear = () => {
      this.scope.abort()
      this.scope=new AbortController()
      this.active=undefined
      this.projects.replaceSynced([])
    }
    auth.onLogin = async () => { try { await this.sync() } catch { /* status exposes retry */ } }
  }
  onApplicationShutdown() { this.scope.abort() }
  async onApplicationBootstrap() { if (this.auth.status().source==='oauth') await this.auth.onLogin?.() }
  sync() {
    if (this.auth.status().source!=='oauth') throw new ConflictException('请先连接 GitHub App。')
    const signal = this.scope.signal
    this.active ??= this.discover(signal).finally(()=>{if (!signal.aborted) this.active=undefined})
    return this.active
  }
  private async discover(signal:AbortSignal) {
    try {
      const token=await this.auth.getValidToken()
      if (!token || signal.aborted) throw Error()
      const origin=this.auth.api
      const visible = await pages(origin,'/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member',token,signal)
      const installations = await pages(origin,'/user/installations?per_page=100',token,signal,'installations')
      const installed = new Map<string,boolean>()
      for (const app of installations) {
        if (!Number.isSafeInteger(app?.id) || app.id<=0 || app.suspended_at) continue
        // Reject installations that have been granted broader permissions than puffin needs.
        if (Object.entries(app.permissions ?? {}).some(([key,value])=>
          !['contents','pull_requests','issues','metadata'].includes(key) || (key==='metadata' && value!=='read') || !['read','write'].includes(String(value)))) throw new InvalidSession()
        for (const repo of await pages(origin,`/user/installations/${app.id}/repositories?per_page=100`,token,signal,'repositories')) {
          if (typeof repo?.full_name==='string') installed.set(repo.full_name.toLowerCase(),app.permissions?.contents==='write' && app.permissions?.pull_requests==='write')
        }
      }
      const projects:Project[]=[]
      for (const row of visible) {
        const id=row?.full_name
        if (typeof id!=='string' || !installed.has(id.toLowerCase()) || !validRef(row.default_branch)) continue
        projects.push({id,url:`https://github.com/${id}.git`, defaultBranch:row.default_branch, private:row.private===true,
          source:'github_sync',permissions:{push:installed.get(id.toLowerCase())===true && row.permissions?.push===true && !row.archived && !row.disabled},
          sandbox:process.env.PUFFIN_REQUIRE_SANDBOX==='1'?'docker':'none',phases:true})
      }
      if (signal.aborted) throw Error()
      this.projects.replaceSynced(projects)
      this.auth.syncError=undefined
      return {count:projects.length}
    } catch (error) {
      if (!signal.aborted && error instanceof InvalidSession) this.auth.expire()
      if (!signal.aborted) {
        this.projects.replaceSynced([])
        this.auth.syncError='仓库同步失败，请重新同步或连接 GitHub。'
      }
      throw new BadGatewayException('仓库同步失败。')
    }
  }
}
