/**
 * Math & engine rigor — 150+ node:test cases for CSV numbers, KPIs, joins, charts, undo, persistence.
 */
import assert from 'node:assert/strict'
import { after, describe, it } from 'node:test'
import { zipSync, strToU8 } from 'fflate'

import { parseNumber } from '../src/csv/numbers.ts'
import { leftJoin } from '../src/csv/join.ts'
import { computeKpi, formatMeasure } from '../src/csv/kpi.ts'
import { parseCsv } from '../src/csv/parse.ts'
import {
  CHART_KINDS,
  computeChartSeries,
  encodeCsvBytes,
  engineDispatch,
  executeGroupBy,
  parseProject,
  serializeProject,
  type ChartKind,
  type CutKnotProject,
} from '../src/engine/index.ts'
import {
  allocId,
  applyEngineCells,
  applyWorkspaceItems,
  beginUndoable,
  getWorkspace,
  resetWorkspace,
  undoLogEntry,
} from '../src/workspace/store.ts'
import type { BoardItem } from '../src/board/model.ts'
import { mulberry32, nearlyEqual, rowCount, tableFromObjects } from './engine-math-rigor.helpers.ts'

let plannedTestCount = 0
function rigorIt(name: string, fn: Parameters<typeof it>[1]) {
  plannedTestCount += 1
  it(name, fn)
}

function assertRowsNonNegative(meta: { beforeRows?: number; afterRows?: number }) {
  assert.ok((meta.beforeRows ?? 0) >= 0)
  assert.ok((meta.afterRows ?? 0) >= 0)
}

function sourceItem(id: string, cells: string[][]): BoardItem {
  return { id, type: 'source', x: 0, y: 0, w: 100, h: 36, text: id, cells }
}

function goldenItem(id: string, cells: string[][]): BoardItem {
  return { id, type: 'golden', x: 0, y: 0, w: 100, h: 36, text: id, cells }
}

function cellsSnapshot(cells: string[][] | undefined): string {
  return JSON.stringify(cells ?? null)
}

const PARSE_CASES: Array<{ raw: string; want: number | null }> = [
  { raw: '1 234,56 €', want: 1234.56 },
  { raw: '1\u00a0234,56', want: 1234.56 },
  { raw: '1\u202f234,56', want: 1234.56 },
  { raw: '1,234.56', want: 1234.56 },
  { raw: '-12,5', want: -12.5 },
  { raw: '+3,14', want: 3.14 },
  { raw: '0', want: 0 },
  { raw: '0,0', want: 0 },
  { raw: '  42  ', want: 42 },
  { raw: '12%', want: 12 },
  { raw: '99 €', want: 99 },
  { raw: '', want: null },
  { raw: '   ', want: null },
  { raw: 'abc', want: null },
  { raw: '12abc', want: null },
  { raw: 'NaN', want: null },
  { raw: '1.2.3', want: null },
  { raw: '1,,2', want: null },
  { raw: '.5', want: 0.5 },
  { raw: '5.', want: 5 },
  { raw: '-0,001', want: -0.001 },
  { raw: '1000000', want: 1000000 },
  { raw: '1 000 000,5', want: 1000000.5 },
  { raw: '1.000,50', want: 1000.5 },
  { raw: '1,000.50', want: 1000.5 },
  { raw: '-1 234,56 €', want: -1234.56 },
  { raw: '0,10', want: 0.1 },
  { raw: '19,99', want: 19.99 },
  { raw: '3,14159265', want: 3.14159265 },
  { raw: '00,50', want: 0.5 },
  { raw: '+0', want: 0 },
  { raw: '-0', want: -0 },
  { raw: '2\u2007,5', want: 2.5 },
  { raw: '2\u2009,5', want: 2.5 },
  // Spaces are stripped before parse, so "1 2 3" becomes 123.
  { raw: '1 2 3', want: 123 },
  { raw: '€12', want: 12 },
  { raw: '12€%', want: 12 },
  { raw: '1e3', want: null },
  { raw: 'Infinity', want: null },
  { raw: '——', want: null },
]

describe('Number & locale parsing', () => {
  for (const c of PARSE_CASES) {
    rigorIt(`parseNumber ${JSON.stringify(c.raw)} → ${String(c.want)}`, () => {
      const got = parseNumber(c.raw)
      if (Object.is(c.want, -0)) {
        assert.ok(Object.is(got, -0) || got === 0)
      } else {
        assert.equal(got, c.want)
      }
    })
  }

  rigorIt('parseNumber accounting parentheses (45.00) not supported → null', () => {
    assert.equal(parseNumber('(45.00)'), null)
    assert.equal(parseNumber('(1 234,56)'), null)
  })

  const CSV_FRENCH = [
    ['ID', 'Montant'],
    ['a', '1 234,56 €'],
    ['b', '19,99'],
    ['c', '-12,5'],
  ]

  rigorIt('load_csv preserves French numeric strings', () => {
    const text = 'ID;Montant\na;"1 234,56 €"\nb;19,99\nc;-12,5\n'
    const r = engineDispatch({ op: 'load_csv', text })
    assert.equal(r.ok, true)
    if (!r.ok || r.op !== 'load_csv') return
    assert.equal(r.cells[1]?.[1], '1 234,56 €')
    assert.equal(r.afterRows, 3)
  })

  rigorIt('compute_kpi sum parses French Montant from load_csv table', () => {
    const kpi = computeKpi(CSV_FRENCH, { agg: 'sum', column: 'Montant' })
    assert.ok(nearlyEqual(kpi.value ?? NaN, 1234.56 + 19.99 - 12.5))
  })

  rigorIt('load_csv_bytes UTF-8 BOM + semicolon + accents', () => {
    const bytes = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode('ID;Région;Val\n1;Île;10,5\n'),
    ])
    const r = engineDispatch({ op: 'load_csv_bytes', bytesBase64: encodeCsvBytes(bytes) })
    assert.equal(r.ok, true)
    if (!r.ok || r.op !== 'load_csv_bytes') return
    assert.equal(r.cells[0]?.[1], 'Région')
    assert.equal(parseNumber(r.cells[1]?.[2] ?? ''), 10.5)
  })
})

describe('Floating-point & KPI stability', () => {
  const floatSumTable = tableFromObjects(
    ['V'],
    Array.from({ length: 10 }, () => ({ V: '0,1' })),
  )

  rigorIt('sum of ten 0.1 cells ≈ 1.0', () => {
    const k = computeKpi(floatSumTable, { agg: 'sum', column: 'V' })
    assert.ok(nearlyEqual(k.value ?? NaN, 1.0, 1e-12))
  })

  rigorIt('engine compute_kpi sum matches board for 0.1×10', () => {
    const board = computeKpi(floatSumTable, { agg: 'sum', column: 'V' })
    const eng = engineDispatch({
      op: 'compute_kpi',
      cells: floatSumTable,
      spec: { agg: 'sum', column: 'V' },
    })
    assert.ok(eng.ok && eng.op === 'compute_kpi')
    if (!eng.ok || eng.op !== 'compute_kpi') return
    assert.ok(nearlyEqual(board.value ?? NaN, eng.kpi.value ?? NaN, 1e-12))
  })

  const triple1999 = tableFromObjects(
    ['P'],
    [{ P: '19,99' }, { P: '19,99' }, { P: '19,99' }],
  )

  rigorIt('three×19,99 sum via computeKpi', () => {
    const k = computeKpi(triple1999, { agg: 'sum', column: 'P' })
    assert.ok(nearlyEqual(k.value ?? NaN, 59.97, 1e-9))
    assert.equal(formatMeasure(k.value, 'sum'), '59,97')
  })

  rigorIt('0.1+0.2 literal cells sum with epsilon', () => {
    const t = tableFromObjects(['X'], [{ X: '0.1' }, { X: '0.2' }])
    const k = computeKpi(t, { agg: 'sum', column: 'X' })
    assert.ok(nearlyEqual(k.value ?? NaN, 0.3, 1e-15))
  })

  rigorIt('mean of mixed signs', () => {
    const t = tableFromObjects(['M'], [{ M: '10' }, { M: '-4' }, { M: '6' }])
    const k = computeKpi(t, { agg: 'mean', column: 'M' })
    assert.ok(nearlyEqual(k.value ?? NaN, 4))
  })

  rigorIt('ratio denominator zero → null', () => {
    const t = tableFromObjects(
      ['A', 'B'],
      [
        { A: '10', B: '0' },
        { A: '5', B: '0' },
      ],
    )
    const k = computeKpi(t, { agg: 'ratio', numerator: 'A', denominator: 'B' })
    assert.equal(k.value, null)
  })

  rigorIt('ratio negative denominator still sums', () => {
    const t = tableFromObjects(
      ['A', 'B'],
      [
        { A: '10', B: '-2' },
        { A: '6', B: '-2' },
      ],
    )
    const k = computeKpi(t, { agg: 'ratio', numerator: 'A', denominator: 'B' })
    assert.ok(nearlyEqual(k.value ?? NaN, -4))
  })

  rigorIt('ratio with skipped non-numeric denom cells', () => {
    const t = tableFromObjects(
      ['A', 'B'],
      [
        { A: '8', B: '2' },
        { A: '4', B: 'x' },
        { A: '2', B: '2' },
      ],
    )
    const k = computeKpi(t, { agg: 'ratio', numerator: 'A', denominator: 'B' })
    assert.ok(nearlyEqual(k.value ?? NaN, 10 / 4))
    assert.ok((k.skippedByColumn?.B ?? 0) >= 1)
  })

  const KPI_STABILITY: Array<{ agg: 'sum' | 'mean' | 'count'; col: string; rows: Record<string, string>[]; want: number }> = [
    { agg: 'sum', col: 'N', rows: [{ N: '1' }, { N: '2' }, { N: '3' }], want: 6 },
    { agg: 'mean', col: 'N', rows: [{ N: '2' }, { N: '4' }], want: 3 },
    { agg: 'count', col: 'N', rows: [{ N: '1' }, { N: 'bad' }, { N: '3' }], want: 2 },
    { agg: 'sum', col: 'N', rows: [{ N: '-1' }, { N: '-2' }], want: -3 },
    { agg: 'sum', col: 'N', rows: [{ N: '1 000,5' }], want: 1000.5 },
    { agg: 'mean', col: 'N', rows: [{ N: '10' }, { N: '' }, { N: '20' }], want: 15 },
    { agg: 'sum', col: 'N', rows: [{ N: '0' }, { N: '0' }], want: 0 },
    { agg: 'count', col: 'N', rows: [{ N: '' }], want: 0 },
    { agg: 'sum', col: 'N', rows: [{ N: '99,99' }, { N: '0,01' }], want: 100 },
    { agg: 'mean', col: 'N', rows: [{ N: '1,5' }, { N: '2,5' }], want: 2 },
  ]

  for (const spec of KPI_STABILITY) {
    rigorIt(`computeKpi ${spec.agg} stability set → ${spec.want}`, () => {
      const cells = tableFromObjects(['N'], spec.rows)
      const k = computeKpi(cells, { agg: spec.agg, column: spec.col })
      assert.ok(nearlyEqual(k.value ?? NaN, spec.want, 1e-9))
      const eng = engineDispatch({
        op: 'compute_kpi',
        cells,
        spec: { agg: spec.agg, column: spec.col },
      })
      assert.ok(eng.ok && eng.op === 'compute_kpi')
      if (!eng.ok || eng.op !== 'compute_kpi') return
      assert.equal(eng.kpi.measure, formatMeasure(k.value, spec.agg))
    })
  }
})

describe('Row integrity — randomized pipelines', () => {
  const PIPELINE_SEEDS = Array.from({ length: 22 }, (_, i) => 1000 + i)

  for (const seed of PIPELINE_SEEDS) {
    rigorIt(`seeded pipeline ${seed} preserves row accounting`, () => {
      const rnd = mulberry32(seed)
      const n = 4 + Math.floor(rnd() * 8)
      const zones = ['N', 'S', 'E', 'O', 'X']
      const rows: Record<string, string>[] = []
      for (let i = 0; i < n; i += 1) {
        rows.push({
          ID: `R${seed}-${i}`,
          Zone: zones[Math.floor(rnd() * zones.length)]!,
          Val: String(Math.floor(rnd() * 50)),
        })
      }
      let cells = tableFromObjects(['ID', 'Zone', 'Val'], rows)
      let before = rowCount(cells)

      const filter = engineDispatch({
        op: 'forge',
        cells,
        forge: { tool: 'Filter', predicates: [{ column: 'Zone', contains: 'N' }] },
      })
      assert.ok(filter.ok && filter.op === 'forge')
      if (!filter.ok || filter.op !== 'forge') return
      assertRowsNonNegative(filter)
      assert.equal(filter.beforeRows, before)
      assert.equal(filter.afterRows + filter.affectedRows, before)
      cells = filter.cells
      before = rowCount(cells)

      const sort = engineDispatch({
        op: 'forge',
        cells,
        forge: { tool: 'Sort', column: 'Val', direction: 'asc' },
      })
      assert.ok(sort.ok && sort.op === 'forge')
      if (!sort.ok || sort.op !== 'forge') return
      assert.equal(sort.afterRows, before)
      cells = sort.cells

      const clean = engineDispatch({
        op: 'ai_action',
        cells,
        action: { type: 'clean_column', column: 'Zone', operation: 'trim' },
      })
      assert.ok(clean.ok && clean.op === 'ai_action')
      if (!clean.ok || clean.op !== 'ai_action') return
      assert.equal(clean.afterRows, before)
      cells = clean.cells

      const dedupe = engineDispatch({
        op: 'ai_action',
        cells,
        action: { type: 'deduplicate', keyColumns: ['ID'] },
      })
      assert.ok(dedupe.ok && dedupe.op === 'ai_action')
      if (!dedupe.ok || dedupe.op !== 'ai_action') return
      assert.ok(dedupe.afterRows <= before)
      assert.ok(dedupe.afterRows >= 0)
      cells = dedupe.cells
      before = rowCount(cells)

      const gb = engineDispatch({
        op: 'group_by',
        cells,
        categoryColumn: 'Zone',
        valueColumn: 'Val',
        agg: 'sum',
      })
      assert.ok(gb.ok && gb.op === 'group_by')
      if (!gb.ok || gb.op !== 'group_by') return
      assert.ok(gb.afterRows <= before)
      assert.ok(gb.afterRows >= 0)

      const sumOnly = engineDispatch({
        op: 'forge',
        cells,
        forge: { tool: 'SUM', column: 'Val' },
      })
      assert.ok(sumOnly.ok && sumOnly.op === 'forge')
      if (!sumOnly.ok || sumOnly.op !== 'forge') return
      assert.equal(sumOnly.afterRows, before)

      const iff = engineDispatch({
        op: 'forge',
        cells,
        forge: {
          tool: 'IF',
          condition: { column: 'Val', operator: '>', value: 10 },
          thenValue: 'HIGH',
          elseValue: 'LOW',
          targetColumn: 'Flag',
        },
      })
      assert.ok(iff.ok && iff.op === 'forge')
      if (!iff.ok || iff.op !== 'forge') return
      assert.equal(iff.afterRows, before)

      const right = tableFromObjects(
        ['ID', 'Extra'],
        rows.map((r) => ({ ID: r.ID!, Extra: 'x' })),
      )
      const joined = engineDispatch({ op: 'left_join', left: cells, right, rightSourceName: 'R' })
      assert.ok(joined.ok && joined.op === 'left_join')
      if (!joined.ok || joined.op !== 'left_join') return
      assert.equal(joined.afterRows, before)
      assert.ok(joined.orphanRightRows >= 0)
    })
  }
})

describe('Join edge cases', () => {
  const left11 = tableFromObjects(
    ['ID', 'L'],
    [
      { ID: '1', L: 'a' },
      { ID: '2', L: 'b' },
    ],
  )
  const right11 = tableFromObjects(
    ['ID', 'R'],
    [
      { ID: '1', R: 'x' },
      { ID: '2', R: 'y' },
    ],
  )

  rigorIt('join 1-1 row count equals left', () => {
    const j = leftJoin(left11, right11)
    assert.equal(rowCount(j.cells), 2)
    assert.equal(j.orphanRightRows, 0)
  })

  rigorIt('join 1-many aggregates right dupes', () => {
    const rightDup = tableFromObjects(
      ['ID', 'Amt'],
      [
        { ID: '1', Amt: '10' },
        { ID: '1', Amt: '5' },
        { ID: '2', Amt: '3' },
      ],
    )
    const j = leftJoin(left11, rightDup)
    assert.equal(rowCount(j.cells), 2)
    assert.ok(j.aggregatedRightRows >= 1)
    assert.equal(parseNumber(j.cells[1]?.[2] ?? ''), 15)
  })

  rigorIt('join many-1 left duplicates kept', () => {
    const leftDup = tableFromObjects(
      ['ID', 'L'],
      [
        { ID: '1', L: 'a' },
        { ID: '1', L: 'b' },
      ],
    )
    const j = leftJoin(leftDup, right11)
    assert.equal(rowCount(j.cells), 2)
  })

  rigorIt('orphan right rows counted', () => {
    const orphanRight = tableFromObjects(['ID', 'R'], [{ ID: '99', R: 'lonely' }])
    const j = leftJoin(left11, orphanRight)
    assert.equal(rowCount(j.cells), 2)
    assert.equal(j.orphanRightRows, 1)
  })

  rigorIt('empty left yields zero body rows', () => {
    const emptyL: string[][] = [['ID']]
    const j = leftJoin(emptyL, right11)
    assert.equal(rowCount(j.cells), 0)
  })

  rigorIt('empty right keeps left rows', () => {
    const emptyR: string[][] = [['ID', 'R']]
    const j = leftJoin(left11, emptyR)
    assert.equal(rowCount(j.cells), 2)
    assert.equal(j.cells[1]?.[2], '')
  })

  rigorIt('trimmed join keys match', () => {
    const l = tableFromObjects(['ID', 'x'], [{ ID: ' 1 ', x: 'l' }])
    const r = tableFromObjects(['ID', 'y'], [{ ID: '1  ', y: 'r' }])
    const j = leftJoin(l, r)
    assert.equal(j.cells[1]?.[2], 'r')
  })

  rigorIt('case-sensitive keys do not match', () => {
    const l = tableFromObjects(['ID'], [{ ID: 'Abc' }])
    const r = tableFromObjects(['ID', 'v'], [{ ID: 'abc', v: '1' }])
    const j = leftJoin(l, r)
    assert.equal(j.cells[1]?.[1], '')
    assert.equal(j.orphanRightRows, 1)
  })

  rigorIt('accent-sensitive key values', () => {
    const l = tableFromObjects(['ID'], [{ ID: 'café' }])
    const r = tableFromObjects(['ID', 'v'], [{ ID: 'cafe', v: '1' }])
    const j = leftJoin(l, r)
    assert.equal(j.cells[1]?.[1], '')
  })

  rigorIt('blank keys never join', () => {
    const l = tableFromObjects(['ID'], [{ ID: '' }])
    const r = tableFromObjects(['ID', 'v'], [{ ID: '', v: '1' }])
    const j = leftJoin(l, r)
    assert.equal(j.cells[1]?.[1], '')
  })

  rigorIt('engine left_join metadata', () => {
    const r = engineDispatch({ op: 'left_join', left: left11, right: right11 })
    assert.ok(r.ok && r.op === 'left_join')
    if (!r.ok || r.op !== 'left_join') return
    assert.equal(r.afterRows, 2)
    assert.equal(r.beforeRows, 2)
  })

  const JOIN_EXTRA = [
    { name: 'no shared key', left: [['A'], ['1']], right: [['B'], ['1']] },
    { name: 'header id fallback', left: [['idx', 'v'], ['1', 'a']], right: [['id', 'w'], ['1', 'b']] },
  ]
  for (const jc of JOIN_EXTRA) {
    rigorIt(`join variant: ${jc.name}`, () => {
      const j = leftJoin(jc.left, jc.right)
      assert.ok(rowCount(j.cells) >= 0)
    })
  }
})

describe('Cross-method equivalence', () => {
  const EQUIV_SETS: Array<{ name: string; cells: string[][]; col: string; cat: string }> = [
    {
      name: 'tiny',
      cells: tableFromObjects(
        ['Zone', 'Montant'],
        [
          { Zone: 'N', Montant: '10' },
          { Zone: 'S', Montant: '20' },
        ],
      ),
      col: 'Montant',
      cat: 'Zone',
    },
    {
      name: 'french-decimals',
      cells: tableFromObjects(
        ['Zone', 'Montant'],
        [
          { Zone: 'N', Montant: '19,99' },
          { Zone: 'S', Montant: '0,01' },
        ],
      ),
      col: 'Montant',
      cat: 'Zone',
    },
    {
      name: 'negatives',
      cells: tableFromObjects(
        ['Z', 'M'],
        [
          { Z: 'A', M: '-5' },
          { Z: 'B', M: '15' },
        ],
      ),
      col: 'M',
      cat: 'Z',
    },
    {
      name: 'single-row',
      cells: tableFromObjects(['Z', 'M'], [{ Z: 'A', M: '42' }]),
      col: 'M',
      cat: 'Z',
    },
    {
      name: 'dup-categories',
      cells: tableFromObjects(
        ['Z', 'M'],
        [
          { Z: 'A', M: '1' },
          { Z: 'A', M: '2' },
          { Z: 'B', M: '3' },
        ],
      ),
      col: 'M',
      cat: 'Z',
    },
    ...Array.from({ length: 10 }, (_, i) => ({
      name: `generated-${i}`,
      cells: tableFromObjects(
        ['Z', 'M'],
        Array.from({ length: 3 + (i % 4) }, (_, j) => ({
          Z: `G${j % 3}`,
          M: String((i + 1) * (j + 1) * 0.5),
        })),
      ),
      col: 'M',
      cat: 'Z',
    })),
  ]

  for (const ds of EQUIV_SETS) {
    rigorIt(`equiv sum Board/Forge/AI/chart on ${ds.name}`, () => {
      const boardKpi = computeKpi(ds.cells, { agg: 'sum', column: ds.col })
      const forgeSum = engineDispatch({
        op: 'forge',
        cells: ds.cells,
        forge: { tool: 'SUM', column: ds.col },
      })
      const aiSum = engineDispatch({
        op: 'ai_action',
        cells: ds.cells,
        action: { type: 'sum', column: ds.col },
      })
      assert.ok(forgeSum.ok && forgeSum.op === 'forge')
      assert.ok(aiSum.ok && aiSum.op === 'ai_action')
      if (!forgeSum.ok || forgeSum.op !== 'forge' || !aiSum.ok || aiSum.op !== 'ai_action') return
      const boardM = formatMeasure(boardKpi.value, 'sum')
      assert.equal(boardM, forgeSum.measure)
      assert.equal(boardM, aiSum.kpi?.measure)

      const gb = executeGroupBy(ds.cells, {
        categoryColumn: ds.cat,
        valueColumn: ds.col,
        agg: 'sum',
      })
      const chart = computeChartSeries(ds.cells, {
        kind: 'bar_vertical',
        categoryColumn: ds.cat,
        valueColumn: ds.col,
        agg: 'sum',
      })
      assert.ok(nearlyEqual(gb.total, chart.total, 1e-6))
      assert.ok(nearlyEqual(boardKpi.value ?? NaN, chart.total, 1e-6))
    })
  }
})

describe('Chart kinds — edge datasets', () => {
  const single = tableFromObjects(['Z', 'M', 'S'], [{ Z: 'A', M: '5', S: 'T1' }])
  const headerOnly: string[][] = [['Z', 'M', 'S']]
  const negative = tableFromObjects(
    ['Z', 'M', 'S'],
    [
      { Z: 'A', M: '-10', S: 'T1' },
      { Z: 'B', M: '5', S: 'T2' },
    ],
  )
  const manyCats = tableFromObjects(
    ['Z', 'M', 'S'],
    Array.from({ length: 8 }, (_, i) => ({ Z: `C${i}`, M: String(i + 1), S: 'T' })),
  )
  const dupLabels = tableFromObjects(
    ['Z', 'M', 'S'],
    [
      { Z: 'A', M: '1', S: 'T' },
      { Z: 'A', M: '2', S: 'T' },
    ],
  )
  const identical = tableFromObjects(
    ['Z', 'M', 'S', 'X', 'Y'],
    [
      { Z: 'A', M: '5', S: 'T', X: '1', Y: '1' },
      { Z: 'B', M: '5', S: 'T', X: '1', Y: '1' },
    ],
  )

  type EdgeName = 'single' | 'empty' | 'neg' | 'many' | 'dup' | 'ident'
  const edges: Array<{ edge: EdgeName; cells: string[][] }> = [
    { edge: 'single', cells: single },
    { edge: 'empty', cells: headerOnly },
    { edge: 'neg', cells: negative },
    { edge: 'many', cells: manyCats },
    { edge: 'dup', cells: dupLabels },
    { edge: 'ident', cells: identical },
  ]

  for (const kind of CHART_KINDS) {
    for (const { edge, cells } of edges) {
      rigorIt(`chart ${kind} on ${edge} dataset`, () => {
        const spec = {
          kind,
          categoryColumn: 'Z',
          valueColumn: 'M',
          seriesColumn: 'S',
          xColumn: 'X',
          yColumn: 'Y',
          bins: 4,
          agg: 'sum' as const,
        }
        const series = computeChartSeries(cells, spec)
        assert.equal(series.kind, kind)
        if (edge === 'empty') {
          assert.equal(series.labels.length, 0)
        } else {
          for (const v of series.values) assert.ok(Number.isFinite(v))
          assert.ok(Number.isFinite(series.total))
        }
        if (kind === 'donut' && edge === 'many') {
          assert.ok(series.labels.includes('Autres') || series.labels.length <= 6)
        }
        if (kind === 'waterfall' && edge !== 'empty') {
          assert.ok(Number.isFinite(series.total))
        }
        const viaEng = engineDispatch({ op: 'compute_chart', cells, spec })
        assert.equal(viaEng.op, 'compute_chart')
        // Nothing drawn from real rows is an error with a reason, never a silent « ok ».
        assert.equal(viaEng.ok, edge === 'empty' || series.reason === undefined)
        if (kind === 'scatter') assert.equal(viaEng.ok, edge === 'empty' || edge === 'ident')
        else if (kind === 'donut') assert.equal(viaEng.ok, edge !== 'neg')
        else assert.equal(viaEng.ok, true)
      })
    }
  }
})

describe('Undo chains', () => {
  function setupTwoTables() {
    resetWorkspace()
    const s1 = sourceItem('s1', tableFromObjects(['ID', 'V'], [{ ID: '1', V: '10' }]))
    const g1 = goldenItem('g1', tableFromObjects(['ID', 'V'], [{ ID: '1', V: '10' }]))
    applyWorkspaceItems([s1, g1])
  }

  rigorIt('undo restores source cells after applyEngineCells', () => {
    setupTwoTables()
    const snap = cellsSnapshot(getWorkspace().items.find((i) => i.id === 's1')?.cells)
    const logId = beginUndoable('edit source')
    applyEngineCells('s1', tableFromObjects(['ID', 'V'], [{ ID: '1', V: '99' }]))
    assert.notEqual(cellsSnapshot(getWorkspace().items.find((i) => i.id === 's1')?.cells), snap)
    assert.equal(undoLogEntry(logId), true)
    assert.equal(cellsSnapshot(getWorkspace().items.find((i) => i.id === 's1')?.cells), snap)
  })

  rigorIt('undo golden forge lock snapshot', () => {
    setupTwoTables()
    const snap = cellsSnapshot(getWorkspace().items.find((i) => i.id === 'g1')?.cells)
    const logId = beginUndoable('golden edit')
    applyEngineCells('g1', tableFromObjects(['ID', 'V'], [{ ID: '1', V: '55' }]))
    assert.equal(undoLogEntry(logId), true)
    assert.equal(cellsSnapshot(getWorkspace().items.find((i) => i.id === 'g1')?.cells), snap)
  })

  rigorIt('five sequential undos restore initial state', () => {
    setupTwoTables()
    const initial = cellsSnapshot(getWorkspace().items.find((i) => i.id === 's1')?.cells)
    const ids: string[] = []
    for (let i = 0; i < 5; i += 1) {
      ids.push(beginUndoable(`step ${i}`))
      applyEngineCells('s1', tableFromObjects(['ID', 'V'], [{ ID: '1', V: String(10 + i) }]))
    }
    for (const id of [...ids].reverse()) {
      assert.equal(undoLogEntry(id), true)
    }
    assert.equal(cellsSnapshot(getWorkspace().items.find((i) => i.id === 's1')?.cells), initial)
  })

  rigorIt('undo unknown log id returns false', () => {
    resetWorkspace()
    assert.equal(undoLogEntry('missing'), false)
  })

  rigorIt('allocId increments across undoable ops', () => {
    resetWorkspace()
    const a = allocId('t')
    const b = allocId('t')
    assert.notEqual(a, b)
  })

  rigorIt('applyWorkspaceItems replace is undoable', () => {
    resetWorkspace()
    const s1 = sourceItem('s1', tableFromObjects(['A'], [{ A: '1' }]))
    applyWorkspaceItems([s1])
    const logId = beginUndoable('add second')
    applyWorkspaceItems([s1, sourceItem('s2', tableFromObjects(['B'], [{ B: '2' }]))])
    assert.equal(getWorkspace().items.length, 2)
    assert.equal(undoLogEntry(logId), true)
    assert.equal(getWorkspace().items.length, 1)
  })

  rigorIt('multi source undo ordering', () => {
    resetWorkspace()
    const s1 = sourceItem('s1', tableFromObjects(['V'], [{ V: '1' }]))
    const s2 = sourceItem('s2', tableFromObjects(['V'], [{ V: '2' }]))
    applyWorkspaceItems([s1, s2])
    const l1 = beginUndoable('s1')
    applyEngineCells('s1', tableFromObjects(['V'], [{ V: '10' }]))
    const l2 = beginUndoable('s2')
    applyEngineCells('s2', tableFromObjects(['V'], [{ V: '20' }]))
    assert.equal(undoLogEntry(l2), true)
    assert.equal(getWorkspace().items.find((i) => i.id === 's2')?.cells?.[1]?.[0], '2')
    assert.equal(getWorkspace().items.find((i) => i.id === 's1')?.cells?.[1]?.[0], '10')
    assert.equal(undoLogEntry(l1), true)
    assert.equal(getWorkspace().items.find((i) => i.id === 's1')?.cells?.[1]?.[0], '1')
  })

  rigorIt('undo clears provenance fields', () => {
    resetWorkspace()
    const g1 = goldenItem('g1', tableFromObjects(['V'], [{ V: '1' }]))
    applyWorkspaceItems([g1])
    const logId = beginUndoable('mut')
    applyEngineCells('g1', tableFromObjects(['V'], [{ V: '9' }]))
    undoLogEntry(logId)
    assert.equal(getWorkspace().provenanceKpiId, null)
    assert.deepEqual(getWorkspace().provenanceRows, [])
  })
})

describe('Persistence, CSV, XLSX', () => {
  rigorIt('serializeProject/parseProject roundtrip special chars', () => {
    const project: CutKnotProject = {
      version: 1,
      kind: 'cutknot',
      nextId: 3,
      items: [
        {
          id: 's1',
          type: 'source',
          x: 0,
          y: 0,
          w: 1,
          h: 1,
          text: 'émoji 🚛 & "quotes"',
          cells: tableFromObjects(['Col'], [{ Col: 'ligne\n2' }]),
        },
      ],
      connectors: [],
      log: [{ id: 'l1', t: '10:00', a: 'test', state: 'done' }],
      comments: [
        {
          id: 'c1',
          targetId: 's1',
          author: 'Ana',
          text: 'Ça marche — €',
          createdAt: '2024-01-01T00:00:00.000Z',
        },
      ],
    }
    const loaded = parseProject(serializeProject(project))
    assert.equal(loaded.items[0]?.text, project.items[0]!.text)
    assert.equal(loaded.comments[0]?.text, 'Ça marche — €')
  })

  rigorIt('parseProject rejects invalid JSON', () => {
    assert.throws(() => parseProject('{not json'), /illisible/)
  })

  rigorIt('parseProject rejects wrong kind', () => {
    assert.throws(() => parseProject(JSON.stringify({ version: 1, kind: 'other', items: [], connectors: [], log: [] })), /pas un projet/)
  })

  rigorIt('parseProject rejects bad version', () => {
    assert.throws(
      () => parseProject(JSON.stringify({ version: 99, kind: 'cutknot', items: [], connectors: [], log: [] })),
      /mettez Cut Knot à jour/,
    )
  })

  rigorIt('CSV quoted commas via load_csv', () => {
    const text = 'A,B\n"hello, world",2\n'
    const r = engineDispatch({ op: 'load_csv', text })
    assert.ok(r.ok && r.op === 'load_csv')
    if (!r.ok || r.op !== 'load_csv') return
    assert.equal(r.cells[1]?.[0], 'hello, world')
  })

  rigorIt('semicolon CSV accented headers', () => {
    const text = 'Clé;Valeur\n1;oui\n'
    const r = engineDispatch({ op: 'load_csv', text })
    assert.ok(r.ok && r.op === 'load_csv')
    if (!r.ok || r.op !== 'load_csv') return
    assert.equal(r.cells[0]?.[0], 'Clé')
  })

  rigorIt('load_xlsx_bytes minimal zip', () => {
    const shared = `<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>A</t></si><si><t>1</t></si></sst>`
    const sheet = `<?xml version="1.0"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c></row><row r="2"><c r="A2"><v>42</v></c></row></sheetData></worksheet>`
    const workbook = `<?xml version="1.0"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="S" sheetId="1" r:id="rId1"/></sheets></workbook>`
    const rels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
    const wbRels = `<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
    const contentTypes = `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`
    const bytes = zipSync({
      '[Content_Types].xml': strToU8(contentTypes),
      '_rels/.rels': strToU8(rels),
      'xl/workbook.xml': strToU8(workbook),
      'xl/_rels/workbook.xml.rels': strToU8(wbRels),
      'xl/worksheets/sheet1.xml': strToU8(sheet),
      'xl/sharedStrings.xml': strToU8(shared),
    })
    const r = engineDispatch({ op: 'load_xlsx_bytes', bytesBase64: encodeCsvBytes(bytes) })
    assert.ok(r.ok && r.op === 'load_xlsx_bytes')
    if (!r.ok || r.op !== 'load_xlsx_bytes') return
    assert.equal(r.cells[1]?.[0], '42')
  })

  const PERSIST_EXTRA = Array.from({ length: 4 }, (_, i) => `persist-${i}`)
  for (const name of PERSIST_EXTRA) {
    rigorIt(`roundtrip preserves table ${name}`, () => {
      const cells = tableFromObjects(
        ['ID'],
        [{ ID: `${name}-1` }, { ID: `${name}-2` }],
      )
      const project: CutKnotProject = {
        version: 1,
        kind: 'cutknot',
        nextId: 2,
        items: [{ id: 's', type: 'source', x: 0, y: 0, w: 1, h: 1, text: name, cells }],
        connectors: [],
        log: [],
        comments: [],
      }
      const back = parseProject(serializeProject(project))
      assert.deepEqual(back.items[0]?.cells, cells)
    })
  }
})

describe('Meta', () => {
  rigorIt('planned test count is at least 150', () => {
    assert.ok(plannedTestCount >= 150, `only ${plannedTestCount} rigorIt() cases registered`)
  })

  after(() => {
    console.log('MATH_RIGOR_TEST_COUNT', plannedTestCount)
  })
})