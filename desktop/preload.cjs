'use strict'
const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('puffinDesktop', {
  isDesktop: true,
  platform: process.platform,
  setTitleBarTheme(opts) {
    ipcRenderer.send('puffin:titlebar-theme', opts)
  },
})
