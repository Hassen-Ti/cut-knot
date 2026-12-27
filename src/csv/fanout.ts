/**
 * Join fan-out: when a key repeats on the left, the matching right row is copied onto
 * every one of those rows. The copies stay visible in the table, but aggregations must
 * count each right row once — otherwise a cost of 100 on two lines sums to 200.
 */
export type JoinFanout = {
  /** Header (left side) of the join key. */
  key: string
  /** Headers of the columns brought in by the join. */
  columns: string[]
}

/**
 * Returns a predicate: true when this row's value in `column` still has to be counted,
 * false when it is a copy already counted for the same key within `scope`.
 * Keyed on the join key rather than row numbers, so it survives filters and sorts.
 */
export function onceCounter(
  headers: string[],
  column: string | undefined,
  fanout: JoinFanout[] | undefined,
): (row: string[], scope?: string) => boolean {
  const source = fanout?.find(
    (entry) => column !== undefined && entry.columns.includes(column) && headers.includes(entry.key),
  )
  if (!source) return () => true
  const keyIdx = headers.indexOf(source.key)
  const seen = new Set<string>()
  return (row, scope = '') => {
    const key = (row[keyIdx] ?? '').trim()
    if (key === '') return true
    const id = JSON.stringify([scope, key])
    if (seen.has(id)) return false
    seen.add(id)
    return true
  }
}
