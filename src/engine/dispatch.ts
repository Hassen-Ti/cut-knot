/** Single Engine entry point — plain JSON request/response for Phase 2 swap. */

import { validateAiAction } from '../ai/actions.ts'
import { executeAction } from '../ai/engine.ts'
import { bytesFromBinaryString, decodeCsvBytes } from '../csv/encoding.ts'
import { joinAggregateLog, joinFanoutLog, joinOrphanLog, leftJoin } from '../csv/join.ts'
import { computeKpi, formatMeasure, isKpiAgg, kpiSkippedWarning } from '../csv/kpi.ts'
import { parseCsv } from '../csv/parse.ts'
import { computeChartSeries, isChartKind } from './charts.ts'
import { executeForge } from './forge.ts'
import { executeGroupBy } from './groupby.ts'
import { parseXlsxBytes } from './xlsx.ts'
import type {
  EngineErrorResponse,
  EngineRequest,
  EngineResponse,
  EngineTable,
} from './types.ts'

function rowCount(cells: EngineTable): number {
  return Math.max(0, cells.length - 1)
}

function fail(op: EngineRequest['op'], error: string, cells?: EngineTable): EngineErrorResponse {
  const rows = cells ? rowCount(cells) : 0
  return {
    ok: false,
    op,
    error,
    cells,
    beforeRows: rows,
    afterRows: rows,
    affectedRows: 0,
    log: error,
  }
}

function base64ToBytes(base64: string): Uint8Array {
  const binary = atob(base64)
  return bytesFromBinaryString(binary)
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!)
  }
  return btoa(binary)
}

/** Encode raw bytes for `load_csv_bytes` requests (tests / bridge). */
export function encodeCsvBytes(bytes: Uint8Array): string {
  return bytesToBase64(bytes)
}

/**
 * Dispatch one Engine operation.
 * Inputs and outputs are JSON-serializable — no class instances, no DOM, no React.
 */
export function engineDispatch(request: EngineRequest): EngineResponse {
  switch (request.op) {
    case 'load_csv': {
      try {
        const cells = parseCsv(request.text)
        const after = rowCount(cells)
        return {
          op: 'load_csv',
          ok: true,
          cells,
          beforeRows: 0,
          afterRows: after,
          affectedRows: after,
          log: `Loaded CSV: ${after} lignes`,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Fichier illisible'
        return fail('load_csv', message)
      }
    }

    case 'load_csv_bytes': {
      try {
        const bytes = base64ToBytes(request.bytesBase64)
        const text = decodeCsvBytes(bytes)
        const cells = parseCsv(text)
        const after = rowCount(cells)
        return {
          op: 'load_csv_bytes',
          ok: true,
          cells,
          beforeRows: 0,
          afterRows: after,
          affectedRows: after,
          log: `Loaded CSV bytes: ${after} lignes`,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Fichier illisible'
        return fail('load_csv_bytes', message)
      }
    }

    case 'load_xlsx_bytes': {
      try {
        const bytes = base64ToBytes(request.bytesBase64)
        const cells = parseXlsxBytes(bytes)
        const after = rowCount(cells)
        return {
          op: 'load_xlsx_bytes',
          ok: true,
          cells,
          beforeRows: 0,
          afterRows: after,
          affectedRows: after,
          log: `Loaded XLSX: ${after} lignes`,
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Fichier .xlsx illisible'
        return fail('load_xlsx_bytes', message)
      }
    }

    case 'compute_chart': {
      if (!isChartKind(request.spec.kind)) {
        return fail('compute_chart', `Graphique « ${String(request.spec.kind)} » inconnu`, request.cells)
      }
      const before = rowCount(request.cells)
      const chart = computeChartSeries(request.cells, request.spec, request.fanout)
      if (chart.reason && before > 0) return fail('compute_chart', chart.reason, request.cells)
      return {
        op: 'compute_chart',
        ok: true,
        cells: request.cells,
        chart,
        beforeRows: before,
        afterRows: before,
        affectedRows: chart.labels.length,
        log: `Chart ${request.spec.kind}: ${chart.labels.length} points, total=${chart.total}`,
      }
    }

    case 'group_by': {
      const result = executeGroupBy(
        request.cells,
        {
          categoryColumn: request.categoryColumn,
          valueColumn: request.valueColumn,
          agg: request.agg,
        },
        request.fanout,
      )
      if (result.error) return fail('group_by', result.error, request.cells)
      return {
        op: 'group_by',
        ok: true,
        cells: result.cells,
        beforeRows: result.beforeRows,
        afterRows: result.afterRows,
        affectedRows: result.afterRows,
        skippedCells: result.skippedCells,
        skippedByColumn: result.skippedByColumn,
        total: result.total,
        log: result.log,
      }
    }

    case 'left_join': {
      const before = rowCount(request.left)
      const joined = leftJoin(request.left, request.right, request.leftFanout)
      const name = request.rightSourceName ?? 'right'
      const after = rowCount(joined.cells)
      const aggregateLog = joinAggregateLog(name, joined.aggregatedRightRows)
      const orphanLog = joinOrphanLog(name, joined.orphanRightRows)
      const parts = [`Join with ${name}: ${before} → ${after} lignes`]
      if (joined.aggregatedRightRows > 0) {
        parts.push(`${joined.aggregatedRightRows} doublons agrégés`)
      }
      if (joined.mergedCodes > 0) {
        parts.push(`${joined.mergedCodes} codes répétés écrits une seule fois`)
      }
      if (joined.ignoredValues > 0) {
        parts.push(`${joined.ignoredValues} valeurs non numériques ignorées`)
      }
      if (joined.orphanRightRows > 0) {
        parts.push(`${joined.orphanRightRows} sans correspondance`)
      }
      const fanoutLog = joinFanoutLog(name, joined.key, joined.repeatedLeftRows)
      return {
        op: 'left_join',
        ok: true,
        cells: joined.cells,
        key: joined.key,
        aggregatedRightRows: joined.aggregatedRightRows,
        orphanRightRows: joined.orphanRightRows,
        unmatchedLeftRows: joined.unmatchedLeftRows,
        beforeRows: before,
        afterRows: after,
        affectedRows: Math.abs(after - before) + joined.orphanRightRows + joined.aggregatedRightRows,
        log: parts.join(', '),
        aggregateLog,
        orphanLog,
        repeatedLeftRows: joined.repeatedLeftRows,
        fanout: joined.fanout,
        fanoutLog,
      }
    }

    case 'compute_kpi': {
      if (!isKpiAgg(request.spec.agg)) {
        return fail('compute_kpi', `Calcul « ${String(request.spec.agg)} » inconnu`, request.cells)
      }
      const headers = request.cells[0] ?? []
      const wanted =
        request.spec.agg === 'ratio'
          ? [request.spec.numerator, request.spec.denominator]
          : [request.spec.column]
      const absent = wanted.find((column) => !column || !headers.includes(column))
      if (wanted.includes(undefined) || absent !== undefined) {
        return fail(
          'compute_kpi',
          absent ? `Colonne « ${absent} » introuvable` : 'Aucune colonne choisie',
          request.cells,
        )
      }
      const before = rowCount(request.cells)
      const result = computeKpi(request.cells, request.spec, request.fanout)
      const measure = formatMeasure(result.value, request.spec.agg)
      const warn = kpiSkippedWarning(result, request.spec)
      return {
        op: 'compute_kpi',
        ok: true,
        cells: request.cells,
        agg: request.spec.agg,
        kpi: {
          value: result.value,
          measure,
          skippedCells: result.skippedCells,
          skippedByColumn: result.skippedByColumn,
          skippedWarning: warn,
        },
        beforeRows: before,
        afterRows: before,
        affectedRows: before,
        log: `KPI ${request.spec.agg} = ${measure}${warn ? ` (${warn})` : ''}`,
      }
    }

    case 'ai_action': {
      const invalid = validateAiAction(request.action, request.cells[0] ?? [])
      if (invalid) return fail('ai_action', invalid, request.cells)
      const before = rowCount(request.cells)
      const result = executeAction(
        {
          cells: request.cells,
          rightCells: request.rightCells,
          rightSourceName: request.rightSourceName,
          rightFanout: request.rightFanout,
          fanout: request.fanout,
        },
        request.action,
      )
      if (result.error) return fail('ai_action', result.error, request.cells)
      const after = rowCount(result.cells)
      return {
        op: 'ai_action',
        ok: true,
        cells: result.cells,
        beforeRows: before,
        afterRows: after,
        affectedRows: result.affectedRows,
        log: result.log,
        kpi: result.kpi,
        orphanLog: result.orphanLog,
        fanout: result.fanout,
        fanoutLog: result.fanoutLog,
      }
    }

    case 'forge':
      return executeForge(request.cells, request.forge, request.fanout, request.formulas, request.notes)

    default: {
      const _exhaustive: never = request
      return _exhaustive
    }
  }
}
