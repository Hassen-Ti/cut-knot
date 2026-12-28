/** group_by — sum / avg / min / max / count by category column (Forge + Board charts). */

import {
  isOverlapColumn,
  onceCounter,
  OVERLAP_NOTE,
  overlapReason,
  type JoinFanout,
} from '../csv/fanout.ts'
import { mergedToCell, parseNumber, Total } from '../csv/numbers.ts'
import type { EngineTable } from './types.ts'

export const GROUP_BY_AGGS = ['sum', 'avg', 'min', 'max', 'count'] as const
export type GroupByAgg = (typeof GROUP_BY_AGGS)[number]

export type GroupBySpec = {
  categoryColumn: string
  valueColumn: string
  agg: GroupByAgg
}

export type GroupByResult = {
  cells: EngineTable
  beforeRows: number
  afterRows: number
  skippedCells: number
  skippedByColumn: Record<string, number>
  log: string
  /** Numeric totals per group (same order as body rows). */
  values: number[]
  /** Measure of the whole table, each joined row counted once — not the sum of the groups. */
  total: number
  /** What the result table must carry for later totals: its groups may share joined rows. */
  fanout: JoinFanout[]
  /** Set when nothing could be computed; `cells` is then the untouched input. */
  error?: string
}

function measureLabel(agg: GroupByAgg, column: string): string {
  switch (agg) {
    case 'sum':
      return `Somme_${column}`
    case 'avg':
      return `Moyenne_${column}`
    case 'min':
      return `Min_${column}`
    case 'max':
      return `Max_${column}`
    case 'count':
      return `Count_${column}`
    default: {
      const _exhaustive: never = agg
      return _exhaustive
    }
  }
}

export function executeGroupBy(
  cells: EngineTable,
  spec: GroupBySpec,
  fanout?: JoinFanout[],
): GroupByResult {
  const before = Math.max(0, cells.length - 1)
  const headers = cells[0] ?? []
  const cIdx = headers.indexOf(spec.categoryColumn)
  const vIdx = headers.indexOf(spec.valueColumn)
  const fail = (error: string): GroupByResult => ({
    cells,
    beforeRows: before,
    afterRows: before,
    skippedCells: 0,
    skippedByColumn: {},
    log: error,
    values: [],
    total: 0,
    fanout: fanout ?? [],
    error,
  })
  if (!(GROUP_BY_AGGS as readonly string[]).includes(spec.agg)) {
    return fail(`Calcul « ${spec.agg} » inconnu`)
  }
  if (cIdx < 0) return fail(`Colonne « ${spec.categoryColumn} » introuvable`)
  if (vIdx < 0 && spec.agg !== 'count') return fail(`Colonne « ${spec.valueColumn} » introuvable`)
  if ((spec.agg === 'sum' || spec.agg === 'avg') && isOverlapColumn(spec.valueColumn, fanout)) {
    return fail(overlapReason(spec.valueColumn, fanout))
  }

  const order: string[] = []
  const sums = new Map<string, Total>()
  const counts = new Map<string, number>()
  const rates = new Map<string, number>()
  const extremes = new Map<string, number>()
  const extreme = spec.agg === 'min' ? Math.min : spec.agg === 'max' ? Math.max : null
  // A joined row counts once per group; the grand total counts it once overall.
  const once = onceCounter(headers, spec.valueColumn, fanout)
  const onceOverall = onceCounter(headers, spec.valueColumn, fanout)
  const totalSum = new Total()
  let totalCount = 0
  let countedInGroups = 0
  let skipped = 0
  let repeated = 0
  const skippedByColumn: Record<string, number> = {}

  for (const row of cells.slice(1)) {
    const key = String(row[cIdx] ?? '')
    if (!sums.has(key)) {
      sums.set(key, new Total())
      counts.set(key, 0)
      order.push(key)
    }
    if (spec.agg === 'count') {
      counts.set(key, (counts.get(key) ?? 0) + 1)
      continue
    }
    const n = parseNumber(String(row[vIdx] ?? ''))
    if (n === null) {
      if (String(row[vIdx] ?? '').trim() !== '') {
        skipped += 1
        skippedByColumn[spec.valueColumn] = (skippedByColumn[spec.valueColumn] ?? 0) + 1
      }
      continue
    }
    const first = onceOverall(row)
    const firstInGroup = once(row, key)
    if ((extreme || firstInGroup) && String(row[vIdx]).includes('%')) rates.set(key, (rates.get(key) ?? 0) + 1)
    if (first) totalCount += 1
    if (firstInGroup) countedInGroups += 1
    if (extreme) {
      // Copies made by a join cannot change the smallest or the largest value.
      extremes.set(key, extreme(n, extremes.get(key) ?? n))
      counts.set(key, (counts.get(key) ?? 0) + 1)
      continue
    }
    if (first) totalSum.add(n)
    if (!firstInGroup) {
      repeated += 1
      continue
    }
    sums.get(key)!.add(n)
    counts.set(key, (counts.get(key) ?? 0) + 1)
  }

  const outHeader = [spec.categoryColumn, measureLabel(spec.agg, spec.valueColumn)]
  const out: EngineTable = [outHeader]
  const values: number[] = []
  for (const key of order) {
    const count = counts.get(key) ?? 0
    let value = 0
    switch (spec.agg) {
      case 'sum':
        value = sums.get(key)!.value
        break
      case 'avg':
        value = count > 0 ? sums.get(key)!.value / count : 0
        break
      case 'min':
      case 'max':
        value = extremes.get(key) ?? 0
        break
      case 'count':
        value = count
        break
      default: {
        const _exhaustive: never = spec.agg
        return _exhaustive
      }
    }
    values.push(value)
    // A group without any number has no sum and no average: blank, not 0.
    out.push([key, spec.agg !== 'count' && count === 0 ? '' : mergedToCell(value, count, rates.get(key) ?? 0)])
  }

  let total = before
  if (spec.agg === 'sum') total = totalSum.value
  if (spec.agg === 'avg') total = totalCount > 0 ? totalSum.value / totalCount : 0
  if (extreme) total = extremes.size > 0 ? [...extremes.values()].reduce((a, b) => extreme(a, b)) : 0
  const overlap =
    countedInGroups > totalCount || (extreme !== null && isOverlapColumn(spec.valueColumn, fanout))
  const after = out.length - 1
  const skipNote =
    (skipped > 0 ? `, ${skipped} valeurs non numériques ignorées` : '') +
    (repeated > 0 ? `, ${repeated} valeurs recopiées par la jointure non recomptées` : '') +
    (overlap ? `, ${OVERLAP_NOTE}` : '')
  return {
    cells: out,
    beforeRows: before,
    afterRows: after,
    skippedCells: skipped,
    skippedByColumn,
    log: `group_by ${spec.agg}(${spec.valueColumn}) by ${spec.categoryColumn}: ${before} → ${after} groupes${skipNote}`,
    values,
    total,
    fanout: overlap ? [{ key: spec.categoryColumn, columns: [outHeader[1]!], overlap: true }] : [],
  }
}
