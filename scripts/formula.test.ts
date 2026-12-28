/** Forge formulas. Every expected value below was worked out by hand, not copied from a run. */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { recomputeBoard } from '../src/board/compute.ts'
import type { BoardItem } from '../src/board/model.ts'
import { computeKpi, leftJoin, type JoinFanout } from '../src/csv/index.ts'
import { engineDispatch } from '../src/engine/index.ts'
import type { EngineForgeResponse, ForgeRequest } from '../src/engine/types.ts'
import { previewFormula, readerOf, type ColumnFormula } from '../src/formula/columns.ts'
import { columnToken, parseFormula } from '../src/formula/parse.ts'
import {
  applyEngineCells,
  applyWorkspaceItems,
  beginUndoable,
  exportProjectJson,
  getWorkspace,
  importProjectJson,
  resetWorkspace,
  undoLast,
} from '../src/workspace/store.ts'

type Table = { cells: string[][]; fanout?: JoinFanout[]; formulas?: ColumnFormula[] }

function forge(table: Table, request: ForgeRequest): EngineForgeResponse {
  const res = engineDispatch({ op: 'forge', ...table, forge: request })
  assert.ok(res.ok && res.op === 'forge', res.log)
  return res
}
const formula = (table: Table, targetColumn: string, text: string) =>
  forge(table, { tool: 'Formula', formula: text, targetColumn })
function refusal(table: Table, targetColumn: string, text: string): string {
  const res = engineDispatch({ op: 'forge', ...table, forge: { tool: 'Formula', formula: text, targetColumn } })
  assert.equal(res.ok, false)
  assert.equal((res as { cells: unknown }).cells, table.cells)
  return res.log
}
const column = (cells: string[][], name: string) => cells.slice(1).map((row) => row[cells[0]!.indexOf(name)])

/** Result of a formula on one row. */
const one = (text: string, row: Record<string, string> = {}) =>
  previewFormula([['_', ...Object.keys(row)], ['', ...Object.values(row)]], text)[0]

describe('calculation', () => {
  const cases: [string, string, Record<string, string>?][] = [
    ['=2+3*4', '14'],
    ['(2+3)*4', '20'],
    ['10-4-3', '3'],
    ['100/10/5', '2'],
    ['2 × 3 ÷ 4 − 1', '0,5'],
    ['-3*-2', '6'],
    ['-(2+3)', '-5'],
    ['+5', '5'],
    ['1,5+1.5', '3'],
    ['1 000 + 1', '1001'],
    ['0,1+0,2-0,3', '0'],
    ['0,1+0,2', '0,3'],
    ['1/3', '0,333333333333333'],
    ['200*20%', '40'],
    ['[Montant] / [Km]', '2,5', { Montant: '250', Km: '100' }],
    ['Montant/Km', '2,5', { Montant: '250', Km: '100' }],
    ['montant*2', '2469', { Montant: '1 234,50 €' }],
    ['[Prix]*(1+[TVA])', '120', { Prix: '100', TVA: '20 %' }],
    ['[a [b]] c]+1', '3', { 'a [b] c': '2' }],
    ['[A]+1', '-4', { A: '-5' }],
  ]
  for (const [text, expected, row] of cases) it(text, () => assert.equal(one(text, row), expected))

  it('blank is not zero, text is not a number, and nothing divides by zero', () => {
    assert.equal(one('[A]+1', { A: '' }), '(« A » vide)')
    assert.equal(one('[A]*2', { A: 'N/A' }), '(texte dans « A »)')
    assert.equal(one('1/[A]', { A: '0' }), '(division par zéro)')
    assert.equal(one('1/[A]', { A: '0,0' }), '(division par zéro)')
    assert.equal(one('1/([A]-0,3)', { A: '0,3' }), '(division par zéro)')
    assert.equal(one(Array(21).fill('9'.repeat(15)).join('*')), '(nombre trop grand)')
  })
  it('rounding left by large amounts does not unbalance a small one', () => {
    const invoice = { TTC: '14544,45', HT: '13786,21', TVA: '758,24' }
    assert.equal(one('[TTC]-[HT]-[TVA]', invoice), '0')
    assert.equal(one('SI([TTC]-[HT]-[TVA]<>0;"écart";"ok")', invoice), 'ok')
    assert.equal(one('1/([TTC]-[HT]-[TVA])', invoice), '(division par zéro)')
    const other = { TTC: '8785,51', HT: '8604,81', TVA: '180,70' }
    assert.equal(one('[TTC]-[HT]', other), '180,7')
    assert.equal(one('[TTC]-[HT]=[TVA]', other), 'VRAI')
    assert.equal(one('[TTC]-[HT]>[TVA]', other), 'FAUX')
  })
  it('20 000 balanced invoices: no gap, and one cent of gap is always seen', () => {
    const cents = (n: number) => `${Math.floor(n / 100)},${String(n % 100).padStart(2, '0')}`
    const cells = [['TTC', 'HT', 'TVA', 'Faux']]
    for (let i = 1; i <= 20_000; i += 1) {
      const net = (i * 7_919_333) % 90_000_000
      const vat = Math.round((net * [200, 100, 55, 21][i % 4]!) / 1000)
      cells.push([cents(net + vat), cents(net), cents(vat), cents(vat + 1)])
    }
    const count = (text: string, value: string) =>
      column(formula({ cells }, 'F', text).cells, 'F').filter((v) => v === value).length
    assert.equal(count('[TTC]-[HT]-[TVA]', '0'), 20_000)
    assert.equal(count('[TTC]-[HT]=[TVA]', 'VRAI'), 20_000)
    assert.equal(count('[TTC]-[HT]-[Faux]', '-0,01'), 20_000)
    assert.equal(count('[TTC]-[HT]<[Faux]', 'VRAI'), 20_000)
  })
  it('whole numbers stay exact, and small amounts beside large ones are kept', () => {
    assert.equal(one('[A]-[B]', { A: '999999999999999', B: '999999999999998' }), '1')
    assert.equal(one('[A]-[B]+[C]', { A: '1000000000', B: '1000000000', C: '0,0000001' }), '0,0000001')
  })
  it('two minus signs still calculate, as in Excel', () => {
    assert.equal(one('--([Km]>100)', { Km: '200' }), '1')
    assert.equal(one('--([Km]>100)', { Km: '50' }), '0')
    assert.equal(one('--[Km]', { Km: 'abc' }), '(texte dans « Km »)')
    assert.equal(one('---3'), '-3')
  })
})

describe('a calculation spread over several columns', () => {
  it('finds what one formula would: no false difference on HT and TVA', () => {
    const cells = [['TTC'], ...Array.from({ length: 10_000 }, (_, i) => [`${100 + Math.floor((i + 1) / 100)},${String((i + 1) % 100).padStart(2, '0')}`])]
    let table: Table = { cells }
    table = formula(table, 'HT', '[TTC]/1,2')
    table = formula(table, 'TVA', '[TTC]-[HT]')
    table = formula(table, 'Reste', '[HT]*20%-[TVA]')
    table = formula(table, 'Test', 'SI([HT]*20%=[TVA];"ok";"écart")')
    assert.deepEqual(new Set(column(table.cells, 'Reste')), new Set(['0']))
    assert.deepEqual(new Set(column(table.cells, 'Test')), new Set(['ok']))
    // The preview agrees, also on a table just opened from a file.
    const reopened = table.cells.map((row) => [...row])
    assert.deepEqual(previewFormula(reopened, '[HT]*20%=[TVA]', table.formulas), Array(5).fill('VRAI'))
  })
  it('a unit price times its quantity is the amount', () => {
    const cells = [['M', 'Q'], ['84057,04', '67'], ['10', '3']]
    const table = formula(formula({ cells }, 'PU', '[M]/[Q]'), 'Test', '[PU]*[Q]=[M]')
    assert.deepEqual(column(table.cells, 'Test'), ['VRAI', 'VRAI'])
  })
  it('the largest value keeps its rounding', () => {
    const table = formula({ cells: [['TTC'], ['100,01']] }, 'Reste', '([TTC]+0,01)-[TTC]/1,2*1,2')
    assert.deepEqual(column(formula(table, 'Test', 'MAX([Reste])=0,01').cells, 'Test'), ['VRAI'])
  })
  it('the largest value is found again', () => {
    const table = formula({ cells: [['N'], ['1'], ['2'], ['7']] }, 'R', '[N]/3')
    assert.deepEqual(column(formula(table, 'Test', '[R]=MAX([R])').cells, 'Test'), ['FAUX', 'FAUX', 'VRAI'])
  })
})

describe('no digit lost, none made up', () => {
  const cases: [string, string, Record<string, string>?][] = [
    ['[A]-[B]+[C]/365', '82,1924657534247', { A: '45000000,50', B: '45000000,50', C: '30000,25' }],
    ['([A]-[B])*[C]+[D]', '0,01', { A: '9612725,23', B: '9612725,23', C: '841056,30', D: '0,01' }],
    ['[A]=[B]', 'FAUX', { A: '99999,1234567891', B: '99999,1234567890' }],
    ['[A]-[B]', '0,0000000001', { A: '99999,1234567891', B: '99999,1234567890' }],
    ['[A]>[B]', 'VRAI', { A: '9999999999999,99', B: '9999999999999,98' }],
    ['[A]-[B]', '0,01', { A: '9999999999999,99', B: '9999999999999,98' }],
    ['[A]=0,123', 'VRAI', { A: '12,3 %' }],
  ]
  for (const [text, expected, row] of cases) it(`${text} → ${expected}`, () => assert.equal(one(text, row), expected))
})

describe('conditions', () => {
  const cases: [string, string, Record<string, string>?][] = [
    ['SI([Km]>100;"long";"court")', 'long', { Km: '100,5' }],
    ['SI([Km]>100;"long";"court")', 'court', { Km: '100' }],
    ['if([Km]>=100;"long";"court")', 'long', { Km: '100' }],
    ['SI([Km]>100;"long";SI([Km]>50;"moyen";"court"))', 'long', { Km: '101' }],
    ['SI([Km]>100;"long";SI([Km]>50;"moyen";"court"))', 'moyen', { Km: '51' }],
    ['SI([Km]>100;"long";SI([Km]>50;"moyen";"court"))', 'court', { Km: '50' }],
    ['SI([Km]>100;"long")', '', { Km: '1' }],
    ['SI([Km]=0;0;[M]/[Km])', '0', { Km: '0', M: '5' }],
    ['SI([Km]="";"?";[Km]*2)', '?', { Km: '' }],
    ['SI([Km]<>"";[Km]*2;"?")', '6', { Km: '3' }],
    ['ET([A]>1;[A]<5)', 'VRAI', { A: '3' }],
    ['ET([A]>1;[A]<5)', 'FAUX', { A: '5' }],
    ['OU([A]>10;[B]="x")', 'VRAI', { A: '3', B: 'X' }],
    ['OU([A]>10;[B]="x")', 'FAUX', { A: '3', B: 'y' }],
    ['NON([A]=1)', 'FAUX', { A: '1' }],
    ['SI(ET([Zone]="Nord";OU([Km]>100;[Urgent]="oui"));"A";"B")', 'A', { Zone: 'nord', Km: '5', Urgent: 'Oui' }],
    ['[A]=0,3', 'VRAI', { A: '0,30' }],
    ['0,1+0,2=0,3', 'VRAI'],
    ['[A]="7"', 'FAUX', { A: '007' }],
    ['[A]=7', 'VRAI', { A: '007' }],
    ['[A]="007"', 'VRAI', { A: '007' }],
    ['[A]=0', 'FAUX', { A: '' }],
    ['[A]=""', 'VRAI', { A: ' ' }],
    ['[A]<>"Nord"', 'VRAI', { A: '' }],
    ['[A]="Été"', 'FAUX', { A: 'ete' }],
    ['[A]=[B]', 'FAUX', { A: '359881234567890', B: '359881234567891' }],
    ['[A]=[B]', 'FAUX', { A: '1234567890123456', B: '1234567890123457' }],
    ['[A]=[B]', 'FAUX', { A: '1234 5678 9012 3456', B: '1234 5678 9012 3457' }],
    ['[A]=1234567890123456', 'VRAI', { A: '1234567890123456' }],
    ['[A]=1234567890123456', 'FAUX', { A: '1234567890123457' }],
    ['[A]=1234567890123456', 'VRAI', { A: '1234 5678 9012 3456' }],
    ['SI([A]="a";1234567890123456;0)', '1234567890123456', { A: 'a' }],
    ['SI([Payé];1;2)', '1', { Payé: 'VRAI' }],
    ['SI([Payé];1;2)', '2', { Payé: 'faux' }],
    ['([A]>1)*10', '10', { A: '2' }],
  ]
  for (const [text, expected, row] of cases) {
    it(`${text} ${JSON.stringify(row ?? {})}`, () => assert.equal(one(text, row), expected))
  }

  it('one answer is enough for ET and OU, otherwise the missing value shows', () => {
    assert.equal(one('ET([Km]>0;[M]/[Km]>2)', { Km: '0', M: '5' }), 'FAUX')
    assert.equal(one('ET([M]/[Km]>2;[Km]>0)', { Km: '0', M: '5' }), 'FAUX')
    assert.equal(one('OU([A]>1;[B]>1)', { A: '', B: '2' }), 'VRAI')
    assert.equal(one('OU([A]>1;[B]>1)', { A: '', B: '1' }), '(« A » vide)')
    assert.equal(one('SI([A]>1;"x";"y")', { A: '' }), '(« A » vide)')
  })
  it('refuses to order a text: a date would be compared wrongly', () => {
    assert.equal(one('[D]>5', { D: '01/02/2026' }), '(texte dans « D »)')
  })
  it('keeps a value passed along as it was written, except rates', () => {
    assert.equal(one('SI([Km]>1;[Code];"")', { Km: '2', Code: '007' }), '007')
    assert.equal(one('SI([Km]>1;[M];0)', { Km: '2', M: '1 234,50 €' }), '1 234,50 €')
    assert.equal(one('SI([Km]>1;[T];0,1)', { Km: '2', T: '12 %' }), '0,12')
    assert.equal(one('[T]="12 %"', { T: '12 %' }), 'VRAI')
  })
})

describe('MIN and MAX', () => {
  it('of one row', () => {
    assert.equal(one('MIN([A];[B];3)', { A: '5', B: '4' }), '3')
    assert.equal(one('MAX([A];[B])', { A: '-5', B: '-4' }), '-4')
    assert.equal(one('MIN([A];[B])', { A: '', B: '4' }), '4')
    assert.equal(one('MIN([A];[B])', { A: '', B: '' }), '(valeur vide)')
    assert.equal(one('MIN([A];[B])', { A: 'x', B: '4' }), '(texte dans « A »)')
  })
  it('of a whole column, text ignored and said', () => {
    const res = formula({ cells: [['Km'], ['10'], ['40'], ['n.c.'], ['']] }, 'Part', '[Km]/MAX([Km])')
    assert.deepEqual(column(res.cells, 'Part'), ['0,25', '1', '', ''])
    assert.match(res.note!, /2 lignes sans résultat \(texte dans « Km » : 1, « Km » vide : 1\)/)
    assert.match(res.note!, /1 texte ignoré dans « Km »/)
  })
  it('group by', () => {
    const cells = [['Z', 'V'], ['a', '3'], ['b', 'x'], ['a', '-7'], ['a', '5']]
    const by = (agg: 'min' | 'max') =>
      forge({ cells }, { tool: 'GroupBy', categoryColumn: 'Z', valueColumn: 'V', agg }).cells
    assert.deepEqual(by('min'), [['Z', 'Min_V'], ['a', '-7'], ['b', '']])
    assert.deepEqual(by('max'), [['Z', 'Max_V'], ['a', '5'], ['b', '']])
  })
})

describe('messages for a formula that cannot be used', () => {
  const headers = ['Montant', 'Km', 'Prix achat', 'prix', 'PRIX']
  const cases: [string, RegExp][] = [
    ['', /Écrivez une formule/],
    ['=', /Écrivez une formule/],
    ['[Montant', /manque « \] »/],
    ['"abc', /manque un guillemet/],
    ['[Rien]+1', /Colonne « Rien » introuvable/],
    ['Montant Km', /manque un signe/],
    ['Prix achat', /./],
    ['Prix+1', /Plusieurs colonnes.*\[prix\], \[PRIX\]/],
    ['1+', /incomplète/],
    ['*2', /manque une valeur avant « \* »/],
    ['(1+2', /manque une parenthèse/],
    ['1+2)', /en trop/],
    ['SOMME([Km])', /« SOMME » n'est pas disponible.*SI, ET, OU, NON, MIN, MAX/],
    ['constructor(1)', /n'est pas disponible/],
    ['B2*2', /remplit toute la colonne.*\[Km\]/],
    ['SI([Km]>1)', /SI attend/],
    ['SI([Km]>1,"a","b")', /point-virgule|manque/],
    ['10<[Km]<20', /Une seule comparaison/],
    ['MIN(3)', /attend une colonne/],
    ['ET()', /attend des conditions/],
    ['Nord', /Pour un texte : "Nord"/],
    ['[Km]&"km"', /« & »/],
    ['1.000.000', /manque un signe/],
    ['('.repeat(100), /trop longue/],
    ['1+'.repeat(1500) + '1', /trop longue/],
  ]
  for (const [text, message] of cases) {
    it(text.slice(0, 30) || '(vide)', () => assert.throws(() => parseFormula(text, headers), { message }))
  }
})

describe('column names', () => {
  const read = (text: string, headers: string[]) => previewFormula([headers, headers.map((_, i) => String(i + 1))], text)[0]

  it('with a line break from Excel, as inserted by the app or typed with a space', () => {
    assert.equal(columnToken('Prix\nHT'), '[Prix↵HT]')
    for (const typed of ['[Prix↵HT]*2', '[Prix HT]*2', '[prix  ht]*2']) assert.equal(read(typed, ['Prix\nHT']), '2', typed)
    assert.equal(read('[Prix↵HT]', ['Prix HT', 'Prix\nHT']), '2')
    assert.equal(read('[Prix HT]', ['Prix HT', 'Prix\nHT']), '1')
    assert.equal(parseFormula('[prix ht]', ['Prix\r\nHT']).text, '[Prix↵HT]')
  })
  it('with a non-breaking space', () => assert.equal(read('[Prix HT]', ['Prix\u00a0HT']), '1'))
  it('typed without the brackets they need', () => {
    const hint = (text: string, headers: string[], token: string) =>
      assert.throws(() => parseFormula(text, headers), { message: `Ce nom de colonne s'écrit entre crochets : ${token}` })
    hint('Prix HT*2', ['Prix HT'], '[Prix HT]')
    hint('2*prix ht', ['Prix HT'], '[Prix HT]')
    hint('N°+1', ['N°'], '[N°]')
    hint('Montant (€)*2', ['Montant (€)'], '[Montant (€)]')
    hint('€/km*2', ['€/km'], '[€/km]')
    hint('SI HT>1', ['SI HT'], '[SI HT]')
    hint('Marge % * 2', ['Marge', 'Marge %'], '[Marge %]')
    assert.equal(read('[Marge]%*200', ['Marge', 'Marge %']), '2')
  })
  it('a longer word does not name them', () => {
    assert.throws(() => parseFormula('SI([V]=Nord;1;2)', ['N', 'V']), { message: /Pour un texte : "Nord"/ })
    assert.throws(() => parseFormula('B2*2', ['B', 'Km']), { message: /remplit toute la colonne/ })
  })
  it('a long formula is refused at once, never dropped later', () => {
    const near = Array(900).fill('K').join('+')
    assert.throws(() => parseFormula(near, ['K']), { message: /trop longue/ })
    const { text } = parseFormula(Array(490).fill('K').join('+'), ['K'])
    assert.equal(parseFormula(text, ['K']).text, text)
  })
})

describe('a column filled by a formula', () => {
  const cells = [['ID', 'Montant', 'Km'], ['a', '100', '50'], ['b', '90', '0'], ['c', '', '10'], ['d', '30', '10']]
  const table = formula({ cells }, '€/km', 'montant/km')

  it('is added, counted, and stored under the exact column names', () => {
    assert.deepEqual(table.cells[0], ['ID', 'Montant', 'Km', '€/km'])
    assert.deepEqual(column(table.cells, '€/km'), ['2', '', '', '3'])
    assert.equal(table.formulas![0]!.formula, '[Montant]/[Km]')
    assert.match(table.note!, /2 lignes sans résultat/)
    assert.equal(cells[0]!.length, 3)
  })
  it('a column added later under a close name does not change what it reads', () => {
    const more = formula(table, 'montant', '1')
    assert.deepEqual(column(more.cells, '€/km'), ['2', '', '', '3'])
    assert.equal(more.formulas!.length, 2)
  })
  it('follows filters, sorts and the « Si » tool', () => {
    const share = formula({ cells: [['K'], ['10'], ['20'], ['40']] }, 'Part', '[K]/MAX([K])')
    assert.deepEqual(column(share.cells, 'Part'), ['0,25', '0,5', '1'])
    const kept = forge(share, { tool: 'Filter', predicates: [{ column: 'K', contains: '0' }, { column: 'Part', contains: '0' }] })
    assert.deepEqual(column(kept.cells, 'Part'), ['0,5', '1'])
    const sorted = forge(table, { tool: 'Sort', column: 'ID', direction: 'desc' })
    assert.deepEqual(column(sorted.cells, '€/km'), ['3', '', '', '2'])
    const si = forge(table, {
      tool: 'IF', condition: { column: 'ID', operator: '=', value: 'a' }, thenValue: '10', elseValue: '5', targetColumn: 'Km',
    })
    assert.deepEqual(column(si.cells, '€/km'), ['10', '18', '', '6'])
  })
  it('« Si » written over it makes it plain values', () => {
    const si = forge(table, {
      tool: 'IF', condition: { column: 'ID', operator: '=', value: 'a' }, thenValue: '1', elseValue: '0', targetColumn: '€/km',
    })
    assert.deepEqual(si.formulas, [])
    assert.deepEqual(column(si.cells, '€/km'), ['1', '0', '0', '0'])
  })
  it('grouping leaves no formula behind', () => {
    const grouped = forge(table, { tool: 'GroupBy', categoryColumn: 'ID', valueColumn: '€/km', agg: 'sum' })
    assert.deepEqual(grouped.formulas, [])
  })
  it('totals made in Forge say which rows have no result', () => {
    const missing = /« €\/km » : 2 lignes sans résultat/
    const grouped = forge(table, { tool: 'GroupBy', categoryColumn: 'ID', valueColumn: '€/km', agg: 'sum' })
    assert.match(grouped.note!, missing)
    assert.match(grouped.log, missing)
    assert.match(forge(table, { tool: 'SUM', column: '€/km' }).log, missing)
    assert.equal(forge(table, { tool: 'GroupBy', categoryColumn: 'ID', valueColumn: 'Km', agg: 'sum' }).note, undefined)
  })
  it('can read another formula, whatever the order they were written in', () => {
    const doubled = formula(table, 'Double', '[€/km]*2')
    assert.deepEqual(column(doubled.cells, 'Double'), ['4', '', '', '6'])
    const changed = formula(doubled, '€/km', '[Montant]')
    assert.deepEqual(column(changed.cells, 'Double'), ['200', '180', '', '60'])
  })
  it('refuses circles, itself, no name, and a formula without any result', () => {
    const doubled = formula(table, 'Double', '[€/km]*2')
    assert.match(refusal(doubled, '€/km', '[Double]+1'), /tournent en rond/)
    assert.match(refusal(table, 'Km', '[Km]*2'), /elle-même/)
    assert.match(refusal(table, ' ', '1'), /Donnez un nom/)
    assert.match(refusal(table, 'X', '[ID]*2'), /Rien à calculer.*texte dans « ID » : 4/)
  })
})

describe('totals after a join that copied amounts', () => {
  // A is on two rows: its cost 100 and price 5 are copied. True cost: 100 + 50 = 150.
  const main = [['ID', 'Zone', 'Qté'], ['A', 'Nord', '2'], ['A', 'Sud', '3'], ['B', 'Nord', '4']]
  const other = [['ID', 'Coût', 'Prix', 'Type'], ['A', '100', '5', 'x'], ['B', '50', '10', 'y']]
  const { cells, fanout } = leftJoin(main, other)
  const total = (text: string, from: Table = { cells, fanout }) => {
    const res = formula(from, 'F', text)
    const kpi = computeKpi(res.cells, { agg: 'sum', column: 'F' }, res.fanout)
    return kpi.reason ?? kpi.value
  }

  it('quantity × copied price counts on every row', () => assert.equal(total('[Qté]*[Prix]'), 2 * 5 + 3 * 5 + 4 * 10))
  it('a formula on copied amounts only stays copied', () => {
    assert.equal(total('[Coût]*2'), 300)
    assert.equal(total('[Coût]+[Prix]'), 165)
    assert.equal(total('SI([Type]="x";[Coût];0)'), 100)
    assert.equal(total('[Coût]*SI([Type]="x";10%;20%)'), 20)
  })
  it('a constant counts rows', () => {
    assert.equal(total('1'), 3)
    assert.equal(total('SI([Type]="x";1;0)'), 2)
    assert.equal(total('SI([Zone]="Nord";1;0)'), 2)
  })
  it('a rate computed first does not hide that the cost is copied', () => {
    const rate = formula({ cells, fanout }, 'Taux', 'SI([Type]="x";10%;20%)')
    assert.equal(total('[Coût]*[Taux]', rate), 20)
  })
  it('own and copied amounts mixed: no total, and why', () => {
    for (const text of ['[Qté]+[Coût]', 'SI([Zone]="Nord";[Coût];0)', '[Coût]*SI([Zone]="Nord";1;0)', 'MAX([Qté];[Coût])']) {
      assert.match(String(total(text)), /« F » contient « Coût », recopié par la jointure/, text)
    }
  })
  it('says it again through another formula', () => {
    const mixed = formula({ cells, fanout }, 'M', '[Qté]+[Coût]')
    assert.match(String(total('[M]*2', mixed)), /contient « M »/)
  })
  it('without copies left, everything adds up', () => {
    const alone = forge({ cells, fanout }, { tool: 'Filter', predicates: [{ column: 'Zone', contains: 'Nord' }] })
    const table = { cells: alone.cells, fanout: alone.fanout ?? fanout }
    assert.equal(total('[Qté]+[Coût]', table), 2 + 100 + 4 + 50)
  })
  it('unit margin × quantity counts on every row, however it is written', () => {
    for (const text of ['([Qté]-[Prix])*[Qté]', '[Qté]*[Qté]-[Prix]*[Qté]']) assert.equal(total(text), -6 - 6 - 24, text)
    assert.equal(total('[Qté]*SI([Zone]="Nord";[Prix]*2;[Prix])'), 20 + 15 + 80)
    const unit = formula({ cells, fanout }, 'Marge', '[Qté]-[Prix]')
    assert.equal(total('[Marge]*[Qté]', unit), -36)
  })
  it('subtotals of groups that share a row: refused for their own reason', () => {
    const grouped = forge({ cells, fanout }, { tool: 'GroupBy', categoryColumn: 'Zone', valueColumn: 'Coût', agg: 'sum' })
    assert.equal(total('[Somme_Coût]*2', grouped), "« F » : ces groupes ne s'additionnent pas")
  })
  it('names the copied column behind another formula', () => {
    const twice = formula({ cells, fanout }, 'Dbl', '[Coût]*2')
    assert.match(String(total('[Dbl]+[Qté]', twice)), /« F » contient « Dbl », recopié/)
  })

  it('the join key can itself be an amount', () => {
    const parcels = leftJoin([['Poids'], ['5'], ['5'], ['10']], [['Poids', 'Tarif'], ['5', '2'], ['10', '1']])
    const table = { cells: parcels.cells, fanout: parcels.fanout }
    assert.equal(total('[Poids]*[Tarif]', table), 30)
    assert.equal(total('[Poids]*2', table), 40)
    assert.equal(total('SI([Poids]>5;[Tarif];0)', table), 1)
    assert.match(String(total('[Poids]+[Tarif]', table)), /contient « Tarif »/)
  })
  it('a rate filled by the « Si » tool from a copied column does not multiply the copies', () => {
    const rate = forge({ cells, fanout }, {
      tool: 'IF', condition: { column: 'Type', operator: '=', value: 'x' }, thenValue: '1', elseValue: '0', targetColumn: 'Taux',
    })
    assert.equal(total('[Coût]*[Taux]', rate), 100)
    assert.equal(computeKpi(rate.cells, { agg: 'sum', column: 'Taux' }, rate.fanout).value, 2)
    // Once a copy is typed over, each row has its own rate.
    const at = rate.cells[0]!.indexOf('Taux')
    const typed = rate.cells.map((row, r) => row.map((cell, i) => (r === 2 && i === at ? '3' : cell)))
    assert.equal(total('[Coût]*[Taux]', { cells: typed, fanout: rate.fanout }), 100 + 300)
  })
  it('the « Si » tool may read a category made by a formula', () => {
    const size = formula({ cells, fanout }, 'Taille', 'SI([Type]="x";"gros";"petit")')
    const rate = forge(size, {
      tool: 'IF', condition: { column: 'Taille', operator: '=', value: 'gros' }, thenValue: '1', elseValue: '0', targetColumn: 'Actif',
    })
    const table = { cells: rate.cells, fanout: rate.fanout, formulas: rate.formulas }
    assert.equal(total('[Coût]*[Actif]', table), 100)
    // A category of the row itself is no such thing.
    const zone = formula({ cells, fanout }, 'Taille', 'SI([Zone]="Nord";"gros";"petit")')
    assert.deepEqual(zone.fanout, fanout)
  })
  it('dividing then multiplying by the same column hides nothing', () => {
    const margin = formula({ cells, fanout }, 'Taux', '([Qté]-[Coût])/[Qté]')
    assert.match(String(total('[Taux]*[Qté]', margin)), /recopié par la jointure/)
    assert.match(String(total('[Coût]/[Qté]*[Qté]')), /recopié par la jointure/)
    assert.equal(total('[Prix]/2*[Qté]*[Qté]/[Qté]'), 32.5)
  })
  it('the largest of a copied cost, group by group, does not add up either', () => {
    const max = (valueColumn: string) =>
      forge({ cells, fanout }, { tool: 'GroupBy', categoryColumn: 'Zone', valueColumn, agg: 'max' })
    assert.match(String(total('[Max_Coût]', max('Coût'))), /ne s'additionnent pas/)
    assert.equal(total('[Max_Qté]', max('Qté')), 7)
  })
  it('a joined table brings its own copies along', () => {
    const lots = leftJoin([['Projet', 'Lot', 'Qté'], ['P1', 'a', '2'], ['P1', 'b', '3'], ['P2', 'c', '4']], [['Projet', 'Coût'], ['P1', '100'], ['P2', '50']])
    const right = formula({ cells: lots.cells, fanout: lots.fanout }, 'Total', '[Qté]+[Coût]')
    const kpi = (left: string[][], name: string) => {
      const joined = leftJoin(left, right.cells, undefined, right.fanout)
      const result = computeKpi(joined.cells, { agg: 'sum', column: name }, joined.fanout)
      return result.reason ?? result.value
    }
    const projects = [['Projet', 'Chef'], ['P1', 'Ana'], ['P2', 'Bob']]
    assert.equal(kpi(projects, 'Coût'), 150)
    assert.equal(kpi(projects, 'Qté'), 9)
    assert.match(String(kpi(projects, 'Total')), /« Total » contient « Coût »/)
    // The cost of P1 lands on two lots.
    assert.match(String(kpi([['Lot', 'Site'], ['a', '1'], ['b', '1'], ['c', '2']], 'Coût')), /ne s'additionnent pas/)
  })

  describe('after two joins', () => {
    const sales = [['Projet', 'Client', 'M'], ['P1', 'A', '900'], ['P1', 'B', '800'], ['P2', 'A', '700']]
    const projects = [['Projet', 'Coût'], ['P1', '100'], ['P2', '60']]
    const first = leftJoin(sales, projects)

    it('a condition on the key of one join breaks up what the other one copied', () => {
      const second = leftJoin(first.cells, [['Client', 'Budget'], ['A', '10'], ['B', '20']], first.fanout)
      const both = { cells: second.cells, fanout: second.fanout }
      for (const text of ['SI([Client]="B";0;[Coût])', 'SI([Client]="B";[Coût];0)', '[Coût]*SI([Client]="B";1;0)']) {
        assert.match(String(total(text, both)), /contient « Coût », recopié/, text)
      }
      const chosen = formula(both, 'Choix', 'SI([Client]="B";1;0)')
      assert.match(String(total('[Coût]*[Choix]', chosen)), /contient « Coût », recopié/)
      assert.equal(total('SI([Client]="B";[Budget];0)', both), 20)
      assert.equal(total('SI([Projet]="P1";[Coût];0)', both), 100)
      assert.equal(total('SI([Coût]<MAX([M]);[Coût];0)', both), 160)
    })
    it('on the same key, the copied amounts add up', () => {
      const second = leftJoin(first.cells, [['Projet', 'Péage'], ['P1', '10'], ['P2', '5']], first.fanout)
      assert.equal(total('[Coût]+[Péage]', { cells: second.cells, fanout: second.fanout }), 175)
    })
    it('a key brought by the first join is settled by it', () => {
      const towns = leftJoin(sales, [['Projet', 'Coût', 'Ville'], ['P1', '100', 'Lyon'], ['P2', '60', 'Nice']])
      const second = leftJoin(towns.cells, [['Ville', 'Taxe'], ['Lyon', '1'], ['Nice', '2']], towns.fanout)
      assert.equal(total('SI([Ville]="Lyon";[Coût];0)', { cells: second.cells, fanout: second.fanout }), 100)
    })
  })

  it('a copied amount that is the key of the next join stays copied', () => {
    const trips = leftJoin([['Client', 'Qté'], ['A', '1'], ['A', '2'], ['B', '4']], [['Client', 'Distance'], ['A', '30'], ['B', '80']])
    const tolls = leftJoin(trips.cells, [['Distance', 'Péage'], ['30', '3'], ['80', '7']], trips.fanout)
    const table = { cells: tolls.cells, fanout: tolls.fanout }
    assert.equal(total('[Distance]*2', table), 220)
    assert.equal(total('[Distance]*[Péage]', table), 90 + 560)
    assert.match(String(total('[Distance]+[Qté]', table)), /recopié par la jointure/)
  })
  it('the first key decides what the second join brought', () => {
    const towns = leftJoin(
      [['Projet', 'M'], ['P1', '1'], ['P1', '2'], ['P2', '3'], ['P3', '4']],
      [['Projet', 'Coût', 'Ville'], ['P1', '100', 'Lyon'], ['P2', '60', 'Nice'], ['P3', '30', 'Lyon']],
    )
    const rates = leftJoin(towns.cells, [['Ville', 'Taux', 'Zone'], ['Lyon', '0,2', 'urbain'], ['Nice', '0,1', 'rural']], towns.fanout)
    const table = { cells: rates.cells, fanout: rates.fanout }
    assert.equal(total('[Coût]*[Taux]', table), 20 + 6 + 6)
    assert.equal(total('SI([Zone]="urbain";[Coût];0)', table), 130)
  })

  it('the join key cannot be replaced', () => assert.match(refusal({ cells, fanout }, 'ID', '1'), /clé de la jointure/))
})

describe('rates written with « % »', () => {
  const amounts = [['ID', 'M'], ['A', '1000'], ['B', '1000']]
  const discount = (rows: string[][]) => {
    const joined = leftJoin(amounts, [['ID', 'Remise'], ...rows])
    const table = formula({ cells: joined.cells, fanout: joined.fanout }, 'R', '[M]*[Remise]')
    return computeKpi(table.cells, { agg: 'sum', column: 'R' }, table.fanout).value
  }
  it('stay rates when a join adds rows of the same key', () => {
    assert.equal(discount([['A', '10 %'], ['A', ''], ['B', '20 %']]), 300)
    assert.equal(discount([['A', '10 %'], ['A', '5 %'], ['B', '20 %']]), 350)
    assert.equal(discount([['A', '10'], ['A', '5'], ['B', '20']]), 35_000)
  })
  it('stay rates in the average, largest or smallest of a group', () => {
    const cells = [['Z', 'T'], ['n', '10 %'], ['n', '20 %'], ['s', '4']]
    const grouped = (agg: 'avg' | 'max' | 'min' | 'count') =>
      forge({ cells }, { tool: 'GroupBy', categoryColumn: 'Z', valueColumn: 'T', agg }).cells.slice(1).map((row) => row[1])
    assert.deepEqual(grouped('avg'), ['15 %', '4'])
    assert.deepEqual(grouped('max'), ['20 %', '4'])
    assert.deepEqual(grouped('min'), ['10 %', '4'])
    assert.deepEqual(grouped('count'), ['2', '1'])
  })
})

describe('board and project', () => {
  const cells = [['ID', 'M', 'K'], ['a', '10', '5'], ['b', '6', '0']]
  const source: BoardItem = { id: 's1', type: 'source', x: 0, y: 0, w: 1, h: 1, text: 'V.csv', cells }
  const golden: BoardItem = { id: 'g1', type: 'golden', x: 0, y: 0, w: 1, h: 1, text: 'G' }
  const kpi: BoardItem = {
    id: 'k1', type: 'kpi', x: 0, y: 0, w: 1, h: 1, text: 'K', kpiReady: true, kpiAgg: 'sum', kpiColumn: 'R',
  }
  const arrow = (id: string, fromId: string, toId: string) => ({ id, type: 'connector' as const, fromId, toId })

  it('the KPI says which rows have no result, through the Golden', () => {
    const { cells: filled, formulas } = formula({ cells }, 'R', '[M]/[K]')
    const items = recomputeBoard([{ ...source, cells: filled, formulas }, golden, kpi], [arrow('c1', 's1', 'g1'), arrow('c2', 'g1', 'k1')])
    const shown = items.find((i) => i.id === 'k1')!
    assert.equal(shown.measure, '2')
    assert.match(shown.kpiSkippedWarning!, /« R » : 1 ligne sans résultat \(division par zéro : 1\)/)
  })
  it('and when the calculated table is the second one, whatever its column is called there', () => {
    const { cells: filled, formulas } = formula({ cells }, 'R', '[M]/[K]')
    const right = { ...source, cells: filled, formulas }
    const shown = (headers: string[], name: string) => {
      const main: BoardItem = { ...source, id: 's0', text: 'L.csv', cells: [headers, ['a', 'x'], ['b', 'y']] }
      return recomputeBoard(
        [main, right, golden, { ...kpi, kpiColumn: name }],
        [arrow('c0', 's0', 'g1'), arrow('c1', 's1', 'g1'), arrow('c2', 'g1', 'k1')],
      )
    }
    const plain = shown(['ID', 'Nom'], 'R')
    assert.equal(plain.find((i) => i.id === 'k1')!.measure, '2')
    assert.match(
      plain.find((i) => i.id === 'k1')!.kpiSkippedWarning!,
      /« R » : dans « V.csv », 1 ligne sans résultat \(division par zéro : 1\)/,
    )
    const joined = plain.find((i) => i.id === 'g1')!
    const grouped = engineDispatch({
      op: 'forge', cells: joined.cells!, fanout: joined.joinFanout, notes: joined.joinedNotes,
      forge: { tool: 'GroupBy', categoryColumn: 'Nom', valueColumn: 'R', agg: 'sum' },
    })
    assert.match(grouped.log, /1 ligne sans résultat/)
    const taken = shown(['ID', 'R'], 'R')
    const renamed = taken.find((i) => i.id === 'g1')!
    assert.notEqual(renamed.cells![0]!.at(-1), 'R')
    assert.deepEqual(renamed.joinedNotes!.map((n) => n.column), [renamed.cells![0]!.at(-1)])
    assert.doesNotMatch(taken.find((i) => i.id === 'k1')!.kpiSkippedWarning ?? '', /sans résultat/)
  })
  it('knows which calculated column needs another one', () => {
    const { cells: filled, formulas } = formula({ cells }, 'R', '[M]/[K]')
    assert.equal(readerOf('K', filled, formulas), 'R')
    assert.equal(readerOf('ID', filled, formulas), undefined)
    assert.equal(readerOf('R', filled, formulas), undefined)
  })
  it('a join key filled by a formula becomes a plain value in the Golden', () => {
    const depots = [['Ref', 'Dépôt'], ['r1', 'Nord'], ['r2', 'Nord'], ['r3', 'Sud']]
    const coded = formula(formula({ cells: depots }, 'Code', 'SI([Dépôt]="Nord";"N";"S")'), 'Long', '[Dépôt]')
    const costs: BoardItem = { ...source, id: 's2', cells: [['Code', 'Coût'], ['N', '100'], ['S', '50']] }
    const items = recomputeBoard(
      [{ ...source, cells: coded.cells, formulas: coded.formulas }, costs, golden],
      [arrow('c1', 's1', 'g1'), arrow('c2', 's2', 'g1')],
    )
    const joined = items.find((i) => i.id === 'g1')!
    assert.equal(joined.joinReport!.key, 'Code')
    assert.deepEqual(joined.formulas!.map((f) => f.column), ['Long'])
  })
  it('is undone, saved and reopened with its formula', () => {
    resetWorkspace()
    applyWorkspaceItems([source])
    const { cells: filled, fanout, formulas } = formula({ cells }, 'R', '[M]/[K]')
    beginUndoable('Formule')
    applyEngineCells('s1', filled, fanout, formulas)
    const json = exportProjectJson()
    undoLast()
    assert.deepEqual(getWorkspace().items[0]!.cells, cells)
    assert.equal(getWorkspace().items[0]!.formulas, undefined)
    importProjectJson(json)
    assert.deepEqual(getWorkspace().items[0]!.cells, filled)
    assert.deepEqual(getWorkspace().items[0]!.formulas, formulas)
    resetWorkspace()
  })
})
