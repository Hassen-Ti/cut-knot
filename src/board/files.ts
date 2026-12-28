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

function pickFile(accept: string): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input')
    input.type = 'file'
    input.accept = accept
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null))
    input.addEventListener('cancel', () => resolve(null))
    input.click()
  })
}

async function pickBrowserFile(accept: string): Promise<LoadedCsv | null> {
  const file = await pickFile(accept)
  return file ? loadedCsvFromFile(file) : null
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
  try {
    const loaded = loadedFromBytes(file.name, new Uint8Array(await file.arrayBuffer()))
    return { ...loaded, filePath: undefined }
  } catch {
    // Locked by another program: the other files of the same import must still go through.
    return { name: file.name, error: 'Fichier illisible' }
  }
}

export function droppedCsvFiles(list: FileList | File[] | null | undefined): File[] {
  if (!list) return []
  return [...list].filter((file) => isSpreadsheetFileName(file.name))
}

/** Electron only passes the message of an error on: the system code is read from its text. */
function fileError(action: string, error: unknown): Error {
  const code = /\b(E[A-Z]{3,})\b/.exec(error instanceof Error ? error.message : String(error))?.[1]
  const reasons: Record<string, string> = {
    EBUSY: 'le fichier est ouvert dans un autre logiciel',
    EPERM: 'accès refusé, ou fichier ouvert dans un autre logiciel',
    EACCES: 'accès refusé, ou fichier ouvert dans un autre logiciel',
    EROFS: 'emplacement en lecture seule',
    ENOSPC: 'disque plein',
    ENOENT: 'fichier ou dossier introuvable',
    EISDIR: 'ce chemin est un dossier',
  }
  const reason = code === undefined ? undefined : reasons[code]
  return new Error(reason ? `${action} : ${reason}` : action, { cause: error })
}

function downloadTextFile(name: string, contents: string) {
  const type = name.toLowerCase().endsWith('.csv') ? 'text/csv;charset=utf-8' : 'application/json'
  const url = URL.createObjectURL(new Blob([contents], { type }))
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  // The browser may still be reading it right after the click.
  setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

/**
 * Writes to `filePath` when given, else asks where. Returns the path (the file name in a
 * browser), or null when cancelled. Throws a French error when the file cannot be written.
 */
export async function saveTextFile(
  contents: string,
  options: {
    filePath?: string | null
    defaultPath?: string
    filters?: { name: string; extensions: string[] }[]
  },
): Promise<string | null> {
  const { filePath, defaultPath, filters } = options
  const api = window.cutknot
  try {
    if (!api) {
      const name = fileBaseName(filePath || defaultPath || 'projet.cutknot')
      downloadTextFile(name, contents)
      return name
    }
    const target = filePath || (await api.saveFile({ defaultPath, filters }))
    if (!target) return null
    await api.writeFile(target, contents)
    return target
  } catch (error) {
    throw fileError('Enregistrement impossible', error)
  }
}

/** Returns null when cancelled; `path` is only the file name in a browser. Throws a French error. */
export async function openTextFile(
  filters: { name: string; extensions: string[] }[],
): Promise<{ path: string; text: string } | null> {
  const api = window.cutknot
  let path: string | null
  let bytes: Uint8Array
  try {
    if (api) {
      path = await api.openFile({ filters })
      if (!path) return null
      bytes = bytesFromBinaryString(await api.readFile(path))
    } else {
      const extensions = filters.flatMap((f) => f.extensions).filter((ext) => ext !== '*')
      const file = await pickFile(extensions.map((ext) => `.${ext}`).join(','))
      if (!file) return null
      path = file.name
      bytes = new Uint8Array(await file.arrayBuffer())
    }
  } catch (error) {
    throw fileError('Ouverture impossible', error)
  }
  try {
    return { path, text: new TextDecoder('utf-8', { fatal: true }).decode(bytes) }
  } catch (error) {
    throw new Error("Ouverture impossible : ce fichier n'est pas un fichier texte UTF-8", { cause: error })
  }
}
