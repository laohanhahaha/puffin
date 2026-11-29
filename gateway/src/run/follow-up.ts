import { BadRequestException } from '@nestjs/common'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { Mode } from './model.js'

export interface FollowInput { approvalMode: Mode; publish: boolean; note?: string }
export interface Round { runId: string; round: number; status: string; head?: string; commentUrl?: string }

export function followInput(body: unknown): FollowInput {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(k => !['approvalMode','publish','note'].includes(k))) {
    throw new BadRequestException('评审回合字段无效。')
  }
  const input = body as FollowInput
  if (!['ask','never','auto'].includes(input.approvalMode) || typeof input.publish !== 'boolean') {
    throw new BadRequestException('请选择审批模式与发布选项。')
  }
  if (input.note !== undefined && (typeof input.note !== 'string' || input.note.includes('\0') || Array.from(input.note).length > 2000)) {
    throw new BadRequestException('补充说明最多 2000 字。')
  }
  return input
}

export function readRounds(home: string, id: string): Round[] {
  if (!/^[\w-]+$/.test(id)) return []
  const path = join(home, 'follow-ups', `${id}.json`)
  if (!existsSync(path) || realpathSync(path) !== path) return []
  const records: Round[] = JSON.parse(readFileSync(path,'utf8'))
  if (!Array.isArray(records)) return []
  return records.filter(r => r && /^[\w-]+$/.test(r.runId) && Number.isSafeInteger(r.round) && r.round > 0)
    .map(({runId,round,status,head,commentUrl}) => ({runId,round,status,head,commentUrl}))
}
