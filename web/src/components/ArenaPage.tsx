import { useCallback, useEffect, useState, type FormEvent } from 'react'
import { compactSeconds, shortAgo, STATUS_LABEL } from '../format'
import { updateSettings, useSettings } from '../settings'
import { gateway, go, href, useGateway, useNow, useWorkspace } from '../store'
import type { ApprovalMode, ArenaContestantView, ArenaSlot, ArenaView, ModelProfile, RunStatus } from '../types'

const STRATEGY_PRESETS = [
  { label: '最小改动修复', text: '优先采用最小侵入式改动修复根因，严格控制变更行数与影响范围。' },
  { label: '结构化重构补测', text: '梳理模块边界进行清晰解耦，并补齐边界条件与异常分支单测。' },
  { label: '防御式契约加固', text: '重点强化输入校验、空值保护与向后兼容契约，同步更新接口文档。' },
]

export function ArenaPage({ id }: { id?: string }) {
  const settings = useSettings()
  const { repos, runs } = useGateway()
  const activeRepo = useWorkspace()
  const now = useNow(5000)

  const [arenas, setArenas] = useState<ArenaView[]>([])
  const [models, setModels] = useState<ModelProfile[]>([])
  const [repoId, setRepoId] = useState(() => activeRepo ?? repos[0]?.id ?? '')
  const [task, setTask] = useState('')
  const [mode, setMode] = useState<ApprovalMode>('auto')
  const [labelA, setLabelA] = useState('方案 A · 稳健最小修复')
  const [modelA, setModelA] = useState('')
  const [strategyA, setStrategyA] = useState(STRATEGY_PRESETS[0].text)
  const [labelB, setLabelB] = useState('方案 B · 结构化重构补测')
  const [modelB, setModelB] = useState('')
  const [strategyB, setStrategyB] = useState(STRATEGY_PRESETS[1].text)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const refresh = useCallback(() => {
    if (!gateway.arena) return
    void gateway.arena
      .list()
      .then((list) => setArenas(list))
      .catch(() => {})
  }, [])

  useEffect(() => {
    refresh()
  }, [refresh, runs])

  useEffect(() => {
    if (!gateway.models) return
    let cancelled = false
    void gateway.models
      .list()
      .then((res) => {
        if (cancelled) return
        setModels(res.models)
        if (res.models.length >= 2) {
          setModelA((prev) => prev || res.models[0].id)
          setModelB((prev) => prev || res.models[1].id)
        }
      })
      .catch(() => {})
    return () => {
      cancelled = true
    }
  }, [])

  if (!settings.expWorktreeArena) {
    return (
      <main className="ob-shell">
        <div className="hm-wrap">
          <section className="st-group" style={{ padding: 20 }}>
            <h2 style={{ fontSize: 16, marginBottom: 8 }}>双模型并行对比（实验性功能）</h2>
            <p style={{ color: 'var(--text-2)', marginBottom: 14, lineHeight: 1.65 }}>
              该功能默认关闭。开启后，可以把同一个需求同时交给两个模型各自独立实现一版，左右对比代码改动、测试结果、耗时和费用，挑更好的一版直接采用。
            </p>
            <div style={{ display: 'flex', gap: 8 }}>
              <button type="button" className="btn btn-primary" onClick={() => updateSettings({ expWorktreeArena: true })}>
                开启双模型对比
              </button>
              <a className="btn" href="#/settings/labs">
                管理全部实验性功能
              </a>
            </div>
          </section>
        </div>
      </main>
    )
  }

  const targetRepo = repos.find((r) => r.id === (repoId || repos[0]?.id))
  const effectiveRepoId = targetRepo?.id ?? ''
  const selected = (id ? arenas.find((a) => a.id === id) : undefined) ?? arenas[0]

  const launchArena = async (e: FormEvent) => {
    e.preventDefault()
    if (!gateway.arena || busy) return
    if (!effectiveRepoId) return setError('请先选择目标仓库。')
    if (!task.trim()) return setError('请输入要并行对比的任务描述。')
    setBusy(true)
    setError('')
    try {
      const created = await gateway.arena.create({
        repoId: effectiveRepoId,
        base: targetRepo?.defaultBranch || 'main',
        task: task.trim(),
        approvalMode: mode,
        ...(settings.expTestLock && { testLock: settings.defaultTestLock === 'off' ? 'audit' : settings.defaultTestLock }),
        slotA: { label: labelA.trim() || '方案 A', ...(modelA && { modelId: modelA }), ...(strategyA.trim() && { strategy: strategyA.trim() }) },
        slotB: { label: labelB.trim() || '方案 B', ...(modelB && { modelId: modelB }), ...(strategyB.trim() && { strategy: strategyB.trim() }) },
      })
      setTask('')
      refresh()
      go({ view: 'arena', id: created.id })
    } catch (err) {
      setError(err instanceof Error ? err.message : '启动赛马失败。')
    } finally {
      setBusy(false)
    }
  }

  const pickWinner = async (arenaId: string, winner: ArenaSlot) => {
    if (!gateway.arena || busy) return
    setBusy(true)
    try {
      await gateway.arena.selectWinner(arenaId, winner, true)
      refresh()
    } catch (err) {
      setError(err instanceof Error ? err.message : '选定优胜方案失败。')
    } finally {
      setBusy(false)
    }
  }

  const renderSlotCard = (arena: ArenaView, slot: ArenaContestantView) => {
    const isWinner = arena.winnerSlot === slot.slot
    const isLoser = Boolean(arena.winnerSlot && arena.winnerSlot !== slot.slot)
    const linkedRun = slot.runId ? runs.find((r) => r.id === slot.runId) : undefined
    const changedFiles = linkedRun?.changes?.changed_files ?? []
    const statusLabel = slot.status ? (STATUS_LABEL[slot.status as RunStatus] ?? slot.status) : '未启动'

    return (
      <article
        key={slot.slot}
        className="arn-slot"
        data-winner={isWinner || undefined}
        data-muted={isLoser || undefined}
      >
        <header className="arn-slot-head">
          <div>
            <div className="arn-slot-title">
              <span className="arn-badge">SLOT {slot.slot}</span>
              <strong>{slot.label}</strong>
              {isWinner && <span className="arn-win-pill">已采纳优胜方案</span>}
            </div>
            <small className="arn-slot-sub">
              模型：<code>{slot.modelName || '默认模型'}</code>
              {slot.branch && (
                <>
                  {' '}
                  · 分支：<code>{slot.branch}</code>
                </>
              )}
            </small>
          </div>
          <span className="arn-status" data-status={slot.status}>
            {statusLabel}
          </span>
        </header>

        {slot.strategy && <p className="arn-strategy">策略：{slot.strategy}</p>}
        {slot.error && <p className="nt-note" data-warn>{slot.error}</p>}

        <dl className="arn-metrics">
          <div>
            <dt>验证结论</dt>
            <dd data-tone={slot.verifyStatus === 'passed' ? 'good' : slot.verifyStatus === 'failed' ? 'bad' : undefined}>
              {slot.verifyStatus === 'passed' ? '测试通过' : slot.verifyStatus === 'failed' ? '未通过' : '待验证'}
              {slot.testLockVerdict && slot.testLockVerdict !== 'off' && slot.testLockVerdict !== 'skipped' ? ` · 锁:${slot.testLockVerdict}` : ''}
            </dd>
          </div>
          <div>
            <dt>变更规模</dt>
            <dd>
              {slot.filesChanged} 文件 · <ins>+{slot.additions}</ins> <del>−{slot.deletions}</del>
            </dd>
          </div>
          <div>
            <dt>耗时</dt>
            <dd>{slot.durationMs != null ? compactSeconds(slot.durationMs) : '—'}</dd>
          </div>
          <div>
            <dt>步数 / Token</dt>
            <dd>
              {slot.totalSteps} 步 · {slot.totalTokens.toLocaleString()}
            </dd>
          </div>
        </dl>

        {changedFiles.length > 0 && (
          <ul className="arn-files" aria-label={`方案 ${slot.slot} 变更文件`}>
            {changedFiles.slice(0, 6).map((f) => (
              <li key={f.path}>
                <code>{f.path}</code>
                <span>
                  +{f.additions} −{f.deletions}
                </span>
              </li>
            ))}
          </ul>
        )}

        <footer className="arn-slot-foot">
          {slot.runId && (
            <>
              <a className="btn" href={href({ view: 'run', id: slot.runId, tab: 'diff' })}>
                审阅 Diff
              </a>
              <a className="btn" href={href({ view: 'run', id: slot.runId, tab: 'verify' })}>
                查看测试{slot.pendingApprovals > 0 ? ` (${slot.pendingApprovals} 待批)` : ''}
              </a>
            </>
          )}
          <button
            type="button"
            className={isWinner ? 'btn' : 'btn btn-primary'}
            disabled={busy || isWinner || !slot.runId}
            onClick={() => void pickWinner(arena.id, slot.slot)}
          >
            {isWinner ? '当前已采纳' : `采纳方案 ${slot.slot}`}
          </button>
        </footer>
      </article>
    )
  }

  return (
    <main className="ob-shell" aria-label="双模型并行对比">
      <div className="arn-wrap">
        <header className="arn-hero">
          <div>
            <div className="arn-hero-top">
              <h1>双模型并行对比</h1>
              <span className="arn-labs-tag">实验性功能</span>
            </div>
            <p>同一个需求同时在两个隔离目录里各自跑一版，方便左右对比代码改动、测试结果、耗时和费用，选出更好的一版。</p>
          </div>
          <a className="btn" href="#/settings/labs">
            实验性功能设置
          </a>
        </header>

        <form className="arn-form" onSubmit={(e) => void launchArena(e)}>
          <div className="arn-form-top">
            <label className="nt-opt">
              <span>目标仓库</span>
              <select value={effectiveRepoId} onChange={(e) => setRepoId(e.target.value)}>
                {repos.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.id} ({r.defaultBranch})
                  </option>
                ))}
              </select>
            </label>
            <label className="nt-opt">
              <span>审批方式</span>
              <select value={mode} onChange={(e) => setMode(e.target.value as ApprovalMode)}>
                <option value="auto">自动推进（推荐）</option>
                <option value="ask">每步人工确认</option>
                <option value="never">仅本地执行</option>
              </select>
            </label>
          </div>

          <textarea
            className="arn-task-input"
            rows={2}
            value={task}
            placeholder="输入想让两个模型同时尝试的任务，例如：重构限流逻辑并补齐边界单测…"
            onChange={(e) => {
              setTask(e.target.value)
              setError('')
            }}
          />

          <div className="arn-contenders">
            <div className="arn-contender-box">
              <div className="arn-contender-head">
                <strong>选手 A 配置</strong>
                <div className="arn-presets">
                  {STRATEGY_PRESETS.map((p) => (
                    <button key={p.label} type="button" className="hm-chip" onClick={() => setStrategyA(p.text)}>
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="arn-contender-row">
                <input value={labelA} onChange={(e) => setLabelA(e.target.value)} placeholder="选手 A 名称" />
                <select value={modelA} onChange={(e) => setModelA(e.target.value)} aria-label="选手 A 模型">
                  <option value="">默认模型</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.model})
                    </option>
                  ))}
                </select>
              </div>
              <input value={strategyA} onChange={(e) => setStrategyA(e.target.value)} placeholder="可选实施策略提示…" />
            </div>

            <div className="arn-contender-box">
              <div className="arn-contender-head">
                <strong>选手 B 配置</strong>
                <div className="arn-presets">
                  {STRATEGY_PRESETS.map((p) => (
                    <button key={p.label} type="button" className="hm-chip" onClick={() => setStrategyB(p.text)}>
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="arn-contender-row">
                <input value={labelB} onChange={(e) => setLabelB(e.target.value)} placeholder="选手 B 名称" />
                <select value={modelB} onChange={(e) => setModelB(e.target.value)} aria-label="选手 B 模型">
                  <option value="">默认模型</option>
                  {models.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.name} ({m.model})
                    </option>
                  ))}
                </select>
              </div>
              <input value={strategyB} onChange={(e) => setStrategyB(e.target.value)} placeholder="可选实施策略提示…" />
            </div>
          </div>

          <div className="arn-submit-bar">
            {error ? <span className="nt-note" data-warn>{error}</span> : <span className="arn-hint">两路运行在选定优胜者前均保持本地隔离分支，不会提前刷出重复 PR。</span>}
            <button type="submit" className="btn btn-primary" disabled={busy || !task.trim() || !effectiveRepoId}>
              {busy ? '正在启动两份任务…' : '同时启动两份对比'}
            </button>
          </div>
        </form>

        {arenas.length > 0 && (
          <section className="arn-board" aria-label="赛马对比大盘">
            <div className="arn-tabs" role="tablist">
              {arenas.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={selected?.id === item.id}
                  className="arn-tab"
                  onClick={() => go({ view: 'arena', id: item.id })}
                >
                  <strong>{item.title}</strong>
                  <small>
                    {item.repoId} · {shortAgo(item.createdAt, now)}
                    {item.winnerSlot ? ` · 胜者 ${item.winnerSlot}` : ''}
                  </small>
                </button>
              ))}
            </div>

            {selected && (
              <div className="arn-match">
                <div className="arn-match-meta">
                  <strong>{selected.title}</strong>
                  <span>
                    仓库 <code>{selected.repoId}</code> · 基线 <code>{selected.base ?? 'main'}</code>
                  </span>
                </div>
                <div className="arn-vs-grid">{selected.contestants.map((slot) => renderSlotCard(selected, slot))}</div>
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  )
}
