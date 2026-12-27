/** Follows the files behind the Sources, whatever screen is open. */

import { useEffect } from 'react'
import { cellsFingerprint } from '../board/compute.ts'
import { readCsvFromPath } from '../board/files.ts'
import { isGeneratedHeader } from '../csv/parse.ts'
import { getWorkspace, markSourceFileChanged, noticeUnreadFiles, sourceFiles } from './store.ts'
import { useWorkspace } from './useWorkspace.ts'

export function useFileWatch() {
  useWorkspace()
  const watched = JSON.stringify(sourceFiles().map(({ id, filePath }) => [id, filePath]).sort())

  useEffect(() => {
    const api = window.cutknot
    if (!api) return
    const stops = (JSON.parse(watched) as [string, string][]).map(([id, filePath]) =>
      api.watchFile(filePath, () => markSourceFileChanged(id, filePath)),
    )
    return () => stops.forEach((stop) => stop())
  }, [watched])
}

/** A project only holds copies of its files: mark those that changed since they were read. */
export async function flagChangedFiles() {
  if (!window.cutknot) return
  const unread: { id: string; filePath: string }[] = []
  for (const { id, filePath, stale } of getWorkspace().items) {
    if (!filePath || stale) continue
    const { cells } = await readCsvFromPath(filePath)
    const source = getWorkspace().items.find((it) => it.id === id && it.filePath === filePath)
    if (!source?.cells) continue
    // Moved, or open in another program: nothing to compare with.
    if (!cells) {
      if (!source.error) unread.push({ id, filePath })
      continue
    }
    // Projects saved before `fileKey`: compare with the table itself.
    const known = source.fileKey ?? cellsFingerprint(source.cells)
    // Blank headers had no generated name then: the same file must not look different.
    const [headers = [], ...rows] = cells
    const unnamed = [headers.map((h) => (isGeneratedHeader(h) ? '' : h)), ...rows]
    if (known !== cellsFingerprint(cells) && known !== cellsFingerprint(unnamed)) {
      markSourceFileChanged(id, filePath)
    }
  }
  if (unread.length > 0) noticeUnreadFiles(unread)
}
