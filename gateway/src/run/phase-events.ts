import type { Run } from './model.js'

export type PhaseId = 'profile' | 'plan' | 'execute' | 'verify'
export interface PhaseState {
  id: string; status: string; startedAt?: number; finishedAt?: number
  steps: number; stepLimit: number; tokens: number; tokenLimit: number
}
export interface Profile {
  languages: string[]; packageManager: string; testCommand: string
  testCommandSource: 'configured' | 'inferred'; docs: string[]; tree: string[]
}
export interface Plan {
  goal: string; test_command: string; docs_to_update: string[]
  subtasks: {kind?:string; depends_on?:string[]; id: string; title: string; files: string[]; acceptance: string; status: string; changedFiles?: string[]}[]
}
export interface Round {
  n: number; exitCode: number; durationMs: number; passed: number; failed: number
  failing: string[]; outputTail: string; purpose?: string; countsKnown?: boolean
}
export type TestLockMode = 'audit' | 'strict' | 'off'
export interface BaselineLockReport {
  status: string; touchedFiles: string[]; tamperedAssertions: string[]
  exitCode?: number; durationMs?: number; failing?: string[]; outputTail?: string; detail?: string
}
export interface RedGreenReport {
  status: string; source?: string; timedOut?: boolean
  exitCode?: number; durationMs?: number; failingOnBase?: string[]; outputTail?: string; detail?: string
}
export interface TestLockReport {
  mode: TestLockMode; verdict: string; blocked: boolean; violations?: string[]; reason?: string
  baselineLock: BaselineLockReport; redGreen: RedGreenReport
}
export interface BlindReviewFinding {
  severity: 'high' | 'medium' | 'info'; title: string; detail: string; suggestion: string
  file?: string; line?: number
}
export interface BlindReviewReport {
  mode: TestLockMode; status: string; verdict?: 'approve' | 'caution' | 'reject'; score?: number
  provider?: string; model?: string; durationMs?: number; tokens?: number; blocked: boolean
  summary?: string; reason?: string; error?: string; findings: BlindReviewFinding[]
}
export interface Verification {
  test_command: string; status: string; maxFixRounds: number; rounds: Round[]
  testsBefore: number; testsAfter?: number; suspicious: boolean; suspiciousReason?: string; reason?: string
  test_lock?: TestLockReport
  blind_review?: BlindReviewReport
}
export interface Sync { tests: string; docs: string; rounds: number; testsReason?: string; docsReason?: string }
export interface PhaseReport { phases?: PhaseState[]; plan?: Plan; profile?: Profile; verification?: Verification; sync_check?: Sync }
export interface PhaseEvent extends Partial<PhaseState>, Partial<Round> {
  event: string; phase?: PhaseId; profile?: Profile; plan?: Plan; verification?: Verification
  subtask_id?: string; changed_files?: string[]; test_command?: string; testsBefore?: number; maxFixRounds?: number
  tests?: string; docs?: string; testsReason?: string; docsReason?: string; rounds?: number
  mode?: TestLockMode; verdict?: string; blocked?: boolean; baselineStatus?: string; redGreenStatus?: string; violations?: string[]
  score?: number; model?: string; findingCount?: number; summary?: string
}

export function applyPhase(run: Run, event: PhaseEvent): boolean {
  switch (event.event) {
    case 'phase_started':
    case 'phase_finished': {
      const phase = run.phases.find(p => p.id === event.phase)
      if (!phase) return false
      for (const key of ['startedAt', 'finishedAt', 'steps', 'stepLimit', 'tokens', 'tokenLimit'] as const) {
        if (event[key] !== undefined) phase[key] = event[key]
      }
      if (event.status) phase.status = event.status
      return true
    }
    case 'profile_ready':
      run.profile = event.profile
      return true
    case 'plan_ready':
      run.plan = event.plan
      return true
    case 'subtask_started':
    case 'subtask_finished': {
      const subtask = run.plan?.subtasks.find(s => s.id === event.subtask_id)
      if (!subtask) return false
      subtask.status = event.event === 'subtask_started' ? 'running' : (event.status ?? 'done')
      if (event.changed_files) subtask.changedFiles = event.changed_files
      return true
    }
    case 'verify_round': {
      if (event.n === undefined || event.exitCode === undefined) return false
      const verification = run.verification ??= {
        test_command: event.test_command ?? run.plan?.test_command ?? '', status: 'running',
        maxFixRounds: event.maxFixRounds ?? 3, testsBefore: event.testsBefore ?? 0, suspicious: false, rounds: [],
      }
      verification.rounds[event.n] = {
        n: event.n, exitCode: event.exitCode, passed: event.passed ?? 0, failed: event.failed ?? 0,
        failing: event.failing ?? [], outputTail: event.outputTail ?? '', durationMs: event.durationMs ?? 0,
        purpose: event.purpose, countsKnown: event.countsKnown,
      }
      return true
    }
    case 'verification_finished':
      run.verification = event.verification
      return true
    case 'sync_check':
      if (!event.tests || !event.docs) return false
      run.syncCheck = {tests: event.tests, docs: event.docs, rounds: event.rounds ?? 0,
        testsReason: event.testsReason, docsReason: event.docsReason}
      return true
    default:
      return false
  }
}
