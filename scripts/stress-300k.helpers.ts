/** Deterministic generators for stress-300k.test.ts — no large files in repo. */
import type { EngineTable } from '../src/engine/types.ts'

export const STRESS_SEED = 0x5f3759df
export const LEFT_ROW_COUNT = 350_000
export const RIGHT_ROW_COUNT = 50_000

export function rowCount(cells: EngineTable): number {
  return Math.max(0, cells.length - 1)
}

export function nearlyEqual(a: number, b: number, eps = 1e-6): boolean {
  if (Number.isNaN(a) || Number.isNaN(b)) return false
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

const ZONES = ['Nord', 'Sud', 'Est', 'Ouest', 'Centre', 'Île-de-France', 'Bretagne']
const REGIONS = ['Région A', 'Région B', 'Île', 'Côte', 'Montagne', 'Plaine']
const TYPES = ['T0', 'T1', 'T2', 'Camion', 'Fourgon']

export function formatFrenchAmount(value: number, withEuro: boolean): string {
  if (value === 0 && withEuro) return '0,00 €'
  const neg = value < 0
  const abs = Math.abs(value)
  const fixed = abs.toFixed(2)
  const [intRaw, dec] = fixed.split('.')
  const intPart = intRaw!.replace(/\B(?=(\d{3})+(?!\d))/g, '\u00a0')
  const core = `${intPart},${dec}`
  const body = withEuro ? `${core} €` : core
  return neg ? `-${body}` : body
}

function escapeCsvField(field: string): string {
  if (field.includes(';') || field.includes('"') || field.includes('\n')) {
    return `"${field.replace(/"/g, '""')}"`
  }
  return field
}

export type StressTablesMeta = {
  leftKeys: Set<string>
  expectedOrphanRightRows: number
  expectedDuplicateRightRows: number
  emptyMontantLeft: number
}

/** Build semicolon CSV texts in memory (French locale). */
export function buildStressCsvPair(seed: number): {
  leftCsv: string
  rightCsv: string
  meta: StressTablesMeta
} {
  const rnd = mulberry32(seed)
  const header = 'ID;Région;Zone;Km;Montant;Type;Notes'
  const leftLines: string[] = [header]
  const leftKeys = new Set<string>()

  for (let i = 0; i < LEFT_ROW_COUNT; i += 1) {
    const id = `TRN${String(i).padStart(7, '0')}`
    leftKeys.add(id)
    const region = REGIONS[i % REGIONS.length]!
    const zone = ZONES[Math.floor(rnd() * ZONES.length)]!
    const kmNum = 10 + (i % 400) + rnd() * 2
    const km = formatFrenchAmount(kmNum, false)
    let montant = ''
    const roll = rnd()
    if (roll < 0.04) {
      montant = ''
    } else if (roll < 0.08) {
      montant = formatFrenchAmount(-(50 + rnd() * 200), true)
    } else {
      montant = formatFrenchAmount(80 + rnd() * 1200, true)
    }
    const type = TYPES[i % TYPES.length]!
    const notes = i % 17 === 0 ? 'À contrôler — été' : ''
    leftLines.push(
      [id, region, zone, km, montant, type, notes].map(escapeCsvField).join(';'),
    )
  }

  const rightLines: string[] = [header]
  let duplicateRightRows = 0
  let orphanRightRows = 0

  for (let j = 0; j < RIGHT_ROW_COUNT; j += 1) {
    const mode = rnd()
    let id: string
    if (mode < 0.1) {
      id = `ORPH${String(j).padStart(6, '0')}`
      orphanRightRows += 1
    } else if (mode < 0.25) {
      const dupBase = Math.floor(rnd() * Math.min(80_000, LEFT_ROW_COUNT))
      id = `TRN${String(dupBase).padStart(7, '0')}`
      duplicateRightRows += 1
    } else {
      const matchIdx = Math.floor(rnd() * LEFT_ROW_COUNT)
      id = `TRN${String(matchIdx).padStart(7, '0')}`
    }

    const region = REGIONS[j % REGIONS.length]!
    const zone = ZONES[Math.floor(rnd() * ZONES.length)]!
    const km = formatFrenchAmount(20 + rnd() * 180, false)
    const montant =
      j % 31 === 0 ? '' : formatFrenchAmount(100 + rnd() * 500, true)
    const type = TYPES[j % TYPES.length]!
    const notes = j % 23 === 0 ? 'Coût révisé' : ''
    rightLines.push(
      [id, region, zone, km, montant, type, notes].map(escapeCsvField).join(';'),
    )
  }

  let emptyMontantLeft = 0
  for (let i = 1; i < leftLines.length; i += 1) {
    const parts = leftLines[i]!.split(';')
    if ((parts[4] ?? '').trim() === '') emptyMontantLeft += 1
  }

  return {
    leftCsv: leftLines.join('\n'),
    rightCsv: rightLines.join('\n'),
    meta: {
      leftKeys,
      expectedOrphanRightRows: orphanRightRows,
      expectedDuplicateRightRows: duplicateRightRows,
      emptyMontantLeft,
    },
  }
}

export function tableFromArrays(header: string[], rows: string[][]): EngineTable {
  return [header.split(';'), ...rows]
}