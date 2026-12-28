import { isOverlapColumn, onceCounter, type JoinFanout } from './fanout.ts'
import { isNumericColumn, mergedToCell, parseNumber, Total } from './numbers.ts'
import { isGeneratedHeader, uniqueHeaders } from './parse.ts'

export type JoinKey = {
  leftKey: string
  rightKey: string
}

export function normalizeHeader(value: string): string {
  return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().trim()
}

/** Join-key VALUES: trim only. Case and accents stay significant. */
export function joinKeyValue(value: string): string {
  return value.trim()
}

/**
 * First named header identical in both files (case- and accent-insensitive).
 * If none, first header matching `/id/i` in each file.
 */
export function findJoinKey(leftHeaders: string[], rightHeaders: string[]): JoinKey | null {
  const rightByNorm = new Map<string, string>()
  for (const header of rightHeaders) {
    const norm = normalizeHeader(header)
    if (!rightByNorm.has(norm)) rightByNorm.set(norm, header)
  }
  for (const header of leftHeaders) {
    const norm = normalizeHeader(header)
    const match = norm === '' || isGeneratedHeader(header) ? undefined : rightByNorm.get(norm)
    if (match !== undefined) return { leftKey: header, rightKey: match }
  }

  const leftId = leftHeaders.find((header) => /id/i.test(header))
  const rightId = rightHeaders.find((header) => /id/i.test(header))
  if (leftId && rightId) return { leftKey: leftId, rightKey: rightId }
  return null
}

export type LeftJoinResult = {
  cells: string[][]
  key: JoinKey | null
  /** Right-side rows that shared a key with at least one other row. */
  aggregatedRightRows: number
  /** Text found among the numbers added together, so left out of their sum. */
  ignoredValues: number
  /** Numbers taken for codes, so written once although several rows held them. */
  mergedCodes: number
  /** Right-side rows that had no match in the left table. */
  orphanRightRows: number
  /** Left rows (blank keys included) that found nothing on the right. */
  unmatchedLeftRows: number
  /** Left rows that received a copy of a right row already matched by an earlier row. */
  repeatedLeftRows: number
  /** Columns whose values repeat, for aggregations. Includes the left table's own fan-out. */
  fanout?: JoinFanout[]
}

/**
 * « 2A », « REF-12 », « 75 bis »: a column holding one is made of codes, even where a code looks
 * like a number. Strict on purpose: « 1200EUR », « 100K » or « lot 3 » are found among amounts.
 */
const CODE_RE =
  /^\s*(?:(?!(?:EUR|USD|GBP|CHF)[^\p{L}])\S*\p{L}[-_./]?\d\S*|\d{1,6}-?[A-F]|\d{1,6} ?(?:bis|ter))\s*$/iu

/**
 * Repeated text and codes are written once. Repeated numbers are all kept: 10 and 10 are two
 * amounts.
 */
function mergeNonNumeric(values: string[], codes: boolean): { cell: string; merged: number } {
  let merged = 0
  const distinct: string[] = []
  const seen = new Set<string>()
  for (const raw of values) {
    const trimmed = raw.trim()
    if (trimmed === '') continue
    if (seen.has(trimmed)) {
      const number = parseNumber(trimmed) !== null
      if (number && codes) merged += 1
      if (!number || codes) continue
    }
    seen.add(trimmed)
    distinct.push(raw)
  }
  if (distinct.length <= 1) return { cell: distinct[0] ?? '', merged }
  return { cell: distinct.map((value) => value.trim()).join(' | '), merged }
}

function mergeNumeric(values: string[]): { cell: string; ignored: number } {
  const total = new Total()
  let found = 0
  let rates = 0
  let ignored = 0
  for (const raw of values) {
    if (raw.trim() === '') continue
    const n = parseNumber(raw)
    if (n === null) {
      ignored += 1
      continue
    }
    total.add(n)
    found += 1
    if (raw.includes('%')) rates += 1
  }
  return { cell: found === 0 ? '' : mergedToCell(total.value, found, rates), ignored }
}

/** True when a value copied for one `copyKey` ends up under several join keys. */
function isShared(right: string[][], keyIdx: number, copyKey: string): boolean {
  const copyIdx = right[0]!.indexOf(copyKey)
  const joinedTo = new Map<string, string>()
  for (const row of right.slice(1)) {
    const copy = (row[copyIdx] ?? '').trim()
    const key = joinKeyValue(row[keyIdx] ?? '')
    if (copy === '' || key === '') continue
    if ((joinedTo.get(copy) ?? key) !== key) return true
    joinedTo.set(copy, key)
  }
  return false
}

/**
 * One right row per join key. Numeric extras SUM; other extras stay or join with ` | `. A value
 * the right table already holds as copies (`fanout`) is added once; one that cannot be added is
 * left blank.
 */
export function aggregateRightByKey(right: string[][], keyIdx: number, fanout?: JoinFanout[]): {
  rows: string[][]
  aggregatedRightRows: number
  ignoredValues: number
  mergedCodes: number
} {
  const headers = right[0] ?? []
  if (headers.length === 0) return { rows: right, aggregatedRightRows: 0, ignoredValues: 0, mergedCodes: 0 }

  const numeric = headers.map((_, index) => index !== keyIdx && isNumericColumn(right, index))
  const codes = headers.map(
    (_, index) =>
      !numeric[index] &&
      right.slice(1).some((row) => CODE_RE.test(row[index] ?? '') && parseNumber(row[index] ?? '') === null),
  )
  const once = headers.map((h) => onceCounter(headers, h, fanout))
  const groups = new Map<string, string[][]>()
  const order: string[] = []
  for (const row of right.slice(1)) {
    const key = joinKeyValue(row[keyIdx] ?? '')
    const group = groups.get(key)
    if (group) {
      group.push(row)
    } else {
      groups.set(key, [row])
      order.push(key)
    }
  }

  let aggregatedRightRows = 0
  let ignoredValues = 0
  let mergedCodes = 0
  const rows: string[][] = [headers]
  for (const key of order) {
    // Blank keys never join: nothing to add together.
    if (key === '') continue
    const group = groups.get(key) ?? []
    if (group.length > 1) aggregatedRightRows += group.length
    if (group.length === 1) {
      rows.push(headers.map((_, index) => group[0]?.[index] ?? ''))
      continue
    }
    rows.push(
      headers.map((_, index) => {
        if (index === keyIdx) return group[0]?.[index] ?? key
        if (isOverlapColumn(headers[index], fanout)) return ''
        const counted = numeric[index] ? group.filter((row) => once[index]!(row, key)) : group
        const values = counted.map((row) => row[index] ?? '')
        if (!numeric[index]) {
          const text = mergeNonNumeric(values, codes[index]!)
          mergedCodes += text.merged
          return text.cell
        }
        const sum = mergeNumeric(values)
        ignoredValues += sum.ignored
        return sum.cell
      }),
    )
  }
  return { rows, aggregatedRightRows, ignoredValues, mergedCodes }
}

export function joinAggregateLog(sourceName: string, aggregatedRightRows: number): string | undefined {
  if (aggregatedRightRows <= 0) return undefined
  const noun = aggregatedRightRows === 1 ? 'doublon agrégé' : 'doublons agrégés'
  return `Join with ${sourceName}: ${aggregatedRightRows} ${noun}`
}

export function joinOrphanLog(sourceName: string, orphanRightRows: number): string | undefined {
  if (orphanRightRows <= 0) return undefined
  const noun = orphanRightRows === 1 ? 'ligne sans correspondance' : 'lignes sans correspondance'
  return `Join with ${sourceName}: ${orphanRightRows} ${noun}`
}

export function joinFanoutLog(
  sourceName: string,
  key: JoinKey | null,
  repeatedLeftRows: number,
): string | undefined {
  if (!key || repeatedLeftRows <= 0) return undefined
  const noun = repeatedLeftRows === 1 ? 'ligne reçoit une copie' : 'lignes reçoivent une copie'
  return `Join with ${sourceName}: clé « ${key.leftKey} » répétée, ${repeatedLeftRows} ${noun}, comptée une seule fois dans les calculs`
}

/**
 * Left-join on the shared key. Right-side duplicate keys are aggregated first
 * so Golden keeps exactly one row per left row.
 * 
 * Blank keys NEVER join, even if both sides have blank keys.
 */
export function leftJoin(
  left: string[][],
  right: string[][],
  leftFanout?: JoinFanout[],
  rightFanout?: JoinFanout[],
): LeftJoinResult {
  const unjoined: LeftJoinResult = {
    cells: left,
    key: null,
    aggregatedRightRows: 0,
    ignoredValues: 0,
    mergedCodes: 0,
    orphanRightRows: 0,
    unmatchedLeftRows: 0,
    repeatedLeftRows: 0,
    fanout: leftFanout,
  }
  if (left.length === 0) return unjoined
  const leftHeaders = left[0] ?? []
  const rightHeaders = right[0] ?? []
  const key = findJoinKey(leftHeaders, rightHeaders)
  if (!key) return unjoined

  const leftKeyIdx = leftHeaders.indexOf(key.leftKey)
  const rightKeyIdx = rightHeaders.indexOf(key.rightKey)
  if (leftKeyIdx < 0 || rightKeyIdx < 0) {
    return unjoined
  }

  const { rows: rightRows, ...merges } = aggregateRightByKey(right, rightKeyIdx, rightFanout)
  const extraIndices = rightHeaders.map((_, index) => index).filter((index) => index !== rightKeyIdx)
  const extraHeaders = uniqueHeaders(
    extraIndices.map((index) => rightHeaders[index]!),
    leftHeaders,
  )

  const outHeaders = [...leftHeaders, ...extraHeaders]
  const rightIndex = new Map<string, string[]>()
  for (const row of rightRows.slice(1)) {
    rightIndex.set(joinKeyValue(row[rightKeyIdx] ?? ''), row)
  }

  const leftKeys = new Set<string>()
  for (const row of left.slice(1)) {
    const raw = joinKeyValue(row[leftKeyIdx] ?? '')
    if (raw !== '') leftKeys.add(raw)
  }

  let orphanRightRows = 0
  for (const row of right.slice(1)) {
    const raw = joinKeyValue(row[rightKeyIdx] ?? '')
    if (!leftKeys.has(raw)) orphanRightRows++
  }

  let repeatedLeftRows = 0
  let unmatchedLeftRows = 0
  const matchedKeys = new Set<string>()
  const out: string[][] = [outHeaders]
  for (const row of left.slice(1)) {
    const keyVal = joinKeyValue(row[leftKeyIdx] ?? '')
    const match = keyVal === '' ? undefined : rightIndex.get(keyVal)
    if (match) {
      if (matchedKeys.has(keyVal)) repeatedLeftRows++
      matchedKeys.add(keyVal)
    } else {
      unmatchedLeftRows++
    }
    const extra = extraIndices.map((index) => match?.[index] ?? '')
    const padded = leftHeaders.map((_, i) => row[i] ?? '')
    out.push([...padded, ...extra])
  }

  // The right table may hold amounts that no total can add up, here either.
  const notAdditive = (rightFanout ?? [])
    .filter((f) => f.overlap || isShared(right, rightKeyIdx, f.key))
    .map((f): JoinFanout => ({
      key: '',
      columns: extraHeaders.filter((_, i) => f.columns.includes(rightHeaders[extraIndices[i]!]!)),
      overlap: true,
      from: f.from,
    }))
    .filter((f) => f.columns.length > 0)
  const copied = extraHeaders.filter((h) => !isOverlapColumn(h, notAdditive))
  const added = [
    ...(repeatedLeftRows > 0 && copied.length > 0 ? [{ key: key.leftKey, columns: copied }] : []),
    ...notAdditive,
  ]
  const fanout = added.length > 0 ? [...(leftFanout ?? []), ...added] : leftFanout
  return {
    cells: out,
    key,
    ...merges,
    orphanRightRows,
    unmatchedLeftRows,
    repeatedLeftRows,
    fanout,
  }
}
