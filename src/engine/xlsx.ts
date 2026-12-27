/** Minimal native .xlsx reader — first sheet → EngineTable (exact strings). */

import { unzipSync } from 'fflate'
import { numberToCell } from '../csv/numbers.ts'
import { uniqueHeaders } from '../csv/parse.ts'
import type { EngineTable } from './types.ts'

function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8').decode(bytes)
}

function xmlLocalName(tag: string): string {
  const bare = tag.replace(/^\/?/, '').split(/\s/, 1)[0] ?? ''
  const parts = bare.split(':')
  return parts[parts.length - 1] ?? bare
}

/** Extract attribute value from a raw start-tag string. */
function attr(tag: string, name: string): string | null {
  const re = new RegExp(`\\b${name}="([^"]*)"`, 'i')
  const m = tag.match(re)
  return m ? m[1]! : null
}

function parseSharedStrings(xml: string): string[] {
  const out: string[] = []
  // <si>…</si> blocks; prefer <t>…</t> text nodes (including rich text runs).
  // « <si/> » is an empty text: skipping it would shift every following one.
  const siRe = /<si\b[^>]*\/>|<si\b[^>]*>([\s\S]*?)<\/si>/gi
  let m: RegExpExecArray | null
  while ((m = siRe.exec(xml))) {
    const body = m[1] ?? ''
    const texts: string[] = []
    const tRe = /<t\b[^>]*\/>|<t\b[^>]*>([\s\S]*?)<\/t>/gi
    let tm: RegExpExecArray | null
    while ((tm = tRe.exec(body))) {
      texts.push(decodeXmlEntities(tm[1] ?? ''))
    }
    out.push(texts.join(''))
  }
  return out
}

function decodeXmlEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-fA-F]+);/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/&amp;/g, '&')
}

function colLettersToIndex(ref: string): number {
  const letters = (ref.match(/^([A-Za-z]+)/) ?? [])[1]
  if (!letters) return 0
  let n = 0
  for (const ch of letters.toUpperCase()) {
    n = n * 26 + (ch.charCodeAt(0) - 64)
  }
  return n - 1
}

function parseSheet(xml: string, shared: string[]): EngineTable {
  const rows = new Map<number, Map<number, string>>()
  let maxCol = 0
  let maxRow = 0
  let nextRow = 0

  const rowRe = /<row\b([^>]*)\/>|<row\b([^>]*)>([\s\S]*?)<\/row>/gi
  let rm: RegExpExecArray | null
  while ((rm = rowRe.exec(xml))) {
    const rowAttrs = rm[1] ?? rm[2] ?? ''
    const rowBody = rm[3] ?? ''
    const rAttr = attr(`<row ${rowAttrs}>`, 'r')
    const rowIndex = rAttr ? Number(rAttr) - 1 : nextRow
    nextRow = rowIndex + 1
    if (!rows.has(rowIndex)) rows.set(rowIndex, new Map())
    const cellMap = rows.get(rowIndex)!

    const cellRe = /<c\b([^>]*)\/>|<c\b([^>]*)>([\s\S]*?)<\/c>/gi
    let cm: RegExpExecArray | null
    while ((cm = cellRe.exec(rowBody))) {
      const cellAttrs = cm[1] ?? cm[2] ?? ''
      const cellBody = cm[3] ?? ''
      const open = `<c ${cellAttrs}>`
      const ref = attr(open, 'r')
      const t = attr(open, 't')
      let col = ref ? colLettersToIndex(ref) : cellMap.size
      if (ref) {
        // row from ref already known
      }
      let value = ''
      if (t === 'inlineStr') {
        const tm = cellBody.match(/<t\b[^>]*>([\s\S]*?)<\/t>/i)
        value = decodeXmlEntities(tm?.[1] ?? '')
      } else if (t === 's') {
        const vm = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)
        const idx = Number(decodeXmlEntities(vm?.[1] ?? '0'))
        value = shared[idx] ?? ''
      } else if (t === 'b') {
        const vm = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)
        value = decodeXmlEntities(vm?.[1] ?? '') === '1' ? 'TRUE' : 'FALSE'
      } else {
        const vm = cellBody.match(/<v\b[^>]*>([\s\S]*?)<\/v>/i)
        value = decodeXmlEntities(vm?.[1] ?? '')
        // Excel stores 0,00000015 as « 1.5E-7 », which would be read as text.
        if ((!t || t === 'n') && /^[+-]?[\d.]+e[+-]?\d+$/i.test(value)) value = numberToCell(Number(value))
      }
      cellMap.set(col, value)
      if (col > maxCol) maxCol = col
    }
    if (rowIndex > maxRow) maxRow = rowIndex
  }

  if (rows.size === 0) return []

  const table: EngineTable = []
  for (let r = 0; r <= maxRow; r += 1) {
    const cellMap = rows.get(r) ?? new Map()
    const row: string[] = []
    for (let c = 0; c <= maxCol; c += 1) {
      row.push(cellMap.get(c) ?? '')
    }
    table.push(row)
  }
  // Drop trailing fully-empty rows
  while (table.length > 0 && table[table.length - 1]!.every((c) => c === '')) {
    table.pop()
  }
  if (table[0]) table[0] = uniqueHeaders(table[0])
  return table
}

function findSheetPath(files: Record<string, Uint8Array>): string | null {
  const workbook = files['xl/workbook.xml']
  if (!workbook) {
    const keys = Object.keys(files).filter((k) => /xl\/worksheets\/sheet\d+\.xml$/i.test(k))
    return keys.sort()[0] ?? null
  }
  const xml = decodeUtf8(workbook)
  const sheetMatch = xml.match(/<sheet\b[^>]*\bname="[^"]*"[^>]*\br:id="([^"]+)"/i)
  const rid = sheetMatch?.[1]
  const rels = files['xl/_rels/workbook.xml.rels']
  if (rid && rels) {
    const relXml = decodeUtf8(rels)
    const re = new RegExp(`Id="${rid}"[^>]*Target="([^"]+)"`, 'i')
    const tm = relXml.match(re)
    if (tm?.[1]) {
      const target = tm[1].replace(/^\//, '')
      const path = target.startsWith('xl/') ? target : `xl/${target}`
      if (files[path]) return path
    }
  }
  const keys = Object.keys(files).filter((k) => /xl\/worksheets\/sheet\d+\.xml$/i.test(k))
  return keys.sort()[0] ?? null
}

/**
 * Parse an .xlsx workbook (first worksheet) into a string table.
 * Numbers and strings are preserved as the sheet stores them (no locale rewrite).
 */
export function parseXlsxBytes(bytes: Uint8Array): EngineTable {
  let unzipped: Record<string, Uint8Array>
  try {
    unzipped = unzipSync(bytes)
  } catch {
    throw new Error('Fichier .xlsx illisible (ZIP)')
  }
  const files: Record<string, Uint8Array> = {}
  for (const [key, value] of Object.entries(unzipped)) {
    files[key.replace(/\\/g, '/')] = value
  }
  const sharedBytes = files['xl/sharedStrings.xml']
  const shared = sharedBytes ? parseSharedStrings(decodeUtf8(sharedBytes)) : []
  const sheetPath = findSheetPath(files)
  if (!sheetPath || !files[sheetPath]) {
    throw new Error('Fichier .xlsx sans feuille')
  }
  const table = parseSheet(decodeUtf8(files[sheetPath]!), shared)
  if (table.length === 0) {
    throw new Error('Feuille .xlsx vide')
  }
  return table
}

export function isXlsxFileName(name: string): boolean {
  return name.toLowerCase().endsWith('.xlsx')
}

/** Unused helper kept for exhaustive XML tag checks in tests. */
export function _xmlLocalName(tag: string): string {
  return xmlLocalName(tag)
}
