import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  EFFORT_LABELS,
  EFFORT_PRESET_LEVELS,
  EFFORT_PRESET_SHORT,
  clampEffortToPreset,
  protocolShortLabel,
  resolveModelEffortPreset,
} from '../modelEffort'
import type { ModelProfile, ModelReasoningEffort } from '../types'

type PickerView = 'effort' | 'models'
type RollDirection = 'up' | 'down' | 'none'

interface ModelEffortPickerProps {
  models: ModelProfile[]
  selectedModelId: string
  effort: ModelReasoningEffort
  fallbackLabel?: string
  disabled?: boolean
  onSelectModel: (modelId: string, nextEffort: ModelReasoningEffort) => void
  onSelectEffort: (effort: ModelReasoningEffort) => void
  onOpenSettings?: () => void
}

const MAGNETIC_STRENGTH = 0.24
const RUBBER_BAND_MAX_PX = 6

function applyMagneticDetent(rawIndex: number, maxIndex: number): number {
  if (maxIndex <= 0) return 0
  const clamped = Math.max(0, Math.min(maxIndex, rawIndex))
  const nearest = Math.round(clamped)
  const offset = clamped - nearest
  const pulled = offset - MAGNETIC_STRENGTH * Math.sin(offset * Math.PI * 2) / (Math.PI * 2)
  return Math.max(0, Math.min(maxIndex, nearest + pulled))
}

function rubberBandOffset(overshootRatio: number): number {
  const sign = Math.sign(overshootRatio)
  const magnitude = Math.abs(overshootRatio)
  return sign * RUBBER_BAND_MAX_PX * (1 - Math.exp(-magnitude * 3.2))
}

export function ModelEffortPicker({
  models,
  selectedModelId,
  effort,
  fallbackLabel,
  disabled,
  onSelectModel,
  onSelectEffort,
  onOpenSettings,
}: ModelEffortPickerProps) {
  const [open, setOpen] = useState(false)
  const [view, setView] = useState<PickerView>('effort')
  const [search, setSearch] = useState('')
  const [pos, setPos] = useState<{ top: number; left: number; place: 'above' | 'below' }>({
    top: 0,
    left: 0,
    place: 'above',
  })

  const triggerRef = useRef<HTMLButtonElement>(null)
  const popoverRef = useRef<HTMLDivElement>(null)
  const trackRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)

  const [dragging, setDragging] = useState(false)
  const [dragRatio, setDragRatio] = useState<number | null>(null)
  const [edgeStretchPx, setEdgeStretchPx] = useState(0)
  const [velocityStretch, setVelocityStretch] = useState(0)
  const lastPointerRef = useRef<{ x: number; t: number } | null>(null)
  const [rollDir, setRollDir] = useState<RollDirection>('none')
  const prevEffortIdxRef = useRef<number | null>(null)

  const activeModel = useMemo(() => {
    if (selectedModelId) {
      const exact = models.find((m) => m.id === selectedModelId)
      if (exact) return exact
    }
    return models.find((m) => m.isDefault) ?? models[0]
  }, [models, selectedModelId])

  const effortPreset = resolveModelEffortPreset(activeModel)
  const effortLevels = EFFORT_PRESET_LEVELS[effortPreset]
  const hasEffort = effortLevels.length > 0
  const effectiveEffort = useMemo(
    () => clampEffortToPreset(effort, effortPreset, activeModel?.defaultEffort),
    [effort, effortPreset, activeModel?.defaultEffort],
  )
  const activeIdx = Math.max(0, effortLevels.indexOf(effectiveEffort))
  const maxIdx = Math.max(1, effortLevels.length - 1)

  useEffect(() => {
    const prev = prevEffortIdxRef.current
    if (prev !== null && prev !== activeIdx) {
      setRollDir(activeIdx > prev ? 'up' : 'down')
    }
    prevEffortIdxRef.current = activeIdx
  }, [activeIdx])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    if (!trigger) return
    const rect = trigger.getBoundingClientRect()
    const popW = view === 'models' ? 286 : 262
    const popH = view === 'models' ? 320 : 186
    const margin = 10
    const spaceAbove = rect.top
    const spaceBelow = window.innerHeight - rect.bottom
    const preferBelow = rect.top < window.innerHeight * 0.58 && spaceBelow >= popH + 16
    const place: 'above' | 'below' = preferBelow ? 'below' : spaceAbove >= popH + 16 ? 'above' : 'below'
    const top = place === 'above' ? Math.max(margin, rect.top - 8) : Math.min(window.innerHeight - margin, rect.bottom + 8)
    let left = rect.right - popW
    if (left < margin) left = margin
    if (left + popW > window.innerWidth - margin) left = Math.max(margin, window.innerWidth - margin - popW)
    setPos({ top, left, place })
  }, [view])

  useLayoutEffect(() => {
    if (!open) return
    updatePosition()
  }, [open, view, updatePosition])

  useEffect(() => {
    if (!open) return
    const onResize = () => updatePosition()
    const onPointerDown = (e: MouseEvent) => {
      const target = e.target as Node
      if (triggerRef.current?.contains(target) || popoverRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (view === 'models') setView('effort')
        else setOpen(false)
      }
    }
    window.addEventListener('resize', onResize)
    window.addEventListener('scroll', onResize, true)
    document.addEventListener('mousedown', onPointerDown)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('resize', onResize)
      window.removeEventListener('scroll', onResize, true)
      document.removeEventListener('mousedown', onPointerDown)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [open, view, updatePosition])

  useEffect(() => {
    if (open && view === 'models') {
      const frame = requestAnimationFrame(() => searchRef.current?.focus())
      return () => cancelAnimationFrame(frame)
    }
    return undefined
  }, [open, view])

  const groupedModels = useMemo(() => {
    const q = search.trim().toLowerCase()
    const filtered = q
      ? models.filter((m) => `${m.name} ${m.model} ${m.providerId ?? ''} ${m.provider}`.toLowerCase().includes(q))
      : models
    const map = new Map<string, { groupKey: string; groupLabel: string; items: ModelProfile[] }>()
    for (const item of filtered) {
      const groupKey = item.providerId || item.name
      const existing = map.get(groupKey)
      if (existing) existing.items.push(item)
      else map.set(groupKey, { groupKey, groupLabel: item.name, items: [item] })
    }
    return [...map.values()]
  }, [models, search])

  const stepFromPointer = useCallback(
    (clientX: number, isFinal: boolean) => {
      const track = trackRef.current
      if (!track || effortLevels.length <= 1) return
      const rect = track.getBoundingClientRect()
      const rawRatio = rect.width > 0 ? (clientX - rect.left) / rect.width : 0
      const clampedRatio = Math.max(0, Math.min(1, rawRatio))
      const rawIndex = clampedRatio * maxIdx
      const snappedIdx = Math.max(0, Math.min(effortLevels.length - 1, Math.round(rawIndex)))
      const nextLevel = effortLevels[snappedIdx]
      if (nextLevel && nextLevel !== effectiveEffort) {
        onSelectEffort(nextLevel)
      }
      if (isFinal) {
        setDragRatio(null)
        setEdgeStretchPx(0)
        setVelocityStretch(0)
        lastPointerRef.current = null
      } else {
        const magneticIdx = applyMagneticDetent(rawIndex, maxIdx)
        setDragRatio(magneticIdx / maxIdx)
        if (rawRatio < 0) setEdgeStretchPx(rubberBandOffset(rawRatio))
        else if (rawRatio > 1) setEdgeStretchPx(rubberBandOffset(rawRatio - 1))
        else setEdgeStretchPx(0)

        const now = performance.now()
        if (lastPointerRef.current) {
          const dt = Math.max(1, now - lastPointerRef.current.t)
          const vx = Math.abs(clientX - lastPointerRef.current.x) / dt
          setVelocityStretch(Math.min(0.16, vx * 0.14))
        }
        lastPointerRef.current = { x: clientX, t: now }
      }
    },
    [effortLevels, effectiveEffort, maxIdx, onSelectEffort],
  )

  const handleTrackPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (effortLevels.length <= 1) return
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
    lastPointerRef.current = { x: e.clientX, t: performance.now() }
    stepFromPointer(e.clientX, false)
  }

  const handleTrackPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    stepFromPointer(e.clientX, false)
  }

  const handleTrackPointerUp = (e: React.PointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setDragging(false)
    stepFromPointer(e.clientX, true)
  }

  const handleTrackKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (effortLevels.length <= 1) return
    let nextIdx = activeIdx
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') nextIdx = Math.min(effortLevels.length - 1, activeIdx + 1)
    else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') nextIdx = Math.max(0, activeIdx - 1)
    else if (e.key === 'Home') nextIdx = 0
    else if (e.key === 'End') nextIdx = effortLevels.length - 1
    else return
    e.preventDefault()
    const level = effortLevels[nextIdx]
    if (level && level !== effectiveEffort) onSelectEffort(level)
  }

  const visualRatio = dragRatio !== null ? dragRatio : effortLevels.length > 1 ? activeIdx / maxIdx : 0
  const thumbSx = 1 + velocityStretch + Math.min(0.08, Math.abs(edgeStretchPx) * 0.012)
  const thumbSy = 1 / Math.sqrt(thumbSx)

  const triggerModelLabel = activeModel ? activeModel.model : fallbackLabel || '默认模型'
  const triggerEffortLabel = hasEffort ? EFFORT_LABELS[effectiveEffort] : ''

  const toggleOpen = () => {
    if (disabled) return
    setOpen((prev) => {
      if (!prev) {
        setView(models.length === 0 ? 'effort' : 'effort')
        setSearch('')
      }
      return !prev
    })
  }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        className="mep-trigger"
        data-open={open || undefined}
        disabled={disabled}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={
          activeModel
            ? `${activeModel.name} · ${activeModel.model}${triggerEffortLabel ? ` · 思考强度：${triggerEffortLabel}` : ''}`
            : '切换模型与思考强度'
        }
        onClick={toggleOpen}
      >
        <span className="mep-trigger-model">{triggerModelLabel}</span>
        {triggerEffortLabel && (
          <>
            <span className="mep-trigger-sep" aria-hidden>
              ·
            </span>
            <span className="mep-trigger-effort" data-level={effectiveEffort}>
              {triggerEffortLabel}
            </span>
          </>
        )}
        <svg className="mep-trigger-caret" viewBox="0 0 12 12" width="11" height="11" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <path d="M3 4.8 6 7.8l3-3" />
        </svg>
      </button>

      {open &&
        createPortal(
          <div
            ref={popoverRef}
            className="mep-popover"
            data-view={view}
            data-place={pos.place}
            role="dialog"
            aria-label="模型与思考强度"
            style={{
              top: pos.top,
              left: pos.left,
              transform: pos.place === 'above' ? 'translateY(-100%)' : 'none',
            }}
          >
            {view === 'effort' ? (
              <div className="mep-effort-view">
                <button
                  type="button"
                  className="mep-effort-header"
                  onClick={() => setView('models')}
                  title="点击切换模型"
                >
                  <div className="mep-effort-label-viewport">
                    <span
                      key={`${effectiveEffort}-${rollDir}`}
                      className={`mep-effort-label-text ${rollDir === 'up' ? 'is-dir-up' : rollDir === 'down' ? 'is-dir-down' : ''}`}
                    >
                      {hasEffort ? EFFORT_LABELS[effectiveEffort] : '标准推理'}
                    </span>
                  </div>
                  <div className="mep-effort-model-row">
                    <span className="mep-effort-model-name">{triggerModelLabel}</span>
                    {activeModel && <span className="mep-effort-provider">{activeModel.name}</span>}
                    <span className="mep-effort-chevron" aria-hidden>
                      ›
                    </span>
                  </div>
                </button>

                {effortLevels.length > 1 ? (
                  <div className="mep-slider-section">
                    <div
                      ref={trackRef}
                      className={`mep-slider-wrap ${dragging ? 'is-dragging' : ''}`}
                      role="slider"
                      tabIndex={0}
                      aria-label="思考强度"
                      aria-valuemin={0}
                      aria-valuemax={effortLevels.length - 1}
                      aria-valuenow={activeIdx}
                      aria-valuetext={EFFORT_LABELS[effectiveEffort]}
                      onPointerDown={handleTrackPointerDown}
                      onPointerMove={handleTrackPointerMove}
                      onPointerUp={handleTrackPointerUp}
                      onPointerCancel={handleTrackPointerUp}
                      onKeyDown={handleTrackKeyDown}
                    >
                      <div className="mep-slider-track">
                        <div
                          className="mep-slider-fill"
                          style={{ transform: `scaleX(${Math.max(0, Math.min(1, visualRatio))})` }}
                        />
                        <div className="mep-slider-pips" aria-hidden>
                          {effortLevels.map((lvl, idx) => (
                            <span
                              key={lvl}
                              className={`mep-slider-pip ${idx <= activeIdx ? 'is-filled' : ''} ${idx === activeIdx ? 'is-active' : ''}`}
                            />
                          ))}
                        </div>
                      </div>
                      <div
                        className="mep-slider-thumb"
                        style={{
                          left: `calc(${visualRatio * 100}% + ${edgeStretchPx}px)`,
                          ['--mep-thumb-sx' as string]: thumbSx,
                          ['--mep-thumb-sy' as string]: thumbSy,
                        }}
                      />
                    </div>
                    <div className="mep-slider-scale">
                      <span>{EFFORT_LABELS[effortLevels[0]]}</span>
                      <span className="mep-slider-count">{effortLevels.length} 档思考强度</span>
                      <span>{EFFORT_LABELS[effortLevels[effortLevels.length - 1]]}</span>
                    </div>
                  </div>
                ) : (
                  <p className="mep-no-effort">当前模型不支持调节思考强度，点击上方可切换其他模型。</p>
                )}

                <div className="mep-pop-foot">
                  <button type="button" className="mep-foot-btn" onClick={() => setView('models')}>
                    切换模型（{models.length}）
                  </button>
                  <a
                    className="mep-foot-link"
                    href="#/settings/models"
                    onClick={() => {
                      setOpen(false)
                      onOpenSettings?.()
                    }}
                  >
                    模型配置 ↗
                  </a>
                </div>
              </div>
            ) : (
              <div className="mep-models-view">
                <div className="mep-models-head">
                  <button
                    type="button"
                    className="mep-back-btn"
                    aria-label="返回思考强度"
                    onClick={() => setView('effort')}
                  >
                    ←
                  </button>
                  <input
                    ref={searchRef}
                    type="search"
                    className="mep-search-input"
                    placeholder="搜索模型或提供商…"
                    value={search}
                    onChange={(e) => setSearch(e.target.value)}
                  />
                </div>

                <div className="mep-list" role="listbox" aria-label="可用模型列表">
                  {groupedModels.length === 0 ? (
                    <p className="mep-empty">
                      {models.length === 0 ? '还没有配置模型，点击下方去添加。' : `未找到匹配「${search}」的模型。`}
                    </p>
                  ) : (
                    groupedModels.map((group) => (
                      <div key={group.groupKey} className="mep-group">
                        <div className="mep-group-title">{group.groupLabel}</div>
                        {group.items.map((item) => {
                          const isSelected = activeModel?.id === item.id
                          const itemPreset = resolveModelEffortPreset(item)
                          return (
                            <button
                              key={item.id}
                              type="button"
                              role="option"
                              aria-selected={isSelected}
                              className="mep-model-item"
                              data-selected={isSelected || undefined}
                              onClick={() => {
                                const clamped = clampEffortToPreset(effort, itemPreset, item.defaultEffort)
                                onSelectModel(item.id, clamped)
                                setView('effort')
                              }}
                            >
                              <span className="mep-model-item-main">
                                <strong>{item.model}</strong>
                                <small>
                                  {protocolShortLabel(item.provider, item.protocol)} · {EFFORT_PRESET_SHORT[itemPreset]}
                                </small>
                              </span>
                              {isSelected && <span className="mep-model-check">✓</span>}
                            </button>
                          )
                        })}
                      </div>
                    ))
                  )}
                </div>

                <div className="mep-pop-foot">
                  <a
                    className="mep-foot-link"
                    href="#/settings/models"
                    onClick={() => {
                      setOpen(false)
                      onOpenSettings?.()
                    }}
                  >
                    + 添加或管理提供商…
                  </a>
                </div>
              </div>
            )}
          </div>,
          document.body,
        )}
    </>
  )
}
