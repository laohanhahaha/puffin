import { Fragment, useEffect, useState } from 'react'
import { diffStat } from '../format'
import { gateway, go, setPendingDraft, setWorkspace } from '../store'
import type { ChangedFile, DiffLine, Run } from '../types'
import { BlastRadiusGraph } from './BlastRadiusGraph'
import { HighlightLine } from './codeHighlight'

type DiffMode = 'unified' | 'split'
type FileFilter = 'all' | 'code' | 'test' | 'doc'

interface InlineComment {
  id: string
  path: string
  lineKey: string
  lineNo: string
  snippet: string
  body: string
}

interface SplitRow {
  left?: DiffLine
  right?: DiffLine
  leftKey?: string
  rightKey?: string
}

// 「已看过」按文件内容签名记录：文件在修复轮里又被改过，标记自动失效，和 GitHub 的行为一致。
const sig = (f: ChangedFile) => `${f.path}:${f.additions}:${f.deletions}`

function useReviewed(runId: string) {
  const key = `puffin.reviewed.${runId}`
  const [marks, setMarks] = useState<string[]>(() => {
    try {
      return JSON.parse(sessionStorage.getItem(key) ?? '[]') as string[]
    } catch {
      return []
    }
  })
  useEffect(() => {
    try {
      sessionStorage.setItem(key, JSON.stringify(marks))
    } catch {
      // 存储不可用时只在本页有效
    }
  }, [key, marks])
  const toggle = (f: ChangedFile) => setMarks((m) => (m.includes(sig(f)) ? m.filter((x) => x !== sig(f)) : [...m, sig(f)]))
  return [new Set(marks), toggle] as const
}

function pairSplitRows(lines: DiffLine[], hunkIdx: number): SplitRow[] {
  const rows: SplitRow[] = []
  let i = 0
  while (i < lines.length) {
    const cur = lines[i]
    if (cur.kind === ' ') {
      rows.push({
        left: cur,
        right: cur,
        leftKey: `${hunkIdx}-${i}-L`,
        rightKey: `${hunkIdx}-${i}-R`,
      })
      i++
      continue
    }
    const dels: { line: DiffLine; idx: number }[] = []
    const adds: { line: DiffLine; idx: number }[] = []
    while (i < lines.length && lines[i].kind === '-') {
      dels.push({ line: lines[i], idx: i })
      i++
    }
    while (i < lines.length && lines[i].kind === '+') {
      adds.push({ line: lines[i], idx: i })
      i++
    }
    const count = Math.max(dels.length, adds.length)
    for (let k = 0; k < count; k++) {
      rows.push({
        left: dels[k]?.line,
        right: adds[k]?.line,
        leftKey: dels[k] ? `${hunkIdx}-${dels[k].idx}-L` : undefined,
        rightKey: adds[k] ? `${hunkIdx}-${adds[k].idx}-R` : undefined,
      })
    }
  }
  return rows
}

function Path({ path }: { path: string }) {
  const i = path.lastIndexOf('/')
  return (
    <>
      {i >= 0 && <span className="dir">{path.slice(0, i + 1)}</span>}
      {path.slice(i + 1)}
    </>
  )
}

function Stat({ f }: { f: { additions: number; deletions: number } }) {
  return (
    <span className="df-stat">
      <ins>+{f.additions}</ins> <del>−{f.deletions}</del>
    </span>
  )
}

function FileDiff({
  f,
  seen,
  mode,
  extra,
  comments,
  draftKey,
  draftText,
  onStartComment,
  onDraftChange,
  onSaveComment,
  onCancelComment,
  onDeleteComment,
  onToggle,
}: {
  f: ChangedFile
  seen: boolean
  mode: DiffMode
  extra: boolean
  comments: InlineComment[]
  draftKey?: string
  draftText: string
  onStartComment: (lineKey: string, lineNo: string, snippet: string) => void
  onDraftChange: (text: string) => void
  onSaveComment: (lineKey: string, lineNo: string, snippet: string) => void
  onCancelComment: () => void
  onDeleteComment: (id: string) => void
  onToggle: () => void
}) {
  const commentBox = (lineKey: string, lineNo: string, snippet: string, colSpan: number) => {
    const lineComments = comments.filter((c) => c.lineKey === lineKey)
    const isDrafting = draftKey === lineKey
    if (lineComments.length === 0 && !isDrafting) return null
    return (
      <tr className="df-inline-row">
        <td colSpan={colSpan}>
          <div className="df-inline-wrap">
            {lineComments.map((c) => (
              <div key={c.id} className="df-comment-item">
                <div className="df-comment-head">
                  <code>
                    {c.path}:{c.lineNo}
                  </code>
                  <button type="button" className="df-comment-del" onClick={() => onDeleteComment(c.id)}>
                    删除
                  </button>
                </div>
                <p>{c.body}</p>
              </div>
            ))}
            {isDrafting && (
              <div className="df-comment-form">
                <textarea
                  rows={2}
                  autoFocus
                  value={draftText}
                  placeholder={`针对 ${f.path}:${lineNo} 写下修改意见（Ctrl+Enter 保存）`}
                  onChange={(e) => onDraftChange(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape') {
                      e.preventDefault()
                      onCancelComment()
                    } else if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                      e.preventDefault()
                      onSaveComment(lineKey, lineNo, snippet)
                    }
                  }}
                />
                <div className="df-comment-actions">
                  <button type="button" className="btn" onClick={onCancelComment}>
                    取消
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary"
                    disabled={!draftText.trim()}
                    onClick={() => onSaveComment(lineKey, lineNo, snippet)}
                  >
                    添加批注
                  </button>
                </div>
              </div>
            )}
          </div>
        </td>
      </tr>
    )
  }

  return (
    <section className="fd" id={`f-${f.path}`} data-seen={seen}>
      <header className="fd-head">
        <span className="fd-path" title={f.path}>
          <Path path={f.path} />
        </span>
        {f.status === 'A' && <span className="fd-tag">新文件</span>}
        {f.status === 'D' && <span className="fd-tag">已删除</span>}
        {f.isTest && <span className="fd-tag">测试</span>}
        {f.isDoc && <span className="fd-tag">文档</span>}
        {extra && <span className="fd-tag fd-tag-warn">计划外</span>}
        <Stat f={f} />
        <button type="button" className="fd-seen" aria-pressed={seen} onClick={onToggle}>
          {seen ? '已看过' : '标为已看过'}
        </button>
      </header>
      {!seen &&
        (mode === 'unified' ? (
          <table className="diff">
            <tbody>
              {f.hunks.map((h, hi) => (
                <Fragment key={`h-${hi}`}>
                  <tr className="diff-hunk">
                    <td colSpan={3}>{h.header}</td>
                  </tr>
                  {h.lines.map((l, li) => {
                    const lineKey = `${f.path}:${hi}:${li}`
                    const lineNo = String(l.new ?? l.old ?? li + 1)
                    return (
                      <Fragment key={lineKey}>
                        <tr data-kind={l.kind} className="diff-line-row">
                          <td className="ln">{l.old ?? ''}</td>
                          <td className="ln">{l.new ?? ''}</td>
                          <td className="code">
                            <button
                              type="button"
                              className="df-add-note"
                              aria-label={`在第 ${lineNo} 行添加批注`}
                              title="对此行添加返工批注"
                              onClick={() => onStartComment(lineKey, lineNo, l.text)}
                            >
                              +
                            </button>
                            <span className="sign">{l.kind === ' ' ? ' ' : l.kind === '-' ? '−' : '+'}</span>
                            <HighlightLine text={l.text} path={f.path} />
                          </td>
                        </tr>
                        {commentBox(lineKey, lineNo, l.text, 3)}
                      </Fragment>
                    )
                  })}
                </Fragment>
              ))}
            </tbody>
          </table>
        ) : (
          <div className="diff-split-scroll">
            <table className="diff diff-split">
              <tbody>
                {f.hunks.map((h, hi) => {
                  const paired = pairSplitRows(h.lines, hi)
                  return (
                    <Fragment key={`sh-${hi}`}>
                      <tr className="diff-hunk">
                        <td colSpan={4}>{h.header}</td>
                      </tr>
                      {paired.map((row, ri) => {
                        const targetLine = row.right ?? row.left
                        const lineKey = `${f.path}:s:${hi}:${ri}`
                        const lineNo = String(targetLine?.new ?? targetLine?.old ?? ri + 1)
                        return (
                          <Fragment key={lineKey}>
                            <tr className="diff-line-row">
                              <td className="ln" data-kind={row.left?.kind}>
                                {row.left?.old ?? ''}
                              </td>
                              <td className="code split-cell" data-kind={row.left?.kind ?? 'empty'}>
                                {row.left && (
                                  <>
                                    <span className="sign">{row.left.kind === '-' ? '−' : ' '}</span>
                                    <HighlightLine text={row.left.text} path={f.path} />
                                  </>
                                )}
                              </td>
                              <td className="ln split-mid" data-kind={row.right?.kind}>
                                {row.right?.new ?? ''}
                              </td>
                              <td className="code split-cell" data-kind={row.right?.kind ?? 'empty'}>
                                {targetLine && (
                                  <button
                                    type="button"
                                    className="df-add-note"
                                    aria-label={`在第 ${lineNo} 行添加批注`}
                                    title="对此行添加返工批注"
                                    onClick={() => onStartComment(lineKey, lineNo, targetLine.text)}
                                  >
                                    +
                                  </button>
                                )}
                                {row.right && (
                                  <>
                                    <span className="sign">{row.right.kind === '+' ? '+' : ' '}</span>
                                    <HighlightLine text={row.right.text} path={f.path} />
                                  </>
                                )}
                              </td>
                            </tr>
                            {commentBox(lineKey, lineNo, targetLine?.text ?? '', 4)}
                          </Fragment>
                        )
                      })}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </div>
        ))}
    </section>
  )
}

export function DiffTab({ run, onModeChange }: { run: Run; onModeChange?: (mode: DiffMode) => void }) {
  const files = run.changes?.changed_files ?? []
  const [reviewed, toggle] = useReviewed(run.id)
  const [mode, setMode] = useState<DiffMode>('unified')
  const [showGraph, setShowGraph] = useState(true)
  const [fileQuery, setFileQuery] = useState('')
  const [fileFilter, setFileFilter] = useState<FileFilter>('all')
  const [comments, setComments] = useState<InlineComment[]>([])
  const [draft, setDraft] = useState<{ lineKey: string; path: string; lineNo: string; snippet: string } | null>(null)
  const [draftText, setDraftText] = useState('')
  const [reworking, setReworking] = useState(false)
  const [reworkError, setReworkError] = useState('')

  if (files.length === 0) return <p className="rv-empty">还没有改动。puffin 开始改代码后，改过的文件会出现在这里。</p>

  const plannedSet = new Set<string>()
  for (const st of run.plan?.subtasks ?? []) {
    for (const f of st.files) plannedSet.add(f)
  }

  const st = diffStat(files)
  const seen = files.filter((f) => reviewed.has(sig(f))).length
  const q = fileQuery.trim().toLowerCase()
  const visibleFiles = files.filter((f) => {
    if (fileFilter === 'code' && (f.isTest || f.isDoc)) return false
    if (fileFilter === 'test' && !f.isTest) return false
    if (fileFilter === 'doc' && !f.isDoc) return false
    if (q && !f.path.toLowerCase().includes(q)) return false
    return true
  })

  const jump = (path: string) =>
    document
      .getElementById(`f-${path}`)
      ?.scrollIntoView({ block: 'start', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })

  const switchMode = (next: DiffMode) => {
    setMode(next)
    onModeChange?.(next)
  }

  const saveComment = (path: string, lineKey: string, lineNo: string, snippet: string) => {
    const clean = draftText.trim()
    if (!clean) return
    setComments((prev) => [
      ...prev,
      { id: `cm-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`, path, lineKey, lineNo, snippet: snippet.trim().slice(0, 120), body: clean },
    ])
    setDraft(null)
    setDraftText('')
  }

  const buildReworkPrompt = () => {
    const lines = [
      `基于会话 ${run.id} 的改动进行针对性返工，逐条落实以下行级代码审阅意见：`,
      '',
    ]
    comments.forEach((c, idx) => {
      lines.push(`${idx + 1}. 文件 \`${c.path}\` 第 ${c.lineNo} 行：${c.body}`)
      if (c.snippet) lines.push(`   参考代码：\`${c.snippet}\``)
    })
    lines.push('', '请仅针对上述意见精准修改，保持其余通过验证的逻辑不受破坏，并重新运行测试确认通过。')
    return lines.join('\n')
  }

  const sendReworkToComposer = () => {
    const task = buildReworkPrompt()
    setWorkspace(run.repoId)
    setPendingDraft({
      repoId: run.repoId,
      base: run.changes?.branch || run.base,
      task,
      issueNumber: run.issueNumber,
      sourceLabel: `行级审阅返工 · ${comments.length} 条批注`,
    })
    go({ view: 'new', repo: run.repoId })
  }

  const runReworkNow = async () => {
    if (reworking || comments.length === 0) return
    setReworking(true)
    setReworkError('')
    const res = await gateway.create({
      repoId: run.repoId,
      base: run.changes?.branch || run.base,
      task: buildReworkPrompt(),
      approvalMode: run.approvalMode,
      publish: run.publish,
      ...(run.issueNumber && { issueNumber: run.issueNumber }),
    })
    setReworking(false)
    if (!res.ok) {
      setReworkError(res.error)
      return
    }
    setComments([])
    go({ view: 'run', id: res.id, tab: 'steps' })
  }

  return (
    <div className="df">
      <div className="df-top">
        <p>
          {st.files} 个文件
          <Stat f={{ additions: st.add, deletions: st.del }} />
        </p>
        <div className="df-controls">
          <div className="df-seg" role="group" aria-label="Diff 视图模式">
            <button type="button" aria-pressed={mode === 'unified'} onClick={() => switchMode('unified')}>
              单栏
            </button>
            <button type="button" aria-pressed={mode === 'split'} onClick={() => switchMode('split')}>
              双栏
            </button>
          </div>
          <button type="button" className="df-chip-btn" aria-pressed={showGraph} onClick={() => setShowGraph((v) => !v)}>
            影响面图
          </button>
          <span className="df-seen" data-done={seen === files.length}>
            已看 {seen}/{files.length}
          </span>
        </div>
      </div>

      {showGraph && <BlastRadiusGraph run={run} files={files} onSelectFile={jump} />}

      <div className="df-filter-bar">
        <div className="df-filter-pills" role="group" aria-label="按类型筛选文件">
          {([
            ['all', '全部'],
            ['code', '源码'],
            ['test', '测试'],
            ['doc', '文档'],
          ] as [FileFilter, string][]).map(([id, label]) => (
            <button key={id} type="button" aria-pressed={fileFilter === id} onClick={() => setFileFilter(id)}>
              {label}
            </button>
          ))}
        </div>
        {files.length > 3 && (
          <input
            type="search"
            className="df-file-search"
            value={fileQuery}
            placeholder="筛选文件路径…"
            aria-label="筛选文件路径"
            onChange={(e) => setFileQuery(e.target.value)}
          />
        )}
      </div>

      <ul className="df-files">
        {visibleFiles.map((f) => (
          <li key={f.path}>
            <button type="button" className="df-file" data-seen={reviewed.has(sig(f))} onClick={() => jump(f.path)} title={f.path}>
              <span className="df-status-pill" data-status={f.status}>{f.status}</span>
              <span className="df-path">
                <Path path={f.path} />
              </span>
              {plannedSet.size > 0 && !plannedSet.has(f.path) && <span className="df-extra-dot" title="计划外改动" />}
              <Stat f={f} />
            </button>
          </li>
        ))}
      </ul>

      {visibleFiles.length === 0 ? (
        <p className="rv-empty">当前筛选条件下没有改动文件。</p>
      ) : (
        visibleFiles.map((f) => (
          <FileDiff
            key={f.path}
            f={f}
            seen={reviewed.has(sig(f))}
            mode={mode}
            extra={plannedSet.size > 0 && !plannedSet.has(f.path)}
            comments={comments.filter((c) => c.path === f.path)}
            draftKey={draft?.path === f.path ? draft.lineKey : undefined}
            draftText={draftText}
            onStartComment={(lineKey, lineNo, snippet) => {
              setDraft({ lineKey, path: f.path, lineNo, snippet })
              setDraftText('')
            }}
            onDraftChange={setDraftText}
            onSaveComment={(lineKey, lineNo, snippet) => saveComment(f.path, lineKey, lineNo, snippet)}
            onCancelComment={() => {
              setDraft(null)
              setDraftText('')
            }}
            onDeleteComment={(id) => setComments((prev) => prev.filter((c) => c.id !== id))}
            onToggle={() => toggle(f)}
          />
        ))
      )}

      {comments.length > 0 && (
        <div className="df-rework-bar" role="region" aria-label="行级批注返工">
          <div className="df-rework-info">
            <strong>已记录 {comments.length} 条行级批注</strong>
            {reworkError && <span className="df-rework-err">{reworkError}</span>}
          </div>
          <div className="df-rework-actions">
            <button type="button" className="btn" onClick={() => setComments([])}>
              清空
            </button>
            <button type="button" className="btn" onClick={sendReworkToComposer}>
              带入新任务微调
            </button>
            <button type="button" className="btn btn-primary" disabled={reworking} onClick={() => void runReworkNow()}>
              {reworking ? '派发中…' : '直接派发返工'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
