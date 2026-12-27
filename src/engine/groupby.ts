/** group_by — sum / avg / count by category column (Forge + Board charts). */

import { onceCounter, type JoinFanout } from '../csv/fanout.ts'
import { parseNumber } from '../csv/numbers.ts'
import { formatMeasure } from '../csv/kpi.ts'
import type { EngineTable } from './types.ts'

export type GroupByAgg = 'sum' | 'avg' | 'count'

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
  total: number
}

function measureLabel(agg: GroupByAgg, column: string): string {
  switch (agg) {
    case 'sum':
      return `Somme_${column}`
    case 'avg':
      return `Moyenne_${column}`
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
  if (cIdx < 0) {
    return {
      cells,
      beforeRows: before,
      afterRows: before,
      skippedCells: 0,
      skippedByColumn: {},
      log: `group_by: column ${spec.categoryColumn} not found`,
      values: [],
      total: 0,
    }
  }
  if (vIdx < 0 && spec.agg !== 'count') {
    return {
      cells,
      beforeRows: before,
      afterRows: before,
      skippedCells: 0,
      skippedByColumn: {},
      log: `group_by: column ${spec.valueColumn} not found`,
      values: [],
      total: 0,
    }
  }

  const order: string[] = []
  const sums = new Map<string, number>()
  const counts = new Map<string, number>()
  // Sums count a joined row once overall (totals reconcile); averages, once per group.
  const once = onceCounter(headers, spec.valueColumn, fanout)
  let skipped = 0
  let repeated = 0
  const skippedByColumn: Record<string, number> = {}

  for (const row of cells.slice(1)) {
    const key = String(row[cIdx] ?? '')
    if (!sums.has(key)) {
      sums.set(key, 0)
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
    if (!once(row, spec.agg === 'avg' ? key : '')) {
      repeated += 1
      continue
    }
    sums.set(key, (sums.get(key) ?? 0) + n)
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
        value = sums.get(key) ?? 0
        break
      case 'avg':
        value = count > 0 ? (sums.get(key) ?? 0) / count : 0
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
    const display =
      spec.agg === 'count' ? String(value) : formatMeasure(value, spec.agg === 'avg' ? 'mean' : 'sum')
    out.push([key, display])
  }

  const total = values.reduce((a, b) => a + b, 0)
  const after = out.length - 1
  const skipNote =
    (skipped > 0 ? `, ${skipped} valeurs non numériques ignorées` : '') +
    (repeated > 0 ? `, ${repeated} valeurs recopiées par la jointure non recomptées` : '')
  return {
    cells: out,
    beforeRows: before,
    afterRows: after,
    skippedCells: skipped,
    skippedByColumn,
    log: `group_by ${spec.agg}(${spec.valueColumn}) by ${spec.categoryColumn}: ${before} → ${after} groupes${skipNote}`,
    values,
    total,
  }
}
