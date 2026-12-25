import { joinAggregateLog, joinOrphanLog, leftJoin } from '../csv/join.ts'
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

/** Cheap fingerprint — never JSON.stringify full 100k+ tables. */
function cellsFingerprint(cells: string[][] | undefined): string {
  if (!cells) return '∅'
  const n = cells.length
  if (n === 0) return '0'
  const head = cells[0]?.join('\u0001') ?? ''
  const mid = cells[Math.floor(n / 2)]?.join('\u0001') ?? ''
  const tail = cells[n - 1]?.join('\u0001') ?? ''
  return `${n}¦${head}¦${mid}¦${tail}`
}

/** Fingerprint of the Sources that feed a Golden — used to drop stale Forge locks. */
export function goldenForgeLockKey(
  goldenId: string,
  items: BoardItem[],
  connectors: Connector[],
): string {
  const inbound = inboundSourceArrows(goldenId, items, connectors)
  return inbound
    .map(
      (source) =>
        `${source.id}:${cellsFingerprint(source.cells)}:${source.error ?? ''}:${source.stale ? 1 : 0}`,
    )
    .join('|')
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
    const { cells, key, aggregatedRightRows, orphanRightRows } = leftJoin(left.cells ?? [], right.cells ?? [])
    const joinStatus = key ? undefined : ('no-key' as const)
    const label = joinStatus === 'no-key' ? 'no join key' : item.text
    const joinDims = item.view === 'apercu' ? goldenDims('apercu', item.text) : goldenDims('chip', label)
    return {
      ...item,
      cells,
      joinStatus,
      joinNote: joinAggregateLog(right.text, aggregatedRightRows),
      orphanWarning: joinOrphanLog(right.text, orphanRightRows),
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
    const result = computeKpi(cells, spec)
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
    const chartSeries = computeChartSeries(sheet.cells, spec)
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
