import type { ChartKind, ChartSeriesResult } from '../engine/charts.ts'
import type { JoinFanout } from '../csv/fanout.ts'
import type { KpiAgg } from '../csv/kpi.ts'
import type { ColumnFormula, ColumnNote } from '../formula/columns.ts'

export type ItemType = 'arrow' | 'source' | 'golden' | 'kpi' | 'chart'
export type SourceView = 'chip' | 'apercu'
export type JoinStatus = 'no-key'

/** What the last join did, shown on the Golden so the user can check it. */
export type JoinReport = {
  /** Main table: every one of its rows is kept. */
  main: string
  other: string
  /** Shared column, or « A = B » when the headers differ. */
  key: string
  /** Rows of `other` that shared a key and were added together. */
  duplicates: number
  /** Text found among the numbers added together, so left out (absent in older projects). */
  ignored?: number
  /** Numbers taken for codes, so written once although several rows held them. */
  mergedCodes?: number
  /** Rows of `main` that found nothing in `other`. */
  unmatched: number
  /** Rows of `other` that no row of `main` asked for. */
  unused: number
}

export type BoardItem = {
  id: string
  type: ItemType
  x: number
  y: number
  w: number
  h: number
  text: string
  cells?: string[][]
  view?: SourceView
  measure?: string
  spark?: number[]
  chartKind?: 'spark' | 'bars' | ChartKind
  filePath?: string
  /** Fingerprint of the cells read from `filePath`, to notice that the file changed since. */
  fileKey?: string
  stale?: boolean
  /** Source: unreadable file. Golden: why it could not be built — it then has no cells. */
  error?: string
  joinStatus?: JoinStatus
  /** Visible What I've done line when the last join aggregated right-side duplicates. */
  joinNote?: string
  /** Visible warning when right rows had no left match. */
  orphanWarning?: string
  /** Visible warning when a repeated left key made the join copy right rows. */
  fanoutWarning?: string
  /** Columns of `cells` copied by a join — aggregations count each joined row once. */
  joinFanout?: JoinFanout[]
  /** Columns of `cells` filled by a Forge formula. */
  formulas?: ColumnFormula[]
  /** What the formulas of a joined table left out: here its columns are plain values. */
  joinedNotes?: ColumnNote[]
  kpiAgg?: KpiAgg
  kpiColumn?: string
  kpiNumerator?: string
  kpiDenominator?: string
  kpiReady?: boolean
  /** Warning when cells were skipped during aggregation. */
  kpiSkippedWarning?: string
  /**
   * When true, Golden cells were materialized by Forge and must not be
   * silently overwritten by a Source rejoin until Sources change again.
   */
  forgeLocked?: boolean
  /**
   * Snapshot of inbound Source ids/cells/errors at the moment Forge locked
   * this Golden. A mismatch means Sources changed and the lock must drop.
   */
  forgeLockKey?: string
  /** Chart block: category column on the linked sheet. */
  chartCategoryColumn?: string
  /** Chart block: value column. */
  chartValueColumn?: string
  /** Chart block: series / second axis column (stacked, heatmap). */
  chartSeriesColumn?: string
  /** Chart block: scatter X. */
  chartXColumn?: string
  /** Chart block: scatter Y. */
  chartYColumn?: string
  /** Computed chart series (engine). */
  chartSeries?: ChartSeriesResult
  /** Golden built from two Sources. */
  joinReport?: JoinReport
}

export type Connector = {
  id: string
  type: 'connector'
  fromId: string
  toId: string
  /** Optional arrow label (Join · ID, Ratio, Grouper · Zone). */
  label?: string
}

export const GRID = 8
export const CHIP_H = 36
export const APERCU_W = 300
export const APERCU_H = 200
export const GOLDEN_APERCU_W = 420
export const GOLDEN_APERCU_H = 230
export const KPI_W = 280
export const KPI_H = 220
export const CHART_W = 320
export const CHART_H = 240
export const ZOOM_MIN = 0.25
export const ZOOM_MAX = 2
export const ZOOM_STEP = 0.1
export const MAX_SOURCES = 10
export const EMPTY_SOURCE_LABEL = 'Choisir CSV'
export const MINI_PREVIEW_ROWS = 3
export const MINI_PREVIEW_COLS = 5

export function chipWidth(text: string) {
  return Math.max(112, Math.min(280, 44 + text.length * 7.5))
}

export function sourceDims(view: SourceView, text: string) {
  if (view === 'apercu') return { w: APERCU_W, h: APERCU_H }
  return { w: chipWidth(text), h: CHIP_H }
}

export function goldenDims(view: SourceView, text: string) {
  if (view === 'apercu') return { w: GOLDEN_APERCU_W, h: GOLDEN_APERCU_H }
  const label = text.startsWith('Golden') ? text : `Golden · ${text}`
  return { w: chipWidth(label), h: CHIP_H }
}

export function goldenChipLabel(item: BoardItem) {
  if (item.joinStatus === 'no-key') return 'Aucune colonne commune'
  if (/feuille propre/i.test(item.text) || item.text.startsWith('Golden')) return item.text
  return `Feuille propre (Golden)`
}

export function clampZoom(z: number) {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100))
}

export function snap(v: number, disable: boolean) {
  if (disable) return v
  return Math.round(v / GRID) * GRID
}

export function rectsIntersect(
  a: { x: number; y: number; w: number; h: number },
  b: { x: number; y: number; w: number; h: number },
) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y
}

export function itemCenter(it: BoardItem) {
  return { x: it.x + it.w / 2, y: it.y + it.h / 2 }
}

export function edgePoint(from: BoardItem, to: BoardItem) {
  const fc = itemCenter(from)
  const tc = itemCenter(to)
  const dx = tc.x - fc.x
  const dy = tc.y - fc.y
  if (Math.abs(dx) > Math.abs(dy)) {
    return dx > 0 ? { x: from.x + from.w, y: fc.y } : { x: from.x, y: fc.y }
  }
  return dy > 0 ? { x: fc.x, y: from.y + from.h } : { x: fc.x, y: from.y }
}

/** Smooth cubic bezier path between two board items (wireframe arrows). */
export function bezierConnectorPath(from: BoardItem, to: BoardItem): {
  d: string
  mid: { x: number; y: number }
  start: { x: number; y: number }
  end: { x: number; y: number }
} {
  const start = edgePoint(from, to)
  const end = edgePoint(to, from)
  const dx = end.x - start.x
  const c1 = { x: start.x + dx * 0.45, y: start.y }
  const c2 = { x: end.x - dx * 0.45, y: end.y }
  const mid = {
    x: 0.125 * start.x + 0.375 * c1.x + 0.375 * c2.x + 0.125 * end.x,
    y: 0.125 * start.y + 0.375 * c1.y + 0.375 * c2.y + 0.125 * end.y,
  }
  return {
    d: `M ${start.x} ${start.y} C ${c1.x} ${c1.y}, ${c2.x} ${c2.y}, ${end.x} ${end.y}`,
    mid,
    start,
    end,
  }
}

export function canvasPoint(el: HTMLDivElement, clientX: number, clientY: number, zoom: number) {
  const rect = el.getBoundingClientRect()
  return {
    x: (clientX - rect.left + el.scrollLeft) / zoom,
    y: (clientY - rect.top + el.scrollTop) / zoom,
  }
}

export function isEditableType(type: ItemType) {
  return type === 'source' || type === 'golden' || type === 'kpi' || type === 'chart'
}

export function isToggleable(type: ItemType) {
  return type === 'source' || type === 'golden'
}

export function sourceCount(items: BoardItem[]) {
  return items.filter((it) => it.type === 'source').length
}

export function fileBaseName(filePath: string) {
  const parts = filePath.split(/[/\\]/)
  return parts[parts.length - 1] || filePath
}

export function isCsvFileName(name: string) {
  return name.toLowerCase().endsWith('.csv')
}

export function isSpreadsheetFileName(name: string) {
  const lower = name.toLowerCase()
  return lower.endsWith('.csv') || lower.endsWith('.xlsx')
}

/** Why an arrow cannot be drawn, or null. `exceptId` is the arrow being moved. */
export function connectorRefusal(
  items: BoardItem[],
  connectors: Connector[],
  fromId: string,
  toId: string,
  exceptId?: string,
): string | null {
  if (fromId === toId) return 'Une flèche doit relier deux blocs différents'
  const duplicate = connectors.some(
    (c) => c.id !== exceptId && c.fromId === fromId && c.toId === toId,
  )
  if (duplicate) return 'Ces deux blocs sont déjà reliés'
  const from = items.find((it) => it.id === fromId)
  const to = items.find((it) => it.id === toId)
  if (to?.type === 'golden' && from?.type !== 'source') {
    return "Une Golden ne se remplit qu'à partir de Sources"
  }
  if (to?.type === 'kpi' || to?.type === 'chart') {
    const others = connectors.filter((c) => c.id !== exceptId)
    if (from && isSheet(from) && inboundSheets(toId, items, others).length > 0) {
      return `Un ${to.type === 'kpi' ? 'KPI' : 'graphe'} ne lit qu'une seule feuille : joignez d'abord les Sources dans une Golden`
    }
  }
  return null
}

function isSheet(item: BoardItem): boolean {
  return item.type === 'golden' || item.type === 'source'
}

/** Sources feeding a Golden, each one once even if an old project holds a double arrow. */
export function inboundSourceArrows(
  goldenId: string,
  items: BoardItem[],
  connectors: Connector[],
): BoardItem[] {
  const byId = new Map(items.map((it) => [it.id, it]))
  const inbound: BoardItem[] = []
  for (const connector of connectors) {
    if (connector.toId !== goldenId) continue
    const from = byId.get(connector.fromId)
    if (from?.type === 'source' && !inbound.includes(from)) inbound.push(from)
  }
  return inbound
}

/**
 * Sheets (Goldens or Sources) wired to a chart / KPI. Only the first one is read: older
 * projects may hold several. Their KPIs only read Goldens, so a Golden comes first there.
 */
export function inboundSheets(
  targetId: string,
  items: BoardItem[],
  connectors: Connector[],
): BoardItem[] {
  const byId = new Map(items.map((it) => [it.id, it]))
  const sheets: BoardItem[] = []
  for (const connector of connectors) {
    if (connector.toId !== targetId) continue
    const from = byId.get(connector.fromId)
    if (from && isSheet(from) && !sheets.includes(from)) sheets.push(from)
  }
  if (byId.get(targetId)?.type !== 'kpi') return sheets
  return [...sheets.filter((s) => s.type === 'golden'), ...sheets.filter((s) => s.type !== 'golden')]
}

/** Sheet (Golden or Source) feeding a chart / KPI. */
export function inboundSheet(
  targetId: string,
  items: BoardItem[],
  connectors: Connector[],
): BoardItem | undefined {
  return inboundSheets(targetId, items, connectors)[0]
}

export function miniPreview(cells: string[][] | undefined, maxRows = MINI_PREVIEW_ROWS): string[][] {
  if (!cells || cells.length === 0) return []
  const header = cells[0] ?? []
  const body = cells.slice(1, 1 + maxRows)
  return [header, ...body]
}

/** Prefer ID + informative columns so Board minis stay readable. */
export function selectMiniColumnIndices(headers: string[], maxCols = MINI_PREVIEW_COLS): number[] {
  if (headers.length <= maxCols) return headers.map((_, i) => i)
  const scored = headers.map((h, i) => {
    const name = h.toLowerCase()
    let score = 0
    if (i === 0) score += 12
    if (/^id|id[_ ]|tournée|tournee/.test(name)) score += 10
    if (/montant|€|eur/.test(name)) score += 9
    if (/^km$|kilom/.test(name)) score += 8
    if (/zone|région|region/.test(name)) score += 7
    if (/date/.test(name)) score += 6
    if (/stop/.test(name)) score += 5
    if (/véhicule|vehicule|type/.test(name)) score += 4
    return { i, score }
  })
  scored.sort((a, b) => b.score - a.score || a.i - b.i)
  return scored
    .slice(0, maxCols)
    .map((s) => s.i)
    .sort((a, b) => a - b)
}

export function miniPreviewColumns(
  cells: string[][] | undefined,
  maxRows = MINI_PREVIEW_ROWS,
  maxCols = MINI_PREVIEW_COLS,
): { rows: string[][]; colIndices: number[]; hiddenCols: number } {
  const full = miniPreview(cells, maxRows)
  if (!full.length) return { rows: [], colIndices: [], hiddenCols: 0 }
  const headers = full[0] ?? []
  const colIndices = selectMiniColumnIndices(headers, maxCols)
  const hiddenCols = Math.max(0, headers.length - colIndices.length)
  const rows = full.map((row) => colIndices.map((i) => row[i] ?? ''))
  return { rows, colIndices, hiddenCols }
}

export function rowCountOf(cells: string[][] | undefined): number {
  return Math.max(0, (cells?.length ?? 1) - 1)
}
