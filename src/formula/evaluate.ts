/**
 * Computes a formula tree on each row of a table.
 *
 * Blank is not zero: an operation on a blank cell gives a `Fault`, like an operation on text or
 * a division by zero. A fault is shown as a blank cell and always counted, never hidden.
 */

import { numberToCell, parseNumber } from '../csv/numbers.ts'
import { isLongCode, type FormulaNode } from './parse.ts'

/** Why a row has no result. One shared object per cause, so counting them is counting objects. */
export type Fault = { blank: boolean; why: string }

type Value = number | string | boolean | null | Fault

type Node = {
  value: (row: string[]) => Value
  /** Used when this value is blank where one is needed. */
  blank: Fault
  /** Used when this value is text where a number is needed. */
  notNumber: Fault
}

const DIVISION: Fault = { blank: false, why: 'division par zéro' }
const TOO_BIG: Fault = { blank: false, why: 'nombre trop grand' }
const BLANK: Fault = { blank: true, why: 'valeur vide' }
const NOT_NUMBER: Fault = { blank: false, why: "texte au lieu d'un nombre" }

const isFault = (value: Value): value is Fault => typeof value === 'object' && value !== null

const BOOLEAN_TEXT = new Map([
  ['vrai', true],
  ['true', true],
  ['faux', false],
  ['false', false],
])

function readCell(raw: string): Value {
  const text = raw.trim()
  if (text === '') return null
  const number = parseNumber(text)
  if (number !== null) {
    if (isLongCode(text)) return text
    // Like Excel: « 12 % » is 0,12.
    return text.includes('%') ? number / 100 : number
  }
  return (text.length <= 5 ? BOOLEAN_TEXT.get(text.toLowerCase()) : undefined) ?? text
}

/**
 * `slack` is how far rounding may have moved the number: the digits it made up are not written.
 * 8785,51 − 8604,81 is 180,7 and not 180,700000000001.
 */
function write(value: Value, slack = 0): string {
  if (value === null || isFault(value)) return ''
  if (typeof value === 'number') {
    // `slack` is four times the largest possible error, and rounding needs twice that error.
    const decimals = slack > 0 ? Math.floor(-Math.log10(slack / 2)) : -1
    return numberToCell(decimals >= 0 && decimals <= 100 ? Number(value.toFixed(decimals)) : value)
  }
  if (typeof value === 'boolean') return value ? 'VRAI' : 'FAUX'
  return value
}

/** Case does not count, accents do — as in Excel. */
const fold = (text: string) =>
  isLongCode(text) ? text.replace(/\s/g, '') : text.trim().normalize('NFC').toLowerCase()

/** Rounding a single operation can cause, relative to its size, with a margin of four. */
const ROUNDING = Number.EPSILON * 4

/** A result, and how far rounding may have moved it given how far it had moved `a` and `b`. */
type Rounded = [result: number, slack: number]
type Operation = (a: number, b: number, slackA: number, slackB: number) => Rounded | Fault

const areExact = (a: number, b: number, result: number) =>
  Number.isSafeInteger(a) && Number.isSafeInteger(b) && Number.isSafeInteger(result)

/** What is left below the precision of everything added so far is 0: 14544,45 − 13786,21 − 758,24. */
const add = (a: number, b: number, slackA: number, slackB: number): Rounded => {
  const sum = a + b
  // Two amounts read from cells that cancel out are the same amount: nothing was rounded.
  if (sum === 0 && slackA === 0 && slackB === 0) return [0, 0]
  const rounding = areExact(a, b, sum) ? 0 : (Math.abs(a) + Math.abs(b)) * ROUNDING
  // Tight enough for two amounts of 15 digits that only differ by the last one.
  const isNothing = Math.abs(sum) <= (slackA + slackB) / 2 + rounding / 4
  return [isNothing ? 0 : sum, slackA + slackB + rounding]
}

/** Two numbers are equal when their difference is 0: 0,1 + 0,2 and 0,3 are. */
const sameNumber = (a: number, b: number, slackA: number, slackB: number) => add(a, -b, slackA, slackB)[0] === 0

const multiply: Operation = (a, b, slackA, slackB) => {
  const product = a * b
  const slack = Math.abs(a) * slackB + Math.abs(b) * slackA
  return [product, slack + (areExact(a, b, product) ? 0 : Math.abs(product) * ROUNDING)]
}

const divide: Operation = (a, b, slackA, slackB) => {
  if (b === 0) return DIVISION
  const quotient = a / b
  return [quotient, (slackA + Math.abs(quotient) * slackB) / Math.abs(b) + Math.abs(quotient) * ROUNDING]
}

/** `value` is what `node` just gave. */
function toNumber(node: Node, value: Value): number | Fault {
  if (typeof value === 'number') return value
  if (value === null) return node.blank
  if (typeof value === 'boolean') return value ? 1 : 0
  return isFault(value) ? value : node.notNumber
}

const numberOf = (node: Node, row: string[]) => toNumber(node, node.value(row))

function conditionOf(node: Node, row: string[]): boolean | Fault {
  const value = node.value(row)
  if (typeof value === 'boolean') return value
  const number = toNumber(node, value)
  return isFault(number) ? number : number !== 0
}

/**
 * Numbers a formula found, by table row, before they were written with 15 digits: a formula that
 * reads them must find what the same calculation in one formula would. NaN: read the cell.
 */
export type Exact = { values: Float64Array; slacks: Float64Array }

export type Compiled = {
  /** What to write in the cell of this row, or why there is nothing to write. */
  run: (row: string[], index: number) => string | Fault
  /** What the user must know besides the faults. Complete once every row has run. */
  notes: () => string[]
}

/**
 * `cells` is only read when a formula needs a whole column (`MIN([Km])`). `known` holds the columns
 * already filled by a formula; with `keep`, `run` also fills in this one.
 */
export function compileFormula(
  tree: FormulaNode,
  cells: string[][],
  known: ReadonlyMap<string, Exact>,
  keep?: Exact,
): Compiled {
  const headers = cells[0] ?? []
  const percents = new Set<string>()
  const ignored = new Map<string, number>()

  /**
   * How the value just given was written, or null when it was computed: a code « 007 » or an
   * amount « 1 234,50 € » passed along stays as is. Every `value` sets it last.
   */
  let written: string | null = null
  /** How far rounding may have moved the value just given. Set by every `value` too. */
  let slack = 0
  /** Row being calculated, header included. */
  let current = 0

  /** `value` leaves the right `slack` behind it. */
  const computed = (value: (row: string[]) => Value): Node => ({
    value: (row) => {
      const result = value(row)
      written = null
      return result
    },
    blank: BLANK,
    notNumber: NOT_NUMBER,
  })
  const exact = (value: (row: string[]) => Value): Node =>
    computed((row) => {
      const result = value(row)
      slack = 0
      return result
    })

  const arithmetic = (left: Node, right: Node, apply: Operation) =>
    computed((row) => {
      const a = numberOf(left, row)
      if (isFault(a)) return a
      const slackA = slack
      const b = numberOf(right, row)
      if (isFault(b)) return b
      const result = apply(a, b, slackA, slack)
      if (!Array.isArray(result)) return result
      slack = result[1]
      return Number.isFinite(result[0]) ? result[0] : TOO_BIG
    })

  const areEqual = (left: Node, right: Node, row: string[]): boolean | Fault => {
    let a = left.value(row)
    const aText = written
    const aSlack = slack
    let b = right.value(row)
    const bText = written
    const bSlack = slack
    if (isFault(a) && a.blank) a = null
    if (isFault(b) && b.blank) b = null
    if (isFault(a)) return a
    if (isFault(b)) return b
    if (a === null || b === null) return a === b
    if (typeof a === 'number' && typeof b === 'number') return sameNumber(a, b, aSlack, bSlack)
    // « 007 » is not "7": beside a text, a number is compared as it is written.
    if (typeof a === 'string' || typeof b === 'string') {
      return fold(aText ?? write(a, aSlack)) === fold(bText ?? write(b, bSlack))
    }
    return a === b
  }

  const read = (name: string, index: number, row: string[], exactly: Exact | undefined, r: number): Value => {
    const number = exactly?.values[r]
    if (number !== undefined && !Number.isNaN(number)) {
      slack = exactly!.slacks[r]!
      return number
    }
    slack = 0
    const raw = row[index] ?? ''
    const value = readCell(raw)
    if (typeof value === 'number' && raw.includes('%')) percents.add(name)
    return value
  }

  const columnExtreme = (name: string, better: (a: number, b: number) => boolean): Node => {
    const index = headers.indexOf(name)
    const none: Fault = { blank: true, why: `aucun nombre dans « ${name} »` }
    const exactly = known.get(name)
    let found: number | Fault | undefined
    let foundSlack = 0
    return computed(() => {
      if (found !== undefined) {
        slack = foundSlack
        return found
      }
      let result: number | null = null
      let texts = 0
      for (let r = 1; r < cells.length; r += 1) {
        const value = read(name, index, cells[r]!, exactly, r)
        if (typeof value !== 'number') {
          if (value !== null) texts += 1
        } else if (result === null || better(value, result)) {
          result = value
          foundSlack = slack
        }
      }
      if (texts > 0) ignored.set(name, texts)
      slack = foundSlack
      found = result ?? none
      return found
    })
  }

  const compile = (node: FormulaNode): Node => {
    switch (node.kind) {
      case 'number': {
        const { value } = node
        return exact(() => (Number.isFinite(value) ? value : TOO_BIG))
      }
      case 'boolean': {
        const { value } = node
        return exact(() => value)
      }
      case 'text': {
        const value = node.value === '' ? null : node.value
        return {
          value: () => {
            written = node.value
            slack = 0
            return value
          },
          blank: BLANK,
          notNumber: NOT_NUMBER,
        }
      }
      case 'column': {
        const { name } = node
        const index = headers.indexOf(name)
        const exactly = known.get(name)
        return {
          value: (row) => {
            written = (row[index] ?? '').trim()
            return read(name, index, row, exactly, current)
          },
          blank: { blank: true, why: `« ${name} » vide` },
          notNumber: { blank: false, why: `texte dans « ${name} »` },
        }
      }
      case 'columnMin':
        return columnExtreme(node.name, (a, b) => a < b)
      case 'columnMax':
        return columnExtreme(node.name, (a, b) => a > b)
      case 'negate': {
        const arg = compile(node.arg)
        return computed((row) => {
          const value = numberOf(arg, row)
          return isFault(value) ? value : -value
        })
      }
      case 'percent': {
        return arithmetic(compile(node.arg), exact(() => 100), divide)
      }
      case 'not': {
        const arg = compile(node.arg)
        return exact((row) => {
          const value = conditionOf(arg, row)
          return isFault(value) ? value : !value
        })
      }
      case 'and':
      case 'or': {
        // One value can settle it whatever the others are: ET([Km]>0; [Montant]/[Km]>2).
        const args = node.args.map(compile)
        const settles = node.kind === 'or'
        return exact((row) => {
          let fault: Fault | null = null
          for (const arg of args) {
            const value = conditionOf(arg, row)
            if (value === settles) return settles
            if (isFault(value)) fault ??= value
          }
          return fault ?? !settles
        })
      }
      case 'if': {
        const test = compile(node.test)
        const then = compile(node.then)
        const otherwise = compile(node.otherwise)
        return {
          value: (row) => {
            const met = conditionOf(test, row)
            return isFault(met) ? met : (met ? then : otherwise).value(row)
          },
          blank: BLANK,
          notNumber: NOT_NUMBER,
        }
      }
      case 'min':
      case 'max': {
        const args = node.args.map(compile)
        const smallest = node.kind === 'min'
        return computed((row) => {
          let result: number | null = null
          let resultSlack = 0
          for (const arg of args) {
            // Blank cells do not take part, as in Excel; a computation that failed does count.
            const given = arg.value(row)
            if (given === null) continue
            const value = toNumber(arg, given)
            if (isFault(value)) return value
            if (result === null || (smallest ? value < result : value > result)) {
              result = value
              resultSlack = slack
            }
          }
          slack = resultSlack
          return result ?? BLANK
        })
      }
      case 'binary': {
        const left = compile(node.left)
        const right = compile(node.right)
        switch (node.op) {
          case '+':
            return arithmetic(left, right, add)
          case '-':
            return arithmetic(left, right, (a, b, slackA, slackB) => add(a, -b, slackA, slackB))
          case '*':
            return arithmetic(left, right, multiply)
          case '/':
            return arithmetic(left, right, divide)
          case '=':
            return exact((row) => areEqual(left, right, row))
          case '<>':
            return exact((row) => {
              const equal = areEqual(left, right, row)
              return isFault(equal) ? equal : !equal
            })
          default: {
            const { op } = node
            return exact((row) => {
              const a = numberOf(left, row)
              if (isFault(a)) return a
              const slackA = slack
              const b = numberOf(right, row)
              if (isFault(b)) return b
              const same = sameNumber(a, b, slackA, slack)
              if (op === '<=' || op === '>=') return same || (op === '<=' ? a < b : a > b)
              return !same && (op === '<' ? a < b : a > b)
            })
          }
        }
      }
    }
  }

  const root = compile(tree)
  return {
    run: (row, index) => {
      current = index
      const value = root.value(row)
      if (keep) {
        keep.values[index] = typeof value === 'number' ? value : NaN
        keep.slacks[index] = slack
      }
      if (isFault(value)) return value
      // « 12 % » is written 0,12: one column must not mix two ways to write a rate.
      const asIs = written !== null && !(typeof value === 'number' && written.includes('%'))
      return asIs ? written! : write(value, slack)
    },
    notes: () => [
      ...[...ignored].map(([name, n]) => `${n} ${n === 1 ? 'texte ignoré' : 'textes ignorés'} dans « ${name} »`),
      ...[...percents].map((name) => `« ${name} » : 12 % compte pour 0,12`),
    ],
  }
}
