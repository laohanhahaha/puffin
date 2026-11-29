import { readFileSync } from 'node:fs'
import { TraceTail } from '../events/trace.js'
import type { Entry } from '../run/runs.js'
import { measure, type Evidence, type Metrics } from './metrics.js'

/** Runner artifacts are immutable after finish. A resumed entry drops the cached projection. */
export class RunMetrics {
  private cache = new WeakMap<Entry, Metrics>()

  update(entry:Entry) {
    if (entry.run.finishedAt === undefined) this.cache.delete(entry)
    else this.get(entry)
  }

  get(entry:Entry) {
    const cached = this.cache.get(entry)
    if (cached && entry.run.finishedAt !== undefined) return cached
    this.cache.delete(entry)
    const evidence:Evidence = {}
    if (entry.run.finishedAt === undefined) return measure(entry.run)
    if (entry.tracePath) new TraceTail(entry.tracePath).read(event => {
      if (event.event === 'run_finished') {
        evidence.stopReason = event.stop_reason
        if (typeof event.run_duration_ms === 'number') evidence.durationMs = (evidence.durationMs ?? 0) + event.run_duration_ms
      }
      if (event.event === 'publish_failed') evidence.publishFailed = true
      if (event.event === 'model_parsed') {
        const usage = event.completion_metadata
        const amount = usage?.total_tokens ?? ((usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0))
        if (Number.isFinite(amount)) evidence.tokens = (evidence.tokens ?? 0) + amount
      }
    }, true)
    if (entry.reportPath) {
      try {
        const report = JSON.parse(readFileSync(entry.reportPath,'utf8'))
        if (report.run_id === entry.run.id) {
          evidence.stopReason = report.stop_reason
          evidence.steps = report.budget?.steps ?? report.tool_steps
          evidence.tokens = report.budget?.tokens ?? evidence.tokens
        }
      } catch (error) {
        if (!(error instanceof SyntaxError) && (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
    }
    const value = measure(entry.run,evidence)
    this.cache.set(entry,value)
    return value
  }
}
