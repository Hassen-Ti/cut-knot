import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { applyCsvToSource, kpiRows } from '../board/compute.ts'
import { pickCsvFile } from '../board/files.ts'
import {
  EMPTY_SOURCE_LABEL,
  inboundSheet,
  KPI_H,
  KPI_W,
  MAX_SOURCES,
  sourceCount,
  sourceDims,
  type BoardItem,
  type Connector,
} from '../board/model.ts'
import { FormulaFields } from '../components/FormulaFields'
import { Footer, FORGE_TOOLS, Shell3, Tools, WhatIveDone } from '../components/Shell'
import { isFanoutKey, lockedCellReason, numberToCell, numericColumnNames, parseNumber } from '../csv/index.ts'
import { engineDispatch, type GroupByAgg } from '../engine/index.ts'
import { refreshFormulas } from '../formula/columns.ts'
import { insertInField, typeInField } from '../formula/insert.ts'
import { columnToken } from '../formula/parse.ts'
import type { ForgeIfRequest, ForgeRequest } from '../engine/types.ts'
import {
  allocId,
  getWorkspace,
  setFormulaDrafts,
  undoableEntries,
  undoLast,
  workspaceTables,
  type FormulaDraft,
} from '../workspace/store.ts'
import { useWorkspace } from '../workspace/useWorkspace.ts'

type Sel = { r: number; c: number }
type SortDir = 'asc' | 'desc'
type IfOperator = ForgeIfRequest['condition']['operator']

/** Text being typed in the fx bar, tied to the cell and table where typing started. */
type Draft = Sel & { tableId: string; text: string }

/** Choices of the open tool. Column names are checked against the sheet when read. */
type ToolForm = {
  column: string
  direction: SortDir
  category: string
  value: string
  agg: GroupByAgg
  operator: IfOperator
  compare: string
  thenValue: string
  elseValue: string
  target: string
  /** Calculated column whose formula is open; '' for a new one. */
  formulaOf: string
}

const EMPTY_FORM: ToolForm = {
  column: '',
  direction: 'asc',
  category: '',
  value: '',
  agg: 'sum',
  operator: '>',
  compare: '',
  thenValue: '',
  elseValue: '',
  target: 'Résultat',
  formulaOf: '',
}

const TOOL_LABELS: Record<ForgeRequest['tool'], string> = {
  Select: 'Sélection',
  Filter: 'Filtre',
  Sort: 'Tri',
  SUM: 'Somme',
  Formula: 'Formule',
  IF: 'Si',
  GroupBy: 'Grouper par',
}

const AGG_LABELS: Record<GroupByAgg, string> = {
  sum: 'Somme',
  avg: 'Moyenne',
  min: 'Minimum',
  max: 'Maximum',
  count: 'Nombre de lignes',
}

const IF_OPERATORS: Record<IfOperator, string> = {
  '>': '>',
  '<': '<',
  '>=': '≥',
  '<=': '≤',
  '=': '=',
  '!=': '≠',
}

const NO_TABLE = 'Aucune feuille : importez un fichier CSV ou Excel'
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function colLetter(i: number) {
  return LETTERS[i] ?? `C${i}`
}

function nowHHMM() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

const FOUR_DECIMALS = new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 4, useGrouping: false })
const FOUR_DIGITS = new Intl.NumberFormat('fr-FR', { maximumSignificantDigits: 4, useGrouping: false })

/** A calculated 0,333333333333333 is shown as 0,3333; the cell keeps every digit. */
function shortNumber(text: string): string {
  const value = parseNumber(text)
  // Only what a calculation wrote: a code such as 007,1234 or 1,1000 is shown whole.
  if (value === null || !/,\d{3,}$/.test(text) || numberToCell(value) !== text) return text
  return (Math.abs(value) >= 1 ? FOUR_DECIMALS : FOUR_DIGITS).format(value)
}

/** « Calcul », or « Calcul 2 »… so that a new formula never replaces a column by accident. */
function freeName(headers: string[]): string {
  let name = 'Calcul'
  for (let n = 2; headers.includes(name); n += 1) name = `Calcul ${n}`
  return name
}

function cellRef(r: number, c: number) {
  return `${colLetter(c)}${r + 1}`
}

/** The selection kept inside the current sheet, whatever a tool or an undo did to it. */
function liveSel(sel: Sel | null, rowCount: number, colCount: number): Sel | null {
  if (!sel || rowCount === 0 || colCount === 0) return null
  return { r: Math.min(sel.r, rowCount - 1), c: Math.min(sel.c, colCount - 1) }
}

function rangeBounds(a: Sel, b: Sel) {
  return {
    r0: Math.min(a.r, b.r),
    r1: Math.max(a.r, b.r),
    c0: Math.min(a.c, b.c),
    c1: Math.max(a.c, b.c),
  }
}

function tableFromCells(cells: string[][] | undefined): { headers: string[]; rows: string[][] } {
  const headers = cells?.[0] ?? []
  const rows = (cells ?? []).slice(1).map((row) => headers.map((_, i) => row[i] ?? ''))
  return { headers, rows }
}

function readableCells(item: BoardItem | null | undefined): string[][] | undefined {
  return item && !item.error && item.cells && item.cells.length > 0 ? item.cells : undefined
}

function emptySheetMessage(item: BoardItem): string {
  if (item.error) return item.error
  return item.type === 'golden'
    ? 'Reliez une ou deux Sources à cette feuille sur le Board'
    : 'Choisissez un fichier pour cette Source sur le Board'
}

/** The chosen column, or the first one offered when it is not in this sheet. */
function pick(name: string, options: string[]): string {
  return options.includes(name) ? name : (options[0] ?? '')
}

function ColumnSelect({
  label,
  value,
  options,
  onChange,
}: {
  label: string
  value: string
  options: string[]
  onChange: (column: string) => void
}) {
  return (
    <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
      {options.map((name) => (
        <option key={name} value={name}>
          {name}
        </option>
      ))}
    </select>
  )
}

export default function Forge() {
  const {
    items,
    connectors,
    log,
    applyItems,
    applyConnectors,
    applyCells,
    pushLog,
    beginUndoable,
    undo,
    provenanceKpiId,
    formulaDrafts,
  } = useWorkspace()
  // Sheets without data stay listed: each one explains why it is empty.
  const sheets = items.filter((it) => it.type === 'source' || it.type === 'golden')
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const tableParam = searchParams.get('table')

  const [activeId, setActiveId] = useState<string | null>(tableParam)
  const active =
    sheets.find((t) => t.id === activeId) ?? sheets.find((t) => readableCells(t)) ?? sheets[0] ?? null
  const activeIdResolved = active?.id ?? null
  const cells = readableCells(active)
  const ready = cells !== undefined

  // Only a new ?table= moves the user; afterwards the tab they pick stays.
  useEffect(() => {
    if (tableParam) setActiveId(tableParam)
  }, [tableParam])

  useEffect(() => {
    if (activeId === null) setActiveId(activeIdResolved)
  }, [activeId, activeIdResolved])

  const { headers, rows } = useMemo(() => tableFromCells(cells), [cells])

  const [selected, setSelected] = useState<Sel>({ r: 0, c: 0 })
  const [draft, setDraftState] = useState<Draft | null>(null)
  const draftRef = useRef<Draft | null>(null)
  const setDraft = useCallback((next: Draft | null) => {
    draftRef.current = next
    setDraftState(next)
  }, [])

  const [filters, setFilters] = useState<Record<number, string>>({})
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  /** Why the last typed value was refused — kept apart so a tool result cannot hide it. */
  const [cellError, setCellError] = useState<string | null>(null)
  const [rangeEnd, setRangeEnd] = useState<Sel | null>(null)
  const anchorRef = useRef<Sel | null>(null)
  const draggingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [forgeTool, setForgeTool] = useState<string>('Select')
  const [form, setForm] = useState<ToolForm>(EMPTY_FORM)
  const patchForm = (patch: Partial<ToolForm>) => setForm((prev) => ({ ...prev, ...patch }))
  const formulaRef = useRef<HTMLInputElement>(null)
  const [aiJournal, setAiJournal] = useState<{ title: string; detail: string } | null>({
    title: 'Filtrer Km > 100',
    detail: 'Proposition déterministe (fixture) — accepter applique le filtre sur la feuille active.',
  })

  const scope = active?.text ?? 'Forge'
  const showFilter = ready && forgeTool === 'Filter'

  useEffect(() => {
    anchorRef.current = null
    setRangeEnd(null)
    setFilters({})
    setForgeTool('Select')
  }, [activeIdResolved])

  const activeFilters = useMemo(
    () =>
      Object.entries(filters)
        .map(([ci, v]) => ({ ci: Number(ci), text: v.trim() }))
        .filter(({ ci, text }) => text !== '' && ci < headers.length),
    [filters, headers],
  )

  /** Indices into `rows` after column filters — never materialize 350k wrapper objects. */
  const filteredIndices = useMemo(() => {
    if (!activeFilters.length) return null as number[] | null
    const out: number[] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!
      const ok = activeFilters.every(({ ci, text }) =>
        String(row[ci] ?? '')
          .toLowerCase()
          .includes(text.toLowerCase()),
      )
      if (ok) out.push(i)
    }
    return out
  }, [rows, activeFilters])

  const filteredCount = filteredIndices?.length ?? rows.length

  const FORGE_ROW_H = 28
  const FORGE_OVERSCAN = 14
  const gridRef = useRef<HTMLDivElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportH, setViewportH] = useState(480)

  useEffect(() => {
    const el = gridRef.current
    if (!el) return
    const sync = () => {
      setViewportH(el.clientHeight || 480)
      setScrollTop(el.scrollTop)
    }
    sync()
    const ro = new ResizeObserver(sync)
    ro.observe(el)
    return () => ro.disconnect()
  }, [activeIdResolved, ready, showFilter])

  const virtStart = Math.max(0, Math.floor(scrollTop / FORGE_ROW_H) - FORGE_OVERSCAN)
  const virtEnd = Math.min(
    filteredCount,
    Math.ceil((scrollTop + viewportH) / FORGE_ROW_H) + FORGE_OVERSCAN,
  )
  const visibleRows: Array<{ row: string[]; dataIndex: number; id: string }> = []
  for (let vi = virtStart; vi < virtEnd; vi += 1) {
    const dataIndex = filteredIndices ? filteredIndices[vi]! : vi
    const row = rows[dataIndex]
    if (!row) continue
    visibleRows.push({ row, dataIndex, id: `row-${dataIndex}` })
  }
  const topPad = virtStart * FORGE_ROW_H
  const bottomPad = Math.max(0, (filteredCount - virtEnd) * FORGE_ROW_H)

  /** Write the typed value where it was typed, whatever is selected or open now. */
  const commitDraft = useCallback(() => {
    const typed = draftRef.current
    if (!typed) return
    setDraft(null)
    const table = getWorkspace().items.find((it) => it.id === typed.tableId)
    const tableCells = readableCells(table)
    const row = tableCells?.[typed.r + 1]
    const column = tableCells?.[0]?.[typed.c]
    if (!table || !tableCells || !row || column === undefined) return
    const before = row[typed.c] ?? ''
    const text = typed.text.trim()
    // Untouched, or really the same: removing a space is a change.
    if (typed.text === before || text === before) return
    if (table.formulas?.some((f) => f.column === column)) {
      setCellError(`« ${column} » est calculée : changez sa formule, pas une cellule`)
      return
    }
    const reason = lockedCellReason(tableCells, typed.r, column, table.joinFanout)
    if (reason) {
      // The key belongs to the main table, the copied values to the other one.
      const file = isFanoutKey(column, table.joinFanout) ? table.joinReport?.main : table.joinReport?.other
      setCellError(file ? `${reason} (${file})` : reason)
      return
    }
    beginUndoable(`${cellRef(typed.r, typed.c)} : « ${before} » → « ${text} »`)
    const next = tableCells.slice()
    next[typed.r + 1] = tableCells[0]!.map((_, i) => (i === typed.c ? text : (row[i] ?? '')))
    const earlier = table.formulas ?? []
    const { cells: filled, fanout, formulas } = refreshFormulas({
      cells: next,
      fanout: table.joinFanout,
      formulas: earlier,
    })
    applyCells(table.id, filled, fanout, formulas)
    // The edit may have broken, or repaired, a calculated row.
    const changed = formulas.filter((f) => f.note !== earlier.find((b) => b.column === f.column)?.note)
    if (changed.length > 0) {
      setStatusMsg(changed.map((f) => `« ${f.column} » : ${f.note ?? 'toutes les lignes ont un résultat'}`).join(' · '))
    }
  }, [applyCells, beginUndoable, setDraft])

  // Leaving the page while typing fires no blur.
  useEffect(() => commitDraft, [commitDraft])

  const runForgeOn = useCallback(
    (tableId: string, forge: ForgeRequest) => {
      commitDraft()
      const table = getWorkspace().items.find((it) => it.id === tableId)
      const tableCells = readableCells(table)
      if (!table || !tableCells) {
        setStatusMsg(table ? emptySheetMessage(table) : NO_TABLE)
        return null
      }
      const result = engineDispatch({
        op: 'forge',
        cells: tableCells,
        forge,
        fanout: table.joinFanout,
        formulas: table.formulas,
        notes: table.joinedNotes,
      })
      if (!result.ok || result.op !== 'forge') {
        setStatusMsg(result.log)
        pushLog(result.log)
        return null
      }
      if (result.tool === 'Select' || (result.tool === 'Filter' && result.affectedRows === 0)) {
        setStatusMsg(result.tool === 'Filter' ? 'Filtre : aucune ligne à retirer' : null)
        return result
      }
      beginUndoable(result.log)
      // SUM only reads the table: writing it back would drop or set Forge locks for nothing.
      if (result.cells !== tableCells) {
        applyCells(table.id, result.cells, result.fanout, result.formulas ?? table.formulas)
      }

      if (result.kpi) {
        const kpiItem: BoardItem = {
          id: allocId('k'),
          type: 'kpi',
          x: table.x + 220,
          y: table.y + 40,
          w: KPI_W,
          h: KPI_H,
          text: result.kpi.title,
          measure: result.kpi.measure,
          spark: [20, 28, 24, 35, 30, 42, 38, 45],
          chartKind: 'spark',
          kpiReady: true,
          kpiAgg: result.kpi.agg,
          kpiColumn: result.kpi.column,
          kpiNumerator: result.kpi.numerator,
          kpiDenominator: result.kpi.denominator,
          kpiSkippedWarning: result.kpi.skippedWarning,
        }
        const connector: Connector = {
          id: allocId('c'),
          type: 'connector',
          fromId: table.id,
          toId: kpiItem.id,
        }
        // Arrow first: a KPI computed without one would log « Reliez ce bloc à une feuille ».
        applyConnectors([...getWorkspace().connectors, connector])
        applyItems([...getWorkspace().items, kpiItem])
        pushLog(`KPI « ${result.kpi.title} » = ${result.kpi.measure}`)
      }

      if (result.measure) {
        setStatusMsg(result.log)
      } else if (forge.tool === 'IF' || forge.tool === 'Formula') {
        const done = `Colonne « ${forge.targetColumn.trim()} » remplie (${result.afterRows} lignes)`
        setStatusMsg(result.note ? `${done} · ${result.note}` : done)
      } else {
        const done = `${TOOL_LABELS[result.tool]} : ${result.beforeRows} → ${result.afterRows} lignes`
        setStatusMsg(result.note ? `${done} · ${result.note}` : done)
      }
      return result
    },
    [applyCells, applyConnectors, applyItems, beginUndoable, commitDraft, pushLog],
  )

  useEffect(() => {
    window.__cutknotForge = {
      listTables: () =>
        workspaceTables().map((t) => ({
          id: t.id,
          name: t.text,
          type: t.type as 'source' | 'golden',
          rowCount: Math.max(0, (t.cells?.length ?? 1) - 1),
        })),
      run: (tableId, forge) => {
        const result = runForgeOn(tableId, forge)
        if (!result) throw new Error('Forge run failed')
        return {
          beforeRows: result.beforeRows,
          afterRows: result.afterRows,
          log: result.log,
          measure: result.measure ?? result.kpi?.measure,
        }
      },
      setActive: (id) => {
        setActiveId(id)
      },
    }
    return () => {
      delete window.__cutknotForge
    }
  }, [runForgeOn])

  const selectedLive = liveSel(selected, rows.length, headers.length)
  const selectedValue = selectedLive ? (rows[selectedLive.r]?.[selectedLive.c] ?? '') : ''
  const selectedFormula = active?.formulas?.find((f) => f.column === headers[selectedLive?.c ?? -1])
  const barText =
    draft &&
    draft.tableId === activeIdResolved &&
    draft.r === selectedLive?.r &&
    draft.c === selectedLive.c
      ? draft.text
      : selectedFormula
        ? `=${selectedFormula.formula}`
        : selectedValue

  const typedDraft = (column: string): FormulaDraft | undefined => {
    const drafts = formulaDrafts.filter((d) => d.table === activeIdResolved)
    const own = drafts.find((d) => d.column === column)
    if (own || column !== '') return own
    // Typed for a calculated column that is gone since, after « Annuler » for instance.
    return drafts.find((d) => !active?.formulas?.some((f) => f.column === d.column))
  }
  /** What the form shows for a column: the text being typed, or else its formula as it is now. */
  const formulaDraft = (column: string): FormulaDraft => {
    const own = active?.formulas?.find((f) => f.column === column)
    return (
      typedDraft(column) ?? {
        table: activeIdResolved,
        column,
        formula: own?.formula ?? '',
        target: own?.column ?? freeName(headers),
      }
    )
  }
  const openFormula = formulaDraft(form.formulaOf)
  const otherDrafts = (column: string) => {
    const typed = typedDraft(column)
    return formulaDrafts.filter((d) => d !== typed)
  }
  const editFormula = (patch: Partial<FormulaDraft>, column = form.formulaOf) =>
    setFormulaDrafts([...otherDrafts(column), { ...formulaDraft(column), ...patch, column }])

  const onBarChange = (field: HTMLInputElement, how: { composing?: boolean; deleting?: boolean } = {}) => {
    if (!activeIdResolved || !selectedLive) return
    const text = field.value
    const caret = field.selectionStart ?? text.length
    setCellError(null)
    // A file may hold text such as ="00123": only a « = » just typed starts a formula. An accent
    // being composed stays here until it is complete.
    const starts =
      selectedFormula || !barText.trimStart().startsWith('=') || (text.trim() === '=' && !how.deleting)
    if (starts && !how.composing && text.trimStart().startsWith('=')) {
      // As in Excel, « = » starts a formula — here for the whole column.
      const from = text.indexOf('=') + 1
      const column = selectedFormula?.column ?? ''
      const start = () => {
        setDraft(null)
        openTool('Formula', column)
        patchForm({ formulaOf: column })
        // The bar changes this column, whatever name was typed in the form for it.
        if (column && typedDraft(column)) editFormula({ target: column }, column)
      }
      typeInField(() => formulaRef.current, start, text.slice(from), Math.max(0, caret - from))
      return
    }
    setDraft({ ...selectedLive, tableId: activeIdResolved, text })
  }

  const onBarKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      e.currentTarget.blur()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setDraft(null)
      e.currentTarget.blur()
    }
  }

  /** The grid cancels mousedown (drag selection), so the focused field gets no blur by itself. */
  const leaveField = () => {
    commitDraft()
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }

  const selectCell = (r: number, c: number, asAnchor: boolean) => {
    setSelected({ r, c })
    if (asAnchor) {
      anchorRef.current = { r, c }
      setRangeEnd(null)
    }
  }

  const onCellMouseDown = (e: ReactMouseEvent, dataIndex: number, c: number) => {
    leaveField()
    if (e.shiftKey && (anchorRef.current || selectedLive)) {
      if (!anchorRef.current) anchorRef.current = selectedLive
      selectCell(dataIndex, c, false)
      setRangeEnd(null)
      return
    }
    selectCell(dataIndex, c, true)
    draggingRef.current = true
    setDragging(true)
  }

  const onColLetterMouseDown = (e: ReactMouseEvent, ci: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (forgeTool === 'Formula' && formulaRef.current) {
      insertInField(formulaRef.current, columnToken(headers[ci]!))
      return
    }
    leaveField()
    if (filteredCount === 0) return
    const first = filteredIndices ? filteredIndices[0]! : 0
    const last = filteredIndices ? filteredIndices[filteredCount - 1]! : rows.length - 1
    const multiRows = first !== last
    const a = anchorRef.current ?? selectedLive
    if (e.shiftKey && a) {
      anchorRef.current = { r: first, c: a.c }
      selectCell(first, ci, false)
      setRangeEnd(multiRows || a.c !== ci ? { r: last, c: ci } : null)
      return
    }
    selectCell(first, ci, true)
    if (multiRows) setRangeEnd({ r: last, c: ci })
  }

  const onRowNumMouseDown = (e: ReactMouseEvent, dataIndex: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    leaveField()
    const lastC = headers.length - 1
    if (lastC < 0) return
    const a = anchorRef.current ?? selectedLive
    if (e.shiftKey && a) {
      anchorRef.current = { r: a.r, c: 0 }
      selectCell(dataIndex, 0, false)
      setRangeEnd(a.r !== dataIndex || lastC > 0 ? { r: dataIndex, c: lastC } : null)
      return
    }
    selectCell(dataIndex, 0, true)
    if (lastC > 0) setRangeEnd({ r: dataIndex, c: lastC })
  }

  const onCellMouseEnter = (dataIndex: number, c: number) => {
    if (!draggingRef.current) return
    setRangeEnd({ r: dataIndex, c })
  }

  useEffect(() => {
    const endDrag = () => {
      if (!draggingRef.current) return
      draggingRef.current = false
      setDragging(false)
    }
    window.addEventListener('mouseup', endDrag)
    return () => window.removeEventListener('mouseup', endDrag)
  }, [])

  const switchFile = (id: string) => {
    commitDraft()
    setActiveId(id)
    setStatusMsg(null)
  }

  const addFile = async () => {
    if (sourceCount(items) >= MAX_SOURCES) {
      setStatusMsg('Max 10 Sources')
      return
    }
    const loaded = await pickCsvFile()
    if (!loaded) return
    if (loaded.error || !loaded.cells) {
      setStatusMsg(loaded.error ?? 'Fichier illisible')
      pushLog(`Erreur « ${loaded.name} »`)
      return
    }
    const dims = sourceDims('chip', loaded.name)
    // An import is an action too: otherwise undoing the previous one would erase it unseen.
    beginUndoable(`Forge import « ${loaded.name} »: ${Math.max(0, loaded.cells.length - 1)} lignes`)
    const current = getWorkspace().items
    const blank: BoardItem = {
      id: allocId('s'),
      type: 'source',
      x: 16,
      y: 16 + sourceCount(current) * 48,
      w: dims.w,
      h: dims.h,
      text: loaded.name || EMPTY_SOURCE_LABEL,
      view: 'chip',
    }
    const item = applyCsvToSource(blank, loaded)
    applyItems([...current, item])
    setActiveId(item.id)
    setStatusMsg(null)
  }

  const rangeEndLive = liveSel(rangeEnd, rows.length, headers.length)
  const anchorLive = liveSel(anchorRef.current, rows.length, headers.length) ?? selectedLive
  const rangeOther = rangeEndLive ?? selectedLive
  const bounds =
    selectedLive && anchorLive && rangeOther ? rangeBounds(anchorLive, rangeOther) : null
  const isMultiRange = Boolean(bounds && (bounds.r0 !== bounds.r1 || bounds.c0 !== bounds.c1))

  const columns = [...new Set(headers)]
  const formulaOf = new Map(active?.formulas?.map((f) => [f.column, `= ${f.formula}`]))
  const needsNumbers = forgeTool === 'SUM' || forgeTool === 'GroupBy'
  const numericColumns = needsNumbers ? [...new Set(numericColumnNames(cells))] : []

  /** Open a tool's form, filled in from the selected column. Nothing runs before « Appliquer ». */
  const openTool = (tool: string, column = headers[selectedLive?.c ?? 0] ?? '') => {
    // Clicking the open tool again must not erase the formula being typed.
    if (tool === 'Formula' && forgeTool === 'Formula') return
    commitDraft()
    setStatusMsg(null)
    if (tool !== 'Filter') setFilters({})
    if (tool === 'Formula') patchForm({ formulaOf: active?.formulas?.some((f) => f.column === column) ? column : '' })
    const numeric = tool === 'SUM' || tool === 'GroupBy' ? numericColumnNames(cells) : []
    patchForm({
      column,
      value: column,
      category:
        tool === 'GroupBy' && numeric.includes(column)
          ? (headers.find((h) => /zone|région|region|cat|type/i.test(h)) ?? '')
          : column,
    })
    setForgeTool(tool)
  }

  const closeTool = () => {
    setFilters({})
    if (forgeTool === 'Formula') setFormulaDrafts(otherDrafts(form.formulaOf))
    setForgeTool('Select')
  }

  const buildRequest = (): ForgeRequest | string => {
    switch (forgeTool) {
      case 'Filter':
        if (activeFilters.length === 0) return 'Filtre vide : tapez un texte sous une colonne'
        return {
          tool: 'Filter',
          predicates: activeFilters.map(({ ci, text }) => ({ column: headers[ci]!, contains: text })),
        }
      case 'Sort':
        return { tool: 'Sort', column: pick(form.column, columns), direction: form.direction }
      case 'SUM':
        if (numericColumns.length === 0) return 'Aucune colonne de nombres'
        return { tool: 'SUM', column: pick(form.column, numericColumns) }
      case 'GroupBy': {
        const categoryColumn = pick(form.category, columns)
        if (form.agg !== 'count' && numericColumns.length === 0) return 'Aucune colonne de nombres'
        return {
          tool: 'GroupBy',
          categoryColumn,
          valueColumn: form.agg === 'count' ? categoryColumn : pick(form.value, numericColumns),
          agg: form.agg,
        }
      }
      case 'Formula':
        return { tool: 'Formula', formula: openFormula.formula, targetColumn: openFormula.target }
      case 'IF': {
        const targetColumn = form.target.trim()
        if (!targetColumn) return 'Donnez un nom à la colonne à remplir'
        if (!form.thenValue.trim() && !form.elseValue.trim()) return 'Remplissez « alors » ou « sinon »'
        const ordered = form.operator !== '=' && form.operator !== '!='
        if (ordered && parseNumber(form.compare) === null) return 'Entrez un nombre à comparer'
        return {
          tool: 'IF',
          condition: {
            column: pick(form.column, columns),
            operator: form.operator,
            value: form.compare.trim(),
          },
          thenValue: form.thenValue.trim(),
          elseValue: form.elseValue.trim(),
          targetColumn,
        }
      }
      default:
        return { tool: 'Select' }
    }
  }

  const applyTool = (e?: FormEvent) => {
    e?.preventDefault()
    commitDraft()
    if (!activeIdResolved) return
    const request = buildRequest()
    if (typeof request === 'string') {
      setStatusMsg(request)
      return
    }
    if (runForgeOn(activeIdResolved, request)) closeTool()
  }

  const undoLatest = useCallback(() => {
    commitDraft()
    setStatusMsg(undoLast() ? 'Annulé' : 'Rien à annuler')
  }, [commitDraft])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const editingText = tag === 'INPUT' || tag === 'TEXTAREA' || Boolean(target?.isContentEditable)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        if (editingText) return
        e.preventDefault()
        undoLatest()
        return
      }
      if (e.key === 'Escape' && !editingText && tag !== 'SELECT') {
        e.preventDefault()
        navigate('/board')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate, undoLatest])

  const widItems = log.slice(0, 12).map((entry) => ({
    id: entry.id,
    t: entry.t,
    a: entry.a,
    state: entry.state,
  }))
  const dayLabel = nowHHMM()
  // Worked out from the table on screen: saved positions would be wrong after a sort.
  const highlightRows = useMemo(() => {
    const kpi = items.find((it) => it.id === provenanceKpiId)
    const sheet = kpi && inboundSheet(kpi.id, items, connectors)
    return kpi && sheet && sheet.id === activeIdResolved ? new Set(kpiRows(kpi, sheet)) : null
  }, [items, connectors, provenanceKpiId, activeIdResolved])
  const statusText = [cellError, statusMsg].filter(Boolean).join(' · ')

  return (
    <Shell3
      hideTools
      center={
        <section
          className="panel forge-zoom"
          data-testid="forge-zoom"
          onMouseDownCapture={() => setCellError(null)}
        >
          <div className="forge-zoom-header">
            <div className="forge-zoom-title" data-testid="forge-zoom-title">
              MODE ZOOM · {active?.text ?? 'Feuille propre'} (édition directe)
            </div>
            <fieldset className="forge-tools" disabled={!ready}>
              <Tools
                pill
                variant="forge"
                tools={FORGE_TOOLS}
                active={forgeTool}
                onSelect={(tool) => openTool(tool)}
              />
            </fieldset>
            <button
              type="button"
              className="forge-back-btn"
              data-testid="forge-annuler"
              disabled={undoableEntries().length === 0}
              title="Annuler la dernière action (Ctrl+Z)"
              onClick={undoLatest}
            >
              Annuler
            </button>
            <button
              type="button"
              className="forge-back-btn"
              data-testid="retour-canevas"
              onClick={() => navigate('/board')}
            >
              ← Retour au canevas
            </button>
          </div>
          {ready && forgeTool !== 'Select' && (
            <form className="forge-context-bar" data-testid="forge-context-bar" onSubmit={applyTool}>
              <span className="ctx-label">{TOOL_LABELS[forgeTool as ForgeRequest['tool']]}</span>
              {forgeTool === 'Filter' && <span>Tapez un texte sous une ou plusieurs colonnes</span>}
              {forgeTool === 'Sort' && (
                <>
                  <ColumnSelect
                    label="Colonne à trier"
                    value={pick(form.column, columns)}
                    options={columns}
                    onChange={(column) => patchForm({ column })}
                  />
                  <select
                    aria-label="Ordre"
                    value={form.direction}
                    onChange={(e) => patchForm({ direction: e.target.value as SortDir })}
                  >
                    <option value="asc">Croissant</option>
                    <option value="desc">Décroissant</option>
                  </select>
                </>
              )}
              {forgeTool === 'SUM' &&
                (numericColumns.length === 0 ? (
                  <span>Aucune colonne de nombres</span>
                ) : (
                  <ColumnSelect
                    label="Colonne à additionner"
                    value={pick(form.column, numericColumns)}
                    options={numericColumns}
                    onChange={(column) => patchForm({ column })}
                  />
                ))}
              {forgeTool === 'Formula' && cells && (
                <FormulaFields
                  cells={cells}
                  formulas={active?.formulas}
                  formula={openFormula.formula}
                  target={openFormula.target}
                  targetNote={
                    !headers.includes(openFormula.target.trim())
                      ? null
                      : active?.formulas?.some((f) => f.column === openFormula.target.trim())
                        ? '(sa formule sera changée)'
                        : '(sera remplacée)'
                  }
                  fieldRef={formulaRef}
                  onFormula={(formula) => editFormula({ formula })}
                  onTarget={(target) => editFormula({ target })}
                />
              )}
              {forgeTool === 'IF' && (
                <>
                  <ColumnSelect
                    label="Colonne à tester"
                    value={pick(form.column, columns)}
                    options={columns}
                    onChange={(column) => patchForm({ column })}
                  />
                  <select
                    aria-label="Comparaison"
                    value={form.operator}
                    onChange={(e) => patchForm({ operator: e.target.value as IfOperator })}
                  >
                    {Object.entries(IF_OPERATORS).map(([operator, label]) => (
                      <option key={operator} value={operator}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Valeur à comparer"
                    placeholder="valeur"
                    value={form.compare}
                    onChange={(e) => patchForm({ compare: e.target.value })}
                  />
                  <span>alors</span>
                  <input
                    aria-label="Valeur si vrai"
                    value={form.thenValue}
                    onChange={(e) => patchForm({ thenValue: e.target.value })}
                  />
                  <span>sinon</span>
                  <input
                    aria-label="Valeur si faux"
                    value={form.elseValue}
                    onChange={(e) => patchForm({ elseValue: e.target.value })}
                  />
                  <span>dans la colonne</span>
                  <input
                    aria-label="Colonne à remplir"
                    value={form.target}
                    onChange={(e) => patchForm({ target: e.target.value })}
                  />
                  {headers.includes(form.target.trim()) && <span>(sera remplacée)</span>}
                </>
              )}
              {forgeTool === 'GroupBy' && (
                <>
                  <ColumnSelect
                    label="Colonne de regroupement"
                    value={pick(form.category, columns)}
                    options={columns}
                    onChange={(category) => patchForm({ category })}
                  />
                  <select
                    aria-label="Calcul"
                    value={form.agg}
                    onChange={(e) => patchForm({ agg: e.target.value as GroupByAgg })}
                  >
                    {Object.entries(AGG_LABELS).map(([agg, label]) => (
                      <option key={agg} value={agg}>
                        {label}
                      </option>
                    ))}
                  </select>
                  {form.agg !== 'count' &&
                    (numericColumns.length === 0 ? (
                      <span>Aucune colonne de nombres</span>
                    ) : (
                      <ColumnSelect
                        label="Colonne à calculer"
                        value={pick(form.value, numericColumns)}
                        options={numericColumns}
                        onChange={(value) => patchForm({ value })}
                      />
                    ))}
                </>
              )}
              <button type="submit" className="primary" data-testid="forge-appliquer">
                Appliquer
              </button>
              <button
                type="button"
                data-testid="forge-effacer"
                onClick={() => {
                  closeTool()
                  setStatusMsg(null)
                }}
              >
                Effacer
              </button>
            </form>
          )}
          <div className="forge-zoom-body">
            <div className="forge-zoom-sheet">
              <div className="lab-toolbar">
                <div className="file-tabs" role="tablist" aria-label="Feuilles">
                  {sheets.map((f) => (
                    <button
                      key={f.id}
                      type="button"
                      role="tab"
                      aria-selected={f.id === activeIdResolved}
                      className={`file-tab${f.id === activeIdResolved ? ' active' : ''}`}
                      data-testid={`forge-tab-${f.id}`}
                      onClick={() => switchFile(f.id)}
                    >
                      {f.text}
                    </button>
                  ))}
                  <button
                    className="file-tab-import"
                    type="button"
                    data-testid="forge-import"
                    onClick={() => void addFile()}
                    title="Importer un fichier"
                  >
                    + Importer
                  </button>
                </div>
              </div>
              {statusText && (
                <div className="status-strip" role="status" data-testid="forge-status">
                  {statusText}
                </div>
              )}
              {!ready ? (
                <div className="forge-empty" data-testid="forge-empty">
                  {active ? emptySheetMessage(active) : NO_TABLE}
                </div>
              ) : (
                <>
                  <div className="formula-bar">
                    <span className="fx">fx</span>
                    <span className="cell-ref">
                      {selectedLive ? cellRef(selectedLive.r, selectedLive.c) : '—'}
                    </span>
                    {isMultiRange && bounds && (
                      <span className="range-ref">
                        {cellRef(bounds.r0, bounds.c0)}:{cellRef(bounds.r1, bounds.c1)}
                      </span>
                    )}
                    <input
                      value={barText}
                      disabled={!selectedLive}
                      onChange={(e) => {
                        const { isComposing, inputType } = e.nativeEvent as InputEvent
                        onBarChange(e.target, {
                          composing: isComposing,
                          deleting: inputType?.startsWith('delete'),
                        })
                      }}
                      onCompositionEnd={(e) => onBarChange(e.currentTarget)}
                      onKeyDown={onBarKey}
                      onBlur={commitDraft}
                      aria-label="Contenu de la cellule"
                    />
                  </div>
                  <div
                    className="grid-wrap"
                    ref={gridRef}
                    data-testid="forge-grid"
                    onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
                  >
                    <div className="forge-rowcount" data-testid="forge-rowcount">
                      {filteredCount.toLocaleString('fr-FR')} ligne{filteredCount === 1 ? '' : 's'}
                      {filteredIndices ? ` sur ${rows.length.toLocaleString('fr-FR')} (aperçu, « Appliquer » pour garder)` : ''}
                    </div>
                    <table
                      className={`sheet${dragging ? ' is-dragging' : ''}${showFilter ? ' has-filter' : ''}`}
                      data-testid="forge-sheet"
                    >
                      <thead>
                        <tr>
                          <th className="corner" />
                          {headers.map((_, ci) => (
                            <th
                              key={`L-${ci}`}
                              className={`col-letter${bounds && ci >= bounds.c0 && ci <= bounds.c1 ? ' in-sel' : ''}`}
                              onMouseDown={(e) => onColLetterMouseDown(e, ci)}
                            >
                              {colLetter(ci)}
                            </th>
                          ))}
                        </tr>
                        <tr>
                          <th className="corner" />
                          {headers.map((label, ci) => (
                            <th
                              key={`H-${ci}`}
                              title={formulaOf.get(label)}
                              className={`col-head${bounds && ci >= bounds.c0 && ci <= bounds.c1 ? ' in-sel' : ''}`}
                              onMouseDown={(e) => onColLetterMouseDown(e, ci)}
                              onDoubleClick={(e) => {
                                e.preventDefault()
                                if (forgeTool === 'Formula') return
                                openTool('Sort', label)
                              }}
                            >
                              {label}
                            </th>
                          ))}
                        </tr>
                        {showFilter && (
                          <tr className="filter-row">
                            <th className="corner" />
                            {headers.map((_, ci) => (
                              <th key={`F-${ci}`}>
                                <input
                                  className="filter-input"
                                  placeholder="contient…"
                                  value={filters[ci] ?? ''}
                                  onChange={(e) =>
                                    setFilters((prev) => ({ ...prev, [ci]: e.target.value }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') applyTool()
                                  }}
                                />
                              </th>
                            ))}
                          </tr>
                        )}
                      </thead>
                      <tbody>
                        {topPad > 0 && (
                          <tr className="virt-spacer" aria-hidden data-testid="virt-spacer-top">
                            <td
                              colSpan={Math.max(1, headers.length + 1)}
                              style={{ height: topPad, padding: 0, border: 'none' }}
                            />
                          </tr>
                        )}
                        {visibleRows.map(({ row, dataIndex, id }) => {
                          const rowInSel = Boolean(bounds && dataIndex >= bounds.r0 && dataIndex <= bounds.r1)
                          const isProv = highlightRows?.has(dataIndex)
                          const statusIdx = headers.findIndex((h) => /statut|status/i.test(h))
                          const statusVal = statusIdx >= 0 ? (row[statusIdx] ?? '') : ''
                          const ifWarn = /à vérifier|a verifier|warn|ko/i.test(statusVal)
                          return (
                            <tr
                              key={id}
                              data-row-index={dataIndex}
                              className={
                                [isProv ? 'provenance-row' : '', ifWarn ? 'if-warn' : '']
                                  .filter(Boolean)
                                  .join(' ') || undefined
                              }
                              data-provenance={isProv ? '1' : undefined}
                              data-if-warn={ifWarn ? '1' : undefined}
                            >
                              <td
                                className={`rownum${rowInSel ? ' in-sel' : ''}`}
                                onMouseDown={(e) => onRowNumMouseDown(e, dataIndex)}
                              >
                                {dataIndex + 1}
                              </td>
                              {headers.map((label, ci) => {
                                const isSel = selectedLive?.r === dataIndex && selectedLive?.c === ci
                                const inRange = Boolean(
                                  bounds &&
                                    dataIndex >= bounds.r0 &&
                                    dataIndex <= bounds.r1 &&
                                    ci >= bounds.c0 &&
                                    ci <= bounds.c1 &&
                                    isMultiRange,
                                )
                                const isStatus = /statut|status/i.test(label)
                                const isComputed = formulaOf.has(label) || /\/|€\/km|ratio/i.test(label)
                                const statusClass = isStatus
                                  ? /ok|valid/i.test(row[ci] ?? '')
                                    ? 'status-ok'
                                    : /vérif|warn|ko/i.test(row[ci] ?? '')
                                      ? 'status-warn'
                                      : ''
                                  : ''
                                return (
                                  <td
                                    key={ci}
                                    title={formulaOf.has(label) ? row[ci] : undefined}
                                    className={[
                                      isSel ? 'selected' : '',
                                      inRange ? 'in-range' : '',
                                      isComputed ? 'is-computed' : '',
                                      statusClass,
                                    ]
                                      .filter(Boolean)
                                      .join(' ')}
                                    onMouseDown={(e) => {
                                      if (e.button !== 0) return
                                      e.preventDefault()
                                      onCellMouseDown(e, dataIndex, ci)
                                    }}
                                    onMouseEnter={() => onCellMouseEnter(dataIndex, ci)}
                                  >
                                    {formulaOf.has(label) ? shortNumber(row[ci] ?? '') : (row[ci] ?? '')}
                                  </td>
                                )
                              })}
                            </tr>
                          )
                        })}
                        {bottomPad > 0 && (
                          <tr className="virt-spacer" aria-hidden data-testid="virt-spacer-bottom">
                            <td
                              colSpan={Math.max(1, headers.length + 1)}
                              style={{ height: bottomPad, padding: 0, border: 'none' }}
                            />
                          </tr>
                        )}
                        {filteredCount === 0 && (
                          <tr>
                            <td className="rownum">—</td>
                            <td
                              colSpan={Math.max(1, headers.length)}
                              style={{ color: 'var(--muted)', padding: 12 }}
                            >
                              {headers.length === 0 ? 'Table vide' : filteredIndices ? 'Aucune ligne ne correspond au filtre' : 'Aucune ligne'}
                            </td>
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                  <div className="forge-zoom-note">
                    Toute modification ici met aussitôt à jour les flèches, le KPI et le graphe sur le canevas.
                  </div>
                </>
              )}
            </div>
            <aside className="forge-journal-wrap">
              <WhatIveDone
                journal
                scope={scope}
                day={dayLabel}
                items={widItems}
                onUndo={(id) => {
                  if (undo(id)) setStatusMsg('Annulé')
                }}
              />
              {aiJournal && (
                <div className="ai-journal-card" data-testid="ai-journal-proposal">
                  <h4>IA · Proposition : {aiJournal.title}</h4>
                  <p>{aiJournal.detail}</p>
                  <div className="ai-journal-actions">
                    <button
                      type="button"
                      className="accept"
                      data-testid="ai-accept"
                      disabled={!ready}
                      onClick={() => {
                        openTool('Filter')
                        setAiJournal(null)
                        pushLog('IA · Filtrer Km > 100 (accepté)')
                        setStatusMsg('Proposition acceptée')
                      }}
                    >
                      Accepter
                    </button>
                    <button
                      type="button"
                      className="refuse"
                      data-testid="ai-refuse"
                      onClick={() => {
                        setAiJournal(null)
                        pushLog('IA · Proposition refusée')
                      }}
                    >
                      Refuser
                    </button>
                  </div>
                </div>
              )}
            </aside>
          </div>
        </section>
      }
      wid={<div />}
      footer={
        <Footer
          placeholder="Demande à l'IA une action sur les données…"
          action={
            <Link className="btn primary" to="/board">
              ← Retour au canevas
            </Link>
          }
        />
      }
    />
  )
}
