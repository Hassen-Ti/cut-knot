/**
 * JSON-serializable Engine conformance suite.
 * Phase 2 Rust core should pass the same fixtures under fixtures/engine/.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { describe, it } from 'node:test'
import { fileURLToPath } from 'node:url'
import { goldenForgeLockKey, recomputeBoard } from '../src/board/compute.ts'
import type { BoardItem, Connector } from '../src/board/model.ts'
import {
  decodeEngineRequest,
  decodeEngineResponse,
  encodeEngineRequest,
  encodeEngineResponse,
  engineDispatch,
  type EngineRequest,
} from '../src/engine/index.ts'
import { computeKpi, formatMeasure } from '../src/csv/index.ts'

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'engine')

function readJson(name: string) {
  return JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8')) as {
    name: string
    request?: EngineRequest
    expect: Record<string, unknown>
    setup?: {
      source: string[][]
      forge: { tool: string; predicates?: Array<{ column: string; contains: string }> }
      kpi: { agg: 'sum' | 'mean' | 'count' | 'ratio'; column: string }
    }
  }
}

function assertIncludes(hay: string, needle: unknown) {
  if (typeof needle === 'string') {
    assert.match(hay, new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')))
  }
}

describe('Engine conformance fixtures', () => {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'workspace_sync.json')

  for (const file of files) {
    it(`fixture ${file}`, () => {
      const fixture = readJson(file)
      assert.ok(fixture.request, `missing request in ${file}`)
      const encoded = encodeEngineRequest(fixture.request!)
      const request = decodeEngineRequest(encoded)
      const response = engineDispatch(request)
      const roundTrip = decodeEngineResponse(encodeEngineResponse(response))

      assert.equal(roundTrip.ok, fixture.expect.ok)
      if (!roundTrip.ok) {
        assert.fail(`expected ok response for ${file}: ${roundTrip.log}`)
      }

      if (fixture.expect.op) assert.equal(roundTrip.op, fixture.expect.op)
      if (fixture.expect.beforeRows != null) {
        assert.equal(roundTrip.beforeRows, fixture.expect.beforeRows)
      }
      if (fixture.expect.afterRows != null) {
        assert.equal(roundTrip.afterRows, fixture.expect.afterRows)
      }
      if (fixture.expect.affectedRows != null) {
        assert.equal(roundTrip.affectedRows, fixture.expect.affectedRows)
      }
      if (fixture.expect.logIncludes) {
        assertIncludes(roundTrip.log, fixture.expect.logIncludes)
      }
      if (fixture.expect.headers) {
        assert.deepEqual(roundTrip.cells[0], fixture.expect.headers)
      }
      if (fixture.expect.tool && roundTrip.op === 'forge') {
        assert.equal(roundTrip.tool, fixture.expect.tool)
      }
      if (fixture.expect.measure != null) {
        if (roundTrip.op === 'forge') {
          assert.equal(roundTrip.measure, fixture.expect.measure)
        } else if (roundTrip.op === 'compute_kpi') {
          assert.equal(roundTrip.kpi.measure, fixture.expect.measure)
        }
      }
      if (fixture.expect.kpiTitle && roundTrip.op === 'forge') {
        assert.equal(roundTrip.kpi?.title, fixture.expect.kpiTitle)
      }
      if (fixture.expect.orphanRightRows != null && roundTrip.op === 'left_join') {
        assert.equal(roundTrip.orphanRightRows, fixture.expect.orphanRightRows)
      }
      if (fixture.expect.skippedByColumn && roundTrip.op === 'compute_kpi') {
        assert.deepEqual(roundTrip.kpi.skippedByColumn, fixture.expect.skippedByColumn)
      }
      if (fixture.expect.firstDataId) {
        assert.equal(roundTrip.cells[1]?.[0], fixture.expect.firstDataId)
      }
      if (fixture.expect.firstTrajet) {
        assert.equal(roundTrip.cells[1]?.[1], fixture.expect.firstTrajet)
      }
      if (fixture.expect.secondTrajet) {
        assert.equal(roundTrip.cells[2]?.[1], fixture.expect.secondTrajet)
      }
    })
  }
})

describe('Engine workspace sync (Board / Golden / KPI)', () => {
  it('Forge Filter updates Source, Golden, KPI and traces before/after rows', () => {
    const fixture = readJson('workspace_sync.json')
    const setup = fixture.setup!
    const sourceCells = setup.source
    const beforeKpi = formatMeasure(
      computeKpi(sourceCells, { agg: setup.kpi.agg, column: setup.kpi.column }).value,
      setup.kpi.agg,
    )
    assert.equal(beforeKpi, fixture.expect.kpiBefore)
    assert.equal(Math.max(0, sourceCells.length - 1), fixture.expect.sourceBefore)

    const filtered = engineDispatch({
      op: 'forge',
      cells: sourceCells,
      forge: setup.forge as {
        tool: 'Filter'
        predicates: Array<{ column: string; contains: string }>
      },
    })
    assert.equal(filtered.ok, true)
    if (!filtered.ok || filtered.op !== 'forge') throw new Error('forge failed')
    assert.equal(filtered.afterRows, fixture.expect.sourceAfter)
    assertIncludes(filtered.log, fixture.expect.logIncludes)

    const source: BoardItem = {
      id: 's1',
      type: 'source',
      x: 0,
      y: 0,
      w: 100,
      h: 36,
      text: 'tournees.csv',
      cells: filtered.cells,
      view: 'chip',
    }
    const golden: BoardItem = {
      id: 'g1',
      type: 'golden',
      x: 0,
      y: 80,
      w: 100,
      h: 36,
      text: 'last-mile',
      view: 'chip',
    }
    const kpi: BoardItem = {
      id: 'k1',
      type: 'kpi',
      x: 0,
      y: 160,
      w: 200,
      h: 168,
      text: 'Somme Km',
      measure: '—',
      kpiReady: true,
      kpiAgg: setup.kpi.agg,
      kpiColumn: setup.kpi.column,
    }
    const connectors: Connector[] = [
      { id: 'c1', type: 'connector', fromId: 's1', toId: 'g1' },
      { id: 'c2', type: 'connector', fromId: 'g1', toId: 'k1' },
    ]
    const next = recomputeBoard([source, golden, kpi], connectors)
    const g = next.find((i) => i.id === 'g1')
    const k = next.find((i) => i.id === 'k1')
    assert.equal(Math.max(0, (g?.cells?.length ?? 1) - 1), fixture.expect.goldenAfter)
    assert.equal(k?.measure, fixture.expect.kpiAfter)
  })

  it('drops a Forge Golden lock when an inbound Source cell table changes', () => {
    const source: BoardItem = {
      id: 's1',
      type: 'source',
      x: 0,
      y: 0,
      w: 100,
      h: 36,
      text: 'tournees.csv',
      cells: [
        ['Zone', 'Km'],
        ['Nord', '10'],
        ['Sud', '20'],
      ],
      view: 'chip',
    }
    const connectors: Connector[] = [{ id: 'c1', type: 'connector', fromId: 's1', toId: 'g1' }]
    const locked: BoardItem = {
      id: 'g1',
      type: 'golden',
      x: 0,
      y: 80,
      w: 100,
      h: 36,
      text: 'last-mile',
      view: 'chip',
      cells: [
        ['Zone', 'Km', 'Trajet'],
        ['Nord', '10', 'short'],
      ],
      forgeLocked: true,
      forgeLockKey: goldenForgeLockKey('g1', [source], connectors),
    }
    const kept = recomputeBoard([source, locked], connectors)
    assert.equal(kept.find((i) => i.id === 'g1')?.cells?.[1]?.[2], 'short')

    const reloaded: BoardItem = {
      ...source,
      cells: [
        ['Zone', 'Km'],
        ['Est', '99'],
      ],
    }
    const next = recomputeBoard([reloaded, locked], connectors)
    const golden = next.find((i) => i.id === 'g1')
    assert.equal(golden?.forgeLocked, undefined)
    assert.deepEqual(golden?.cells?.[1], ['Est', '99'])
  })

  it('keeps an unconnected KPI measure until a Golden is wired', () => {
    const kpi: BoardItem = {
      id: 'k1',
      type: 'kpi',
      x: 0,
      y: 0,
      w: 200,
      h: 168,
      text: 'Somme Km',
      measure: '30',
      kpiReady: true,
      kpiAgg: 'sum',
      kpiColumn: 'Km',
    }
    const next = recomputeBoard([kpi], [])
    assert.equal(next.find((i) => i.id === 'k1')?.measure, '30')
  })
})

describe('Engine JSON contract', () => {
  it('request/response survive JSON.stringify without loss of op', () => {
    const request: EngineRequest = {
      op: 'forge',
      cells: [
        ['A'],
        ['1'],
      ],
      forge: { tool: 'Select' },
    }
    const response = engineDispatch(JSON.parse(JSON.stringify(request)) as EngineRequest)
    const again = JSON.parse(JSON.stringify(response)) as typeof response
    assert.equal(again.ok, true)
    assert.equal(again.op, 'forge')
  })
})
