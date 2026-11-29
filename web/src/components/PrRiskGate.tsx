import { useState } from 'react'
import { analyzePrRisk, buildHardenPrompt, type RiskCategory, type RiskSeverity } from '../riskGate'
import { go, href, setPendingDraft, setWorkspace } from '../store'
import type { Run } from '../types'

const VERDICT_LABEL = {
  ready: '门禁通过 · 可放心发布',
  caution: '存在关注项 · 建议复核',
  block: '发现高风险 · 建议先加固',
} as const

const CAT_LABEL: Record<RiskCategory, string> = {
  security: '安全',
  contract: '契约',
  scope: '范围',
  hygiene: '卫生',
  verify: '验证',
}

const SEV_LABEL: Record<RiskSeverity, string> = {
  high: '高风险',
  medium: '需关注',
  info: '提示',
}

export function PrRiskGate({ run }: { run: Run }) {
  const [expanded, setExpanded] = useState(true)
  const report = analyzePrRisk(run)
  const hasActionable = report.counts.high > 0 || report.counts.medium > 0

  const sendHardenTask = () => {
    setWorkspace(run.repoId)
    setPendingDraft({
      repoId: run.repoId,
      base: run.changes?.branch || run.base,
      task: buildHardenPrompt(run, report.findings),
      issueNumber: run.issueNumber,
      sourceLabel: `PR 风险门禁加固 · ${report.counts.high} 高 / ${report.counts.medium} 中`,
    })
    go({ view: 'new', repo: run.repoId })
  }

  return (
    <section className="rg-card" data-verdict={report.verdict} aria-label="PR 发布前风险门禁">
      <header className="rg-head">
        <div className="rg-title-wrap">
          <div className="rg-title-row">
            <strong>发布前多视角风险门禁</strong>
            <span className="rg-verdict" data-verdict={report.verdict}>
              {VERDICT_LABEL[report.verdict]}
            </span>
          </div>
          <small>
            健康分 <code>{report.score}/100</code> · 高风险 {report.counts.high} · 需关注 {report.counts.medium} · 提示 {report.counts.info}
          </small>
        </div>
        <div className="rg-actions">
          {hasActionable && (
            <button type="button" className="btn btn-primary" onClick={sendHardenTask}>
              生成加固返工任务
            </button>
          )}
          {report.findings.length > 0 && (
            <button type="button" className="btn" onClick={() => setExpanded((v) => !v)}>
              {expanded ? '收起清单' : `展开 ${report.findings.length} 项`}
            </button>
          )}
        </div>
      </header>

      {report.findings.length === 0 ? (
        <p className="rg-clean">已完成安全凭据、高危调用、变更契约、计划范围、代码卫生与测试同步 6 维扫描，未发现风险项。</p>
      ) : (
        expanded && (
          <ul className="rg-list" aria-label="风险检查清单">
            {report.findings.map((f) => (
              <li key={f.id} className="rg-item" data-sev={f.severity}>
                <div className="rg-item-top">
                  <span className="rg-sev" data-sev={f.severity}>
                    {SEV_LABEL[f.severity]}
                  </span>
                  <span className="rg-cat">{CAT_LABEL[f.category]}</span>
                  <strong>{f.title}</strong>
                  {f.file && (
                    <a className="rg-file-link" href={href({ view: 'run', id: run.id, tab: 'diff' })}>
                      <code>
                        {f.file}
                        {f.line ? `:${f.line}` : ''}
                      </code>
                    </a>
                  )}
                </div>
                <p className="rg-detail">{f.detail}</p>
                <p className="rg-suggest">建议：{f.suggestion}</p>
              </li>
            ))}
          </ul>
        )
      )}
    </section>
  )
}
