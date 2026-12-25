/** Shared workspace state — Board, Forge, Golden, and KPIs stay in sync. */

import { goldenForgeLockKey, recomputeBoard, upgradeForgeLockKeys } from '../board/compute.ts'
import { inboundSourceArrows, type BoardItem, type Connector } from '../board/model.ts'
import {
  emptyProject,
  parseProject,
  serializeProject,
  type CutKnotProject,
  type PinnedComment,
} from '../engine/project.ts'

export type TimelineEntry = {
  id?: string
  t: string
  a: string
  state?: 'current' | 'done' | 'deleted'
}

export type WorkspaceState = {
  items: BoardItem[]
  connectors: Connector[]
  log: TimelineEntry[]
  comments: PinnedComment[]
  nextId: number
  /** Body-row indices highlighted via KPI provenance (on linked Golden). */
  provenanceRows: number[]
  provenanceKpiId: string | null
  /** Absolute path of the open .cutknot project, when known. */
  projectPath: string | null
}

type HistorySnapshot = {
  items: BoardItem[]
  connectors: Connector[]
  comments: PinnedComment[]
  logId: string
}

const defaultLog: TimelineEntry[] = [
  { id: 'boot-1', t: '14:02', a: 'Start draft', state: 'done' },
  { id: 'boot-2', t: '14:08', a: 'Open Board', state: 'done' },
]

let state: WorkspaceState = {
  items: [],
  connectors: [],
  log: [...defaultLog],
  comments: [],
  nextId: 1,
  provenanceRows: [],
  provenanceKpiId: null,
  projectPath: null,
}

/** Snapshots taken before mutating actions — keyed for undo from What I've done. */
const history: HistorySnapshot[] = []
const MAX_HISTORY = 48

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

function cloneItems(items: BoardItem[]): BoardItem[] {
  // Avoid structuredClone on 100k+ cell matrices (CPU + peak RAM).
  return items.map((item) => ({
    ...item,
    cells: item.cells?.map((row) => row.slice()),
    spark: item.spark ? item.spark.slice() : item.spark,
    chartSeries: item.chartSeries ? structuredClone(item.chartSeries) : item.chartSeries,
  }))
}

function pushHistory(logId: string) {
  history.unshift({
    items: cloneItems(state.items),
    connectors: structuredClone(state.connectors),
    comments: structuredClone(state.comments),
    logId,
  })
  if (history.length > MAX_HISTORY) history.length = MAX_HISTORY
}

/** Capture current workspace before a reversible mutation. Returns the new log entry id. */
export function beginUndoable(action: string, entryState: TimelineEntry['state'] = 'done'): string {
  const id = allocId('log')
  // allocId mutates nextId — snapshot AFTER allocating so restore keeps ids stable enough
  pushHistory(id)
  const entry: TimelineEntry = { id, t: stamp(), a: action, state: entryState }
  // Mark previous "current" entries as done
  const prevLog = state.log.map((row) =>
    row.state === 'current' ? { ...row, state: 'done' as const } : row,
  )
  state = {
    ...state,
    log: [entry, ...prevLog].slice(0, 24),
  }
  emit()
  return id
}

export function pushWorkspaceLog(action: string, entryState: TimelineEntry['state'] = 'done') {
  const id = allocId('log')
  const entry: TimelineEntry = { id, t: stamp(), a: action, state: entryState }
  const prevLog = state.log.map((row) =>
    row.state === 'current' ? { ...row, state: 'done' as const } : row,
  )
  state = {
    ...state,
    log: [entry, ...prevLog].slice(0, 24),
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
      if (item.fanoutWarning && before?.fanoutWarning !== item.fanoutWarning) {
        pushWorkspaceLog(item.fanoutWarning)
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

/** Replace items and recompute Golden / KPI / charts from Sources + connectors. */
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

/** Undo the mutation associated with a What I've done log entry. */
export function undoLogEntry(logId: string): boolean {
  const idx = history.findIndex((h) => h.logId === logId)
  if (idx < 0) return false
  const snap = history[idx]!
  history.splice(idx, 1)
  const computed = recomputeBoard(cloneItems(snap.items), structuredClone(snap.connectors))
  state = {
    ...state,
    items: computed,
    connectors: structuredClone(snap.connectors),
    comments: structuredClone(snap.comments),
    log: state.log.map((entry) =>
      entry.id === logId ? { ...entry, state: 'deleted' } : entry,
    ),
    provenanceRows: [],
    provenanceKpiId: null,
  }
  emit()
  return true
}

export function setComments(comments: PinnedComment[]) {
  state = { ...state, comments }
  emit()
}

export function addPinnedComment(comment: Omit<PinnedComment, 'id' | 'createdAt'> & { id?: string }) {
  const entry: PinnedComment = {
    id: comment.id ?? allocId('cmt'),
    targetId: comment.targetId,
    author: comment.author,
    text: comment.text,
    createdAt: new Date().toISOString(),
  }
  state = { ...state, comments: [...state.comments, entry] }
  emit()
  return entry
}

export function setProvenance(kpiId: string | null, rowIndices: number[]) {
  state = {
    ...state,
    provenanceKpiId: kpiId,
    provenanceRows: rowIndices,
  }
  emit()
}

export function clearProvenance() {
  setProvenance(null, [])
}

export function toProject(zoom?: number): CutKnotProject {
  return {
    version: 1,
    kind: 'cutknot',
    items: cloneItems(state.items),
    connectors: structuredClone(state.connectors),
    log: structuredClone(state.log),
    comments: structuredClone(state.comments),
    nextId: state.nextId,
    zoom,
  }
}

export function loadProject(project: CutKnotProject, projectPath?: string | null) {
  history.length = 0
  const computed = recomputeBoard(
    upgradeForgeLockKeys(project.items, project.connectors),
    project.connectors,
  )
  state = {
    items: computed,
    connectors: project.connectors,
    log: project.log.length > 0 ? project.log : [...defaultLog],
    comments: project.comments ?? [],
    nextId: project.nextId || 1,
    provenanceRows: [],
    provenanceKpiId: null,
    projectPath: projectPath ?? null,
  }
  emit()
}

export function exportProjectJson(zoom?: number): string {
  return serializeProject(toProject(zoom))
}

export function importProjectJson(json: string, projectPath?: string | null) {
  loadProject(parseProject(json), projectPath)
}

export function resetWorkspace() {
  history.length = 0
  state = {
    items: [],
    connectors: [],
    log: [...defaultLog],
    comments: [],
    nextId: 1,
    provenanceRows: [],
    provenanceKpiId: null,
    projectPath: null,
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

export { emptyProject }
