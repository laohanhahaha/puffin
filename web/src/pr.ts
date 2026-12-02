import { diffStat, shortSha, fixRounds } from './format'
import type { Run, SyncValue } from './types'

// PR 标题与正文。正文按 §9.4 第 5 步由 report.json 生成：任务原文、计划与完成情况、
// 测试命令与结果、同步检查结论、run_id。这里生成的 Markdown 就是将要发到 GitHub 的内容。

const SYNC_TEXT: Record<SyncValue, string> = {
  added: '已新增',
  updated: '已更新',
  unchanged_with_reason: '未改动',
  missing: '缺失',
}

const code = (s: string) => `\`${s}\``

export function prTitle(run: Run) {
  if (run.phased) return Array.from((run.prBody ?? run.task).split(/\r?\n/, 1)[0]).slice(0, 72).join('')
  return run.changes?.commit_message ?? run.plan?.goal ?? run.task
}

export function prMarkdown(run: Run): string {
  const L: string[] = []
  const { plan, verification: v, syncCheck: sync } = run
  const files = run.changes?.changed_files ?? []

  if (v?.status === 'failed') {
    const last = v.rounds.at(-1)
    L.push(`> **测试未通过**：${v.reason ?? `修复 ${fixRounds(v)} 轮后 ${last?.failing.map(code).join('、') ?? ''} 仍失败。`}`)
  }
  if (sync && (sync.tests === 'missing' || sync.docs === 'missing')) L.push('> **同步检查未通过**：见下方「同步检查」。')
  if (v?.suspicious) L.push('> **测试数量可疑**：测试变少或新增了 skip，请重点审阅。')
  L.push(`> 这是 puffin 生成的草稿 ${run.provider==='gitlab'?'MR':'PR'}，合并前请人工审阅。`, '')

  L.push('## 任务', '', run.task, '')

  if (plan) {
    L.push('## 计划与完成情况', '', `目标：${plan.goal}`, '')
    for (const s of plan.subtasks)
      L.push(`- [${s.status === 'done' ? 'x' : ' '}] **${s.id} ${s.title}**：${(s.changedFiles ?? s.files).map(code).join('、')}`)
    L.push('')
  }

  if (v && v.rounds.length > 0) {
    const fixes = fixRounds(v)
    const last = v.rounds.at(-1)!
    const verdict = v.status === 'passed' ? '通过' : v.status === 'failed' ? '未通过' : '进行中'
    L.push('## 验证', '')
    L.push(`- 测试命令：${code(v.test_command)}`)
    L.push(`- 结果：${verdict}，修复 ${fixes} 轮，最后一次${last.countsKnown === false ? '用例数未知' : ` ${last.passed} 通过、${last.failed} 失败`}`)
    const first = v.rounds[0]
    if (v.status === 'passed' && first.failed > 0) L.push(`- 首次运行失败、已修复：${first.failing.map(code).join('、')}`)
    if (v.baseline?.countsKnown === false || last.countsKnown === false) L.push('- 测试数量：无法比较基线与最终版本的用例数。')
    else L.push(`- 测试数量：从 ${v.testsBefore} 个变为 ${v.testsAfter ?? '…'} 个，${v.suspicious ? '可疑' : '没有删除或跳过测试'}`)
    if (v.test_lock && v.test_lock.verdict !== 'off' && v.test_lock.verdict !== 'skipped') {
      L.push(`- 基线测试锁：${code(v.test_lock.baselineLock.status)} — ${v.test_lock.baselineLock.detail ?? ''}`)
      L.push(`- 红→绿证明：${code(v.test_lock.redGreen.status)} — ${v.test_lock.redGreen.detail ?? ''}`)
    }
    if (v.blind_review && v.blind_review.status === 'completed') {
      L.push(`- 异构红军盲审（${code(v.blind_review.model || 'default')}）：${code(v.blind_review.verdict || 'caution')}（${v.blind_review.score ?? '-'}/100）— ${v.blind_review.summary ?? ''}`)
    }
    L.push('')
  }

  if (sync) {
    const docs = plan?.docs_to_update.length ? `（${plan.docs_to_update.map(code).join('、')}）` : ''
    L.push('## 同步检查', '')
    L.push(`- 测试：${SYNC_TEXT[sync.tests]}${sync.testsReason ? `。理由：${sync.testsReason}` : ''}`)
    L.push(`- 文档：${SYNC_TEXT[sync.docs]}${sync.docs === 'updated' ? docs : ''}${sync.docsReason ? `。理由：${sync.docsReason}` : ''}`)
    L.push('')
  }

  if (files.length > 0) {
    const st = diffStat(files)
    L.push('## 改动', '', `${st.files} 个文件，+${st.add} −${st.del}`, '')
    for (const f of files) L.push(`- ${code(f.path)}：+${f.additions} −${f.deletions}`)
    L.push('')
  }

  L.push('---', '', `run_id ${code(run.id)}，基线 ${code(`${run.base}@${shortSha(run.baseSha)}`)}。完整记录见 ${code(`.puffin/runs/${run.id}/report.json`)}。`)
  return L.join('\n')
}
