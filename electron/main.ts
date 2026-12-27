import { app, BrowserWindow, Menu, ipcMain, dialog } from 'electron'
import { randomUUID } from 'node:crypto'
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

/** The target is replaced in one step, so a crash or a full disk never leaves half a project. */
async function writeFileAtomic(filePath: string, contents: string) {
  // Follow links: renaming over one would replace the link, not the file.
  const target = await fs.promises.realpath(filePath).catch(() => filePath)
  const temp = path.join(path.dirname(target), `.cutknot-${randomUUID()}.tmp`)
  try {
    const handle = await fs.promises.open(temp, 'wx')
    try {
      await handle.writeFile(contents, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await renameOver(temp, target)
  } catch (error) {
    await fs.promises.rm(temp, { force: true }).catch(() => {})
    throw error
  }
}

/** On Windows an antivirus or a sync tool may hold the target for a moment. */
async function renameOver(from: string, to: string) {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await fs.promises.rename(from, to)
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code ?? ''
      if (attempt === 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(code)) throw error
      await new Promise((resolve) => setTimeout(resolve, attempt * 50))
    }
  }
}

function isHarnessRun() {
  return process.env.CUT_KNOT_SMOKE === '1' || Boolean(process.env.CUT_KNOT_SCREENSHOT)
}

/**
 * Since Electron 43 the Open dialog starts in Downloads unless it is given a folder. Files joined
 * together often sit side by side: start again from the last one used, also after a restart.
 */
const lastFolderFile = () => path.join(app.getPath('userData'), 'last-folder.txt')

async function lastFolder() {
  try {
    const folder = await fs.promises.readFile(lastFolderFile(), 'utf8')
    // A network drive that is gone can take 20 s to answer: do not hold the dialog for it.
    const found = await Promise.race([
      fs.promises.stat(folder),
      new Promise<null>((resolve) => setTimeout(resolve, 1000, null)),
    ])
    return found?.isDirectory() ? folder : undefined
  } catch {
    return undefined
  }
}

async function rememberFolder(filePath: string) {
  // Only a convenience: opening the file must work without it.
  await fs.promises.writeFile(lastFolderFile(), path.dirname(filePath), 'utf8').catch(() => {})
}

function registerBridge() {
  ipcMain.handle(IPC.openFile, async (event, options?: OpenFileOptions) => {
    if (process.env.CUT_KNOT_SMOKE === '1' && process.env.CUT_KNOT_SMOKE_FILE) {
      return process.env.CUT_KNOT_SMOKE_FILE
    }

    const win = BrowserWindow.fromWebContents(event.sender)
    const dialogOptions: Electron.OpenDialogOptions = {
      defaultPath: await lastFolder(),
      properties: ['openFile'],
      filters: options?.filters ?? defaultFilters(),
    }
    const result = win
      ? await dialog.showOpenDialog(win, dialogOptions)
      : await dialog.showOpenDialog(dialogOptions)
    const chosen = result.canceled ? undefined : result.filePaths[0]
    if (!chosen) return null
    await rememberFolder(chosen)
    return chosen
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
    if (result.canceled || !result.filePath) return null
    await rememberFolder(result.filePath)
    return result.filePath
  })

  ipcMain.handle(IPC.writeFile, async (_event, filePath: unknown, contents: unknown) => {
    const absolute = assertAbsolutePath(filePath)
    if (typeof contents !== 'string') {
      throw new Error('writeFile contents must be a string')
    }
    await fs.promises.mkdir(path.dirname(absolute), { recursive: true })
    await writeFileAtomic(absolute, contents)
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
    width: 1440,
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

  // The page refuses to unload while work is unsaved; without this the window would just not close.
  win.webContents.on('will-prevent-unload', (event) => {
    const leave =
      isHarnessRun() ||
      dialog.showMessageBoxSync(win, {
        type: 'warning',
        title: 'Cut Knot',
        message: 'Travail non enregistré',
        detail: 'Les changements depuis le dernier enregistrement seront perdus.',
        buttons: ['Quitter sans enregistrer', 'Rester'],
        defaultId: 1,
        cancelId: 1,
        noLink: true,
      }) === 0
    if (leave) event.preventDefault()
  })

  if (process.env.CUT_KNOT_SMOKE === '1') {
    win.webContents.on('render-process-gone', (_event, details) => {
      console.error('render-process-gone', details)
    })
    win.webContents.on('did-fail-load', (_event, code, desc, url) => {
      console.error('did-fail-load', code, desc, url)
    })
    win.webContents.on('console-message', (event) => {
      console.log('renderer:', event.message)
    })
  }

  if (shouldLoadDevServer()) {
    await win.loadURL(rendererUrl())
  } else {
    await win.loadFile(rendererFile())
  }
  await win.webContents.executeJavaScript('document.readyState')

  if (isHarnessRun()) {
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
