/** Renderer-facing desktop bridge. Present only inside Electron. */

export type FileWatchEvent = 'change' | 'rename'

export type OpenFileFilter = {
  name: string
  extensions: string[]
}

export type OpenFileOptions = {
  filters?: OpenFileFilter[]
}

export type SaveFileOptions = {
  defaultPath?: string
  filters?: OpenFileFilter[]
}

export type AiHarnessRequest = {
  userMessage: string
  availableColumns: string[]
  context?: string
}

export type AiHarnessResponse = {
  proposal: unknown
  raw?: unknown
  deterministic: boolean
  unconfigured?: boolean
}

export type CutKnotBridge = {
  /** Native file picker. Returns an absolute path or null. */
  openFile: (options?: OpenFileOptions) => Promise<string | null>
  /** Native save dialog. Returns an absolute path or null. */
  saveFile: (options?: SaveFileOptions) => Promise<string | null>
  /** Write UTF-8 text to an absolute path, in one step: on failure the old file is untouched. */
  writeFile: (filePath: string, contents: string) => Promise<boolean>
  /**
   * Read a file by absolute path as a latin1 binary string (one char per byte).
   * The main process does not decode UTF-8; Source detects BOM / strict UTF-8
   * and falls back to Windows-1252. XLSX is parsed from the raw bytes.
   */
  readFile: (filePath: string) => Promise<string>
  /** Watch an absolute path; callback fires when the file changes on disk. Returns unwatch. */
  watchFile: (
    filePath: string,
    onEvent: (event: FileWatchEvent) => void,
  ) => () => void
  /** AI harness + encrypted Groq key management. */
  ai: {
    run: (request: AiHarnessRequest) => Promise<AiHarnessResponse>
    hasKey: () => Promise<boolean>
    setKey: (key: string) => Promise<boolean>
    clearKey: () => Promise<boolean>
  }
}
