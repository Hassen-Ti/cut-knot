/** Deterministic Forge tools — same JSON contract Phase 2 will implement in Rust. */

import { executeAction } from '../ai/engine.ts'
import type { JoinFanout } from '../csv/fanout.ts'
import { computeKpi, formatMeasure, kpiSkippedWarning } from '../csv/kpi.ts'
import { executeGroupBy } from './groupby.ts'
import type {
  EngineErrorResponse,
  EngineForgeResponse,
  EngineTable,
  ForgeFilterRequest,
  ForgeGroupByRequest,
  ForgeIfRequest,
  ForgeRequest,
  ForgeSortRequest,
  ForgeSumRequest,
} from './types.ts'

function rowCount(cells: EngineTable): number {
  return Math.max(0, cells.length - 1)
}

function fail(cells: EngineTable, error: string): EngineErrorResponse {
  const rows = rowCount(cells)
  return {
    ok: false,
    op: 'forge',
    error,
    cells,
    beforeRows: rows,
    afterRows: rows,
    affectedRows: 0,
    log: error,
  }
}

function headersOf(cells: EngineTable): string[] {
  return cells[0] ?? []
}

function runSelect(cells: EngineTable): EngineForgeResponse {
  const rows = rowCount(cells)
  return {
    op: 'forge',
    ok: true,
    cells,
    tool: 'Select',
    beforeRows: rows,
    afterRows: rows,
    affectedRows: 0,
    log: 'Select',
  }
}

function runFilter(
  cells: EngineTable,
  forge: ForgeFilterRequest,
): EngineForgeResponse | EngineErrorResponse {
  const before = rowCount(cells)
  const headers = headersOf(cells)
  const active = forge.predicates.filter((p) => p.contains.trim() !== '')
  if (active.length === 0) {
    return {
      op: 'forge',
      ok: true,
      cells,
      tool: 'Filter',
      beforeRows: before,
      afterRows: before,
      affectedRows: 0,
      log: 'Filtered (cleared)',
    }
  }

  for (const pred of active) {
    if (!headers.includes(pred.column)) {
      return fail(cells, `Colonne « ${pred.column} » introuvable`)
    }
  }

  const indices = active.map((pred) => headers.indexOf(pred.column))
  const kept: EngineTable = [headers]
  for (const row of cells.slice(1)) {
    const match = active.every((pred, i) => {
      const idx = indices[i]!
      return String(row[idx] ?? '')
        .toLowerCase()
        .includes(pred.contains.trim().toLowerCase())
    })
    if (match) kept.push(row)
  }

  const after = rowCount(kept)
  const parts = active.map((p) => `${p.column} ∋ "${p.contains.trim()}"`)
  return {
    op: 'forge',
    ok: true,
    cells: kept,
    tool: 'Filter',
    beforeRows: before,
    afterRows: after,
    affectedRows: before - after,
    log: `Filtered ${parts.join(', ')}: ${before} → ${after} lignes`,
  }
}

function runSort(
  cells: EngineTable,
  forge: ForgeSortRequest,
): EngineForgeResponse | EngineErrorResponse {
  const before = rowCount(cells)
  const result = executeAction(
    { cells },
    { type: 'sort', column: forge.column, direction: forge.direction },
  )
  if (result.error) return fail(cells, result.error)
  const after = rowCount(result.cells)
  const arrow = forge.direction === 'asc' ? '↑' : '↓'
  return {
    op: 'forge',
    ok: true,
    cells: result.cells,
    tool: 'Sort',
    beforeRows: before,
    afterRows: after,
    affectedRows: result.affectedRows,
    log: `Sorted ${forge.column} ${arrow}: ${before} → ${after} lignes`,
  }
}

function runSum(
  cells: EngineTable,
  forge: ForgeSumRequest,
  fanout?: JoinFanout[],
): EngineForgeResponse | EngineErrorResponse {
  const before = rowCount(cells)
  if (forge.groupBy) {
    const result = executeAction(
      { cells, fanout },
      { type: 'sum', column: forge.column, groupBy: forge.groupBy },
    )
    if (result.error) return fail(cells, result.error)
    return {
      op: 'forge',
      ok: true,
      cells: result.cells,
      tool: 'SUM',
      beforeRows: before,
      afterRows: rowCount(result.cells),
      affectedRows: result.affectedRows,
      log: `${result.log} (${before} → ${rowCount(result.cells)} lignes)`,
      fanout: result.fanout,
    }
  }

  const kpi = computeKpi(cells, { agg: 'sum', column: forge.column }, fanout)
  if (kpi.value === null && before > 0) return fail(cells, kpi.reason ?? 'Calcul impossible')
  const measure = formatMeasure(kpi.value, 'sum')
  const warn = kpiSkippedWarning(kpi, { agg: 'sum', column: forge.column })
  return {
    op: 'forge',
    ok: true,
    cells,
    tool: 'SUM',
    beforeRows: before,
    afterRows: before,
    affectedRows: before,
    measure,
    log: `SUM ${forge.column} = ${measure}${warn ? ` (${warn})` : ''} (${before} → ${before} lignes)`,
    kpi: {
      type: 'create_kpi',
      title: `Somme ${forge.column}`,
      agg: 'sum',
      column: forge.column,
      measure,
      skippedWarning: warn,
    },
  }
}

function runIf(
  cells: EngineTable,
  forge: ForgeIfRequest,
  fanout?: JoinFanout[],
): EngineForgeResponse | EngineErrorResponse {
  const before = rowCount(cells)
  const result = executeAction(
    { cells, fanout },
    {
      type: 'if',
      condition: forge.condition,
      thenValue: forge.thenValue,
      elseValue: forge.elseValue,
      targetColumn: forge.targetColumn,
    },
  )
  if (result.error) return fail(cells, result.error)
  const after = rowCount(result.cells)
  return {
    op: 'forge',
    ok: true,
    cells: result.cells,
    tool: 'IF',
    beforeRows: before,
    afterRows: after,
    affectedRows: result.affectedRows,
    fanout: result.fanout,
    note: result.note,
    log: `${result.log} (${before} → ${after} lignes)`,
  }
}

function runGroupBy(
  cells: EngineTable,
  forge: ForgeGroupByRequest,
  fanout?: JoinFanout[],
): EngineForgeResponse | EngineErrorResponse {
  const result = executeGroupBy(
    cells,
    {
      categoryColumn: forge.categoryColumn,
      valueColumn: forge.valueColumn,
      agg: forge.agg,
    },
    fanout,
  )
  if (result.error) return fail(cells, result.error)
  return {
    op: 'forge',
    ok: true,
    cells: result.cells,
    fanout: result.fanout,
    tool: 'GroupBy',
    beforeRows: result.beforeRows,
    afterRows: result.afterRows,
    affectedRows: result.afterRows,
    log: result.log,
  }
}

export function executeForge(
  cells: EngineTable,
  forge: ForgeRequest,
  fanout?: JoinFanout[],
): EngineForgeResponse | EngineErrorResponse {
  switch (forge.tool) {
    case 'Select':
      return runSelect(cells)
    case 'Filter':
      return runFilter(cells, forge)
    case 'Sort':
      return runSort(cells, forge)
    case 'SUM':
      return runSum(cells, forge, fanout)
    case 'IF':
      return runIf(cells, forge, fanout)
    case 'GroupBy':
      return runGroupBy(cells, forge, fanout)
    default: {
      const _exhaustive: never = forge
      return _exhaustive
    }
  }
}
