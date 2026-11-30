import { ago, STATUS_LABEL, shortSha } from '../format'
import { href, setWorkspace, useGateway, useNow, useWorkspace } from '../store'
import { RepoKnowledgeStudio } from './RepoKnowledgeStudio'
import { RepoRadar } from './RepoRadar'

// 仓库页：和对话共用外壳。标题一行，几组「名称 — 值」，最后是这个仓库的会话。
export function RepoView({ id }: { id: string }) {
  const { repos, runs } = useGateway()
  const activeRepo = useWorkspace()
  const now = useNow(30_000)
  const repo = repos.find((r) => r.id === id)
  if (!repo)
    return (
      <section className="t" aria-label="仓库">
        <div className="t-scroll">
          <div className="t-col">
            <p className="t-say">没有找到仓库 {id}。</p>
          </div>
        </div>
      </section>
    )
  const repoRuns = runs.filter((r) => !r.parentId && r.repoId === id)
  const p = repo.profile
  const ok = repo.allowlisted

  return (
    <section className="t" aria-label={`仓库 ${repo.id}`}>
      <div className="t-scroll">
        <div className="rp-col rp">
          <div className="rp-title">
            <h1>{repo.id}</h1>
            <button
              type="button"
              className="btn"
              onClick={() => setWorkspace(activeRepo === repo.id ? undefined : repo.id)}
            >
              {activeRepo === repo.id ? '取消工作空间筛选' : '设为当前工作空间'}
            </button>
            <a className="btn btn-primary" href={href({ view: 'new', repo: repo.id })}>
              对这个仓库发起任务
            </a>
          </div>
          <p className="rp-sub">
            {repo.host === 'local' ? <code>{repo.path}</code> : <a href={repo.provider==='gitlab'?`https://${repo.id}`:`https://github.com/${repo.id}`}  target="_blank" rel="noreferrer">
              在 {repo.provider==='gitlab'?'GitLab':'GitHub'} 打开
            </a>}
            ，{repo.source==='github_sync'?'账户同步，':''}{repo.permissions?.push===false?'只读，':''}{repo.defaultBranch} 分支 {shortSha(repo.baseSha)}，{ago(repo.fetchedAt, now)}拉取。{ok ? '' : '不在白名单内，Gateway 会拒绝对它发起的任务。'}
          </p>

          {repo.host !== 'local' && repo.provider !== 'gitlab' && <RepoRadar repoId={repo.id} compact />}

          <RepoKnowledgeStudio repoId={repo.id} />

          {repo.triggerStatus && <section className="rp-group" aria-label="事件触发">
            <h2>事件触发</h2>
            <dl className="rp-kv">
              <dt>状态</dt><dd>{repo.triggerStatus.enabled ? '已开启' : '已关闭'}</dd>
              <dt>标签</dt><dd>{repo.triggerStatus.label}</dd>
              {repo.triggerStatus.lastPoll && <><dt>最近轮询</dt><dd>{new Date(repo.triggerStatus.lastPoll).toLocaleString()}</dd></>}
              {repo.triggerStatus.lastRun && <><dt>最近运行</dt><dd>{repo.triggerStatus.lastRun}</dd></>}
              {repo.triggerStatus.error && <><dt>最近错误</dt><dd>{repo.triggerStatus.error}</dd></>}
            </dl>
          </section>}
          <section className="rp-group" aria-label="仓库画像">
            <h2>puffin 读到的结构</h2>
            {p ? <dl className="rp-kv">
              <dt>语言</dt>
              <dd>{p.languages.join('、')}</dd>
              <dt>包管理</dt>
              <dd>
                <code>{p.packageManager}</code>
              </dd>
              <dt>测试命令</dt>
              <dd>
                <code>{p.testCommand}</code>
                <span className="dim">{p.testCommandSource === 'configured' ? '来自 .puffin/project.json' : '按仓库内容推断，计划阶段会确认'}</span>
              </dd>
              <dt>文档</dt>
              <dd>
                {p.docs.map((d) => (
                  <code key={d}>{d}</code>
                ))}
              </dd>
              <dt>顶层目录</dt>
              <dd>
                <pre className="rp-tree">{p.tree.join('\n')}</pre>
              </dd>
            </dl> : <p className="rp-empty">还没有仓库画像：用四阶段模式运行一次后生成。</p>}
          </section>

          <section className="rp-group" aria-label="这个仓库的会话">
            <h2>会话</h2>
            {repoRuns.length === 0 ? (
              <p className="rp-empty">还没有会话。</p>
            ) : (
              <ul className="rp-runs">
                {repoRuns.map((r) => (
                  <li key={r.id}>
                    <a href={href({ view: 'run', id: r.id, tab: 'steps' })} data-status={r.status}>
                      <span className="rp-run-task">{r.task}</span>
                      <span className="rp-run-meta">
                        {STATUS_LABEL[r.status]}，{ago(r.createdAt, now)}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </section>
  )
}
