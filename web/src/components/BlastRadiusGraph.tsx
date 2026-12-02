import { fitSvgLabel } from '../svgText'
import type { ChangedFile, Run } from '../types'

const SYMBOL_DECL = /(?:^\s*(?:async\s+)?def\s+([A-Za-z_]\w*)|^\s*class\s+([A-Za-z_]\w*)|^\s*(?:export\s+)?(?:async\s+)?function\s+([A-Za-z_$][\w$]*)|^\s*export\s+(?:const|let|interface|type|class)\s+([A-Za-z_$][\w$]*)|^\s*func\s+(?:\([^)]+\)\s*)?([A-Za-z_]\w*))/

function extractModifiedSymbols(coreFiles: ChangedFile[], verifyFiles: ChangedFile[]) {
  const symbols = new Map<string, string>()
  for (const file of coreFiles) {
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.kind === ' ') continue
        const m = line.text.match(SYMBOL_DECL)
        const sym = m ? (m[1] || m[2] || m[3] || m[4] || m[5]) : undefined
        if (sym && !sym.startsWith('_') && sym.length >= 3 && !symbols.has(sym)) {
          symbols.set(sym, file.path)
        }
      }
    }
  }
  const testCorpus = verifyFiles
    .filter((f) => f.isTest)
    .flatMap((f) => f.hunks.flatMap((h) => h.lines.map((l) => l.text)))
    .join('\n')

  const covered: { name: string; file: string }[] = []
  const uncovered: { name: string; file: string }[] = []
  for (const [name, file] of symbols) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    if (new RegExp(`\\b${escaped}\\b`).test(testCorpus)) covered.push({ name, file })
    else uncovered.push({ name, file })
  }
  return { covered, uncovered }
}

interface GraphNode {
  id: string
  label: string
  sub?: string
  col: 0 | 1 | 2
  y: number
  tone: 'neutral' | 'good' | 'warn' | 'bad'
  filePath?: string
}

interface GraphEdge {
  from: GraphNode
  to: GraphNode
  tone: 'neutral' | 'good' | 'warn'
}

function stemOf(path: string) {
  const base = path.split('/').pop() ?? path
  return base
    .replace(/\.[^.]+$/, '')
    .replace(/(?:\.test|\.spec|_test|_spec)$/i, '')
    .replace(/^test_/i, '')
    .toLowerCase()
}

function shortPath(path: string) {
  const parts = path.split('/')
  if (parts.length <= 2) return path
  return `…/${parts.slice(-2).join('/')}`
}

export function BlastRadiusGraph({
  run,
  files,
  onSelectFile,
}: {
  run: Run
  files: ChangedFile[]
  onSelectFile: (path: string) => void
}) {
  if (files.length === 0) return null

  const plannedSet = new Set<string>()
  for (const st of run.plan?.subtasks ?? []) {
    for (const f of st.files) plannedSet.add(f)
  }

  const coreFiles = files.filter((f) => !f.isTest && !f.isDoc)
  const verifyFiles = files.filter((f) => f.isTest || f.isDoc)
  const extraFiles = files.filter((f) => plannedSet.size > 0 && !plannedSet.has(f.path))

  const subtasks = (run.plan?.subtasks ?? []).slice(0, 6)
  const leftRaw: { id: string; label: string; sub: string; tone: GraphNode['tone']; owns: Set<string> }[] =
    subtasks.length > 0
      ? subtasks.map((st, idx) => ({
          id: `st-${st.id}`,
          label: `${idx + 1}. ${st.title}`,
          sub: st.status === 'done' ? '已完成' : st.status === 'running' ? '执行中' : '待执行',
          tone: st.status === 'done' ? 'good' : 'neutral',
          owns: new Set([...(st.changedFiles ?? []), ...st.files]),
        }))
      : [
          {
            id: 'root',
            label: run.repoId.split('/').pop() ?? run.repoId,
            sub: `${files.length} 个变更文件`,
            tone: 'neutral',
            owns: new Set(files.map((f) => f.path)),
          },
        ]

  const midRaw = (coreFiles.length > 0 ? coreFiles : files).slice(0, 8)
  const rightRaw: { id: string; label: string; sub: string; tone: GraphNode['tone']; filePath?: string; stem?: string }[] =
    verifyFiles.slice(0, 8).map((f) => ({
      id: `v-${f.path}`,
      label: shortPath(f.path),
      sub: `${f.isTest ? '测试' : '文档'} +${f.additions} −${f.deletions}`,
      tone: 'good',
      filePath: f.path,
      stem: stemOf(f.path),
    }))

  if (coreFiles.length > 0 && !files.some((f) => f.isTest)) {
    rightRaw.push({
      id: 'warn-notest',
      label: '未检测到测试变更',
      sub: run.syncCheck?.tests === 'unchanged_with_reason' ? '已说明免改原因' : '建议核查覆盖率',
      tone: run.syncCheck?.tests === 'unchanged_with_reason' ? 'neutral' : 'warn',
    })
  }
  if (run.verification) {
    rightRaw.push({
      id: 'verify-gate',
      label: run.verification.status === 'passed' ? '测试验证通过' : run.verification.status === 'failed' ? '测试验证失败' : '等待验证',
      sub: run.verification.test_command || 'verify',
      tone: run.verification.status === 'passed' ? 'good' : run.verification.status === 'failed' ? 'bad' : 'neutral',
    })
  }

  const NODE_W = 152
  const NODE_H = 42
  const GAP_Y = 12
  const COL_X = [14, 198, 382] as const
  const maxRows = Math.max(leftRaw.length, midRaw.length, rightRaw.length, 1)
  const height = Math.max(120, 32 + maxRows * (NODE_H + GAP_Y))
  const width = 548

  const colY = (index: number, count: number) => {
    const total = count * NODE_H + Math.max(0, count - 1) * GAP_Y
    const start = 26 + Math.max(0, (height - 32 - total) / 2)
    return start + index * (NODE_H + GAP_Y)
  }

  const leftNodes: GraphNode[] = leftRaw.map((item, i) => ({
    id: item.id,
    label: item.label,
    sub: item.sub,
    col: 0,
    y: colY(i, leftRaw.length),
    tone: item.tone,
  }))

  const midNodes: GraphNode[] = midRaw.map((f, i) => {
    const isExtra = plannedSet.size > 0 && !plannedSet.has(f.path)
    return {
      id: `m-${f.path}`,
      label: shortPath(f.path),
      sub: `${isExtra ? '计划外 · ' : ''}+${f.additions} −${f.deletions}`,
      col: 1,
      y: colY(i, midRaw.length),
      tone: isExtra ? 'warn' : f.status === 'D' ? 'bad' : 'neutral',
      filePath: f.path,
    }
  })

  const rightNodes: GraphNode[] = rightRaw.map((item, i) => ({
    id: item.id,
    label: item.label,
    sub: item.sub,
    col: 2,
    y: colY(i, rightRaw.length),
    tone: item.tone,
    filePath: item.filePath,
  }))

  const edges: GraphEdge[] = []
  for (let li = 0; li < leftNodes.length; li++) {
    const owns = leftRaw[li].owns
    for (const mn of midNodes) {
      if (mn.filePath && owns.has(mn.filePath)) {
        edges.push({ from: leftNodes[li], to: mn, tone: mn.tone === 'warn' ? 'warn' : 'neutral' })
      }
    }
  }
  if (edges.length === 0 && leftNodes[0]) {
    for (const mn of midNodes) {
      edges.push({ from: leftNodes[0], to: mn, tone: mn.tone === 'warn' ? 'warn' : 'neutral' })
    }
  }

  for (const mn of midNodes) {
    const mStem = mn.filePath ? stemOf(mn.filePath) : ''
    let linkedAny = false
    for (let ri = 0; ri < rightNodes.length; ri++) {
      const rStem = rightRaw[ri].stem
      if (rStem && mStem && (rStem.includes(mStem) || mStem.includes(rStem))) {
        edges.push({ from: mn, to: rightNodes[ri], tone: 'good' })
        linkedAny = true
      }
    }
    if (!linkedAny && rightNodes.length > 0) {
      const fallback = rightNodes.find((n) => n.id === 'warn-notest') ?? rightNodes[rightNodes.length - 1]
      edges.push({ from: mn, to: fallback, tone: fallback.tone === 'warn' ? 'warn' : 'neutral' })
    }
  }

  const allNodes = [...leftNodes, ...midNodes, ...rightNodes]

  return (
    <section className="br-card" aria-label="改动影响面拓扑图">
      <div className="br-head">
        <div className="br-chips">
          <span className="br-chip">源码改动 {coreFiles.length}</span>
          <span className="br-chip" data-tone="good">测试 {files.filter((f) => f.isTest).length}</span>
          <span className="br-chip">文档 {files.filter((f) => f.isDoc).length}</span>
          {extraFiles.length > 0 && (
            <span className="br-chip" data-tone="warn">
              计划外 {extraFiles.length}
            </span>
          )}
        </div>
        <span className="br-tip">点击文件节点可定位 Diff</span>
      </div>

      <div className="br-svg-wrap">
        <svg className="br-svg" width={width} height={height} viewBox={`0 0 ${width} ${height}`} role="img" aria-label="子任务、改动文件与验证覆盖关系图">
          <text x={COL_X[0]} y={14} className="br-col-title">任务来源</text>
          <text x={COL_X[1]} y={14} className="br-col-title">核心改动</text>
          <text x={COL_X[2]} y={14} className="br-col-title">测试与文档</text>

          {edges.map((e, idx) => {
            const x1 = COL_X[e.from.col] + NODE_W
            const y1 = e.from.y + NODE_H / 2
            const x2 = COL_X[e.to.col]
            const y2 = e.to.y + NODE_H / 2
            const cx = (x1 + x2) / 2
            return (
              <path
                key={idx}
                className="br-edge"
                data-tone={e.tone}
                d={`M ${x1} ${y1} C ${cx} ${y1}, ${cx} ${y2}, ${x2} ${y2}`}
              />
            )
          })}

          {allNodes.map((n) => {
            const x = COL_X[n.col]
            const clickable = Boolean(n.filePath)
            const displayLabel = fitSvgLabel(n.label, NODE_W - 22, 11)
            const displaySub = n.sub ? fitSvgLabel(n.sub, NODE_W - 22, 10) : n.sub
            return (
              <g
                key={n.id}
                className="br-node"
                data-tone={n.tone}
                data-clickable={clickable || undefined}
                transform={`translate(${x}, ${n.y})`}
                onClick={n.filePath ? () => onSelectFile(n.filePath!) : undefined}
              >
                <title>{n.filePath ? `${n.filePath}（点击跳转 Diff）` : `${n.label}${n.sub ? ` · ${n.sub}` : ''}`}</title>
                <rect width={NODE_W} height={NODE_H} rx={7} />
                <text x={10} y={17} className="br-node-title">
                  {displayLabel}
                </text>
                {displaySub && (
                  <text x={10} y={32} className="br-node-sub">
                    {displaySub}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>
      {(() => {
        const sym = extractModifiedSymbols(coreFiles, verifyFiles)
        if (sym.covered.length === 0 && sym.uncovered.length === 0) return null
        return (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '8px 10px 2px', borderTop: '1px solid var(--line)', fontSize: 11.5 }}>
            <span style={{ color: 'var(--text-3)' }}>改动函数覆盖：</span>
            {sym.covered.slice(0, 6).map((s) => (
              <button
                key={`c-${s.name}`}
                type="button"
                className="br-chip"
                data-tone="good"
                title={`${s.file} · 已在测试变更中引用`}
                onClick={() => onSelectFile(s.file)}
              >
                ✓ {s.name}()
              </button>
            ))}
            {sym.uncovered.slice(0, 6).map((s) => (
              <button
                key={`u-${s.name}`}
                type="button"
                className="br-chip"
                data-tone="warn"
                title={`${s.file} · 本次测试改动中未引用该函数`}
                onClick={() => onSelectFile(s.file)}
              >
                ! {s.name}() 未见测试
              </button>
            ))}
          </div>
        )
      })()}
    </section>
  )
}
