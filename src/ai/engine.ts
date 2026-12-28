/** Deterministic engine that executes typed AI actions. AI never computes; engine does. */

import { isFanoutKey, withDecidedColumn, type JoinFanout } from '../csv/fanout.ts'
import { joinFanoutLog, joinOrphanLog, leftJoin } from '../csv/join.ts'
import { computeKpi, formatMeasure, kpiSkippedWarning, type KpiSpec } from '../csv/kpi.ts'
import { parseNumber } from '../csv/numbers.ts'
import { executeGroupBy } from '../engine/groupby.ts'
import type { AiAction, CompareOperator, CreateKpiAction } from './actions.ts'

export type EngineContext = {
  /** Targeted left/primary table. */
  cells: string[][]
  /** Optional right table for join. */
  rightCells?: string[][]
  rightSourceName?: string
  /** Columns of `rightCells` copied by an earlier join. */
  rightFanout?: JoinFanout[]
  /** Columns of `cells` copied by an earlier join. */
  fanout?: JoinFanout[]
}

export type EngineResult = {
  cells: string[][]
  affectedRows: number
  log: string
  /** Present when create_kpi ran — Board creates the KPI item. */
  kpi?: CreateKpiAction & { measure: string; skippedWarning?: string }
  orphanLog?: string
  /** Set when the action changed which columns are copies; absent = same as before. */
  fanout?: JoinFanout[]
  fanoutLog?: string
  /** What the user must know about the result, already part of `log`. */
  note?: string
  /** Set when nothing was done; `cells` is then the untouched input. */
  error?: string
}

function fail(cells: string[][], error: string): EngineResult {
  return { cells, affectedRows: 0, log: error, error }
}

const columnMissing = (column: string) => `Colonne « ${column} » introuvable`
const keyLocked = (column: string) =>
  `« ${column} » est la clé de la jointure : modifiez-la dans la source`

/** Numeric when both sides parse as numbers; blank only equals blank (never 0). */
function matchesCondition(cell: string, operator: CompareOperator, value: string | number): boolean {
  const left = parseNumber(cell)
  const right = typeof value === 'number' ? value : parseNumber(value)
  const numeric = left !== null && right !== null
  const equal = () => {
    if (numeric) return left === right
    const text = String(value)
    return cell === text || (cell.trim() === '' && text.trim() === '')
  }
  switch (operator) {
    case '>':
      return numeric && left > right
    case '<':
      return numeric && left < right
    case '>=':
      return numeric && left >= right
    case '<=':
      return numeric && left <= right
    case '=':
      return equal()
    case '!=':
      return !equal()
    default: {
      const _exhaustive: never = operator
      return _exhaustive
    }
  }
}

const TEXT_ORDER = new Intl.Collator('fr')

export function executeAction(ctx: EngineContext, action: AiAction): EngineResult {
  const cells = ctx.cells
  if (cells.length === 0) {
    return { cells, affectedRows: 0, log: 'No data' }
  }

  const headers = cells[0] ?? []

  switch (action.type) {
    case 'clean_column': {
      const idx = headers.indexOf(action.column)
      if (idx < 0) return fail(cells, columnMissing(action.column))

      if (action.operation === 'remove_blanks') {
        const kept = [headers]
        let removed = 0
        for (const row of cells.slice(1)) {
          const cell = (row[idx] ?? '').trim()
          if (cell === '') {
            removed++
          } else {
            kept.push(row)
          }
        }
        return {
          cells: kept,
          affectedRows: removed,
          log: `Cleaned ${action.column} (remove_blanks): ${removed} blank rows removed, ${kept.length - 1} rows kept`,
        }
      }

      if (action.operation === 'remove_duplicates') {
        const seen = new Set<string>()
        const kept = [headers]
        let removed = 0
        for (const row of cells.slice(1)) {
          const key = row[idx] ?? ''
          if (seen.has(key)) {
            removed++
          } else {
            seen.add(key)
            kept.push(row)
          }
        }
        return {
          cells: kept,
          affectedRows: removed,
          log: `Cleaned ${action.column} (remove_duplicates): ${removed} duplicates removed, ${kept.length - 1} rows kept`,
        }
      }

      let affected = 0
      const cleaned = cells.map((row, i) => {
        if (i === 0) return row
        const cell = row[idx] ?? ''
        const newCell = cell.trim()
        if (newCell !== cell) affected++
        return row.map((c, j) => (j === idx ? newCell : c))
      })
      return {
        cells: cleaned,
        affectedRows: affected,
        log: `Cleaned ${action.column} (trim): ${affected} cells modified`,
      }
    }

    case 'drop_column': {
      const idx = headers.indexOf(action.column)
      if (idx < 0) return fail(cells, columnMissing(action.column))
      if (isFanoutKey(action.column, ctx.fanout)) return fail(cells, keyLocked(action.column))
      const dropped = cells.map((row) => row.filter((_, i) => i !== idx))
      return {
        cells: dropped,
        affectedRows: cells.length - 1,
        log: `Dropped column ${action.column}: ${cells.length - 1} rows affected`,
      }
    }

    case 'deduplicate': {
      const indices = action.keyColumns.map((col) => headers.indexOf(col))
      if (indices.some((i) => i < 0)) {
        return fail(cells, 'Colonne clé introuvable')
      }
      const seen = new Set<string>()
      const deduped = [headers]
      let removed = 0
      for (const row of cells.slice(1)) {
        const key = indices.map((i) => row[i] ?? '').join('|')
        if (seen.has(key)) {
          removed++
        } else {
          seen.add(key)
          deduped.push(row)
        }
      }
      return {
        cells: deduped,
        affectedRows: removed,
        log: `Deduplicated on ${action.keyColumns.join(', ')}: ${removed} duplicates removed, ${deduped.length - 1} rows kept`,
      }
    }

    case 'join': {
      const right = ctx.rightCells
      if (!right || right.length === 0) {
        return fail(cells, 'Join requires a right-side Source')
      }
      const before = Math.max(0, cells.length - 1)
      const joined = leftJoin(cells, right, ctx.fanout, ctx.rightFanout)
      const name = ctx.rightSourceName ?? action.rightSourceName ?? 'right'
      const orphanLog = joinOrphanLog(name, joined.orphanRightRows)
      const after = Math.max(0, joined.cells.length - 1)
      return {
        cells: joined.cells,
        affectedRows: Math.abs(after - before) + joined.orphanRightRows + joined.aggregatedRightRows,
        log: `Join with ${name}: ${before} → ${after} lignes${
          joined.aggregatedRightRows > 0 ? `, ${joined.aggregatedRightRows} doublons agrégés` : ''
        }${joined.orphanRightRows > 0 ? `, ${joined.orphanRightRows} sans correspondance` : ''}`,
        orphanLog,
        fanout: joined.fanout,
        fanoutLog: joinFanoutLog(name, joined.key, joined.repeatedLeftRows),
      }
    }

    case 'filter': {
      const idx = headers.indexOf(action.column)
      if (idx < 0) return fail(cells, columnMissing(action.column))
      const filtered = [headers]
      let removed = 0
      for (const row of cells.slice(1)) {
        if (matchesCondition(row[idx] ?? '', action.operator, action.value)) {
          filtered.push(row)
        } else {
          removed++
        }
      }
      return {
        cells: filtered,
        affectedRows: removed,
        log: `Filtered ${action.column} ${action.operator} ${action.value}: ${removed} rows removed, ${filtered.length - 1} rows kept`,
      }
    }

    case 'sort': {
      const idx = headers.indexOf(action.column)
      if (idx < 0) return fail(cells, columnMissing(action.column))
      // Each key is read once. Like Excel: numbers, then text, blanks last in both directions.
      const sign = action.direction === 'asc' ? 1 : -1
      const keyed = cells.slice(1).map((row) => {
        const text = row[idx] ?? ''
        const num = parseNumber(text)
        const rank = num !== null ? 0 : text.trim() === '' ? 2 : 1
        return { row, text, num: num ?? 0, rank }
      })
      keyed.sort((a, b) => {
        if (a.rank !== b.rank) return a.rank === 2 || b.rank === 2 ? a.rank - b.rank : sign * (a.rank - b.rank)
        if (a.rank === 2) return 0
        return sign * (a.rank === 0 ? a.num - b.num : TEXT_ORDER.compare(a.text, b.text))
      })
      const rows = keyed.map((k) => k.row)
      return {
        cells: [headers, ...rows],
        affectedRows: rows.length,
        log: `Sorted ${action.column} ${action.direction}: ${rows.length} rows reordered`,
      }
    }

    case 'sum': {
      const idx = headers.indexOf(action.column)
      if (idx < 0) return fail(cells, columnMissing(action.column))

      if (action.groupBy) {
        const grouped = executeGroupBy(
          cells,
          { categoryColumn: action.groupBy, valueColumn: action.column, agg: 'sum' },
          ctx.fanout,
        )
        if (grouped.error) return fail(cells, grouped.error)
        return {
          cells: grouped.cells,
          affectedRows: grouped.afterRows,
          log: grouped.log,
          fanout: grouped.fanout,
        }
      }

      const result = computeKpi(cells, { agg: 'sum', column: action.column }, ctx.fanout)
      const measure = formatMeasure(result.value, 'sum')
      const warn = kpiSkippedWarning(result, { agg: 'sum', column: action.column })
      return {
        cells,
        affectedRows: Math.max(0, cells.length - 1),
        log: `SUM ${action.column} = ${measure}${warn ? ` (${warn})` : ''}`,
        kpi: {
          type: 'create_kpi',
          title: `Somme ${action.column}`,
          agg: 'sum',
          column: action.column,
          measure,
          skippedWarning: warn,
        },
      }
    }

    case 'if': {
      const condIdx = headers.indexOf(action.condition.column)
      if (condIdx < 0) return fail(cells, columnMissing(action.condition.column))
      if (isFanoutKey(action.targetColumn, ctx.fanout)) return fail(cells, keyLocked(action.targetColumn))
      let targetIdx = headers.indexOf(action.targetColumn)
      const outHeaders =
        targetIdx < 0 ? [...headers, action.targetColumn] : headers.map((h) => h)
      if (targetIdx < 0) targetIdx = outHeaders.length - 1

      let changed = 0
      let notCompared = 0
      const ordered = action.condition.operator !== '=' && action.condition.operator !== '!='
      const out: string[][] = [outHeaders]
      for (const row of cells.slice(1)) {
        const match = matchesCondition(
          row[condIdx] ?? '',
          action.condition.operator,
          action.condition.value,
        )
        if (ordered && parseNumber(row[condIdx] ?? '') === null) notCompared++
        const value = String(match ? action.thenValue : action.elseValue)
        const next = outHeaders.map((_, i) => {
          if (i === targetIdx) return value
          return row[i] ?? ''
        })
        if ((row[targetIdx] ?? '') !== value) changed++
        out.push(next)
      }
      const note =
        notCompared === 0
          ? undefined
          : notCompared === 1
            ? '1 cellule vide ou non numérique mise dans « sinon »'
            : `${notCompared} cellules vides ou non numériques mises dans « sinon »`
      return {
        cells: out,
        affectedRows: changed,
        note,
        fanout: withDecidedColumn(ctx.fanout, action.targetColumn, action.condition.column),
        log: `IF ${action.condition.column} ${action.condition.operator} ${action.condition.value} → ${action.targetColumn}: ${changed} cells set${note ? `, ${note}` : ''}`,
      }
    }

    case 'create_kpi': {
      const spec: KpiSpec = {
        agg: action.agg,
        column: action.column,
        numerator: action.numerator,
        denominator: action.denominator,
      }
      const result = computeKpi(cells, spec, ctx.fanout)
      const measure = formatMeasure(result.value, action.agg)
      const warn = kpiSkippedWarning(result, spec)
      return {
        cells,
        affectedRows: Math.max(0, cells.length - 1),
        log: `KPI « ${action.title} » = ${measure}${warn ? ` (${warn})` : ''}`,
        kpi: {
          ...action,
          measure,
          skippedWarning: warn,
        },
      }
    }

    default: {
      const _exhaustive: never = action
      return _exhaustive
    }
  }
}

/** Convenience for single-table actions in unit tests. */
export function executeOnCells(cells: string[][], action: AiAction): EngineResult {
  return executeAction({ cells }, action)
}
