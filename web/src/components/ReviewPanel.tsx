import { useEffect, useState } from 'react'
import { gateway, go, href, realMode, type RunTab } from '../store'
import type { Run } from '../types'
import { buildUnifiedPatch } from '../patch'
import { DiffTab } from './DiffTab'
import { PlanTab } from './PlanTab'
import { PrTab } from './PrTab'
import { ReportTab } from './ReportTab'
import { VerifyTab } from './VerifyTab'

type Tab = Exclude<RunTab, 'steps'>

const TABS: { id: Tab; label: string }[] = [
  { id: 'diff', label: '改动' },
  { id: 'plan', label: '计划' },
  { id: 'verify', label: '测试' },
  { id: 'pr', label: 'PR 描述' },
  { id: 'report', label: '报告' },
]

const WAITING = { plan: '计划在等你批准', publish: '发布在等你批准', tool: '有一步操作在等你批准' } as const

// 审阅面板：用户点开才出现，Esc 或右上角关闭。审批按钮只放在对话里一处，这里不重复。
export function ReviewPanel({
  run,
  tab,
  wide = false,
  onToggleWide,
}: {
  run: Run
  tab: RunTab
  wide?: boolean
  onToggleWide?: (next?: boolean) => void
}) {
  const active: Tab = tab === 'steps' ? 'diff' : tab
  const pending = run.approvals.find((a) => a.status === 'pending')
  const close = href({ view: 'run', id: run.id, tab: 'steps' })
  const files = run.changes?.changed_files.length ?? 0
  const [handoffNotice, setHandoffNotice] = useState('')
  const [handoffError, setHandoffError] = useState('')
  const [opening, setOpening] = useState<'vscode' | 'terminal' | null>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      const t = e.target
      if (t instanceof Element && t.closest('input, textarea, select')) return
      go({ view: 'run', id: run.id, tab: 'steps' })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [run.id])

  const flashNotice = (msg: string) => {
    setHandoffError('')
    setHandoffNotice(msg)
    window.setTimeout(() => setHandoffNotice((cur) => (cur === msg ? '' : cur)), 2400)
  }

  const openTarget = async (target: 'vscode' | 'terminal') => {
    if (!gateway.openLocal || opening) return
    setOpening(target)
    setHandoffError('')
    try {
      const res = await gateway.openLocal(run.id, target)
      flashNotice(realMode ? `已调起 ${target === 'vscode' ? 'VS Code' : '终端'}：${res.path}` : `演示模式模拟打开：${res.path}`)
    } catch (err) {
      setHandoffError(err instanceof Error ? err.message : '打开本地目录失败。')
    } finally {
      setOpening(null)
    }
  }

  const copyText = async (text: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text)
      flashNotice(okMsg)
    } catch {
      setHandoffError('浏览器未授予剪贴板权限，请手动复制。')
    }
  }

  const hasChanges = Boolean(run.changes && (run.changes.changed_files.length > 0 || run.changes.worktree_path))

  return (
    <aside className="rv" aria-label="审阅">
      <header className="rv-head">
        <nav className="rv-tabs" role="tablist" aria-label="审阅内容">
          {TABS.map((t) => (
            <a key={t.id} role="tab" aria-selected={active === t.id} className="rv-tab" href={href({ view: 'run', id: run.id, tab: t.id })}>
              {t.id === 'pr' && (run.provider ?? run.changes?.provider) === 'gitlab' ? 'MR 描述' : t.label}
              {t.id === 'diff' && files > 0 && <span className="rv-badge">{files}</span>}
            </a>
          ))}
        </nav>
        {onToggleWide && (
          <button
            type="button"
            className="rv-close"
            aria-pressed={wide}
            aria-label={wide ? '恢复标准审阅宽度' : '加宽审阅面板'}
            title={wide ? '恢复标准宽度' : '加宽审阅（适合双栏 Diff）'}
            onClick={() => onToggleWide(!wide)}
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              {wide ? <path d="M6 4l4 4-4 4M12 3v10" /> : <path d="M10 4L6 8l4 4M4 3v10" />}
            </svg>
          </button>
        )}
        <a className="rv-close" href={close} aria-label="收起审阅" title="收起（Esc）">
          <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden>
            <path d="M4 4l8 8M12 4l-8 8" />
          </svg>
        </a>
      </header>

      {hasChanges && (
        <div className="rv-handoff" aria-label="本地工作区接力">
          <div className="rv-handoff-actions">
            {gateway.openLocal && (
              <>
                <button
                  type="button"
                  className="rv-handoff-btn"
                  disabled={opening !== null}
                  onClick={() => void openTarget('vscode')}
                  title="在 VS Code 中打开此 Worktree 亲手微调"
                >
                  {opening === 'vscode' ? '打开中…' : 'VS Code'}
                </button>
                <button
                  type="button"
                  className="rv-handoff-btn"
                  disabled={opening !== null}
                  onClick={() => void openTarget('terminal')}
                  title="在本地终端中切换到此 Worktree 目录"
                >
                  {opening === 'terminal' ? '打开中…' : '终端'}
                </button>
              </>
            )}
            {run.changes?.branch && (
              <button
                type="button"
                className="rv-handoff-btn"
                onClick={() => void copyText(run.changes!.branch, `已复制分支 ${run.changes!.branch}`)}
              >
                复制分支
              </button>
            )}
            {files > 0 && (
              <button
                type="button"
                className="rv-handoff-btn"
                onClick={() => void copyText(buildUnifiedPatch(run.changes!.changed_files), `已复制 ${files} 个文件的补丁`)}
              >
                复制补丁
              </button>
            )}
          </div>
          {(handoffNotice || handoffError) && (
            <p className="rv-handoff-msg" data-tone={handoffError ? 'bad' : 'good'} role={handoffError ? 'alert' : 'status'}>
              {handoffError || handoffNotice}
            </p>
          )}
        </div>
      )}

      <div className="rv-body" role="tabpanel">
        <div className="rv-panel-anim" key={active}>
          {active === 'diff' && (
            <DiffTab
              run={run}
              onModeChange={(m) => {
                if (m === 'split' && onToggleWide) onToggleWide(true)
              }}
            />
          )}
          {active === 'plan' && <PlanTab run={run} />}
          {active === 'verify' && <VerifyTab run={run} />}
          {active === 'pr' && <PrTab run={run} />}
          {active === 'report' && <ReportTab run={run} />}
        </div>
      </div>
      {pending && (
        <footer className="rv-bar">
          <span>{WAITING[pending.category]}</span>
          <a href={close}>回到对话</a>
        </footer>
      )}
    </aside>
  )
}
