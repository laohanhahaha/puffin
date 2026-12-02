'use strict'
const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, shell } = require('electron')
const { execFileSync, spawn } = require('node:child_process')
const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs')
const http = require('node:http')
const net = require('node:net')
const { homedir } = require('node:os')
const { dirname, join, resolve } = require('node:path')
const { createDesktopServer } = require('./server.cjs')

const REPO_ROOT = resolve(__dirname, '..')
const PUFFIN_HOME = resolve(process.env.PUFFIN_HOME || join(homedir(), '.puffin'))
const DESKTOP_DIR = join(PUFFIN_HOME, 'desktop')
const CONFIG_PATH = join(DESKTOP_DIR, 'config.json')
const WINDOW_STATE_PATH = join(DESKTOP_DIR, 'window-state.json')
const GATEWAY_ENTRY = join(REPO_ROOT, 'gateway', 'dist', 'main.js')
const WEB_DIST = join(REPO_ROOT, 'web', 'dist')

let mainWindow = null
let gatewayChild = null
let uiServer = null
let quitting = false

function readJsonSafe(filePath, fallback) {
  try {
    if (!existsSync(filePath)) return fallback
    return JSON.parse(readFileSync(filePath, 'utf8'))
  } catch {
    return fallback
  }
}

function writeJsonSafe(filePath, value) {
  try {
    mkdirSync(dirname(filePath), { recursive: true })
    writeFileSync(filePath, JSON.stringify(value, null, 2), 'utf8')
  } catch {
    // Non-fatal persistence error.
  }
}

function findFreePort() {
  return new Promise((resolvePort, rejectPort) => {
    const srv = net.createServer()
    srv.unref()
    srv.on('error', rejectPort)
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address()
      const port = typeof addr === 'object' && addr ? addr.port : 0
      srv.close(() => resolvePort(port))
    })
  })
}

function defaultPythonPath() {
  const venv = process.platform === 'win32'
    ? join(REPO_ROOT, '.venv', 'Scripts', 'python.exe')
    : join(REPO_ROOT, '.venv', 'bin', 'python')
  return existsSync(venv) ? venv : undefined
}

function waitForGateway(port, child, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolveReady, rejectReady) => {
    const probe = () => {
      if (child.exitCode !== null) {
        rejectReady(new Error(`Gateway 意外退出（退出码 ${child.exitCode}）。`))
        return
      }
      if (Date.now() > deadline) {
        rejectReady(new Error('等待本地 Gateway 启动超时。'))
        return
      }
      const req = http.get(
        { hostname: '127.0.0.1', port, path: '/api/state', headers: { host: `127.0.0.1:${port}` }, timeout: 1000 },
        (res) => {
          res.resume()
          if (res.statusCode === 200) resolveReady()
          else setTimeout(probe, 150)
        },
      )
      req.on('error', () => setTimeout(probe, 150))
      req.on('timeout', () => {
        req.destroy()
        setTimeout(probe, 150)
      })
    }
    probe()
  })
}

function killGateway() {
  const child = gatewayChild
  gatewayChild = null
  if (!child || !child.pid || child.exitCode !== null) return
  try {
    if (process.platform === 'win32') {
      const sysRoot = process.env.SystemRoot || process.env.SYSTEMROOT || 'C:\\Windows'
      execFileSync(join(sysRoot, 'System32', 'taskkill.exe'), ['/T', '/F', '/PID', String(child.pid)], {
        windowsHide: true,
        stdio: 'ignore',
      })
    } else {
      child.kill('SIGTERM')
    }
  } catch {
    // Ignore if already exited.
  }
}

async function startBackendAndServer() {
  if (!existsSync(GATEWAY_ENTRY)) {
    throw new Error('缺少 gateway/dist/main.js，请先运行 npm --prefix gateway run build。')
  }
  if (!existsSync(join(WEB_DIST, 'index.html'))) {
    throw new Error('缺少 web/dist/index.html，请先运行 VITE_GATEWAY=real npm --prefix web run build。')
  }

  const config = readJsonSafe(CONFIG_PATH, {})
  const gatewayPort = await findFreePort()
  const env = {
    ...process.env,
    PUFFIN_HOME,
    PUFFIN_GATEWAY_PORT: String(gatewayPort),
    PUFFIN_PERSIST_GITHUB_AUTH: process.env.PUFFIN_PERSIST_GITHUB_AUTH ?? (config.persistGithubAuth === false ? '0' : '1'),
  }
  if (!env.PUFFIN_GITHUB_CLIENT_ID && typeof config.githubClientId === 'string' && config.githubClientId.trim()) {
    env.PUFFIN_GITHUB_CLIENT_ID = config.githubClientId.trim()
  }
  if (!env.PUFFIN_REQUIRE_SANDBOX && config.requireSandbox === true) {
    env.PUFFIN_REQUIRE_SANDBOX = '1'
  }
  if (!env.PUFFIN_PYTHON) {
    const py = defaultPythonPath()
    if (py) env.PUFFIN_PYTHON = py
  }

  let stderrLog = ''
  const nodeBin = process.platform === 'win32' ? 'node.exe' : 'node'
  const child = spawn(nodeBin, [GATEWAY_ENTRY], {
    cwd: join(REPO_ROOT, 'gateway'),
    env,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  gatewayChild = child
  child.stdout.on('data', (chunk) => {
    process.stdout.write(`[gateway] ${chunk}`)
  })
  child.stderr.on('data', (chunk) => {
    stderrLog = (stderrLog + chunk.toString('utf8')).slice(-4000)
    process.stderr.write(`[gateway] ${chunk}`)
  })
  child.on('exit', (code) => {
    if (!quitting && gatewayChild === child) {
      dialog.showErrorBox('Puffin Gateway 已停止', `本地网关意外退出（代码 ${code ?? '未知'}）。\n\n${stderrLog}`)
    }
  })

  try {
    await waitForGateway(gatewayPort, child)
  } catch (err) {
    killGateway()
    throw new Error(`${err.message}${stderrLog ? `\n\n${stderrLog}` : ''}`)
  }

  uiServer = createDesktopServer({ distDir: WEB_DIST, gatewayPort })
  const started = await uiServer.start(0)
  console.log(`[puffin-desktop] Gateway on 127.0.0.1:${gatewayPort}, UI on ${started.url}`)
  return started.url
}

function buildMenu(appUrl) {
  const nav = (hash) => {
    if (mainWindow && !mainWindow.isDestroyed()) {
      void mainWindow.loadURL(`${appUrl}${hash}`)
    }
  }
  const template = [
    {
      label: '文件',
      submenu: [
        { label: '新任务', accelerator: 'CmdOrCtrl+N', click: () => nav('#/new') },
        { label: '模型配置', click: () => nav('#/settings/models') },
        { label: '设置', accelerator: 'CmdOrCtrl+,', click: () => nav('#/settings') },
        { type: 'separator' },
        {
          label: '打开数据目录',
          click: () => void shell.openPath(PUFFIN_HOME),
        },
        { type: 'separator' },
        { label: '退出', accelerator: 'CmdOrCtrl+Q', role: 'quit' },
      ],
    },
    {
      label: '编辑',
      submenu: [
        { label: '撤销', role: 'undo' },
        { label: '重做', role: 'redo' },
        { type: 'separator' },
        { label: '剪切', role: 'cut' },
        { label: '复制', role: 'copy' },
        { label: '粘贴', role: 'paste' },
        { label: '全选', role: 'selectAll' },
      ],
    },
    {
      label: '视图',
      submenu: [
        { label: '刷新', accelerator: 'CmdOrCtrl+R', role: 'reload' },
        { label: '强制刷新', accelerator: 'CmdOrCtrl+Shift+R', role: 'forceReload' },
        { type: 'separator' },
        { label: '重置缩放', role: 'resetZoom' },
        { label: '放大', role: 'zoomIn' },
        { label: '缩小', role: 'zoomOut' },
        { type: 'separator' },
        { label: '开发者工具', accelerator: 'F12', role: 'toggleDevTools' },
      ],
    },
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

const TITLE_BAR_HEIGHT = 38

function titleBarOverlayFor(theme = 'dark', paperTone = 'matte') {
  const dark = theme !== 'light'
  if (dark) return { color: '#0f1115', symbolColor: '#b4bcc9', height: TITLE_BAR_HEIGHT }
  const toneBg = {
    matte: '#f2f3f5',
    mist: '#f5f6f8',
    stone: '#f2f1ed',
    white: '#ffffff',
  }
  return { color: toneBg[paperTone] ?? '#f2f3f5', symbolColor: '#2a2f3a', height: TITLE_BAR_HEIGHT }
}

function createWindow(appUrl) {
  const saved = readJsonSafe(WINDOW_STATE_PATH, { width: 1320, height: 840 })
  const iconPath = join(__dirname, 'assets', process.platform === 'win32' ? 'puffin.ico' : 'puffin.png')

  nativeTheme.themeSource = 'dark'

  const win = new BrowserWindow({
    title: 'Puffin',
    width: Math.max(900, Number(saved.width) || 1320),
    height: Math.max(620, Number(saved.height) || 840),
    ...(Number.isFinite(saved.x) && Number.isFinite(saved.y) ? { x: saved.x, y: saved.y } : {}),
    minWidth: 900,
    minHeight: 620,
    backgroundColor: '#0f1115',
    icon: existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlayFor('dark', 'matte'),
    trafficLightPosition: { x: 12, y: 11 },
    show: true,
    webPreferences: {
      preload: join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  if (saved.maximized) win.maximize()

  const persistBounds = () => {
    if (win.isDestroyed()) return
    const maximized = win.isMaximized()
    const bounds = maximized ? win.getNormalBounds() : win.getBounds()
    writeJsonSafe(WINDOW_STATE_PATH, { ...bounds, maximized })
  }

  let saveTimer = null
  const scheduleSave = () => {
    clearTimeout(saveTimer)
    saveTimer = setTimeout(persistBounds, 300)
  }
  win.on('resize', scheduleSave)
  win.on('move', scheduleSave)
  win.on('close', persistBounds)
  win.on('app-command', (_event, cmd) => {
    const nav = win.webContents.navigationHistory
    if (cmd === 'browser-backward') {
      if (nav?.canGoBack()) nav.goBack()
      else if (win.webContents.canGoBack()) win.webContents.goBack()
    } else if (cmd === 'browser-forward') {
      if (nav?.canGoForward()) nav.goForward()
      else if (win.webContents.canGoForward()) win.webContents.goForward()
    }
  })

  const appOrigin = new URL(appUrl).origin
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (event, url) => {
    try {
      if (new URL(url).origin !== appOrigin) {
        event.preventDefault()
        if (/^https?:\/\//i.test(url)) void shell.openExternal(url)
      }
    } catch {
      event.preventDefault()
    }
  })

  win.once('ready-to-show', () => {
    win.show()
    win.focus()
  })
  void win.loadURL(appUrl)
  mainWindow = win
}

const gotLock = app.requestSingleInstanceLock()
if (!gotLock) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.focus()
  })

  app.whenReady().then(async () => {
    ipcMain.on('puffin:titlebar-theme', (_event, opts) => {
      if (!mainWindow || mainWindow.isDestroyed() || process.platform === 'darwin') return
      const nextTheme = opts && opts.theme === 'light' ? 'light' : 'dark'
      const nextTone = opts && typeof opts.paperTone === 'string' ? opts.paperTone : 'matte'
      try {
        mainWindow.setTitleBarOverlay(titleBarOverlayFor(nextTheme, nextTone))
      } catch {
        // Ignore on platforms where titleBarOverlay is unavailable.
      }
    })
    try {
      const appUrl = await startBackendAndServer()
      buildMenu(appUrl)
      createWindow(appUrl)
    } catch (err) {
      dialog.showErrorBox('启动 Puffin 失败', err instanceof Error ? err.message : String(err))
      quitting = true
      killGateway()
      app.quit()
    }
  })

  app.on('before-quit', () => {
    quitting = true
    if (uiServer) void uiServer.stop()
    killGateway()
  })

  app.on('window-all-closed', () => {
    quitting = true
    if (uiServer) void uiServer.stop()
    killGateway()
    app.quit()
  })
}
