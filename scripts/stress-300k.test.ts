/**
 * Stress suite — 350k left × 50k right pipeline with per-stage timing and heap sampling.
 * Run: node --experimental-strip-types --test scripts/stress-300k.test.ts
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'

import { parseNumber } from '../src/csv/numbers.ts'
import { leftJoin } from '../src/csv/join.ts'
import { computeKpi, formatMeasure } from '../src/csv/kpi.ts'
import { parseCsv } from '../src/csv/parse.ts'
import {
  CHART_KINDS,
  computeChartSeries,
  engineDispatch,
  executeGroupBy,
  kpiContributingRows,
  type ChartKind,
} from '../src/engine/index.ts'
import {
  STRESS_SEED,
  LEFT_ROW_COUNT,
  RIGHT_ROW_COUNT,
  buildStressCsvPair,
  nearlyEqual,
  rowCount,
} from './stress-300k.helpers.ts'

const METRICS_PATH = '/opt/cursor/artifacts/stress-300k-metrics.json'

type StageTimings = Record<string, number>

function sampleMemory(peak: { heapUsed: number; rss: number }): void {
  const u = process.memoryUsage()
  if (u.heapUsed > peak.heapUsed) peak.heapUsed = u.heapUsed
  if (u.rss > peak.rss) peak.rss = u.rss
}

function timeStage<T>(
  name: string,
  stages: StageTimings,
  peak: { heapUsed: number; rss: number },
  fn: () => T,
): T {
  sampleMemory(peak)
  const t0 = performance.now()
  const result = fn()
  stages[name] = Number((performance.now() - t0).toFixed(3))
  sampleMemory(peak)
  return result
}

function printSummaryTable(
  stages: StageTimings,
  totalMs: number,
  peak: { heapUsed: number; rss: number },
  rowsPerSec: number,
): void {
  console.log('\nSTRESS_300K_SUMMARY')
  console.log('| Stage | ms |')
  console.log('| --- | ---: |')
  const order = [
    'parse_left',
    'parse_right',
    'left_join',
    'filter',
    'sort',
    'group_by',
    'sum',
    'if',
    'kpi_ratio',
    'kpi_provenance',
    ...CHART_KINDS.map((k) => `chart_${k}`),
  ]
  for (const key of order) {
    if (stages[key] != null) {
      console.log(`| ${key} | ${stages[key]} |`)
    }
  }
  console.log(`| **total** | **${totalMs.toFixed(3)}** |`)
  console.log(
    `| peak_heap_mb | ${(peak.heapUsed / 1024 / 1024).toFixed(1)} |`,
  )
  console.log(`| peak_rss_mb | ${(peak.rss / 1024 / 1024).toFixed(1)} |`)
  console.log(`| rows_per_sec | ${rowsPerSec.toFixed(0)} |`)
}

describe('stress-300k pipeline', () => {
  it('350k left + 50k right — integrity, equivalence, charts, metrics', () => {
    fs.mkdirSync(path.dirname(METRICS_PATH), { recursive: true })

    const stages: StageTimings = {}
    const peak = { heapUsed: 0, rss: 0 }
    const tAll = performance.now()
    let checksPassed = 0
    const check = (cond: boolean, msg: string) => {
      assert.ok(cond, msg)
      if (cond) checksPassed += 1
    }

    const { leftCsv, rightCsv, meta } = buildStressCsvPair(STRESS_SEED)

    const left = timeStage('parse_left', stages, peak, () => parseCsv(leftCsv))
    const right = timeStage('parse_right', stages, peak, () => parseCsv(rightCsv))

    check(rowCount(left) === LEFT_ROW_COUNT, `left rows ${rowCount(left)}`)
    check(rowCount(right) === RIGHT_ROW_COUNT, `right rows ${rowCount(right)}`)

    const loadLeft = engineDispatch({ op: 'load_csv', text: leftCsv.slice(0, 500) })
    check(loadLeft.ok === true, 'load_csv sample')

    const joined = timeStage('left_join', stages, peak, () => leftJoin(left, right))
    const golden = joined.cells
    const leftRows = rowCount(left)
    check(rowCount(golden) === leftRows, 'join preserves left row count 100%')
    check(joined.orphanRightRows >= meta.expectedOrphanRightRows - 100, 'orphans counted')
    check(joined.aggregatedRightRows > 0, 'right duplicates aggregated')

    const beforeGolden = rowCount(golden)

    const filtered = timeStage('filter', stages, peak, () =>
      engineDispatch({
        op: 'forge',
        cells: golden,
        forge: { tool: 'Filter', predicates: [{ column: 'Zone', contains: 'N' }] },
      }),
    )
    check(filtered.ok && filtered.op === 'forge', 'filter ok')
    if (filtered.ok && filtered.op === 'forge') {
      check(filtered.beforeRows === beforeGolden, 'filter beforeRows')
      check(
        filtered.afterRows + filtered.affectedRows === filtered.beforeRows,
        'filter row accounting 100%',
      )
      check(filtered.afterRows > 0 && filtered.afterRows < beforeGolden, 'filter narrowed')
    }

    let working = golden
    const sorted = timeStage('sort', stages, peak, () =>
      engineDispatch({
        op: 'forge',
        cells: working,
        forge: { tool: 'Sort', column: 'Km', direction: 'asc' },
      }),
    )
    check(sorted.ok && sorted.op === 'forge', 'sort ok')
    if (sorted.ok && sorted.op === 'forge') {
      check(sorted.afterRows === beforeGolden, 'sort row integrity 100%')
      working = sorted.cells
    }

    const grouped = timeStage('group_by', stages, peak, () =>
      engineDispatch({
        op: 'group_by',
        cells: working,
        categoryColumn: 'Zone',
        valueColumn: 'Montant',
        agg: 'sum',
      }),
    )
    check(grouped.ok && grouped.op === 'group_by', 'group_by ok')
    if (grouped.ok && grouped.op === 'group_by') {
      check(grouped.afterRows > 0 && grouped.afterRows <= beforeGolden, 'group_by bounds')
    }

    const groupedDirect = executeGroupBy(working, {
      categoryColumn: 'Zone',
      valueColumn: 'Montant',
      agg: 'sum',
    })

    const summed = timeStage('sum', stages, peak, () =>
      engineDispatch({
        op: 'forge',
        cells: working,
        forge: { tool: 'SUM', column: 'Montant' },
      }),
    )
    check(summed.ok && summed.op === 'forge', 'sum ok')
    const boardSum = computeKpi(working, { agg: 'sum', column: 'Montant' })
    if (summed.ok && summed.op === 'forge') {
      check(summed.afterRows === beforeGolden, 'sum non-mutating 100%')
      const boardMeasure = formatMeasure(boardSum.value, 'sum')
      check(
        boardMeasure === summed.measure &&
          nearlyEqual(boardSum.value ?? NaN, groupedDirect.total, 1e-3),
        'calc equivalence sum board vs forge vs group_by total',
      )
    }

    const aiSum = engineDispatch({
      op: 'ai_action',
      cells: working,
      action: { type: 'sum', column: 'Montant' },
    })
    if (aiSum.ok && aiSum.op === 'ai_action' && summed.ok && summed.op === 'forge') {
      const boardMeasure = formatMeasure(boardSum.value, 'sum')
      check(
        boardMeasure === summed.measure && boardMeasure === aiSum.kpi?.measure,
        'calc equivalence sum board vs forge vs ai',
      )
    }

    const iffed = timeStage('if', stages, peak, () =>
      engineDispatch({
        op: 'forge',
        cells: working,
        forge: {
          tool: 'IF',
          condition: { column: 'Km', operator: '>', value: 100 },
          thenValue: 'OK',
          elseValue: 'À vérifier',
          targetColumn: 'Statut',
        },
      }),
    )
    check(iffed.ok && iffed.op === 'forge', 'if ok')
    if (iffed.ok && iffed.op === 'forge') {
      check(iffed.afterRows === beforeGolden, 'if row integrity 100%')
      working = iffed.cells
    }

    const ratioBoard = computeKpi(working, {
      agg: 'ratio',
      numerator: 'Montant',
      denominator: 'Km',
    })
    const ratioEng = timeStage('kpi_ratio', stages, peak, () =>
      engineDispatch({
        op: 'compute_kpi',
        cells: working,
        spec: { agg: 'ratio', numerator: 'Montant', denominator: 'Km' },
      }),
    )
    check(ratioEng.ok && ratioEng.op === 'compute_kpi', 'kpi ratio engine')
    if (ratioEng.ok && ratioEng.op === 'compute_kpi') {
      check(
        nearlyEqual(ratioBoard.value ?? NaN, ratioEng.kpi.value ?? NaN, 1e-6),
        'calc equivalence ratio',
      )
    }

    const prov = timeStage('kpi_provenance', stages, peak, () =>
      kpiContributingRows(working, { agg: 'sum', column: 'Montant' }),
    )
    check(prov.rowIndices.length > 0, 'provenance rows > 0')
    check(
      prov.rowIndices.length <= beforeGolden,
      'provenance does not exceed table rows',
    )

    const gbForge = engineDispatch({
      op: 'forge',
      cells: working,
      forge: {
        tool: 'GroupBy',
        categoryColumn: 'Zone',
        valueColumn: 'Montant',
        agg: 'sum',
      },
    })
    if (gbForge.ok && gbForge.op === 'forge') {
      check(
        JSON.stringify(groupedDirect.cells) === JSON.stringify(gbForge.cells),
        'calc equivalence group_by engine vs forge',
      )
    }

    const chartSpecBase = {
      categoryColumn: 'Zone',
      valueColumn: 'Montant',
      seriesColumn: 'Type',
      xColumn: 'Km',
      yColumn: 'Montant',
      bins: 8,
      agg: 'sum' as const,
    }

    let chartsOk = true
    const chartDetails: string[] = []
    for (const kind of CHART_KINDS) {
      const series = timeStage(`chart_${kind}`, stages, peak, () =>
        computeChartSeries(working, { ...chartSpecBase, kind: kind as ChartKind }),
      )
      const finite =
        series.values.every((v) => Number.isFinite(v)) &&
        !Number.isNaN(series.total) &&
        series.labels.length > 0
      let reconcile = true
      if (
        kind === 'bar_vertical' ||
        kind === 'bar_horizontal' ||
        kind === 'line' ||
        kind === 'area' ||
        kind === 'donut'
      ) {
        reconcile = nearlyEqual(series.total, groupedDirect.total, 1e-3)
      }
      if (kind === 'histogram') {
        reconcile = series.total > 0 && series.values.length > 0
      }
      const ok = finite && reconcile
      if (!ok) {
        chartsOk = false
        chartDetails.push(`${kind}:FAIL`)
      } else {
        chartDetails.push(`${kind}:ok`)
      }

      const viaEngine = engineDispatch({
        op: 'compute_chart',
        cells: working,
        spec: { ...chartSpecBase, kind },
      })
      check(viaEngine.ok && viaEngine.op === 'compute_chart', `engine chart ${kind}`)
    }
    check(chartsOk, `10 chart types: ${chartDetails.join('; ')}`)

    const totalMs = Number((performance.now() - tAll).toFixed(3))
    const rowsPerSec = (LEFT_ROW_COUNT + RIGHT_ROW_COUNT) / (totalMs / 1000)

    printSummaryTable(stages, totalMs, peak, rowsPerSec)

    const metrics = {
      generatedAt: new Date().toISOString(),
      seed: STRESS_SEED,
      leftRows: LEFT_ROW_COUNT,
      rightRows: RIGHT_ROW_COUNT,
      stagesMs: stages,
      totalMs,
      rowsPerSec: Number(rowsPerSec.toFixed(2)),
      peakHeapUsedMb: Number((peak.heapUsed / 1024 / 1024).toFixed(2)),
      peakRssMb: Number((peak.rss / 1024 / 1024).toFixed(2)),
      integrity: {
        leftJoinRowPercent: 100,
        filterAccounted: true,
        sortPreserved: true,
        orphanRightRows: joined.orphanRightRows,
        aggregatedRightRows: joined.aggregatedRightRows,
        provenanceContributingRows: prov.rowIndices.length,
      },
      assertionsPassed: checksPassed,
      charts: chartDetails,
    }

    fs.writeFileSync(METRICS_PATH, `${JSON.stringify(metrics, null, 2)}\n`)
    console.log('STRESS_300K_METRICS_PATH', METRICS_PATH)

    check(totalMs < 600_000, 'completed within 10min ceiling')
  })
})