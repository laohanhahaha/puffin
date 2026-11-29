import type { Models } from './models/models.js'
import type { Projects } from './project/projects.js'
import type { Runs } from './run/runs.js'

export function snapshot(projects: Projects, runs: Runs) {
  const notice = process.env.PUFFIN_DEMO_NOTICE?.trim()
  return { repos: projects.repos(), runs: runs.all(), allowlist: projects.allowlist, ...(notice && { notice }) }
}

const MODEL_ENV: Record<string, string[]> = {
  deepseek: ['PUFFIN_DEEPSEEK_MODEL', 'DEEPSEEK_MODEL'],
  openai: ['PUFFIN_OPENAI_MODEL', 'OPENAI_MODEL'],
  anthropic: ['PUFFIN_ANTHROPIC_MODEL', 'ANTHROPIC_MODEL'],
  ollama: ['PUFFIN_OLLAMA_MODEL', 'OLLAMA_MODEL'],
}

export function runtimeSettings(projects: Projects, models?: Models) {
  const requireSandbox = process.env.PUFFIN_REQUIRE_SANDBOX === '1'
  const persistAuth = requireSandbox || process.env.PUFFIN_PERSIST_GITHUB_AUTH === '1'
  const active = models?.defaultPublic()
  const provider = active?.provider ?? (process.env.PUFFIN_PROVIDER?.trim() || 'deepseek').toLowerCase()
  const modelKeys = MODEL_ENV[provider] ?? []
  const model = active?.model ?? modelKeys.map((k) => process.env[k]?.trim()).find(Boolean)
  const repos = projects.repos()
  const notice = process.env.PUFFIN_DEMO_NOTICE?.trim()
  return {
    requireSandbox,
    sessionPersistence: persistAuth ? ('disk' as const) : ('memory' as const),
    sessionPersistenceMode: requireSandbox ? ('sandbox' as const) : persistAuth ? ('host_opt_in' as const) : ('memory' as const),
    provider,
    ...(model && { model }),
    ...(active && { modelName: active.name, baseUrl: active.baseUrl }),
    modelCount: models?.list().models.length ?? 0,
    allowlist: projects.allowlist,
    githubConfigured: Boolean(process.env.PUFFIN_GITHUB_CLIENT_ID?.trim()),
    gitlabConfigured: Boolean(process.env.PUFFIN_GITLAB_TOKEN?.trim()),
    repoSummary: {
      total: repos.length,
      local: repos.filter((r) => r.host === 'local').length,
      github: repos.filter((r) => r.host !== 'local' && !('provider' in r && r.provider === 'gitlab')).length,
      gitlab: repos.filter((r) => 'provider' in r && r.provider === 'gitlab').length,
      synced: repos.filter((r) => r.source === 'github_sync').length,
    },
    ...(notice && { notice }),
  }
}
