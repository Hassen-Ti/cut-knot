/** A right row copied by a join on a repeated left key must be counted once. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { applyCsvToSource, recomputeBoard } from '../src/board/compute.ts'
import type { BoardItem, Connector } from '../src/board/model.ts'
import { computeKpi, kpiSkippedWarning, leftJoin, type KpiSpec } from '../src/csv/index.ts'
import { computeChartSeries, CHART_KINDS } from '../src/engine/charts.ts'
import { engineDispatch, kpiContributingRows } from '../src/engine/index.ts'
import {
  applyEngineCells,
  applyWorkspaceItems,
  exportProjectJson,
  getWorkspace,
  importProjectJson,
  resetWorkspace,
} from '../src/workspace/store.ts'

const left = [
  ['ID', 'Zone', 'Km'],
  ['A', 'Nord', '10'],
  ['A', 'Sud', '30'],
  ['B', 'Nord', '10'],
  ['', 'Sud', '5'],
]
const right = [
  ['ID', 'Montant', 'CP'],
  ['A', '100', '59000'],
  ['B', '50', '75001'],
]
const joined = leftJoin(left, right)
const kpi = (spec: KpiSpec, cells = joined.cells) => computeKpi(cells, spec, joined.fanout)

describe('join fan-out — detection', () => {
  it('reports copies and leaves them visible in the table', () => {
    assert.equal(joined.repeatedLeftRows, 1)
    assert.deepEqual(joined.fanout, [{ key: 'ID', columns: ['Montant', 'CP'] }])
    assert.deepEqual(joined.cells[2], ['A', 'Sud', '30', '100', '59000'])
  })

  it('is absent when left keys are unique, or when the repeated key has no match', () => {
    assert.equal(leftJoin([['ID'], ['A'], ['B']], right).fanout, undefined)
    assert.equal(leftJoin([['ID'], ['Z'], ['Z']], right).fanout, undefined)
  })

  it('keeps both columns apart when the right has the same header', () => {
    const same = leftJoin([['ID', 'Montant'], ['A', '1'], ['A', '2']], right)
    assert.deepEqual(same.cells[0], ['ID', 'Montant', 'Montant (2)', 'CP'])
    assert.deepEqual(same.fanout, [{ key: 'ID', columns: ['Montant (2)', 'CP'] }])
    assert.equal(computeKpi(same.cells, { agg: 'sum', column: 'Montant (2)' }, same.fanout).value, 100)
    assert.equal(computeKpi(same.cells, { agg: 'sum', column: 'Montant' }, same.fanout).value, 3)
  })

  it('keeps the fan-out of a left table that was already joined', () => {
    const again = leftJoin(joined.cells, [['Zone', 'Prime'], ['Nord', '7'], ['Sud', '9']], joined.fanout)
    // First shared header is Zone here: ID is not in the second table.
    assert.equal(computeKpi(again.cells, { agg: 'sum', column: 'Montant' }, again.fanout).value, 150)
    assert.equal(computeKpi(again.cells, { agg: 'sum', column: 'Prime' }, again.fanout).value, 16)
  })
})

describe('join fan-out — KPI', () => {
  it('sum, mean and count see each joined row once', () => {
    assert.equal(kpi({ agg: 'sum', column: 'Montant' }).value, 150)
    assert.equal(kpi({ agg: 'mean', column: 'Montant' }).value, 75)
    assert.equal(kpi({ agg: 'count', column: 'Montant' }).value, 2)
  })

  it('left columns still count every row', () => {
    assert.equal(kpi({ agg: 'sum', column: 'Km' }).value, 55)
  })

  it('ratio counts the cost once but the distance of every matched row', () => {
    const spec: KpiSpec = { agg: 'ratio', numerator: 'Montant', denominator: 'Km' }
    assert.equal(kpi(spec).value, 150 / 50)
  })

  it('holds after filter and sort, whichever copy survives', () => {
    const sud = [joined.cells[0]!, joined.cells[2]!]
    assert.equal(kpi({ agg: 'sum', column: 'Montant' }, sud).value, 100)
    const reversed = [joined.cells[0]!, ...joined.cells.slice(1).reverse()]
    assert.equal(kpi({ agg: 'sum', column: 'Montant' }, reversed).value, 150)
  })

  it('warns, and provenance lists only counted rows', () => {
    const spec: KpiSpec = { agg: 'sum', column: 'Montant' }
    assert.match(kpiSkippedWarning(kpi(spec), spec) ?? '', /1 valeur recopiée par la jointure/)
    const prov = kpiContributingRows(joined.cells, spec, joined.fanout)
    assert.deepEqual(prov.rowIndices, [0, 2])
    assert.equal(prov.contributingSum, 150)
  })
})

describe('ratio — rows without a denominator', () => {
  const spec: KpiSpec = { agg: 'ratio', numerator: 'A', denominator: 'B' }
  const cells = [['A', 'B'], ['100', '10'], ['100', ''], ['50', 'N/A'], ['', '7']]

  it('leaves them out and says so', () => {
    const result = computeKpi(cells, spec)
    assert.equal(result.value, 10)
    assert.equal(result.blankDenominatorRows, 1)
    const warning = kpiSkippedWarning(result, spec) ?? ''
    assert.match(warning, /1 ligne sans B exclue du ratio/)
    assert.match(warning, /1 valeur non numérique ignorée \(B\)/)
  })

  it('provenance lists the same rows', () => {
    const prov = kpiContributingRows(cells, spec)
    assert.deepEqual(prov.rowIndices, [0])
    assert.equal(prov.contributingSum, 100)
  })

  it('has no value when no row has a denominator', () => {
    assert.equal(computeKpi([['A', 'B'], ['1', '']], spec).value, null)
  })
})

describe('join fan-out — group by, Forge, charts and AI agree', () => {
  const base = { cells: joined.cells, fanout: joined.fanout }

  it('group_by counts a joined row once in every group, and once in the total', () => {
    const res = engineDispatch({
      op: 'group_by', ...base, categoryColumn: 'Zone', valueColumn: 'Montant', agg: 'sum',
    })
    assert.ok(res.ok && res.op === 'group_by')
    // Tour A (100) runs in both zones: Nord = A + B, Sud = A. The table total is still 150.
    assert.deepEqual(res.cells.slice(1), [['Nord', '150'], ['Sud', '100']])
    assert.equal(res.total, 150)
    assert.match(res.log, /ces groupes ne s'additionnent pas/)
  })

  it('group_by average uses each joined row once per group', () => {
    const res = engineDispatch({
      op: 'group_by', ...base, categoryColumn: 'Zone', valueColumn: 'Montant', agg: 'avg',
    })
    assert.ok(res.ok)
    assert.deepEqual(res.cells?.slice(1), [['Nord', '75'], ['Sud', '100']])
  })

  it('Forge SUM and AI create_kpi', () => {
    const sum = engineDispatch({ op: 'forge', ...base, forge: { tool: 'SUM', column: 'Montant' } })
    assert.ok(sum.ok && sum.op === 'forge')
    assert.equal(sum.measure, '150')
    const ai = engineDispatch({
      op: 'ai_action', ...base, action: { type: 'create_kpi', title: 't', agg: 'sum', column: 'Montant' },
    })
    assert.ok(ai.ok && ai.op === 'ai_action')
    assert.equal(ai.kpi?.measure, '150')
    const grouped = engineDispatch({
      op: 'forge', ...base, forge: { tool: 'SUM', column: 'Montant', groupBy: 'ID' },
    })
    assert.deepEqual(grouped.cells?.slice(1, 3), [['A', '100'], ['B', '50']])
  })

  for (const kind of CHART_KINDS.filter((k) => !['waterfall', 'scatter', 'histogram'].includes(k))) {
    it(`chart ${kind}`, () => {
      const chart = computeChartSeries(
        joined.cells,
        { kind, categoryColumn: 'Zone', seriesColumn: 'ID', valueColumn: 'Montant' },
        joined.fanout,
      )
      assert.equal(chart.total, 150)
      if (kind !== 'heatmap') assert.deepEqual(chart.values, [150, 100])
      if (kind !== 'heatmap') assert.match(chart.note ?? '', /ne s'additionnent pas/)
    })
  }

  it('AI join hands its fan-out back', () => {
    const res = engineDispatch({
      op: 'ai_action', cells: left, rightCells: right, rightSourceName: 'couts.csv', action: { type: 'join' },
    })
    assert.ok(res.ok && res.op === 'ai_action')
    assert.deepEqual(res.fanout, joined.fanout)
    assert.match(res.fanoutLog ?? '', /clé « ID » répétée, 1 ligne reçoit une copie/)
  })
})

describe('join fan-out — Board', () => {
  const box = { x: 0, y: 0, w: 1, h: 1 }
  const s1: BoardItem = { ...box, id: 's1', type: 'source', text: 'tournees.csv', cells: left }
  const s2: BoardItem = { ...box, id: 's2', type: 'source', text: 'couts.csv', cells: right }
  const g1: BoardItem = { ...box, id: 'g1', type: 'golden', text: 'g' }
  const k1: BoardItem = {
    ...box, id: 'k1', type: 'kpi', text: 'k', kpiReady: true, kpiAgg: 'sum', kpiColumn: 'Montant',
  }
  const connectors: Connector[] = [
    { id: 'c1', type: 'connector', fromId: 's1', toId: 'g1' },
    { id: 'c2', type: 'connector', fromId: 's2', toId: 'g1' },
    { id: 'c3', type: 'connector', fromId: 'g1', toId: 'k1' },
  ]
  const find = (items: BoardItem[], id: string) => items.find((i) => i.id === id)
  const project = (items: BoardItem[]) =>
    JSON.stringify({ version: 1, kind: 'cutknot', items, connectors, log: [], comments: [], nextId: 50 })

  it('KPI is right and both cards carry a warning', () => {
    const items = recomputeBoard([s1, s2, g1, k1], connectors)
    assert.equal(find(items, 'k1')?.measure, '150')
    assert.match(find(items, 'k1')?.kpiSkippedWarning ?? '', /recopiée/)
    assert.match(find(items, 'g1')?.fanoutWarning ?? '', /couts\.csv: clé « ID » répétée/)
  })

  it('stays right after a Forge edit, save and reload', () => {
    importProjectJson(project([s1, s2, g1, k1]))
    const cells = find(getWorkspace().items, 'g1')!.cells!
    applyEngineCells('g1', cells.filter((row) => row[1] !== 'Nord' || row[0] !== 'B'))
    assert.equal(find(getWorkspace().items, 'k1')?.measure, '100')
    importProjectJson(exportProjectJson())
    assert.equal(find(getWorkspace().items, 'g1')?.forgeLocked, true)
    assert.equal(find(getWorkspace().items, 'k1')?.measure, '100')
    resetWorkspace()
  })

  it('corrects a locked Golden saved before fan-out was tracked', () => {
    const old = { ...g1, cells: joined.cells, forgeLocked: true, forgeLockKey: 's1:old|s2:old' }
    importProjectJson(project([s1, s2, old, k1]))
    assert.equal(find(getWorkspace().items, 'g1')?.forgeLocked, true)
    assert.equal(find(getWorkspace().items, 'k1')?.measure, '150')
    resetWorkspace()
  })

  it('clears once the repeated key is gone, and when a Source is re-imported', () => {
    importProjectJson(project([s1, s2, g1, k1]))
    applyWorkspaceItems(
      getWorkspace().items.map((i) =>
        i.id === 's1' ? { ...i, cells: [left[0]!, left[1]!, left[3]!] } : i,
      ),
    )
    const golden = find(getWorkspace().items, 'g1')
    assert.equal(golden?.joinFanout, undefined)
    assert.equal(golden?.fanoutWarning, undefined)
    assert.equal(find(getWorkspace().items, 'k1')?.kpiSkippedWarning, undefined)
    const reimported = applyCsvToSource({ ...s1, joinFanout: joined.fanout }, { name: 'x.csv', cells: left })
    assert.equal(reimported.joinFanout, undefined)
    resetWorkspace()
  })
})
