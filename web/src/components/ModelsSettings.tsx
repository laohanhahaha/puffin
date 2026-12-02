import { useEffect, useState, type FormEvent } from 'react'
import {
  API_PROTOCOL_CHOICES,
  EFFORT_PRESET_LABELS,
  EFFORT_PRESET_SHORT,
  THIRD_PARTY_PRESETS,
  inferModelCapabilities,
  protocolChoiceIdFor,
  protocolShortLabel,
  resolveModelEffortPreset,
  type ThirdPartyProviderPreset,
} from '../modelEffort'
import { gateway } from '../store'
import type { ModelEffortPreset, ModelInput, ModelPingResult, ModelProfile, ModelProbeInput } from '../types'

type EditorMode = 'third-party' | 'custom'

interface CatalogDraftRow {
  key: string
  modelId: string
  effortPreset: ModelEffortPreset
  effortTouched: boolean
}

interface FormState {
  editingId?: string
  mode: EditorMode
  activePresetId: string
  providerId: string
  name: string
  protocolChoiceId: string
  baseUrl: string
  apiKey: string
  clearApiKey: boolean
  setDefault: boolean
  catalog: CatalogDraftRow[]
}

interface ErrorLogModalState {
  title: string
  result: ModelPingResult
  retry?: () => Promise<void>
}

let draftSeq = 1
function makeCatalogRow(modelId = '', effortPreset?: ModelEffortPreset, effortTouched = false): CatalogDraftRow {
  const inferred = inferModelCapabilities(modelId)
  return {
    key: `row_${draftSeq++}`,
    modelId,
    effortPreset: effortPreset ?? inferred.effortPreset,
    effortTouched,
  }
}

function emptyForm(mode: EditorMode, setDefault: boolean): FormState {
  return {
    editingId: undefined,
    mode,
    activePresetId: '',
    providerId: '',
    name: '',
    protocolChoiceId: 'openai-chat',
    baseUrl: '',
    apiKey: '',
    clearApiKey: false,
    setDefault,
    catalog: [],
  }
}

function protocolById(id: string) {
  return API_PROTOCOL_CHOICES.find((c) => c.id === id) ?? API_PROTOCOL_CHOICES[0]
}

const EFFORT_PRESET_KEYS: ModelEffortPreset[] = ['none', 'off-low-high', 'low-high', 'off-high', 'low-xhigh', 'off-xhigh']

export function ModelsSettings() {
  const client = gateway.models
  const [models, setModels] = useState<ModelProfile[]>([])
  const [loaded, setLoaded] = useState(false)
  const [formOpen, setFormOpen] = useState(false)
  const [form, setForm] = useState<FormState>(() => emptyForm('custom', true))
  const [showKey, setShowKey] = useState(false)
  const [copiedKey, setCopiedKey] = useState(false)
  const [busy, setBusy] = useState(false)
  const [probingForm, setProbingForm] = useState(false)
  const [fetchingCatalog, setFetchingCatalog] = useState(false)
  const [formProbe, setFormProbe] = useState<ModelPingResult | null>(null)
  const [discoveredModels, setDiscoveredModels] = useState<string[]>([])
  const [catalogSearch, setCatalogSearch] = useState('')
  const [pingingId, setPingingId] = useState('')
  const [pings, setPings] = useState<Record<string, ModelPingResult>>({})
  const [errorModal, setErrorModal] = useState<ErrorLogModalState | null>(null)
  const [copiedLog, setCopiedLog] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  useEffect(() => {
    if (!client) return
    let cancelled = false
    void client
      .list()
      .then((res) => {
        if (cancelled) return
        setModels(res.models)
        setLoaded(true)
        if (res.models.length === 0) setFormOpen(true)
      })
      .catch((err) => {
        if (!cancelled) {
          setLoaded(true)
          setError(err instanceof Error ? err.message : '无法读取模型列表。')
        }
      })
    return () => {
      cancelled = true
    }
  }, [client])

  useEffect(() => {
    if (!errorModal) return
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setErrorModal(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [errorModal])

  if (!client) return <p className="st-alert">当前网关客户端不支持模型管理。</p>

  const activeProto = protocolById(form.protocolChoiceId)
  const isOllama = activeProto.provider === 'ollama'
  const editingExisting = form.editingId ? models.find((m) => m.id === form.editingId) : undefined

  const openCreate = (mode: EditorMode = 'custom') => {
    setError('')
    setNotice('')
    setFormProbe(null)
    setDiscoveredModels([])
    setCatalogSearch('')
    setShowKey(false)
    setForm(emptyForm(mode, models.length === 0))
    setFormOpen(true)
  }

  const switchMode = (mode: EditorMode) => {
    if (form.editingId) return
    setError('')
    setFormProbe(null)
    setDiscoveredModels([])
    setForm((prev) => ({ ...prev, mode }))
  }

  const applyPreset = (preset: ThirdPartyProviderPreset) => {
    setError('')
    setFormProbe(null)
    setDiscoveredModels([])
    setForm((prev) => ({
      ...prev,
      mode: 'third-party',
      activePresetId: preset.providerId,
      providerId: preset.providerId,
      name: preset.name,
      protocolChoiceId: preset.protocolChoiceId,
      baseUrl: preset.baseUrl,
      catalog: preset.models.map((id) => makeCatalogRow(id)),
    }))
  }

  const startEdit = (item: ModelProfile) => {
    setError('')
    setNotice('')
    setFormProbe(pings[item.id] ?? null)
    setDiscoveredModels([])
    setCatalogSearch('')
    setShowKey(false)
    const preset = resolveModelEffortPreset(item)
    setForm({
      editingId: item.id,
      mode: 'custom',
      activePresetId: '',
      providerId: item.providerId ?? '',
      name: item.name,
      protocolChoiceId: protocolChoiceIdFor(item.provider, item.protocol),
      baseUrl: item.baseUrl,
      apiKey: '',
      clearApiKey: false,
      setDefault: item.isDefault,
      catalog: [makeCatalogRow(item.model, preset, true)],
    })
    setFormOpen(true)
  }

  const cancelForm = () => {
    setError('')
    setFormProbe(null)
    setDiscoveredModels([])
    setCatalogSearch('')
    setShowKey(false)
    setForm(emptyForm('custom', models.length === 0))
    if (models.length > 0) setFormOpen(false)
  }

  const buildProbeInput = (): ModelProbeInput => ({
    ...(form.editingId && { id: form.editingId }),
    provider: activeProto.provider,
    ...(activeProto.protocol && { protocol: activeProto.protocol }),
    baseUrl: form.baseUrl.trim() || activeProto.defaultBaseUrl,
    ...(!isOllama && form.apiKey.trim() && { apiKey: form.apiKey.trim() }),
  })

  const runFormProbe = async (forCatalog: boolean) => {
    if (!client.probe) return
    const targetUrl = form.baseUrl.trim() || activeProto.defaultBaseUrl
    if (!targetUrl) {
      setError('请先填写 API 地址。')
      return
    }
    setError('')
    if (forCatalog) setFetchingCatalog(true)
    else setProbingForm(true)

    try {
      const res = await client.probe(buildProbeInput())
      setFormProbe(res)
      if (!res.ok) {
        setErrorModal({
          title: `${form.name.trim() || targetUrl} · 测速报错日志`,
          result: res,
          retry: async () => {
            setErrorModal(null)
            await runFormProbe(forCatalog)
          },
        })
      } else if (res.models && res.models.length > 0) {
        setDiscoveredModels(res.models)
        if (forCatalog) setNotice(`已获取 ${res.models.length} 个可用模型（${res.latencyMs}ms），点击即可加入目录。`)
      } else if (forCatalog) {
        setNotice(`连接正常（${res.latencyMs}ms），但该接口未返回模型列表，请点击「+ 添加模型」手动填写。`)
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '测速请求失败。'
      const fallback: ModelPingResult = {
        ok: false,
        status: 0,
        latencyMs: 1,
        endpoint: targetUrl,
        message: msg,
        errorLog: `Endpoint: ${targetUrl}\nError: ${msg}`,
      }
      setFormProbe(fallback)
      setErrorModal({
        title: `${form.name.trim() || targetUrl} · 测速报错日志`,
        result: fallback,
        retry: async () => {
          setErrorModal(null)
          await runFormProbe(forCatalog)
        },
      })
    } finally {
      setProbingForm(false)
      setFetchingCatalog(false)
    }
  }

  const pingSavedModel = async (item: ModelProfile) => {
    if (!client.ping) return
    setPingingId(item.id)
    setError('')
    try {
      const res = await client.ping(item.id)
      setPings((prev) => ({ ...prev, [item.id]: res }))
      if (!res.ok) {
        setErrorModal({
          title: `${item.name}（${item.model}）· 测速报错日志`,
          result: res,
          retry: async () => {
            setErrorModal(null)
            await pingSavedModel(item)
          },
        })
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '测速失败。'
      const fallback: ModelPingResult = {
        id: item.id,
        ok: false,
        status: 0,
        latencyMs: 1,
        endpoint: item.baseUrl,
        message: msg,
        errorLog: `Endpoint: ${item.baseUrl}\nError: ${msg}`,
      }
      setPings((prev) => ({ ...prev, [item.id]: fallback }))
      setErrorModal({
        title: `${item.name}（${item.model}）· 测速报错日志`,
        result: fallback,
        retry: async () => {
          setErrorModal(null)
          await pingSavedModel(item)
        },
      })
    } finally {
      setPingingId('')
    }
  }

  const addCatalogModel = (modelId = '') => {
    const trimmed = modelId.trim()
    if (trimmed && form.catalog.some((row) => row.modelId.trim() === trimmed)) return
    setForm((prev) => {
      if (prev.editingId) {
        const nextRow = makeCatalogRow(trimmed)
        return { ...prev, catalog: [nextRow] }
      }
      return { ...prev, catalog: [...prev.catalog, makeCatalogRow(trimmed)] }
    })
  }

  const updateCatalogRow = (key: string, patch: Partial<CatalogDraftRow>) => {
    setForm((prev) => ({
      ...prev,
      catalog: prev.catalog.map((row) => {
        if (row.key !== key) return row
        const next = { ...row, ...patch }
        if (patch.modelId !== undefined && !next.effortTouched) {
          next.effortPreset = inferModelCapabilities(patch.modelId, activeProto.provider).effortPreset
        }
        return next
      }),
    }))
  }

  const removeCatalogRow = (key: string) => {
    setForm((prev) => ({ ...prev, catalog: prev.catalog.filter((row) => row.key !== key) }))
  }

  const copyApiKey = async () => {
    if (!form.apiKey) return
    try {
      await navigator.clipboard.writeText(form.apiKey)
      setCopiedKey(true)
      window.setTimeout(() => setCopiedKey(false), 1500)
    } catch {
      // Ignore clipboard failures
    }
  }

  const copyErrorLog = async () => {
    if (!errorModal) return
    const text = errorModal.result.errorLog || `${errorModal.result.message}\nEndpoint: ${errorModal.result.endpoint ?? ''}`
    try {
      await navigator.clipboard.writeText(text)
      setCopiedLog(true)
      window.setTimeout(() => setCopiedLog(false), 1500)
    } catch {
      // Ignore clipboard failures
    }
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    if (busy) return

    const displayName = form.name.trim()
    const baseUrl = form.baseUrl.trim() || activeProto.defaultBaseUrl
    const providerSlug = form.providerId.trim().toLowerCase()
    const entries = form.catalog.map((r) => ({ ...r, modelId: r.modelId.trim() })).filter((r) => r.modelId)

    if (!displayName) {
      setError('请填写显示名称。')
      return
    }
    if (providerSlug && !/^[a-z][a-z0-9_-]{0,47}$/.test(providerSlug)) {
      setError('Provider ID 须以小写字母开头，仅含小写字母、数字、- 或 _。')
      return
    }
    if (!baseUrl) {
      setError('请填写 API 地址。')
      return
    }
    if (entries.length === 0) {
      setError('请至少在模型目录中添加一个模型 ID。')
      return
    }

    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (form.editingId) {
        const entry = entries[0]
        const inferred = inferModelCapabilities(entry.modelId, activeProto.provider)
        const payload: ModelInput = {
          ...(providerSlug && { providerId: providerSlug }),
          name: displayName,
          provider: activeProto.provider,
          model: entry.modelId,
          baseUrl,
          ...(activeProto.protocol && { protocol: activeProto.protocol }),
          effortPreset: entry.effortPreset,
          defaultEffort: inferred.defaultEffort,
          ...(!isOllama && form.apiKey.trim() && { apiKey: form.apiKey.trim() }),
          ...(form.clearApiKey && { clearApiKey: true }),
          setDefault: form.setDefault,
        }
        const res = await client.update(form.editingId, payload)
        setModels(res.models)
        setNotice(`已保存「${displayName} · ${entry.modelId}」。`)
      } else {
        let latest = models
        for (let i = 0; i < entries.length; i++) {
          const entry = entries[i]
          const inferred = inferModelCapabilities(entry.modelId, activeProto.provider)
          const payload: ModelInput = {
            ...(providerSlug && { providerId: providerSlug }),
            name: displayName,
            provider: activeProto.provider,
            model: entry.modelId,
            baseUrl,
            ...(activeProto.protocol && { protocol: activeProto.protocol }),
            effortPreset: entry.effortPreset,
            defaultEffort: inferred.defaultEffort,
            ...(!isOllama && form.apiKey.trim() && { apiKey: form.apiKey.trim() }),
            setDefault: form.setDefault && i === 0,
          }
          const res = await client.create(payload)
          latest = res.models
        }
        setModels(latest)
        setNotice(entries.length > 1 ? `已创建提供商「${displayName}」及 ${entries.length} 个模型。` : `已添加模型「${displayName} · ${entries[0].modelId}」。`)
      }
      setFormProbe(null)
      setDiscoveredModels([])
      setShowKey(false)
      setForm(emptyForm('custom', false))
      setFormOpen(false)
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
      setNotice(item.isDefault ? '已取消默认模型，改回跟随环境变量。' : `已将「${item.name} · ${item.model}」设为默认。`)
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
      if (form.editingId === item.id) cancelForm()
      if (res.models.length === 0) setFormOpen(true)
      setNotice(`已删除「${item.name} · ${item.model}」。`)
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除模型失败。')
    } finally {
      setBusy(false)
    }
  }

  const filteredDiscovered = catalogSearch.trim()
    ? discoveredModels.filter((m) => m.toLowerCase().includes(catalogSearch.trim().toLowerCase()))
    : discoveredModels

  return (
    <div className="st-group">
      <div className="st-card">
        <div className="st-card-head">
          <strong>已配置模型（{models.length}）</strong>
          <div className="md-head-actions">
            {models.some((m) => m.isDefault) && (
              <button
                type="button"
                className="btn-text"
                disabled={busy}
                onClick={() => void toggleDefault(models.find((m) => m.isDefault)!)}
              >
                改回环境变量
              </button>
            )}
            {!formOpen && (
              <button type="button" className="btn btn-primary" onClick={() => openCreate('custom')}>
                + 添加提供商
              </button>
            )}
          </div>
        </div>

        {models.length === 0 ? (
          <p className="rp-empty">{loaded ? '还没有配置模型，在下方选择提供商或填写自定义 API 即可开始。' : '正在读取模型配置…'}</p>
        ) : (
          <ul className="md-list">
            {models.map((item) => {
              const ping = pings[item.id]
              const effortPreset = resolveModelEffortPreset(item)
              return (
                <li key={item.id} className="md-item" data-default={item.isDefault || undefined}>
                  <div className="md-main">
                    <div className="md-title">
                      <strong>{item.name}</strong>
                      {item.isDefault && <span className="md-tag md-tag-default">默认</span>}
                      <span className="md-tag">{protocolShortLabel(item.provider, item.protocol)}</span>
                      <span className="md-tag" title={`思考强度档位：${EFFORT_PRESET_LABELS[effortPreset]}`}>
                        思考 {EFFORT_PRESET_SHORT[effortPreset]}
                      </span>
                      {ping &&
                        (ping.ok ? (
                          <span className="md-ping-pill" data-ok="true" title={`${ping.endpoint ?? item.baseUrl} · ${ping.message}`}>
                            {ping.latencyMs}ms
                          </span>
                        ) : (
                          <button
                            type="button"
                            className="md-ping-pill"
                            data-ok="false"
                            title="点击查看完整报错日志"
                            onClick={() =>
                              setErrorModal({
                                title: `${item.name}（${item.model}）· 测速报错日志`,
                                result: ping,
                                retry: async () => {
                                  setErrorModal(null)
                                  await pingSavedModel(item)
                                },
                              })
                            }
                          >
                            {ping.status ? `HTTP ${ping.status}` : '连接失败'} · 报错日志
                          </button>
                        ))}
                    </div>
                    <div className="md-meta">
                      <code>{item.model}</code>
                      {item.providerId && <span className="dim">#{item.providerId}</span>}
                      <span className="dim">{item.baseUrl}</span>
                      <span className="dim">
                        {item.provider === 'ollama' ? '免密钥' : item.hasApiKey ? `密钥 ${item.apiKeyHint ?? '已保存'}` : '未填密钥'}
                      </span>
                    </div>
                  </div>
                  <div className="md-actions">
                    {client.ping && (
                      <button
                        type="button"
                        className="btn md-speed-btn"
                        disabled={busy || pingingId === item.id}
                        onClick={() => void pingSavedModel(item)}
                      >
                        <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                          <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8l1-5.5Z" />
                        </svg>
                        <span>{pingingId === item.id ? '测速中…' : '测速'}</span>
                      </button>
                    )}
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
              )
            })}
          </ul>
        )}
      </div>

      {notice && !formOpen && (
        <p className="md-ok" role="status">
          {notice}
        </p>
      )}
      {error && !formOpen && (
        <p className="st-alert" role="alert">
          {error}
        </p>
      )}

      {formOpen && (
        <form className="st-card md-provider-form" onSubmit={(e) => void submit(e)}>
          {!form.editingId ? (
            <div className="md-mode-tabs" role="tablist" aria-label="模型提供商类型">
              <button
                type="button"
                role="tab"
                aria-selected={form.mode === 'third-party'}
                className="md-mode-tab"
                onClick={() => switchMode('third-party')}
              >
                第三方模型提供商
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={form.mode === 'custom'}
                className="md-mode-tab"
                onClick={() => switchMode('custom')}
              >
                自定义模型 API
              </button>
            </div>
          ) : (
            <div className="st-card-head">
              <strong>编辑模型配置</strong>
              <button type="button" className="btn-text" onClick={cancelForm}>
                返回列表
              </button>
            </div>
          )}

          <p className="md-form-desc">
            {form.editingId
              ? '修改当前模型的接口地址、协议、密钥或思考强度档位。'
              : form.mode === 'third-party'
                ? '选择常用服务商快速填入默认地址与模型，只需补充 API 密钥即可测速启用。'
                : '连接中转站、自部署服务或其他兼容 OpenAI / Anthropic 协议的接口，需填写 API 地址、协议和模型。'}
          </p>

          {!form.editingId && form.mode === 'third-party' && (
            <div className="md-provider-grid" role="group" aria-label="常用提供商预设">
              {THIRD_PARTY_PRESETS.map((preset) => (
                <button
                  key={preset.providerId}
                  type="button"
                  className="md-provider-chip"
                  data-active={form.activePresetId === preset.providerId || undefined}
                  onClick={() => applyPreset(preset)}
                >
                  <strong>{preset.name}</strong>
                  <small>{preset.hint}</small>
                </button>
              ))}
            </div>
          )}

          <div className="md-stack">
            <div className="md-vfield">
              <label className="md-vlabel" htmlFor="md-provider-id">
                Provider ID
              </label>
              <input
                id="md-provider-id"
                className="md-vinput"
                maxLength={48}
                spellCheck={false}
                placeholder="acme-gateway"
                value={form.providerId}
                onChange={(e) => setForm((f) => ({ ...f, providerId: e.target.value }))}
              />
              <small className="md-vhint">以小写字母开头的标识，用于分组展示该提供商下的模型（可选）。</small>
            </div>

            <div className="md-vfield">
              <label className="md-vlabel" htmlFor="md-display-name">
                显示名称
              </label>
              <input
                id="md-display-name"
                className="md-vinput"
                required
                maxLength={80}
                placeholder="显示名称，如：主力中转站 / DeepSeek 官方"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </div>

            <div className="md-vfield">
              <div className="md-vlabel-row">
                <label className="md-vlabel" htmlFor="md-base-url">
                  API 地址
                </label>
                {client.probe && (
                  <button
                    type="button"
                    className="btn md-speed-btn"
                    disabled={probingForm || fetchingCatalog}
                    onClick={() => void runFormProbe(false)}
                  >
                    <svg viewBox="0 0 16 16" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                      <path d="M9 1.5 3.5 9H8l-1 5.5L12.5 7H8l1-5.5Z" />
                    </svg>
                    <span>{probingForm ? '测速中…' : '管理与测速'}</span>
                  </button>
                )}
              </div>
              <input
                id="md-base-url"
                className="md-vinput"
                required
                type="url"
                spellCheck={false}
                placeholder={activeProto.defaultBaseUrl}
                value={form.baseUrl}
                onChange={(e) => {
                  setFormProbe(null)
                  setForm((f) => ({ ...f, baseUrl: e.target.value }))
                }}
              />
              {formProbe && (
                <div className="md-probe-status" data-ok={formProbe.ok}>
                  {formProbe.ok ? (
                    <span>
                      ✓ HTTP {formProbe.status} · 延迟 <strong>{formProbe.latencyMs}ms</strong> · {formProbe.message}
                    </span>
                  ) : (
                    <>
                      <span>
                        ✕ {formProbe.message}（{formProbe.latencyMs}ms）
                      </span>
                      <button
                        type="button"
                        className="btn-text md-probe-log-btn"
                        onClick={() =>
                          setErrorModal({
                            title: `${form.name.trim() || form.baseUrl} · 测速报错日志`,
                            result: formProbe,
                            retry: async () => {
                              setErrorModal(null)
                              await runFormProbe(false)
                            },
                          })
                        }
                      >
                        查看报错日志
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="md-vfield">
              <label className="md-vlabel" htmlFor="md-protocol">
                API 协议
              </label>
              <select
                id="md-protocol"
                className="md-vselect"
                value={form.protocolChoiceId}
                onChange={(e) => {
                  const nextId = e.target.value
                  const nextProto = protocolById(nextId)
                  const allDefaults = API_PROTOCOL_CHOICES.map((c) => c.defaultBaseUrl)
                  setFormProbe(null)
                  setForm((f) => ({
                    ...f,
                    protocolChoiceId: nextId,
                    baseUrl: !f.baseUrl || allDefaults.includes(f.baseUrl) ? nextProto.defaultBaseUrl : f.baseUrl,
                  }))
                }}
              >
                {API_PROTOCOL_CHOICES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>

            {!isOllama && (
              <div className="md-vfield">
                <div className="md-vlabel-row">
                  <label className="md-vlabel" htmlFor="md-api-key">
                    API 密钥
                  </label>
                  {form.apiKey && (
                    <button type="button" className="btn-text md-copy-btn" onClick={() => void copyApiKey()}>
                      {copiedKey ? '已复制' : '复制'}
                    </button>
                  )}
                </div>
                <div className="md-key-wrap">
                  <input
                    id="md-api-key"
                    className="md-vinput md-key-input"
                    type={showKey ? 'text' : 'password'}
                    autoComplete="off"
                    spellCheck={false}
                    disabled={form.clearApiKey}
                    placeholder={
                      editingExisting?.hasApiKey
                        ? `已保存 ${editingExisting.apiKeyHint ?? '****'}，留空保持不变`
                        : '输入 API 密钥（留空则回退环境变量）'
                    }
                    value={form.apiKey}
                    onChange={(e) => setForm((f) => ({ ...f, apiKey: e.target.value }))}
                  />
                  <button
                    type="button"
                    className="md-eye-btn"
                    aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                    title={showKey ? '隐藏密钥' : '显示密钥'}
                    onClick={() => setShowKey((v) => !v)}
                  >
                    {showKey ? (
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M2 2l12 12M6.4 6.5a2 2 0 0 0 2.8 2.8M4.2 4.3C2.7 5.3 1.8 6.8 1.5 8c1 2.7 3.6 4.5 6.5 4.5 1.3 0 2.5-.3 3.6-1M7.2 3.5c.3 0 .5-.1.8-.1 2.9 0 5.5 1.8 6.5 4.6-.4 1-.9 1.9-1.7 2.6" />
                      </svg>
                    ) : (
                      <svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                        <path d="M1.5 8c1-2.8 3.6-4.5 6.5-4.5S13.5 5.2 14.5 8c-1 2.8-3.6 4.5-6.5 4.5S2.5 10.8 1.5 8Z" />
                        <circle cx="8" cy="8" r="2" />
                      </svg>
                    )}
                  </button>
                </div>
              </div>
            )}

            <div className="md-vfield">
              <div className="md-vlabel-row">
                <span className="md-vlabel">模型目录</span>
                {client.probe && (
                  <button
                    type="button"
                    className="btn-text md-fetch-btn"
                    disabled={fetchingCatalog || probingForm}
                    onClick={() => void runFormProbe(true)}
                  >
                    {fetchingCatalog ? '获取中…' : '获取可用模型'}
                  </button>
                )}
              </div>

              {discoveredModels.length > 0 && (
                <div className="md-discovered">
                  <div className="md-discovered-head">
                    <input
                      type="search"
                      className="md-vinput md-discovered-search"
                      placeholder={`筛选已发现的 ${discoveredModels.length} 个模型…`}
                      value={catalogSearch}
                      onChange={(e) => setCatalogSearch(e.target.value)}
                    />
                    <button type="button" className="btn-text" onClick={() => setDiscoveredModels([])}>
                      收起
                    </button>
                  </div>
                  <div className="md-discovered-list">
                    {filteredDiscovered.slice(0, 48).map((id) => {
                      const picked = form.catalog.some((r) => r.modelId.trim() === id)
                      return (
                        <button
                          key={id}
                          type="button"
                          className="md-discovered-chip"
                          data-picked={picked || undefined}
                          onClick={() => addCatalogModel(id)}
                        >
                          {picked ? '✓ ' : '+ '}
                          {id}
                        </button>
                      )
                    })}
                    {filteredDiscovered.length === 0 && <span className="dim">无匹配模型</span>}
                  </div>
                </div>
              )}

              {form.catalog.length === 0 ? (
                <div className="md-catalog-empty">
                  模型选择器中暂未添加模型；可点击右上角「获取可用模型」或下方「+ 添加模型」。
                </div>
              ) : (
                <div className="md-catalog-list">
                  {form.catalog.map((row) => (
                    <div key={row.key} className="md-catalog-row">
                      <input
                        className="md-vinput md-catalog-id"
                        required
                        maxLength={160}
                        spellCheck={false}
                        placeholder="模型 ID，如 gpt-5.4 / claude-sonnet-4-6"
                        value={row.modelId}
                        onChange={(e) => updateCatalogRow(row.key, { modelId: e.target.value })}
                      />
                      <select
                        className="md-vselect md-catalog-effort"
                        aria-label="思考强度档位"
                        title="在输入框模型切换器中可调节的思考强度档位"
                        value={row.effortPreset}
                        onChange={(e) =>
                          updateCatalogRow(row.key, {
                            effortPreset: e.target.value as ModelEffortPreset,
                            effortTouched: true,
                          })
                        }
                      >
                        {EFFORT_PRESET_KEYS.map((preset) => (
                          <option key={preset} value={preset}>
                            思考：{EFFORT_PRESET_LABELS[preset]}
                          </option>
                        ))}
                      </select>
                      {!form.editingId && (
                        <button
                          type="button"
                          className="md-catalog-remove"
                          aria-label="移除该模型"
                          title="移除该模型"
                          onClick={() => removeCatalogRow(row.key)}
                        >
                          ×
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}

              {!form.editingId && (
                <div className="md-catalog-add-row">
                  <button type="button" className="btn" onClick={() => addCatalogModel('')}>
                    + 添加模型
                  </button>
                </div>
              )}
            </div>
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

          <div className="md-footer">
            <div className="md-checks">
              <label className="nt-check">
                <input type="checkbox" checked={form.setDefault} onChange={(e) => setForm((f) => ({ ...f, setDefault: e.target.checked }))} />
                设为默认工作模型
              </label>
              {form.editingId && !isOllama && editingExisting?.hasApiKey && (
                <label className="nt-check">
                  <input
                    type="checkbox"
                    checked={form.clearApiKey}
                    onChange={(e) => setForm((f) => ({ ...f, clearApiKey: e.target.checked, apiKey: '' }))}
                  />
                  清除已保存密钥
                </label>
              )}
            </div>
            <div className="md-footer-btns">
              <button type="button" className="btn" disabled={busy} onClick={cancelForm}>
                取消
              </button>
              <button type="submit" className="btn btn-primary" disabled={busy}>
                {busy ? '保存中…' : form.editingId ? '保存修改' : '创建提供商'}
              </button>
            </div>
          </div>
          <p className="st-footnote">密钥仅保存在本机网关受限文件，不在浏览器存储，测速报错日志自动脱敏。</p>
        </form>
      )}

      {errorModal && (
        <div
          className="md-err-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="测速报错日志"
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setErrorModal(null)
          }}
        >
          <div className="md-err-modal">
            <header className="md-err-head">
              <div className="md-err-title">
                <span className="md-err-dot" aria-hidden />
                <strong>{errorModal.title}</strong>
              </div>
              <button type="button" className="md-err-close" aria-label="关闭" onClick={() => setErrorModal(null)}>
                ×
              </button>
            </header>

            <div className="md-err-meta">
              <span>状态：{errorModal.result.status ? `HTTP ${errorModal.result.status}` : '网络/超时失败'}</span>
              <span>耗时：{errorModal.result.latencyMs}ms</span>
              <span>摘要：{errorModal.result.message}</span>
            </div>

            <pre className="md-err-pre">
              {errorModal.result.errorLog || `Endpoint: ${errorModal.result.endpoint ?? '-'}\nMessage: ${errorModal.result.message}`}
            </pre>

            <footer className="md-err-foot">
              <button type="button" className="btn" onClick={() => void copyErrorLog()}>
                {copiedLog ? '已复制日志' : '复制报错日志'}
              </button>
              {errorModal.retry && (
                <button type="button" className="btn" onClick={() => void errorModal.retry?.()}>
                  重新测速
                </button>
              )}
              <button type="button" className="btn btn-primary" onClick={() => setErrorModal(null)}>
                关闭
              </button>
            </footer>
          </div>
        </div>
      )}
    </div>
  )
}
