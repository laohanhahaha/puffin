import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { enabledLabsCount, resetSettings, updateSettings, useSettings, type DensityMode, type PaperTone, type ThemeMode } from '../settings'
import { gateway, href, realMode, setWorkspace, useGateway, type SettingsSection } from '../store'
import type { ApprovalMode, GatewayRuntimeSettings, TestLockMode } from '../types'
import { GitHubConnection } from './GitHubConnection'
import { ModelsSettings } from './ModelsSettings'

const NAV: { id: SettingsSection; label: string; desc: string }[] = [
  { id: 'appearance', label: '外观与界面', desc: '主题、字号密度与步骤展开方式' },
  { id: 'labs', label: '实验性功能', desc: '默认关闭，不影响正常流程与开销' },
  { id: 'models', label: '模型配置', desc: '添加官方或中转模型，设置默认工作模型' },
  { id: 'tasks', label: '任务与审批', desc: '新任务默认值、快捷键与桌面通知' },
  { id: 'workspace', label: '工作空间与同步', desc: '默认仓库、启动同步与 GitHub 连接' },
  { id: 'gateway', label: '网关与安全', desc: '只读运行策略、白名单与模型环境' },
]

const THEMES: { id: ThemeMode; label: string }[] = [
  { id: 'dark', label: '深色' },
  { id: 'light', label: '浅色' },
  { id: 'system', label: '跟随系统' },
]

const PAPER_TONES: { id: PaperTone; label: string; swatch: string }[] = [
  { id: 'matte', label: 'E-Ink 雾灰', swatch: '#f2f3f5' },
  { id: 'mist', label: '冷雾降眩', swatch: '#f5f6f8' },
  { id: 'stone', label: '暖石棉纸', swatch: '#f2f1ed' },
  { id: 'white', label: '高对比纯白', swatch: '#ffffff' },
]

const DENSITIES: { id: DensityMode; label: string }[] = [
  { id: 'compact', label: '紧凑' },
  { id: 'standard', label: '标准' },
  { id: 'comfortable', label: '舒适' },
]

const APPROVAL_MODES: { id: ApprovalMode; label: string; hint: string }[] = [
  { id: 'ask', label: '每步确认', hint: '计划和发布前都停下来等你批准' },
  { id: 'auto', label: '自动推进', hint: '计划自动放行，发布由勾选决定' },
  { id: 'never', label: '只在本地提交', hint: '不推送、不开 PR，改动留在 worktree' },
]

const TEST_LOCK_MODES: { id: TestLockMode; label: string; hint: string }[] = [
  { id: 'audit', label: '仅提醒', hint: '在审阅页标出警告，不拦推送' },
  { id: 'strict', label: '拦截推送', hint: '发现问题时禁止推送和提 PR' },
  { id: 'off', label: '关闭', hint: '仅运行常规测试' },
]

const SPEEDS = [0.5, 1, 2, 4]

function notificationState(): NotificationPermission | 'unsupported' {
  if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported'
  return window.Notification.permission
}

export function SettingsPage({ section }: { section: SettingsSection }) {
  const settings = useSettings()
  const { repos, allowlist, connected, speed } = useGateway()
  const [runtime, setRuntime] = useState<GatewayRuntimeSettings>()
  const [runtimeError, setRuntimeError] = useState('')
  const [loadingRuntime, setLoadingRuntime] = useState(false)
  const [notifPerm, setNotifPerm] = useState<NotificationPermission | 'unsupported'>(() => notificationState())
  const [resetNote, setResetNote] = useState('')

  const refreshRuntime = useCallback(async () => {
    if (!gateway.getSettings) return
    setLoadingRuntime(true)
    setRuntimeError('')
    try {
      setRuntime(await gateway.getSettings())
    } catch (error) {
      setRuntimeError(error instanceof Error ? error.message : '无法读取网关设置。')
    } finally {
      setLoadingRuntime(false)
    }
  }, [])

  useEffect(() => {
    if (!gateway.getSettings) return
    let cancelled = false
    void gateway
      .getSettings()
      .then((data) => {
        if (!cancelled) {
          setRuntime(data)
          setRuntimeError('')
        }
      })
      .catch((error) => {
        if (!cancelled) setRuntimeError(error instanceof Error ? error.message : '无法读取网关设置。')
      })
    return () => {
      cancelled = true
    }
  }, [repos.length])

  const toggleNotifications = async (enabled: boolean) => {
    if (!enabled) {
      updateSettings({ desktopNotifications: false })
      return
    }
    const perm = notificationState()
    setNotifPerm(perm)
    if (perm === 'unsupported') return
    if (perm === 'granted') {
      updateSettings({ desktopNotifications: true })
      return
    }
    if (perm === 'default') {
      try {
        const result = await window.Notification.requestPermission()
        setNotifPerm(result)
        updateSettings({ desktopNotifications: result === 'granted' })
      } catch {
        updateSettings({ desktopNotifications: false })
      }
    }
  }

  const handleReset = () => {
    resetSettings()
    setWorkspace(undefined)
    setResetNote('已恢复所有本地偏好设置和默认工作空间。')
  }

  const bodyRef = useRef<HTMLDivElement>(null)
  const sectionRefs = useRef<Partial<Record<SettingsSection, HTMLElement | null>>>({})
  const firstScroll = useRef(true)
  const [spy, setSpy] = useState<SettingsSection>(section)

  const scrollToSection = useCallback((id: SettingsSection, smooth = true) => {
    const body = bodyRef.current
    const el = sectionRefs.current[id]
    if (!body || !el) return
    const top = body.scrollTop + el.getBoundingClientRect().top - body.getBoundingClientRect().top - 12
    body.scrollTo({ top: Math.max(0, top), behavior: smooth ? 'smooth' : 'auto' })
  }, [])

  useEffect(() => {
    scrollToSection(section, !firstScroll.current)
    firstScroll.current = false
  }, [section, scrollToSection])

  const onScroll = () => {
    const body = bodyRef.current
    if (!body) return
    const threshold = body.getBoundingClientRect().top + 96
    let current: SettingsSection = NAV[0].id
    for (const item of NAV) {
      const el = sectionRefs.current[item.id]
      if (el && el.getBoundingClientRect().top <= threshold) current = item.id
    }
    if (body.scrollTop + body.clientHeight >= body.scrollHeight - 4) current = NAV[NAV.length - 1].id
    setSpy((prev) => (prev === current ? prev : current))
  }

  const sectionProps = (id: SettingsSection) => ({
    id: `st-sec-${id}`,
    className: 'st-section',
    'aria-labelledby': `st-sec-${id}-title`,
    ref: (el: HTMLElement | null) => {
      sectionRefs.current[id] = el
    },
  })

  const sectionHead = (id: SettingsSection, extra?: ReactNode) => {
    const item = NAV.find((n) => n.id === id) ?? NAV[0]
    return (
      <header className="st-head">
        <div>
          <h2 id={`st-sec-${id}-title`}>{item.label}</h2>
          <p>{item.desc}</p>
        </div>
        {extra}
      </header>
    )
  }

  return (
    <section className="t st-shell" aria-label="设置">
      <div className="st-wrap">
        <aside className="st-nav" aria-label="设置分类">
          <h1>设置</h1>
          <div className="st-tabs">
            {NAV.map((item) => (
              <a
                key={item.id}
                className="st-tab"
                href={href({ view: 'settings', section: item.id })}
                aria-current={spy === item.id ? 'page' : undefined}
                title={item.desc}
                onClick={() => scrollToSection(item.id)}
              >
                <span>{item.label}</span>
              </a>
            ))}
          </div>
          <div className="st-nav-foot">
            <dl className="st-nav-status">
              <dt>网关</dt>
              <dd>
                <span className="st-nav-dot" data-on={realMode ? connected : true} aria-hidden />
                {realMode ? (connected ? '已连接' : '重连中') : '演示模式'}
              </dd>
              <dt>模型</dt>
              <dd title={runtime?.model}>{runtime?.modelName ?? runtime?.model ?? (realMode ? '读取中…' : 'mock-script')}</dd>
              <dt>仓库</dt>
              <dd>{runtime?.repoSummary.total ?? repos.length} 个</dd>
            </dl>
            <div className="st-nav-meta">
              <span>Puffin</span>
              <code>v0.1.0</code>
            </div>
          </div>
        </aside>

        <div className="st-body" ref={bodyRef} onScroll={onScroll}>
          <section {...sectionProps('appearance')}>
            {sectionHead('appearance')}
            <div className="st-group">
              <div className="st-row">
                <div className="st-info">
                  <strong>主题外观</strong>
                  <small>切换全局配色；「跟随系统」会随操作系统浅色/深色模式实时变化。</small>
                </div>
                <div className="st-seg" role="group" aria-label="主题外观">
                  {THEMES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={settings.theme === item.id}
                      onClick={() => updateSettings({ theme: item.id })}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              {settings.theme !== 'dark' && (
                <div className="st-row">
                  <div className="st-info">
                    <strong>浅色护眼底色</strong>
                    <small>浅色模式下微调漫反射画布色温，降低长时间审阅 Diff 与长文本时的眩光疲劳。</small>
                  </div>
                  <div className="st-paper-swatches" role="group" aria-label="浅色护眼底色">
                    {PAPER_TONES.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        className="st-paper-btn"
                        aria-pressed={settings.paperTone === item.id}
                        onClick={() => updateSettings({ paperTone: item.id })}
                      >
                        <span className="st-paper-dot" style={{ background: item.swatch }} aria-hidden />
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="st-row">
                <div className="st-info">
                  <strong>界面密度</strong>
                  <small>调整正文与辅助信息字号及行高，立即作用于对话、审阅和侧栏。</small>
                </div>
                <div className="st-seg" role="group" aria-label="界面密度">
                  {DENSITIES.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      aria-pressed={settings.density === item.id}
                      onClick={() => updateSettings({ density: item.id })}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>

              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>默认展开阶段步骤明细</strong>
                  <small>开启后，对话线程中已完成的阶段也会自动展开每一步工具调用记录。</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.expandStepsByDefault}
                  onChange={(e) => updateSettings({ expandStepsByDefault: e.target.checked })}
                />
              </label>
            </div>
          </section>

          <section {...sectionProps('labs')}>
            {sectionHead(
              'labs',
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                <button
                  type="button"
                  className="btn"
                  disabled={enabledLabsCount(settings) === 3}
                  onClick={() =>
                    updateSettings({
                      expTestLock: true,
                      expBlindReview: true,
                      expWorktreeArena: true,
                    })
                  }
                >
                  一键开启全部
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={enabledLabsCount(settings) === 0}
                  onClick={() =>
                    updateSettings({
                      expTestLock: false,
                      expBlindReview: false,
                      expWorktreeArena: false,
                    })
                  }
                >
                  全部恢复关闭
                </button>
              </div>,
            )}
            <div className="st-group">
              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>防偷改测试</strong>
                  <small>提交前复跑旧测试，揪出偷改断言或无效假测试。</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.expTestLock}
                  onChange={(e) => updateSettings({ expTestLock: e.target.checked })}
                />
              </label>
              {settings.expTestLock && (
                <div className="st-row">
                  <div className="st-info">
                    <strong>异常时处理</strong>
                    <small>{TEST_LOCK_MODES.find((m) => m.id === settings.defaultTestLock)?.hint}</small>
                  </div>
                  <select
                    className="st-select"
                    aria-label="异常时处理"
                    value={settings.defaultTestLock === 'off' ? 'audit' : settings.defaultTestLock}
                    onChange={(e) => updateSettings({ defaultTestLock: e.target.value as TestLockMode })}
                  >
                    <option value="audit">仅提醒</option>
                    <option value="strict">拦截推送</option>
                  </select>
                </div>
              )}

              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>独立模型审代码</strong>
                  <small>用另一个模型只看代码改动做审查，不看对话过程。</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.expBlindReview}
                  onChange={(e) => updateSettings({ expBlindReview: e.target.checked })}
                />
              </label>
              {settings.expBlindReview && (
                <div className="st-row">
                  <div className="st-info">
                    <strong>打回时处理</strong>
                    <small>审查不通过时选择仅提醒或拦截推送。</small>
                  </div>
                  <select
                    className="st-select"
                    aria-label="打回时处理"
                    value={settings.defaultBlindReview === 'off' ? 'audit' : settings.defaultBlindReview}
                    onChange={(e) => updateSettings({ defaultBlindReview: e.target.value as TestLockMode })}
                  >
                    <option value="audit">仅提醒</option>
                    <option value="strict">拦截推送</option>
                  </select>
                </div>
              )}

              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>双模型对比</strong>
                  <small>
                    同一任务同时跑两个模型，左右对比结果后择优。
                    {settings.expWorktreeArena && (
                      <>
                        {' '}
                        <a href="#/arena">打开 ↗</a>
                      </>
                    )}
                  </small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.expWorktreeArena}
                  onChange={(e) => updateSettings({ expWorktreeArena: e.target.checked })}
                />
              </label>
            </div>
          </section>

          <section {...sectionProps('models')}>
            {sectionHead('models')}
            <ModelsSettings />
          </section>

          <section {...sectionProps('tasks')}>
            {sectionHead('tasks')}
            <div className="st-group">
              <div className="st-row">
                <div className="st-info">
                  <strong>新任务默认审批方式</strong>
                  <small>{APPROVAL_MODES.find((m) => m.id === settings.defaultApprovalMode)?.hint}</small>
                </div>
                <select
                  className="st-select"
                  aria-label="新任务默认审批方式"
                  value={settings.defaultApprovalMode}
                  onChange={(e) => updateSettings({ defaultApprovalMode: e.target.value as ApprovalMode })}
                >
                  {APPROVAL_MODES.map((m) => (
                    <option key={m.id} value={m.id}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </div>

              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>自动推进时默认勾选「通过后开 PR / MR」</strong>
                  <small>仅在审批方式为「自动推进」且目标仓库可写时生效。</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.defaultAutoPublish}
                  onChange={(e) => updateSettings({ defaultAutoPublish: e.target.checked })}
                />
              </label>

              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>启用审批快捷键（Y / N）</strong>
                  <small>有待审批卡片时按 Y 批准、按 N 拒绝；焦点在输入框内时自动屏蔽。</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.approvalShortcuts}
                  onChange={(e) => updateSettings({ approvalShortcuts: e.target.checked })}
                />
              </label>

              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>审批到达时发送浏览器桌面通知</strong>
                  <small>
                    {notifPerm === 'unsupported'
                      ? '当前浏览器不支持桌面通知。'
                      : notifPerm === 'denied'
                        ? '浏览器已禁用本站通知权限，请在地址栏设置中重新允许。'
                        : '当新的计划、工具或发布审批出现时弹出系统通知。'}
                  </small>
                </div>
                <input
                  type="checkbox"
                  disabled={notifPerm === 'unsupported' || notifPerm === 'denied'}
                  checked={settings.desktopNotifications && notifPerm === 'granted'}
                  onChange={(e) => void toggleNotifications(e.target.checked)}
                />
              </label>
            </div>
          </section>

          <section {...sectionProps('workspace')}>
            {sectionHead('workspace')}
            <div className="st-group">
              <label className="st-row st-check-row">
                <div className="st-info">
                  <strong>启动页面时自动同步最新仓库列表</strong>
                  <small>已连接 GitHub App 时，每次打开页面自动调用同步接口刷新侧栏工作空间。</small>
                </div>
                <input
                  type="checkbox"
                  checked={settings.autoSyncOnStart}
                  onChange={(e) => updateSettings({ autoSyncOnStart: e.target.checked })}
                />
              </label>

              <div className="st-row">
                <div className="st-info">
                  <strong>默认打开的工作空间</strong>
                  <small>未记录上次选中的工作空间时，优先切入这里指定的仓库。</small>
                </div>
                <select
                  className="st-select"
                  aria-label="默认打开的工作空间"
                  value={settings.defaultWorkspace}
                  onChange={(e) => {
                    const value = e.target.value
                    updateSettings({ defaultWorkspace: value })
                    setWorkspace(value || undefined)
                  }}
                >
                  <option value="">全部仓库</option>
                  {repos.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.id}
                    </option>
                  ))}
                </select>
              </div>

              <div className="st-card">
                <div className="st-info">
                  <strong>GitHub App 账户连接</strong>
                  <small>
                    {realMode
                      ? '通过设备授权码连接你的 GitHub App，仅申请 Contents / Pull requests / Issues 读写与 Metadata 只读权限。'
                      : '当前为离线演示模式，不连接外部 GitHub 账号。'}
                  </small>
                </div>
                {realMode && <GitHubConnection />}
              </div>

              <div className="st-row">
                <div className="st-info">
                  <strong>重置本地偏好设置</strong>
                  <small>{resetNote || '将主题、密度、审批默认值与本地工作空间记忆恢复为初始状态，不影响网关历史记录。'}</small>
                </div>
                <button type="button" className="btn" onClick={handleReset}>
                  恢复默认
                </button>
              </div>
            </div>
          </section>

          <section {...sectionProps('gateway')}>
            {sectionHead('gateway')}
            <div className="st-group">
              <div className="st-card">
                <div className="st-card-head">
                  <strong>运行环境状态（只读）</strong>
                  <button type="button" className="btn" disabled={loadingRuntime} onClick={() => void refreshRuntime()}>
                    {loadingRuntime ? '刷新中…' : '刷新状态'}
                  </button>
                </div>
                {runtimeError && <p className="st-alert" role="alert">{runtimeError}</p>}
                <dl className="rp-kv">
                  <dt>连接状态</dt>
                  <dd>{realMode ? (connected ? '已连接本地 Gateway' : 'Gateway 未连接，正在重连') : '离线演示模式（未连接 Gateway）'}</dd>
                  <dt>模型提供方</dt>
                  <dd>
                    <code>{runtime?.provider ?? (realMode ? '读取中…' : 'mock-script')}</code>
                    {runtime?.model && <span className="dim">模型：{runtime.model}</span>}
                    {runtime?.modelName && <span className="dim">（默认配置：{runtime.modelName}）</span>}
                    {runtime?.baseUrl && <span className="dim">{runtime.baseUrl}</span>}
                    <a className="ws-detail-link" href={href({ view: 'settings', section: 'models' })}>
                      管理模型（{runtime?.modelCount ?? 0}）
                    </a>
                  </dd>
                  <dt>执行隔离</dt>
                  <dd>{runtime?.requireSandbox ? '强制 Docker 隔离（PUFFIN_REQUIRE_SANDBOX=1）' : '按项目配置（默认宿主机执行）'}</dd>
                  <dt>会话持久化</dt>
                  <dd>
                    {runtime?.sessionPersistenceMode === 'sandbox'
                      ? '磁盘受限权限文件（Docker 沙箱模式，重启自动恢复）'
                      : runtime?.sessionPersistenceMode === 'host_opt_in' || runtime?.sessionPersistence === 'disk'
                        ? '磁盘受限权限文件（本机个人模式已开启，请仅操作受信任仓库）'
                        : '仅保存在内存中（重启需重新登录）'}
                  </dd>
                  <dt>托管凭据</dt>
                  <dd>
                    GitHub App：{runtime?.githubConfigured ? '已配置 Client ID' : '未配置'} · GitLab Token：{runtime?.gitlabConfigured ? '已配置' : '未配置'}
                  </dd>
                  <dt>仓库分布</dt>
                  <dd>
                    共 {runtime?.repoSummary.total ?? repos.length} 个（GitHub {runtime?.repoSummary.github ?? 0}，GitLab {runtime?.repoSummary.gitlab ?? 0}，本地 {runtime?.repoSummary.local ?? 0}，账户同步 {runtime?.repoSummary.synced ?? 0}）
                  </dd>
                  <dt>白名单规则</dt>
                  <dd>
                    {(runtime?.allowlist ?? allowlist).length > 0 ? (
                      (runtime?.allowlist ?? allowlist).map((rule) => <code key={rule}>{rule}</code>)
                    ) : (
                      <span className="dim">未配置或等待账户同步</span>
                    )}
                  </dd>
                </dl>
                <p className="st-footnote">安全边界：API 密钥、白名单规则和 Docker 隔离策略由网关环境变量与项目配置控制，浏览器端只读展示且不传输凭据。</p>
              </div>

              {!realMode && (
                <div className="st-row">
                  <div className="st-info">
                    <strong>演示剧本回放速度</strong>
                    <small>仅影响离线演示模式下的模拟步骤推进节奏。</small>
                  </div>
                  <div className="st-seg" role="group" aria-label="演示剧本回放速度">
                    {SPEEDS.map((value) => (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={speed === value}
                        onClick={() => gateway.setSpeed(value)}
                      >
                        {value}x
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </section>
        </div>
      </div>
    </section>
  )
}
