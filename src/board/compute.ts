import { joinAggregateLog, joinFanoutLog, joinOrphanLog, leftJoin } from '../csv/join.ts'
import { computeKpi, defaultKpiSpec, formatMeasure, kpiSkippedWarning, type KpiSpec } from '../csv/kpi.ts'
import {
  CHART_KINDS,
  computeChartSeries,
  isChartKind,
  type ChartKind,
  type ChartSpec,
} from '../engine/charts.ts'
import {
  CHART_H,
  CHART_W,
  goldenChipLabel,
  goldenDims,
  inboundGolden,
  inboundSheet,
  inboundSourceArrows,
  sourceDims,
  type BoardItem,
  type Connector,
} from './model.ts'

function sourceHasData(source: BoardItem): boolean {
  return Boolean(source.cells && source.cells.length > 0 && !source.error)
}

/** Tables are replaced, never mutated in place, so each one is hashed at most once. */
const fingerprintCache = new WeakMap<string[][], string>()

/** Hash of every cell (two 32-bit lanes) — no JSON.stringify of full 100k+ tables. */
function cellsFingerprint(cells: string[][] | undefined): string {
  if (!cells) return '∅'
  const cached = fingerprintCache.get(cells)
  if (cached !== undefined) return cached
  let h1 = 0xdeadbeef
  let h2 = 0x41c6ce57
  const mix = (code: number) => {
    h1 = Math.imul(h1 ^ code, 2654435761)
    h2 = Math.imul(h2 ^ code, 1597334677)
    h1 ^= h1 >>> 15
    h2 ^= h2 >>> 13
  }
  for (const row of cells) {
    // Lengths first, so text cannot slide across a cell or row boundary unnoticed.
    mix(row.length)
    for (const cell of row) {
      mix(cell.length)
      for (let i = 0; i < cell.length; i += 1) mix(cell.charCodeAt(i))
    }
  }
  const key = `${cells.length}-${(h1 >>> 0).toString(16)}-${(h2 >>> 0).toString(16)}`
  fingerprintCache.set(cells, key)
  return key
}

const LOCK_KEY_PREFIX = 'v2|'

/** Fingerprint of the Sources that feed a Golden — used to drop stale Forge locks. */
export function goldenForgeLockKey(
  goldenId: string,
  items: BoardItem[],
  connectors: Connector[],
): string {
  const inbound = inboundSourceArrows(goldenId, items, connectors)
  const parts = inbound.map(
    (source) =>
      `${source.id}:${cellsFingerprint(source.cells)}:${source.error ?? ''}:${source.stale ? 1 : 0}`,
  )
  return LOCK_KEY_PREFIX + parts.join('|')
}

/**
 * Projects saved before the full-content hash carry an older key format. Re-stamp them
 * on load: a Golden is only ever saved locked if its key matched its Sources. They also
 * predate `joinFanout`, so recover it from the same two Sources.
 */
export function upgradeForgeLockKeys(items: BoardItem[], connectors: Connector[]): BoardItem[] {
  return items.map((item) => {
    if (!item.forgeLocked || item.forgeLockKey?.startsWith(LOCK_KEY_PREFIX) !== false) return item
    const [left, right, ...others] = inboundSourceArrows(item.id, items, connectors).filter(
      sourceHasData,
    )
    const joinFanout =
      left && right && others.length === 0
        ? leftJoin(left.cells ?? [], right.cells ?? []).fanout
        : undefined
    return { ...item, joinFanout, forgeLockKey: goldenForgeLockKey(item.id, items, connectors) }
  })
}

function kpiSpecOf(item: BoardItem, cells: string[][] | undefined): KpiSpec | null {
  if (!item.kpiReady) {
    return defaultKpiSpec(cells)
  }
  if (!item.kpiAgg) return defaultKpiSpec(cells)
  return {
    agg: item.kpiAgg,
    column: item.kpiColumn,
    numerator: item.kpiNumerator,
    denominator: item.kpiDenominator,
  }
}

export function applyCsvToSource(
  item: BoardItem,
  payload: { name: string; cells?: string[][]; error?: string; filePath?: string },
): BoardItem {
  const text = payload.name
  const view = item.view ?? 'chip'
  const dims = sourceDims(view === 'apercu' ? 'apercu' : 'chip', text)
  if (payload.error) {
    return {
      ...item,
      text,
      filePath: payload.filePath,
      error: payload.error,
      stale: false,
      w: dims.w,
      h: dims.h,
    }
  }
  return {
    ...item,
    text,
    cells: payload.cells,
    joinFanout: undefined,
    filePath: payload.filePath,
    error: undefined,
    stale: false,
    w: dims.w,
    h: dims.h,
  }
}

export function markSourceAndGoldensStale(
  items: BoardItem[],
  connectors: Connector[],
  sourceId: string,
): BoardItem[] {
  const goldenIds = new Set<string>()
  for (const item of items) {
    if (item.type !== 'golden') continue
    const inbound = inboundSourceArrows(item.id, items, connectors)
    if (inbound.some((source) => source.id === sourceId)) goldenIds.add(item.id)
  }
  return items.map((item) => {
    if (item.id === sourceId && item.type === 'source') return { ...item, stale: true }
    if (item.type === 'golden' && goldenIds.has(item.id)) return { ...item, stale: true }
    return item
  })
}

export function recomputeBoard(items: BoardItem[], connectors: Connector[]): BoardItem[] {
  const goldens = items.map((item) => {
    if (item.type !== 'golden') return item
    const inbound = inboundSourceArrows(item.id, items, connectors).filter(sourceHasData)
    const watchedStale = inboundSourceArrows(item.id, items, connectors).some((source) => source.stale)
    const dimsChip = goldenDims('chip', goldenChipLabel(item))
    const dimsApercu = goldenDims('apercu', item.text)
    const dims = item.view === 'apercu' ? dimsApercu : dimsChip

    // Forge-materialized Golden: keep cells only while inbound Sources are unchanged.
    if (item.forgeLocked && item.cells && item.cells.length > 0 && !watchedStale) {
      const key = goldenForgeLockKey(item.id, items, connectors)
      if (item.forgeLockKey === key) {
        return {
          ...item,
          stale: false,
          w: dims.w,
          h: dims.h,
        }
      }
    }

    if (inbound.length === 0) {
      return {
        ...item,
        cells: undefined,
        joinStatus: undefined,
        joinNote: undefined,
        orphanWarning: undefined,
        fanoutWarning: undefined,
        joinFanout: undefined,
        lostRows: 0,
        forgeLocked: undefined,
        forgeLockKey: undefined,
        stale: Boolean(item.cells) || Boolean(item.stale),
        w: dims.w,
        h: dims.h,
      }
    }

    if (inbound.length === 1) {
      const source = inbound[0]!
      return {
        ...item,
        cells: source.cells,
        joinStatus: undefined,
        joinNote: undefined,
        orphanWarning: undefined,
        fanoutWarning: undefined,
        joinFanout: source.joinFanout,
        lostRows: 0,
        forgeLocked: undefined,
        forgeLockKey: undefined,
        stale: watchedStale,
        w: dims.w,
        h: dims.h,
      }
    }

    if (inbound.length > 2) {
      return {
        ...item,
        cells: undefined,
        joinStatus: undefined,
        joinNote: undefined,
        orphanWarning: `Impossible de joindre plus de 2 Sources (${inbound.length} connectées)`,
        fanoutWarning: undefined,
        joinFanout: undefined,
        lostRows: 0,
        forgeLocked: undefined,
        forgeLockKey: undefined,
        stale: watchedStale,
        w: dims.w,
        h: dims.h,
      }
    }

    const left = inbound[0]!
    const right = inbound[1]!
    const { cells, key, aggregatedRightRows, orphanRightRows, repeatedLeftRows, fanout } = leftJoin(
      left.cells ?? [],
      right.cells ?? [],
      left.joinFanout,
    )
    const joinStatus = key ? undefined : ('no-key' as const)
    const label = joinStatus === 'no-key' ? 'no join key' : item.text
    const joinDims = item.view === 'apercu' ? goldenDims('apercu', item.text) : goldenDims('chip', label)
    return {
      ...item,
      cells,
      joinStatus,
      joinNote: joinAggregateLog(right.text, aggregatedRightRows),
      orphanWarning: joinOrphanLog(right.text, orphanRightRows),
      fanoutWarning: joinFanoutLog(right.text, key, repeatedLeftRows),
      joinFanout: fanout,
      lostRows: orphanRightRows,
      forgeLocked: undefined,
      forgeLockKey: undefined,
      stale: watchedStale,
      w: joinDims.w,
      h: joinDims.h,
    }
  })

  const withKpis = goldens.map((item) => {
    if (item.type !== 'kpi') return item
    const golden = inboundGolden(item.id, goldens, connectors)
    if (!golden) {
      // Keep an engine-computed measure until a Golden is wired.
      if (item.kpiReady && item.measure) return item
      return { ...item, measure: '—', kpiReady: item.kpiReady, kpiSkippedWarning: undefined }
    }
    const cells = golden.cells
    const spec = kpiSpecOf(item, cells)
    if (!spec) {
      return { ...item, measure: '—', kpiReady: item.kpiReady, kpiSkippedWarning: undefined }
    }
    const result = computeKpi(cells, spec, golden.joinFanout)
    return {
      ...item,
      measure: formatMeasure(result.value, spec.agg),
      kpiAgg: spec.agg,
      kpiColumn: spec.column ?? item.kpiColumn,
      kpiNumerator: spec.numerator ?? item.kpiNumerator,
      kpiDenominator: spec.denominator ?? item.kpiDenominator,
      kpiReady: true,
      kpiSkippedWarning: kpiSkippedWarning(result, spec),
    }
  })

  return withKpis.map((item) => {
    if (item.type !== 'chart') return item
    const sheet = inboundSheet(item.id, withKpis, connectors)
    const kind: ChartKind =
      item.chartKind && isChartKind(String(item.chartKind))
        ? (item.chartKind as ChartKind)
        : CHART_KINDS[0]
    if (!sheet?.cells || sheet.cells.length < 2) {
      return {
        ...item,
        chartKind: kind,
        chartSeries: undefined,
        w: CHART_W,
        h: CHART_H,
      }
    }
    const headers = sheet.cells[0] ?? []
    const numericGuess =
      headers.find((h) => /montant|km|cout|coût|€/i.test(h)) ?? headers[headers.length - 1] ?? ''
    const categoryGuess =
      headers.find((h) => /zone|région|region|cat|type|id/i.test(h)) ?? headers[0] ?? ''
    const seriesGuess =
      headers.find((h) => h !== categoryGuess && /type|serie|series|cat/i.test(h)) ??
      headers.find((h) => h !== categoryGuess && h !== numericGuess) ??
      categoryGuess
    const spec: ChartSpec = {
      kind,
      categoryColumn: item.chartCategoryColumn ?? categoryGuess,
      valueColumn: item.chartValueColumn ?? numericGuess,
      seriesColumn: item.chartSeriesColumn ?? seriesGuess,
      xColumn: item.chartXColumn ?? item.chartCategoryColumn ?? categoryGuess,
      yColumn: item.chartYColumn ?? item.chartValueColumn ?? numericGuess,
      agg: 'sum',
      bins: 5,
    }
    const chartSeries = computeChartSeries(sheet.cells, spec, sheet.joinFanout)
    return {
      ...item,
      chartKind: kind,
      chartCategoryColumn: spec.categoryColumn,
      chartValueColumn: spec.valueColumn,
      chartSeriesColumn: spec.seriesColumn,
      chartXColumn: spec.xColumn,
      chartYColumn: spec.yColumn,
      chartSeries,
      spark: chartSeries.values,
      w: CHART_W,
      h: CHART_H,
    }
  })
}
