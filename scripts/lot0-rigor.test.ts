/** Numbers must be right or absent with a reason. Expected values are worked out by hand. */

import assert from 'node:assert/strict'
import { strToU8, zipSync } from 'fflate'
import { describe, it } from 'node:test'
import { applyCsvToSource, cellsFingerprint, recomputeBoard } from '../src/board/compute.ts'
import { connectorRefusal, type BoardItem, type Connector } from '../src/board/model.ts'
import {
  computeKpi,
  defaultKpiSpec,
  formatMeasure,
  kpiSkippedWarning,
  leftJoin,
  lockedCellReason,
  numberToCell,
  parseCsv,
  parseNumber,
} from '../src/csv/index.ts'
import { computeChartSeries, defaultChartColumns } from '../src/engine/charts.ts'
import { engineDispatch, kpiContributingRows } from '../src/engine/index.ts'
import { parseXlsxBytes } from '../src/engine/xlsx.ts'
import { flagChangedFiles } from '../src/workspace/fileWatch.ts'
import type { ChartKind } from '../src/engine/charts.ts'
import type { EngineRequest } from '../src/engine/index.ts'
import {
  allocId,
  applyEngineCells,
  applyWorkspaceConnectors,
  applyWorkspaceItems,
  beginUndoable,
  getWorkspace,
  exportProjectJson,
  hasUnsavedWork,
  importProjectJson,
  dismissNotices,
  fileChecked,
  liveNotices,
  markProjectSaved,
  markSourceFileChanged,
  sourceFiles,
  pushWorkspaceLog,
  resetWorkspace,
  undoLast,
  undoableEntries,
  undoLogEntry,
} from '../src/workspace/store.ts'

const tours = [
  ['ID', 'Zone', 'Km'],
  ['A', 'Nord', '10'],
  ['A', 'Sud', '30'],
  ['B', 'Nord', '10'],
]
const costs = [
  ['ID', 'Montant'],
  ['A', '100'],
  ['B', '50'],
]
const joined = leftJoin(tours, costs)
const base = { cells: joined.cells, fanout: joined.fanout }

const box = { x: 0, y: 0, w: 1, h: 1 }
const source = (id: string, text: string, cells?: string[][], extra: Partial<BoardItem> = {}): BoardItem => ({
  ...box, id, type: 'source', text, cells, ...extra,
})
const golden: BoardItem = { ...box, id: 'g', type: 'golden', text: 'g' }
const kpi: BoardItem = {
  ...box, id: 'k', type: 'kpi', text: 'k', measure: '999', kpiReady: true, kpiAgg: 'sum', kpiColumn: 'Montant',
}
const chart: BoardItem = { ...box, id: 'c', type: 'chart', text: 'c', chartKind: 'bar_vertical' }
const arrow = (fromId: string, toId: string): Connector => ({
  id: `${fromId}-${toId}`, type: 'connector', fromId, toId,
})
const wired = [arrow('s1', 'g'), arrow('s2', 'g'), arrow('g', 'k'), arrow('g', 'c')]
const board = (s1: BoardItem, s2: BoardItem, connectors = wired) => {
  const items = recomputeBoard([s1, s2, golden, kpi, chart], connectors)
  return (id: string) => items.find((i) => i.id === id)!
}

describe('precision — nothing is rounded before the display', () => {
  it('adds many small amounts sharing a key', () => {
    const keys = Array.from({ length: 1000 }, (_, i) => `K${i}`)
    const right = [['ID', 'M'], ...keys.flatMap((k) => [[k, '0,002'], [k, '0,002']])]
    const res = leftJoin([['ID'], ...keys.map((k) => [k])], right)
    assert.equal(computeKpi(res.cells, { agg: 'sum', column: 'M' }).value?.toFixed(9), '4.000000000')
  })

  it('keeps the exact average in a grouped table', () => {
    const res = engineDispatch({
      op: 'group_by',
      cells: [['Z', 'V'], ['A', '1'], ['A', '1'], ['A', '2'], ['B', '0,001']],
      categoryColumn: 'Z', valueColumn: 'V', agg: 'avg',
    })
    assert.deepEqual(res.cells?.slice(1), [['A', '1,33333333333333'], ['B', '0,001']])
  })

  it('writes numbers that read back the same', () => {
    for (const n of [0, -0, 0.1 + 0.2, -1234.5, 1e-7, 1e15, 123456789.125]) {
      assert.equal(parseNumber(numberToCell(n)), Number(n.toPrecision(15)) || 0)
    }
    assert.equal(numberToCell(0.1 + 0.2), '0,3')
  })
})

describe('copied rows', () => {
  it('refuses to add up groups that share a row, in a KPI, a group-by and a donut', () => {
    const grouped = engineDispatch({
      op: 'forge', ...base, forge: { tool: 'GroupBy', categoryColumn: 'Zone', valueColumn: 'Montant', agg: 'sum' },
    })
    assert.ok(grouped.ok && grouped.op === 'forge')
    assert.deepEqual(grouped.cells.slice(1), [['Nord', '150'], ['Sud', '100']])
    // 150 + 100 = 250 would be false: the real total is 150.
    const total = computeKpi(grouped.cells, { agg: 'sum', column: 'Somme_Montant' }, grouped.fanout)
    assert.equal(total.value, null)
    assert.match(total.reason ?? '', /ne s'additionnent pas/)
    const again = { cells: grouped.cells, fanout: grouped.fanout }
    const sum = engineDispatch({ op: 'forge', ...again, forge: { tool: 'SUM', column: 'Somme_Montant' } })
    assert.equal(sum.ok, false)
    const spec = { categoryColumn: 'Zone', valueColumn: 'Somme_Montant' }
    assert.deepEqual(computeChartSeries(again.cells, { kind: 'bar_vertical', ...spec }, again.fanout).values, [150, 100])
    assert.match(computeChartSeries(again.cells, { kind: 'donut', ...spec }, again.fanout).reason ?? '', /additionnent/)
  })

  it('groups that share nothing can still be added', () => {
    const byId = engineDispatch({
      op: 'forge', ...base, forge: { tool: 'GroupBy', categoryColumn: 'ID', valueColumn: 'Montant', agg: 'sum' },
    })
    assert.ok(byId.ok && byId.op === 'forge')
    assert.equal(computeKpi(byId.cells, { agg: 'sum', column: 'Somme_Montant' }, byId.fanout).value, 150)
  })

  it('a column rewritten by IF counts on every row', () => {
    const res = engineDispatch({
      op: 'forge',
      ...base,
      forge: {
        tool: 'IF', condition: { column: 'Km', operator: '>', value: 20 },
        thenValue: 7, elseValue: 1, targetColumn: 'Montant',
      },
    })
    assert.ok(res.ok && res.op === 'forge')
    assert.equal(computeKpi(res.cells, { agg: 'sum', column: 'Montant' }, res.fanout).value, 9)
  })

  it('protects the join key and the copied cells, not the others', () => {
    const onKey = engineDispatch({
      op: 'forge',
      ...base,
      forge: {
        tool: 'IF', condition: { column: 'Km', operator: '>', value: 0 },
        thenValue: 'X', elseValue: 'X', targetColumn: 'ID',
      },
    })
    assert.equal(onKey.ok, false)
    assert.match(lockedCellReason(joined.cells, 0, 'Montant', joined.fanout) ?? '', /2 lignes/)
    assert.match(lockedCellReason(joined.cells, 2, 'ID', joined.fanout) ?? '', /clé/)
    assert.equal(lockedCellReason(joined.cells, 2, 'Montant', joined.fanout), null)
    assert.equal(lockedCellReason(joined.cells, 0, 'Km', joined.fanout), null)
    assert.equal(lockedCellReason(tours, 0, 'ID', undefined), null)
  })

  it('stays right on the Board after a Forge group-by', () => {
    resetWorkspace()
    applyWorkspaceItems([source('s1', 'tours.csv', tours), source('s2', 'couts.csv', costs), golden, kpi])
    applyWorkspaceConnectors([arrow('s1', 'g'), arrow('s2', 'g'), arrow('g', 'k')])
    const find = (id: string) => getWorkspace().items.find((i) => i.id === id)!
    assert.equal(find('k').measure, '150')
    const res = engineDispatch({
      op: 'forge',
      cells: find('g').cells!,
      fanout: find('g').joinFanout,
      forge: { tool: 'GroupBy', categoryColumn: 'Zone', valueColumn: 'Montant', agg: 'sum' },
    })
    assert.ok(res.ok && res.op === 'forge')
    applyEngineCells('g', res.cells, res.fanout)
    assert.equal(find('k').measure, '—')
    assert.match(find('k').kpiSkippedWarning ?? '', /« Montant » introuvable/)
    applyWorkspaceItems(getWorkspace().items.map((i) => (i.id === 'k' ? { ...i, kpiColumn: 'Somme_Montant' } : i)))
    assert.equal(find('k').measure, '—')
    assert.match(find('k').kpiSkippedWarning ?? '', /ne s'additionnent pas/)
    resetWorkspace()
  })
})

describe('unknown column or calculation is an error', () => {
  const cells = [['A', 'B'], ['x', '1']]
  const cases: [string, EngineRequest][] = [
    ['group_by agg', { op: 'group_by', cells, categoryColumn: 'A', valueColumn: 'B', agg: 'median' as 'sum' }],
    ['group_by category', { op: 'group_by', cells, categoryColumn: 'Z', valueColumn: 'B', agg: 'sum' }],
    ['group_by value', { op: 'group_by', cells, categoryColumn: 'A', valueColumn: 'Z', agg: 'sum' }],
    ['kpi agg', { op: 'compute_kpi', cells, spec: { agg: 'max' as 'sum', column: 'B' } }],
    ['kpi column', { op: 'compute_kpi', cells, spec: { agg: 'sum', column: 'Z' } }],
    ['kpi no column', { op: 'compute_kpi', cells, spec: { agg: 'sum' } }],
    ['kpi ratio', { op: 'compute_kpi', cells, spec: { agg: 'ratio', numerator: 'B', denominator: 'Z' } }],
    ['chart kind', { op: 'compute_chart', cells, spec: { kind: 'pie' as ChartKind, categoryColumn: 'A', valueColumn: 'B' } }],
    ['chart column', { op: 'compute_chart', cells, spec: { kind: 'line', categoryColumn: 'Z', valueColumn: 'B' } }],
    ['forge filter', { op: 'forge', cells, forge: { tool: 'Filter', predicates: [{ column: 'Z', contains: 'a' }] } }],
    ['forge sort', { op: 'forge', cells, forge: { tool: 'Sort', column: 'Z', direction: 'asc' } }],
    ['forge sum', { op: 'forge', cells, forge: { tool: 'SUM', column: 'Z' } }],
    ['forge sum of text', { op: 'forge', cells, forge: { tool: 'SUM', column: 'A' } }],
    ['forge sum by', { op: 'forge', cells, forge: { tool: 'SUM', column: 'B', groupBy: 'Z' } }],
    ['forge group agg', { op: 'forge', cells, forge: { tool: 'GroupBy', categoryColumn: 'A', valueColumn: 'B', agg: 'median' as 'sum' } }],
    ['forge if', {
      op: 'forge', cells,
      forge: { tool: 'IF', condition: { column: 'Z', operator: '=', value: 1 }, thenValue: 1, elseValue: 0, targetColumn: 'C' },
    }],
  ]
  for (const [name, request] of cases) {
    it(name, () => {
      const res = engineDispatch(request)
      assert.equal(res.ok, false)
      assert.equal(res.op, request.op)
      assert.match(res.log, /introuvable|inconnu|Aucun/)
    })
  }
})

describe('join report', () => {
  it('counts both sides, blank keys included', () => {
    const res = leftJoin(
      [['ID', 'V'], ['A', '1'], ['Z', '2'], ['', '3']],
      [['ID', 'P'], ['A', '1'], ['A', '2'], ['Q', '3']],
    )
    assert.equal(res.unmatchedLeftRows, 2)
    assert.equal(res.orphanRightRows, 1)
    assert.equal(res.aggregatedRightRows, 2)
  })

  it('is carried by the Golden', () => {
    const at = board(source('s1', 'tours.csv', tours), source('s2', 'couts.csv', costs))
    assert.deepEqual(at('g').joinReport, {
      main: 'tours.csv', other: 'couts.csv', key: 'ID', duplicates: 0,
      ignored: 0,
      mergedCodes: 0, unmatched: 0, unused: 0,
    })
    assert.equal(at('k').measure, '150')
  })
})

describe('Board — a Golden is complete or in error', () => {
  const s1 = source('s1', 'tours.csv', tours)

  it('one unreadable Source stops everything downstream, with the reason', () => {
    const at = board(s1, source('s2', 'couts.csv', undefined, { error: 'Fichier illisible' }))
    assert.equal(at('g').cells, undefined)
    assert.match(at('g').error ?? '', /couts\.csv/)
    assert.equal(at('k').measure, '—')
    assert.match(at('k').kpiSkippedWarning ?? '', /couts\.csv/)
    assert.match(at('c').chartSeries?.reason ?? '', /couts\.csv/)
  })

  it('a Source still empty makes it wait', () => {
    const at = board(s1, source('s2', 'Choisir CSV'))
    assert.equal(at('g').cells, undefined)
    assert.match(at('g').error ?? '', /En attente/)
  })

  it('no common column is an error, not the main table alone', () => {
    const at = board(s1, source('s2', 'x.csv', [['Autre'], ['1']]))
    assert.equal(at('g').cells, undefined)
    assert.equal(at('g').joinStatus, 'no-key')
    assert.match(at('g').error ?? '', /Aucune colonne commune/)
  })

  it('a removed sheet or column leaves no old number behind', () => {
    const s2 = source('s2', 'couts.csv', costs)
    assert.equal(board(s1, s2, wired.slice(0, 2))('k').measure, '—')
    const at = board(s1, source('s2', 'couts.csv', [['ID', 'Prix'], ['A', '1']]))
    assert.equal(at('k').measure, '—')
    assert.match(at('k').kpiSkippedWarning ?? '', /« Montant » introuvable/)
  })

  it('keeps Forge work while a Source is briefly unreadable', () => {
    resetWorkspace()
    applyWorkspaceItems([s1, source('s2', 'couts.csv', costs), golden, kpi])
    applyWorkspaceConnectors(wired.slice(0, 3))
    applyEngineCells('g', [['ID', 'Montant'], ['A', '42']])
    const setError = (error?: string) =>
      applyWorkspaceItems(getWorkspace().items.map((i) => (i.id === 's2' ? { ...i, error } : i)))
    const at = (id: string) => getWorkspace().items.find((i) => i.id === id)!
    setError('Fichier illisible')
    assert.equal(at('g').stale, true)
    setError(undefined)
    assert.equal(at('g').stale, false)
    assert.equal(at('k').measure, '42')
    resetWorkspace()
  })

  it('refuses a second identical arrow, and ignores one saved by an old project', () => {
    const items = [source('s1', 'a'), source('s2', 'b'), golden, kpi, chart]
    const refusal = (from: string, to: string, arrows = wired, except?: string) =>
      connectorRefusal(items, arrows, from, to, except)
    assert.match(refusal('s1', 'g') ?? '', /déjà reliés/)
    assert.equal(refusal('s1', 'g', wired, 's1-g'), null)
    assert.match(refusal('g', 'g') ?? '', /différents/)
    // One sheet per KPI or chart, and only Sources into a Golden.
    assert.equal(refusal('s1', 'k', []), null)
    assert.match(refusal('s1', 'k') ?? '', /Un KPI ne lit qu'une seule feuille/)
    assert.match(refusal('s1', 'c') ?? '', /Un graphe ne lit qu'une seule feuille/)
    assert.equal(refusal('s1', 'k', wired, 'g-k'), null)
    assert.match(refusal('k', 'g') ?? '', /qu'à partir de Sources/)
    const at = board(s1, source('s2', 'couts.csv', costs), [{ ...wired[0]!, id: 'twice' }, ...wired])
    assert.equal(at('k').measure, '150')
  })

  it('a KPI can read a Source directly', () => {
    const items = recomputeBoard([source('s2', 'couts.csv', costs), kpi], [arrow('s2', 'k')])
    assert.equal(items.find((i) => i.id === 'k')?.measure, '150')
  })
})

describe('charts', () => {
  it('start on a text column that repeats, never on an identifier', () => {
    assert.deepEqual(defaultChartColumns(joined.cells), { category: 'Zone', value: 'Montant', series: 'ID' })
  })

  it('fold small bars into « Autres » without losing any amount', () => {
    const cells = [['Nom', 'V'], ...Array.from({ length: 60 }, (_, i) => [`N${i}`, String(i + 1)])]
    const res = computeChartSeries(cells, { kind: 'bar_vertical', categoryColumn: 'Nom', valueColumn: 'V' })
    assert.equal(res.labels.length, 51)
    assert.equal(res.labels[50], 'Autres (10)')
    assert.equal(res.values[50], 55) // 1 + 2 + … + 10
    assert.equal(res.total, 1830)
    const stacked = computeChartSeries(cells, {
      kind: 'bar_stacked', categoryColumn: 'Nom', seriesColumn: 'Nom', valueColumn: 'V',
    })
    assert.equal(stacked.values.reduce((a, b) => a + b, 0), 1830)
    assert.ok(stacked.labels.length <= 51 && stacked.series!.length <= 9)
  })

  it('histogram bounds stay distinct for tiny amounts and equal values', () => {
    const labels = (values: string[]) =>
      computeChartSeries([['V'], ...values.map((v) => [v])], { kind: 'histogram', valueColumn: 'V', bins: 2 }).labels
    assert.deepEqual(labels(['0,01', '0,05']), ['0,01 à 0,03', '0,03 à 0,05'])
    assert.deepEqual(labels(['7', '7']), ['7'])
  })

  it('« Autres » counts a joined row once even when it spans several folded groups', () => {
    const left = [['ID', 'Nom'], ...Array.from({ length: 6 }, (_, i) => ['A', `N${i}`]), ['B', 'Big']]
    const res = leftJoin(left, [['ID', 'M'], ['A', '10'], ['B', '100']])
    const donut = computeChartSeries(
      res.cells, { kind: 'donut', categoryColumn: 'Nom', valueColumn: 'M' }, res.fanout,
    )
    // Big + 4 groups of 10, then « Autres » = 2 groups that are the same row of 10.
    assert.deepEqual(donut.values, [100, 10, 10, 10, 10, 10])
    assert.equal(donut.total, 110)
  })
})

describe('sort', () => {
  const sorted = (direction: 'asc' | 'desc') => {
    const res = engineDispatch({
      op: 'forge',
      cells: [['V'], ['b'], ['10'], [''], ['9'], ['a'], ['1 000']],
      forge: { tool: 'Sort', column: 'V', direction },
    })
    return res.cells?.slice(1).map((r) => r[0])
  }
  it('numbers, then text, blanks last', () => {
    assert.deepEqual(sorted('asc'), ['9', '10', '1 000', 'a', 'b', ''])
    assert.deepEqual(sorted('desc'), ['b', 'a', '1 000', '10', '9', ''])
  })
})

describe('count — the KPI and the highlighted rows agree', () => {
  it('only numbers count', () => {
    const cells = [['V'], ['1'], ['x'], [''], ['2']]
    const spec = { agg: 'count', column: 'V' } as const
    assert.equal(computeKpi(cells, spec).value, 2)
    assert.deepEqual(kpiContributingRows(cells, spec).rowIndices, [0, 3])
  })
})

describe('undo and unsaved work', () => {
  const value = (id: string) => getWorkspace().items.find((i) => i.id === id)?.cells?.[1]?.[0]
  const setup = () => {
    resetWorkspace()
    applyWorkspaceItems([source('s1', 'a', [['V'], ['1']])])
  }

  it('undoLast skips lines that are only information', () => {
    setup()
    beginUndoable('edit')
    applyEngineCells('s1', [['V'], ['2']])
    pushWorkspaceLog('just a message')
    assert.equal(undoLast(), true)
    assert.equal(value('s1'), '1')
    assert.equal(undoLast(), false)
  })

  it('going back to an older line undoes the later ones too', () => {
    setup()
    const first = beginUndoable('first')
    applyEngineCells('s1', [['V'], ['2']])
    beginUndoable('second')
    applyEngineCells('s1', [['V'], ['3']])
    assert.equal(undoLogEntry(first), true)
    assert.equal(value('s1'), '1')
    assert.equal(undoLast(), false, 'the second action must not come back')
    const states = getWorkspace().log.filter((l) => l.a === 'first' || l.a === 'second').map((l) => l.state)
    assert.deepEqual(states, ['deleted', 'deleted'])
  })

  it('knows when work is unsaved', () => {
    setup()
    assert.equal(hasUnsavedWork(), true)
    markProjectSaved('p.cutknot', getWorkspace().revision)
    assert.equal(hasUnsavedWork(), false)
    allocId('x')
    assert.equal(hasUnsavedWork(), false)
    applyEngineCells('s1', [['V'], ['5']])
    assert.equal(hasUnsavedWork(), true)
    resetWorkspace()
    assert.equal(hasUnsavedWork(), false)
  })

  it('a damaged project leaves the open work alone', () => {
    setup()
    for (const bad of ['{', '[]', '{"kind":"cutknot","version":9}', '{"kind":"cutknot","version":1,"items":[null],"connectors":[],"log":[]}']) {
      assert.throws(() => importProjectJson(bad))
      assert.equal(value('s1'), '1')
    }
    resetWorkspace()
  })
})

describe('reading numbers and columns', () => {
  it('a cell holding several values is not a number', () => {
    for (const text of ['10\n20', '10\t20', '12€50', '5 % 10 %']) assert.equal(parseNumber(text), null)
    for (const [text, n] of [['1 2 3', 123], ['12 €\n', 12], ['€ 10', 10], ['-5 %', -5]] as const) {
      assert.equal(parseNumber(text), n)
    }
  })

  it('columns with the same name stay apart', () => {
    assert.deepEqual(parseCsv('ID;V;V;;\nA;1;20;x;y')[0], ['ID', 'V', 'V (2)', '', '(sans nom 5)'])
    const cells = parseCsv('V;V\n1;20\n2;30')
    assert.equal(computeKpi(cells, { agg: 'sum', column: 'V (2)' }).value, 50)
    const { cells: out } = leftJoin([['ID', 'Date'], ['A', 'mars']], [['ID', 'Date', 'Date'], ['A', 'avril', 'mai']])
    assert.deepEqual(out, [['ID', 'Date', 'Date (2)', 'Date (3)'], ['A', 'mars', 'avril', 'mai']])
  })

  it('a new KPI or chart never starts on a column without a name', () => {
    const { cells } = leftJoin(
      parseCsv(',Client,CA\n0,A,100\n1,B,200'),
      parseCsv(',Client,Zone\n0,A,Nord\n1,B,Sud'),
    )
    assert.equal(cells[0]![3], '(sans nom 4)')
    assert.equal(defaultKpiSpec(cells)?.column, 'CA')
    const { category, value } = defaultChartColumns(cells)
    assert.deepEqual([category, value], ['Client', 'CA'])
  })

  it('blank headers are never a join key', () => {
    assert.equal(leftJoin([['', 'A'], ['x', '1']], [['', 'B'], ['x', '2']]).key, null)
  })

  it('every column without a name can be told apart, and none becomes a join key', () => {
    const table = [['', 'Client', 'CA', ''], ['0', 'B', '10', '1'], ['1', 'A', '20', '0'], ['2', 'C', '30', '5']]
    const cells = parseCsv(table.map((r) => r.join(',')).join('\n'))
    assert.equal(cells[0]![3], '(sans nom 4)')
    const kept = engineDispatch({
      op: 'forge',
      cells,
      forge: { tool: 'Filter', predicates: [{ column: '(sans nom 4)', contains: '0' }] },
    })
    assert.ok(kept.ok && kept.op === 'forge')
    assert.deepEqual(kept.cells.slice(1).map((r) => r[1]), ['A'])
    const joined = leftJoin(cells, parseCsv(',Client,Budget,\n0,A,100,x\n1,B,200,y'))
    assert.equal(joined.key?.leftKey, 'Client')
    assert.equal(new Set(joined.cells[0]).size, joined.cells[0]!.length)
    assert.equal(leftJoin([['A', '(sans nom 4)']], [['B', '(sans nom 4)']]).key, null)
  })

  it('xlsx: a cell written with several styles is read whole', () => {
    const bytes = zipSync({
      'xl/worksheets/sheet1.xml': strToU8(
        '<worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><r><rPr><b/></rPr><t>Nord</t></r><r><t>-Est</t></r></is></c>' +
          '<c r="B1" t="inlineStr"><is><r><t/></r><r><t>z</t></r></is></c></row></sheetData></worksheet>',
      ),
    })
    assert.deepEqual(parseXlsxBytes(bytes), [['Nord-Est', 'z']])
  })

  it('xlsx: scientific notation, empty shared strings and empty rows', () => {
    const sheet = (rows: string, shared = '') =>
      parseXlsxBytes(
        zipSync({
          'xl/worksheets/sheet1.xml': strToU8(`<worksheet><sheetData>${rows}</sheetData></worksheet>`),
          'xl/sharedStrings.xml': strToU8(`<sst>${shared}</sst>`),
        }),
      )
    const text = (ref: string, i: number) => `<c r="${ref}" t="s"><v>${i}</v></c>`
    assert.deepEqual(
      sheet(
        `<row r="1">${text('A1', 0)}${text('B1', 2)}</row><row r="2"/><row r="3"><c r="A3"><v>1.5E-7</v></c><c r="B3"><v>2E+3</v></c></row>`,
        '<si><t>V</t></si><si/><si><t>V</t></si>',
      ),
      [['V', 'V (2)'], ['', ''], ['0,00000015', '2000']],
    )
    // Rows and cells may come without their position.
    assert.deepEqual(sheet('<row><c><v>1</v></c></row><row><c><v>2</v></c></row>'), [['1'], ['2']])
  })
})

describe('totals', () => {
  const amounts = (...values: string[]) => [['V', 'Z'], ...values.map((v) => [v, 'a'])]
  const total = (...values: string[]) => computeKpi(amounts(...values), { agg: 'sum', column: 'V' }).value

  it('an exact zero is zero, and small real differences are kept', () => {
    assert.equal(total('0,1', '0,2', '-0,3'), 0)
    assert.equal(total('1000000000000', '-1000000000000', '0,5'), 0.5)
    assert.equal(total('0,000001', '-0,000002'), -0.000001)
    const cells = [['A', 'B'], ['1', '0,1'], ['1', '0,2'], ['1', '-0,3']]
    assert.match(computeKpi(cells, { agg: 'ratio', numerator: 'A', denominator: 'B' }).reason ?? '', /nul/)
    const g = engineDispatch({ op: 'group_by', cells: amounts('0,1', '0,2', '-0,3'), categoryColumn: 'Z', valueColumn: 'V', agg: 'sum' })
    assert.equal(g.ok && g.op === 'group_by' && g.cells[1]![1], '0')
    assert.deepEqual(
      computeChartSeries(amounts('0,1', '0,2', '-0,3'), { kind: 'donut', categoryColumn: 'Z', valueColumn: 'V' }).values,
      [0],
    )
  })

  it('small measures are not shown as 0', () => {
    assert.equal(formatMeasure(0.004, 'sum'), '0,004')
    assert.equal(formatMeasure(-0.0012345, 'ratio'), '-0,00123')
    assert.equal(formatMeasure(-0, 'sum'), '0')
    assert.equal(formatMeasure(0, 'ratio'), '0,00')
    assert.equal(formatMeasure(0.0149, 'mean'), '0,01')
  })

  it('a ratio says which rows it left out, on both sides', () => {
    const cells = [['E', 'Km'], ['10', '5'], ['', '100'], ['7', ''], ['', '']]
    const spec = { agg: 'ratio', numerator: 'E', denominator: 'Km' } as const
    const result = computeKpi(cells, spec)
    assert.equal(result.value, 2)
    assert.equal(kpiSkippedWarning(result, spec), '1 ligne sans Km exclue du ratio, 1 ligne sans E exclue du ratio')
  })

  it('a join never drops an amount in silence', () => {
    const left = [['ID'], ['A']]
    // Mostly text: both amounts stay visible.
    assert.equal(leftJoin(left, [['ID', 'M'], ['A', '10'], ['A', '10'], ['A', 'x'], ['A', 'x']]).cells[1]![1], '10 | 10 | x')
    // Mostly numbers: they are added, and the text is counted.
    const many = [['ID', 'M'], ['A', 'n/a'], ...Array.from({ length: 9 }, () => ['A', '1'])]
    const sum = leftJoin(left, many)
    assert.equal(sum.cells[1]![1], '9')
    assert.equal(sum.ignoredValues, 1)
  })

  it('codes repeated on several rows stay one code, amounts stay several amounts', () => {
    const left = [['Client', 'CA'], ['A', '100'], ['B', '200'], ['C', '50'], ['D', '70']]
    const join = (c: string, d: string) =>
      leftJoin(left, [['Client', 'Dept'], ['A', '75'], ['A', '75'], ['B', '75'], ['C', c], ['D', d]])
    const codes = [['2A', '2B'], ['2a', '2b'], ['REF12', 'REF13'], ['REF-12', 'F-1-22'], ['75 bis', '76 ter'], ['FR-75', '2024-T1']]
    for (const [c, d] of codes) {
      const { cells, mergedCodes } = join(c!, d!)
      assert.equal(mergedCodes, 1, 'told on the Golden')
      const g = engineDispatch({ op: 'group_by', cells, categoryColumn: 'Dept', valueColumn: 'CA', agg: 'sum' })
      assert.ok(g.ok && g.op === 'group_by')
      assert.deepEqual(g.cells.slice(1).map((r) => r.slice(0, 2)), [['75', '300'], [c, '50'], [d, '70']])
    }
    const amounts = ['1200EUR', 'EUR500', 'EUR 1200', '100K', '10 kg', '10g', '3h', 'n/a', 'lot 3', 'voir facture F12', 'inclus dans lot L3']
    for (const text of amounts) {
      const { cells, mergedCodes } = join(text, 'x')
      assert.deepEqual([cells[1]![2], mergedCodes], ['75 | 75', 0], text)
    }
  })

  it('a blank among repeated rows adds nothing', () => {
    const { cells } = leftJoin(
      [['ID', 'V'], ['A', '1'], ['B', '2']],
      [['ID', 'Zone', 'M'], ['A', 'Nord', '10'], ['A', '', ' '], ['B', 'Nord', 'abc']],
    )
    assert.deepEqual(cells.slice(1), [['A', '1', 'Nord', '10'], ['B', '2', 'Nord', 'abc']])
    assert.equal(computeKpi(cells, { agg: 'sum', column: 'M' }).value, 10)
  })

  it('blank keys are not duplicates', () => {
    assert.equal(leftJoin([['ID'], ['A']], [['ID', 'M'], ['', '1'], ['', '2'], ['A', '3']]).aggregatedRightRows, 0)
  })

  it('IF reports the cells it could not compare', () => {
    const run = (operator: '>=' | '=') =>
      engineDispatch({
        op: 'forge',
        cells: [['Km'], ['10'], ['n/a'], [''], ['1 200,5']],
        forge: { tool: 'IF', condition: { column: 'Km', operator, value: 100 }, thenValue: 'oui', elseValue: 'non', targetColumn: 'R' },
      })
    const result = run('>=')
    assert.ok(result.ok && result.op === 'forge')
    assert.deepEqual(result.cells.slice(1).map((r) => r[1]), ['non', 'non', 'non', 'oui'])
    assert.match(result.note ?? '', /^2 cellules vides ou non numériques/)
    const equal = run('=')
    assert.equal(equal.ok && equal.op === 'forge' && equal.note, undefined)
  })

  it('subtotals that overlap can be drawn as a long line, not merged as bars', () => {
    const cells = [['Z', 'S'], ...Array.from({ length: 80 }, (_, i) => [`z${i}`, '1'])]
    const fanout = [{ key: 'Z', columns: ['S'], overlap: true as const }]
    const draw = (kind: ChartKind) =>
      computeChartSeries(cells, { kind, categoryColumn: 'Z', valueColumn: 'S' }, fanout).labels.length
    assert.equal(draw('line'), 80)
    assert.equal(draw('bar_vertical'), 0)
  })
})

describe('Forge work and files that change', () => {
  const file = (amount: string) => [['ID', 'Montant'], ['A', amount], ['B', '20']]
  const forged = file('1000')
  const get = (id: string) => getWorkspace().items.find((i) => i.id === id)!
  const wires = [arrow('s1', 'g'), arrow('g', 'k')]
  const setup = () => {
    resetWorkspace()
    applyWorkspaceItems([
      applyCsvToSource(source('s1', ''), { name: 'a.csv', filePath: 'C:/a.csv', cells: file('10') }),
      source('s2', 'b.csv', [['ID', 'Zone'], ['A', 'Nord']]),
      golden,
      kpi,
    ])
    applyWorkspaceConnectors(wires)
    beginUndoable('Forge')
    applyEngineCells('g', forged)
    assert.equal(get('k').measure, '1\u202f020')
  }
  const reload = (cells: string[][]) =>
    applyWorkspaceItems(
      getWorkspace().items.map((i) =>
        i.id === 's1' ? applyCsvToSource(i, { name: 'a.csv', filePath: 'C:/a.csv', cells }) : i,
      ),
    )
  const texts = () => liveNotices().map((n) => n.text)

  it('a file changed on disk marks the sheets, and keeps the Forge work', () => {
    setup()
    const { revision } = getWorkspace()
    markSourceFileChanged('s1', 'C:/a.csv')
    assert.deepEqual([get('s1').stale, get('g').stale], [true, true])
    assert.deepEqual(get('g').cells, forged)
    assert.match(texts().join(), /« a.csv » a changé sur le disque/)
    assert.equal(getWorkspace().revision, revision, 'nothing new to save')
    // Editing goes on, and the marks stay.
    applyEngineCells('g', file('2000'))
    assert.deepEqual(get('g').cells, file('2000'))
    assert.equal(get('g').stale, true)
    applyEngineCells('s1', file('10'))
    assert.equal(get('s1').stale, true)
    // Same content read again: nothing was lost, nothing left to say.
    reload(file('10'))
    assert.deepEqual(get('g').cells, file('2000'))
    assert.equal(get('g').stale, false)
    assert.deepEqual(texts(), [])
  })

  it('undoing never hides that the file changed', () => {
    setup()
    markSourceFileChanged('s1', 'C:/a.csv')
    beginUndoable('Import')
    reload(file('500'))
    assert.equal(get('s1').stale, false)
    undoLast()
    assert.deepEqual(get('g').cells, forged)
    undoLast()
    assert.deepEqual(get('s1').cells, file('10'))
    assert.deepEqual([get('s1').stale, get('g').stale], [true, true])
  })

  it('edits made while a file is unreadable survive', () => {
    setup()
    applyWorkspaceItems(getWorkspace().items.map((i) => (i.id === 's1' ? { ...i, error: 'Fichier illisible' } : i)))
    applyEngineCells('g', file('3000'))
    assert.deepEqual([get('g').cells, get('g').stale], [file('3000'), true])
    reload(file('10'))
    assert.deepEqual([get('g').cells, get('g').stale], [file('3000'), false])
  })

  it('replaced Forge work is announced until it is back', () => {
    const lost: [string, () => void][] = [
      ['new content', () => reload(file('500'))],
      ['another Source', () => applyWorkspaceConnectors([...wires, arrow('s2', 'g')])],
      ['arrow removed', () => applyWorkspaceConnectors([arrow('g', 'k')])],
      ['Source edited', () => applyEngineCells('s1', file('11'))],
    ]
    for (const [name, change] of lost) {
      setup()
      beginUndoable(name)
      change()
      assert.match(texts().join(), /dans Forge sur « g » ont été remplacées \(Ctrl\+Z/, name)
      undoLast()
      assert.deepEqual(get('g').cells, forged, name)
      assert.deepEqual(texts(), [], name)
    }
  })

  it('editing a Golden never hides a change made meanwhile in another Source', () => {
    setup()
    applyWorkspaceConnectors([...wires, arrow('s2', 'g')])
    applyEngineCells('g', get('g').cells!.map((r) => [...r]))
    applyWorkspaceItems(getWorkspace().items.map((i) => (i.id === 's1' ? { ...i, error: 'Fichier illisible' } : i)))
    applyEngineCells('s2', [['ID', 'Zone'], ['A', 'Sud']])
    applyEngineCells('g', get('g').cells!.map((r) => [...r]))
    assert.equal(get('g').stale, true)
    reload(file('10'))
    assert.equal(get('g').cells![1]![2], 'Sud')
    assert.match(texts().join(), /remplacées \(Ctrl\+Z/)
  })

  it('a file changed while its Source is off the Board is still marked after Ctrl+Z', () => {
    setup()
    const all = getWorkspace().items
    beginUndoable('Supprimé')
    applyWorkspaceItems(all.filter((i) => i.id !== 's1'))
    assert.deepEqual(sourceFiles(), [{ id: 's1', filePath: 'C:/a.csv' }], 'still watched')
    markSourceFileChanged('s1', 'C:/a.csv')
    assert.doesNotMatch(texts().join(), /a changé/)
    undoLast()
    assert.deepEqual([get('s1').stale, get('g').stale], [true, true])
    assert.match(texts().join(), /« a.csv » a changé/)
  })

  it('one save told twice is logged once; a closed notice comes back with the next change', () => {
    setup()
    const lines = () => getWorkspace().log.filter((l) => /a changé sur le disque/.test(l.a)).length
    markSourceFileChanged('s1', 'C:/a.csv')
    markSourceFileChanged('s1', 'C:/a.csv')
    assert.deepEqual([lines(), texts().length], [1, 1])
    dismissNotices()
    assert.deepEqual(texts(), [])
    markSourceFileChanged('s1', 'C:/a.csv')
    assert.equal(texts().length, 1)
    // Saved and opened again: still outdated, still said.
    importProjectJson(exportProjectJson())
    assert.match(texts().join(), /« a.csv » a changé/)
  })

  it('undoing the Forge edit itself does not say again that it was replaced', () => {
    for (const jump of [false, true]) {
      setup()
      const edit = undoableEntries()[0]!
      beginUndoable('Import')
      reload(file('500'))
      assert.match(texts().join(), /remplacées/)
      if (jump) undoLogEntry(edit)
      else {
        undoLast()
        undoLast()
      }
      assert.equal(get('g').forgeLocked, undefined)
      assert.deepEqual(texts(), [])
    }
  })

  it('opening a project compares its files, and says which it could not read', async () => {
    const onDisk = new Map<string, string>()
    const g = globalThis as { window?: unknown }
    g.window = {
      cutknot: {
        readFile: async (path: string) => {
          const text = onDisk.get(path)
          if (text === undefined) throw new Error('EBUSY')
          return text
        },
      },
    }
    const csv = (cells: string[][]) => cells.map((r) => r.join(';')).join('\n')
    const open = async (project = exportProjectJson()) => {
      importProjectJson(project)
      await flagChangedFiles()
      return texts().join()
    }
    try {
      setup()
      onDisk.set('C:/a.csv', csv(file('10')))
      // A Source edited by hand is not a changed file.
      applyEngineCells('s1', file('77'))
      assert.equal(await open(), '')
      // Projects saved before `fileKey` cannot tell the two apart.
      const old = JSON.parse(exportProjectJson())
      for (const item of old.items) delete item.fileKey
      assert.match(await open(JSON.stringify(old)), /« a.csv » ne correspond plus au tableau enregistré/)
      setup()
      onDisk.set('C:/a.csv', csv(file('11')))
      assert.match(await open(), /« a.csv » a changé/)
      setup()
      onDisk.clear()
      assert.match(await open(), /Impossible de vérifier .* « a.csv »/)
      assert.equal(get('s1').stale, false)
      // Known to have changed, then read again: no longer in doubt.
      markSourceFileChanged('s1', 'C:/a.csv')
      assert.match(texts().join(), /^« a.csv » a changé[^,]*$/)
      assert.match(await open(), /a changé/)
      setup()
      assert.match(await open(), /Impossible/)
      fileChecked('s1', 'C:/a.csv')
      assert.deepEqual(texts(), [])
      // Another project opened during the check says nothing about this one.
      const checking = flagChangedFiles()
      resetWorkspace()
      await checking
      assert.deepEqual(texts(), [])
      // Same file, read before blank headers had a generated name.
      onDisk.set('C:/a.csv', ';Client;;\n0;A;1;\n')
      const blanks = [['', 'Client', '', ''], ['0', 'A', '1', '']]
      for (const fileKey of [cellsFingerprint(blanks), undefined]) {
        resetWorkspace()
        applyWorkspaceItems([{ ...source('s1', 'a.csv', blanks), filePath: 'C:/a.csv', fileKey }])
        assert.equal(await open(), '')
      }
    } finally {
      delete g.window
    }
  })

  it('saved Forge work survives a doubled arrow and old marks in its key', () => {
    setup()
    const project = JSON.parse(exportProjectJson())
    const g = project.items.find((i: BoardItem) => i.id === 'g')
    const part = g.forgeLockKey.slice(3)
    for (const key of [`v2|${part}|${part}`, `v2|${part.replace('::0', ':Fichier illisible:1')}`]) {
      g.forgeLockKey = key
      importProjectJson(JSON.stringify(project))
      assert.deepEqual(get('g').cells, forged)
    }
    g.forgeLockKey = 'v2|s1:other::0'
    importProjectJson(JSON.stringify(project))
    assert.match(texts().join(), /remplacées à l'ouverture/)
  })

  it('an old KPI wired to a Source then a Golden keeps reading the Golden, and says so', () => {
    setup()
    applyWorkspaceConnectors([arrow('s1', 'g'), arrow('s1', 'k'), arrow('g', 'k')])
    assert.equal(get('k').measure, '1\u202f020')
    assert.match(get('k').kpiSkippedWarning ?? '', /2 feuilles : seule « g » est lue/)
    resetWorkspace()
  })
})
