import { useEffect, useState } from 'react'
import type { Definition, Instance } from '../../../gateway/src/workflows/contract'
import { ago } from '../format'
import { demoWorkflow, mockDecision, mockFlows, mockStart } from '../mock/workflows'
import { go, realMode, useGateway, useNow } from '../store'
import '../styles/metrics.css'

interface Catalog {
  definitions: Definition[]
  errors: { file: string; message: string }[]
}

async function request<T>(path: string, body?: object): Promise<T> {
  const response = await fetch(
    `/api/${path}`,
    body ? { method: 'POST', headers: { 'X-Puffin-Client': 'web', 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : { cache: 'no-store' },
  )
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || result.message || `请求失败（${response.status}）`)
  return result
}

const LABELS: Record<string, string> = {
  running: '运行中',
  waiting_approval: '等待审批',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  approved: '已批准',
  rejected: '已拒绝',
  pending: '待执行',
  starting: '启动中',
}

function toneOf(status: string): 'good' | 'warn' | 'bad' | 'active' | 'neutral' {
  if (status === 'succeeded' || status === 'approved') return 'good'
  if (status === 'waiting_approval') return 'warn'
  if (status === 'failed' || status === 'rejected') return 'bad'
  if (status === 'running' || status === 'starting') return 'active'
  return 'neutral'
}

export function WorkflowPage({ id }: { id?: string }) {
  const { repos, connected } = useGateway()
  const now = useNow(30_000)
  const [catalog, setCatalog] = useState<Catalog>({ definitions: realMode ? [] : [demoWorkflow], errors: [] })
  const [instances, setInstances] = useState<Instance[]>(realMode ? [] : mockFlows)
  const [name, setName] = useState('')
  const [repo, setRepo] = useState('')
  const [inputs, setInputs] = useState<Record<string, string>>({})
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const def = catalog.definitions.find((d) => d.name === name) ?? catalog.definitions[0]
  const allowlistedRepos = repos.filter((r) => r.allowlisted)
  const repoId = repo || allowlistedRepos[0]?.id || ''
  const instance = instances.find((i) => i.id === id)

  useEffect(() => {
    if (!realMode) return
    let live = true
    let revision = 0
    const refresh = async () => {
      const current = ++revision
      try {
        const [defs, rows] = await Promise.all([request<Catalog>('workflows'), request<Instance[]>('workflow-instances')])
        if (live && current === revision) {
          setCatalog(defs)
          setInstances(rows)
          setError('')
        }
      } catch (e) {
        if (live && current === revision) setError(e instanceof Error ? e.message : String(e))
      }
    }
    void refresh()
    window.addEventListener('puffin-workflow', refresh)
    return () => {
      live = false
      window.removeEventListener('puffin-workflow', refresh)
    }
  }, [connected])

  const submit = async (action: 'start' | 'approve' | 'reject' | 'cancel') => {
    setBusy(true)
    setError('')
    try {
      let result: Instance
      if (action === 'start') {
        if (!def) return
        const body = { repo: repoId, inputs: Object.fromEntries(Object.keys(def.inputs).map((k) => [k, inputs[k] ?? ''])) }
        result = realMode ? await request(`workflows/${def.name}/instances`, body) : mockStart(repoId, body.inputs)
      } else {
        if (!instance) return
        const prefix = `workflow-instances/${instance.id}`
        result = realMode
          ? action === 'cancel'
            ? await request(`${prefix}/cancel`, {})
            : await request(`${prefix}/nodes/${instance.nodes[instance.currentNode].id}/decision`, { decision: action })
          : mockDecision(instance, action)
      }
      setInstances((previous) => [result, ...previous.filter((i) => i.id !== result.id)])
      go({ view: 'workflows', id: result.id })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setBusy(false)
    }
  }

  return (
    <main className="ob-shell" aria-label="流程编排">
      <div className="ob-wrap">
        <header className="ob-head">
          <div className="ob-title">
            <div className="ob-title-row">
              <h1>流程编排</h1>
              {!realMode && <span className="ob-pill">演示数据</span>}
            </div>
            <p>将多个 Agent 运行与人工审批门禁串联为可审计、可恢复的确定性工程流水线。</p>
          </div>
          {id && (
            <a className="btn" href="#/workflows">
              返回全部流程
            </a>
          )}
        </header>

        {error && (
          <p className="wf-alert" role="alert">
            {error}
          </p>
        )}

        {id ? (
          instance ? (
            <section className="ob-card wf-detail" aria-label={`流程实例 ${instance.workflow}`}>
              <div className="wf-detail-head">
                <div>
                  <h2>{instance.workflow}</h2>
                  <p className="ob-muted">
                    <code>{instance.repo}</code> · 创建于 {ago(instance.createdAt, now)}
                    {instance.finishedAt ? ` · 完成于 ${ago(instance.finishedAt, now)}` : ''}
                  </p>
                </div>
                <div className="wf-detail-actions">
                  <span className="wf-status" data-tone={toneOf(instance.status)}>
                    {LABELS[instance.status] ?? instance.status}
                  </span>
                  {!instance.finishedAt && (
                    <button type="button" className="btn" disabled={busy} onClick={() => void submit('cancel')}>
                      取消流程
                    </button>
                  )}
                </div>
              </div>

              <ol className="wf-pipeline" aria-label="流水线节点拓扑">
                {instance.nodes.map((node, index) => {
                  const isCurrent = !instance.finishedAt && instance.currentNode === index
                  const waitingHere = instance.status === 'waiting_approval' && instance.currentNode === index
                  const tone = toneOf(node.status)
                  return (
                    <li key={node.id} className="wf-node" data-tone={tone} data-current={isCurrent || undefined}>
                      <div className="wf-node-spine" aria-hidden>
                        <span className="wf-node-dot">{index + 1}</span>
                        {index < instance.nodes.length - 1 && <span className="wf-node-line" />}
                      </div>
                      <div className="wf-node-card">
                        <div className="wf-node-top">
                          <div className="wf-node-id">
                            <strong>{node.id}</strong>
                            <span className="wf-kind">{node.type === 'approval' ? '人工审批门禁' : 'Agent 运行节点'}</span>
                          </div>
                          <span className="wf-status" data-tone={tone}>
                            {LABELS[node.status] ?? node.status}
                          </span>
                        </div>
                        {node.title && <p className="wf-node-desc">{node.title}</p>}
                        {node.runId && (
                          <p className="wf-node-link">
                            关联会话：<a href={`#/run/${node.runId}/steps`}><code>{node.runId}</code> →</a>
                          </p>
                        )}
                        {waitingHere && (
                          <div className="wf-gate-actions">
                            <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void submit('approve')}>
                              批准并继续下一步
                            </button>
                            <button type="button" className="btn" disabled={busy} onClick={() => void submit('reject')}>
                              拒绝并终止流程
                            </button>
                          </div>
                        )}
                      </div>
                    </li>
                  )
                })}
              </ol>

              {instance.reason && <p className="wf-reason">{instance.reason}</p>}
            </section>
          ) : (
            <div className="ob-card ob-empty">
              <p>正在读取流程实例…</p>
            </div>
          )
        ) : (
          <div className="wf-grid">
            <section className="ob-card wf-launcher" aria-label="发起流程">
              <div className="ob-card-head">
                <h2>发起新流程</h2>
                {def && <span className="ob-muted">{def.nodes.length} 个节点</span>}
              </div>

              {catalog.errors.map((e) => (
                <p key={e.file} className="wf-alert" role="alert">
                  {e.file} · {e.message}
                </p>
              ))}

              {def ? (
                <form
                  className="wf-form"
                  onSubmit={(e) => {
                    e.preventDefault()
                    void submit('start')
                  }}
                >
                  <div className="wf-fields">
                    <label className="md-field">
                      <span>流程定义</span>
                      <select
                        value={def.name}
                        onChange={(e) => {
                          setName(e.target.value)
                          setInputs({})
                        }}
                      >
                        {catalog.definitions.map((d) => (
                          <option key={d.name} value={d.name}>
                            {d.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label className="md-field">
                      <span>目标仓库</span>
                      <select value={repoId} onChange={(e) => setRepo(e.target.value)}>
                        {allowlistedRepos.map((r) => (
                          <option key={r.id} value={r.id}>
                            {r.id}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  {def.description && <p className="ob-muted">{def.description}</p>}

                  <div className="wf-preview" aria-label="节点编排预览">
                    {def.nodes.map((node, idx) => (
                      <div key={node.id} className="wf-preview-step">
                        <span className="wf-preview-pill" data-type={node.type}>
                          <i>{idx + 1}</i>
                          {node.id}
                          <small>{node.type === 'approval' ? '审批' : '运行'}</small>
                        </span>
                        {idx < def.nodes.length - 1 && <span className="wf-preview-arrow" aria-hidden>→</span>}
                      </div>
                    ))}
                  </div>

                  {Object.entries(def.inputs).map(([key, spec]) => (
                    <label key={key} className="md-field">
                      <span>
                        参数：<code>{key}</code>（最多 {spec.maxLength} 字）
                      </span>
                      <textarea
                        className="wf-textarea"
                        required
                        maxLength={spec.maxLength}
                        value={inputs[key] ?? ''}
                        onChange={(e) => setInputs({ ...inputs, [key]: e.target.value })}
                      />
                    </label>
                  ))}

                  <div className="wf-form-foot">
                    <button type="submit" className="btn btn-primary" disabled={busy || !repoId}>
                      {busy ? '启动中…' : '启动流程实例'}
                    </button>
                  </div>
                </form>
              ) : (
                <p className="ob-muted">还没有本地流程定义。可在工作目录配置 workflows JSON 定义以启用多阶段编排。</p>
              )}
            </section>

            <section className="ob-card wf-instances" aria-label="流程实例记录">
              <div className="ob-card-head">
                <h2>流程实例</h2>
                <span className="ob-muted">{instances.length} 条</span>
              </div>
              {instances.length === 0 ? (
                <p className="ob-muted">暂无运行过的流程实例。</p>
              ) : (
                <ul className="wf-list">
                  {instances.map((i) => {
                    const done = i.nodes.filter((n) => n.status === 'succeeded' || n.status === 'approved').length
                    return (
                      <li key={i.id}>
                        <a className="wf-item" href={`#/workflows/${i.id}`}>
                          <div className="wf-item-main">
                            <strong>{i.workflow}</strong>
                            <small>
                              <code>{i.repo}</code> · {done}/{i.nodes.length} 节点 · {ago(i.createdAt, now)}
                            </small>
                          </div>
                          <span className="wf-status" data-tone={toneOf(i.status)}>
                            {LABELS[i.status] ?? i.status}
                          </span>
                        </a>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
    </main>
  )
}
