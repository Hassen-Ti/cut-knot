const SPACE_RE = /[\s\u00a0\u202f\u2007\u2009]/g
const JUNK_RE = /[€%]/g

/** Several values in one cell: "10\n20", "12€50". Gluing their digits would invent a number. */
const SEVERAL_RE = /[\r\n\t]|\d\s*[€%]\s*\d/

/**
 * `"1 234,5 €"` → 1234.5. Accepts comma or dot decimals;
 * strips €, %, spaces and non-breaking spaces.
 */
export function parseNumber(raw: string): number | null {
  if (SEVERAL_RE.test(raw.trim())) return null
  let s = raw.replace(SPACE_RE, '').replace(JUNK_RE, '').trim()
  if (s === '') return null
  if (/[A-Za-z]/.test(s)) return null

  const lastComma = s.lastIndexOf(',')
  const lastDot = s.lastIndexOf('.')
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) {
      s = s.replace(/\./g, '').replace(',', '.')
    } else {
      s = s.replace(/,/g, '')
    }
  } else if (lastComma >= 0) {
    s = s.replace(',', '.')
  }

  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null
  const n = Number(s)
  return Number.isFinite(n) ? n : null
}

/**
 * Sum whose binary rounding error is compensated. What remains below the precision of the
 * values themselves (0,1 + 0,2 − 0,3 = 5,5e-17) is 0.
 */
export class Total {
  private sum = 0
  private lost = 0
  private size = 0

  add(n: number) {
    const next = this.sum + n
    this.lost += Math.abs(this.sum) >= Math.abs(n) ? this.sum - next + n : n - next + this.sum
    this.sum = next
    this.size += Math.abs(n)
  }

  get value(): number {
    const value = this.sum + this.lost
    return Math.abs(value) <= this.size * Number.EPSILON ? 0 : value
  }
}

export function totalOf(values: number[]): number {
  const total = new Total()
  for (const n of values) total.add(n)
  return total.value
}

const PLAIN_NUMBER = new Intl.NumberFormat('en-US', { useGrouping: false, maximumFractionDigits: 20 })

/**
 * Computed value stored in a cell: 15 significant digits like Excel, decimal comma, never
 * rounded for display. Always readable back by `parseNumber`.
 */
export function numberToCell(value: number): string {
  if (!Number.isFinite(value)) return ''
  // `|| 0` turns -0 into 0.
  return PLAIN_NUMBER.format(Number(value.toPrecision(15)) || 0).replace('.', ',')
}

/** `numberToCell` for a result made from `rates` values written with « % », out of `found`. */
export function mergedToCell(value: number, found: number, rates: number): string {
  // « 10 % » and « 5 % » make « 15 % »: without its sign, a formula would read 15.
  return numberToCell(value) + (found > 0 && rates === found ? ' %' : '')
}

export function isNumericColumn(cells: string[][], col: number): boolean {
  const values: string[] = []
  for (let r = 1; r < cells.length; r += 1) {
    const raw = cells[r]?.[col] ?? ''
    if (raw.trim() !== '') values.push(raw)
  }
  if (values.length === 0) return false
  let ok = 0
  for (const value of values) {
    if (parseNumber(value) !== null) ok += 1
  }
  return ok / values.length >= 0.8
}

/** Tables are replaced, never mutated in place, so each one is scanned at most once. */
const numericColumnsCache = new WeakMap<string[][], string[]>()

export function numericColumnNames(cells: string[][] | undefined): string[] {
  const headers = cells?.[0]
  if (!headers || !cells) return []
  const cached = numericColumnsCache.get(cells)
  if (cached) return cached
  const names = headers.filter((_, i) => isNumericColumn(cells, i))
  numericColumnsCache.set(cells, names)
  return names
}
