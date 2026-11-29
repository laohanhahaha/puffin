import { useState } from 'react'
import { gateway, go, useGateway } from '../store'
import type { ApprovalMode, Run } from '../types'

export function StartReview({run}: {run:Run}) {
  const readOnly=useGateway().repos.find(repo=>repo.id===run.repoId)?.permissions?.push===false
  const [open, setOpen] = useState(false)
  const [mode, setMode] = useState<ApprovalMode>('ask')
  const [publish, setPublish] = useState(false)
  const [note, setNote] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  if (!open) return <button className="btn" onClick={() => setOpen(true)}>处理评审意见</button>
  return <form onSubmit={async e => {
    e.preventDefault()
    if (busy || !gateway.followUp) return
    setBusy(true); setError('')
    try {
      const {id} = await gateway.followUp(run.id, {approvalMode:mode, publish:!readOnly && mode === 'auto' && publish, note:note || undefined})
      go({view:'run', id, tab:'steps'})
    } catch (err) { setError(err instanceof Error ? err.message : String(err)) }
    finally { setBusy(false) }
  }}>
    <label>审批模式 <select value={mode} onChange={e => setMode(e.target.value as ApprovalMode)}>
      <option value="ask">逐项审批</option><option value="auto">自动审批</option><option value="never">禁止发布</option>
    </select></label>
    {mode === 'auto' && <label><input type="checkbox" disabled={readOnly} checked={!readOnly && publish} onChange={e => setPublish(e.target.checked)} />允许推送并评论</label>}
    <label>补充说明 <textarea value={note} maxLength={2000} onChange={e => setNote(e.target.value)} /></label>
    {error && <p role="alert">{error}</p>}
    <button className="btn btn-primary" disabled={busy}>开始回合</button>
    <button type="button" className="btn" disabled={busy} onClick={() => setOpen(false)}>取消</button>
  </form>
}
