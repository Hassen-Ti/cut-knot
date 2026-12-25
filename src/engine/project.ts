/** `.cutknot` project document — JSON, round-trippable. */

import type { BoardItem, Connector } from '../board/model.ts'
import type { TimelineEntry } from '../workspace/store.ts'
import type { ChartKind, ChartSeriesResult } from './charts.ts'

export const CUTKNOT_VERSION = 1 as const
export const CUTKNOT_EXTENSION = '.cutknot'

export type PinnedComment = {
  id: string
  /** Board block id (source, golden, kpi, chart). */
  targetId: string
  author: string
  text: string
  /** ISO-8601 timestamp. */
  createdAt: string
}

export type CutKnotProject = {
  version: typeof CUTKNOT_VERSION
  kind: 'cutknot'
  items: BoardItem[]
  connectors: Connector[]
  log: TimelineEntry[]
  comments: PinnedComment[]
  nextId: number
  zoom?: number
  /** Optional cached chart series for fidelity checks (recomputed on load). */
  chartCache?: Record<string, ChartSeriesResult>
}

export function emptyProject(): CutKnotProject {
  return {
    version: CUTKNOT_VERSION,
    kind: 'cutknot',
    items: [],
    connectors: [],
    log: [],
    comments: [],
    nextId: 1,
  }
}

export function serializeProject(project: CutKnotProject): string {
  return `${JSON.stringify(project, null, 2)}\n`
}

export function parseProject(json: string): CutKnotProject {
  const raw = JSON.parse(json) as unknown
  if (!raw || typeof raw !== 'object') {
    throw new Error('Invalid .cutknot: not an object')
  }
  const doc = raw as Partial<CutKnotProject>
  if (doc.kind !== 'cutknot') {
    throw new Error('Invalid .cutknot: missing kind')
  }
  if (doc.version !== CUTKNOT_VERSION) {
    throw new Error(`Unsupported .cutknot version: ${String(doc.version)}`)
  }
  if (!Array.isArray(doc.items) || !Array.isArray(doc.connectors) || !Array.isArray(doc.log)) {
    throw new Error('Invalid .cutknot: missing items/connectors/log')
  }
  return {
    version: CUTKNOT_VERSION,
    kind: 'cutknot',
    items: doc.items as BoardItem[],
    connectors: doc.connectors as Connector[],
    log: doc.log as TimelineEntry[],
    comments: Array.isArray(doc.comments) ? (doc.comments as PinnedComment[]) : [],
    nextId: typeof doc.nextId === 'number' ? doc.nextId : 1,
    zoom: typeof doc.zoom === 'number' ? doc.zoom : undefined,
    chartCache: doc.chartCache,
  }
}

export function projectTablesEqual(a: string[][] | undefined, b: string[][] | undefined): boolean {
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null)
}

export function exportGoldenCsv(cells: string[][]): string {
  return cells
    .map((row) =>
      row
        .map((cell) => {
          const needsQuote = /[",\n\r]/.test(cell)
          const escaped = cell.replace(/"/g, '""')
          return needsQuote ? `"${escaped}"` : escaped
        })
        .join(','),
    )
    .join('\n')
}

export function exportKpiSummaryCsv(
  kpis: Array<{ title: string; measure: string; agg?: string; column?: string }>,
): string {
  const lines = [['KPI', 'Mesure', 'Agrégat', 'Colonne'].join(',')]
  for (const k of kpis) {
    lines.push(
      [k.title, k.measure, k.agg ?? '', k.column ?? '']
        .map((c) => `"${String(c).replace(/"/g, '""')}"`)
        .join(','),
    )
  }
  return `${lines.join('\n')}\n`
}

/** Re-export ChartKind for project consumers. */
export type { ChartKind }
