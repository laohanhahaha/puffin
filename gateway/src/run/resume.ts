import { BadRequestException } from '@nestjs/common'
import { readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import type { PhaseId } from './phase-events.js'
import type { Entry } from './runs.js'

export interface ResumeLimits { maxRunSteps?: number; maxRunTokens?: number }
export interface Budget { steps: number; tokens: number; stepLimit: number; tokenLimit: number }
const caps = {maxRunSteps: 100000, maxRunTokens: 50000000}
export function limitsFrom(body: unknown): ResumeLimits {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new BadRequestException('请输入续跑参数。')
  for (const [key, value] of Object.entries(body)) {
    if (key !== 'maxRunSteps' && key !== 'maxRunTokens') throw new BadRequestException('续跑字段无效。')
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > caps[key]) {
      throw new BadRequestException(`${key} 必须是 1 到 ${caps[key]} 之间的整数。`)
    }
  }
  return body as ResumeLimits
}
export function checkBudget(budget: Budget, limits: ResumeLimits) {
  for (const [field, limitKey, usedKey] of [['maxRunSteps','stepLimit','steps'], ['maxRunTokens','tokenLimit','tokens']] as const) {
    const used = budget[usedKey]
    if ((limits[field] ?? budget[limitKey]) <= used) throw new BadRequestException(`${field} 至少需要 ${used+1}。`)
  }
}
export function refreshCheckpoint(home: string, entry: Entry) {
  const run = entry.run
  delete run.checkpoint
  delete run.resumeBudget
  if (!run.phased || !run.finishedAt || !/^[\w-]+$/.test(run.id) || !['failed','cancelled'].includes(run.status)) return
  let report
  try { report = JSON.parse(readFileSync(entry.reportPath, 'utf8')) } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return
  }
  if (report?.stop_reason === 'plan_rejected' || (run.status === 'failed' && report?.stop_reason !== 'run_budget_exhausted')) return
  const boundary = join(home, 'phase-runs', run.id, 'boundary.json')
  try {
    const saved = JSON.parse(readFileSync(boundary, 'utf8'))
    const phase = saved.state.phase_data.phases.find((item: {status:string}) => item.status !== 'done')?.id
    if (!['profile','plan','execute','verify'].includes(phase)) return
    if (run.status === 'failed') {
      const budget = report.budget
      if (!budget || !['stepLimit','steps','tokenLimit','tokens'].every(key => Number.isSafeInteger(budget[key]) && budget[key]>=0)) return
      run.resumeBudget = budget
    }
    run.checkpoint = {phase:phase as PhaseId, at:statSync(boundary).mtimeMs}
  } catch { return }
}
