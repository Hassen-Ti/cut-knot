/** Columns filled by a formula: they are computed again whenever their table changes. */

import { isFanoutKey, isOverlapColumn, withoutFanoutColumn, type JoinFanout } from '../csv/fanout.ts'
import { compileFormula, type Exact, type Fault } from './evaluate.ts'
import { FormulaError, formulaColumns, parseFormula, type FormulaNode } from './parse.ts'

export type ColumnFormula = {
  column: string
  /** Without the leading « = ». */
  formula: string
  /** Rows without a result, and why; ignored text. Absent when there is nothing to say. */
  note?: string
}

/** Something to say next to any total of a column. */
export type ColumnNote = Pick<ColumnFormula, 'column' | 'note'>

/** Rows a formula left blank are missing from a total: say so next to the number. */
export function notesOn(columns: (string | undefined)[], notes: ColumnNote[]): string[] {
  return notes.filter((n) => n.note && columns.includes(n.column)).map((n) => `« ${n.column} » : ${n.note}`)
}

export type FormulaTable = {
  cells: string[][]
  fanout?: JoinFanout[]
  formulas: ColumnFormula[]
}

const count = (n: number) => n.toLocaleString('fr-FR')

function describe(faults: Map<Fault, number>, notes: string[]): string | undefined {
  const byReason = new Map<string, number>()
  let rows = 0
  for (const [fault, n] of faults) {
    byReason.set(fault.why, (byReason.get(fault.why) ?? 0) + n)
    rows += n
  }
  const reasons = [...byReason].sort((a, b) => b[1] - a[1]).map(([why, n]) => `${why} : ${count(n)}`)
  const blanks =
    rows > 0 ? [`${count(rows)} ${rows === 1 ? 'ligne' : 'lignes'} sans résultat (${reasons.join(', ')})`] : []
  return [...blanks, ...notes].join(' · ') || undefined
}

/**
 * What a formula's total would count, on a table where a join copied some values.
 * `free`: no amount in it (a constant, a rate chosen by a condition). `row`: belongs to its own row.
 * A number: copied by that entry of the fan-out. `mixed`: both added together.
 * `overlap`: subtotals that already share rows, whatever they are combined with.
 */
type Origin = 'free' | 'row' | 'mixed' | 'overlap' | number

/** Added, or one instead of the other. */
function together(a: Origin, b: Origin): Origin {
  if (a === 'free') return b
  if (b === 'free') return a
  if (a === 'overlap' || b === 'overlap') return 'overlap'
  return a === b ? a : 'mixed'
}

/** True when at least one key of this join still appears on several rows. */
function hasCopies(cells: string[][], key: string): boolean {
  const index = (cells[0] ?? []).indexOf(key)
  const seen = new Set<string>()
  for (let r = 1; r < cells.length; r += 1) {
    const value = (cells[r]![index] ?? '').trim()
    if (value === '') continue
    if (seen.has(value)) return true
    seen.add(value)
  }
  return false
}

/** What a product multiplies (`power` above 0) or divides by, under the text of each factor. */
type Factors = Map<string, { node: FormulaNode; power: number }>

/** Says, formula after formula, how later totals must count each filled column. */
function fanoutTracker(cells: string[][], start: JoinFanout[]) {
  let fanout = start
  const copied = start.map((f) => !f.overlap && hasCopies(cells, f.key))
  /** Of the columns already filled. */
  const origins = new Map<string, Origin>()
  const factors = new Map<string, Factors>()
  /** Columns each filled column depends on, conditions included. */
  const readBy = new Map<string, Set<string>>()

  /** Filled by the « Si » tool from a copied column, and not typed over since. */
  const isDecided = (name: string, f: JoinFanout): boolean => {
    if (!f.decides?.includes(name)) return false
    const headers = cells[0] ?? []
    const [keyIdx, index] = [headers.indexOf(f.key), headers.indexOf(name)]
    const answers = new Map<string, string>()
    return cells.slice(1).every((row) => {
      const [key, answer] = [(row[keyIdx] ?? '').trim(), row[index] ?? '']
      if (key === '') return true
      if (!answers.has(key)) answers.set(key, answer)
      return answers.get(key) === answer
    })
  }
  const decidedBy = new Map<string, JoinFanout[]>()
  const deciders = (name: string) => {
    let found = decidedBy.get(name)
    if (!found) decidedBy.set(name, (found = start.filter((f, i) => copied[i] && isDecided(name, f))))
    return found
  }

  /** Two joins on the same key copy alike: the first one stands for both. */
  const entryOf = (name: string) => {
    const entry = start.find((f, i) => copied[i] && f.columns.includes(name))
    return entry ? start.findIndex((f) => !f.overlap && f.key === entry.key) : -1
  }
  /** True when all the rows sharing a value of `key` hold the same value of `name`. */
  const isSetBy = (key: string, name: string, visited = new Set<string>()): boolean => {
    if (name === key) return true
    if (visited.has(name)) return false
    visited.add(name)
    const read = readBy.get(name)
    if (read) return [...read].every((other) => isSetBy(key, other, new Set(visited)))
    return (
      start.some((f) => !f.overlap && f.columns.includes(name) && isSetBy(key, f.key, visited)) ||
      deciders(name).some((f) => isSetBy(key, f.key, visited))
    )
  }

  /** One multiplies the other: quantity × copied price, or × unit margin, belongs to the row. */
  const scaled = (a: Origin, b: Origin): Origin => {
    if (a === 'overlap' || b === 'overlap') return 'overlap'
    if (a === 'row' || b === 'row') return 'row'
    // Cost of a project × rate of its city: the project decides both.
    if (typeof a === 'number' && typeof b === 'number') {
      if (isSetBy(start[a]!.key, start[b]!.key)) return a
      if (isSetBy(start[b]!.key, start[a]!.key)) return b
    }
    return together(a, b)
  }

  /** What cancels out is gone: ([Coût]/[Qté])*[Qté] is [Coût], over one column or two. */
  const factorsOf = (node: FormulaNode): Factors => {
    if (node.kind === 'negate' || node.kind === 'percent') return factorsOf(node.arg)
    const filled = node.kind === 'column' ? factors.get(node.name) : undefined
    if (filled) return filled
    if (node.kind !== 'binary' || (node.op !== '*' && node.op !== '/')) {
      return new Map([[JSON.stringify(node), { node, power: 1 }]])
    }
    const all = new Map(factorsOf(node.left))
    for (const [id, factor] of factorsOf(node.right)) {
      const power = (all.get(id)?.power ?? 0) + (node.op === '*' ? factor.power : -factor.power)
      all.set(id, { node: factor.node, power })
    }
    return all
  }

  /** Conditions are left out: they choose an amount, they are not one. `fill` looks at them. */
  const originOf = (node: FormulaNode): Origin => {
    switch (node.kind) {
      case 'column':
        return (
          origins.get(node.name) ??
          (isOverlapColumn(node.name, start) ? 'overlap' : undefined) ??
          (entryOf(node.name) >= 0 ? entryOf(node.name) : deciders(node.name).length > 0 ? 'free' : 'row')
        )
      case 'min':
      case 'max':
        return node.args.map(originOf).reduce(together)
      case 'if':
        return together(originOf(node.then), originOf(node.otherwise))
      case 'negate':
      case 'percent':
        return originOf(node.arg)
      case 'binary':
        if (node.op === '+' || node.op === '-') return together(originOf(node.left), originOf(node.right))
        if (node.op !== '*' && node.op !== '/') return 'free'
        return [...factorsOf(node).values()]
          .filter((factor) => factor.power !== 0)
          .reduce((origin: Origin, factor) => scaled(origin, originOf(factor.node)), 'free')
      default:
        return 'free'
    }
  }

  /** The copied column to name in the reason, if need be behind another formula. */
  const copiedAmong = (names: Set<string>): string | undefined => {
    const direct = [...names].find((name) => {
      // Subtotals of groups have no copied column to blame.
      const shared = fanout.find((f) => f.overlap && f.columns.includes(name))
      return shared ? shared.from !== undefined : typeof origins.get(name) === 'number' || entryOf(name) >= 0
    })
    if (direct !== undefined) return direct
    for (const name of names) {
      const behind = readBy.has(name) ? copiedAmong(readBy.get(name)!) : undefined
      if (behind !== undefined) return behind
    }
    return undefined
  }

  const fill = (column: string, tree: FormulaNode) => {
    if (start.length === 0) return
    const read = formulaColumns(tree, true)
    const origin = originOf(tree)
    // [Coût] × SI([Zone]="Nord"; 1; 0): one cost, several answers. It is still copied only when
    // the key decides everything it depends on, the key of another join included.
    const isCopy = typeof origin === 'number' && [...read].every((name) => isSetBy(start[origin]!.key, name))
    const result = typeof origin === 'number' && !isCopy ? 'mixed' : origin
    // Only constants: SI([Type]="A"; 1; 0) counts rows, like `=1` and like the « Si » tool.
    readBy.set(column, read)
    origins.set(column, origin)
    factors.set(column, factorsOf(tree))
    if (typeof result === 'number') {
      fanout = fanout.map((f, i) => (i === result ? { ...f, columns: [...f.columns, column] } : f))
    } else if (result === 'mixed' || result === 'overlap') {
      fanout = [...fanout, { key: '', columns: [column], overlap: true, from: copiedAmong(read) }]
    } else if (result === 'free' && read.size > 0) {
      // A category such as SI([Type]="x"; "gros"; "petit"): the « Si » tool may read it next.
      fanout = fanout.map((f) =>
        !f.overlap && [...read].every((name) => isSetBy(f.key, name))
          ? { ...f, decides: [...(f.decides ?? []), column] }
          : f,
      )
    }
  }
  return { fill, result: () => fanout }
}

/** What the formulas of a table found, before it was written in its cells. */
const exactNumbers = new WeakMap<string[][], ReadonlyMap<string, Exact>>()

type Parsed = ColumnFormula & { tree: FormulaNode; reads: Set<string> }

/** Each formula after the ones it reads. Null when they go round in circles. */
function inOrder(formulas: Parsed[]): Parsed[] | null {
  const byColumn = new Map(formulas.map((f) => [f.column, f]))
  const done = new Set<Parsed>()
  const open = new Set<Parsed>()
  const visit = (formula: Parsed): boolean => {
    if (done.has(formula)) return true
    if (open.has(formula)) return false
    open.add(formula)
    for (const name of formula.reads) {
      const other = byColumn.get(name)
      if (other && !visit(other)) return false
    }
    done.add(formula)
    return true
  }
  return formulas.every(visit) ? [...done] : null
}

function compute(table: FormulaTable, formulas: Parsed[], order: Parsed[]) {
  const headers = [...(table.cells[0] ?? [])]
  for (const { column } of formulas) if (!headers.includes(column)) headers.push(column)
  const cells = [headers, ...table.cells.slice(1).map((row) => headers.map((_, i) => row[i] ?? ''))]
  const inherited = formulas.reduce((fanout, f) => withoutFanoutColumn(fanout, f.column), table.fanout ?? [])
  const tracker = fanoutTracker(cells, inherited)

  const notes = new Map<string, string | undefined>()
  const failed = new Map<string, number>()
  const exact = new Map<string, Exact>()
  exactNumbers.set(cells, exact)
  for (const { column, tree } of order) {
    const index = headers.indexOf(column)
    const keep: Exact = { values: new Float64Array(cells.length), slacks: new Float64Array(cells.length) }
    const { run, notes: moreNotes } = compileFormula(tree, cells, exact, keep)
    const faults = new Map<Fault, number>()
    let missing = 0
    for (let r = 1; r < cells.length; r += 1) {
      const row = cells[r]!
      const result = run(row, r)
      if (typeof result === 'string') row[index] = result
      else {
        row[index] = ''
        missing += 1
        faults.set(result, (faults.get(result) ?? 0) + 1)
      }
    }
    exact.set(column, keep)
    failed.set(column, missing)
    notes.set(column, describe(faults, moreNotes()))
    tracker.fill(column, tree)
  }
  return {
    cells,
    fanout: table.fanout && tracker.result(),
    formulas: formulas.map(({ column, formula }): ColumnFormula => {
      const note = notes.get(column)
      return note ? { column, formula, note } : { column, formula }
    }),
    failed,
  }
}

function parse(formula: ColumnFormula, headers: string[]): Parsed {
  const { tree, text } = parseFormula(formula.formula, headers)
  return { column: formula.column, formula: text, tree, reads: formulaColumns(tree) }
}

/** Only a damaged project can hold a formula that no longer reads: its column stays as values. */
function existing(table: FormulaTable): Parsed[] {
  const headers = table.cells[0] ?? []
  return table.formulas.flatMap((f) => {
    try {
      const parsed = parse(f, headers)
      return headers.includes(f.column) && !parsed.reads.has(f.column) ? [parsed] : []
    } catch {
      return []
    }
  })
}

/** The calculated column that needs `column`, if any: it could not be filled again without it. */
export function readerOf(column: string, cells: string[][], formulas: ColumnFormula[] = []): string | undefined {
  return existing({ cells, formulas }).find((f) => f.reads.has(column))?.column
}

/** Fills every formula column again, after the rest of the table changed. */
export function refreshFormulas(table: FormulaTable): FormulaTable {
  if (table.formulas.length === 0) return table
  const parsed = existing(table)
  const order = inOrder(parsed)
  if (!order) return { ...table, formulas: [] }
  const { cells, fanout, formulas } = compute(table, parsed, order)
  return { cells, fanout, formulas }
}

/**
 * Creates or changes the formula of a column. Throws a `FormulaError` written for the user,
 * and then nothing has changed.
 */
export function setFormula(table: FormulaTable, column: string, formula: string): FormulaTable {
  const target = column.trim()
  if (target === '') throw new FormulaError('Donnez un nom à la colonne à remplir')
  const headers = table.cells[0] ?? []
  if (isFanoutKey(target, table.fanout)) {
    throw new FormulaError(`« ${target} » est la clé de la jointure : choisissez une autre colonne`)
  }
  const added = parse({ column: target, formula }, headers)
  if (added.reads.has(target)) {
    throw new FormulaError(`« ${target} » ne peut pas se calculer à partir d'elle-même : donnez un autre nom`)
  }
  const formulas = [...existing(table).filter((f) => f.column !== target), added]
  const order = inOrder(formulas)
  if (!order) {
    throw new FormulaError(`Ces formules tournent en rond : une colonne lue par « ${target} » est déjà calculée avec elle`)
  }
  const { failed, ...result } = compute(table, formulas, order)
  const rows = result.cells.length - 1
  if (rows > 0 && failed.get(target) === rows) {
    throw new FormulaError(`Rien à calculer : ${result.formulas.find((f) => f.column === target)!.note}`)
  }
  return result
}

/** First results of a formula being typed. Throws like `setFormula`, without the whole-table checks. */
export function previewFormula(cells: string[][], formula: string, formulas: ColumnFormula[] = []): string[] {
  const { tree } = parseFormula(formula, cells[0] ?? [])
  // Just opened from a file: the cells only hold what was written.
  if (formulas.length > 0 && !exactNumbers.has(cells)) {
    exactNumbers.set(cells, exactNumbers.get(refreshFormulas({ cells, formulas }).cells) ?? new Map())
  }
  const { run } = compileFormula(tree, cells, exactNumbers.get(cells) ?? new Map())
  return cells.slice(1, 6).map((row, i) => {
    const result = run(row, i + 1)
    return typeof result === 'string' ? result : `(${result.why})`
  })
}
