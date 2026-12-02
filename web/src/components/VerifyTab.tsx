import { useState } from 'react'
import { compactSeconds, fixRounds } from '../format'
import type { BaselineLockReport, RedGreenReport, Run, SyncValue } from '../types'
import { LogText } from './ui'

const SYNC: Record<SyncValue, string> = {
  added: '已新增',
  updated: '已更新',
  unchanged_with_reason: '没改，给了理由',
  missing: '缺失',
}

const HEAD = { passed: '测试通过', failed: '测试没有通过', running: '正在跑测试…', pending: '等待执行' } as const

const BASELINE_BADGE: Record<BaselineLockReport['status'], { label: string; tone: 'good' | 'bad' | 'warn' | 'neutral' }> = {
  untouched: { label: '未触碰存量测试', tone: 'good' },
  passed: { label: '原基线回放通过', tone: 'good' },
  tampered: { label: '存量测试篡改告警', tone: 'bad' },
  inconclusive: { label: '回放超时未定', tone: 'warn' },
  skipped: { label: '已跳过', tone: 'neutral' },
}

const RED_GREEN_BADGE: Record<RedGreenReport['status'], { label: string; tone: 'good' | 'bad' | 'warn' | 'neutral' }> = {
  proven: { label: '有效测试（改前报错、改后通过）', tone: 'good' },
  tautological: { label: '疑似假测试（改代码前也能通过）', tone: 'bad' },
  inconclusive: { label: '复核超时', tone: 'warn' },
  skipped: { label: '无需复核', tone: 'neutral' },
}

export function VerifyTab({ run }: { run: Run }) {
  const v = run.verification
  const [pick, setPick] = useState<number | null>(null)
  const [showLockLog, setShowLockLog] = useState(false)
  if (!v) return <p className="rv-empty">改完代码后，puffin 会在这里跑测试。失败时把报错交回给自己修，最多修 {3} 轮。</p>
  const last = v.rounds.at(-1)
  const shown = pick ?? last?.n
  const round = v.rounds.find((r) => r.n === shown)
  const fixes = fixRounds(v)
  const sync = run.syncCheck
  const lock = v.test_lock
  const blind = v.blind_review
  const syncText = (value: SyncValue, reason?: string) => SYNC[value] + (reason ? `：${reason}` : '')
  const lockLog = lock?.baselineLock.outputTail || lock?.redGreen.outputTail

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
      {lock?.blocked && <p className="vf-block">{lock.reason ?? '防假测试检查未通过，已拦截推送，改动仅保留在本地。'}</p>}
      {blind?.blocked && <p className="vf-block">{blind.reason ?? '独立模型审查未通过，已拦截推送，改动仅保留在本地。'}</p>}

      {lock && lock.verdict !== 'off' && lock.verdict !== 'skipped' && (
        <section className="vf-lock" data-verdict={lock.verdict} aria-label="防假测试检查">
          <div className="vf-lock-head">
            <div className="vf-lock-title">
              <strong>防假测试检查</strong>
              <span className="vf-lock-mode">{lock.mode === 'strict' ? '拦截模式' : '提醒模式'}</span>
            </div>
            {lockLog && (
              <button type="button" className="rv-handoff-btn" onClick={() => setShowLockLog((s) => !s)}>
                {showLockLog ? '收起复核日志' : '查看复核日志'}
              </button>
            )}
          </div>
          <div className="vf-lock-grid">
            <div className="vf-lock-card">
              <div className="vf-lock-row">
                <span className="vf-lock-k">旧测试复跑</span>
                <span className="vf-lock-pill" data-tone={BASELINE_BADGE[lock.baselineLock.status].tone}>
                  {BASELINE_BADGE[lock.baselineLock.status].label}
                </span>
              </div>
              <p className="vf-lock-detail">
                {lock.baselineLock.detail ??
                  (lock.baselineLock.status === 'untouched'
                    ? '未改动原有测试文件。'
                    : '已用改动前的旧测试重新运行，确认原有断言未被改坏。')}
              </p>
              {lock.baselineLock.tamperedAssertions.length > 0 && (
                <ul className="vf-lock-list">
                  {lock.baselineLock.tamperedAssertions.slice(0, 4).map((item) => (
                    <li key={item}>
                      <code>{item}</code>
                    </li>
                  ))}
                </ul>
              )}
            </div>

            <div className="vf-lock-card">
              <div className="vf-lock-row">
                <span className="vf-lock-k">新测试有效性检查</span>
                <span className="vf-lock-pill" data-tone={RED_GREEN_BADGE[lock.redGreen.status].tone}>
                  {RED_GREEN_BADGE[lock.redGreen.status].label}
                </span>
              </div>
              <p className="vf-lock-detail">
                {lock.redGreen.detail ?? '验证新写的测试在改代码前会报错、改完后通过，排除无效假测试。'}
              </p>
              {lock.redGreen.failingOnBase && lock.redGreen.failingOnBase.length > 0 && (
                <p className="vf-lock-meta">
                  改前捕获失败：<code>{lock.redGreen.failingOnBase.slice(0, 3).join('、')}</code>
                </p>
              )}
            </div>
          </div>
          {showLockLog && lockLog && (
            <div className="vf-out">
              <LogText text={lockLog} />
            </div>
          )}
        </section>
      )}

      {blind && blind.status === 'completed' && (
        <section
          className="vf-lock"
          data-verdict={blind.verdict === 'approve' ? 'verified' : blind.verdict === 'reject' ? 'blocked' : 'warning'}
          aria-label="独立模型代码审查"
        >
          <div className="vf-lock-head">
            <div className="vf-lock-title">
              <strong>独立模型审查（{blind.model || '审查模型'}）</strong>
              <span
                className="vf-lock-pill"
                data-tone={blind.verdict === 'approve' ? 'good' : blind.verdict === 'reject' ? 'bad' : 'warn'}
              >
                {blind.verdict === 'approve' ? '审查通过' : blind.verdict === 'reject' ? '建议打回' : '有待确认问题'}
                {blind.score != null ? ` · ${blind.score}/100` : ''}
              </span>
            </div>
            <span className="vf-lock-mode">{blind.mode === 'strict' ? '拦截模式' : '提醒模式'}</span>
          </div>
          {blind.summary && <p className="vf-lock-detail">{blind.summary}</p>}
          {blind.findings.length > 0 && (
            <ul className="vf-lock-list">
              {blind.findings.map((item, idx) => (
                <li key={`${idx}-${item.title}`}>
                  <strong>[{item.severity}] {item.title}</strong>
                  {item.file ? <code> ({item.file}{item.line ? `:${item.line}` : ''})</code> : null}
                  ：{item.detail}
                </li>
              ))}
            </ul>
          )}
        </section>
      )}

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
