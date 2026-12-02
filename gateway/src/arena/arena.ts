import { BadRequestException, Injectable, NotFoundException, Optional } from '@nestjs/common'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { Models } from '../models/models.js'
import { Projects, validRef } from '../project/projects.js'
import type { Input } from '../run/model.js'
import type { TestLockMode } from '../run/phase-events.js'
import { Runner } from '../run/runner.js'
import { Runs } from '../run/runs.js'

export type ArenaSlot = 'A' | 'B'

export interface ArenaContestantRecord {
  slot: ArenaSlot
  label: string
  modelId?: string
  modelName?: string
  strategy?: string
  runId?: string
  error?: string
}

export interface ArenaRecord {
  id: string
  title: string
  repoId: string
  base?: string
  task: string
  approvalMode: Input['approvalMode']
  testLock?: TestLockMode
  createdAt: number
  winnerSlot?: ArenaSlot
  decidedAt?: number
  contestants: [ArenaContestantRecord, ArenaContestantRecord]
}

export interface ArenaContestantView extends ArenaContestantRecord {
  status?: string
  verifyStatus?: string
  testLockVerdict?: string
  blindVerdict?: string
  filesChanged: number
  additions: number
  deletions: number
  totalSteps: number
  totalTokens: number
  durationMs?: number
  branch?: string
  worktreePath?: string
  prNumber?: number
  prUrl?: string
  pendingApprovals: number
}

export interface ArenaView extends Omit<ArenaRecord, 'contestants'> {
  contestants: [ArenaContestantView, ArenaContestantView]
}

interface SlotInput {
  label?: string
  modelId?: string
  strategy?: string
}

function parseSlot(raw: unknown, fallbackLabel: string): SlotInput {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { label: fallbackLabel }
  const obj = raw as Record<string, unknown>
  const label = typeof obj.label === 'string' && obj.label.trim() ? obj.label.trim().slice(0, 60) : fallbackLabel
  const modelId = typeof obj.modelId === 'string' && obj.modelId.trim() ? obj.modelId.trim() : undefined
  if (modelId !== undefined && !/^[\w-]{1,64}$/.test(modelId)) throw new BadRequestException('赛马选手模型标识无效。')
  const strategy = typeof obj.strategy === 'string' && obj.strategy.trim() ? obj.strategy.trim().slice(0, 400) : undefined
  return { label, ...(modelId && { modelId }), ...(strategy && { strategy }) }
}

@Injectable()
export class ArenaService {
  private readonly storePath: string
  private items: ArenaRecord[] = []

  constructor(
    private readonly runner: Runner,
    private readonly projects: Projects,
    private readonly runs: Runs,
    @Optional() private readonly models?: Models,
  ) {
    this.storePath = join(this.runner.home, 'gateway', 'arenas.json')
    this.load()
  }

  private load() {
    if (!existsSync(this.storePath)) return
    try {
      const parsed = JSON.parse(readFileSync(this.storePath, 'utf8'))
      if (Array.isArray(parsed)) this.items = parsed as ArenaRecord[]
    } catch {
      this.items = []
    }
  }

  private save() {
    mkdirSync(dirname(this.storePath), { recursive: true })
    const tmp = `${this.storePath}.tmp`
    writeFileSync(tmp, JSON.stringify(this.items, null, 2), 'utf8')
    renameSync(tmp, this.storePath)
  }

  private hydrateContestant(rec: ArenaContestantRecord): ArenaContestantView {
    const base: ArenaContestantView = {
      ...rec,
      filesChanged: 0,
      additions: 0,
      deletions: 0,
      totalSteps: 0,
      totalTokens: 0,
      pendingApprovals: 0,
    }
    if (!rec.runId) return base
    const entry = this.runs.entries.get(rec.runId)
    if (!entry) return base
    const run = entry.run
    const files = (run.changes?.changed_files ?? []) as Array<{ additions?: number; deletions?: number }>
    const additions = files.reduce((n, f) => n + (typeof f.additions === 'number' ? f.additions : 0), 0)
    const deletions = files.reduce((n, f) => n + (typeof f.deletions === 'number' ? f.deletions : 0), 0)
    const totalSteps = run.phases.reduce((n, p) => n + p.steps, 0) || run.steps.length
    const totalTokens = run.phases.reduce((n, p) => n + p.tokens, 0)
    const endAt = run.finishedAt ?? (['queued', 'running', 'awaiting_approval'].includes(run.status) ? Date.now() : undefined)
    return {
      ...base,
      status: run.status,
      verifyStatus: run.verification?.status,
      testLockVerdict: run.verification?.test_lock?.verdict,
      blindVerdict: run.verification?.blind_review?.verdict,
      filesChanged: files.length,
      additions,
      deletions,
      totalSteps,
      totalTokens,
      ...(endAt && { durationMs: Math.max(0, endAt - run.createdAt) }),
      ...(run.changes?.branch && { branch: run.changes.branch }),
      ...(run.changes?.worktree_path && { worktreePath: run.changes.worktree_path }),
      ...(run.changes?.pr_number && { prNumber: run.changes.pr_number }),
      ...(run.changes?.pr_url && { prUrl: run.changes.pr_url }),
      pendingApprovals: run.approvals.filter((a) => a.status === 'pending').length,
    }
  }

  private enrich(record: ArenaRecord): ArenaView {
    return {
      ...record,
      contestants: [this.hydrateContestant(record.contestants[0]), this.hydrateContestant(record.contestants[1])],
    }
  }

  list(): ArenaView[] {
    return this.items.map((item) => this.enrich(item))
  }

  async create(body: unknown): Promise<ArenaView> {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('赛马参数格式无效。')
    }
    const raw = body as Record<string, unknown>
    const repoId = typeof raw.repoId === 'string' ? raw.repoId.trim() : ''
    if (!repoId) throw new BadRequestException('请选择目标仓库。')
    this.projects.require(repoId)

    const task = typeof raw.task === 'string' ? raw.task.trim() : ''
    if (!task || task.includes('\0') || task.length > 3500) {
      throw new BadRequestException('赛马任务描述必须为 1 至 3500 字。')
    }
    const base = typeof raw.base === 'string' && raw.base.trim() ? raw.base.trim() : undefined
    if (base !== undefined && !validRef(base)) throw new BadRequestException('基线分支无效。')

    const approvalMode = (raw.approvalMode ?? 'auto') as Input['approvalMode']
    if (!['ask', 'auto', 'never'].includes(approvalMode)) throw new BadRequestException('审批方式无效。')

    const testLock = raw.testLock as TestLockMode | undefined
    if (testLock !== undefined && !['audit', 'strict', 'off'].includes(testLock)) {
      throw new BadRequestException('测试锁策略无效。')
    }

    const slotA = parseSlot(raw.slotA, '方案 A')
    const slotB = parseSlot(raw.slotB, '方案 B')
    const catalog = this.models?.list().models ?? []
    const modelNameFor = (modelId?: string) => (modelId ? catalog.find((m) => m.id === modelId)?.name ?? modelId : '默认模型')

    const launchSlot = async (slot: ArenaSlot, spec: SlotInput): Promise<ArenaContestantRecord> => {
      const prompt = spec.strategy ? `${task}\n\n【实施策略约束】\n${spec.strategy}` : task
      const rec: ArenaContestantRecord = {
        slot,
        label: spec.label || `方案 ${slot}`,
        ...(spec.modelId && { modelId: spec.modelId }),
        modelName: modelNameFor(spec.modelId),
        ...(spec.strategy && { strategy: spec.strategy }),
      }
      try {
        const { id } = await this.runs.create({
          repoId,
          ...(base && { base }),
          task: prompt,
          approvalMode,
          publish: false, // Hold publication until human picks a winner in Arena.
          ...(spec.modelId && { modelId: spec.modelId }),
          ...(testLock && { testLock }),
        })
        rec.runId = id
      } catch (err) {
        rec.error = err instanceof Error ? err.message : String(err)
      }
      return rec
    }

    const [contestantA, contestantB] = await Promise.all([launchSlot('A', slotA), launchSlot('B', slotB)])
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim().slice(0, 80) : task.split(/\r?\n/, 1)[0].slice(0, 64)
    const record: ArenaRecord = {
      id: `arn_${randomUUID().slice(0, 8)}`,
      title,
      repoId,
      ...(base && { base }),
      task,
      approvalMode,
      ...(testLock && { testLock }),
      createdAt: Date.now(),
      contestants: [contestantA, contestantB],
    }
    this.items = [record, ...this.items].slice(0, 60)
    this.save()
    return this.enrich(record)
  }

  async selectWinner(id: string, body: unknown): Promise<ArenaView> {
    const record = this.items.find((item) => item.id === id)
    if (!record) throw new NotFoundException('找不到这场赛马记录。')
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw new BadRequestException('请求参数无效。')
    }
    const raw = body as Record<string, unknown>
    const winner = raw.winner as ArenaSlot
    if (winner !== 'A' && winner !== 'B') throw new BadRequestException('获胜方必须是 A 或 B。')
    const cancelOther = raw.cancelOther !== false

    record.winnerSlot = winner
    record.decidedAt = Date.now()

    if (cancelOther) {
      const loser = record.contestants.find((c) => c.slot !== winner)
      if (loser?.runId) {
        const entry = this.runs.entries.get(loser.runId)
        if (entry && ['queued', 'running', 'awaiting_approval'].includes(entry.run.status)) {
          await this.runs.cancel(loser.runId).catch(() => {})
        }
      }
    }
    this.save()
    return this.enrich(record)
  }
}
