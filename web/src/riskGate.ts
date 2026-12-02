import type { Run } from './types'

export type RiskSeverity = 'high' | 'medium' | 'info'
export type RiskCategory = 'security' | 'contract' | 'scope' | 'hygiene' | 'verify'

export interface RiskFinding {
  id: string
  severity: RiskSeverity
  category: RiskCategory
  title: string
  detail: string
  file?: string
  line?: number
  suggestion: string
}

export interface RiskReport {
  verdict: 'ready' | 'caution' | 'block'
  score: number
  counts: { high: number; medium: number; info: number }
  findings: RiskFinding[]
}

const SECRET_PATTERNS: Array<{ re: RegExp; label: string }> = [
  { re: /\b(?:ghp|ghu|gho|ghs)_[A-Za-z0-9]{20,}\b/, label: '疑似 GitHub Token' },
  { re: /\bsk-[A-Za-z0-9_-]{20,}\b/, label: '疑似模型 API Key' },
  { re: /\bAKIA[0-9A-Z]{16}\b/, label: '疑似 AWS Access Key' },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, label: '私钥明文片段' },
]

const SECURITY_SINKS: Array<{ re: RegExp; label: string; suggestion: string }> = [
  { re: /\beval\s*\(|new\s+Function\s*\(/, label: '动态代码执行（eval / Function）', suggestion: '改用确定性解析或白名单映射，避免任意代码执行风险。' },
  { re: /shell\s*[:=]\s*(?:true|True)\b/, label: '开启了 Shell 命令解释（shell=true）', suggestion: '使用参数数组配合 shell: false，避免命令注入。' },
  { re: /dangerouslySetInnerHTML|\.innerHTML\s*=/, label: '直接注入原始 HTML（XSS 风险）', suggestion: '使用受控文本节点或严格转义渲染，防止 XSS。' },
  { re: /rejectUnauthorized\s*:\s*false|verify\s*=\s*False\b/, label: '关闭了 TLS 证书校验', suggestion: '恢复默认 TLS 校验，切勿在业务代码中禁用证书验证。' },
]

const SENSITIVE_MANIFEST = /(?:^|\/)(?:package\.json|package-lock\.json|pyproject\.toml|requirements.*\.txt|Dockerfile|docker-compose\.ya?ml|\.github\/workflows\/.+)$/i

export function analyzePrRisk(run: Run): RiskReport {
  const findings: RiskFinding[] = []
  const files = run.changes?.changed_files ?? []
  const planned = new Set<string>()
  for (const st of run.plan?.subtasks ?? []) {
    for (const f of st.files) planned.add(f)
  }

  let seq = 0
  const push = (item: Omit<RiskFinding, 'id'>) => {
    findings.push({ id: `rf-${++seq}`, ...item })
  }

  // 1. 验证与同步门禁
  if (run.verification?.status === 'failed') {
    push({
      severity: 'high',
      category: 'verify',
      title: '自动化测试验证未通过',
      detail: `测试命令 \`${run.verification.test_command}\` 仍有失败用例，直接推送可能破坏主干构建。`,
      suggestion: '先修复所有失败测试并重新完成 verify 阶段。',
    })
  }
  if (run.verification?.suspicious) {
    push({
      severity: 'high',
      category: 'verify',
      title: '检测到可疑测试削弱信号',
      detail: run.verification.suspiciousReason || '测试数量减少或存在疑似绕过断言的改动。',
      suggestion: '人工复核被修改或删除的测试文件，确保没有通过删测试来换取通过。',
    })
  }
  const lock = run.verification?.test_lock
  if (lock?.baselineLock.status === 'tampered') {
    const failedNames = lock.baselineLock.failing?.slice(0, 3).join('、')
    push({
      severity: 'high',
      category: 'verify',
      title: '旧测试复跑失败（可能偷改了原有测试断言）',
      detail:
        lock.baselineLock.detail +
        (failedNames ? ` 失败用例：${failedNames}。` : ''),
      file: lock.baselineLock.touchedFiles[0],
      suggestion: '还原原有测试断言，改为修复业务代码本身让旧测试通过。',
    })
  } else if (lock && lock.baselineLock.tamperedAssertions.length > 0) {
    push({
      severity: 'medium',
      category: 'verify',
      title: `有 ${lock.baselineLock.tamperedAssertions.length} 处原有测试断言被删除或改写`,
      detail: `被改动的断言：${lock.baselineLock.tamperedAssertions.slice(0, 2).join('；')}`,
      file: lock.baselineLock.touchedFiles[0],
      suggestion: '确认断言修改确实符合新需求，而不是为了凑测试通过。',
    })
  }
  if (lock?.redGreen.status === 'tautological') {
    push({
      severity: lock.mode === 'strict' ? 'high' : 'medium',
      category: 'verify',
      title: '新增或修改的测试疑似「假测试」（改代码前也能通过）',
      detail: lock.redGreen.detail || '把业务代码还原到改动前，这些测试依然能通过，说明它们并没有真正测到这次改动。',
      file: files.find((f) => f.isTest)?.path,
      suggestion: '补充在改代码前会报错、改完后才通过的有效断言。',
    })
  }
  const blind = run.verification?.blind_review
  if (blind?.status === 'completed') {
    for (const item of blind.findings) {
      push({
        severity: item.severity,
        category: 'contract',
        title: `[独立审查 · ${blind.model || '审查模型'}] ${item.title}`,
        detail: item.detail,
        file: item.file,
        line: item.line,
        suggestion: item.suggestion,
      })
    }
  }
  if (run.syncCheck?.tests === 'missing') {
    push({
      severity: 'high',
      category: 'verify',
      title: '缺少配套测试更新',
      detail: run.syncCheck.testsReason || '核心代码有改动但未同步补充或更新单元测试。',
      suggestion: '针对核心修改路径补充单元测试与边界回归用例。',
    })
  }
  if (run.syncCheck?.docs === 'missing') {
    push({
      severity: 'info',
      category: 'verify',
      title: '建议同步更新项目文档',
      detail: run.syncCheck.docsReason || '接口或行为发生变化，建议检查 README / API 文档。',
      suggestion: '确认公开契约变更已在对应文档中体现。',
    })
  }

  // 2. 范围漂移与文件级契约检查
  const coreFiles = files.filter((f) => !f.isTest && !f.isDoc)
  const testFiles = files.filter((f) => f.isTest)
  const totalLines = files.reduce((n, f) => n + f.additions + f.deletions, 0)

  if (coreFiles.length > 0 && testFiles.length === 0 && run.syncCheck?.tests !== 'missing' && run.syncCheck?.tests !== 'unchanged_with_reason') {
    push({
      severity: 'medium',
      category: 'verify',
      title: '改动了源码但未触及任何测试文件',
      detail: `本次改动涉及 ${coreFiles.length} 个源码文件，未检测到测试文件变更。`,
      suggestion: '确认现有测试已覆盖该逻辑，或补充针对性单测。',
    })
  }
  if (totalLines > 400) {
    push({
      severity: 'medium',
      category: 'scope',
      title: `变更规模偏大（共 ${totalLines} 行）`,
      detail: '单次 PR 改动行数较多，人工评审遗漏边界问题的概率上升。',
      suggestion: '建议核对是否包含非必要重构，或按子模块拆分提交。',
    })
  }

  for (const file of files) {
    if (planned.size > 0 && !planned.has(file.path)) {
      push({
        severity: 'medium',
        category: 'scope',
        title: '计划外文件改动',
        detail: `文件 \`${file.path}\` 不在原计划清单中（+${file.additions} −${file.deletions}）。`,
        file: file.path,
        suggestion: '确认该改动是实现目标所必需的联动更新，而非误改。',
      })
    }
    if (file.status === 'D') {
      push({
        severity: 'medium',
        category: 'contract',
        title: '包含文件删除操作',
        detail: `删除了 \`${file.path}\`（−${file.deletions} 行），可能影响外部引用。`,
        file: file.path,
        suggestion: '全局搜索确认没有残留 import 或脚本依赖该文件。',
      })
    }
    if (SENSITIVE_MANIFEST.test(file.path)) {
      push({
        severity: 'medium',
        category: 'contract',
        title: '修改了构建、依赖或工作流清单',
        detail: `文件 \`${file.path}\` 会影响构建产物、依赖锁或 CI 流水线。`,
        file: file.path,
        suggestion: '重点审阅新增依赖许可、版本号与脚本权限边界。',
      })
    }

    // 3. 逐行安全与代码卫生扫描（仅扫描新增行）
    let debugCount = 0
    for (const hunk of file.hunks) {
      for (const line of hunk.lines) {
        if (line.kind !== '+') continue
        const text = line.text
        const lineNo = line.new

        for (const sec of SECRET_PATTERNS) {
          if (sec.re.test(text)) {
            push({
              severity: 'high',
              category: 'security',
              title: `发现${sec.label}`,
              detail: `文件 \`${file.path}\`${lineNo ? `:${lineNo}` : ''} 的新增行疑似包含敏感凭据。`,
              file: file.path,
              line: lineNo,
              suggestion: '立即移除硬编码凭据，改由环境变量或密钥管理注入。',
            })
          }
        }
        if (!file.isTest) {
          for (const sink of SECURITY_SINKS) {
            if (sink.re.test(text)) {
              push({
                severity: 'high',
                category: 'security',
                title: sink.label,
                detail: `在 \`${file.path}\`${lineNo ? `:${lineNo}` : ''} 引入了高风险调用。`,
                file: file.path,
                line: lineNo,
                suggestion: sink.suggestion,
              })
            }
          }
        }
        if (/\bdebugger\b|pdb\.set_trace\s*\(|\.only\s*\(|@ts-ignore|eslint-disable/.test(text)) {
          push({
            severity: 'medium',
            category: 'hygiene',
            title: '包含调试断点或检查豁免标记',
            detail: `\`${file.path}\`${lineNo ? `:${lineNo}` : ''} 出现调试断点、.only 或类型/lint 屏蔽注释。`,
            file: file.path,
            line: lineNo,
            suggestion: '移除临时调试代码，修复根因而不是屏蔽静态检查。',
          })
        } else if (!file.isTest && !file.isDoc && /\b(?:console\.log|print)\s*\(/.test(text)) {
          debugCount += 1
        }
        if (/\b(?:TODO|FIXME|HACK)\b/.test(text)) {
          push({
            severity: 'info',
            category: 'hygiene',
            title: '新增了待办标记（TODO / FIXME）',
            detail: `\`${file.path}\`${lineNo ? `:${lineNo}` : ''} 留有未完成注释。`,
            file: file.path,
            line: lineNo,
            suggestion: '确认是否需要本次一并收口，或关联到后续 Issue。',
          })
        }
      }
    }
    if (debugCount > 0) {
      push({
        severity: 'info',
        category: 'hygiene',
        title: `检测到 ${debugCount} 处标准输出日志`,
        detail: `非测试文件 \`${file.path}\` 中新增了 console.log / print 调用。`,
        file: file.path,
        suggestion: '确认是否为预期 CLI 输出，否则建议清理调试打印。',
      })
    }
  }

  const order: Record<RiskSeverity, number> = { high: 0, medium: 1, info: 2 }
  findings.sort((a, b) => order[a.severity] - order[b.severity])
  const counts = {
    high: findings.filter((f) => f.severity === 'high').length,
    medium: findings.filter((f) => f.severity === 'medium').length,
    info: findings.filter((f) => f.severity === 'info').length,
  }
  const score = Math.max(0, 100 - counts.high * 30 - counts.medium * 12 - counts.info * 4)
  const verdict: RiskReport['verdict'] = counts.high > 0 ? 'block' : counts.medium > 0 ? 'caution' : 'ready'
  return { verdict, score, counts, findings }
}

export function buildHardenPrompt(run: Run, findings: RiskFinding[]) {
  const actionable = findings.filter((f) => f.severity !== 'info')
  const list = (actionable.length > 0 ? actionable : findings).slice(0, 10)
  const lines = [`对会话 ${run.id} 的改动执行 PR 发布前加固自检修复，逐项处理以下风险点：`, '']
  list.forEach((f, idx) => {
    const loc = f.file ? `（\`${f.file}\`${f.line ? `:${f.line}` : ''}）` : ''
    lines.push(`${idx + 1}. [${f.severity.toUpperCase()}] ${f.title}${loc}：${f.detail}`)
    lines.push(`   建议：${f.suggestion}`)
  })
  lines.push('', '完成加固后重新运行测试与 lint，确认所有风险项清零。')
  return lines.join('\n')
}
