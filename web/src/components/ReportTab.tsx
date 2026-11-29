import { Waterfall } from './Waterfall'
import { diffStat, fixRounds } from '../format'
import type { Run } from '../types'
import { CopyButton, JsonCode } from './ui'

// 组装成与 Runner 写出的 report.json 同形的对象，方便对照。
function toReport(run: Run) {
  const c = run.changes
  return {
    run_id: run.id,
    ...(run.skills ? {skills:run.skills} : {}),
    status: run.status,
    task: run.task,
    sandbox: run.sandbox,
    approval_policy: run.approvalMode,
    publish: run.publish,
    ...(run.phased ? {profile:run.profile, phases:run.phases} : {}),
    plan: run.plan ?? null,
    verification: run.verification
      ? {
          test_command: run.verification.test_command,
          status: run.verification.status,
          ...(run.phased ? run.verification : {}),
          fix_rounds: fixRounds(run.verification),
          max_fix_rounds: run.verification.maxFixRounds,
          tests_before: run.verification.testsBefore,
          tests_after: run.verification.testsAfter ?? null,
          suspicious: run.verification.suspicious,
        }
      : null,
    sync_check: run.phased ? run.syncCheck ?? null : run.syncCheck ? { tests: run.syncCheck.tests, docs: run.syncCheck.docs } : null,
    change_summary: c
      ? {
          ...(c.provider?{provider:c.provider}:{}),
          base_sha: c.base_sha,
          head_sha: c.head_sha ?? null,
          branch: c.branch,
          worktree_path: c.worktree_path,
          changed_files: c.changed_files.map((f) => f.path),
          diff_stat: diffStat(c.changed_files),
          remote: c.remote ?? null,
          pr_url: c.pr_url ?? null,
          pr_number: c.pr_number ?? null,
          pushed_at: c.pushed_at ? new Date(c.pushed_at).toISOString() : null,
        }
      : null,
    approvals: run.approvals.map((a) => ({ category: a.category, status: a.status })),
    delivery: run.delivery ?? null,
  }
}

export function ReportTab({ run }: { run: Run }) {
  const report = toReport(run)
  return (
    <div className="rp">
      <div className="pr-bar">
        <p>
          Runner 写出的 <code>report.json</code>，位置是 worktree 下的 <code>.puffin/runs/&lt;run_id&gt;/</code>。令牌和密钥写出前已替换成 &lt;redacted&gt;。
        </p>
        <CopyButton text={JSON.stringify(report, null, 2)} label="复制 JSON" />
      </div>
      <Waterfall run={run} />
      <JsonCode value={report} />
    </div>
  )
}
