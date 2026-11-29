import { useEffect, useRef, useState } from 'react'
import { useSettings } from '../settings'
import { gateway, useNow } from '../store'
import type { GitHubAuthState } from '../types'

export function GitHubConnection() {
  const client = gateway.github
  const { autoSyncOnStart } = useSettings()
  const [auth, setAuth] = useState<GitHubAuthState>()
  const [error,setError] = useState('')
  const [busyAction,setBusyAction] = useState<'start'|'logout'|'sync'|null>(null)
  const [copied,setCopied] = useState(false)
  const autoSyncedUser = useRef<string | undefined>(undefined)
  const busy = busyAction !== null
  const flow=auth?.pendingFlow
  const pending=flow?.status==='pending'
  const now=useNow()
  useEffect(()=>{
    if (!client) return
    let closed=false
    let timer:ReturnType<typeof setTimeout>
    async function poll() {
      let interval = 15000
      try {
        const state=await client!.status()
        if (!closed) {
          setAuth(state)
          if (state.source!=='oauth') {
            autoSyncedUser.current = undefined
          } else if (autoSyncOnStart) {
            const login = state.user?.login ?? '__oauth__'
            if (autoSyncedUser.current !== login) {
              autoSyncedUser.current = login
              setBusyAction('sync')
              setError('')
              try {
                await client!.sync()
                const refreshed = await client!.status()
                if (!closed) setAuth(refreshed)
              } catch {
                if (!closed) {
                  try { setAuth(await client!.status()) } catch { setError('自动同步仓库失败，请手动重试。') }
                }
              } finally {
                if (!closed) setBusyAction((cur) => (cur === 'sync' ? null : cur))
              }
            }
          }
        }
        if (state.pendingFlow?.status==='pending') interval=1500
      } catch { if (!closed) setError('无法读取 GitHub 连接状态。') }
      if (!closed) timer=setTimeout(()=>void poll(),interval)
    }
    void poll()
    return ()=>{closed=true;clearTimeout(timer)}
  },[client,pending,autoSyncOnStart])
  if (!client) return null
  async function act(action:'start'|'logout'|'sync') {
    if (!client || busy) return
    setBusyAction(action);setError('');setCopied(false)
    try {
      if (action==='start') await client.start()
      else if (action==='logout') {
        autoSyncedUser.current = undefined
        await client.logout()
      }
      else await client.sync()
      setAuth(await client.status())
    } catch {setError('操作失败，请检查网关连接后重试。')}
    finally {setBusyAction(null)}
  }
  return <section className="github-connection" aria-label="GitHub 连接">
    <div className="github-actions">
      {auth?.source==='oauth' ? <><span className="github-user" title={`@${auth.user?.login}`}><span className="github-dot" aria-hidden />@{auth.user?.login}</span><button disabled={busy} onClick={()=>void act('sync')}>{busyAction==='sync'?'同步中…':'同步'}</button></>
        : <button disabled={!auth?.configured || busy || pending} onClick={()=>void act('start')}>连接 GitHub App</button>}
      {(pending || auth?.source==='oauth') && <button disabled={busy} onClick={()=>void act('logout')}>{pending?'取消':'退出'}</button>}
    </div>
    {auth?.source==='none' && !pending && <small>连接 GitHub App 后即可同步并操作仓库。</small>}
    {auth && !auth.configured && <small>配置 PUFFIN_GITHUB_CLIENT_ID 后可登录。</small>}
    {pending && <div className="github-code"><code>{flow.userCode}</code><button onClick={async()=>{try {await navigator.clipboard.writeText(flow.userCode!);setCopied(true)} catch {setError('请手动复制授权码。')}}}>{copied?'已复制':'复制'}</button>
      <a href={flow.verificationUri} target="_blank" rel="noreferrer">打开 GitHub 授权页 ↗</a><small>等待确认 · 剩余 {Math.max(0,Math.ceil(((flow.expiresAt ?? now)-now)/1000))} 秒</small></div>}
    {flow && ['error','expired','denied'].includes(flow.status) && <small role="status">{flow.status==='denied'?'已拒绝授权':flow.status==='expired'?'授权已过期':'授权失败'}，请重新连接。</small>}
    {(error || auth?.syncError) && <small role="alert">{error || auth?.syncError}</small>}
  </section>
}
