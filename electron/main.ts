import { app, BrowserWindow, Menu, ipcMain, dialog } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { IPC } from './ipc.ts'
import { assertAbsolutePath } from './paths.ts'
import { requestAiProposal, type AiHarnessRequest, type AiHarnessResponse } from './groq-client.ts'
import {
  clearGroqApiKey,
  hasGroqApiKey,
  writeGroqApiKey,
} from './secrets.ts'

if (process.env.CUT_KNOT_NO_SANDBOX === '1') {
  app.commandLine.appendSwitch('no-sandbox')
  app.commandLine.appendSwitch('disable-gpu-sandbox')
  app.commandLine.appendSwitch('disable-gpu')
  app.commandLine.appendSwitch('disable-dev-shm-usage')
}

type FileWatchEvent = 'change' | 'rename'

type OpenFileOptions = {
  filters?: { name: string; extensions: string[] }[]
}

type SaveFileOptions = {
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
}

type WatchEntry = {
  watcher: fs.FSWatcher
  sender: Electron.WebContents
}

const watchers = new Map<string, WatchEntry>()

function defaultFilters() {
  return [
    { name: 'CSV / Excel', extensions: ['csv', 'xlsx'] },
    { name: 'CSV', extensions: ['csv'] },
    { name: 'Excel', extensions: ['xlsx'] },
    { name: 'Cut Knot', extensions: ['cutknot'] },
    { name: 'All files', extensions: ['*'] },
  ]
}

function shouldLoadDevServer() {
  return !app.isPackaged && process.env.ELECTRON_LOAD_FILE !== '1'
}

function rendererUrl() {
  return process.env.VITE_DEV_SERVER_URL ?? 'http://127.0.0.1:5173'
}

function preloadPath() {
  return path.join(app.getAppPath(), 'dist-electron', 'preload.cjs')
}

function rendererFile() {
  return path.join(app.getAppPath(), 'dist', 'index.html')
}

function stopWatch(watchId: string) {
  const entry = watchers.get(watchId)
  if (!entry) return
  entry.watcher.close()
  watchers.delete(watchId)
}

function stopWatchesFor(sender: Electron.WebContents) {
  for (const [id, entry] of watchers) {
    if (entry.sender === sender) stopWatch(id)
  }
}

function asWatchEvent(eventType: string): FileWatchEvent {
  if (eventType === 'rename') return 'rename'
  return 'change'
}

function registerBridge() {
  ipcMain.handle(IPC.openFile, async (event, options?: OpenFileOptions) => {
    if (process.env.CUT_KNOT_SMOKE === '1' && process.env.CUT_KNOT_SMOKE_FILE) {
      return process.env.CUT_KNOT_SMOKE_FILE
    }

    const win = BrowserWindow.fromWebContents(event.sender)
    const dialogOptions: Electron.OpenDialogOptions = {
      properties: ['openFile'],
      filters: options?.filters ?? defaultFilters(),
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    if (result.canceled) return null
    return result.filePaths[0] ?? null
  })

  ipcMain.handle(IPC.saveFile, async (event, options?: SaveFileOptions) => {
    if (process.env.CUT_KNOT_SMOKE === '1' && process.env.CUT_KNOT_SMOKE_SAVE) {
      return process.env.CUT_KNOT_SMOKE_SAVE
    }
    const win = BrowserWindow.fromWebContents(event.sender)
    const dialogOptions: Electron.SaveDialogOptions = {
      defaultPath: options?.defaultPath,
      filters: options?.filters ?? [
        { name: 'Cut Knot', extensions: ['cutknot'] },
        { name: 'All files', extensions: ['*'] },
      ],
    }
    const result = win
      ? await dialog.showSaveDialog(win, dialogOptions)
      : await dialog.showSaveDialog(dialogOptions)
    if (result.canceled) return null
    return result.filePath ?? null
  })

  ipcMain.handle(IPC.writeFile, async (_event, filePath: unknown, contents: unknown) => {
    const absolute = assertAbsolutePath(filePath)
    if (typeof contents !== 'string') {
      throw new Error('writeFile contents must be a string')
    }
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true })
    await fs.promises.writeFile(absolute, contents, 'utf8')
    return true
  })

  ipcMain.handle(IPC.readFile, async (_event, filePath: unknown) => {
    const absolute = assertAbsolutePath(filePath)
    // latin1 keeps every byte so the renderer can detect UTF-8 vs Windows-1252 / parse xlsx.
    const buf = await fs.promises.readFile(absolute)
    return buf.toString('latin1')
  })

  ipcMain.handle(IPC.watchFile, async (event, watchId: unknown, filePath: unknown) => {
    if (typeof watchId !== 'string' || watchId.length === 0) {
      throw new Error('watchId is required')
    }
    const absolute = assertAbsolutePath(filePath)
    stopWatch(watchId)

    const watcher = fs.watch(absolute, (eventType) => {
      if (event.sender.isDestroyed() || event.sender.getURL() === '') return
      try {
        event.sender.send(IPC.fileChanged, watchId, asWatchEvent(eventType))
      } catch {
        stopWatch(watchId)
      }
    })

    watcher.on('error', () => {
      stopWatch(watchId)
    })

    watchers.set(watchId, { watcher, sender: event.sender })
    event.sender.once('destroyed', () => stopWatchesFor(event.sender))
  })

  ipcMain.handle(IPC.unwatchFile, async (_event, watchId: unknown) => {
    if (typeof watchId === 'string') stopWatch(watchId)
  })

  ipcMain.handle(IPC.aiRun, async (_event, request: unknown): Promise<AiHarnessResponse> => {
    if (!request || typeof request !== 'object') {
      throw new Error('AI request must be an object')
    }
    const { userMessage, availableColumns, context } = request as {
      userMessage: unknown
      availableColumns: unknown
      context?: unknown
    }
    if (typeof userMessage !== 'string') {
      throw new Error('userMessage must be a string')
    }
    if (!Array.isArray(availableColumns) || !availableColumns.every((c) => typeof c === 'string')) {
      throw new Error('availableColumns must be an array of strings')
    }
    const aiRequest: AiHarnessRequest = {
      userMessage,
      availableColumns,
      context: typeof context === 'string' ? context : undefined,
    }
    return requestAiProposal(aiRequest)
  })

  ipcMain.handle(IPC.aiHasKey, async () => hasGroqApiKey())

  ipcMain.handle(IPC.aiSetKey, async (_event, key: unknown) => {
    if (typeof key !== 'string') throw new Error('key must be a string')
    writeGroqApiKey(key)
    return hasGroqApiKey()
  })

  ipcMain.handle(IPC.aiClearKey, async () => {
    clearGroqApiKey()
    return true
  })
}

async function createWindow() {
  const win = new BrowserWindow({
    title: 'Cut Knot',
    width: 1400,
    height: 900,
    minWidth: 960,
    minHeight: 640,
    backgroundColor: '#f4f4f5',
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: preloadPath(),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
    },
  })

  win.once('ready-to-show', () => {
    win.show()
  })

  if (process.env.CUT_KNOT_SMOKE === '1') {
    win.webContents.on('render-process-gone', (_event, details) => {
      console.error('render-process-gone', details)
    })
    win.webContents.on('did-fail-load', (_event, code, desc, url) => {
      console.error('did-fail-load', code, desc, url)
    })
    win.webContents.on('console-message', (_event, _level, message) => {
      console.log('renderer:', message)
    })
  }

  if (shouldLoadDevServer()) {
    await win.loadURL(rendererUrl())
  } else {
    await win.loadFile(rendererFile())
  }
  await win.webContents.executeJavaScript('document.readyState')

  if (process.env.CUT_KNOT_SMOKE === '1' || process.env.CUT_KNOT_SCREENSHOT) {
    const { runDesktopHarness } = await import('./harness.ts')
    await runDesktopHarness(win)
  }

  return win
}

Menu.setApplicationMenu(null)
registerBridge()

void app.whenReady().then(async () => {
  try {
    await createWindow()
  } catch (error) {
    console.error(error)
    app.exit(1)
    return
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      void createWindow()
    }
  })
})

app.on('window-all-closed', () => {
  for (const id of [...watchers.keys()]) stopWatch(id)
  if (process.platform !== 'darwin') app.quit()
})
