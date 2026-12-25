/** Shared workspace state — Board, Forge, Golden, and KPIs stay in sync. */

import { goldenForgeLockKey, recomputeBoard } from '../board/compute.ts'
import { inboundSourceArrows, type BoardItem, type Connector } from '../board/model.ts'

export type TimelineEntry = {
  t: string
  a: string
  state?: 'current' | 'done' | 'deleted'
}

export type WorkspaceState = {
  items: BoardItem[]
  connectors: Connector[]
  log: TimelineEntry[]
  nextId: number
}

const defaultLog: TimelineEntry[] = [
  { t: '14:02', a: 'Start draft', state: 'done' },
  { t: '14:08', a: 'Open Board', state: 'done' },
]

let state: WorkspaceState = {
  items: [],
  connectors: [],
  log: [...defaultLog],
  nextId: 1,
}

type Listener = () => void
const listeners = new Set<Listener>()

function emit() {
  for (const listener of listeners) listener()
}

export function getWorkspace(): WorkspaceState {
  return state
}

export function subscribeWorkspace(listener: Listener): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function allocId(prefix: string): string {
  const id = `${prefix}${state.nextId}`
  state = { ...state, nextId: state.nextId + 1 }
  return id
}

function stamp(): string {
  const now = new Date()
  return `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`
}

export function pushWorkspaceLog(action: string, entryState: TimelineEntry['state'] = 'done') {
  const entry: TimelineEntry = { t: stamp(), a: action, state: entryState }
  state = {
    ...state,
    log: [entry, ...state.log].slice(0, 24),
  }
  emit()
  return entry
}

function logNewJoinNotes(prev: BoardItem[], next: BoardItem[]) {
  for (const item of next) {
    if (item.type === 'golden') {
      const before = prev.find((row) => row.id === item.id)
      if (item.joinNote && before?.joinNote !== item.joinNote) {
        pushWorkspaceLog(item.joinNote)
      }
      if (item.orphanWarning && before?.orphanWarning !== item.orphanWarning) {
        pushWorkspaceLog(item.orphanWarning)
      }
    }
    if (item.type === 'kpi') {
      const before = prev.find((row) => row.id === item.id)
      if (item.kpiSkippedWarning && before?.kpiSkippedWarning !== item.kpiSkippedWarning) {
        pushWorkspaceLog(item.kpiSkippedWarning)
      }
    }
  }
}

/** Replace items and recompute Golden / KPI from Sources + connectors. */
export function applyWorkspaceItems(next: BoardItem[]) {
  const prev = state.items
  const computed = recomputeBoard(next, state.connectors)
  state = { ...state, items: computed }
  emit()
  logNewJoinNotes(prev, computed)
}

export function applyWorkspaceConnectors(next: Connector[]) {
  const prev = state.items
  const computed = recomputeBoard(prev, next)
  state = { ...state, connectors: next, items: computed }
  emit()
  logNewJoinNotes(prev, computed)
}

export function setWorkspaceItemsRaw(items: BoardItem[]) {
  state = { ...state, items }
  emit()
}

export function patchWorkspaceItem(id: string, patch: Partial<BoardItem>) {
  applyWorkspaceItems(state.items.map((item) => (item.id === id ? { ...item, ...patch } : item)))
}

/**
 * Apply Engine cells onto a Source or Golden.
 * Sources clear forge locks on downstream Goldens (fresh rejoin).
 * Goldens keep forgeLocked so KPI recompute uses the materialized table.
 */
export function applyEngineCells(id: string, cells: string[][] | undefined) {
  const target = state.items.find((item) => item.id === id)
  if (!target) return
  if (target.type === 'source') {
    applyWorkspaceItems(
      state.items.map((item) => {
        if (item.id === id) return { ...item, cells, error: undefined, stale: false }
        if (item.type === 'golden' && item.forgeLocked) {
          const watches = inboundSourceArrows(item.id, state.items, state.connectors).some(
            (source) => source.id === id,
          )
          if (watches) return { ...item, forgeLocked: undefined, forgeLockKey: undefined }
        }
        return item
      }),
    )
    return
  }
  if (target.type === 'golden') {
    const next = state.items.map((item) =>
      item.id === id
        ? {
            ...item,
            cells,
            joinStatus: undefined,
            stale: false,
            forgeLocked: true,
          }
        : item,
    )
    const locked = next.map((item) =>
      item.id === id
        ? { ...item, forgeLockKey: goldenForgeLockKey(id, next, state.connectors) }
        : item,
    )
    const computed = recomputeBoard(locked, state.connectors)
    state = { ...state, items: computed }
    emit()
  }
}

export function resetWorkspace() {
  state = {
    items: [],
    connectors: [],
    log: [...defaultLog],
    nextId: 1,
  }
  emit()
}

/** Tables Forge can edit: Sources and Goldens that already hold cells. */
export function workspaceTables(): BoardItem[] {
  return state.items.filter(
    (item) =>
      (item.type === 'source' || item.type === 'golden') &&
      item.cells &&
      item.cells.length > 0 &&
      !item.error,
  )
}
