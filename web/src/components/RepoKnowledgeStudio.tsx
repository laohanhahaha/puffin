import { useEffect, useState } from 'react'
import { gateway, go, setPendingDraft, setWorkspace } from '../store'
import type { DurableTopicSlug, RepoKnowledgeResponse, SkillView } from '../types'

type StudioTab = 'memory' | 'skills'

export function RepoKnowledgeStudio({ repoId }: { repoId: string }) {
  const [tab, setTab] = useState<StudioTab>('memory')
  const [refreshTick, setRefreshTick] = useState(0)
  const [state, setState] = useState<{ key: string; repoId: string; data?: RepoKnowledgeResponse; error?: string }>({
    key: '',
    repoId: '',
  })

  // Memory editor
  const [activeTopic, setActiveTopic] = useState<DurableTopicSlug>('project-conventions')
  const [draftNote, setDraftNote] = useState('')
  const [savingMem, setSavingMem] = useState(false)
  const [memMsg, setMemMsg] = useState('')
  const [memErr, setMemErr] = useState('')

  // Skill editor
  const [editingSkill, setEditingSkill] = useState<boolean>(false)
  const [skillName, setSkillName] = useState('')
  const [skillDesc, setSkillDesc] = useState('')
  const [skillBody, setSkillBody] = useState('')
  const [savingSkill, setSavingSkill] = useState(false)
  const [skillMsg, setSkillMsg] = useState('')
  const [skillErr, setSkillErr] = useState('')

  const fetchKey = `${repoId}@${refreshTick}`

  useEffect(() => {
    if (!gateway.studio) return
    let cancelled = false
    gateway.studio
      .knowledge(repoId)
      .then((data) => {
        if (!cancelled) setState({ key: fetchKey, repoId, data })
      })
      .catch((err: unknown) => {
        if (!cancelled) setState({ key: fetchKey, repoId, error: err instanceof Error ? err.message : '读取项目记忆失败。' })
      })
    return () => {
      cancelled = true
    }
  }, [repoId, fetchKey])

  if (!gateway.studio) return null

  const data = state.repoId === repoId ? state.data : undefined
  const error = state.key === fetchKey ? state.error : undefined
  const topics = data?.topics ?? []
  const currentTopic = topics.find((t) => t.slug === activeTopic) ?? topics[0]
  const totalNotes = topics.reduce((n, t) => n + t.notes.length, 0)
  const skills = data?.skills ?? []

  const persistNotes = async (slug: DurableTopicSlug, notes: string[], okText: string) => {
    if (!gateway.studio || savingMem) return
    setSavingMem(true)
    setMemErr('')
    setMemMsg('')
    try {
      const updated = await gateway.studio.saveMemory({ repoId, topic: slug, notes })
      setState({ key: fetchKey, repoId, data: updated })
      setMemMsg(okText)
    } catch (err) {
      setMemErr(err instanceof Error ? err.message : '保存项目记忆失败。')
    } finally {
      setSavingMem(false)
    }
  }

  const addNote = async () => {
    const clean = draftNote.trim()
    if (!clean || !currentTopic) return
    if (currentTopic.notes.includes(clean)) {
      setDraftNote('')
      return
    }
    setDraftNote('')
    await persistNotes(currentTopic.slug, [...currentTopic.notes, clean], '已沉淀到仓库长期记忆。')
  }

  const removeNote = async (note: string) => {
    if (!currentTopic) return
    await persistNotes(
      currentTopic.slug,
      currentTopic.notes.filter((x) => x !== note),
      '已移除该条记忆。',
    )
  }

  const startTaskWithMemory = () => {
    const lines = ['请严格遵循本仓库已沉淀的项目记忆与架构约束：', '']
    for (const t of topics) {
      if (t.notes.length === 0) continue
      lines.push(`### ${t.label}`)
      for (const n of t.notes) lines.push(`- ${n}`)
      lines.push('')
    }
    lines.push('本次任务目标：')
    setWorkspace(repoId)
    setPendingDraft({
      repoId,
      task: lines.join('\n'),
      sourceLabel: `已载入 ${totalNotes} 条仓库记忆`,
    })
    go({ view: 'new', repo: repoId })
  }

  const openSkillForm = (skill?: SkillView) => {
    setSkillErr('')
    setSkillMsg('')
    if (skill) {
      setSkillName(skill.name)
      setSkillDesc(skill.description)
      setSkillBody(skill.body)
    } else {
      setSkillName('')
      setSkillDesc('')
      setSkillBody('')
    }
    setEditingSkill(true)
  }

  const submitSkill = async () => {
    if (!gateway.studio || savingSkill) return
    setSavingSkill(true)
    setSkillErr('')
    setSkillMsg('')
    try {
      const saved = await gateway.studio.saveSkill({ name: skillName, description: skillDesc, body: skillBody })
      setSkillMsg(`已保存指令包「${saved.name}」（下次运行可自动发现并加载）。`)
      setEditingSkill(false)
      setRefreshTick((n) => n + 1)
    } catch (err) {
      setSkillErr(err instanceof Error ? err.message : '保存 Skill 失败。')
    } finally {
      setSavingSkill(false)
    }
  }

  const removeSkill = async (name: string) => {
    if (!gateway.studio || savingSkill) return
    setSavingSkill(true)
    setSkillErr('')
    setSkillMsg('')
    try {
      await gateway.studio.deleteSkill(name)
      setSkillMsg(`已删除用户指令包「${name}」。`)
      setRefreshTick((n) => n + 1)
    } catch (err) {
      setSkillErr(err instanceof Error ? err.message : '删除 Skill 失败。')
    } finally {
      setSavingSkill(false)
    }
  }

  return (
    <section className="rp-group ks-card" aria-label="项目记忆与 Skills 工作台">
      <div className="ks-head">
        <div>
          <h2>项目记忆与专属 Skills</h2>
          <p className="rd-embedded-sub">
            沉淀该仓库的架构禁区、约定与可复用工程指令包（写入 <code>~/.puffin/skills</code>{data?.isLocal ? ' 与 .puffin/memory' : ''}，后续运行直接生效）。
          </p>
        </div>
        <div className="ks-head-actions">
          <div className="st-seg" role="tablist" aria-label="知识库分类">
            <button type="button" role="tab" aria-selected={tab === 'memory'} aria-pressed={tab === 'memory'} onClick={() => setTab('memory')}>
              项目记忆 · {totalNotes}
            </button>
            <button type="button" role="tab" aria-selected={tab === 'skills'} aria-pressed={tab === 'skills'} onClick={() => setTab('skills')}>
              Skills · {skills.length}
            </button>
          </div>
          {totalNotes > 0 && (
            <button type="button" className="btn" onClick={startTaskWithMemory}>
              带记忆发起任务
            </button>
          )}
        </div>
      </div>

      {error ? (
        <p className="wf-alert" role="alert">
          {error}
        </p>
      ) : !data ? (
        <p className="ob-muted">正在加载仓库记忆与指令包…</p>
      ) : tab === 'memory' ? (
        <div className="ks-mem">
          <div className="ks-topics" role="tablist" aria-label="记忆主题">
            {topics.map((t) => (
              <button
                key={t.slug}
                type="button"
                role="tab"
                className="ks-topic-btn"
                aria-selected={currentTopic?.slug === t.slug}
                onClick={() => {
                  setActiveTopic(t.slug)
                  setMemMsg('')
                  setMemErr('')
                }}
              >
                <span>{t.label}</span>
                <code>{t.notes.length}</code>
              </button>
            ))}
          </div>

          {currentTopic && (
            <div className="ks-mem-body">
              {currentTopic.notes.length === 0 ? (
                <p className="ob-muted">「{currentTopic.label}」还没有沉淀规则，在下方添加第一条约定。</p>
              ) : (
                <ul className="ks-note-list">
                  {currentTopic.notes.map((note) => (
                    <li key={note} className="ks-note-item">
                      <span>{note}</span>
                      <button
                        type="button"
                        className="df-comment-del"
                        disabled={savingMem}
                        onClick={() => void removeNote(note)}
                        aria-label={`移除规则：${note}`}
                      >
                        移除
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <form
                className="ks-note-form"
                onSubmit={(e) => {
                  e.preventDefault()
                  void addNote()
                }}
              >
                <input
                  value={draftNote}
                  placeholder={`向「${currentTopic.label}」添加一条长期规则（例如：禁止修改旧版 API 字段名）`}
                  aria-label="新增记忆规则"
                  onChange={(e) => setDraftNote(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={savingMem || !draftNote.trim()}>
                  {savingMem ? '保存中…' : '添加规则'}
                </button>
              </form>
              {memErr && <p className="wf-alert" role="alert">{memErr}</p>}
              {memMsg && <p className="md-ok" role="status">{memMsg}</p>}
            </div>
          )}
        </div>
      ) : (
        <div className="ks-skills">
          <div className="ks-skills-bar">
            <span className="ob-muted">支持用户级全局 Skill（可编辑）与仓库内 `.puffin/skills` 指令包（只读预览）。</span>
            <button type="button" className="btn btn-primary" onClick={() => openSkillForm()}>
              + 新建 Skill
            </button>
          </div>

          {skillErr && <p className="wf-alert" role="alert">{skillErr}</p>}
          {skillMsg && <p className="md-ok" role="status">{skillMsg}</p>}

          {editingSkill && (
            <form
              className="ks-skill-form"
              onSubmit={(e) => {
                e.preventDefault()
                void submitSkill()
              }}
            >
              <div className="fl-edit-grid">
                <label className="md-field">
                  <span>Skill 标识（小写字母/数字/连字符）</span>
                  <input
                    required
                    pattern="[a-z0-9][a-z0-9\-]{0,39}"
                    value={skillName}
                    placeholder="例如：api-compat-guard"
                    onChange={(e) => setSkillName(e.target.value)}
                  />
                </label>
                <label className="md-field">
                  <span>一句话说明（触发与用途）</span>
                  <input
                    required
                    maxLength={200}
                    value={skillDesc}
                    placeholder="例如：修改公开接口时强制检查向后兼容与文档同步"
                    onChange={(e) => setSkillDesc(e.target.value)}
                  />
                </label>
              </div>
              <label className="md-field">
                <span>执行规范正文（Markdown）</span>
                <textarea
                  className="wf-textarea"
                  required
                  maxLength={8000}
                  value={skillBody}
                  placeholder="写下 Agent 加载此 Skill 后必须遵守的步骤、检查单与禁止项…"
                  onChange={(e) => setSkillBody(e.target.value)}
                />
              </label>
              <div className="fl-edit-actions">
                <button type="button" className="btn" onClick={() => setEditingSkill(false)}>
                  取消
                </button>
                <button type="submit" className="btn btn-primary" disabled={savingSkill}>
                  {savingSkill ? '保存中…' : '保存到 ~/.puffin/skills'}
                </button>
              </div>
            </form>
          )}

          {skills.length === 0 ? (
            <p className="ob-muted">还没有配置 Skill。点击右上角「+ 新建 Skill」沉淀你的高频工程套路。</p>
          ) : (
            <ul className="ks-skill-list">
              {skills.map((sk) => (
                <li key={`${sk.source}-${sk.name}`} className="ks-skill-item">
                  <div className="ks-skill-top">
                    <div className="ks-skill-title">
                      <code>{sk.name}</code>
                      <span className="fl-soft-tag">{sk.source === 'user' ? '用户级' : '仓库级'}</span>
                    </div>
                    {sk.source === 'user' && (
                      <div className="ks-skill-actions">
                        <button type="button" className="btn" onClick={() => openSkillForm(sk)}>
                          编辑
                        </button>
                        <button type="button" className="btn md-del" disabled={savingSkill} onClick={() => void removeSkill(sk.name)}>
                          删除
                        </button>
                      </div>
                    )}
                  </div>
                  <p className="ks-skill-desc">{sk.description}</p>
                  <pre className="ks-skill-body">{sk.body}</pre>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
