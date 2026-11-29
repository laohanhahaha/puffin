import { useState } from 'react'
import { compactSeconds, fixRounds } from '../format'
import type { Run, SyncValue } from '../types'
import { LogText } from './ui'

const SYNC: Record<SyncValue, string> = {
  added: '已新增',
  updated: '已更新',
  unchanged_with_reason: '没改，给了理由',
  missing: '缺失',
}

const HEAD = { passed: '测试通过', failed: '测试没有通过', running: '正在跑测试…', pending: '等待执行' } as const

export function VerifyTab({ run }: { run: Run }) {
  const v = run.verification
  const [pick, setPick] = useState<number | null>(null)
  if (!v) return <p className="rv-empty">改完代码后，puffin 会在这里跑测试。失败时把报错交回给自己修，最多修 {3} 轮。</p>
  const last = v.rounds.at(-1)
  const shown = pick ?? last?.n
  const round = v.rounds.find((r) => r.n === shown)
  const fixes = fixRounds(v)
  const sync = run.syncCheck
  const syncText = (value: SyncValue, reason?: string) => SYNC[value] + (reason ? `：${reason}` : '')

  return (
    <div className="vf">
      <p className="vf-head" data-status={v.status}>
        {HEAD[v.status]}
      </p>
      <p className="vf-sub">
        <code>{v.test_command}</code>
        {fixes > 0 && `，修了 ${fixes} 轮`}
        {last && (last.countsKnown === false ? '，用例数未知' : `，${last.passed} 个通过，${last.failed} 个失败`)}
      </p>
      {v.status === 'failed' && <p className="vf-block">{v.reason ?? '测试没通过就不会推送，只保留本地提交。'}</p>}

      <div className="vf-rounds" role="tablist" aria-label="每一轮测试">
        {v.rounds.map((r) => (
          <button key={r.n} role="tab" aria-selected={shown === r.n} className="vf-round" onClick={() => setPick(r.n)}>
            <span>{r.n === 0 ? '第一次运行' : r.purpose === 'sync' ? '同步后复测' : `修复第 ${r.n} 轮`}</span>
            <span className="vf-res" data-pass={r.exitCode === 0}>
              {r.countsKnown === false ? `退出码 ${r.exitCode}` : r.exitCode === 0 ? `${r.passed} 个通过` : `${r.failed} 个失败`}
            </span>
            <span className="vf-dur">{compactSeconds(r.durationMs)}</span>
          </button>
        ))}
        {v.status === 'running' && <p className="vf-round vf-pending">运行中…</p>}
      </div>

      {round && (
        <div className="vf-out">
          {round.failing.length > 0 && (
            <ul className="vf-failing">
              {round.failing.map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          )}
          <LogText text={round.outputTail} />
        </div>
      )}

      <dl className="rv-kv rv-section">
        <dt>测试数量</dt>
        <dd data-tone={v.suspicious ? 'bad' : undefined}>
          {v.baseline?.countsKnown === false ? '未知' : v.testsBefore} → {last?.countsKnown === false ? '未知' : v.testsAfter ?? '…'}
          {v.suspicious ? `，可疑：${v.suspiciousReason ?? '测试变少或新增了 skip'}` : v.testsAfter != null && last?.countsKnown !== false && v.baseline?.countsKnown !== false ? '，没有删除或跳过测试' : ''}
        </dd>
        <dt>测试改动</dt>
        <dd data-tone={sync?.tests === 'missing' ? 'bad' : undefined}>{sync ? syncText(sync.tests, sync.testsReason) : '测试通过后检查'}</dd>
        <dt>文档改动</dt>
        <dd data-tone={sync?.docs === 'missing' ? 'bad' : undefined}>{sync ? syncText(sync.docs, sync.docsReason) : '测试通过后检查'}</dd>
      </dl>
    </div>
  )
}
