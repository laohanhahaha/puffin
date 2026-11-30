import { fitSvgLabel } from '../svgText'
import type { Run, Subtask } from '../types'

const STATE: Record<Subtask['status'], string> = { pending: '待执行', running: '进行中', done: '已完成' }

function computeLayers(subtasks: Subtask[], batches?: string[][]): Subtask[][] {
  if (batches && batches.length > 0) {
    const byId = new Map(subtasks.map((s) => [s.id, s]))
    const used = new Set<string>()
    const cols: Subtask[][] = []
    for (const ids of batches) {
      const row = ids.map((id) => byId.get(id)).filter((s): s is Subtask => Boolean(s))
      row.forEach((s) => used.add(s.id))
      if (row.length > 0) cols.push(row)
    }
    const rest = subtasks.filter((s) => !used.has(s.id))
    if (rest.length > 0) cols.push(rest)
    if (cols.length > 0) return cols
  }

  const hasDeps = subtasks.some((s) => s.depends_on && s.depends_on.length > 0)
  if (!hasDeps) return subtasks.map((s) => [s])

  const depth = new Map<string, number>()
  const byId = new Map(subtasks.map((s) => [s.id, s]))
  const calc = (id: string, visiting = new Set<string>()): number => {
    if (depth.has(id)) return depth.get(id)!
    if (visiting.has(id)) return 0
    visiting.add(id)
    const st = byId.get(id)
    const d = st?.depends_on?.length ? 1 + Math.max(...st.depends_on.map((dep) => calc(dep, visiting))) : 0
    depth.set(id, d)
    return d
  }
  const cols: Subtask[][] = []
  for (const s of subtasks) {
    const d = calc(s.id)
    cols[d] ??= []
    cols[d].push(s)
  }
  return cols.filter(Boolean)
}

function SubtaskDag({ run, subtasks }: { run: Run; subtasks: Subtask[] }) {
  const layers = computeLayers(subtasks, run.team?.batches)
  if (layers.length === 0) return null

  const NODE_W = 148
  const NODE_H = 44
  const GAP_X = 36
  const GAP_Y = 12
  const maxPerCol = Math.max(...layers.map((c) => c.length), 1)
  const width = Math.max(520, 24 + layers.length * NODE_W + Math.max(0, layers.length - 1) * GAP_X)
  const height = Math.max(88, 30 + maxPerCol * NODE_H + Math.max(0, maxPerCol - 1) * GAP_Y)

  const pos = new Map<string, { x: number; y: number; st: Subtask }>()
  layers.forEach((col, ci) => {
    const x = 12 + ci * (NODE_W + GAP_X)
    const totalH = col.length * NODE_H + Math.max(0, col.length - 1) * GAP_Y
    const startY = 22 + Math.max(0, (height - 26 - totalH) / 2)
    col.forEach((st, ri) => {
      pos.set(st.id, { x, y: startY + ri * (NODE_H + GAP_Y), st })
    })
  })

  const edges: { from: { x: number; y: number }; to: { x: number; y: number }; done: boolean }[] = []
  const hasExplicitDeps = subtasks.some((s) => s.depends_on && s.depends_on.length > 0)
  if (hasExplicitDeps) {
    for (const s of subtasks) {
      const target = pos.get(s.id)
      if (!target || !s.depends_on) continue
      for (const dep of s.depends_on) {
        const src = pos.get(dep)
        if (src) edges.push({ from: src, to: target, done: src.st.status === 'done' })
      }
    }
  } else {
    for (let ci = 0; ci < layers.length - 1; ci++) {
      for (const a of layers[ci]) {
        const src = pos.get(a.id)!
        for (const b of layers[ci + 1]) {
          const dst = pos.get(b.id)!
          edges.push({ from: src, to: dst, done: a.status === 'done' })
        }
      }
    }
  }

  return (
    <div className="pl-dag" aria-label="子任务执行拓扑图">
      <div className="pl-dag-head">
        <span>执行依赖拓扑</span>
        <small>
          {layers.length} 个阶段 · {subtasks.filter((s) => s.status === 'done').length}/{subtasks.length} 完成
        </small>
      </div>
      <div className="br-svg-wrap">
        <svg className="br-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="子任务依赖关系拓扑图">
          {layers.map((_, ci) => (
            <text key={ci} x={12 + ci * (NODE_W + GAP_X)} y={13} className="br-col-title">
              {run.team?.enabled ? `批次 ${ci + 1}` : `步骤 ${ci + 1}`}
            </text>
          ))}
          {edges.map((e, idx) => {
            const x1 = e.from.x + NODE_W
            const y1 = e.from.y + NODE_H / 2
            const x2 = e.to.x
            const y2 = e.to.y + NODE_H / 2
            const cx = (x1 + x2) / 2
            return (
              <path
                key={idx}
                className="br-edge"
                data-tone={e.done ? 'good' : 'neutral'}
                d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
              />
            )
          })}
          {[...pos.values()].map(({ x, y, st }) => {
            const label = fitSvgLabel(`${st.status === 'done' ? '✓ ' : ''}${st.title}`, NODE_W - 22)
            const fileCount = (st.changedFiles ?? st.files).length
            return (
              <g
                key={st.id}
                className="br-node"
                data-tone={st.status === 'done' ? 'good' : st.status === 'running' ? 'warn' : 'neutral'}
                data-clickable="true"
                transform={`translate(${x}, ${y})`}
                onClick={() => document.getElementById(`pl-${st.id}`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}
              >
                <title>{st.title}</title>
                <rect width={NODE_W} height={NODE_H} rx={7} />
                <text x={10} y={18} className="br-node-title">
                  {label}
                </text>
                <text x={10} y={33} className="br-node-sub">
                  {STATE[st.status]} · {fileCount} 个文件
                </text>
              </g>
            )
          })}
        </svg>
      </div>
    </div>
  )
}

export function PlanTab({ run }: { run: Run }) {
  const plan = run.plan
  if (!plan) return <p className="rv-empty">puffin 读完代码后，会在这里给出计划。这一步只读不写，不会改动任何文件。</p>
  return (
    <div className="pl">
      <p className="pl-goal">{plan.goal}</p>
      <SubtaskDag run={run} subtasks={plan.subtasks} />
      <ol className="pl-steps">
        {plan.subtasks.map((s) => {
          // 有实际改动时显示实际改动的文件；计划外的文件标出来，审阅时值得多看一眼。
          const shown = s.changedFiles ?? s.files
          return (
            <li key={s.id} id={`pl-${s.id}`} className="pl-step" data-status={s.status}>
              <p className="pl-title">
                <span>{s.title}</span>
                <span className="pl-state">{STATE[s.status]}</span>
              </p>
              {run.team?.enabled && (
                <p className="pl-batch">
                  批次 {(run.team.batches?.findIndex((ids) => ids.includes(s.id)) ?? -1) + 1}
                  {s.depends_on?.length ? ` · 依赖 ${s.depends_on.join('、')}` : ''}
                </p>
              )}
              <p className="pl-accept">验收：{s.acceptance}</p>
              <p className="pl-files">
                {shown.map((f) => {
                  const extra = Boolean(s.changedFiles) && !s.files.includes(f)
                  return (
                    <code key={f} data-extra={extra || undefined} title={extra ? '计划外的改动' : undefined}>
                      {f}
                    </code>
                  )
                })}
              </p>
            </li>
          )
        })}
      </ol>
      <dl className="rv-kv rv-section">
        <dt>测试命令</dt>
        <dd>
          <code>{plan.test_command}</code>
        </dd>
        <dt>要更新的文档</dt>
        <dd>{plan.docs_to_update.length ? plan.docs_to_update.map((d) => <code key={d}>{d}</code>) : '不需要，这次没有改公开接口'}</dd>
      </dl>
    </div>
  )
}
