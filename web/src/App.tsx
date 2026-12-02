import { useEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ArenaPage } from './components/ArenaPage'
import { CommandPalette } from './components/CommandPalette'
import { FleetPage } from './components/FleetPage'
import { HomeWorkspace } from './components/HomeWorkspace'
import { WorkflowPage } from './components/WorkflowPage'
import { Observability } from './components/Observability'
import { NewTask } from './components/NewTask'
import { PluginsPage } from './components/PluginsPage'
import { RepoRadar } from './components/RepoRadar'
import { RepoView } from './components/RepoView'
import { ReviewPanel } from './components/ReviewPanel'
import { SessionList } from './components/SessionList'
import { SettingsPage } from './components/SettingsPage'
import { ThreadView } from './components/Thread'
import { TopNavBar } from './components/TopNavBar'
import { useSettings } from './settings'
import { goBack, goForward, useGateway, useRoute, useWorkspace } from './store'

const SIDE_WIDTH_KEY = 'puffin.sideWidth'
const SIDE_DEFAULT = 256
const SIDE_MIN = 224
const SIDE_MAX = 440

const REVIEW_WIDTH_KEY = 'puffin.reviewWidth'
const REVIEW_DEFAULT = 580
const REVIEW_WIDE = 820
const REVIEW_MIN = 340
const REVIEW_MAX = 1120
const MAIN_MIN = 260

function clampSideWidth(value: number) {
  const maxAllowed = typeof window === 'undefined' ? SIDE_MAX : Math.min(SIDE_MAX, Math.floor(window.innerWidth * 0.45))
  return Math.max(SIDE_MIN, Math.min(Math.max(SIDE_MIN, maxAllowed), Math.round(value)))
}

function clampReviewWidth(value: number, sideW: number) {
  if (typeof window === 'undefined') return Math.max(REVIEW_MIN, Math.min(REVIEW_MAX, Math.round(value)))
  const available = window.innerWidth <= 1100 ? window.innerWidth - 48 : window.innerWidth - sideW - MAIN_MIN
  const maxAllowed = Math.min(REVIEW_MAX, Math.max(REVIEW_MIN, Math.floor(available)))
  return Math.max(REVIEW_MIN, Math.min(maxAllowed, Math.round(value)))
}

function loadSideWidth() {
  try {
    const raw = Number(window.localStorage.getItem(SIDE_WIDTH_KEY))
    return Number.isFinite(raw) && raw > 0 ? clampSideWidth(raw) : SIDE_DEFAULT
  } catch {
    return SIDE_DEFAULT
  }
}

function loadReviewWidth(sideW: number) {
  try {
    const raw = Number(window.localStorage.getItem(REVIEW_WIDTH_KEY))
    return Number.isFinite(raw) && raw > 0 ? clampReviewWidth(raw, sideW) : REVIEW_DEFAULT
  } catch {
    return REVIEW_DEFAULT
  }
}

export default function App() {
  const route = useRoute()
  const { runs, repos } = useGateway()
  const settings = useSettings()
  const rawWorkspace = useWorkspace()
  const activeRepo = rawWorkspace && repos.some((r) => r.id === rawWorkspace) ? rawWorkspace : undefined
  const pendingCount = runs.reduce((n, r) => n + r.approvals.filter((a) => a.status === 'pending').length, 0)
  const seenApprovals = useRef<Set<string> | null>(null)
  const sheenRaf = useRef<number>(0)
  const [sideWidth, setSideWidth] = useState<number>(() => loadSideWidth())
  const [reviewWidth, setReviewWidth] = useState<number>(() => loadReviewWidth(loadSideWidth()))
  const [resizing, setResizing] = useState<'side' | 'review' | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)

  useEffect(
    () => () => {
      if (sheenRaf.current) cancelAnimationFrame(sheenRaf.current)
    },
    [],
  )

  const handleSheenMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (resizing) return
    const target = (e.target as HTMLElement | null)?.closest<HTMLElement>(
      '.liquid-glass, .composer, .cmd-modal, .nt-examples button',
    )
    if (!target) return
    const clientX = e.clientX
    const clientY = e.clientY
    if (sheenRaf.current) cancelAnimationFrame(sheenRaf.current)
    sheenRaf.current = requestAnimationFrame(() => {
      sheenRaf.current = 0
      const rect = target.getBoundingClientRect()
      target.style.setProperty('--mx', `${Math.round(clientX - rect.left)}px`)
      target.style.setProperty('--my', `${Math.round(clientY - rect.top)}px`)
    })
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((v) => !v)
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        goBack(route)
      } else if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && e.key === 'ArrowRight') {
        e.preventDefault()
        goForward()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [route])

  const saveSideWidth = (next: number) => {
    const clamped = clampSideWidth(next)
    setSideWidth(clamped)
    try {
      window.localStorage.setItem(SIDE_WIDTH_KEY, String(clamped))
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  const saveReviewWidth = (next: number) => {
    const clamped = clampReviewWidth(next, sideWidth)
    setReviewWidth(clamped)
    try {
      window.localStorage.setItem(REVIEW_WIDTH_KEY, String(clamped))
    } catch {
      // Ignore storage failures in restricted contexts.
    }
  }

  const startResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = e.clientX
    const startWidth = sideWidth
    setResizing('side')
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    let latest = startWidth

    const onMove = (ev: PointerEvent) => {
      latest = clampSideWidth(startWidth + (ev.clientX - startX))
      setSideWidth(latest)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setResizing(null)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      saveSideWidth(latest)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const startReviewResize = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return
    e.preventDefault()
    const startX = e.clientX
    const startWidth = clampReviewWidth(reviewWidth, sideWidth)
    setResizing('review')
    document.body.style.cursor = 'col-resize'
    document.body.style.userSelect = 'none'
    let latest = startWidth

    const onMove = (ev: PointerEvent) => {
      latest = clampReviewWidth(startWidth + (startX - ev.clientX), sideWidth)
      setReviewWidth(latest)
    }
    const onUp = () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      setResizing(null)
      document.body.style.cursor = ''
      document.body.style.userSelect = ''
      saveReviewWidth(latest)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  const onResizeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      saveSideWidth(sideWidth - 16)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      saveSideWidth(sideWidth + 16)
    } else if (e.key === 'Home') {
      e.preventDefault()
      saveSideWidth(SIDE_DEFAULT)
    }
  }

  const onReviewResizeKey = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'ArrowLeft') {
      e.preventDefault()
      saveReviewWidth(reviewWidth + 24)
    } else if (e.key === 'ArrowRight') {
      e.preventDefault()
      saveReviewWidth(reviewWidth - 24)
    } else if (e.key === 'Home') {
      e.preventDefault()
      saveReviewWidth(REVIEW_DEFAULT)
    }
  }

  // 切到别的标签页时，从浏览器标签上就能看到有审批在等。
  useEffect(() => {
    document.title = pendingCount ? `(${pendingCount}) puffin` : 'puffin'
  }, [pendingCount])

  // 仅对新出现的待审批发送桌面通知，不对初次加载时已存在的历史审批重复提醒。
  useEffect(() => {
    const pending = runs.flatMap((r) =>
      r.approvals.filter((a) => a.status === 'pending').map((a) => ({ id: a.id, title: a.title, repoId: r.repoId })),
    )
    if (seenApprovals.current === null) {
      seenApprovals.current = new Set(pending.map((p) => p.id))
      return
    }
    const fresh = pending.filter((p) => !seenApprovals.current!.has(p.id))
    for (const item of fresh) seenApprovals.current.add(item.id)
    if (!settings.desktopNotifications || fresh.length === 0) return
    if (typeof window === 'undefined' || !('Notification' in window) || window.Notification.permission !== 'granted') return
    for (const item of fresh) {
      new window.Notification('puffin 等待审批', { body: `${item.repoId}：${item.title}` })
    }
  }, [runs, settings.desktopNotifications])

  const run = route.view === 'run' && route.id ? runs.find((r) => r.id === route.id) : undefined
  // 审阅面板只在用户点开时出现（路由里带了标签页），默认只看对话。
  const review = Boolean(run && route.view === 'run' && route.tab !== 'steps')

  let body
  let viewKey: string
  if (route.view === 'fleet') {
    body = <FleetPage tab={route.tab} />
    viewKey = `fleet:${route.tab ?? 'matrix'}`
  } else if (route.view === 'arena') {
    body = <ArenaPage id={route.id} />
    viewKey = `arena:${route.id ?? 'latest'}`
  } else if (route.view === 'radar') {
    body = <RepoRadar repoId={route.repo ?? activeRepo} />
    viewKey = `radar:${route.repo ?? activeRepo ?? ''}`
  } else if (route.view === 'workflows') {
    body = <WorkflowPage id={route.id} />
    viewKey = `workflows:${route.id ?? 'all'}`
  } else if (route.view === 'metrics') {
    body = <Observability />
    viewKey = 'metrics'
  } else if (route.view === 'plugins') {
    body = <PluginsPage tab={route.tab} />
    viewKey = `plugins:${route.tab ?? 'installed'}`
  } else if (route.view === 'settings') {
    body = <SettingsPage section={route.section ?? 'appearance'} />
    viewKey = 'settings'
  } else if (route.view === 'new') {
    body = <NewTask key={route.repo ?? activeRepo ?? ''} preset={route.repo ?? activeRepo} />
    viewKey = `new:${route.repo ?? activeRepo ?? ''}`
  } else if (route.view === 'repo') {
    body = <RepoView id={route.id} />
    viewKey = `repo:${route.id}`
  } else if (run) {
    body = <ThreadView key={run.id} run={run} repo={repos.find((r) => r.id === run.repoId)} reviewing={review} />
    viewKey = `run:${run.id}`
  } else {
    body = <HomeWorkspace activeRepo={activeRepo} />
    viewKey = `home:${activeRepo ?? 'all'}`
  }

  const wideReview = reviewWidth >= 700

  return (
    <div
      className="app"
      data-review={review}
      data-resizing={resizing ?? undefined}
      onPointerMove={handleSheenMove}
      style={{ '--side-w': `${sideWidth}px`, '--review-w': `${reviewWidth}px` } as CSSProperties}
    >
      <svg className="optical-svg-defs" width="0" height="0" aria-hidden="true">
        <defs>
          <filter id="puffin-crystal-lens" x="-10%" y="-10%" width="120%" height="120%" colorInterpolationFilters="sRGB">
            <feTurbulence type="fractalNoise" baseFrequency="0.012 0.018" numOctaves={2} seed={11} result="wave" />
            <feGaussianBlur in="wave" stdDeviation={4} result="smoothWave" />
            <feDisplacementMap in="SourceGraphic" in2="smoothWave" scale={5} xChannelSelector="R" yChannelSelector="G" />
          </filter>
        </defs>
      </svg>
      <div className="side-wrap">
        <SessionList route={route} onOpenPalette={() => setPaletteOpen(true)} />
        <div
          className="side-resizer"
          role="separator"
          aria-orientation="vertical"
          aria-label="调整侧栏宽度（双击还原默认）"
          aria-valuemin={SIDE_MIN}
          aria-valuemax={SIDE_MAX}
          aria-valuenow={sideWidth}
          tabIndex={0}
          title="左右拖拽调整宽度，双击还原默认"
          onPointerDown={startResize}
          onDoubleClick={() => saveSideWidth(SIDE_DEFAULT)}
          onKeyDown={onResizeKey}
        />
      </div>
      <div className="main-stage">
        <TopNavBar route={route} run={run} />
        <div className="view-stage" key={viewKey}>
          {body}
        </div>
      </div>
      {run && review && route.view === 'run' && (
        <div className="rv-wrap">
          <div
            className="rv-resizer"
            role="separator"
            aria-orientation="vertical"
            aria-label="调整审阅面板宽度（双击还原默认）"
            aria-valuemin={REVIEW_MIN}
            aria-valuemax={REVIEW_MAX}
            aria-valuenow={reviewWidth}
            tabIndex={0}
            title="左右拖拽调整审阅宽度，双击还原默认"
            onPointerDown={startReviewResize}
            onDoubleClick={() => saveReviewWidth(REVIEW_DEFAULT)}
            onKeyDown={onReviewResizeKey}
          />
          <ReviewPanel
            run={run}
            tab={route.tab}
            wide={wideReview}
            onToggleWide={(next) => {
              const wantWide = next ?? !wideReview
              saveReviewWidth(wantWide ? REVIEW_WIDE : REVIEW_DEFAULT)
            }}
          />
        </div>
      )}
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        route={route}
        activeRepo={activeRepo}
        currentRun={run}
      />
    </div>
  )
}
