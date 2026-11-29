import type { Repo } from '../types'

const MIN = 60_000
const now = Date.now()

// 演示用的虚构仓库，不对应任何真实 GitHub 项目。
export const seedRepos: Repo[] = [
  {
    id: 'lumen-labs/ledger-api',
    host: 'github.com',
    owner: 'lumen-labs',
    name: 'ledger-api',
    defaultBranch: 'main',
    baseSha: '8c41e2fa93b0d7c1e55a0f62b7d9a3c4e1f08b27',
    allowlisted: true,
    fetchedAt: now - 4 * MIN,
    profile: {
      languages: ['Python 3.12'],
      packageManager: 'uv（pyproject.toml）',
      testCommand: 'pytest -q',
      testCommandSource: 'configured',
      docs: ['README.md', 'docs/api.md', 'CHANGELOG.md'],
      tree: ['app/', 'app/routes/', 'app/services/', 'migrations/', 'tests/', 'docs/', 'pyproject.toml'],
    },
  },
  {
    id: 'lumen-labs/console-web',
    host: 'github.com',
    owner: 'lumen-labs',
    name: 'console-web',
    defaultBranch: 'main',
    baseSha: '3fe0a91c27d84b6650e1d2a9b8c3f47e5d06a1b9',
    allowlisted: true,
    fetchedAt: now - 52 * MIN,
    profile: {
      languages: ['TypeScript', 'React'],
      packageManager: 'pnpm（package.json）',
      testCommand: 'pnpm test --run',
      testCommandSource: 'inferred',
      docs: ['README.md', 'docs/'],
      tree: ['src/', 'src/components/', 'src/routes/', 'public/', 'docs/', 'package.json'],
    },
  },
  {
    id: 'lumen-labs/edge-proxy',
    host: 'github.com',
    owner: 'lumen-labs',
    name: 'edge-proxy',
    defaultBranch: 'develop',
    baseSha: 'b7d2c90e41a35f8e6c0d19ab27f4e8c3a5d61f02',
    allowlisted: true,
    fetchedAt: now - 6 * 60 * MIN,
    profile: {
      languages: ['Go 1.23'],
      packageManager: 'go modules（go.mod）',
      testCommand: 'go test ./...',
      testCommandSource: 'inferred',
      docs: ['README.md', 'CHANGELOG.md'],
      tree: ['cmd/', 'internal/', 'internal/ratelimit/', 'pkg/', 'go.mod'],
    },
  },
]

export const ALLOWLIST = ['lumen-labs/*']
