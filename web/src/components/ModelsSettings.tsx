import { useEffect, useState, type FormEvent } from 'react'
import { gateway } from '../store'
import type { DeepSeekProtocol, ModelInput, ModelProfile, ModelProvider } from '../types'

interface Preset {
  label: string
  name: string
  provider: ModelProvider
  protocol?: DeepSeekProtocol
  baseUrl: string
  model: string
}

const PRESETS: Preset[] = [
  { label: 'DeepSeek 官方', name: 'DeepSeek 官方', provider: 'deepseek', protocol: 'messages', baseUrl: 'https://api.deepseek.com/anthropic', model: 'deepseek-v4-pro' },
  { label: 'DeepSeek 中转 (Responses)', name: 'DeepSeek 中转', provider: 'deepseek', protocol: 'responses', baseUrl: 'https://your-relay.example.com/v1', model: 'deepseek-v4.1-flash' },
  { label: 'OpenAI / 兼容中转', name: 'OpenAI 中转', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4' },
  { label: 'Claude / Anthropic 中转', name: 'Claude 中转', provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1', model: 'claude-sonnet-4-6' },
  { label: '本地 Ollama', name: '本地 Ollama', provider: 'ollama', baseUrl: 'http://127.0.0.1:11434', model: 'qwen3.5:4b' },
]

const PROVIDER_LABEL: Record<ModelProvider, string> = {
  openai: 'OpenAI 兼容 (Responses)',
  anthropic: 'Anthropic 兼容 (Messages)',
  deepseek: 'DeepSeek',
  ollama: 'Ollama（本地/局域网）',
}

const DEFAULT_URLS: Record<ModelProvider, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  deepseek: 'https://api.deepseek.com/anthropic',
  ollama: 'http://127.0.0.1:11434',
}

interface FormState {
  editingId?: string
  name: string
  provider: ModelProvider
  protocol: DeepSeekProtocol
  baseUrl: string
  model: string
  apiKey: string
  clearApiKey: boolean
  setDefault: boolean
}

const EMPTY_FORM: FormState = {
  name: '',
  provider: 'openai',
  protocol: 'messages',
  baseUrl: DEFAULT_URLS.openai,
  model: '',
  apiKey: '',
  clearApiKey: false,
  setDefault: true,
}

export function ModelsSettings() {
  const client = gateway.models
  const [models, setModels] = useState<ModelProfile[]>([])
  const [form, setForm] = useState<FormState>(EMPTY_FORM)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!client) return
    let cancelled = false
    void client
      .list()
      .then((res) => {
        if (!cancelled) setModels(res.models)
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : '无法读取模型列表。')
      })
    return () => {
      cancelled = true
    }
  }, [client])

  if (!client) return <p className="st-alert">当前网关客户端不支持模型管理。</p>

  const applyPreset = (p: Preset) => {
    setError('')
    setNotice('')
    setForm({
      editingId: undefined,
      name: p.name,
      provider: p.provider,
      protocol: p.protocol ?? 'messages',
      baseUrl: p.baseUrl,
      model: p.model,
      apiKey: '',
      clearApiKey: false,
      setDefault: models.length === 0,
    })
  }

  const startEdit = (item: ModelProfile) => {
    setError('')
    setNotice('')
    setForm({
      editingId: item.id,
      name: item.name,
      provider: item.provider,
      protocol: item.protocol ?? 'messages',
      baseUrl: item.baseUrl,
      model: item.model,
      apiKey: '',
      clearApiKey: false,
      setDefault: item.isDefault,
    })
  }

  const cancelEdit = () => {
    setError('')
    setForm({ ...EMPTY_FORM, setDefault: models.length === 0 })
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    const payload: ModelInput = {
      name: form.name.trim(),
      provider: form.provider,
      model: form.model.trim(),
      baseUrl: form.baseUrl.trim(),
      ...(form.provider === 'deepseek' && { protocol: form.protocol }),
      ...(form.provider !== 'ollama' && form.apiKey.trim() && { apiKey: form.apiKey.trim() }),
      ...(form.editingId && form.clearApiKey && { clearApiKey: true }),
      setDefault: form.setDefault,
    }
    try {
      const res = form.editingId ? await client.update(form.editingId, payload) : await client.create(payload)
      setModels(res.models)
      setNotice(form.editingId ? `已更新模型「${payload.name}」。` : `已添加模型「${payload.name}」。`)
      setForm({ ...EMPTY_FORM, setDefault: false })
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存模型配置失败。')
    } finally {
      setBusy(false)
    }
  }

  const toggleDefault = async (item: ModelProfile) => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await client.setDefault(item.isDefault ? undefined : item.id)
      setModels(res.models)
      setNotice(item.isDefault ? '已取消默认模型，未指定时跟随网关环境变量。' : `已将「${item.name}」设为默认工作模型。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '切换默认模型失败。')
    } finally {
      setBusy(false)
    }
  }

  const remove = async (item: ModelProfile) => {
    if (busy) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      const res = await client.remove(item.id)
      setModels(res.models)
      if (form.editingId === item.id) setForm(EMPTY_FORM)
      setNotice(`已删除模型「${item.name}」。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除模型失败。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="st-group">
      <div className="st-card">
        <div className="st-card-head">
          <strong>已配置模型（{models.length}）</strong>
          {models.some((m) => m.isDefault) && (
            <button type="button" className="btn-text" disabled={busy} onClick={() => void toggleDefault(models.find((m) => m.isDefault)!)}>
              改回跟随环境变量
            </button>
          )}
        </div>

        {models.length === 0 ? (
          <p className="rp-empty">还没有手动添加模型，当前默认跟随网关环境变量。可以从下方一键预设或表单添加官方或中转站模型。</p>
        ) : (
          <ul className="md-list">
            {models.map((item) => (
              <li key={item.id} className="md-item" data-default={item.isDefault || undefined}>
                <div className="md-main">
                  <div className="md-title">
                    <strong>{item.name}</strong>
                    {item.isDefault && <span className="md-tag md-tag-default">默认</span>}
                    <span className="md-tag">
                      {item.provider}
                      {item.protocol ? ` · ${item.protocol}` : ''}
                    </span>
                  </div>
                  <div className="md-meta">
                    <code>{item.model}</code>
                    <span className="dim">{item.baseUrl}</span>
                    <span className="dim">
                      {item.provider === 'ollama' ? '无需 API Key' : item.hasApiKey ? `密钥 ${item.apiKeyHint ?? '已配置'}` : '未填密钥（回退环境变量）'}
                    </span>
                  </div>
                </div>
                <div className="md-actions">
                  <button type="button" className="btn" disabled={busy} onClick={() => void toggleDefault(item)}>
                    {item.isDefault ? '取消默认' : '设为默认'}
                  </button>
                  <button type="button" className="btn" disabled={busy} onClick={() => startEdit(item)}>
                    编辑
                  </button>
                  <button type="button" className="btn md-del" disabled={busy} onClick={() => void remove(item)}>
                    删除
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      <form className="st-card md-form" onSubmit={(e) => void submit(e)}>
        <div className="st-card-head">
          <strong>{form.editingId ? '编辑模型配置' : '添加模型 / 中转站'}</strong>
          {form.editingId && (
            <button type="button" className="btn-text" onClick={cancelEdit}>
              取消编辑
            </button>
          )}
        </div>

        {!form.editingId && (
          <div className="md-presets" aria-label="常用模型预设">
            <span className="dim">快速填入：</span>
            {PRESETS.map((p) => (
              <button key={p.label} type="button" className="md-preset" onClick={() => applyPreset(p)}>
                {p.label}
              </button>
            ))}
          </div>
        )}

        <div className="md-grid">
          <label className="md-field">
            <span>显示名称</span>
            <input
              required
              maxLength={80}
              placeholder="例如：主力 Claude 中转 / DeepSeek 官方"
              value={form.name}
              onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
            />
          </label>

          <label className="md-field">
            <span>服务商 / 兼容协议</span>
            <select
              value={form.provider}
              onChange={(e) => {
                const next = e.target.value as ModelProvider
                setForm((f) => ({
                  ...f,
                  provider: next,
                  baseUrl: Object.values(DEFAULT_URLS).includes(f.baseUrl) || !f.baseUrl ? DEFAULT_URLS[next] : f.baseUrl,
                }))
              }}
            >
              {(Object.keys(PROVIDER_LABEL) as ModelProvider[]).map((p) => (
                <option key={p} value={p}>
                  {PROVIDER_LABEL[p]}
                </option>
              ))}
            </select>
          </label>

          <label className="md-field">
            <span>模型 ID</span>
            <input
              required
              maxLength={160}
              spellCheck={false}
              placeholder="例如：gpt-5.4 / claude-sonnet-4-6 / deepseek-v4.1-flash"
              value={form.model}
              onChange={(e) => setForm((f) => ({ ...f, model: e.target.value }))}
            />
          </label>

          {form.provider === 'deepseek' && (
            <label className="md-field">
              <span>DeepSeek 接口协议</span>
              <select value={form.protocol} onChange={(e) => setForm((f) => ({ ...f, protocol: e.target.value as DeepSeekProtocol }))}>
                <option value="messages">Messages（官方 Anthropic 兼容端点）</option>
                <option value="responses">Responses（常见中转站端点）</option>
              </select>
            </label>
          )}

          <label className="md-field md-span">
            <span>接口地址（Base URL / 中转地址）</span>
            <input
              required
              type="url"
              spellCheck={false}
              placeholder={DEFAULT_URLS[form.provider]}
              value={form.baseUrl}
              onChange={(e) => setForm((f) => ({ ...f, baseUrl: e.target.value }))}
            />
          </label>

          {form.provider !== 'ollama' && (
            <label className="md-field md-span">
              <span>API Key（可选，留空则{form.editingId ? '保留原密钥' : '回退网关环境变量'}）</span>
              <input
                type="password"
                autoComplete="off"
                placeholder={form.editingId ? '留空不修改既有密钥' : 'sk-...'}
                value={form.apiKey}
                disabled={form.clearApiKey}
                onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
              />
            </label>
          )}
        </div>

        <div className="md-checks">
          <label className="nt-check">
            <input type="checkbox" checked={form.setDefault} onChange={(e) => setForm((f) => ({ ...f, setDefault: e.target.checked }))} />
            保存后设为默认工作模型
          </label>
          {form.editingId && form.provider !== 'ollama' && (
            <label className="nt-check">
              <input type="checkbox" checked={form.clearApiKey} onChange={(e) => setForm((f) => ({ ...f, clearApiKey: e.target.checked, apiKey: '' }))} />
              清除已保存的 API Key
            </label>
          )}
        </div>

        {error && (
          <p className="st-alert" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="md-ok" role="status">
            {notice}
          </p>
        )}

        <div className="md-submit-row">
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? '保存中…' : form.editingId ? '保存修改' : '添加模型'}
          </button>
          <span className="st-footnote md-inline-note">密钥仅保存在仓库外的本机网关受限文件（仅当前用户可读），不在浏览器存储，也不回传明文。</span>
        </div>
      </form>
    </div>
  )
}
