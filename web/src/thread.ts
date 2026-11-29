import type { Approval, ChangedFile, PhaseId, Repo, Run, Step, SyncValue } from './types'
import { fixRounds } from './format'

// 对话线程是 run 的投影：run 每更新一次，线程从头重新推导，不另存状态。
// 消息只用自然语言概括发生了什么；原始步骤收进折叠的「活动」里。
export type Msg =
  | { id: string; kind: 'user'; text: string }
  | { id: string; kind: 'say'; text: string; tone?: 'good' | 'bad' }
  | { id: string; kind: 'activity'; phase: PhaseId; title: string; steps: Step[]; live: boolean }
  | { id: string; kind: 'changes'; files: ChangedFile[] }
  | { id: string; kind: 'approval'; approval: Approval }
  | { id: string; kind: 'result' }
  | { id: string; kind: 'working' }

const TITLE: Record<PhaseId, string> = { profile: '读取仓库', plan: '阅读代码，制定计划', execute: '修改代码', verify: '测试与交付' }
const WAIT = '等待审批'

const part = (v: SyncValue, noun: string) =>
  v === 'added' ? `新增了${noun}` : v === 'updated' ? `更新了${noun}` : v === 'unchanged_with_reason' ? `没有改${noun}（已说明理由）` : `缺少${noun}`

export function buildThread(run: Run, repo?: Repo): Msg[] {
  const out: Msg[] = [{ id: 'user', kind: 'user', text: run.task }]
  const phase = (id: PhaseId) => run.phases.find((p) => p.id === id)!
  const started = (id: PhaseId) => !['pending', 'skipped'].includes(phase(id).status)

  const activity = (id: PhaseId) => {
    const steps = run.steps.filter((s) => s.phase === id && !s.title.startsWith(WAIT))
    if (steps.length) out.push({ id: `act-${id}`, kind: 'activity', phase: id, title: TITLE[id], steps, live: phase(id).status === 'running' && run.status === 'running' })
  }
  const approvals = (category: Approval['category']) => {
    for (const a of run.approvals) if (a.category === category) out.push({ id: a.id, kind: 'approval', approval: a })
  }

  if (started('profile')) {
    const p = run.profile ?? repo?.profile
    const text = p
      ? `我先读了 ${run.repoId} 的结构：${p.languages.join('、')}，测试命令是 ${p.testCommand}${p.testCommandSource === 'inferred' ? '（按仓库内容推断，计划阶段会确认）' : ''}。`
      : '我先读了仓库结构。'
    out.push({ id: 'say-profile', kind: 'say', text })
    activity('profile')
  }

  if (started('plan')) {
    activity('plan')
    if (run.plan) {
      const docs = run.plan.docs_to_update
      out.push({
        id: 'say-plan',
        kind: 'say',
        text: `我把任务拆成 ${run.plan.subtasks.length} 个子任务。${docs.length ? `这次会动到公开接口，所以还要更新 ${docs.join('、')}。` : '不涉及公开接口，不需要改文档。'}`,
      })
      // 计划详情直接在审批卡里展示，不单独输出 plan 卡片
    }
    approvals('plan')
  }

  if (started('execute')) {
    activity('execute')
    approvals('tool')
    const files = run.changes?.changed_files ?? []
    if (files.length) out.push({ id: 'changes', kind: 'changes', files })
  }

  if (started('verify')) {
    activity('verify')
    const v = run.verification
    if (v && v.rounds.length) {
      const first = v.rounds[0]
      const last = v.rounds[v.rounds.length - 1]
      const fixes = fixRounds(v)
      if (v.status === 'passed')
        out.push({
          id: 'say-verify',
          kind: 'say',
          tone: 'good',
          text: last.countsKnown === false ? `测试命令已通过，修复 ${fixes} 轮；用例数未知。` : fixes === 0 ? `测试一次通过，共 ${last.passed} 个用例。` : `第一次运行有 ${first.failed} 个用例失败，我修了 ${fixes} 轮，现在 ${last.passed} 个全部通过。`,
        })
      else if (v.status === 'failed')
        out.push({ id: 'say-verify', kind: 'say', tone: 'bad', text: v.reason ?? `修了 ${fixes} 轮，${last.failing.join('、')} 仍然失败，我先停在这里，不发布。` })
      if (run.phased && v.suspicious) out.push({id:'verify-warning',kind:'say',tone:'bad',text:`测试变更可疑：${v.suspiciousReason}`})
    }
    const s = run.syncCheck
    if (s) {
      const bad = s.tests === 'missing' || s.docs === 'missing'
      out.push({
        id: 'say-sync',
        kind: 'say',
        tone: bad ? 'bad' : 'good',
        text: `${part(s.tests, '测试')}，${part(s.docs, '文档')}。${bad ? '同步检查没通过，只做本地提交，不会推送。' : ''}`,
      })
    }
    approvals('publish')
  }

  if (run.finalAnswer) out.push({ id: 'final', kind: 'say', text: run.finalAnswer })

  const live = run.status === 'running' || run.status === 'queued'
  // 计划被拒/超时：没有任何文件改动，不显示结果卡，审批行本身已经说清楚了。
  const planRejected = run.approvals.some((a) => a.category === 'plan' && (a.status === 'rejected' || a.status === 'timed_out'))
  if (run.status === 'delivered_local' && !run.changes?.head_sha && run.delivery?.reason)
    out.push({ id: 'delivery', kind: 'say', text: run.delivery.reason })
  else if (!planRejected && ['delivered', 'delivered_local', 'cancelled', 'failed'].includes(run.status))
    out.push({ id: 'result', kind: 'result' })
  else if (live) out.push({ id: 'working', kind: 'working' })
  return out
}
