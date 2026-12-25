import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { IPC } from './ipc.ts'

type FileWatchEvent = 'change' | 'rename'

type OpenFileOptions = {
  filters?: { name: string; extensions: string[] }[]
}

type SaveFileOptions = {
  defaultPath?: string
  filters?: { name: string; extensions: string[] }[]
}

type AiHarnessRequest = {
  userMessage: string
  availableColumns: string[]
  context?: string
}

type AiHarnessResponse = {
  proposal: unknown
  raw?: unknown
  deterministic: boolean
  unconfigured?: boolean
}

const cutknot = {
  openFile: (options?: OpenFileOptions): Promise<string | null> => {
    return ipcRenderer.invoke(IPC.openFile, options) as Promise<string | null>
  },

  saveFile: (options?: SaveFileOptions): Promise<string | null> => {
    return ipcRenderer.invoke(IPC.saveFile, options) as Promise<string | null>
  },

  writeFile: (filePath: string, contents: string): Promise<boolean> => {
    return ipcRenderer.invoke(IPC.writeFile, filePath, contents) as Promise<boolean>
  },

  readFile: (filePath: string): Promise<string> => {
    return ipcRenderer.invoke(IPC.readFile, filePath) as Promise<string>
  },

  watchFile: (
    filePath: string,
    onEvent: (event: FileWatchEvent) => void,
  ): (() => void) => {
    const watchId = crypto.randomUUID()
    void ipcRenderer.invoke(IPC.watchFile, watchId, filePath)

    const handler = (
      _event: IpcRendererEvent,
      id: string,
      watchEvent: FileWatchEvent,
    ) => {
      if (id === watchId) onEvent(watchEvent)
    }

    ipcRenderer.on(IPC.fileChanged, handler)

    return () => {
      void ipcRenderer.invoke(IPC.unwatchFile, watchId)
      ipcRenderer.removeListener(IPC.fileChanged, handler)
    }
  },

  ai: {
    run: (request: AiHarnessRequest): Promise<AiHarnessResponse> => {
      return ipcRenderer.invoke(IPC.aiRun, request) as Promise<AiHarnessResponse>
    },
    hasKey: (): Promise<boolean> => {
      return ipcRenderer.invoke(IPC.aiHasKey) as Promise<boolean>
    },
    setKey: (key: string): Promise<boolean> => {
      return ipcRenderer.invoke(IPC.aiSetKey, key) as Promise<boolean>
    },
    clearKey: (): Promise<boolean> => {
      return ipcRenderer.invoke(IPC.aiClearKey) as Promise<boolean>
    },
  },
}

contextBridge.exposeInMainWorld('cutknot', cutknot)
