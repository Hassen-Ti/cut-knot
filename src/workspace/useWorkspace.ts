import { useCallback, useSyncExternalStore } from 'react'
import type { BoardItem, Connector } from '../board/model.ts'
import {
  applyEngineCells,
  applyWorkspaceConnectors,
  applyWorkspaceItems,
  getWorkspace,
  pushWorkspaceLog,
  subscribeWorkspace,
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
  applyCells: (id: string, cells: string[][] | undefined) => void
  pushLog: (action: string, state?: TimelineEntry['state']) => void
  tables: () => BoardItem[]
}

export function useWorkspace(): WorkspaceApi {
  const state = useSyncExternalStore(subscribeWorkspace, snapshot, snapshot)

  const applyItems = useCallback((next: BoardItem[]) => {
    applyWorkspaceItems(next)
  }, [])

  const applyConnectors = useCallback((next: Connector[]) => {
    applyWorkspaceConnectors(next)
  }, [])

  const applyCells = useCallback((id: string, cells: string[][] | undefined) => {
    applyEngineCells(id, cells)
  }, [])

  const pushLog = useCallback((action: string, entryState?: TimelineEntry['state']) => {
    pushWorkspaceLog(action, entryState)
  }, [])

  const tables = useCallback(() => workspaceTables(), [])

  return {
    ...state,
    applyItems,
    applyConnectors,
    applyCells,
    pushLog,
    tables,
  }
}
