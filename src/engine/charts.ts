/** Pure chart series computation — JSON in/out, React SVG stays dumb. */

import { onceCounter, type JoinFanout } from '../csv/fanout.ts'
import { parseNumber } from '../csv/numbers.ts'
import type { EngineTable } from './types.ts'

export const CHART_KINDS = [
  'bar_vertical',
  'bar_horizontal',
  'bar_stacked',
  'line',
  'area',
  'waterfall',
  'scatter',
  'histogram',
  'donut',
  'heatmap',
] as const

export type ChartKind = (typeof CHART_KINDS)[number]

export const CHART_KIND_LABELS: Record<ChartKind, string> = {
  bar_vertical: 'Barres verticales',
  bar_horizontal: 'Barres horizontales',
  bar_stacked: 'Barres empilées',
  line: 'Courbe / ligne',
  area: 'Aire simple',
  waterfall: 'Cascade / waterfall',
  scatter: 'Nuage de points',
  histogram: 'Histogramme',
  donut: 'Donut simple',
  heatmap: 'Tableau heatmap',
}

export type ChartAgg = 'sum' | 'avg' | 'count'

export type ChartSpec = {
  kind: ChartKind
  /** Category / group axis (bar, line, area, donut, stacked, heatmap rows). */
  categoryColumn?: string
  /** Numeric measure column. */
  valueColumn?: string
  /** Second category for stacked series or heatmap columns. */
  seriesColumn?: string
  /** Scatter X. */
  xColumn?: string
  /** Scatter Y. */
  yColumn?: string
  /** Histogram bin count (default 5). */
  bins?: number
  /** Waterfall start label (defaults to first category). */
  fromLabel?: string
  /** Waterfall end label (defaults to last category). */
  toLabel?: string
  agg?: ChartAgg
}

export type ChartPoint = { x: number; y: number; label?: string }

export type ChartHeatCell = { row: string; col: string; value: number }

export type ChartSeriesResult = {
  kind: ChartKind
  labels: string[]
  values: number[]
  /** Stacked / multi-series bars. */
  series?: Array<{ name: string; values: number[] }>
  points?: ChartPoint[]
  heat?: ChartHeatCell[]
  /** Reconciles with underlying table totals. */
  total: number
  skippedCells: number
}

function headersOf(cells: EngineTable): string[] {
  return cells[0] ?? []
}

function colIndex(headers: string[], name: string | undefined): number {
  if (!name) return -1
  return headers.indexOf(name)
}

function aggValues(nums: number[], agg: ChartAgg): number {
  if (nums.length === 0) return 0
  switch (agg) {
    case 'sum':
      return nums.reduce((a, b) => a + b, 0)
    case 'avg':
      return nums.reduce((a, b) => a + b, 0) / nums.length
    case 'count':
      return nums.length
    default: {
      const _exhaustive: never = agg
      return _exhaustive
    }
  }
}

function groupNumeric(
  cells: EngineTable,
  categoryColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fanout?: JoinFanout[],
): { labels: string[]; values: number[]; skipped: number; total: number } {
  const headers = headersOf(cells)
  const cIdx = colIndex(headers, categoryColumn)
  const vIdx = colIndex(headers, valueColumn)
  if (cIdx < 0 || vIdx < 0) {
    return { labels: [], values: [], skipped: 0, total: 0 }
  }
  const order: string[] = []
  const buckets = new Map<string, number[]>()
  const once = onceCounter(headers, valueColumn, fanout)
  let skipped = 0
  for (const row of cells.slice(1)) {
    const key = String(row[cIdx] ?? '')
    const n = parseNumber(String(row[vIdx] ?? ''))
    if (n === null) {
      if (String(row[vIdx] ?? '').trim() !== '') skipped += 1
      if (agg === 'count' && String(row[vIdx] ?? '').trim() === '') {
        // count empty measure still counts the row under its category
      } else if (agg !== 'count') {
        continue
      }
    }
    if (!buckets.has(key)) {
      buckets.set(key, [])
      order.push(key)
    }
    if (agg === 'count') {
      buckets.get(key)!.push(1)
    } else if (n !== null && once(row, agg === 'avg' ? key : '')) {
      buckets.get(key)!.push(n)
    }
  }
  const labels = order
  const values = labels.map((k) => aggValues(buckets.get(k) ?? [], agg === 'count' ? 'sum' : agg))
  const total = values.reduce((a, b) => a + b, 0)
  return { labels, values, skipped, total }
}

function stackedSeries(
  cells: EngineTable,
  categoryColumn: string,
  seriesColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const headers = headersOf(cells)
  const cIdx = colIndex(headers, categoryColumn)
  const sIdx = colIndex(headers, seriesColumn)
  const vIdx = colIndex(headers, valueColumn)
  if (cIdx < 0 || sIdx < 0 || vIdx < 0) {
    return { kind: 'bar_stacked', labels: [], values: [], series: [], total: 0, skippedCells: 0 }
  }
  const catOrder: string[] = []
  const seriesOrder: string[] = []
  const buckets = new Map<string, Map<string, number[]>>()
  const once = onceCounter(headers, valueColumn, fanout)
  let skipped = 0
  for (const row of cells.slice(1)) {
    const cat = String(row[cIdx] ?? '')
    const ser = String(row[sIdx] ?? '')
    const n = parseNumber(String(row[vIdx] ?? ''))
    if (n === null) {
      if (String(row[vIdx] ?? '').trim() !== '') skipped += 1
      continue
    }
    if (!buckets.has(cat)) {
      buckets.set(cat, new Map())
      catOrder.push(cat)
    }
    const inner = buckets.get(cat)!
    if (!inner.has(ser)) {
      inner.set(ser, [])
      if (!seriesOrder.includes(ser)) seriesOrder.push(ser)
    }
    if (once(row, agg === 'avg' ? `${cat}\0${ser}` : '')) inner.get(ser)!.push(n)
  }
  const series = seriesOrder.map((name) => ({
    name,
    values: catOrder.map((cat) => aggValues(buckets.get(cat)?.get(name) ?? [], agg)),
  }))
  const values = catOrder.map((_, i) => series.reduce((sum, s) => sum + (s.values[i] ?? 0), 0))
  const total = values.reduce((a, b) => a + b, 0)
  return { kind: 'bar_stacked', labels: catOrder, values, series, total, skippedCells: skipped }
}

function scatterPoints(
  cells: EngineTable,
  xColumn: string,
  yColumn: string,
): ChartSeriesResult {
  const headers = headersOf(cells)
  const xIdx = colIndex(headers, xColumn)
  const yIdx = colIndex(headers, yColumn)
  if (xIdx < 0 || yIdx < 0) {
    return { kind: 'scatter', labels: [], values: [], points: [], total: 0, skippedCells: 0 }
  }
  const points: ChartPoint[] = []
  let skipped = 0
  for (const row of cells.slice(1)) {
    const x = parseNumber(String(row[xIdx] ?? ''))
    const y = parseNumber(String(row[yIdx] ?? ''))
    if (x === null || y === null) {
      skipped += 1
      continue
    }
    points.push({ x, y })
  }
  const values = points.map((p) => p.y)
  const total = values.reduce((a, b) => a + b, 0)
  return {
    kind: 'scatter',
    labels: points.map((_, i) => String(i + 1)),
    values,
    points,
    total,
    skippedCells: skipped,
  }
}

function histogramBins(
  cells: EngineTable,
  valueColumn: string,
  bins: number,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const headers = headersOf(cells)
  const vIdx = colIndex(headers, valueColumn)
  if (vIdx < 0) {
    return { kind: 'histogram', labels: [], values: [], total: 0, skippedCells: 0 }
  }
  const nums: number[] = []
  const once = onceCounter(headers, valueColumn, fanout)
  let skipped = 0
  for (const row of cells.slice(1)) {
    const n = parseNumber(String(row[vIdx] ?? ''))
    if (n === null) {
      if (String(row[vIdx] ?? '').trim() !== '') skipped += 1
      continue
    }
    if (once(row)) nums.push(n)
  }
  if (nums.length === 0) {
    return { kind: 'histogram', labels: [], values: [], total: 0, skippedCells: skipped }
  }
  const binCount = Math.max(1, Math.min(20, Math.floor(bins) || 5))
  let min = nums[0]!
  let max = nums[0]!
  for (let i = 1; i < nums.length; i += 1) {
    const n = nums[i]!
    if (n < min) min = n
    if (n > max) max = n
  }
  const width = max === min ? 1 : (max - min) / binCount
  const counts = Array.from({ length: binCount }, () => 0)
  for (const n of nums) {
    let idx = Math.floor((n - min) / width)
    if (idx >= binCount) idx = binCount - 1
    if (idx < 0) idx = 0
    counts[idx]! += 1
  }
  const labels = counts.map((_, i) => {
    const a = min + i * width
    const b = i === binCount - 1 ? max : min + (i + 1) * width
    return `${formatShort(a)}–${formatShort(b)}`
  })
  const total = counts.reduce((a, b) => a + b, 0)
  return { kind: 'histogram', labels, values: counts, total, skippedCells: skipped }
}

function formatShort(n: number): string {
  if (Number.isInteger(n)) return String(n)
  return n.toFixed(1)
}

function donutShares(
  cells: EngineTable,
  categoryColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const grouped = groupNumeric(cells, categoryColumn, valueColumn, agg, fanout)
  const pairs = grouped.labels.map((label, i) => ({ label, value: grouped.values[i]! }))
  pairs.sort((a, b) => b.value - a.value)
  const top = pairs.slice(0, 5)
  const rest = pairs.slice(5)
  const autres = rest.reduce((s, p) => s + p.value, 0)
  const labels = top.map((p) => p.label)
  const values = top.map((p) => p.value)
  if (rest.length > 0) {
    labels.push('Autres')
    values.push(autres)
  }
  const total = values.reduce((a, b) => a + b, 0)
  return {
    kind: 'donut',
    labels,
    values,
    total,
    skippedCells: grouped.skipped,
  }
}

function heatmapGrid(
  cells: EngineTable,
  rowColumn: string,
  colColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const headers = headersOf(cells)
  const rIdx = colIndex(headers, rowColumn)
  const cIdx = colIndex(headers, colColumn)
  const vIdx = colIndex(headers, valueColumn)
  if (rIdx < 0 || cIdx < 0 || vIdx < 0) {
    return { kind: 'heatmap', labels: [], values: [], heat: [], total: 0, skippedCells: 0 }
  }
  const rowOrder: string[] = []
  const colOrder: string[] = []
  const buckets = new Map<string, number[]>()
  const once = onceCounter(headers, valueColumn, fanout)
  let skipped = 0
  for (const row of cells.slice(1)) {
    const r = String(row[rIdx] ?? '')
    const c = String(row[cIdx] ?? '')
    const n = parseNumber(String(row[vIdx] ?? ''))
    if (n === null) {
      if (String(row[vIdx] ?? '').trim() !== '') skipped += 1
      continue
    }
    if (!rowOrder.includes(r)) rowOrder.push(r)
    if (!colOrder.includes(c)) colOrder.push(c)
    const key = `${r}\0${c}`
    if (!buckets.has(key)) buckets.set(key, [])
    if (once(row, agg === 'avg' ? key : '')) buckets.get(key)!.push(n)
  }
  const heat: ChartHeatCell[] = []
  const values: number[] = []
  for (const r of rowOrder) {
    for (const c of colOrder) {
      const v = aggValues(buckets.get(`${r}\0${c}`) ?? [], agg)
      heat.push({ row: r, col: c, value: v })
      values.push(v)
    }
  }
  const total = values.reduce((a, b) => a + b, 0)
  return {
    kind: 'heatmap',
    labels: rowOrder.flatMap((r) => colOrder.map((c) => `${r}×${c}`)),
    values,
    heat,
    total,
    skippedCells: skipped,
  }
}

function waterfallBridge(
  cells: EngineTable,
  categoryColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fromLabel?: string,
  toLabel?: string,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const grouped = groupNumeric(cells, categoryColumn, valueColumn, agg, fanout)
  if (grouped.labels.length === 0) {
    return { kind: 'waterfall', labels: [], values: [], total: 0, skippedCells: grouped.skipped }
  }
  const from = fromLabel && grouped.labels.includes(fromLabel) ? fromLabel : grouped.labels[0]!
  const to =
    toLabel && grouped.labels.includes(toLabel)
      ? toLabel
      : grouped.labels[grouped.labels.length - 1]!
  const fromIdx = grouped.labels.indexOf(from)
  const toIdx = grouped.labels.indexOf(to)
  const start = grouped.values[fromIdx]!
  const end = grouped.values[toIdx]!
  const midLabels = grouped.labels.filter((l) => l !== from && l !== to)
  // Bridge: Start → category contributions → End (variance from A to B).
  const labels = [from, ...midLabels, to]
  const bridgeValues = [start]
  for (const label of midLabels) {
    bridgeValues.push(grouped.values[grouped.labels.indexOf(label)]!)
  }
  bridgeValues.push(end)
  return {
    kind: 'waterfall',
    labels,
    values: bridgeValues,
    total: end - start,
    skippedCells: grouped.skipped,
  }
}

/**
 * Compute chart series from a table. Never returns NaN values.
 * Totals reconcile with group_by / sum of the underlying measure when applicable.
 */
export function computeChartSeries(
  cells: EngineTable,
  spec: ChartSpec,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const agg = spec.agg ?? 'sum'
  const empty = (kind: ChartKind): ChartSeriesResult => ({
    kind,
    labels: [],
    values: [],
    total: 0,
    skippedCells: 0,
  })

  switch (spec.kind) {
    case 'bar_vertical':
    case 'bar_horizontal':
    case 'line':
    case 'area': {
      if (!spec.categoryColumn || !spec.valueColumn) return empty(spec.kind)
      const g = groupNumeric(cells, spec.categoryColumn, spec.valueColumn, agg, fanout)
      return {
        kind: spec.kind,
        labels: g.labels,
        values: g.values.map((v) => (Number.isFinite(v) ? v : 0)),
        total: g.total,
        skippedCells: g.skipped,
      }
    }
    case 'bar_stacked': {
      if (!spec.categoryColumn || !spec.seriesColumn || !spec.valueColumn) {
        return empty('bar_stacked')
      }
      return stackedSeries(cells, spec.categoryColumn, spec.seriesColumn, spec.valueColumn, agg, fanout)
    }
    case 'waterfall': {
      if (!spec.categoryColumn || !spec.valueColumn) return empty('waterfall')
      return waterfallBridge(
        cells,
        spec.categoryColumn,
        spec.valueColumn,
        agg,
        spec.fromLabel,
        spec.toLabel,
        fanout,
      )
    }
    case 'scatter': {
      if (!spec.xColumn || !spec.yColumn) return empty('scatter')
      return scatterPoints(cells, spec.xColumn, spec.yColumn)
    }
    case 'histogram': {
      if (!spec.valueColumn) return empty('histogram')
      return histogramBins(cells, spec.valueColumn, spec.bins ?? 5, fanout)
    }
    case 'donut': {
      if (!spec.categoryColumn || !spec.valueColumn) return empty('donut')
      return donutShares(cells, spec.categoryColumn, spec.valueColumn, agg, fanout)
    }
    case 'heatmap': {
      if (!spec.categoryColumn || !spec.seriesColumn || !spec.valueColumn) {
        return empty('heatmap')
      }
      return heatmapGrid(cells, spec.categoryColumn, spec.seriesColumn, spec.valueColumn, agg, fanout)
    }
    default: {
      const _exhaustive: never = spec.kind
      return _exhaustive
    }
  }
}

export function isChartKind(value: string): value is ChartKind {
  return (CHART_KINDS as readonly string[]).includes(value)
}

/** Index of chart kind in the 1/10 selector (1-based). */
export function chartKindIndex(kind: ChartKind): number {
  return CHART_KINDS.indexOf(kind) + 1
}

export function chartKindAt(index1Based: number): ChartKind {
  const i = ((Math.floor(index1Based) - 1) % CHART_KINDS.length + CHART_KINDS.length) % CHART_KINDS.length
  return CHART_KINDS[i]!
}
