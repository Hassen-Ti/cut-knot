/** Shared workspace state — Board, Forge, Golden, and KPIs stay in sync. */

import { goldenForgeLockKey, recomputeBoard, upgradeForgeLockKeys } from '../board/compute.ts'
import { inboundSourceArrows, type BoardItem, type Connector } from '../board/model.ts'
import type { JoinFanout } from '../csv/fanout.ts'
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
  /** Grows with every change; differs from `savedRevision` while work is unsaved. */
  revision: number
  savedRevision: number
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
  revision: 0,
  savedRevision: 0,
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

/** Tables are replaced, never mutated in place, so a snapshot can share them. */
function cloneItems(items: BoardItem[]): BoardItem[] {
  return items.map((item) => ({ ...item }))
}

function touched() {
  return { revision: state.revision + 1 }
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
      if (item.error && before?.error !== item.error) pushWorkspaceLog(item.error)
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
      // A failed sheet is already logged once, under its own name.
      const fromSheet = next.some((row) => row.error === item.kpiSkippedWarning)
      if (item.kpiSkippedWarning && !fromSheet && before?.kpiSkippedWarning !== item.kpiSkippedWarning) {
        pushWorkspaceLog(item.kpiSkippedWarning)
      }
    }
  }
}

/** Replace items and recompute Golden / KPI / charts from Sources + connectors. */
export function applyWorkspaceItems(next: BoardItem[]) {
  const prev = state.items
  const computed = recomputeBoard(next, state.connectors)
  state = { ...state, ...touched(), items: computed }
  emit()
  logNewJoinNotes(prev, computed)
}

export function applyWorkspaceConnectors(next: Connector[]) {
  const prev = state.items
  const computed = recomputeBoard(prev, next)
  state = { ...state, ...touched(), connectors: next, items: computed }
  emit()
  logNewJoinNotes(prev, computed)
}

export function setWorkspaceItemsRaw(items: BoardItem[]) {
  state = { ...state, ...touched(), items }
  emit()
}

export function patchWorkspaceItem(id: string, patch: Partial<BoardItem>) {
  applyWorkspaceItems(state.items.map((item) => (item.id === id ? { ...item, ...patch } : item)))
}

/**
 * Apply Engine cells onto a Source or Golden.
 * Sources clear forge locks on downstream Goldens (fresh rejoin).
 * Goldens keep forgeLocked so KPI recompute uses the materialized table.
 * `fanout`: columns of the new `cells` copied by a join; omit when they did not change.
 */
export function applyEngineCells(
  id: string,
  cells: string[][] | undefined,
  fanout?: JoinFanout[],
) {
  const target = state.items.find((item) => item.id === id)
  if (!target) return
  const joinFanout = fanout ?? target.joinFanout
  if (target.type === 'source') {
    applyWorkspaceItems(
      state.items.map((item) => {
        if (item.id === id) return { ...item, cells, joinFanout, error: undefined, stale: false }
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
            joinFanout,
            error: undefined,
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
    state = { ...state, ...touched(), items: computed }
    emit()
  }
}

/** Log entry ids that « Annuler » can still revert, most recent first. */
export function undoableEntries(): string[] {
  return history.map((h) => h.logId)
}

/** Undo the most recent action, whatever was only logged since. */
export function undoLast(): boolean {
  return history.length > 0 && undoLogEntry(history[0]!.logId)
}

/**
 * Go back to just before a What I've done log entry. The snapshot predates every later
 * action, so those are undone — and marked as such — too.
 */
export function undoLogEntry(logId: string): boolean {
  const idx = history.findIndex((h) => h.logId === logId)
  if (idx < 0) return false
  const snap = history[idx]!
  const undone = new Set(history.splice(0, idx + 1).map((h) => h.logId))
  const computed = recomputeBoard(cloneItems(snap.items), structuredClone(snap.connectors))
  state = {
    ...state,
    ...touched(),
    items: computed,
    connectors: structuredClone(snap.connectors),
    comments: structuredClone(snap.comments),
    log: state.log.map((entry) =>
      entry.id !== undefined && undone.has(entry.id) ? { ...entry, state: 'deleted' } : entry,
    ),
    provenanceRows: [],
    provenanceKpiId: null,
  }
  emit()
  return true
}

export function setComments(comments: PinnedComment[]) {
  state = { ...state, ...touched(), comments }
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
  state = { ...state, ...touched(), comments: [...state.comments, entry] }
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
  // Compute first: if the file is damaged this throws and the open work is untouched.
  const computed = recomputeBoard(
    upgradeForgeLockKeys(project.items, project.connectors),
    project.connectors,
  )
  history.length = 0
  state = {
    items: computed,
    connectors: project.connectors,
    log: project.log.length > 0 ? project.log : [...defaultLog],
    comments: project.comments ?? [],
    nextId: project.nextId || 1,
    provenanceRows: [],
    provenanceKpiId: null,
    projectPath: projectPath ?? null,
    revision: 0,
    savedRevision: 0,
  }
  emit()
}

export function hasUnsavedWork(): boolean {
  return state.revision !== state.savedRevision
}

/** Call once the file is written, with the revision that was exported. */
export function markProjectSaved(projectPath: string | null, revision: number) {
  state = { ...state, projectPath, savedRevision: revision }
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
    revision: 0,
    savedRevision: 0,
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
