/** 1-click KPI provenance — which Golden rows contribute to a measure. */

import { onceCounter, type JoinFanout } from '../csv/fanout.ts'
import { parseNumber } from '../csv/numbers.ts'
import type { KpiSpec } from '../csv/kpi.ts'
import type { EngineTable } from './types.ts'

export type KpiProvenance = {
  /** 0-based body row indices (exclude header). */
  rowIndices: number[]
  skippedByColumn: Record<string, number>
  contributingSum: number | null
}

/**
 * Rows that contribute to a KPI aggregation (non-skipped numeric cells).
 * For ratio: rows where both sides parse. Copies made by a join are not counted again.
 */
export function kpiContributingRows(
  cells: EngineTable,
  spec: KpiSpec,
  fanout?: JoinFanout[],
): KpiProvenance {
  const headers = cells[0] ?? []
  const skippedByColumn: Record<string, number> = {}
  const rowIndices: number[] = []
  let contributingSum = 0
  let any = false

  const markSkip = (column: string) => {
    skippedByColumn[column] = (skippedByColumn[column] ?? 0) + 1
  }

  if (spec.agg === 'ratio') {
    const nIdx = headers.indexOf(spec.numerator ?? '')
    const dIdx = headers.indexOf(spec.denominator ?? '')
    if (nIdx < 0 || dIdx < 0) {
      return { rowIndices: [], skippedByColumn, contributingSum: null }
    }
    const onceNumerator = onceCounter(headers, spec.numerator, fanout)
    for (let i = 1; i < cells.length; i += 1) {
      const row = cells[i]!
      const num = parseNumber(String(row[nIdx] ?? ''))
      const den = parseNumber(String(row[dIdx] ?? ''))
      if (num === null) {
        if (String(row[nIdx] ?? '').trim() !== '') markSkip(spec.numerator!)
        continue
      }
      if (den === null) {
        if (String(row[dIdx] ?? '').trim() !== '') markSkip(spec.denominator!)
        continue
      }
      rowIndices.push(i - 1)
      if (onceNumerator(row)) contributingSum += num
      any = true
    }
    return { rowIndices, skippedByColumn, contributingSum: any ? contributingSum : null }
  }

  if (spec.agg === 'count') {
    const col = spec.column
    const idx = col ? headers.indexOf(col) : -1
    const once = onceCounter(headers, col, fanout)
    for (let i = 1; i < cells.length; i += 1) {
      if (idx >= 0) {
        const raw = String(cells[i]![idx] ?? '').trim()
        if (raw === '' || !once(cells[i]!)) continue
      }
      rowIndices.push(i - 1)
    }
    return { rowIndices, skippedByColumn, contributingSum: rowIndices.length }
  }

  const idx = headers.indexOf(spec.column ?? '')
  if (idx < 0) {
    return { rowIndices: [], skippedByColumn, contributingSum: null }
  }
  const once = onceCounter(headers, spec.column, fanout)
  for (let i = 1; i < cells.length; i += 1) {
    const raw = String(cells[i]![idx] ?? '')
    const n = parseNumber(raw)
    if (n === null) {
      if (raw.trim() !== '') markSkip(spec.column!)
      continue
    }
    if (!once(cells[i]!)) continue
    rowIndices.push(i - 1)
    contributingSum += n
    any = true
  }
  return {
    rowIndices,
    skippedByColumn,
    contributingSum: any ? (spec.agg === 'mean' ? contributingSum / rowIndices.length : contributingSum) : null,
  }
}
