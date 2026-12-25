/** Tiny PRNG + table builders for engine-math-rigor.test.ts */
import type { EngineTable } from '../src/engine/types.ts'
import { engineDispatch } from '../src/engine/index.ts'

export function rowCount(cells: EngineTable): number {
  return Math.max(0, cells.length - 1)
}

export function nearlyEqual(a: number, b: number, eps = 1e-9): boolean {
  return Math.abs(a - b) <= eps
}

/** Mulberry32 — deterministic for seeded pipelines. */
export function mulberry32(seed: number): () => number {
  let s = seed | 0
  return () => {
    s = (s + 0x6d2b79f5) | 0
    let t = Math.imul(s ^ (s >>> 15), 1 | s)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

export function tableFromObjects(headers: string[], rows: Record<string, string>[]): EngineTable {
  return [headers, ...rows.map((row) => headers.map((h) => row[h] ?? ''))]
}

export function buildRandomPipelineTable(seed: number, rows: number): EngineTable {
  const rnd = mulberry32(seed)
  const zones = ['Nord', 'Sud', 'Est', 'Ouest', 'Centre']
  const headers = ['ID', 'Zone', 'Km', 'Montant', 'Type']
  const body: string[][] = []
  for (let i = 0; i < rows; i += 1) {
    const id = `R${seed}_${i}`
    const zone = zones[Math.floor(rnd() * zones.length)]!
    const km = String(10 + Math.floor(rnd() * 200))
    const montant = (rnd() * 500).toFixed(2).replace('.', ',')
    const type = `T${Math.floor(rnd() * 3)}`
    body.push([id, zone, km, montant, type])
  }
  return [headers, ...body]
}

/** Multi-step forge/engine pipeline; returns final cells and row-accounting flags. */
export function runSeededPipeline(seed: number): {
  ok: boolean
  detail: string
  finalRows: number
} {
  let cells = buildRandomPipelineTable(seed, 12 + (seed % 8))
  const initial = rowCount(cells)

  const filtered = engineDispatch({
    op: 'forge',
    cells,
    forge: { tool: 'Filter', predicates: [{ column: 'Zone', contains: 'o' }] },
  })
  if (!filtered.ok || filtered.op !== 'forge') {
    return { ok: false, detail: 'filter failed', finalRows: 0 }
  }
  if (filtered.beforeRows !== initial) {
    return { ok: false, detail: `filter before ${filtered.beforeRows}≠${initial}`, finalRows: 0 }
  }
  if (filtered.afterRows + filtered.affectedRows !== filtered.beforeRows) {
    return {
      ok: false,
      detail: `filter accounting ${filtered.afterRows}+${filtered.affectedRows}≠${filtered.beforeRows}`,
      finalRows: 0,
    }
  }
  cells = filtered.cells

  const sorted = engineDispatch({
    op: 'forge',
    cells,
    forge: { tool: 'Sort', column: 'Km', direction: seed % 2 === 0 ? 'asc' : 'desc' },
  })
  if (!sorted.ok || sorted.op !== 'forge' || sorted.afterRows !== rowCount(cells)) {
    return { ok: false, detail: 'sort failed', finalRows: 0 }
  }
  cells = sorted.cells

  const iffed = engineDispatch({
    op: 'forge',
    cells,
    forge: {
      tool: 'IF',
      condition: { column: 'Km', operator: '>', value: 50 + (seed % 40) },
      thenValue: 'OK',
      elseValue: 'CHK',
      targetColumn: 'Statut',
    },
  })
  if (!iffed.ok || iffed.op !== 'forge' || iffed.afterRows !== rowCount(cells)) {
    return { ok: false, detail: 'if failed', finalRows: 0 }
  }
  cells = iffed.cells

  const summed = engineDispatch({
    op: 'forge',
    cells,
    forge: { tool: 'SUM', column: 'Montant' },
  })
  if (!summed.ok || summed.op !== 'forge' || summed.afterRows !== rowCount(cells)) {
    return { ok: false, detail: 'sum failed', finalRows: 0 }
  }

  const side = buildRandomPipelineTable(seed + 1000, 8)
  const joined = engineDispatch({ op: 'left_join', left: cells, right: side, rightSourceName: 'side' })
  if (!joined.ok || joined.op !== 'left_join') {
    return { ok: false, detail: 'join failed', finalRows: 0 }
  }
  if (joined.afterRows !== rowCount(cells)) {
    return { ok: false, detail: 'join row count changed left', finalRows: 0 }
  }
  cells = joined.cells

  const deduped = engineDispatch({
    op: 'ai_action',
    cells,
    action: { type: 'deduplicate', keyColumns: ['ID'] },
  })
  if (!deduped.ok || deduped.op !== 'ai_action') {
    return { ok: false, detail: 'dedupe failed', finalRows: 0 }
  }
  if (deduped.afterRows > deduped.beforeRows) {
    return { ok: false, detail: 'dedupe grew rows', finalRows: 0 }
  }

  const grouped = engineDispatch({
    op: 'group_by',
    cells: deduped.cells,
    categoryColumn: 'Zone',
    valueColumn: 'Km',
    agg: 'sum',
  })
  if (!grouped.ok || grouped.op !== 'group_by') {
    return { ok: false, detail: 'group_by failed', finalRows: 0 }
  }
  if (grouped.afterRows <= 0 || grouped.afterRows > deduped.afterRows) {
    return { ok: false, detail: 'group_by bounds', finalRows: 0 }
  }

  return { ok: true, detail: `seed=${seed}`, finalRows: deduped.afterRows }
}