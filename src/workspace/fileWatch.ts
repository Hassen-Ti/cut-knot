/** Follows the files behind the Sources, whatever screen is open. */

import { useEffect } from 'react'
import { cellsFingerprint } from '../board/compute.ts'
import { readCsvFromPath } from '../board/files.ts'
import { getWorkspace, markSourceFileChanged } from './store.ts'
import { useWorkspace } from './useWorkspace.ts'

export function useFileWatch() {
  const { items } = useWorkspace()
  const watched = JSON.stringify(
    items.filter((it) => it.type === 'source' && it.filePath).map((it) => [it.id, it.filePath]),
  )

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
  for (const { id, filePath, stale } of getWorkspace().items) {
    if (!filePath || stale) continue
    const { cells } = await readCsvFromPath(filePath)
    // Moved, or open in another program: nothing to compare with.
    if (!cells) continue
    const source = getWorkspace().items.find((it) => it.id === id && it.filePath === filePath)
    if (!source?.cells) continue
    // Projects saved before `fileKey`: compare with the table itself.
    const known = source.fileKey ?? cellsFingerprint(source.cells)
    if (known !== cellsFingerprint(cells)) markSourceFileChanged(id, filePath)
  }
}
