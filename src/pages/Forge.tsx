import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { pickCsvFile } from '../board/files.ts'
import {
  EMPTY_SOURCE_LABEL,
  KPI_H,
  KPI_W,
  MAX_SOURCES,
  inboundSourceArrows,
  sourceCount,
  sourceDims,
  type BoardItem,
  type Connector,
} from '../board/model.ts'
import { Footer, FORGE_TOOLS, Shell3, Tools, WhatIveDone } from '../components/Shell'
import { engineDispatch } from '../engine/index.ts'
import type { ForgeRequest } from '../engine/types.ts'
import { allocId, getWorkspace, workspaceTables } from '../workspace/store.ts'
import { useWorkspace } from '../workspace/useWorkspace.ts'

type Sel = { id: string; r: number; c: number }
type SortDir = 'asc' | 'desc'

const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'

function colLetter(i: number) {
  return LETTERS[i] ?? `C${i}`
}

function nowHHMM() {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

function fmtCell(v: string): string {
  return v
}

function cellRef(r: number, c: number) {
  return `${colLetter(c)}${r + 1}`
}

function liveSel(sel: Sel | null, rowCount: number): Sel | null {
  if (!sel) return null
  if (sel.r < 0 || sel.r >= rowCount) return { ...sel, r: Math.max(0, Math.min(sel.r, rowCount - 1)) }
  return sel
}

function rangeBounds(a: Sel, b: Sel) {
  return {
    r0: Math.min(a.r, b.r),
    r1: Math.max(a.r, b.r),
    c0: Math.min(a.c, b.c),
    c1: Math.max(a.c, b.c),
  }
}

function tableFromItem(item: BoardItem): { headers: string[]; rows: string[][] } {
  const cells = item.cells ?? []
  const headers = (cells[0] ?? []).map((h) => h)
  const rows = cells.slice(1).map((row) => headers.map((_, i) => row[i] ?? ''))
  return { headers, rows }
}

function cellsFromTable(headers: string[], rows: string[][]): string[][] {
  return [headers, ...rows.map((row) => headers.map((_, i) => row[i] ?? ''))]
}

export default function Forge() {
  const {
    items,
    log,
    applyItems,
    applyConnectors,
    applyCells,
    pushLog,
    tables,
    beginUndoable,
    undo,
    provenanceRows,
    provenanceKpiId,
  } = useWorkspace()
  const forgeTables = tables()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const tableParam = searchParams.get('table')

  const [activeId, setActiveId] = useState<string | null>(null)
  const active = forgeTables.find((t) => t.id === activeId) ?? forgeTables[0] ?? null
  const activeIdResolved = active?.id ?? null

  useEffect(() => {
    if (tableParam && forgeTables.some((t) => t.id === tableParam)) {
      setActiveId(tableParam)
      return
    }
    if (!activeIdResolved) {
      setActiveId(null)
      return
    }
    if (activeId !== activeIdResolved) setActiveId(activeIdResolved)
  }, [activeId, activeIdResolved, tableParam, forgeTables])

  const { headers, rows } = useMemo(
    () => (active ? tableFromItem(active) : { headers: [] as string[], rows: [] as string[][] }),
    [active],
  )

  const [selected, setSelected] = useState<Sel | null>(null)
  const [barText, setBarText] = useState('')
  const committedBar = useRef('')
  const selectedRef = useRef<Sel | null>(null)
  const barTextRef = useRef('')
  selectedRef.current = selected
  barTextRef.current = barText

  const [showFilter, setShowFilter] = useState(false)
  const [filters, setFilters] = useState<Record<number, string>>({})
  const [statusMsg, setStatusMsg] = useState<string | null>(null)
  const skipBlurCommit = useRef(false)
  const [rangeEnd, setRangeEnd] = useState<Sel | null>(null)
  const anchorRef = useRef<Sel | null>(null)
  const draggingRef = useRef(false)
  const [dragging, setDragging] = useState(false)
  const [forgeTool, setForgeTool] = useState<string>('Select')
  const [aiJournal, setAiJournal] = useState<{ title: string; detail: string } | null>({
    title: 'Filtrer Km > 100',
    detail: 'Proposition déterministe (fixture) — accepter applique le filtre sur la feuille active.',
  })

  const scope = active?.text ?? 'Forge'

  const syncSelectionToSheet = useCallback(
    (nextHeaders: string[], nextRows: string[][]) => {
      if (nextRows.length === 0 || nextHeaders.length === 0) {
        selectedRef.current = null
        anchorRef.current = null
        setSelected(null)
        setRangeEnd(null)
        setBarText('')
        barTextRef.current = ''
        committedBar.current = ''
        return
      }
      const prev = selectedRef.current
      const r = prev && prev.r < nextRows.length ? prev.r : 0
      const c = prev && prev.c < nextHeaders.length ? prev.c : 0
      const nextSel: Sel = { id: `row-${r}`, r, c }
      selectedRef.current = nextSel
      anchorRef.current = nextSel
      setSelected(nextSel)
      setRangeEnd(null)
      const shown = nextRows[r]?.[c] ?? ''
      setBarText(shown)
      barTextRef.current = shown
      committedBar.current = shown
    },
    [],
  )

  useEffect(() => {
    syncSelectionToSheet(headers, rows)
    setFilters({})
    setShowFilter(false)
    setStatusMsg(null)
    // Only when switching active table
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeIdResolved])

  /** Indices into `rows` after column filters — never materialize 350k wrapper objects. */
  const filteredIndices = useMemo(() => {
    const activeFilters = Object.entries(filters).filter(([, v]) => v.trim())
    if (!activeFilters.length) return null as number[] | null
    const out: number[] = []
    for (let i = 0; i < rows.length; i += 1) {
      const row = rows[i]!
      const ok = activeFilters.every(([ci, q]) =>
        String(row[Number(ci)] ?? '')
          .toLowerCase()
          .includes(q.trim().toLowerCase()),
      )
      if (ok) out.push(i)
    }
    return out
  }, [rows, filters])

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
  }, [activeIdResolved, showFilter])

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

  const runForgeOn = useCallback(
    (tableId: string, forge: ForgeRequest) => {
      const table = getWorkspace().items.find((it) => it.id === tableId)
      if (!table?.cells) {
        setStatusMsg('Aucune table — importez un CSV sur le Board ou via Ajouter')
        return null
      }
      const result = engineDispatch({
        op: 'forge',
        cells: table.cells,
        forge,
        fanout: table.joinFanout,
      })
      if (!result.ok || result.op !== 'forge') {
        setStatusMsg(result.log)
        pushLog(result.log)
        return null
      }
      beginUndoable(result.log, forge.tool === 'GroupBy' || forge.tool === 'Filter' ? 'current' : 'done')
      applyCells(table.id, result.cells)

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
        const live = getWorkspace()
        applyItems([...live.items, kpiItem])
        const goldenId =
          table.type === 'golden'
            ? table.id
            : live.items.find(
                (item) =>
                  item.type === 'golden' &&
                  inboundSourceArrows(item.id, live.items, live.connectors).some(
                    (source) => source.id === table.id,
                  ),
              )?.id
        if (goldenId) {
          const connector: Connector = {
            id: allocId('c'),
            type: 'connector',
            fromId: goldenId,
            toId: kpiItem.id,
          }
          applyConnectors([...getWorkspace().connectors, connector])
        }
        pushLog(`KPI « ${result.kpi.title} » = ${result.kpi.measure}`)
      }

      if (result.measure) {
        setStatusMsg(result.log)
      } else {
        setStatusMsg(`${result.tool}: ${result.beforeRows} → ${result.afterRows} lignes`)
      }
      return result
    },
    [applyCells, applyConnectors, applyItems, beginUndoable, pushLog],
  )

  const runForge = useCallback(
    (forge: ForgeRequest) => {
      if (!activeIdResolved) {
        setStatusMsg('Aucune table — importez un CSV sur le Board ou via Ajouter')
        return null
      }
      return runForgeOn(activeIdResolved, forge)
    },
    [activeIdResolved, runForgeOn],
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

  const commitToCell = useCallback(
    (sel: Sel, text: string) => {
      if (!active?.cells) return false
      const trimmed = text.trim()
      if (trimmed === committedBar.current.trim()) return false
      const headersNow = active.cells[0] ?? []
      const body = active.cells.slice(1).map((row) => headersNow.map((_, i) => row[i] ?? ''))
      if (sel.r < 0 || sel.r >= body.length || sel.c < 0 || sel.c >= headersNow.length) return false
      body[sel.r]![sel.c] = trimmed
      committedBar.current = trimmed
      beginUndoable(`Edited ${colLetter(sel.c)}${sel.r + 1} (${body.length} → ${body.length} lignes)`)
      applyCells(active.id, cellsFromTable(headersNow, body))
      return true
    },
    [active, applyCells, beginUndoable],
  )

  const applyBar = useCallback(() => {
    const sel = selectedRef.current
    if (!sel) return
    commitToCell(sel, barTextRef.current)
  }, [commitToCell])

  const onBarKey = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault()
      applyBar()
      ;(e.target as HTMLInputElement).blur()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      setBarText(committedBar.current)
      barTextRef.current = committedBar.current
      ;(e.target as HTMLInputElement).blur()
    }
  }

  const onBarBlur = () => {
    if (skipBlurCommit.current) {
      skipBlurCommit.current = false
      return
    }
    applyBar()
  }

  const prepareSelectionMouseDown = (cur: Sel | null) => {
    skipBlurCommit.current = true
    if (cur) commitToCell(cur, barTextRef.current)
  }

  const selectCell = useCallback(
    (dataIndex: number, c: number, opts?: { asAnchor?: boolean; updateBar?: boolean }) => {
      const asAnchor = opts?.asAnchor !== false
      const updateBar = opts?.updateBar !== false
      const shown = rows[dataIndex]?.[c] ?? ''
      const nextSel: Sel = { id: `row-${dataIndex}`, r: dataIndex, c }
      if (updateBar) {
        selectedRef.current = nextSel
        setSelected(nextSel)
        setBarText(shown)
        barTextRef.current = shown
        committedBar.current = shown
      }
      if (asAnchor) {
        anchorRef.current = nextSel
        setRangeEnd(null)
      }
      return nextSel
    },
    [rows],
  )

  const onCellMouseDown = (e: ReactMouseEvent, dataIndex: number, c: number) => {
    const cur = selectedRef.current
    const same = cur && cur.r === dataIndex && cur.c === c
    if (!same && cur) prepareSelectionMouseDown(cur)
    else skipBlurCommit.current = true

    if (e.shiftKey && (anchorRef.current || cur)) {
      if (!anchorRef.current && cur) anchorRef.current = cur
      selectCell(dataIndex, c, { asAnchor: false, updateBar: true })
      setRangeEnd(null)
      return
    }
    selectCell(dataIndex, c, { asAnchor: true, updateBar: true })
    draggingRef.current = true
    setDragging(true)
  }

  const onColLetterMouseDown = (e: ReactMouseEvent, ci: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    if (filteredCount === 0) return
    const cur = selectedRef.current
    prepareSelectionMouseDown(cur)
    const first = filteredIndices ? filteredIndices[0]! : 0
    const last = filteredIndices ? filteredIndices[filteredCount - 1]! : rows.length - 1
    const multiRows = first !== last
    if (e.shiftKey && (anchorRef.current || cur)) {
      if (!anchorRef.current && cur) anchorRef.current = cur
      const a = anchorRef.current!
      anchorRef.current = { id: `row-${first}`, r: first, c: a.c }
      selectCell(first, ci, { asAnchor: false, updateBar: true })
      setRangeEnd(multiRows || a.c !== ci ? { id: `row-${last}`, r: last, c: ci } : null)
      return
    }
    selectCell(first, ci, { asAnchor: true, updateBar: true })
    if (multiRows) setRangeEnd({ id: `row-${last}`, r: last, c: ci })
  }

  const onRowNumMouseDown = (e: ReactMouseEvent, dataIndex: number) => {
    if (e.button !== 0) return
    e.preventDefault()
    const lastC = headers.length - 1
    if (lastC < 0) return
    const cur = selectedRef.current
    prepareSelectionMouseDown(cur)
    if (e.shiftKey && (anchorRef.current || cur)) {
      if (!anchorRef.current && cur) anchorRef.current = cur
      const a = anchorRef.current!
      anchorRef.current = { id: a.id, r: a.r, c: 0 }
      selectCell(dataIndex, 0, { asAnchor: false, updateBar: true })
      setRangeEnd(a.r !== dataIndex || lastC > 0 ? { id: `row-${dataIndex}`, r: dataIndex, c: lastC } : null)
      return
    }
    selectCell(dataIndex, 0, { asAnchor: true, updateBar: true })
    if (lastC > 0) setRangeEnd({ id: `row-${dataIndex}`, r: dataIndex, c: lastC })
  }

  const onCellMouseEnter = (dataIndex: number, c: number) => {
    if (!draggingRef.current) return
    setRangeEnd({ id: `row-${dataIndex}`, r: dataIndex, c })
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

  const applyFilters = () => {
    if (!active) return
    const predicates = Object.entries(filters)
      .filter(([, v]) => v.trim())
      .map(([ci, v]) => ({
        column: headers[Number(ci)] ?? colLetter(Number(ci)),
        contains: v.trim(),
      }))
    runForge({ tool: 'Filter', predicates })
    setFilters({})
    setShowFilter(false)
  }

  const clearFilters = () => {
    setFilters({})
    runForge({ tool: 'Filter', predicates: [] })
    setShowFilter(false)
  }

  const doSort = (colIndex: number, direction: SortDir) => {
    const column = headers[colIndex]
    if (!column) return
    runForge({ tool: 'Sort', column, direction })
  }

  const onSortBtn = () => {
    const col = selected?.c ?? 0
    doSort(col, 'asc')
  }

  const doSum = () => {
    const col = selected?.c ?? -1
    const column = col >= 0 ? headers[col] : undefined
    if (!column) {
      setStatusMsg('SUM — sélectionnez une colonne numérique')
      return
    }
    runForge({ tool: 'SUM', column })
  }

  const doGroupBy = () => {
    const valueCol = selected?.c ?? -1
    const valueColumn = valueCol >= 0 ? headers[valueCol] : undefined
    const categoryColumn =
      headers.find((h) => /zone|région|region|cat|type/i.test(h)) ?? headers[0]
    if (!valueColumn || !categoryColumn) {
      setStatusMsg('GroupBy — sélectionnez une colonne numérique (catégorie auto)')
      return
    }
    runForge({
      tool: 'GroupBy',
      categoryColumn,
      valueColumn,
      agg: 'sum',
    })
  }

  const doIf = () => {
    const kmIdx = headers.findIndex((h) => /^km$/i.test(h))
    const targetCol = kmIdx >= 0 ? kmIdx : selected?.c ?? 0
    const column = headers[targetCol]
    if (!column) {
      setStatusMsg('IF — aucune colonne')
      return
    }
    runForge({
      tool: 'IF',
      condition: { column, operator: '>', value: 150 },
      thenValue: 'long',
      elseValue: 'short',
      targetColumn: 'Trajet',
    })
  }

  const switchFile = (id: string) => {
    setActiveId(id)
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
    const cells = loaded.cells
    const dims = sourceDims('chip', loaded.name)
    const current = getWorkspace().items
    const item: BoardItem = {
      id: allocId('s'),
      type: 'source',
      x: 16,
      y: 16 + sourceCount(current) * 48,
      w: dims.w,
      h: dims.h,
      text: loaded.name || EMPTY_SOURCE_LABEL,
      view: 'chip',
      cells,
      filePath: loaded.filePath,
    }
    applyItems([...current, item])
    pushLog(`Forge import « ${loaded.name} »: ${Math.max(0, cells.length - 1)} lignes`)
    setActiveId(item.id)
    setStatusMsg(null)
  }

  const selectedLive = liveSel(selected, rows.length)
  const rangeEndLive = liveSel(rangeEnd, rows.length)
  const anchorLive = liveSel(anchorRef.current, rows.length) ?? selectedLive
  const rangeOther = rangeEndLive ?? selectedLive
  const bounds =
    selectedLive && anchorLive && rangeOther ? rangeBounds(anchorLive, rangeOther) : null
  const isMultiRange = Boolean(bounds && (bounds.r0 !== bounds.r1 || bounds.c0 !== bounds.c1))

  const onForgeTool = (t: string) => {
    setForgeTool(t)
    if (t === 'Select') {
      setShowFilter(false)
      return
    }
    if (t === 'Filter') {
      setShowFilter(true)
      return
    }
    if (t === 'Sort') {
      onSortBtn()
      return
    }
    if (t === 'SUM') {
      doSum()
      return
    }
    if (t === 'IF') {
      doIf()
      return
    }
    if (t === 'GroupBy') {
      doGroupBy()
      return
    }
  }

  const applyActiveTool = () => {
    if (forgeTool === 'Filter' || showFilter) {
      applyFilters()
      return
    }
    if (forgeTool === 'Sort') {
      onSortBtn()
      return
    }
    if (forgeTool === 'SUM') {
      doSum()
      return
    }
    if (forgeTool === 'IF') {
      doIf()
      return
    }
    if (forgeTool === 'GroupBy') {
      doGroupBy()
    }
  }

  const clearActiveTool = () => {
    if (forgeTool === 'Filter' || showFilter) {
      clearFilters()
      return
    }
    setForgeTool('Select')
    setShowFilter(false)
    setStatusMsg(null)
  }

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const typing = tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(target?.isContentEditable)
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault()
        const latest = log.find((entry) => entry.id && entry.state === 'done')
        if (latest?.id && undo(latest.id)) setStatusMsg('Annulé')
        return
      }
      if (e.key === 'Escape' && !typing) {
        e.preventDefault()
        navigate('/board')
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [log, navigate, undo])

  const forgeActiveTool = showFilter && forgeTool === 'Filter' ? 'Filter' : forgeTool
  const showContextBar = forgeActiveTool !== 'Select'

  const widItems = log.slice(0, 12).map((entry) => ({
    id: entry.id,
    t: entry.t,
    a: entry.a,
    state: entry.state,
  }))
  const dayLabel = nowHHMM()
  const highlightRows = provenanceKpiId ? new Set(provenanceRows) : null

  return (
    <Shell3
      hideTools
      center={
        <section className="panel forge-zoom" data-testid="forge-zoom">
          <div className="forge-zoom-header">
            <div className="forge-zoom-title" data-testid="forge-zoom-title">
              MODE ZOOM · {active?.text ?? 'Feuille propre'} (édition directe)
            </div>
            <Tools
              pill
              variant="forge"
              tools={FORGE_TOOLS}
              active={forgeActiveTool}
              onSelect={onForgeTool}
            />
            <button
              type="button"
              className="forge-back-btn"
              data-testid="retour-canevas"
              onClick={() => navigate('/board')}
            >
              ← Retour au canevas
            </button>
          </div>
          {showContextBar && (
            <div className="forge-context-bar" data-testid="forge-context-bar">
              <span className="ctx-label">
                {forgeActiveTool === 'Filter'
                  ? 'Filtre'
                  : forgeActiveTool === 'GroupBy'
                    ? 'Grouper par'
                    : forgeActiveTool}
              </span>
              <button
                type="button"
                className="primary"
                data-testid="forge-appliquer"
                onClick={applyActiveTool}
              >
                Appliquer
              </button>
              <button type="button" data-testid="forge-effacer" onClick={clearActiveTool}>
                Effacer
              </button>
            </div>
          )}
          <div className="forge-zoom-body">
            <div className="forge-zoom-sheet">
              <div className="lab-toolbar">
                <div className="file-tabs" role="tablist" aria-label="Feuilles">
                  {forgeTables.map((f) => (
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
              {!active ? (
                <div className="status-strip">
                  Aucune Source/Golden — importez un CSV sur le Board ou via Ajouter path/fichier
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
                      onChange={(e) => {
                        setBarText(e.target.value)
                        barTextRef.current = e.target.value
                      }}
                      onKeyDown={onBarKey}
                      onBlur={onBarBlur}
                      aria-label="Formula bar"
                    />
                  </div>
                  {statusMsg && <div className="status-strip">{statusMsg}</div>}
                  <div
                    className="grid-wrap"
                    ref={gridRef}
                    data-testid="forge-grid"
                    onScroll={(e) => setScrollTop((e.target as HTMLDivElement).scrollTop)}
                  >
                    <div className="forge-rowcount" data-testid="forge-rowcount">
                      {filteredCount.toLocaleString('fr-FR')} ligne{filteredCount === 1 ? '' : 's'}
                      {filteredIndices ? ` (filtrées sur ${rows.length.toLocaleString('fr-FR')})` : ''}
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
                              className={`col-head${bounds && ci >= bounds.c0 && ci <= bounds.c1 ? ' in-sel' : ''}`}
                              onMouseDown={(e) => onColLetterMouseDown(e, ci)}
                              onDoubleClick={(e) => {
                                e.preventDefault()
                                doSort(ci, 'asc')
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
                                  placeholder="contains…"
                                  value={filters[ci] ?? ''}
                                  onChange={(e) =>
                                    setFilters((prev) => ({ ...prev, [ci]: e.target.value }))
                                  }
                                  onKeyDown={(e) => {
                                    if (e.key === 'Enter') applyFilters()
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
                          const ifWarn =
                            /à vérifier|a verifier|warn|ko/i.test(statusVal) ||
                            (statusIdx < 0 &&
                              headers.some(
                                (h, hi) =>
                                  /€\/km|eur\/km|cout.*km/i.test(h) &&
                                  parseFloat((row[hi] ?? '').replace(',', '.')) > 1.3,
                              ))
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
                                const isComputed = /\/|€\/km|ratio/i.test(label)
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
                                    {fmtCell(row[ci] ?? '')}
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
                              {headers.length === 0 ? 'Empty table' : 'No rows match filters'}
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
                      onClick={() => {
                        setShowFilter(true)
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
