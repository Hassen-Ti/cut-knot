import { isOverlapColumn, onceCounter, overlapReason, type JoinFanout } from './fanout.ts'
import { numericColumnNames, parseNumber, Total } from './numbers.ts'
import { isNamed } from './parse.ts'

export const KPI_AGGS = ['sum', 'mean', 'count', 'ratio'] as const
export type KpiAgg = (typeof KPI_AGGS)[number]

export const KPI_AGG_LABELS: Record<KpiAgg, string> = {
  sum: 'Somme',
  mean: 'Moyenne',
  count: 'Nombre',
  ratio: 'Ratio',
}

export type KpiSpec = {
  agg: KpiAgg
  column?: string
  numerator?: string
  denominator?: string
}

function columnIndex(headers: string[], name: string | undefined): number {
  if (!name) return -1
  return headers.indexOf(name)
}

export function defaultKpiSpec(cells: string[][] | undefined): KpiSpec | null {
  const cols = numericColumnNames(cells).filter(isNamed)
  if (cols.length === 0) return null
  return { agg: 'mean', column: cols[cols.length - 1] }
}

export type KpiResult = {
  value: number | null
  skippedCells: number
  skippedByColumn?: Record<string, number>
  /** Copies made by a join on a repeated key, left out so each right row counts once. */
  repeatedCells?: number
  /** Ratio only: rows left out because their denominator is blank. */
  blankDenominatorRows?: number
  /** Ratio only: rows left out because their numerator is blank. */
  blankNumeratorRows?: number
  /** Why there is no value — always set when `value` is null. */
  reason?: string
}

const missing = (column: string | undefined): KpiResult => ({
  value: null,
  skippedCells: 0,
  reason: column ? `Colonne « ${column} » introuvable` : 'Aucune colonne choisie',
})

/**
 * Ratio = SUM(A)/SUM(B) over rows where both A and B parse, so numerator and
 * denominator always cover the same rows. `fanout` marks columns copied by a join.
 */
export function computeKpi(
  cells: string[][] | undefined,
  spec: KpiSpec,
  fanout?: JoinFanout[],
): KpiResult {
  if (!cells || cells.length < 2 || !cells[0]) {
    return { value: null, skippedCells: 0, reason: 'Aucune ligne à calculer' }
  }
  const headers = cells[0]
  if (spec.agg !== 'count') {
    const overlapping = [spec.column, spec.numerator, spec.denominator].find((c) =>
      isOverlapColumn(c, fanout),
    )
    if (overlapping && cells.length > 2) {
      return { value: null, skippedCells: 0, reason: overlapReason(overlapping, fanout) }
    }
  }

  switch (spec.agg) {
    case 'sum':
    case 'mean':
    case 'count': {
      const idx = columnIndex(headers, spec.column)
      if (idx < 0) return missing(spec.column)
      const once = onceCounter(headers, spec.column, fanout)
      let skippedCells = 0
      let repeatedCells = 0
      const sum = new Total()
      let count = 0
      for (const row of cells.slice(1)) {
        const raw = row[idx] ?? ''
        if (raw.trim() === '') continue
        const n = parseNumber(raw)
        if (n === null) {
          skippedCells++
        } else if (once(row)) {
          sum.add(n)
          count++
        } else {
          repeatedCells++
        }
      }
      if (spec.agg === 'count') return { value: count, skippedCells, repeatedCells }
      if (count === 0) {
        return { value: null, skippedCells, repeatedCells, reason: `Aucun nombre dans « ${spec.column} »` }
      }
      return { value: spec.agg === 'mean' ? sum.value / count : sum.value, skippedCells, repeatedCells }
    }
    case 'ratio': {
      const idxA = columnIndex(headers, spec.numerator)
      const idxB = columnIndex(headers, spec.denominator)
      if (idxA < 0) return missing(spec.numerator)
      if (idxB < 0) return missing(spec.denominator)
      const onceA = onceCounter(headers, spec.numerator, fanout)
      const onceB = onceCounter(headers, spec.denominator, fanout)
      const totalA = new Total()
      const totalB = new Total()
      let skippedA = 0
      let skippedB = 0
      let repeatedCells = 0
      let blankDenominatorRows = 0
      let blankNumeratorRows = 0
      for (const row of cells.slice(1)) {
        const rawA = row[idxA] ?? ''
        const rawB = row[idxB] ?? ''
        if (rawA.trim() === '') {
          if (parseNumber(rawB) !== null) blankNumeratorRows++
          continue
        }
        const a = parseNumber(rawA)
        if (a === null) {
          skippedA++
          continue
        }
        if (rawB.trim() === '') {
          blankDenominatorRows++
          continue
        }
        const b = parseNumber(rawB)
        if (b === null) {
          skippedB++
          continue
        }
        if (onceA(row)) totalA.add(a)
        else repeatedCells++
        if (onceB(row)) totalB.add(b)
        else repeatedCells++
      }
      const sumB = totalB.value
      const skippedByColumn: Record<string, number> = {}
      if (skippedA > 0 && spec.numerator) skippedByColumn[spec.numerator] = skippedA
      if (skippedB > 0 && spec.denominator) skippedByColumn[spec.denominator] = skippedB
      return {
        value: sumB === 0 ? null : totalA.value / sumB,
        skippedCells: skippedA + skippedB,
        skippedByColumn,
        repeatedCells,
        blankDenominatorRows,
        blankNumeratorRows,
        reason: sumB === 0 ? `Division impossible : total de « ${spec.denominator} » nul` : undefined,
      }
    }
    default: {
      const _exhaustive: never = spec.agg
      return _exhaustive
    }
  }
}

// Building an Intl formatter costs far more than using one: keep a single instance each.
const COUNT_FORMAT = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 })
const RATIO_FORMAT = new Intl.NumberFormat('fr-FR', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 2,
})
const SUM_FORMAT = new Intl.NumberFormat('fr-FR', {
  maximumFractionDigits: 2,
  minimumFractionDigits: 0,
})

/** Rounding 0,004 to two decimals would show 0. */
const SMALL_FORMAT = new Intl.NumberFormat('fr-FR', { maximumSignificantDigits: 3 })

/** Display only: never store the result back into a table. */
export function formatMeasure(value: number | null, agg: KpiAgg): string {
  if (value == null || !Number.isFinite(value)) return '—'
  if (value === 0) value = 0 // -0 would be written « -0 »
  else if (agg !== 'count' && Math.abs(value) < 0.01) return SMALL_FORMAT.format(value)
  switch (agg) {
    case 'count':
      return COUNT_FORMAT.format(value)
    case 'ratio':
      return RATIO_FORMAT.format(value)
    case 'sum':
    case 'mean':
      return SUM_FORMAT.format(value)
    default: {
      const _exhaustive: never = agg
      return _exhaustive
    }
  }
}

export function measureFromGolden(cells: string[][] | undefined, spec: KpiSpec | null): string {
  if (!spec) return '—'
  return formatMeasure(computeKpi(cells, spec).value, spec.agg)
}

/** Why there is no value, and everything left out, in one line — undefined when nothing to say. */
export function kpiSkippedWarning(
  result: KpiResult,
  spec: KpiSpec | null,
): string | undefined {
  const parts: string[] = result.reason ? [result.reason] : []
  const skipped = (count: number, column: string | undefined) => {
    const noun = count === 1 ? 'valeur non numérique ignorée' : 'valeurs non numériques ignorées'
    parts.push(`${count} ${noun}${column ? ` (${column})` : ''}`)
  }
  if (result.skippedByColumn && Object.keys(result.skippedByColumn).length > 0) {
    for (const [col, count] of Object.entries(result.skippedByColumn)) skipped(count, col)
  } else if (result.skippedCells > 0) {
    skipped(result.skippedCells, spec?.agg === 'ratio' ? spec.numerator : spec?.column)
  }

  const blank = (count: number, column: string) => {
    if (count > 0) parts.push(`${count} ${count === 1 ? 'ligne' : 'lignes'} sans ${column} ${count === 1 ? 'exclue' : 'exclues'} du ratio`)
  }
  blank(result.blankDenominatorRows ?? 0, spec?.denominator ?? 'dénominateur')
  blank(result.blankNumeratorRows ?? 0, spec?.numerator ?? 'numérateur')
  const repeated = result.repeatedCells ?? 0
  if (repeated > 0) {
    parts.push(
      repeated === 1
        ? '1 valeur recopiée par la jointure non recomptée'
        : `${repeated} valeurs recopiées par la jointure non recomptées`,
    )
  }
  return parts.length > 0 ? parts.join(', ') : undefined
}

export function isKpiAgg(value: string): value is KpiAgg {
  return (KPI_AGGS as readonly string[]).includes(value)
}
