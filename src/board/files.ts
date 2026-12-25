import { bytesFromBinaryString, decodeCsvBytes, parseCsv } from '../csv/index.ts'
import { encodeCsvBytes, engineDispatch, isXlsxFileName } from '../engine/index.ts'
import { fileBaseName, isCsvFileName, isSpreadsheetFileName } from './model.ts'

export type LoadedCsv = {
  name: string
  cells?: string[][]
  error?: string
  filePath?: string
}

function parseOrError(name: string, text: string, filePath?: string): LoadedCsv {
  try {
    return { name, cells: parseCsv(text), filePath }
  } catch (error) {
    const message = error instanceof Error ? error.message : 'Fichier illisible'
    return { name, error: message, filePath }
  }
}

export function decodeFileBytes(bytes: Uint8Array): string {
  return decodeCsvBytes(bytes)
}

export function loadedFromBytes(name: string, bytes: Uint8Array, filePath?: string): LoadedCsv {
  if (isXlsxFileName(name)) {
    try {
      const result = engineDispatch({
        op: 'load_xlsx_bytes',
        bytesBase64: encodeCsvBytes(bytes),
      })
      if (!result.ok || result.op !== 'load_xlsx_bytes') {
        return { name, error: result.log || 'Fichier .xlsx illisible', filePath }
      }
      return { name, cells: result.cells, filePath }
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Fichier .xlsx illisible'
      return { name, error: message, filePath }
    }
  }
  if (!isCsvFileName(name)) {
    return { name, error: 'Fichier illisible', filePath }
  }
  return parseOrError(name, decodeCsvBytes(bytes), filePath)
}

/** @deprecated Prefer loadedFromBytes — kept for Board compat. */
export function loadedCsvFromBytes(name: string, bytes: Uint8Array, filePath?: string): LoadedCsv {
  return loadedFromBytes(name, bytes, filePath)
}

export function loadedCsvFromBinaryString(name: string, binary: string, filePath?: string): LoadedCsv {
  return loadedFromBytes(name, bytesFromBinaryString(binary), filePath)
}

export async function readCsvFromPath(filePath: string): Promise<LoadedCsv> {
  const api = window.cutknot
  if (!api) {
    return { name: fileBaseName(filePath), error: 'Fichier illisible', filePath }
  }
  try {
    const binary = await api.readFile(filePath)
    return loadedCsvFromBinaryString(fileBaseName(filePath), binary, filePath)
  } catch {
    return { name: fileBaseName(filePath), error: 'Fichier illisible', filePath }
  }
}

function pickBrowserFile(accept: string): Promise<LoadedCsv | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => {
      const file = input.files?.[0]
      if (!file) {
        resolve(null)
        return
      }
      void file.arrayBuffer().then((buffer) => {
        resolve(loadedFromBytes(file.name, new Uint8Array(buffer)))
      })
    })
    input.click()
  })
}

export async function pickCsvFile(): Promise<LoadedCsv | null> {
  const api = window.cutknot
  if (api) {
    const filePath = await api.openFile({
      filters: [
        { name: 'CSV / Excel', extensions: ['csv', 'xlsx'] },
        { name: 'CSV', extensions: ['csv'] },
        { name: 'Excel', extensions: ['xlsx'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (!filePath) return null
    return readCsvFromPath(filePath)
  }
  return pickBrowserFile('.csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
}

export async function loadedCsvFromFile(file: File): Promise<LoadedCsv> {
  const buffer = await file.arrayBuffer()
  const loaded = loadedFromBytes(file.name, new Uint8Array(buffer))
  return { ...loaded, filePath: undefined }
}

export function droppedCsvFiles(list: FileList | File[] | null | undefined): File[] {
  if (!list) return []
  return [...list].filter((file) => isSpreadsheetFileName(file.name))
}

export async function saveTextFile(
  contents: string,
  options: { defaultPath?: string; filters?: { name: string; extensions: string[] }[] },
): Promise<string | null> {
  const api = window.cutknot
  if (!api?.saveFile || !api.writeFile) {
    // Browser fallback: download
    const blob = new Blob([contents], { type: 'application/json' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = options.defaultPath ?? 'project.cutknot'
    a.click()
    URL.revokeObjectURL(url)
    return options.defaultPath ?? 'project.cutknot'
  }
  const filePath = await api.saveFile(options)
  if (!filePath) return null
  await api.writeFile(filePath, contents)
  return filePath
}

export async function openTextFile(
  filters: { name: string; extensions: string[] }[],
): Promise<{ path: string; text: string } | null> {
  const api = window.cutknot
  if (!api) return null
  const filePath = await api.openFile({ filters })
  if (!filePath) return null
  const binary = await api.readFile(filePath)
  // Project JSON is UTF-8; latin1 round-trip preserves bytes for TextDecoder.
  const bytes = bytesFromBinaryString(binary)
  const text = new TextDecoder('utf-8').decode(bytes)
  return { path: filePath, text }
}
