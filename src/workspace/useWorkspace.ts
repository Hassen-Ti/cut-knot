import { useCallback, useSyncExternalStore } from 'react'
import type { BoardItem, Connector } from '../board/model.ts'
import type { JoinFanout } from '../csv/fanout.ts'
import type { ColumnFormula } from '../formula/columns.ts'
import type { PinnedComment } from '../engine/project.ts'
import {
  addPinnedComment,
  applyEngineCells,
  applyWorkspaceConnectors,
  applyWorkspaceItems,
  beginUndoable,
  clearProvenance,
  exportProjectJson,
  getWorkspace,
  importProjectJson,
  pushWorkspaceLog,
  setProvenance,
  subscribeWorkspace,
  undoLogEntry,
  workspaceTables,
  type TimelineEntry,
  type WorkspaceState,
} from './store.ts'

function snapshot(): WorkspaceState {
  return getWorkspace()
}

export type WorkspaceApi = WorkspaceState & {
  applyItems: (next: BoardItem[]) => void
  applyConnectors: (next: Connector[]) => void
  /** Pass the engine's `result.fanout` and `result.formulas` along with its `result.cells`. */
  applyCells: (
    id: string,
    cells: string[][] | undefined,
    fanout?: JoinFanout[],
    formulas?: ColumnFormula[],
  ) => void
  pushLog: (action: string, state?: TimelineEntry['state']) => void
  /** Snapshot + log before a reversible Forge/AI mutation. */
  beginUndoable: (action: string, state?: TimelineEntry['state']) => string
  undo: (logId: string) => boolean
  tables: () => BoardItem[]
  addComment: (comment: Omit<PinnedComment, 'id' | 'createdAt'> & { id?: string }) => PinnedComment
  setKpiProvenance: (kpiId: string | null, rowIndices: number[]) => void
  clearKpiProvenance: () => void
  exportJson: (zoom?: number) => string
  importJson: (json: string, path?: string | null) => void
}

export function useWorkspace(): WorkspaceApi {
  const state = useSyncExternalStore(subscribeWorkspace, snapshot, snapshot)

  const applyItems = useCallback((next: BoardItem[]) => {
    applyWorkspaceItems(next)
  }, [])

  const applyConnectors = useCallback((next: Connector[]) => {
    applyWorkspaceConnectors(next)
  }, [])

  const applyCells = useCallback(
    (id: string, cells: string[][] | undefined, fanout?: JoinFanout[], formulas?: ColumnFormula[]) => {
      applyEngineCells(id, cells, fanout, formulas)
    },
    [],
  )

  const pushLog = useCallback((action: string, entryState?: TimelineEntry['state']) => {
    pushWorkspaceLog(action, entryState)
  }, [])

  const begin = useCallback((action: string, entryState?: TimelineEntry['state']) => {
    return beginUndoable(action, entryState)
  }, [])

  const undo = useCallback((logId: string) => undoLogEntry(logId), [])

  const tables = useCallback(() => workspaceTables(), [])

  const addComment = useCallback(
    (comment: Omit<PinnedComment, 'id' | 'createdAt'> & { id?: string }) => addPinnedComment(comment),
    [],
  )

  const setKpiProvenance = useCallback((kpiId: string | null, rowIndices: number[]) => {
    setProvenance(kpiId, rowIndices)
  }, [])

  const clearKpiProvenance = useCallback(() => {
    clearProvenance()
  }, [])

  const exportJson = useCallback((zoom?: number) => exportProjectJson(zoom), [])

  const importJson = useCallback((json: string, path?: string | null) => {
    importProjectJson(json, path)
  }, [])

  return {
    ...state,
    applyItems,
    applyConnectors,
    applyCells,
    pushLog,
    beginUndoable: begin,
    undo,
    tables,
    addComment,
    setKpiProvenance,
    clearKpiProvenance,
    exportJson,
    importJson,
  }
}
