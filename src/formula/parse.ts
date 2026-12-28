/**
 * Reads a formula such as `=SI([Km]>100; [Montant]/[Km]; "")` into a tree. Nothing typed is
 * ever run as code: only what is listed here exists. The tree does not say how it is computed.
 */

import { normalizeHeader } from '../csv/join.ts'

export type BinaryOp = '+' | '-' | '*' | '/' | '=' | '<>' | '<' | '>' | '<=' | '>='

export type FormulaNode =
  | { kind: 'number'; value: number }
  | { kind: 'text'; value: string }
  | { kind: 'boolean'; value: boolean }
  | { kind: 'column'; name: string }
  | { kind: 'negate' | 'percent' | 'not'; arg: FormulaNode }
  | { kind: 'binary'; op: BinaryOp; left: FormulaNode; right: FormulaNode }
  | { kind: 'if'; test: FormulaNode; then: FormulaNode; otherwise: FormulaNode }
  /** `min` / `max`: smallest / largest of several values of the same row. */
  | { kind: 'and' | 'or' | 'min' | 'max'; args: FormulaNode[] }
  /** Smallest / largest value of a whole column. */
  | { kind: 'columnMin' | 'columnMax'; name: string }

/** A message for the user: the formula cannot be used as typed. */
export class FormulaError extends Error {}

type SymbolValue = BinaryOp | '%' | '(' | ')' | ';'
type Lexeme =
  | { type: 'number'; value: number; typed: string }
  | { type: 'text' | 'column' | 'word'; value: string }
  | { type: 'symbol'; value: SymbolValue }
/** Where the token stands in the text: `start` included, `end` excluded. */
type Token = Lexeme & { start: number; end: number }

type FunctionName = 'SI' | 'ET' | 'OU' | 'NON' | 'MIN' | 'MAX'

/** Maps, not objects: a word like « constructor » must not be found by accident. */
const FUNCTIONS = new Map<string, FunctionName>([
  ['SI', 'SI'],
  ['IF', 'SI'],
  ['ET', 'ET'],
  ['AND', 'ET'],
  ['OU', 'OU'],
  ['OR', 'OU'],
  ['NON', 'NON'],
  ['NOT', 'NON'],
  ['MIN', 'MIN'],
  ['MAX', 'MAX'],
])

const BOOLEANS = new Map([
  ['VRAI', true],
  ['TRUE', true],
  ['FAUX', false],
  ['FALSE', false],
])

const SYMBOLS = new Map<string, SymbolValue>([
  ['<>', '<>'],
  ['!=', '<>'],
  ['≠', '<>'],
  ['<=', '<='],
  ['≤', '<='],
  ['>=', '>='],
  ['≥', '>='],
  ['<', '<'],
  ['>', '>'],
  ['=', '='],
  ['+', '+'],
  ['-', '-'],
  ['−', '-'],
  ['*', '*'],
  ['×', '*'],
  ['/', '/'],
  ['÷', '/'],
  ['%', '%'],
  ['(', '('],
  [')', ')'],
  [';', ';'],
])

const COMPARISONS = ['=', '<>', '<', '>', '<=', '>=']

/** `1 234,5`, `1234.5`, `.5` — a comma is a decimal sign only between two digits. */
const NUMBER_RE = /^(?:(?:\d{1,3}(?:[ \u00a0\u202f]\d{3})+(?!\d)|\d+)(?:[.,]\d+)?|\.\d+)/
const WORD_RE = /^[\p{L}_][\p{L}\p{N}_]*/u
const MAX_LENGTH = 2000
const MAX_DEPTH = 60
const TOO_LONG = 'Formule trop longue : répartissez-la sur plusieurs colonnes'

/** Longer whole numbers are codes: read as numbers, two different ones could look equal. */
export const isLongCode = (text: string) => text.length >= 16 && /^\d{16,}$/.test(text.replace(/\s/g, ''))

/** Text up to its closing mark; a doubled mark stands for the mark itself. Null when unclosed. */
function readUntil(source: string, from: number, isEnd: (char: string) => boolean): [string, number] | null {
  let text = ''
  for (let i = from; i < source.length; i += 1) {
    const char = source[i]!
    if (!isEnd(char)) text += char
    else if (source[i + 1] === char) {
      text += char
      i += 1
    } else return [text, i + 1]
  }
  return null
}

/** A column named here without its brackets: « Prix HT * 2 », « N° + 1 ». `at`: what was not understood. */
function missingBrackets(source: string, starts: number[], at: number, headers: string[]): FormulaError | null {
  // « Nord » does not name a column « N ».
  const endsWord = (end: number) => !/[\p{L}\p{N}_]{2}/u.test(source.slice(end - 1, end + 1))
  const meant = headers
    .filter((h) =>
      starts.some((s) => {
        const end = s + h.length
        return at < end && endsWord(end) && foldName(source.slice(s, end)) === foldName(h)
      }),
    )
    .sort((a, b) => b.length - a.length)[0]
  return meant ? new FormulaError(`Ce nom de colonne s'écrit entre crochets : ${columnToken(meant)}`) : null
}

function tokenize(source: string, headers: string[]): Token[] {
  const tokens: Token[] = []
  let i = 0
  const push = (lexeme: Lexeme, end: number) => {
    tokens.push({ ...lexeme, start: i, end })
    i = end
  }
  while (i < source.length) {
    const char = source[i]!
    if (/\s/.test(char)) {
      i += 1
      continue
    }
    if (char === '[') {
      const read = readUntil(source, i + 1, (c) => c === ']')
      if (!read) throw new FormulaError(`Il manque « ] » après « ${source.slice(i + 1).trim()} »`)
      push({ type: 'column', value: read[0] }, read[1])
      continue
    }
    // Curly quotes come with text pasted from Word or a phone.
    if (char === '"' || char === '“' || char === '”') {
      const read = readUntil(source, i + 1, (c) => c === '"' || (char !== '"' && (c === '“' || c === '”')))
      if (!read) throw new FormulaError(`Il manque un guillemet après « ${source.slice(i + 1).trim()} »`)
      push({ type: 'text', value: read[0] }, read[1])
      continue
    }
    const rest = source.slice(i)
    const number = rest.match(NUMBER_RE)?.[0]
    if (number) {
      const value = Number(number.replace(/[ \u00a0\u202f]/g, '').replace(',', '.'))
      push({ type: 'number', value, typed: number }, i + number.length)
      continue
    }
    const word = rest.match(WORD_RE)?.[0]
    if (word) {
      push({ type: 'word', value: word }, i + word.length)
      continue
    }
    const typed = SYMBOLS.has(rest.slice(0, 2)) ? rest.slice(0, 2) : char
    const symbol = SYMBOLS.get(typed)
    if (symbol === undefined) {
      if (char === ',') throw new FormulaError('Séparez les valeurs par un point-virgule « ; »')
      throw (
        missingBrackets(source, [...tokens.map((t) => t.start), i], i, headers) ??
        new FormulaError(`« ${char} » n'est pas compris dans une formule`)
      )
    }
    push({ type: 'symbol', value: symbol }, i + typed.length)
  }
  return tokens
}

/** Excel headers may hold line breaks, which the one-line formula field cannot: they show as « ↵ ». */
const onOneLine = (name: string) => name.replace(/\r\n?|\n/g, '↵')

/** Without case, accents, or the kind of spaces used. */
const foldName = (name: string) => normalizeHeader(onOneLine(name).replace(/[\s↵]+/g, ' '))

/** Header meant by a typed name: the exact one, or the only one that differs by case, accents or spaces. */
function findColumn(typed: string, headers: string[]): string | null {
  const exact = headers.find((h) => onOneLine(h) === onOneLine(typed))
  if (exact !== undefined) return exact
  const wanted = foldName(typed)
  if (wanted === '') return null
  const close = headers.filter((h) => foldName(h) === wanted)
  if (close.length > 1) {
    throw new FormulaError(`Plusieurs colonnes correspondent à « ${typed} » : ${close.map(columnToken).join(', ')}`)
  }
  return close[0] ?? null
}

function show(token: Token): string {
  if (token.type === 'column') return `« ${columnToken(token.value)} »`
  if (token.type === 'number') return `« ${token.typed} »`
  return `« ${token.value} »`
}

class Parser {
  private at = 0
  private depth = 0
  /** Column names found, and where. */
  readonly named: { start: number; end: number; name: string }[] = []
  private readonly source: string
  private readonly tokens: Token[]
  private readonly headers: string[]

  constructor(source: string, headers: string[]) {
    this.source = source
    this.tokens = tokenize(source, headers)
    this.headers = headers
  }

  parse(): FormulaNode {
    const node = this.comparison()
    const extra = this.tokens[this.at]
    if (!extra) return node
    if (extra.type !== 'symbol') {
      const hint = extra.type === 'word' ? ". Un nom de colonne en plusieurs mots s'écrit entre crochets [ ]" : ''
      throw new FormulaError(`Il manque un signe (+ − × ÷) avant ${show(extra)}${hint}`)
    }
    if (extra.value === ')') throw new FormulaError('Une parenthèse « ) » est en trop')
    throw new FormulaError(`${show(extra)} n'est pas à sa place`)
  }

  /** Consumes the next token when it is one of these signs. */
  private sign(...values: string[]): SymbolValue | null {
    const token = this.tokens[this.at]
    if (token?.type !== 'symbol' || !values.includes(token.value)) return null
    this.at += 1
    return token.value
  }

  private comparison(): FormulaNode {
    this.depth += 1
    if (this.depth > MAX_DEPTH) throw new FormulaError(TOO_LONG)
    let node = this.sum()
    const op = this.sign(...COMPARISONS)
    if (op !== null) {
      node = { kind: 'binary', op: op as BinaryOp, left: node, right: this.sum() }
      if (this.sign(...COMPARISONS) !== null) {
        throw new FormulaError('Une seule comparaison à la fois : écrivez par exemple ET([Km]>10; [Km]<20)')
      }
    }
    this.depth -= 1
    return node
  }

  private sum(): FormulaNode {
    let left = this.product()
    for (let op = this.sign('+', '-'); op !== null; op = this.sign('+', '-')) {
      left = { kind: 'binary', op: op as BinaryOp, left, right: this.product() }
    }
    return left
  }

  private product(): FormulaNode {
    let left = this.signed()
    for (let op = this.sign('*', '/'); op !== null; op = this.sign('*', '/')) {
      left = { kind: 'binary', op: op as BinaryOp, left, right: this.signed() }
    }
    return left
  }

  private signed(): FormulaNode {
    let minuses = 0
    for (let op = this.sign('+', '-'); op !== null; op = this.sign('+', '-')) {
      if (op === '-') minuses += 1
    }
    let node = this.primary()
    while (this.sign('%') !== null) node = { kind: 'percent', arg: node }
    if (minuses === 0) return node
    const negated: FormulaNode = { kind: 'negate', arg: node }
    // As in Excel, `--([Km]>100)` counts: 1 or 0, not VRAI or FAUX.
    return minuses % 2 === 1 ? negated : { kind: 'negate', arg: negated }
  }

  private primary(): FormulaNode {
    const token = this.tokens[this.at]
    if (token === undefined) throw new FormulaError('Formule incomplète : il manque une valeur à la fin')
    this.at += 1
    switch (token.type) {
      case 'number':
        if (isLongCode(token.typed)) return { kind: 'text', value: token.typed.replace(/\s/g, '') }
        return { kind: 'number', value: token.value }
      case 'text':
        return { kind: 'text', value: token.value }
      case 'column': {
        const name = findColumn(token.value, this.headers)
        if (name === null) throw new FormulaError(`Colonne « ${token.value.trim()} » introuvable`)
        return this.column(name, token)
      }
      case 'word':
        return this.word(token.value, token)
      case 'symbol': {
        if (token.value !== '(') throw new FormulaError(`Il manque une valeur avant ${show(token)}`)
        const inner = this.comparison()
        if (this.sign(')') === null) throw new FormulaError('Il manque une parenthèse « ) »')
        return inner
      }
    }
  }

  private column(name: string, { start, end }: Token): FormulaNode {
    this.named.push({ start, end, name })
    return { kind: 'column', name }
  }

  private word(word: string, token: Token): FormulaNode {
    const upper = word.toUpperCase()
    const name = FUNCTIONS.get(upper)
    if (this.sign('(') !== null) {
      if (!name) {
        throw (
          missingBrackets(this.source, [token.start], token.end, this.headers) ??
          new FormulaError(`« ${word} » n'est pas disponible. Fonctions : SI, ET, OU, NON, MIN, MAX`)
        )
      }
      return this.call(name)
    }
    const boolean = BOOLEANS.get(upper)
    if (boolean !== undefined) return { kind: 'boolean', value: boolean }
    // `Montant / Km`: brackets are only needed around names with spaces or signs.
    const column = findColumn(word, this.headers)
    if (column !== null) {
      // « Marge % * 2 » beside a column « Marge » and a column « Marge % »: nobody can tell.
      const longer = this.headers.filter((h) => /^[\p{L}\p{N}\s_%]+$/u.test(h))
      const ambiguous = missingBrackets(this.source, [token.start], token.end, longer)
      if (ambiguous) throw ambiguous
      return this.column(column, token)
    }
    const unbracketed = missingBrackets(this.source, [token.start], token.start, this.headers)
    if (unbracketed) throw unbracketed
    if (name) throw new FormulaError(`Il manque « ( » après ${upper}`)
    if (/^[A-Z]\d+$/.test(upper)) {
      const meant = this.headers[upper.charCodeAt(0) - 65]
      throw new FormulaError(
        `« ${word} » : la formule remplit toute la colonne, écrivez son nom${meant ? ` : ${columnToken(meant)}` : ''}`,
      )
    }
    throw new FormulaError(`« ${word} » n'est ni une colonne ni une fonction. Pour un texte : "${word}"`)
  }

  private call(name: FunctionName): FormulaNode {
    const args: FormulaNode[] = []
    if (this.sign(')') === null) {
      do args.push(this.comparison())
      while (this.sign(';') !== null)
      if (this.sign(')') === null) {
        const next = this.tokens[this.at]
        throw new FormulaError(
          next ? `Il manque « ; » ou « ) » avant ${show(next)}` : `Il manque la parenthèse « ) » de ${name}`,
        )
      }
    }
    const [first, second, third] = args
    switch (name) {
      case 'SI':
        if (!first || !second || args.length > 3) {
          throw new FormulaError('SI attend : SI(condition; valeur si vrai; valeur si faux)')
        }
        return { kind: 'if', test: first, then: second, otherwise: third ?? { kind: 'text', value: '' } }
      case 'ET':
      case 'OU':
        if (!first) throw new FormulaError(`${name} attend des conditions séparées par « ; »`)
        return { kind: name === 'ET' ? 'and' : 'or', args }
      case 'NON':
        if (!first || second) throw new FormulaError('NON attend une seule condition')
        return { kind: 'not', arg: first }
      case 'MIN':
      case 'MAX':
        if (second) return { kind: name === 'MIN' ? 'min' : 'max', args }
        if (first?.kind === 'column') {
          return { kind: name === 'MIN' ? 'columnMin' : 'columnMax', name: first.name }
        }
        throw new FormulaError(`${name} attend une colonne, ou plusieurs valeurs séparées par « ; »`)
    }
  }
}

/**
 * `text` is the formula with every column under its exact name, so that a column added later
 * (« montant » beside « Montant ») cannot change what it reads. Throws a `FormulaError` whose
 * message is meant for the user.
 */
export function parseFormula(typed: string, headers: string[]): { tree: FormulaNode; text: string } {
  const source = typed.trim().replace(/^=/, '').trim()
  if (source === '') throw new FormulaError('Écrivez une formule, par exemple [Montant] / [Km]')
  if (source.length > MAX_LENGTH) throw new FormulaError(TOO_LONG)
  const parser = new Parser(source, headers)
  const tree = parser.parse()
  let text = source
  for (const { start, end, name } of parser.named.reverse()) {
    text = text.slice(0, start) + columnToken(name) + text.slice(end)
  }
  // Brackets made it longer: it must still be readable once stored.
  if (text.length > MAX_LENGTH) throw new FormulaError(TOO_LONG)
  return { tree, text }
}

/** Every column the formula reads. `inRow`: without those only read whole, as `MAX([Km])` does. */
export function formulaColumns(node: FormulaNode, inRow = false): Set<string> {
  const found = new Set<string>()
  const visit = (n: FormulaNode) => {
    if (n.kind === 'column' || ('name' in n && !inRow)) found.add(n.name)
    if ('arg' in n) visit(n.arg)
    if ('args' in n) n.args.forEach(visit)
    if (n.kind === 'binary') [n.left, n.right].forEach(visit)
    if (n.kind === 'if') [n.test, n.then, n.otherwise].forEach(visit)
  }
  visit(node)
  return found
}

/** How a column name is written inside a formula. */
export function columnToken(name: string): string {
  return `[${onOneLine(name).replace(/\]/g, ']]')}]`
}
