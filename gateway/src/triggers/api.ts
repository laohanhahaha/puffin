/** GitHub requests owned by the gateway poller. Errors contain status and timing only. */
export class PollError extends Error {
  constructor(readonly status: number, readonly retryMs = 0) { super(`GitHub HTTP ${status}`) }
}

export function apiOrigin(value = 'https://api.github.com') {
  if (value === 'https://api.github.com') return value
  if (!/^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/.test(value)) throw new Error('触发 API 地址无效。')
  return new URL(value).origin
}

function retryDelay(headers: Headers, now: number) {
  const retry = headers.get('retry-after')
  if (retry !== null) {
    const ms = /^\d+$/.test(retry) ? Number(retry) * 1000 : Date.parse(retry) - now
    if (Number.isFinite(ms)) return Math.max(0, ms)
  }
  const reset = Number(headers.get('x-ratelimit-reset'))
  return Number.isFinite(reset) ? Math.max(0, reset * 1000 - now) : 0
}

export class TriggerApi {
  private readonly origin: string
  constructor(origin: string|undefined, private readonly token:()=>string|undefined|Promise<string|undefined>) {
    this.origin = apiOrigin(origin)
  }
  async request(path: string, options: {etag?: string; comment?: string} = {}) {
    const url = new URL(path, this.origin)
    if (url.origin !== this.origin || url.username || url.password || !url.pathname.startsWith('/repos/')) {
      throw new Error('触发 API 路径无效。')
    }
    const headers = new Headers({Accept:'application/vnd.github+json'})
    const token = await this.token()
    if (!token) throw new Error('缺少 GitHub 凭据。')
    headers.set('Authorization', `Bearer ${token}`)
    if (options.etag) headers.set('If-None-Match', options.etag)
    if (options.comment !== undefined) headers.set('Content-Type', 'application/json')
    const response = await fetch(url, {headers, redirect:'manual', signal:AbortSignal.timeout(10000),
      method:options.comment === undefined ? 'GET' : 'POST',
      body:options.comment === undefined ? undefined : JSON.stringify({body:options.comment})})
    if (response.status === 304) return {unchanged:true, data:undefined, etag:options.etag, next:undefined}
    if (!response.ok) {
      await response.body?.cancel()
      throw new PollError(response.status, retryDelay(response.headers, Date.now()))
    }
    const next = response.headers.get('link')?.match(/<([^>]+)>;\s*rel="next"/)?.[1]
    return {unchanged:false, data:await response.json() as unknown, etag:response.headers.get('etag') ?? undefined, next}
  }
}
