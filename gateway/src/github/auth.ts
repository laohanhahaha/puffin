import { BadGatewayException, ConflictException, Injectable } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { apiOrigin } from '../triggers/api.js'
import { SessionFile, type Session } from './session-file.js'

const failed = () => new BadGatewayException('GitHub 请求失败，请重试。')
type FlowStatus = 'pending'|'approved'|'denied'|'expired'|'error'
interface Flow { status:FlowStatus; userCode?:string; verificationUri?:string; expiresAt?:number }
const seconds = (n:unknown): n is number => Number.isSafeInteger(n) && Number(n)>0 && Number(n)<=2147483

@Injectable()
export class GitHubAuthService {
  readonly client = process.env.PUFFIN_GITHUB_CLIENT_ID?.trim()
  readonly api = this.client ? apiOrigin(process.env.PUFFIN_GITHUB_API) : ''
  private readonly oauth = !this.client || !process.env.PUFFIN_GITHUB_OAUTH_URL || process.env.PUFFIN_GITHUB_OAUTH_URL === 'https://github.com'
    ? 'https://github.com' : apiOriginLoopback(process.env.PUFFIN_GITHUB_OAUTH_URL)
  private readonly file = new SessionFile(JSON.stringify([this.client,this.api,this.oauth]))
  private readonly persistent = process.env.PUFFIN_REQUIRE_SANDBOX === '1' || process.env.PUFFIN_PERSIST_GITHUB_AUTH === '1'
  private session?:Session
  private flow?:Flow
  private generation = 0
  private timer?:NodeJS.Timeout
  private refreshing?:Promise<string|undefined>
  // Registry callbacks run before approval is reported to the browser.
  onLogin?: () => Promise<void>
  onClear?: () => void
  syncError?:string
  constructor() {
    // A host-mode shell runs as the gateway user and could read a 0600 file.
    if (!this.persistent) this.file.clear()
    else if (this.client) {
      try { this.session = this.file.load() } catch { this.flow = {status:'error'} }
    }
  }
  status() {
    const source = this.session ? 'oauth' : 'none'
    return {configured:Boolean(this.client), authenticated:source!=='none', source, user:this.session && {login:this.session.login},
      tokenExpiresAt:this.session?.expires, pendingFlow:this.flow, syncError:this.syncError}
  }
  private async post(path:string, params:Record<string,string>) {
    try {
      const response = await fetch(this.oauth+path, {method:'POST', redirect:'error', signal:AbortSignal.timeout(10000),
        headers:{Accept:'application/json'}, body:new URLSearchParams({client_id:this.client!, ...params})})
      if (!response.ok) throw failed()
      return await response.json()
    } catch { throw failed() }
  }
  async start() {
    if (!this.client) throw new ConflictException('请先配置 PUFFIN_GITHUB_CLIENT_ID。')
    const version = ++this.generation
    clearTimeout(this.timer)
    this.flow = undefined
    const data = await this.post('/login/device/code', {})
    if (version !== this.generation) throw new ConflictException('授权流程已取消。')
    const {device_code:code, user_code:userCode, verification_uri:verificationUri, expires_in:expiresIn, interval=5} = data
    if (!code || typeof code!=='string' || typeof userCode!=='string' || !/^[A-Z0-9]{4}-?[A-Z0-9]{4}$/.test(userCode) ||
        verificationUri !== this.oauth+'/login/device' || !seconds(expiresIn) || !seconds(interval)) throw failed()
    const expiresAt = Date.now()+expiresIn*1000
    this.flow = {status:'pending',userCode,verificationUri,expiresAt}
    let wait = interval*1000
    const schedule = () => {
      this.timer = setTimeout(()=>void poll(), Math.min(wait, Math.max(0,expiresAt-Date.now())))
      this.timer.unref()
    }
    const poll = async () => {
      if (version !== this.generation) return
      if (Date.now() >= expiresAt) { this.flow={status:'expired'}; return }
      try {
        const data = await this.post('/login/oauth/access_token', {device_code:code, grant_type:'urn:ietf:params:oauth:grant-type:device_code'})
        if (version !== this.generation) return
        if (Date.now() >= expiresAt) { this.flow={status:'expired'}; return }
        if (data.error === 'slow_down') wait += 5000
        if (['slow_down','authorization_pending'].includes(data.error)) { schedule(); return }
        if (data.error) { this.flow={status:data.error==='access_denied'?'denied':data.error==='expired_token'?'expired':'error'}; return }
        const token = parseToken(data)
        const response = await fetch(this.api+'/user',{headers:{Authorization:`Bearer ${token.access}`},redirect:'error',signal:AbortSignal.timeout(10000)})
        // GitHub App user tokens are permission based. Reject classic OAuth scopes.
        if (!response.ok || response.headers.get('x-oauth-scopes')?.trim()) throw failed()
        const {login} = await response.json()
        if (typeof login !== 'string' || !/^[\w-]{1,100}$/.test(login)) throw failed()
        if (version !== this.generation) return
        if (this.persistent) this.file.save({...token,login})
        this.onClear?.()
        this.session = {...token,login}
        await this.onLogin?.()
        if (version === this.generation) this.flow={status:'approved'}
      } catch { if (version === this.generation) this.flow={status:'error'} }
    }
    schedule()
    return {deviceFlowId:randomUUID(),userCode,verificationUri,expiresIn,interval}
  }
  async getValidToken():Promise<string|undefined> {
    const session = this.session
    if (!session) return undefined
    if (!session.expires || session.expires > Date.now()+300000) return session.access
    if (!session.refresh && session.expires>Date.now()) return session.access
    if (!this.refreshing) this.refreshing = this.refresh(session).finally(()=>{this.refreshing=undefined})
    return this.refreshing
  }
  private async refresh(session:Session) {
    try {
      if (!session.refresh) throw failed()
      const token = parseToken(await this.post('/login/oauth/access_token', {grant_type:'refresh_token',refresh_token:session.refresh}))
      if (session !== this.session) throw failed()
      const updated = {...token,login:session.login}
      if (this.persistent) this.file.save(updated)
      this.session = updated
      return updated.access
    } catch {
      if (this.session===session) this.expire()
      throw new ConflictException('GitHub 登录已过期，请重新连接。')
    }
  }
  expire() {
    this.logout()
    this.flow={status:'expired'}
  }
  logout() {
    this.onApplicationShutdown()
    this.session=undefined
    this.flow=undefined
    this.syncError=undefined
    this.onClear?.()
    if (this.client) this.file.clear()
    return this.status()
  }
  onApplicationShutdown() { ++this.generation; clearTimeout(this.timer) }
}
function apiOriginLoopback(value:string) {
  if (!value.startsWith('http://127.0.0.1:')) throw Error('OAuth 地址无效。')
  return apiOrigin(value)
}
function parseToken(data:Record<string,unknown>) {
  if (typeof data.access_token!=='string' || !data.access_token || /\s/.test(data.access_token) ||
      (data.expires_in!==undefined && !seconds(data.expires_in))) throw failed()
  return {access:data.access_token, refresh:typeof data.refresh_token==='string' ? data.refresh_token : undefined,
    expires:seconds(data.expires_in) ? Date.now()+data.expires_in*1000 : undefined}
}
