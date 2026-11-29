import { useEffect } from 'react'
import { useSettings } from './settings'
import { gateway } from './store'

// 有待审批时：Y 批准，N 拒绝。焦点在输入框里时不响应，免得打字时误触。
export function useApprovalKeys(id?: string) {
  const { approvalShortcuts } = useSettings()
  useEffect(() => {
    if (!id || !approvalShortcuts) return
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || e.repeat) return
      const t = e.target
      if (t instanceof Element && t.closest('input, textarea, select, [contenteditable="true"]')) return
      const k = e.key.toLowerCase()
      if (k !== 'y' && k !== 'n') return
      e.preventDefault()
      gateway.decide(id, k === 'y')
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [id, approvalShortcuts])
}
