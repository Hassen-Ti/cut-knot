/** Pure chart series computation — JSON in/out, React SVG stays dumb. */

import {
  isOverlapColumn,
  onceCounter,
  OVERLAP_NOTE,
  overlapReason,
  type JoinFanout,
} from '../csv/fanout.ts'
import { numberToCell, numericColumnNames, parseNumber, totalOf } from '../csv/numbers.ts'
import { isNamed } from '../csv/parse.ts'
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

/** Kinds offered on screen. The others still give wrong or empty drawings. */
export const PICKER_CHART_KINDS: readonly ChartKind[] = CHART_KINDS.filter(
  (kind) => kind !== 'waterfall' && kind !== 'scatter' && kind !== 'heatmap',
)

/** Beyond these, bars are folded into « Autres » and lines are cut (with a note). */
export const MAX_BARS = 50
export const MAX_LINE_POINTS = 500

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
  /** Measure of the whole table, each joined row counted once — not the sum of `values`. */
  total: number
  skippedCells: number
  /** Shown under the chart: groups that overlap, categories cut. */
  note?: string
  /** Why there is nothing to draw. */
  reason?: string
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
      return totalOf(nums)
    case 'avg':
      return totalOf(nums) / nums.length
    case 'count':
      return nums.length
    default: {
      const _exhaustive: never = agg
      return _exhaustive
    }
  }
}

type Grouped = {
  labels: string[]
  values: number[]
  skipped: number
  total: number
  /** A joined row counts in several groups: they do not add up. */
  overlap: boolean
}

/** `fold` merges categories into one bucket, recounted from the rows rather than summed. */
function groupNumeric(
  cells: EngineTable,
  categoryColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fanout?: JoinFanout[],
  fold?: { keep: Set<string>; label: string },
): Grouped {
  const headers = headersOf(cells)
  const cIdx = colIndex(headers, categoryColumn)
  const vIdx = colIndex(headers, valueColumn)
  if (cIdx < 0 || vIdx < 0) {
    return { labels: [], values: [], skipped: 0, total: 0, overlap: false }
  }
  const order: string[] = []
  const buckets = new Map<string, number[]>()
  const once = onceCounter(headers, valueColumn, fanout)
  const onceOverall = onceCounter(headers, valueColumn, fanout)
  const overall: number[] = []
  let counted = 0
  let skipped = 0
  let folded = false
  for (const row of cells.slice(1)) {
    const category = String(row[cIdx] ?? '')
    const isFolded = fold !== undefined && !fold.keep.has(category)
    // Prefixed so a real category named like the bucket stays apart.
    const key = isFolded ? 'f' : `c${category}`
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
      if (isFolded) folded = true
      else order.push(key)
    }
    if (agg === 'count') {
      buckets.get(key)!.push(1)
      overall.push(1)
      counted += 1
    } else if (n !== null) {
      if (onceOverall(row)) overall.push(n)
      if (once(row, key)) {
        buckets.get(key)!.push(n)
        counted += 1
      }
    }
  }
  if (folded) order.push('f')
  const bucketAgg = agg === 'count' ? 'sum' : agg
  return {
    labels: order.map((k) => (k === 'f' ? fold!.label : k.slice(1))),
    values: order.map((k) => aggValues(buckets.get(k) ?? [], bucketAgg)),
    skipped,
    total: aggValues(overall, bucketAgg),
    overlap: counted > overall.length,
  }
}

/** Keeps the `max` largest categories (in table order) and folds the others into « Autres ». */
function groupTop(
  cells: EngineTable,
  categoryColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  max: number,
  fanout?: JoinFanout[],
): Grouped {
  const all = groupNumeric(cells, categoryColumn, valueColumn, agg, fanout)
  if (all.labels.length <= max) return all
  const keep = new Set(
    all.labels
      .map((label, i) => ({ label, size: Math.abs(all.values[i]!) }))
      .sort((a, b) => b.size - a.size)
      .slice(0, max)
      .map((p) => p.label),
  )
  const label = `Autres (${all.labels.length - max})`
  return groupNumeric(cells, categoryColumn, valueColumn, agg, fanout, { keep, label })
}

const overlapNote = (overlap: boolean) => (overlap ? `Attention : ${OVERLAP_NOTE}` : undefined)

const MAX_STACK_SERIES = 8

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
  const seriesOrder = new Set<string>()
  const buckets = new Map<string, Map<string, number[]>>()
  const once = onceCounter(headers, valueColumn, fanout)
  const onceOverall = onceCounter(headers, valueColumn, fanout)
  const overall: number[] = []
  let counted = 0
  // Fold rare categories and series first, so the drawing stays readable.
  const topOf = (column: string, max: number) => {
    const top = groupTop(cells, column, valueColumn, agg, max, fanout)
    const all = new Set(cells.slice(1).map((row) => String(row[colIndex(headers, column)] ?? '')))
    if (all.size <= max) return { keep: all, label: '' }
    return { keep: new Set(top.labels.slice(0, max)), label: top.labels[max] ?? 'Autres' }
  }
  const cats = topOf(categoryColumn, MAX_BARS)
  const sers = topOf(seriesColumn, MAX_STACK_SERIES)
  let skipped = 0
  for (const row of cells.slice(1)) {
    const rawCat = String(row[cIdx] ?? '')
    const rawSer = String(row[sIdx] ?? '')
    const cat = cats.keep.has(rawCat) ? rawCat : cats.label
    const ser = sers.keep.has(rawSer) ? rawSer : sers.label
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
      seriesOrder.add(ser)
    }
    if (onceOverall(row)) overall.push(n)
    if (once(row, `${cat}\0${ser}`)) {
      inner.get(ser)!.push(n)
      counted += 1
    }
  }
  const series = [...seriesOrder].map((name) => ({
    name,
    values: catOrder.map((cat) => aggValues(buckets.get(cat)?.get(name) ?? [], agg)),
  }))
  const values = catOrder.map((_, i) => totalOf(series.map((s) => s.values[i] ?? 0)))
  return {
    kind: 'bar_stacked',
    labels: catOrder,
    values,
    series,
    total: aggValues(overall, agg),
    skippedCells: skipped,
    note: overlapNote(counted > overall.length),
  }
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
  const total = totalOf(values)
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
  let min = nums[0]!
  let max = nums[0]!
  for (let i = 1; i < nums.length; i += 1) {
    const n = nums[i]!
    if (n < min) min = n
    if (n > max) max = n
  }
  const binCount = max === min ? 1 : Math.max(1, Math.min(20, Math.floor(bins) || 5))
  const width = max === min ? 1 : (max - min) / binCount
  // Enough decimals to tell two neighbouring bounds apart, however small the amounts.
  const decimals = Math.min(15, Math.max(0, 1 - Math.floor(Math.log10(width))))
  const bound = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: decimals })
  const counts = Array.from({ length: binCount }, () => 0)
  for (const n of nums) {
    let idx = Math.floor((n - min) / width)
    if (idx >= binCount) idx = binCount - 1
    if (idx < 0) idx = 0
    counts[idx]! += 1
  }
  const labels = counts.map((_, i) => {
    if (max === min) return numberToCell(min)
    const b = i === binCount - 1 ? max : min + (i + 1) * width
    return `${bound.format(min + i * width)} à ${bound.format(b)}`
  })
  const total = counts.reduce((a, b) => a + b, 0)
  return { kind: 'histogram', labels, values: counts, total, skippedCells: skipped }
}

function donutShares(
  cells: EngineTable,
  categoryColumn: string,
  valueColumn: string,
  agg: ChartAgg,
  fanout?: JoinFanout[],
): ChartSeriesResult {
  const all = groupNumeric(cells, categoryColumn, valueColumn, agg, fanout)
  if (all.values.some((v) => v < 0)) {
    return {
      kind: 'donut',
      labels: [],
      values: [],
      total: all.total,
      skippedCells: all.skipped,
      reason: 'Un donut ne peut pas montrer de valeurs négatives : choisissez des barres',
    }
  }
  const top = all.labels
    .map((label, i) => ({ label, value: all.values[i]! }))
    .sort((a, b) => b.value - a.value)
    .slice(0, 5)
  const labels = top.map((p) => p.label)
  const values = top.map((p) => p.value)
  if (all.labels.length > 5) {
    const folded = groupNumeric(cells, categoryColumn, valueColumn, agg, fanout, {
      keep: new Set(labels),
      label: 'Autres',
    })
    labels.push('Autres')
    values.push(folded.values[folded.values.length - 1]!)
  }
  return {
    kind: 'donut',
    labels,
    values,
    total: all.total,
    skippedCells: all.skipped,
    note: overlapNote(all.overlap),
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
  const onceOverall = onceCounter(headers, valueColumn, fanout)
  const overall: number[] = []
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
    if (onceOverall(row)) overall.push(n)
    if (once(row, key)) buckets.get(key)!.push(n)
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
  const total = aggValues(overall, agg)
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
  const empty = (kind: ChartKind, reason = 'Choisissez les colonnes du graphique'): ChartSeriesResult => ({
    kind,
    labels: [],
    values: [],
    total: 0,
    skippedCells: 0,
    reason,
  })

  const headers = headersOf(cells)
  const used =
    spec.kind === 'scatter'
      ? [spec.xColumn, spec.yColumn]
      : spec.kind === 'histogram'
        ? [spec.valueColumn]
        : spec.kind === 'bar_stacked' || spec.kind === 'heatmap'
          ? [spec.categoryColumn, spec.seriesColumn, spec.valueColumn]
          : [spec.categoryColumn, spec.valueColumn]
  const absent = used.find((column) => column !== undefined && column !== '' && !headers.includes(column))
  if (absent !== undefined) return empty(spec.kind, `Colonne « ${absent} » introuvable`)
  if (agg !== 'count' && isOverlapColumn(spec.valueColumn, fanout)) {
    // Subtotals can be drawn one per bar, but never merged or shared out.
    const oneRowPerBar =
      new Set(cells.slice(1).map((row) => row[colIndex(headers, spec.categoryColumn)] ?? '')).size ===
      cells.length - 1
    // Too many bars would be merged into « Autres »; a long line is only cut.
    const drawable =
      spec.kind === 'line' ||
      spec.kind === 'area' ||
      ((spec.kind === 'bar_vertical' || spec.kind === 'bar_horizontal') && cells.length - 1 <= MAX_BARS)
    if (!drawable || !oneRowPerBar) {
      return empty(spec.kind, overlapReason(spec.valueColumn!, fanout))
    }
  }

  switch (spec.kind) {
    case 'bar_vertical':
    case 'bar_horizontal':
    case 'line':
    case 'area': {
      if (!spec.categoryColumn || !spec.valueColumn) return empty(spec.kind)
      const isLine = spec.kind === 'line' || spec.kind === 'area'
      const g = isLine
        ? groupNumeric(cells, spec.categoryColumn, spec.valueColumn, agg, fanout)
        : groupTop(cells, spec.categoryColumn, spec.valueColumn, agg, MAX_BARS, fanout)
      if (g.labels.length === 0) return empty(spec.kind, `Aucun nombre dans « ${spec.valueColumn} »`)
      // An « Autres » point would break the order of a line: cut it and say so.
      const cut = isLine && g.labels.length > MAX_LINE_POINTS
      const notes = [
        overlapNote(g.overlap || isOverlapColumn(spec.valueColumn, fanout)),
        cut ? `${MAX_LINE_POINTS} premiers points sur ${g.labels.length}` : undefined,
      ].filter(Boolean)
      return {
        kind: spec.kind,
        labels: cut ? g.labels.slice(0, MAX_LINE_POINTS) : g.labels,
        values: cut ? g.values.slice(0, MAX_LINE_POINTS) : g.values,
        total: g.total,
        skippedCells: g.skipped,
        note: notes.length > 0 ? notes.join(' · ') : undefined,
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

const ID_HEADER = /(^|[\s_-])id([\s_-]|$)|^(n°|réf|ref|code)/i

/**
 * Columns a new chart starts with: a real amount, split by a text column whose values repeat.
 * An identifier (one bar per row) is only used when there is nothing else.
 */
export function defaultChartColumns(cells: EngineTable): {
  category: string
  value: string
  series: string
} {
  const headers = headersOf(cells)
  // Exports often start with an unnamed row number: never a good first choice.
  const named = headers.filter(isNamed)
  const numeric = numericColumnNames(cells).filter((h) => isNamed(h) && !ID_HEADER.test(h))
  const value =
    numeric.find((h) => /montant|co[uû]t|prix|€/i.test(h)) ??
    numeric[numeric.length - 1] ??
    named[named.length - 1] ??
    ''
  const rows = cells.length - 1
  const others = named.filter((h) => h !== value)
  const repeats = (header: string) => {
    const idx = headers.indexOf(header)
    return new Set(cells.slice(1).map((row) => row[idx] ?? '')).size < rows
  }
  const text = others.filter((h) => !ID_HEADER.test(h) && !numeric.includes(h))
  const ranked = [...text.filter(repeats), ...text, ...others]
  const category = ranked[0] ?? named[0] ?? ''
  return { category, value, series: ranked.find((h) => h !== category) ?? category }
}

/** Index of chart kind in the 1/10 selector (1-based). */
export function chartKindIndex(kind: ChartKind): number {
  return CHART_KINDS.indexOf(kind) + 1
}

export function chartKindAt(index1Based: number): ChartKind {
  const i = ((Math.floor(index1Based) - 1) % CHART_KINDS.length + CHART_KINDS.length) % CHART_KINDS.length
  return CHART_KINDS[i]!
}
