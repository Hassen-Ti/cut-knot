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
  /**
   * True when `columns` hold subtotals of groups that share a joined row (cost of A counted
   * in both « Nord » and « Sud »): each row is right, adding them up is not.
   */
  overlap?: true
  /** Columns filled by a condition on one of `columns`: every copy got the same answer. */
  decides?: string[]
  /** Formula column that adds a copied amount to amounts of its own row: the copied column. */
  from?: string
}

/** True when the rows of `column` are subtotals that must not be added together. */
export function isOverlapColumn(column: string | undefined, fanout: JoinFanout[] | undefined): boolean {
  return column !== undefined && Boolean(fanout?.some((f) => f.overlap && f.columns.includes(column)))
}

export function overlapReason(column: string, fanout: JoinFanout[] | undefined): string {
  const from = fanout?.find((f) => f.overlap && f.from && f.columns.includes(column))?.from
  if (from) return `« ${column} » contient « ${from} », recopié par la jointure : un total le compterait plusieurs fois`
  return `« ${column} » : ces groupes ne s'additionnent pas`
}

export const OVERLAP_NOTE = "ces groupes ne s'additionnent pas (une même ligne compte dans plusieurs)"

/** A column rewritten by the user is no longer a copy: every row counts again. */
export function withoutFanoutColumn(fanout: JoinFanout[] | undefined, column: string): JoinFanout[] {
  return (fanout ?? [])
    .map((f) => ({
      ...f,
      columns: f.columns.filter((c) => c !== column),
      ...(f.decides && { decides: f.decides.filter((c) => c !== column) }),
    }))
    .filter((f) => f.columns.length > 0)
}

/** `column` was just rewritten by a condition on `by`. */
export function withDecidedColumn(fanout: JoinFanout[] | undefined, column: string, by: string): JoinFanout[] {
  return withoutFanoutColumn(fanout, column).map((f) =>
    !f.overlap && (f.key === by || f.columns.includes(by) || f.decides?.includes(by))
      ? { ...f, decides: [...(f.decides ?? []), column] }
      : f,
  )
}

/** The join key tells copies apart, so it cannot be rewritten while copies exist. */
export function isFanoutKey(column: string, fanout: JoinFanout[] | undefined): boolean {
  return Boolean(fanout?.some((f) => !f.overlap && f.key === column))
}

/** Why a cell cannot be typed over, or null when it can. `row` is 0-based, header excluded. */
export function lockedCellReason(
  cells: string[][],
  row: number,
  column: string,
  fanout: JoinFanout[] | undefined,
): string | null {
  if (isFanoutKey(column, fanout)) {
    return `« ${column} » est la clé de la jointure : modifiez-la dans la source`
  }
  const source = fanout?.find((f) => !f.overlap && f.columns.includes(column))
  if (!source) return null
  const keyIdx = (cells[0] ?? []).indexOf(source.key)
  const key = (cells[row + 1]?.[keyIdx] ?? '').trim()
  if (keyIdx < 0 || key === '') return null
  let copies = 0
  for (let i = 1; i < cells.length; i += 1) {
    if ((cells[i]![keyIdx] ?? '').trim() === key) copies += 1
  }
  return copies > 1
    ? `Valeur recopiée sur ${copies} lignes par la jointure : modifiez-la dans la source`
    : null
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
    (entry) =>
      !entry.overlap &&
      column !== undefined &&
      entry.columns.includes(column) &&
      headers.includes(entry.key),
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
