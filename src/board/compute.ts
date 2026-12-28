import { joinAggregateLog, joinFanoutLog, joinOrphanLog, leftJoin } from '../csv/join.ts'
import { computeKpi, defaultKpiSpec, formatMeasure, kpiSkippedWarning, type KpiSpec } from '../csv/kpi.ts'
import {
  CHART_KIND_LABELS,
  CHART_KINDS,
  computeChartSeries,
  defaultChartColumns,
  isChartKind,
  PICKER_CHART_KINDS,
  type ChartKind,
  type ChartSpec,
} from '../engine/charts.ts'
import { notesOn, type ColumnNote } from '../formula/columns.ts'
import { kpiContributingRows } from '../engine/provenance.ts'
import {
  CHART_H,
  CHART_W,
  goldenChipLabel,
  goldenDims,
  inboundSheets,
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
export function cellsFingerprint(cells: string[][] | undefined): string {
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

/**
 * Fingerprint of the Sources that feed a Golden — used to drop stale Forge locks. Cells only:
 * a file that changed or became unreadable has not changed what the Golden was built from.
 */
export function goldenForgeLockKey(
  goldenId: string,
  items: BoardItem[],
  connectors: Connector[],
): string {
  const inbound = inboundSourceArrows(goldenId, items, connectors)
  // The constant end holds the place of two marks that saved keys used to carry.
  const parts = inbound.map((source) => `${source.id}:${cellsFingerprint(source.cells)}::0`)
  return LOCK_KEY_PREFIX + parts.join('|')
}

/**
 * Projects saved before the full-content hash carry an older key format. Re-stamp them
 * on load: a Golden is only ever saved locked if its key matched its Sources. They also
 * predate `joinFanout`, so recover it from the same two Sources.
 * Newer keys may still hold a doubled arrow or the marks of an unreadable file: drop those.
 */
export function upgradeForgeLockKeys(items: BoardItem[], connectors: Connector[]): BoardItem[] {
  return items.map((item) => {
    if (!item.forgeLocked || item.forgeLockKey === undefined) return item
    if (item.forgeLockKey.startsWith(LOCK_KEY_PREFIX)) {
      const parts = item.forgeLockKey
        .slice(LOCK_KEY_PREFIX.length)
        .split('|')
        .map((part) => `${part.split(':').slice(0, 2).join(':')}::0`)
      return { ...item, forgeLockKey: LOCK_KEY_PREFIX + [...new Set(parts)].join('|') }
    }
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

/** Notes to keep on the table made by joining `right`, whose columns come last in `headers`. */
export function notesAfterJoin(left: BoardItem, right: BoardItem, rightKey: string, headers: string[]): ColumnNote[] {
  const brought = (right.cells?.[0] ?? []).filter((h) => h !== rightKey)
  const names = headers.slice(headers.length - brought.length)
  const notes: ColumnNote[] = [
    ...(right.formulas ?? []).flatMap(({ column, note }) =>
      note ? [{ column, note: `dans « ${right.text} », ${note}` }] : [],
    ),
    ...(right.joinedNotes ?? []),
  ]
  return [
    ...(left.joinedNotes ?? []),
    // The join renames a column whose name was taken.
    ...notes
      .filter(({ column }) => brought.includes(column))
      .map(({ column, note }) => ({ column: names[brought.indexOf(column)]!, note })),
  ]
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
    formulas: undefined,
    joinedNotes: undefined,
    filePath: payload.filePath,
    fileKey: payload.filePath ? cellsFingerprint(payload.cells) : undefined,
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

/** Rows (0-based, header excluded) behind the number a KPI shows. */
export function kpiRows(kpi: BoardItem, sheet: BoardItem | undefined): number[] {
  if (!sheet?.cells || !kpi.kpiAgg || kpi.measure === '—') return []
  return kpiContributingRows(
    sheet.cells,
    {
      agg: kpi.kpiAgg,
      column: kpi.kpiColumn,
      numerator: kpi.kpiNumerator,
      denominator: kpi.kpiDenominator,
    },
    sheet.joinFanout,
  ).rowIndices
}

export function recomputeBoard(items: BoardItem[], connectors: Connector[]): BoardItem[] {
  const goldens = items.map((item) => {
    if (item.type !== 'golden') return item
    const sources = inboundSourceArrows(item.id, items, connectors)
    const inbound = sources.filter(sourceHasData)
    const watchedStale = sources.some((source) => source.stale)
    const unreadable = sources.find((source) => source.error)
    // One Source still without data: joining the others would show a partial table as if complete.
    const waitingFor = inbound.length > 0 ? sources.find((source) => !sourceHasData(source)) : undefined
    const dimsChip = goldenDims('chip', goldenChipLabel(item))
    const dimsApercu = goldenDims('apercu', item.text)
    const dims = item.view === 'apercu' ? dimsApercu : dimsChip

    // Forge-materialized Golden: keep cells while the inbound Sources' cells are unchanged. A
    // file changed on disk or briefly unreadable (open in Excel) must not erase Forge work.
    if (item.forgeLocked && item.cells && item.cells.length > 0) {
      const outdated = watchedStale || Boolean(unreadable || waitingFor)
      if (
        unreadable ||
        waitingFor ||
        item.forgeLockKey === goldenForgeLockKey(item.id, items, connectors)
      ) {
        return { ...item, error: undefined, stale: outdated, w: dims.w, h: dims.h }
      }
    }

    const blank: BoardItem = {
      ...item,
      cells: undefined,
      error: undefined,
      joinStatus: undefined,
      joinNote: undefined,
      orphanWarning: undefined,
      fanoutWarning: undefined,
      joinFanout: undefined,
      formulas: undefined,
      joinedNotes: undefined,
      joinReport: undefined,
      forgeLocked: undefined,
      forgeLockKey: undefined,
      stale: watchedStale,
      w: dims.w,
      h: dims.h,
    }

    if (unreadable) {
      return { ...blank, error: `« ${unreadable.text} » illisible : ${unreadable.error}` }
    }
    if (waitingFor) {
      return { ...blank, error: `En attente des données de « ${waitingFor.text} »` }
    }
    if (inbound.length === 0) {
      return { ...blank, stale: Boolean(item.cells) || Boolean(item.stale) }
    }
    if (inbound.length === 1) {
      const source = inbound[0]!
      return {
        ...blank,
        cells: source.cells,
        joinFanout: source.joinFanout,
        formulas: source.formulas,
        joinedNotes: source.joinedNotes,
      }
    }
    if (inbound.length > 2) {
      return {
        ...blank,
        error: `Impossible de joindre plus de 2 Sources (${inbound.length} connectées)`,
      }
    }

    const left = inbound[0]!
    const right = inbound[1]!
    const joined = leftJoin(left.cells ?? [], right.cells ?? [], left.joinFanout, right.joinFanout)
    const { key, aggregatedRightRows, orphanRightRows } = joined
    const joinDims = (label: string) => goldenDims(item.view === 'apercu' ? 'apercu' : 'chip', label)
    if (!key) {
      const failed: BoardItem = {
        ...blank,
        joinStatus: 'no-key',
        error: `Aucune colonne commune entre « ${left.text} » et « ${right.text} »`,
      }
      const size = joinDims(goldenChipLabel(failed))
      return { ...failed, w: size.w, h: size.h }
    }
    const size = joinDims(item.text)
    return {
      ...blank,
      cells: joined.cells,
      joinNote: joinAggregateLog(right.text, aggregatedRightRows),
      orphanWarning: joinOrphanLog(right.text, orphanRightRows),
      fanoutWarning: joinFanoutLog(right.text, key, joined.repeatedLeftRows),
      joinFanout: joined.fanout,
      // The main table keeps its rows and columns, so its formulas still hold — but not the one of
      // the key: changing its value would leave the amounts of the former key beside it.
      formulas: left.formulas?.filter((f) => f.column !== key.leftKey),
      joinedNotes: notesAfterJoin(left, right, key.rightKey, joined.cells[0] ?? []),
      joinReport: {
        main: left.text,
        other: right.text,
        key: key.leftKey === key.rightKey ? key.leftKey : `${key.leftKey} = ${key.rightKey}`,
        duplicates: aggregatedRightRows,
        ignored: joined.ignoredValues,
        mergedCodes: joined.mergedCodes,
        unmatched: joined.unmatchedLeftRows,
        unused: orphanRightRows,
      },
      w: size.w,
      h: size.h,
    }
  })

  /** Why the sheet feeding a KPI or a chart gives nothing, or null when it can be read. */
  const sheetProblem = (sheet: BoardItem | undefined): string | null => {
    if (!sheet) return 'Reliez ce bloc à une feuille'
    if (sheet.error) return sheet.error
    if (!sheet.cells || sheet.cells.length < 2) return `« ${sheet.text} » ne contient aucune ligne`
    return null
  }

  const formulaNotes = (sheet: BoardItem, columns: (string | undefined)[]) =>
    notesOn(columns, [...(sheet.formulas ?? []), ...(sheet.joinedNotes ?? [])])

  const severalSheets = (sheets: BoardItem[]) =>
    sheets.length > 1 ? `Relié à ${sheets.length} feuilles : seule « ${sheets[0]!.text} » est lue` : undefined

  const withKpis = goldens.map((item) => {
    if (item.type !== 'kpi') return item
    // Never keep the last number once its sheet is gone: it could not be traced any more.
    const sheets = inboundSheets(item.id, goldens, connectors)
    const sheet = sheets[0]
    const problem = sheetProblem(sheet)
    if (!sheet || problem) return { ...item, measure: '—', kpiSkippedWarning: problem ?? undefined }
    const cells = sheet.cells
    const spec = kpiSpecOf(item, cells)
    if (!spec) return { ...item, measure: '—', kpiSkippedWarning: 'Aucune colonne de nombres' }
    const result = computeKpi(cells, spec, sheet.joinFanout)
    return {
      ...item,
      measure: formatMeasure(result.value, spec.agg),
      kpiAgg: spec.agg,
      kpiColumn: spec.column ?? item.kpiColumn,
      kpiNumerator: spec.numerator ?? item.kpiNumerator,
      kpiDenominator: spec.denominator ?? item.kpiDenominator,
      kpiReady: true,
      kpiSkippedWarning:
        [
          severalSheets(sheets),
          kpiSkippedWarning(result, spec),
          ...formulaNotes(sheet, [spec.column, spec.numerator, spec.denominator]),
        ]
          .filter(Boolean)
          .join(', ') || undefined,
    }
  })

  return withKpis.map((item) => {
    if (item.type !== 'chart') return item
    const sheets = inboundSheets(item.id, withKpis, connectors)
    const sheet = sheets[0]
    const kind: ChartKind =
      item.chartKind && isChartKind(String(item.chartKind))
        ? (item.chartKind as ChartKind)
        : CHART_KINDS[0]
    const problem =
      sheetProblem(sheet) ??
      (PICKER_CHART_KINDS.includes(kind)
        ? null
        : `« ${CHART_KIND_LABELS[kind]} » n'est plus proposé : choisissez un autre type`)
    if (!sheet?.cells || problem) {
      return {
        ...item,
        chartKind: kind,
        chartSeries: {
          kind,
          labels: [],
          values: [],
          total: 0,
          skippedCells: 0,
          reason: problem ?? undefined,
        },
        spark: undefined,
        w: CHART_W,
        h: CHART_H,
      }
    }
    // Guesses are only needed until the first computation: the choice is then stored.
    const guess =
      item.chartCategoryColumn && item.chartValueColumn && item.chartSeriesColumn
        ? null
        : defaultChartColumns(sheet.cells)
    const category = item.chartCategoryColumn ?? guess?.category
    const value = item.chartValueColumn ?? guess?.value
    const spec: ChartSpec = {
      kind,
      categoryColumn: category,
      valueColumn: value,
      seriesColumn: item.chartSeriesColumn ?? guess?.series,
      xColumn: item.chartXColumn ?? category,
      yColumn: item.chartYColumn ?? value,
      agg: 'sum',
      bins: 5,
    }
    const series = computeChartSeries(sheet.cells, spec, sheet.joinFanout)
    const note = [severalSheets(sheets), series.note, ...formulaNotes(sheet, [value])].filter(Boolean).join(' · ') || undefined
    const chartSeries = note === series.note ? series : { ...series, note }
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
