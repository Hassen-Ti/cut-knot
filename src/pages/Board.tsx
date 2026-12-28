import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { applyCsvToSource, cellsFingerprint, kpiRows, notesAfterJoin } from '../board/compute.ts'
import {
  droppedCsvFiles,
  loadedCsvFromFile,
  openTextFile,
  pickCsvFile,
  readCsvFromPath,
  saveTextFile,
  type LoadedCsv,
} from '../board/files.ts'
import {
  CHART_H,
  CHART_W,
  CHIP_H,
  EMPTY_SOURCE_LABEL,
  KPI_H,
  KPI_W,
  MAX_SOURCES,
  MINI_PREVIEW_ROWS,
  ZOOM_STEP,
  bezierConnectorPath,
  canvasPoint,
  clampZoom,
  chipWidth,
  fileBaseName,
  goldenDims,
  connectorRefusal,
  inboundSheet,
  isEditableType,
  isToggleable,
  miniPreviewColumns,
  rectsIntersect,
  rowCountOf,
  snap,
  sourceCount,
  sourceDims,
  type BoardItem,
  type Connector,
  type ItemType,
  type SourceView,
} from '../board/model.ts'
import {
  BOARD_TOOL_SHORTCUTS,
  BOARD_TOOLS,
  Footer,
  Shell3,
  Tools,
  WhatIveDone,
  useHeaderActions,
  type BoardToolName,
  type ToolName,
} from '../components/Shell'
import { ChartBoundary, ChartSvg } from '../components/ChartSvg'
import { findJoinKey, KPI_AGG_LABELS, KPI_AGGS, isKpiAgg, numericColumnNames, parseCsv } from '../csv/index.ts'
import { AiProposal } from '../components/AiProposal'
import type { AiAction } from '../ai/actions'
import {
  CHART_KIND_LABELS,
  CHART_KINDS,
  engineDispatch,
  exportGoldenCsv,
  exportKpiSummaryCsv,
  isChartKind,
  type ChartKind,
} from '../engine/index.ts'
import { PICKER_CHART_KINDS } from '../engine/charts.ts'
import { notesOn, readerOf, refreshFormulas } from '../formula/columns.ts'
import {
  allocId,
  applyWorkspaceConnectors,
  applyWorkspaceItems,
  beginUndoable,
  fileChecked,
  getWorkspace,
  hasUnsavedWork,
  markProjectSaved,
  resetWorkspace,
  setWorkspaceItemsRaw,
  undoLast,
  undoableEntries,
} from '../workspace/store.ts'
import { flagChangedFiles } from '../workspace/fileWatch.ts'
import { useWorkspace } from '../workspace/useWorkspace.ts'

function kpiFormulaLabel(item: BoardItem): string {
  if (item.kpiAgg === 'ratio') {
    const num = item.kpiNumerator ?? '€'
    const den = item.kpiDenominator ?? 'Km'
    return `SUM(${num}) / SUM(${den})`
  }
  if (item.kpiAgg === 'sum') return `SUM(${item.kpiColumn ?? '…'})`
  if (item.kpiAgg === 'mean') return `AVG(${item.kpiColumn ?? '…'})`
  if (item.kpiAgg === 'count') return `COUNT(${item.kpiColumn ?? '…'})`
  return KPI_AGG_LABELS[item.kpiAgg ?? 'mean'] ?? 'KPI'
}

function isComputedHeader(header: string): boolean {
  const h = header.toLowerCase()
  return h.includes('/') || h.includes('€/km') || h.includes('eur/km') || h.includes('ratio')
}

function cellClass(header: string, value: string): string {
  const parts: string[] = []
  if (isComputedHeader(header)) parts.push('is-computed')
  const trimmed = value.trim()
  if (
    trimmed !== '' &&
    (/^-?\d/.test(trimmed) || /[€$%]/.test(trimmed) || /^\(?-?\d[\d\s\u00a0\u202f]*([.,]\d+)?\)?$/.test(trimmed))
  ) {
    parts.push('is-num', 'num')
  }
  return parts.join(' ')
}

const PROJECT_FILTERS = [
  { name: 'Cut Knot', extensions: ['cutknot'] },
  { name: 'Tous les fichiers', extensions: ['*'] },
]

const ITEM_CREATED: Record<Exclude<ItemType, 'arrow'>, string> = {
  source: 'Source ajoutée',
  golden: 'Golden ajoutée',
  kpi: 'KPI ajouté',
  chart: 'Graphe ajouté',
}

const plural = (n: number, one: string, many: string) => `${n} ${n > 1 ? many : one}`

const shortList = (names: string[]) =>
  names.length > 5 ? `${names.slice(0, 5).join(', ')} et ${names.length - 5} autres` : names.join(', ')

/** First free place going down from (x, y), so that new blocks never cover existing ones. */
function freeSpot(items: BoardItem[], x: number, y: number, w: number, h: number) {
  let top = y
  while (items.some((it) => rectsIntersect({ x, y: top, w, h: h + 16 }, it))) top += CHIP_H + 20
  return { x, y: top }
}

/** What an arrow really does, or nothing when it feeds nothing yet. */
function connectorLabel(from: BoardItem, to: BoardItem, items: BoardItem[], connectors: Connector[]) {
  if (to.type === 'golden') {
    return from.type === 'source' && to.joinReport ? `Jointure · ${to.joinReport.key}` : ''
  }
  if (inboundSheet(to.id, items, connectors)?.id !== from.id) return ''
  if (to.type === 'kpi') return to.kpiAgg && to.measure !== '—' ? KPI_AGG_LABELS[to.kpiAgg] : ''
  if (to.type !== 'chart' || !to.chartSeries?.labels.length) return ''
  return to.chartKind === 'histogram' ? (to.chartValueColumn ?? '') : `Par ${to.chartCategoryColumn ?? '…'}`
}

/** A saved column that left the sheet stays visible, marked as missing. */
function ColumnSelect({
  label,
  value,
  columns,
  onPick,
}: {
  label: string
  value: string | undefined
  columns: string[]
  onPick: (column: string) => void
}) {
  return (
    <select aria-label={label} title={label} value={value ?? ''} onChange={(ev) => onPick(ev.target.value)}>
      <option value="" disabled>
        {label}
      </option>
      {value && !columns.includes(value) && (
        <option value={value} disabled>
          {value} (absente)
        </option>
      )}
      {columns.map((col, i) => (
        <option key={i} value={col}>
          {col}
        </option>
      ))}
    </select>
  )
}

/** Why a Golden is empty, or what its join did. */
function GoldenStatus({ item }: { item: BoardItem }) {
  if (item.error) {
    return (
      <div className="board-source-error" data-testid="golden-error">
        {item.error}
      </div>
    )
  }
  if (!item.cells) return <div className="board-golden-hint">Reliez une ou deux Sources</div>
  const report = item.joinReport
  if (!report) return null
  return (
    <div className="board-join-report" data-testid="join-report">
      <span title="Toutes ses lignes sont gardées">Table principale : {report.main}</span>
      <span title={`Colonne qui relie « ${report.main} » et « ${report.other} »`}>Clé : {report.key}</span>
      {report.duplicates > 0 && (
        <span title={`Lignes de « ${report.other} » qui avaient la même clé`}>
          {plural(report.duplicates, 'ligne à clé en double additionnée', 'lignes à clé en double additionnées')}
        </span>
      )}
      {(report.mergedCodes ?? 0) > 0 && (
        <span
          className="is-warning"
          title={`« ${report.other} » : nombres d'une colonne de codes, répétés sur plusieurs lignes de même clé`}
        >
          {plural(report.mergedCodes ?? 0, 'code répété, écrit une seule fois', 'codes répétés, écrits une seule fois')}
        </span>
      )}
      {(report.ignored ?? 0) > 0 && (
        <span className="is-warning" title={`Texte trouvé dans « ${report.other} » parmi les nombres à additionner`}>
          {plural(report.ignored ?? 0, 'valeur non numérique ignorée', 'valeurs non numériques ignorées')}
        </span>
      )}
      <span data-testid="zero-loss">
        <span title={`Lignes de « ${report.main} » sans ligne correspondante dans « ${report.other} »`}>
          {report.unmatched} sans correspondance
        </span>
        {' · '}
        <span title={`Lignes de « ${report.other} » que « ${report.main} » n'utilise pas`}>
          {plural(report.unused, 'non utilisée', 'non utilisées')}
        </span>
      </span>
      {item.fanoutWarning && (
        <span
          className="is-warning"
          title={`Une ligne de « ${report.other} » sert à plusieurs lignes de « ${report.main} » ; les calculs ne la comptent qu'une fois`}
        >
          Clé répétée : valeurs recopiées, comptées une fois
        </span>
      )}
    </div>
  )
}

function makeSource(x: number, y: number, alt: boolean, text = EMPTY_SOURCE_LABEL): BoardItem {
  const dims = sourceDims('chip', text)
  return {
    id: allocId('s'),
    type: 'source',
    x: snap(x, alt),
    y: snap(y, alt),
    w: dims.w,
    h: dims.h,
    text,
    view: 'chip',
  }
}

function makeGolden(x: number, y: number, alt: boolean): BoardItem {
  const dims = goldenDims('chip', 'Feuille propre (Golden)')
  return {
    id: allocId('g'),
    type: 'golden',
    x: snap(x, alt),
    y: snap(y, alt),
    w: dims.w,
    h: dims.h,
    text: 'Feuille propre (Golden)',
    view: 'chip',
  }
}

function makeKpi(x: number, y: number, alt: boolean): BoardItem {
  return {
    id: allocId('k'),
    type: 'kpi',
    x: snap(x, alt),
    y: snap(y, alt),
    w: KPI_W,
    h: KPI_H,
    text: 'Nouveau KPI',
    measure: '—',
    spark: [20, 28, 24, 35, 30, 42, 38, 45],
    chartKind: 'spark',
  }
}

function makeItem(type: ItemType, x: number, y: number, alt = false): BoardItem {
  if (type === 'golden') return makeGolden(x, y, alt)
  if (type === 'kpi') return makeKpi(x, y, alt)
  if (type === 'chart') return makeChart(x, y, alt)
  return makeSource(x, y, alt)
}

function makeChart(x: number, y: number, alt: boolean): BoardItem {
  return {
    id: allocId('ch'),
    type: 'chart',
    x: snap(x, alt),
    y: snap(y, alt),
    w: CHART_W,
    h: CHART_H,
    text: 'Graphe',
    chartKind: 'bar_vertical',
  }
}

export default function Board() {
  const {
    items,
    connectors,
    log,
    comments,
    pushLog,
    undo,
    addComment,
    setKpiProvenance,
    clearKpiProvenance,
    provenanceKpiId,
    provenanceRows,
    exportJson,
    importJson,
  } = useWorkspace()
  const navigate = useNavigate()
  const setHeaderActions = useHeaderActions()
  const [tool, setTool] = useState<ToolName>('Select')
  const [selectedIds, setSelectedIds] = useState<string[]>([])
  const [editingId, setEditingId] = useState<string | null>(null)
  const [marquee, setMarquee] = useState<{ x: number; y: number; w: number; h: number } | null>(null)
  const [connectorDraft, setConnectorDraft] = useState<string | null>(null)
  const [spaceDown, setSpaceDown] = useState(false)
  const [zoom, setZoom] = useState(1)
  const [dropTargetId, setDropTargetId] = useState<string | 'canvas' | null>(null)
  const [message, setMessage] = useState<{ text: string; error: boolean } | null>(null)
  /** Cards grow with their content: arrows use the height on screen, not the saved one. */
  const [heights, setHeights] = useState<Record<string, number>>({})
  const [aiUnconfigured, setAiUnconfigured] = useState(false)
  const [aiProposal, setAiProposal] = useState<{
    response: { proposal: unknown; deterministic: boolean; unconfigured?: boolean }
    availableColumns: string[]
    targetSourceId: string
  } | null>(null)

  const dragRef = useRef<{
    mode: 'move' | 'marquee' | 'pan' | 'retarget'
    startX: number
    startY: number
    origScrollLeft: number
    origScrollTop: number
    origins: Record<string, { x: number; y: number }>
    moved: boolean
    /** Undo point already taken for this drag. */
    logged?: boolean
    count: number
    connectorId?: string
    end?: 'from' | 'to'
  } | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null)
  const editRef = useRef<HTMLDivElement>(null)
  const editStartRef = useRef('')
  const fileInputRef = useRef<HTMLInputElement>(null)
  /** One save / open / export at a time. */
  const fileBusyRef = useRef(false)
  const clickToggleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items
  const connectorsRef = useRef(connectors)
  connectorsRef.current = connectors
  const selectedRef = useRef(selectedIds)
  selectedRef.current = selectedIds
  const marqueeRef = useRef(marquee)
  marqueeRef.current = marquee

  // A click still waiting to see if it is a double one must not write old tables from another page.
  useEffect(
    () => () => {
      if (clickToggleTimer.current) clearTimeout(clickToggleTimer.current)
    },
    [],
  )

  /** Keep refs aligned with the store for synchronous harness / IPC callers. */
  const syncRefsFromStore = useCallback(() => {
    const snap = getWorkspace()
    itemsRef.current = snap.items
    connectorsRef.current = snap.connectors
  }, [])

  const applyItems = useCallback(
    (next: BoardItem[]) => {
      applyWorkspaceItems(next)
      syncRefsFromStore()
    },
    [syncRefsFromStore],
  )

  const applyConnectors = useCallback(
    (next: Connector[]) => {
      applyWorkspaceConnectors(next)
      syncRefsFromStore()
    },
    [syncRefsFromStore],
  )

  /** Errors stay until dismissed; the rest fades out. */
  const notify = useCallback(
    (text: string, error = false) => {
      setMessage({ text, error })
      if (error) pushLog(text)
    },
    [pushLog],
  )

  useEffect(() => {
    if (!message || message.error) return
    const timer = setTimeout(() => setMessage(null), 6000)
    return () => clearTimeout(timer)
  }, [message])

  const addItem = useCallback(
    (type: Exclude<ItemType, 'arrow'>, x: number, y: number, alt = false) => {
      beginUndoable(ITEM_CREATED[type])
      const item = makeItem(type, x, y, alt)
      applyItems([...itemsRef.current, item])
      return item.id
    },
    [applyItems],
  )

  const patchItem = useCallback(
    (label: string, id: string, patch: (item: BoardItem) => Partial<BoardItem>) => {
      beginUndoable(label)
      applyItems(itemsRef.current.map((item) => (item.id === id ? { ...item, ...patch(item) } : item)))
    },
    [applyItems],
  )

  /** Shows why a Golden just became unusable; the reason also stays on its card. */
  const notifyGolden = useCallback(
    (id: string) => {
      const golden = itemsRef.current.find((it) => it.id === id)
      if (golden?.type === 'golden' && golden.error) notify(golden.error)
    },
    [notify],
  )

  /** Returns the id of the new arrow, or of the one that already links these blocks. */
  const connect = useCallback(
    (fromId: string, toId: string): string => {
      const refusal = connectorRefusal(itemsRef.current, connectorsRef.current, fromId, toId)
      if (refusal) {
        notify(refusal)
        return connectorsRef.current.find((c) => c.fromId === fromId && c.toId === toId)?.id ?? ''
      }
      beginUndoable('Flèche ajoutée')
      const id = allocId('c')
      applyConnectors([...connectorsRef.current, { id, type: 'connector', fromId, toId }])
      notifyGolden(toId)
      return id
    },
    [applyConnectors, notify, notifyGolden],
  )

  const retarget = useCallback(
    (id: string, from?: string, to?: string) => {
      const arrow = connectorsRef.current.find((c) => c.id === id)
      if (!arrow) return
      const fromId = from ?? arrow.fromId
      const toId = to ?? arrow.toId
      if (fromId === arrow.fromId && toId === arrow.toId) return
      const refusal = connectorRefusal(itemsRef.current, connectorsRef.current, fromId, toId, id)
      if (refusal) {
        notify(refusal)
        return
      }
      beginUndoable('Flèche déplacée')
      applyConnectors(connectorsRef.current.map((c) => (c.id === id ? { ...c, fromId, toId } : c)))
      notifyGolden(toId)
    },
    [applyConnectors, notify, notifyGolden],
  )

  const undoAction = useCallback(() => {
    const last = getWorkspace().log.find((entry) => entry.id === undoableEntries()[0])
    dragRef.current = null
    if (!undoLast()) {
      notify('Rien à annuler')
      return
    }
    syncRefsFromStore()
    notify(last ? `Annulé : ${last.a}` : 'Annulé')
  }, [notify, syncRefsFromStore])

  const applyCsv = useCallback(
    (id: string, loaded: LoadedCsv) => {
      const before = itemsRef.current.find((item) => item.id === id)
      patchItem(`Import « ${loaded.name} »`, id, (item) =>
        applyCsvToSource(item, loaded),
      )
      if (loaded.error) {
        notify(`« ${loaded.name} » : ${loaded.error}`, true)
        return
      }
      if (loaded.filePath) fileChecked(id, loaded.filePath)
      // The same file, read again over cells changed by hand.
      const edited =
        before?.cells && before.fileKey !== undefined && before.fileKey !== cellsFingerprint(before.cells)
      if (edited && before.filePath === loaded.filePath) {
        notify(`Vos modifications sur « ${loaded.name} » ont été remplacées par le fichier (Ctrl+Z pour les retrouver)`)
        return
      }
      // Only what was said about this file: another error may still be waiting.
      setMessage((m) => (m?.error && m.text.startsWith(`« ${loaded.name} » :`) ? null : m))
    },
    [patchItem, notify],
  )

  /** One Source per file, in a single undo step. `replaceId`: Source that takes the first file. */
  const importFiles = async (files: File[], x: number, y: number, replaceId?: string) => {
    const supported = droppedCsvFiles(files)
    const loaded: LoadedCsv[] = []
    if (supported.length > 0) setMessage({ text: 'Lecture en cours…', error: false })
    const room = MAX_SOURCES - sourceCount(itemsRef.current) + (replaceId ? 1 : 0)
    for (const file of supported.slice(0, Math.max(0, room))) loaded.push(await loadedCsvFromFile(file))

    let next = itemsRef.current
    const imported: string[] = []
    const ids: string[] = []
    for (const [index, csv] of loaded.entries()) {
      const target = index === 0 ? next.find((it) => it.id === replaceId) : undefined
      // The Board may have changed while the files were read.
      if (!target && sourceCount(next) >= MAX_SOURCES) break
      imported.push(csv.name)
      if (target) {
        next = next.map((it) => (it.id === target.id ? applyCsvToSource(it, csv) : it))
        ids.push(target.id)
        continue
      }
      const spot = freeSpot(next, x, y, chipWidth(csv.name), CHIP_H)
      const item = applyCsvToSource(makeSource(spot.x, spot.y, false, csv.name), csv)
      next = [...next, item]
      ids.push(item.id)
    }
    if (ids.length > 0) {
      beginUndoable(imported.length === 1 ? `Import « ${imported[0]} »` : `Import de ${imported.length} fichiers`)
      applyItems(next)
      setSelectedIds(ids)
    }

    const problems = loaded
      .slice(0, imported.length)
      .filter((csv) => csv.error)
      .map((csv) => `« ${csv.name} » : ${csv.error}`)
    const unsupported = files.filter((file) => !supported.includes(file)).map((file) => file.name)
    if (unsupported.length > 0) problems.push(`Ignoré, ni CSV ni XLSX : ${shortList(unsupported)}`)
    const over = supported.slice(imported.length).map((file) => file.name)
    if (over.length > 0) problems.push(`Ignoré, ${MAX_SOURCES} Sources au maximum : ${shortList(over)}`)
    if (problems.length > 0) notify(problems.join('\n'), true)
    else setMessage(null)
  }

  const chooseCsv = useCallback(
    async (id: string) => {
      const loaded = await pickCsvFile()
      if (!loaded) return
      applyCsv(id, loaded)
    },
    [applyCsv],
  )

  const reloadSource = useCallback(
    async (id: string) => {
      const item = itemsRef.current.find((row) => row.id === id)
      if (!item?.filePath) return
      const loaded = await readCsvFromPath(item.filePath)
      applyCsv(id, loaded)
    },
    [applyCsv],
  )

  useEffect(() => {
    if (editingId && editRef.current) {
      editStartRef.current = editRef.current.textContent ?? ''
      editRef.current.focus()
      const range = document.createRange()
      range.selectNodeContents(editRef.current)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
  }, [editingId])

  const commitEdit = useCallback(() => {
    const typed = editRef.current?.textContent ?? ''
    setEditingId(null)
    if (!editingId || !editRef.current || typed === editStartRef.current) return
    const text = typed.trim() || '…'
    patchItem(`Renommé « ${text.slice(0, 28)} »`, editingId, (it) => {
      if (it.view === 'apercu') return { text }
      if (it.type === 'source') return { text, w: sourceDims('chip', text).w }
      if (it.type === 'golden') return { text, w: goldenDims('chip', text).w }
      return { text }
    })
  }, [editingId, patchItem])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const typing =
        editingId != null || target?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA'
      // A list keeps the focus once used: shortcuts still work, but Space opens it.
      const inList = tag === 'SELECT'
      if (e.code === 'Space' && !typing && !inList) {
        e.preventDefault()
        setSpaceDown(true)
        return
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) {
        const letter = e.key.toLowerCase()
        if (letter === 's') {
          e.preventDefault()
          commitEdit()
          void actionsRef.current.save()
          return
        }
        if (letter === 'z' && !typing) {
          e.preventDefault()
          undoAction()
          return
        }
      }
      if (typing) return
      const key = e.key.length === 1 ? e.key.toUpperCase() : e.key
      const toolHit = (BOARD_TOOLS as readonly string[]).find(
        (name) => BOARD_TOOL_SHORTCUTS[name as BoardToolName] === key,
      )
      if (toolHit && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        setTool(toolHit as ToolName)
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && !inList) {
        e.preventDefault()
        const ids = selectedRef.current
        if (!ids.length) return
        const idSet = new Set(ids)
        const known = [...itemsRef.current, ...connectorsRef.current].filter((row) => idSet.has(row.id))
        if (!known.length) return
        beginUndoable(plural(known.length, 'élément supprimé', 'éléments supprimés'))
        const keptItems = itemsRef.current.filter((it) => !idSet.has(it.id))
        const keptArrows = connectorsRef.current.filter(
          (c) => !idSet.has(c.id) && !idSet.has(c.fromId) && !idSet.has(c.toId),
        )
        if (keptItems.length < itemsRef.current.length) applyItems(keptItems)
        if (keptArrows.length < connectorsRef.current.length) applyConnectors(keptArrows)
        setSelectedIds([])
        setConnectorDraft(null)
      }
      if (e.key === 'Escape') {
        setSelectedIds([])
        setConnectorDraft(null)
        setEditingId(null)
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpaceDown(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [editingId, commitEdit, undoAction, applyItems, applyConnectors])

  const handleAiQuery = useCallback(async (query: string, sourceId?: string) => {
    const api = window.cutknot?.ai
    if (!api) {
      notify('IA non disponible dans le navigateur', true)
      setAiUnconfigured(true)
      return
    }

    const sources = items.filter((it) => it.type === 'source' && it.cells && it.cells.length > 0)
    if (sources.length === 0) {
      notify('Aucune Source avec des données', true)
      return
    }

    const selected = sourceId ? sources.find((s) => s.id === sourceId) : undefined
    const primary =
      selected ??
      (selectedIds.length === 1 ? sources.find((s) => s.id === selectedIds[0]) : undefined) ??
      sources[0]!
    const headers = primary.cells?.[0] ?? []

    try {
      pushLog(`Demande IA : ${query}`, 'current')
      const response = await api.run({
        userMessage: query,
        availableColumns: headers,
        context: `Source: ${primary.text}`,
      })
      if (response.unconfigured || response.proposal == null) {
        setAiUnconfigured(true)
        setAiProposal(null)
        pushLog('IA non configurée')
        return
      }
      setAiUnconfigured(false)
      setAiProposal({ response, availableColumns: headers, targetSourceId: primary.id })
    } catch (error) {
      notify(`Erreur IA : ${error instanceof Error ? error.message : String(error)}`, true)
    }
  }, [items, pushLog, notify, selectedIds])

  /** Runs an accepted proposal. Throws the engine's message when nothing was done. */
  const applyAiAction = useCallback(
    (sourceId: string, action: AiAction) => {
      const target = itemsRef.current.find((it) => it.id === sourceId && it.type === 'source')
      if (!target?.cells) throw new Error('Source introuvable ou vide')
      const reader = action.type === 'drop_column' && readerOf(action.column, target.cells, target.formulas)
      if (reader) {
        throw new Error(`« ${action.column} » sert à calculer « ${reader} » : changez d'abord sa formule`)
      }
      const right =
        action.type === 'join'
          ? itemsRef.current.find((it) => it.type === 'source' && it.id !== sourceId && it.cells?.length)
          : undefined
      const result = engineDispatch({
        op: 'ai_action',
        cells: target.cells,
        fanout: target.joinFanout,
        rightCells: right?.cells,
        rightSourceName: right?.text,
        rightFanout: right?.joinFanout,
        action,
      })
      if (!result.ok || result.op !== 'ai_action') throw new Error(result.log)

      // A KPI says it by itself; a grouped table no longer can.
      const missing =
        action.type === 'sum' && !result.kpi
          ? notesOn([action.column], [...(target.formulas ?? []), ...(target.joinedNotes ?? [])])
          : []
      const log = [result.log, ...missing].join(' · ')
      beginUndoable(
        `${log} (avant: ${result.beforeRows} lignes, après: ${result.afterRows} lignes)`,
      )
      if (result.kpi) {
        const { title, agg, column, numerator, denominator } = result.kpi
        const spot = freeSpot(itemsRef.current, target.x + target.w + 80, target.y, KPI_W, KPI_H)
        const kpi: BoardItem = {
          ...makeKpi(spot.x, spot.y, false),
          text: title,
          kpiReady: true,
          kpiAgg: agg,
          kpiColumn: column,
          kpiNumerator: numerator,
          kpiDenominator: denominator,
        }
        // Arrow first: a KPI that is not linked yet would log « Reliez ce bloc ».
        applyConnectors([
          ...connectorsRef.current,
          { id: allocId('c'), type: 'connector', fromId: sourceId, toId: kpi.id },
        ])
        applyItems([...itemsRef.current, kpi])
      } else {
        const joinFanout = result.fanout ?? target.joinFanout
        // Formulas still hold, as after the same tool in Forge — but not on a grouped table, nor
        // the one of a column just rewritten, nor the one of a join key (see `recomputeBoard`).
        const key = right && findJoinKey(target.cells[0] ?? [], right.cells?.[0] ?? [])
        const replaced = action.type === 'if' ? action.targetColumn : key?.leftKey
        const formulas =
          action.type === 'sum' ? [] : (target.formulas ?? []).filter((f) => f.column !== replaced)
        const table = refreshFormulas({ cells: result.cells, fanout: joinFanout, formulas })
        applyItems(
          itemsRef.current.map((item) =>
            item.id === sourceId
              ? {
                  ...item,
                  cells: table.cells,
                  joinFanout: table.fanout,
                  formulas: table.formulas.length > 0 ? table.formulas : undefined,
                  joinedNotes:
                    right && key
                      ? notesAfterJoin(target, right, key.rightKey, table.cells[0] ?? [])
                      : item.joinedNotes,
                }
              : item,
          ),
        )
      }
      if (result.orphanLog) pushLog(result.orphanLog)
      if (result.fanoutLog) pushLog(result.fanoutLog)
      return {
        beforeRows: result.beforeRows,
        afterRows: result.afterRows,
        log,
        measure: result.kpi?.measure,
      }
    },
    [applyItems, applyConnectors, pushLog],
  )

  const handleAiAccept = useCallback(
    (action: AiAction) => {
      if (!aiProposal) return
      setAiProposal(null)
      try {
        applyAiAction(aiProposal.targetSourceId, action)
      } catch (error) {
        notify(error instanceof Error ? error.message : String(error), true)
      }
    },
    [aiProposal, applyAiAction, notify],
  )

  const handleAiRefuse = useCallback(() => {
    pushLog('Proposition IA refusée')
    setAiProposal(null)
  }, [pushLog])

  const applyZoomAt = useCallback((next: number, clientX?: number, clientY?: number) => {
    const canvas = canvasRef.current
    const oldZ = zoomRef.current
    const newZ = clampZoom(next)
    if (!canvas || newZ === oldZ) {
      if (newZ !== oldZ) {
        zoomRef.current = newZ
        setZoom(newZ)
      }
      return
    }
    const rect = canvas.getBoundingClientRect()
    const mx = clientX != null ? clientX - rect.left : rect.width / 2
    const my = clientY != null ? clientY - rect.top : rect.height / 2
    const worldX = (mx + canvas.scrollLeft) / oldZ
    const worldY = (my + canvas.scrollTop) / oldZ
    zoomRef.current = newZ
    setZoom(newZ)
    pendingScrollRef.current = {
      left: worldX * newZ - mx,
      top: worldY * newZ - my,
    }
  }, [])

  useLayoutEffect(() => {
    const pending = pendingScrollRef.current
    const canvas = canvasRef.current
    if (!pending || !canvas) return
    pendingScrollRef.current = null
    canvas.scrollLeft = pending.left
    canvas.scrollTop = pending.top
  }, [zoom])

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return
      e.preventDefault()
      const oldZ = zoomRef.current
      const factor = e.deltaY < 0 ? 1.1 : 1 / 1.1
      applyZoomAt(oldZ * factor, e.clientX, e.clientY)
    }
    canvas.addEventListener('wheel', onWheel, { passive: false })
    return () => canvas.removeEventListener('wheel', onWheel)
  }, [applyZoomAt])

  const zoomBy = (delta: number) => {
    const canvas = canvasRef.current
    if (!canvas) {
      applyZoomAt(zoomRef.current + delta)
      return
    }
    const rect = canvas.getBoundingClientRect()
    applyZoomAt(zoomRef.current + delta, rect.left + rect.width / 2, rect.top + rect.height / 2)
  }

  const zoomTo100 = () => {
    const canvas = canvasRef.current
    if (!canvas) {
      applyZoomAt(1)
      return
    }
    const rect = canvas.getBoundingClientRect()
    applyZoomAt(1, rect.left + rect.width / 2, rect.top + rect.height / 2)
  }

  const zoomToFit = () => {
    const canvas = canvasRef.current
    if (!canvas) return
    const pad = 48
    const cw = Math.max(1200, ...itemsRef.current.map((i) => i.x + i.w + 200))
    const ch = Math.max(800, ...itemsRef.current.map((i) => i.y + i.h + 200))
    const zx = (canvas.clientWidth - pad * 2) / cw
    const zy = (canvas.clientHeight - pad * 2) / ch
    const newZ = clampZoom(Math.min(zx, zy))
    zoomRef.current = newZ
    setZoom(newZ)
    pendingScrollRef.current = {
      left: Math.max(0, (cw * newZ - canvas.clientWidth) / 2),
      top: Math.max(0, (ch * newZ - canvas.clientHeight) / 2),
    }
  }

  const onPointerDownItem = (e: ReactPointerEvent, item: BoardItem) => {
    if (spaceDown || e.button === 1) return
    e.stopPropagation()
    if (clickToggleTimer.current) {
      clearTimeout(clickToggleTimer.current)
      clickToggleTimer.current = null
    }

    if (tool === 'Arrow') {
      e.preventDefault()
      if (!connectorDraft) {
        setConnectorDraft(item.id)
        setSelectedIds([item.id])
        return
      }
      const known = connectorsRef.current.length
      const id = connect(connectorDraft, item.id)
      // Refused: the message says why, and another target can still be picked.
      if (connectorsRef.current.length === known) return
      setConnectorDraft(null)
      setSelectedIds([id])
      setTool('Select')
      return
    }

    if (editingId) return

    const shift = e.shiftKey
    let nextSelected = selectedIds
    if (shift) {
      nextSelected = selectedIds.includes(item.id)
        ? selectedIds.filter((id) => id !== item.id)
        : [...selectedIds, item.id]
      setSelectedIds(nextSelected)
    } else if (!selectedIds.includes(item.id)) {
      nextSelected = [item.id]
      setSelectedIds(nextSelected)
    }

    if (tool !== 'Select') return

    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
    const moveIds = nextSelected.filter((id) => items.some((it) => it.id === id))
    const origins: Record<string, { x: number; y: number }> = {}
    for (const it of items) {
      if (moveIds.includes(it.id)) origins[it.id] = { x: it.x, y: it.y }
    }
    dragRef.current = {
      mode: 'move',
      startX: e.clientX,
      startY: e.clientY,
      origScrollLeft: 0,
      origScrollTop: 0,
      origins,
      moved: false,
      count: Object.keys(origins).length,
    }
  }

  const onPointerDownConnector = (e: ReactPointerEvent, id: string) => {
    if (spaceDown || e.button === 1) return
    e.stopPropagation()
    if (tool === 'Arrow') return
    if (e.shiftKey) {
      setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]))
    } else {
      setSelectedIds([id])
    }
  }

  const onPointerDownHandle = (e: ReactPointerEvent, id: string, end: 'from' | 'to') => {
    if (spaceDown || e.button === 1) return
    e.stopPropagation()
    e.preventDefault()
    setSelectedIds([id])
    ;(e.currentTarget as SVGElement).setPointerCapture(e.pointerId)
    dragRef.current = {
      mode: 'retarget',
      startX: e.clientX,
      startY: e.clientY,
      origScrollLeft: 0,
      origScrollTop: 0,
      origins: {},
      moved: false,
      count: 1,
      connectorId: id,
      end,
    }
  }

  const onPointerMove = (e: ReactPointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const canvas = canvasRef.current
    if (!canvas) return

    if (d.mode === 'pan') {
      canvas.scrollLeft = d.origScrollLeft - (e.clientX - d.startX)
      canvas.scrollTop = d.origScrollTop - (e.clientY - d.startY)
      d.moved = true
      return
    }

    if (d.mode === 'retarget') {
      d.moved = true
      return
    }

    if (d.mode === 'marquee') {
      const p = canvasPoint(canvas, e.clientX, e.clientY, zoomRef.current)
      const ox = d.origins.__mq.x
      const oy = d.origins.__mq.y
      setMarquee({
        x: Math.min(ox, p.x),
        y: Math.min(oy, p.y),
        w: Math.abs(p.x - ox),
        h: Math.abs(p.y - oy),
      })
      d.moved = true
      return
    }

    const z = zoomRef.current || 1
    const dx = (e.clientX - d.startX) / z
    const dy = (e.clientY - d.startY) / z
    if (Math.abs(e.clientX - d.startX) > 2 || Math.abs(e.clientY - d.startY) > 2) d.moved = true
    if (!d.moved) return
    const disableSnap = e.altKey
    let changed = false
    const next = itemsRef.current.map((it) => {
      const o = d.origins[it.id]
      if (!o) return it
      const x = snap(o.x + dx, disableSnap)
      const y = snap(o.y + dy, disableSnap)
      if (x === it.x && y === it.y) return it
      changed = true
      return { ...it, x, y }
    })
    if (!changed) return
    if (!d.logged) {
      d.logged = true
      beginUndoable(plural(d.count, 'bloc déplacé', 'blocs déplacés'))
    }
    setWorkspaceItemsRaw(next)
    syncRefsFromStore()
  }

  const itemAtPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const p = canvasPoint(canvas, clientX, clientY, zoomRef.current)
    const hit = [...itemsRef.current]
      .reverse()
      .find((it) => rectsIntersect({ x: p.x, y: p.y, w: 1, h: 1 }, { x: it.x, y: it.y, w: it.w, h: heights[it.id] ?? it.h }))
    return hit
  }

  const onPointerUp = (e: ReactPointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const canvas = canvasRef.current

    if (d.mode === 'retarget' && d.connectorId && d.end) {
      const hit = itemAtPoint(e.clientX, e.clientY)
      if (hit) {
        if (d.end === 'from') retarget(d.connectorId, hit.id)
        else retarget(d.connectorId, undefined, hit.id)
      }
      dragRef.current = null
      return
    }

    if (d.mode === 'marquee' && canvas) {
      const box =
        marqueeRef.current ??
        (() => {
          const p = canvasPoint(canvas, e.clientX, e.clientY, zoomRef.current)
          const ox = d.origins.__mq.x
          const oy = d.origins.__mq.y
          return {
            x: Math.min(ox, p.x),
            y: Math.min(oy, p.y),
            w: Math.abs(p.x - ox),
            h: Math.abs(p.y - oy),
          }
        })()
      if (box.w > 3 || box.h > 3) {
        const hit = itemsRef.current
          .filter((it) => rectsIntersect(box, { x: it.x, y: it.y, w: it.w, h: it.h }))
          .map((it) => it.id)
        setSelectedIds(hit)
      } else {
        setSelectedIds([])
      }
      setMarquee(null)
    } else if (d.mode === 'move' && !d.moved) {
      const ids = Object.keys(d.origins)
      if (ids.length === 1) {
        const id = ids[0]!
        const current = itemsRef.current.find((i) => i.id === id)
        if (current?.type === 'source' && !current.cells && !current.error) {
          void chooseCsv(id)
          dragRef.current = null
          return
        }
        if (clickToggleTimer.current) clearTimeout(clickToggleTimer.current)
        clickToggleTimer.current = setTimeout(() => {
          clickToggleTimer.current = null
          const it = itemsRef.current.find((i) => i.id === id)
          if (!it || !isToggleable(it.type)) return
          const nextView: SourceView = it.view === 'apercu' ? 'chip' : 'apercu'
          const dims = it.type === 'golden' ? goldenDims(nextView, it.text) : sourceDims(nextView, it.text)
          setWorkspaceItemsRaw(
            itemsRef.current.map((row) =>
              row.id === it.id ? { ...row, view: nextView, w: dims.w, h: dims.h } : row,
            ),
          )
          syncRefsFromStore()
          pushLog(nextView === 'apercu' ? `Aperçu « ${it.text} »` : `Chip « ${it.text} »`)
        }, 220)
      }
    }

    dragRef.current = null
  }

  const onCanvasPointerDown = (e: ReactPointerEvent) => {
    const canvas = canvasRef.current
    if (!canvas) return

    if (spaceDown || e.button === 1) {
      e.preventDefault()
      canvas.setPointerCapture(e.pointerId)
      dragRef.current = {
        mode: 'pan',
        startX: e.clientX,
        startY: e.clientY,
        origScrollLeft: canvas.scrollLeft,
        origScrollTop: canvas.scrollTop,
        origins: {},
        moved: false,
        count: 0,
      }
      return
    }

    const target = e.target as HTMLElement
    if (
      e.target !== canvas &&
      !target.classList?.contains('board-connectors') &&
      !target.classList?.contains('board-world')
    ) {
      return
    }

    const p = canvasPoint(canvas, e.clientX, e.clientY, zoomRef.current)

    if (tool === 'Source' || tool === 'Golden' || tool === 'KPI' || tool === 'Chart') {
      const type =
        tool === 'Source' ? 'source' : tool === 'Golden' ? 'golden' : tool === 'KPI' ? 'kpi' : 'chart'
      if (type === 'source' && sourceCount(items) >= MAX_SOURCES) {
        notify(`${MAX_SOURCES} Sources au maximum`)
        return
      }
      setSelectedIds([addItem(type, p.x, p.y, e.altKey)])
      setTool('Select')
      return
    }

    if (tool === 'Arrow') {
      setConnectorDraft(null)
      setSelectedIds([])
      return
    }

    setConnectorDraft(null)
    canvas.setPointerCapture(e.pointerId)
    dragRef.current = {
      mode: 'marquee',
      startX: e.clientX,
      startY: e.clientY,
      origScrollLeft: 0,
      origScrollTop: 0,
      origins: { __mq: { x: p.x, y: p.y } },
      moved: false,
      count: 0,
    }
    setMarquee({ x: p.x, y: p.y, w: 0, h: 0 })
  }

  const onDoubleClickItem = (e: React.MouseEvent, item: BoardItem) => {
    if (!isEditableType(item.type)) return
    e.stopPropagation()
    if (clickToggleTimer.current) {
      clearTimeout(clickToggleTimer.current)
      clickToggleTimer.current = null
    }
    setEditingId(item.id)
    setSelectedIds([item.id])
  }

  const onEditKeyDown = (e: ReactKeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault()
      commitEdit()
    }
    if (e.key === 'Escape') {
      e.preventDefault()
      if (editRef.current) editRef.current.textContent = editStartRef.current
      setEditingId(null)
    }
  }

  const onDragOverCanvas = (e: ReactDragEvent) => {
    if (![...e.dataTransfer.types].includes('Files')) return
    e.preventDefault()
    e.dataTransfer.dropEffect = 'copy'
    setDropTargetId((prev) => prev ?? 'canvas')
  }

  const onDragOverItem = (e: ReactDragEvent, item: BoardItem) => {
    if (item.type !== 'source') return
    if (![...e.dataTransfer.types].includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    setDropTargetId(item.id)
  }

  const finishDrop = () => setDropTargetId(null)

  const onDropCanvas = (e: ReactDragEvent) => {
    if (![...e.dataTransfer.types].includes('Files')) return
    e.preventDefault()
    finishDrop()
    const canvas = canvasRef.current
    if (!canvas) return
    const p = canvasPoint(canvas, e.clientX, e.clientY, zoomRef.current)
    void importFiles([...e.dataTransfer.files], p.x, p.y)
  }

  const onDropItem = (e: ReactDragEvent, item: BoardItem) => {
    if (item.type !== 'source') return
    if (![...e.dataTransfer.types].includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    finishDrop()
    void importFiles([...e.dataTransfer.files], item.x, item.y, item.id)
  }

  const onPickFiles = (input: HTMLInputElement) => {
    const files = [...(input.files ?? [])]
    // Otherwise picking the same file again would do nothing.
    input.value = ''
    const canvas = canvasRef.current
    if (!files.length || !canvas) return
    const rect = canvas.getBoundingClientRect()
    // Clear of the tool dock.
    const p = canvasPoint(canvas, rect.left + 168, rect.top + 64, zoomRef.current)
    void importFiles(files, p.x, p.y)
  }

  const setKpiPicker = (id: string, patch: Partial<Pick<BoardItem, 'kpiAgg' | 'kpiColumn' | 'kpiNumerator' | 'kpiDenominator'>>) =>
    patchItem('Calcul du KPI modifié', id, () => ({ ...patch, kpiReady: true }))

  const openZoom = (id: string) => {
    navigate(`/forge?table=${encodeURIComponent(id)}`)
  }

  const toggleKpiProvenance = (item: BoardItem) => {
    if (item.type !== 'kpi') return
    if (provenanceKpiId === item.id) {
      clearKpiProvenance()
      return
    }
    const sheet = inboundSheet(item.id, itemsRef.current, connectorsRef.current)
    const rows = kpiRows(item, sheet)
    if (rows.length > 0) setKpiProvenance(item.id, rows)
  }

  const withFile = async (task: () => Promise<void>) => {
    if (fileBusyRef.current) return
    fileBusyRef.current = true
    try {
      await task()
    } catch (error) {
      notify(error instanceof Error ? error.message : String(error), true)
    } finally {
      fileBusyRef.current = false
    }
  }

  const saveProject = (elsewhere = false) =>
    withFile(async () => {
      const { revision, projectPath } = getWorkspace()
      const contents = exportJson(zoomRef.current)
      let path: string | null = null
      if (projectPath && !elsewhere) {
        try {
          path = await saveTextFile(contents, { filePath: projectPath })
        } catch (error) {
          // USB stick gone, read-only file…: the work must still be able to go somewhere.
          notify(`${error instanceof Error ? error.message : String(error)}. Choisissez un autre emplacement`, true)
        }
      }
      path ??= await saveTextFile(contents, {
        defaultPath: projectPath ?? 'projet.cutknot',
        filters: PROJECT_FILTERS,
      })
      if (!path) return
      // In a browser the file is only downloaded: there is no path to write to again.
      markProjectSaved(window.cutknot ? path : null, revision)
      pushLog(`Enregistré « ${fileBaseName(path)} »`)
      notify(`Enregistré « ${fileBaseName(path)} »`)
    })

  const openProject = () =>
    withFile(async () => {
      if (hasUnsavedWork() && !window.confirm('Travail non enregistré. Ouvrir quand même ?')) return
      const opened = await openTextFile(PROJECT_FILTERS)
      if (!opened) return
      importJson(opened.text, window.cutknot ? opened.path : null)
      syncRefsFromStore()
      setSelectedIds([])
      setEditingId(null)
      setConnectorDraft(null)
      pushLog(`Ouvert « ${fileBaseName(opened.path)} »`)
      notify(`Ouvert « ${fileBaseName(opened.path)} »`)
      // Not awaited: a slow disk must not hold back « Enregistrer ».
      void flagChangedFiles()
    })

  const exportCsv = () =>
    withFile(async () => {
      const all = getWorkspace().items
      const golden =
        all.find((i) => i.type === 'golden' && selectedRef.current.includes(i.id)) ??
        all.find((i) => i.type === 'golden' && i.cells)
      const kpis = all
        .filter((i) => i.type === 'kpi')
        .map((i) => ({
          title: i.text,
          measure: i.measure ?? '—',
          agg: i.kpiAgg,
          column: i.kpiAgg === 'ratio' ? `${i.kpiNumerator} / ${i.kpiDenominator}` : i.kpiColumn,
        }))
      if (golden && !golden.cells) throw new Error(`« ${golden.text} » est vide : rien à exporter`)
      if (!golden && kpis.length === 0) throw new Error('Rien à exporter : créez une Golden ou un KPI')
      const parts = golden?.cells ? [exportGoldenCsv(golden.cells)] : []
      if (kpis.length > 0) parts.push(exportKpiSummaryCsv(kpis))
      const path = await saveTextFile(parts.join('\n\n'), {
        defaultPath: 'golden-export.csv',
        filters: [{ name: 'CSV', extensions: ['csv'] }],
      })
      if (!path) return
      pushLog(`Export « ${fileBaseName(path)} »`)
      notify(`Exporté « ${fileBaseName(path)} »`)
    })

  /** The header and the shortcuts outlive a render: they always call the latest version. */
  const actionsRef = useRef({ save: saveProject, open: openProject, exportCsv })
  useEffect(() => {
    actionsRef.current = { save: saveProject, open: openProject, exportCsv }
  })

  useEffect(() => {
    if (!setHeaderActions) return
    setHeaderActions(
      <>
        <button
          type="button"
          className="header-ghost-btn"
          data-testid="header-save"
          title="Ctrl+S"
          onClick={() => void actionsRef.current.save()}
        >
          Enregistrer
        </button>
        {window.cutknot && (
          <button
            type="button"
            className="header-ghost-btn"
            data-testid="header-save-as"
            onClick={() => void actionsRef.current.save(true)}
          >
            Enregistrer sous…
          </button>
        )}
        <button
          type="button"
          className="header-ghost-btn"
          data-testid="header-open"
          onClick={() => void actionsRef.current.open()}
        >
          Ouvrir
        </button>
        <button
          type="button"
          className="header-ghost-btn"
          data-testid="header-export-csv"
          onClick={() => void actionsRef.current.exportCsv()}
        >
          Export CSV
        </button>
      </>,
    )
    return () => setHeaderActions(null)
  }, [setHeaderActions])

  useEffect(() => {
    window.__cutknotBoard = {
      getState: () => {
        const snap = getWorkspace()
        return { items: snap.items, connectors: snap.connectors, comments: snap.comments }
      },
      getLog: () =>
        getWorkspace().log.map((e) => ({
          id: e.id ?? '',
          t: e.t,
          a: e.a,
          state: e.state,
        })),
      loadFromPath: async (id, filePath) => {
        const loaded = await readCsvFromPath(filePath)
        applyCsv(id, loaded)
      },
      loadFromText: (id, fileName, text) => {
        try {
          applyCsv(id, { name: fileName, cells: parseCsv(text), filePath: undefined })
        } catch (error) {
          applyCsv(id, {
            name: fileName,
            error: error instanceof Error ? error.message : 'Fichier illisible',
          })
        }
      },
      loadCells: (id, cells, fileName = 'table.csv') => {
        applyCsv(id, { name: fileName, cells, filePath: undefined })
      },
      createSource: (x, y) => addItem('source', x, y),
      createGolden: (x, y) => addItem('golden', x, y),
      createKpi: (x, y) => addItem('kpi', x, y),
      createChart: (x, y) => addItem('chart', x, y),
      connect,
      retarget,
      setKpiPicker: (id, spec) =>
        patchItem('Calcul du KPI modifié', id, (item) => ({
          kpiReady: true,
          kpiAgg: spec.agg,
          kpiColumn: spec.column ?? item.kpiColumn,
          kpiNumerator: spec.numerator ?? item.kpiNumerator,
          kpiDenominator: spec.denominator ?? item.kpiDenominator,
          text: spec.title ?? item.text,
        })),
      setChartKind: (id, kind) =>
        patchItem('Type de graphe modifié', id, () => ({
          chartKind: kind,
          text: `Graphe · ${CHART_KIND_LABELS[kind]}`,
        })),
      setView: (id, view) => {
        applyItems(
          itemsRef.current.map((item) => {
            if (item.id !== id) return item
            const dims = item.type === 'golden' ? goldenDims(view, item.text) : sourceDims(view, item.text)
            return { ...item, view, w: dims.w, h: dims.h }
          }),
        )
      },
      addComment: (targetId, author, text) => addComment({ targetId, author, text }),
      getComments: () => getWorkspace().comments,
      saveProjectJson: () => exportJson(zoomRef.current),
      loadProjectJson: (json) => {
        importJson(json)
        syncRefsFromStore()
      },
      zoomToForge: (id) => openZoom(id),
      zoomToFit: () => zoomToFit(),
      reset: () => {
        resetWorkspace()
        syncRefsFromStore()
        setSelectedIds([])
        setMessage(null)
        setZoom(1)
      },
      acceptSimulatedProposal: applyAiAction,
      refuseSimulatedProposal: () => {
        handleAiRefuse()
      },
    }
    return () => {
      delete window.__cutknotBoard
    }
  }, [
    applyCsv,
    applyItems,
    addItem,
    patchItem,
    connect,
    retarget,
    applyAiAction,
    handleAiRefuse,
    addComment,
    exportJson,
    importJson,
    navigate,
  ])

  useLayoutEffect(() => {
    const next: Record<string, number> = {}
    for (const el of canvasRef.current?.querySelectorAll<HTMLElement>('.board-item') ?? []) {
      next[el.dataset.itemId ?? ''] = el.offsetHeight
    }
    setHeights((prev) => {
      const ids = Object.keys(next)
      const same = ids.length === Object.keys(prev).length && ids.every((id) => prev[id] === next[id])
      return same ? prev : next
    })
  }, [items, connectors, editingId, provenanceRows])

  const provKpi = provenanceKpiId ? items.find((it) => it.id === provenanceKpiId) : undefined
  const provSheet = provKpi ? inboundSheet(provKpi.id, items, connectors) : undefined
  // The rows shown must follow the table and the choices made since the click.
  useEffect(() => {
    if (!provenanceKpiId) return
    const kpi = itemsRef.current.find((it) => it.id === provenanceKpiId)
    const sheet = inboundSheet(provenanceKpiId, itemsRef.current, connectorsRef.current)
    const rows = kpi ? kpiRows(kpi, sheet) : []
    if (rows.length > 0) setKpiProvenance(provenanceKpiId, rows)
    else clearKpiProvenance()
  }, [
    provenanceKpiId,
    provSheet?.cells,
    provKpi?.kpiAgg,
    provKpi?.kpiColumn,
    provKpi?.kpiNumerator,
    provKpi?.kpiDenominator,
    setKpiProvenance,
    clearKpiProvenance,
  ])

  const primaryItem = selectedIds.length === 1 ? items.find((i) => i.id === selectedIds[0]) : undefined
  const primaryConn = selectedIds.length === 1 ? connectors.find((c) => c.id === selectedIds[0]) : undefined

  const widItems =
    selectedIds.length > 1
      ? [
          { t: 'now', a: `${selectedIds.length} éléments sélectionnés`, state: 'current' as const },
          ...log.slice(0, 5).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
        ]
      : primaryItem
        ? [
            {
              t: 'now',
              a: `Sélection : « ${primaryItem.text} »`,
              state: 'current' as const,
            },
            {
              t: 'pos',
              a: `Position (${Math.round(primaryItem.x)}, ${Math.round(primaryItem.y)})`,
              state: 'current' as const,
            },
            ...log.slice(0, 4).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
          ]
        : primaryConn
          ? [
              { t: 'now', a: 'Flèche sélectionnée', state: 'current' as const },
              ...log.slice(0, 5).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
            ]
          : connectorDraft
            ? [
                { t: 'now', a: 'Choisissez le bloc à relier…', state: 'current' as const },
                ...log.slice(0, 5).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
              ]
            : log.map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state }))

  const scopeLabel =
    selectedIds.length > 1
      ? `${selectedIds.length} sélectionnés`
      : primaryItem
        ? primaryItem.text.slice(0, 28)
        : primaryConn
          ? 'Flèche'
          : 'Global'

  const canvasW = Math.max(1200, ...items.map((i) => i.x + i.w + 200))
  const canvasH = Math.max(800, ...items.map((i) => i.y + i.h + 200))

  return (
    <Shell3
      hideTools
      center={
        <section className="panel board-vision" data-testid="board-vision">
          <div
            className="board-canvas-wrap"
            onDragOver={onDragOverCanvas}
            onDragLeave={() => setDropTargetId(null)}
            onDrop={onDropCanvas}
          >
            <div className="board-floating-tools" data-testid="board-floating-tools" onPointerDown={(e) => e.stopPropagation()}>
              <Tools active={tool} onSelect={(t) => setTool(t as ToolName)} variant="board" />
            </div>
            <div
              className="board-zoom-pill"
              data-testid="board-zoom-pill"
              onPointerDown={(e) => e.stopPropagation()}
            >
              <button type="button" aria-label="Zoom arrière" data-testid="zoom-out" onClick={() => zoomBy(-ZOOM_STEP)}>
                −
              </button>
              <button
                type="button"
                className="zoom-pct"
                title="Double-clic : 100%"
                data-testid="zoom-pct"
                onDoubleClick={zoomTo100}
                onClick={zoomToFit}
              >
                {Math.round(zoom * 100)}%
              </button>
              <button type="button" aria-label="Zoom avant" data-testid="zoom-in" onClick={() => zoomBy(ZOOM_STEP)}>
                +
              </button>
              <button
                type="button"
                className="zoom-fit"
                data-testid="zoom-recenter"
                title="Recentrer"
                onClick={zoomToFit}
              >
                Recentrer
              </button>
            </div>
            {items.length === 0 && (
              <div className="board-empty" data-testid="board-empty">
                <p>Déposez vos fichiers CSV ou Excel ici pour commencer.</p>
                <button
                  type="button"
                  className="board-zoom-btn primary"
                  data-testid="board-import"
                  onClick={() => fileInputRef.current?.click()}
                >
                  Importer des fichiers
                </button>
                <input
                  ref={fileInputRef}
                  type="file"
                  multiple
                  accept=".csv,.xlsx"
                  hidden
                  data-testid="board-import-input"
                  onChange={(ev) => onPickFiles(ev.currentTarget)}
                />
              </div>
            )}
            <div
              className={`board-message${message?.error ? ' is-error' : ''}`}
              role="status"
              data-testid="board-message"
            >
              {message && (
                <>
                  <span>{message.text}</span>
                  <button type="button" aria-label="Fermer le message" onClick={() => setMessage(null)}>
                    ×
                  </button>
                </>
              )}
            </div>
            <div
              className={`board-canvas tool-${tool.toLowerCase()}${spaceDown ? ' panning' : ''}${connectorDraft ? ' connecting' : ''}${dropTargetId === 'canvas' ? ' is-drop-target' : ''}`}
              ref={canvasRef}
              data-testid="board-canvas"
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
            >
              <div className="board-zoom-space" style={{ width: canvasW * zoom, height: canvasH * zoom }}>
                <div
                  className="board-world"
                  style={{
                    width: canvasW,
                    height: canvasH,
                    transform: `scale(${zoom})`,
                    transformOrigin: '0 0',
                  }}
                >
                  <svg className="board-connectors" width={canvasW} height={canvasH}>
                    <defs>
                      <marker
                        id="tala-arrowhead"
                        markerWidth="8"
                        markerHeight="8"
                        refX="6"
                        refY="3"
                        orient="auto"
                        markerUnits="strokeWidth"
                      >
                        <path d="M0,0 L6,3 L0,6 Z" fill="#2563eb" />
                      </marker>
                    </defs>
                    {connectors.map((c) => {
                      const from = items.find((i) => i.id === c.fromId)
                      const to = items.find((i) => i.id === c.toId)
                      if (!from || !to) return null
                      const path = bezierConnectorPath(
                        { ...from, h: heights[from.id] ?? from.h },
                        { ...to, h: heights[to.id] ?? to.h },
                      )
                      const selected = selectedIds.includes(c.id)
                      const fullLabel = connectorLabel(from, to, items, connectors)
                      const label = fullLabel.length > 26 ? `${fullLabel.slice(0, 25)}…` : fullLabel
                      const pillW = Math.max(56, label.length * 7 + 20)
                      const pillH = 22
                      return (
                        <g
                          key={c.id}
                          className={`board-connector${selected ? ' selected' : ''}`}
                          data-testid={`connector-${c.id}`}
                          onPointerDown={(ev) => onPointerDownConnector(ev, c.id)}
                        >
                          <path
                            d={path.d}
                            fill="none"
                            stroke="transparent"
                            strokeWidth={16}
                            style={{ cursor: 'pointer' }}
                          />
                          <path
                            className="board-connector-path"
                            d={path.d}
                            fill="none"
                            stroke="#2563eb"
                            strokeWidth={selected ? 2.75 : 2.25}
                            markerEnd="url(#tala-arrowhead)"
                            style={{ pointerEvents: 'none' }}
                          />
                          {label && (
                            <g style={{ pointerEvents: 'none' }}>
                              <rect
                                className="board-connector-pill"
                                x={path.mid.x - pillW / 2}
                                y={path.mid.y - pillH / 2}
                                width={pillW}
                                height={pillH}
                                rx={11}
                                ry={11}
                              />
                              <text
                                className="board-connector-label"
                                x={path.mid.x}
                                y={path.mid.y + 4}
                                textAnchor="middle"
                              >
                                {label}
                              </text>
                            </g>
                          )}
                          {selected && (
                            <>
                              <circle
                                className="board-connector-handle"
                                cx={path.start.x}
                                cy={path.start.y}
                                r={6}
                                onPointerDown={(ev) => onPointerDownHandle(ev, c.id, 'from')}
                              />
                              <circle
                                className="board-connector-handle"
                                cx={path.end.x}
                                cy={path.end.y}
                                r={6}
                                onPointerDown={(ev) => onPointerDownHandle(ev, c.id, 'to')}
                              />
                            </>
                          )}
                        </g>
                      )
                    })}
                  </svg>

                  {items.map((item) => {
                    const selected = selectedIds.includes(item.id)
                    const isEditing = editingId === item.id
                    const grid = item.cells
                    const isApercu = (item.type === 'source' || item.type === 'golden') && item.view === 'apercu'
                    const mini =
                      isApercu && grid
                        ? miniPreviewColumns(grid)
                        : { rows: [] as string[][], colIndices: [] as number[], hiddenCols: 0 }
                    const headers = mini.rows[0] ?? grid?.[0] ?? []
                    const fullHeaderCount = grid?.[0]?.length ?? 0
                    const sheetCells =
                      item.type === 'kpi' || item.type === 'chart'
                        ? inboundSheet(item.id, items, connectors)?.cells
                        : undefined
                    const numericCols = numericColumnNames(sheetCells)
                    // A saved column with too few numbers still counts: it is not missing.
                    const valueColumns = (picked: string | undefined) =>
                      picked && !numericCols.includes(picked) && sheetCells?.[0]?.includes(picked)
                        ? [picked, ...numericCols]
                        : numericCols
                    const isProvKpi = item.type === 'kpi' && provenanceKpiId === item.id
                    const chartKind: ChartKind =
                      item.chartKind && isChartKind(String(item.chartKind))
                        ? (item.chartKind as ChartKind)
                        : CHART_KINDS[0]
                    return (
                      <div
                        key={item.id}
                        data-testid={`item-${item.id}`}
                        data-item-type={item.type}
                        data-item-id={item.id}
                        className={`board-item board-${item.type}${isApercu ? ' is-apercu' : ''}${selected ? ' selected' : ''}${connectorDraft === item.id ? ' connect-source' : ''}${dropTargetId === item.id ? ' is-drop-target' : ''}${item.stale ? ' is-stale' : ''}${item.error ? ' is-error' : ''}`}
                        style={{
                          left: item.x,
                          top: item.y,
                          width: item.w,
                          minHeight: item.h,
                        }}
                        onPointerDown={(ev) => onPointerDownItem(ev, item)}
                        onDoubleClick={(ev) => onDoubleClickItem(ev, item)}
                        onDragOver={(ev) => onDragOverItem(ev, item)}
                        onDrop={(ev) => onDropItem(ev, item)}
                      >
                        {item.type === 'source' && !isApercu && (
                          <div className="board-source-chip">
                            <span className="board-source-ico" aria-hidden />
                            <div
                              className={`board-source-name${isEditing ? ' editing' : ''}`}
                              contentEditable={isEditing}
                              suppressContentEditableWarning
                              ref={isEditing ? editRef : undefined}
                              onBlur={isEditing ? commitEdit : undefined}
                              onKeyDown={isEditing ? onEditKeyDown : undefined}
                              onPointerDown={isEditing ? (ev) => ev.stopPropagation() : undefined}
                            >
                              {item.text}
                            </div>
                          </div>
                        )}
                        {item.type === 'golden' && !isApercu && (
                          <div className="board-golden-chip">
                            <span className="board-golden-ico" aria-hidden />
                            <div
                              className={`board-golden-name${isEditing ? ' editing' : ''}`}
                              title={item.text}
                              contentEditable={isEditing}
                              suppressContentEditableWarning
                              ref={isEditing ? editRef : undefined}
                              onBlur={isEditing ? commitEdit : undefined}
                              onKeyDown={isEditing ? onEditKeyDown : undefined}
                              onPointerDown={isEditing ? (ev) => ev.stopPropagation() : undefined}
                            >
                              {item.text}
                            </div>
                          </div>
                        )}
                        {item.type === 'golden' && !isApercu && <GoldenStatus item={item} />}
                        {isApercu && (
                          <div className="board-table-inner">
                            <div className="board-table-head">
                              <div
                                className={`board-table-title${isEditing ? ' editing' : ''}`}
                                contentEditable={isEditing}
                                suppressContentEditableWarning
                                ref={isEditing ? editRef : undefined}
                                onBlur={isEditing ? commitEdit : undefined}
                                onKeyDown={isEditing ? onEditKeyDown : undefined}
                                onPointerDown={isEditing ? (ev) => ev.stopPropagation() : undefined}
                              >
                                {item.text}
                              </div>
                              <div className="board-table-actions">
                                {item.type === 'source' && (
                                  <button
                                    type="button"
                                    className="board-choose"
                                    onPointerDown={(ev) => ev.stopPropagation()}
                                    onClick={(ev) => {
                                      ev.stopPropagation()
                                      void chooseCsv(item.id)
                                    }}
                                  >
                                    Choisir CSV
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className={`board-zoom-btn${item.type === 'golden' ? ' primary' : ''}`}
                                  data-testid={item.type === 'golden' ? 'agrandir-editer' : 'plus-zoom'}
                                  onPointerDown={(ev) => ev.stopPropagation()}
                                  onClick={(ev) => {
                                    ev.stopPropagation()
                                    openZoom(item.id)
                                  }}
                                >
                                  {item.type === 'golden' ? 'Agrandir / Éditer' : '+ Zoom'}
                                </button>
                              </div>
                            </div>
                            {grid && grid.length > 0 ? (
                              <>
                                <div className="board-table-scroll">
                                  <table
                                    className="board-mini-table"
                                    data-testid={item.type === 'golden' ? 'golden-grid' : 'source-grid'}
                                  >
                                    <thead>
                                      <tr>
                                        {headers.map((cell, ci) => (
                                          <th key={ci} title={cell}>
                                            {cell}
                                          </th>
                                        ))}
                                      </tr>
                                    </thead>
                                    <tbody>
                                      {mini.rows.slice(1).map((row, ri) => {
                                        const isProv =
                                          item.id === provSheet?.id &&
                                          // Ascending rows: the first ones are enough for the preview.
                                          provenanceRows.slice(0, MINI_PREVIEW_ROWS).includes(ri)
                                        return (
                                          <tr
                                            key={ri}
                                            data-row={row[0]}
                                            data-provenance={isProv ? '1' : undefined}
                                            className={isProv ? 'provenance-row' : undefined}
                                          >
                                            {row.map((cell, ci) => (
                                              <td key={ci} className={cellClass(headers[ci] ?? '', cell)}>
                                                {cell}
                                              </td>
                                            ))}
                                          </tr>
                                        )
                                      })}
                                    </tbody>
                                  </table>
                                </div>
                                {item.type === 'golden' && <GoldenStatus item={item} />}
                                <div className="board-table-foot">
                                  <span>
                                    {plural(rowCountOf(item.cells), 'ligne', 'lignes')}
                                    {item.type === 'golden' ? '' : ' · Source'}
                                    {mini.hiddenCols > 0
                                      ? ` · +${mini.hiddenCols} col.`
                                      : fullHeaderCount > headers.length
                                        ? ` · +${fullHeaderCount - headers.length} col.`
                                        : ''}
                                  </span>
                                </div>
                              </>
                            ) : item.type === 'golden' ? (
                              <GoldenStatus item={item} />
                            ) : (
                              <div className="board-empty-grid">Choisir CSV</div>
                            )}
                          </div>
                        )}
                        {item.type === 'source' && item.error && (
                          <div className="board-source-error" data-testid="source-error">
                            {item.error}
                          </div>
                        )}
                        {(item.stale || (item.type === 'source' && item.error)) && (
                          <button
                            type="button"
                            className="board-stale"
                            data-testid={item.error ? 'source-retry' : 'source-stale'}
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => {
                              ev.stopPropagation()
                              if (item.type !== 'source') return
                              void (item.filePath ? reloadSource(item.id) : chooseCsv(item.id))
                            }}
                          >
                            {item.type !== 'source' ? 'obsolète' : item.error ? 'Réessayer' : 'fichier modifié'}
                          </button>
                        )}
                        {item.type === 'kpi' && (
                          <div className="board-kpi-inner">
                            <div
                              className={`board-kpi-title${isEditing ? ' editing' : ''}`}
                              contentEditable={isEditing}
                              suppressContentEditableWarning
                              ref={isEditing ? editRef : undefined}
                              onBlur={isEditing ? commitEdit : undefined}
                              onKeyDown={isEditing ? onEditKeyDown : undefined}
                              onPointerDown={isEditing ? (ev) => ev.stopPropagation() : undefined}
                            >
                              {item.text.startsWith('KPI') ? item.text : `KPI · ${item.text}`}
                            </div>
                            <div className="board-kpi-measure-row">
                              <div
                                className={`board-kpi-measure${isProvKpi ? ' is-provenance' : ''}`}
                                data-testid="kpi-measure"
                                data-provenance={isProvKpi ? '1' : undefined}
                                title="Voir les lignes utilisées"
                                onPointerDown={(ev) => ev.stopPropagation()}
                                onClick={(ev) => {
                                  ev.stopPropagation()
                                  toggleKpiProvenance(item)
                                }}
                              >
                                {item.measure ?? '—'}
                              </div>
                              <span className="board-kpi-formula" data-testid="kpi-formula">
                                {kpiFormulaLabel(item)}
                              </span>
                            </div>
                            <div className="board-kpi-caption" data-testid="kpi-provenance">
                              {isProvKpi
                                ? plural(provenanceRows.length, 'ligne utilisée', 'lignes utilisées')
                                : item.measure !== '—' && 'Cliquez sur le chiffre pour voir ses lignes'}
                              {item.kpiSkippedWarning && (
                                <div className="board-kpi-warning" data-testid="kpi-warning">
                                  {item.kpiSkippedWarning}
                                </div>
                              )}
                            </div>
                            <div
                              className="board-kpi-picker"
                              data-testid="kpi-picker"
                              onPointerDown={(ev) => ev.stopPropagation()}
                            >
                              <select
                                aria-label="Agrégat"
                                value={item.kpiAgg ?? 'mean'}
                                onChange={(ev) => {
                                  const value = ev.target.value
                                  if (isKpiAgg(value)) setKpiPicker(item.id, { kpiAgg: value })
                                }}
                              >
                                {KPI_AGGS.map((agg) => (
                                  <option key={agg} value={agg}>
                                    {KPI_AGG_LABELS[agg]}
                                  </option>
                                ))}
                              </select>
                              {item.kpiAgg === 'ratio' ? (
                                <>
                                  <ColumnSelect
                                    label="Numérateur"
                                    value={item.kpiNumerator}
                                    columns={valueColumns(item.kpiNumerator)}
                                    onPick={(col) => setKpiPicker(item.id, { kpiNumerator: col })}
                                  />
                                  <span className="board-kpi-ratio-sep">/</span>
                                  <ColumnSelect
                                    label="Dénominateur"
                                    value={item.kpiDenominator}
                                    columns={valueColumns(item.kpiDenominator)}
                                    onPick={(col) => setKpiPicker(item.id, { kpiDenominator: col })}
                                  />
                                </>
                              ) : (
                                <ColumnSelect
                                  label="Colonne"
                                  value={item.kpiColumn}
                                  columns={valueColumns(item.kpiColumn)}
                                  onPick={(col) => setKpiPicker(item.id, { kpiColumn: col })}
                                />
                              )}
                            </div>
                          </div>
                        )}
                        {item.type === 'chart' && (
                          <div className="board-chart-inner" data-testid="board-chart">
                            <div
                              className={`board-kpi-title${isEditing ? ' editing' : ''}`}
                              contentEditable={isEditing}
                              suppressContentEditableWarning
                              ref={isEditing ? editRef : undefined}
                              onBlur={isEditing ? commitEdit : undefined}
                              onKeyDown={isEditing ? onEditKeyDown : undefined}
                              onPointerDown={isEditing ? (ev) => ev.stopPropagation() : undefined}
                            >
                              {item.text.toUpperCase().startsWith('GRAPHE')
                                ? item.text
                                : `GRAPHE · ${item.text}`}
                            </div>
                            <div
                              className="board-chart-selector"
                              onPointerDown={(ev) => ev.stopPropagation()}
                            >
                              <select
                                className="board-chart-select"
                                data-testid="chart-kind-select"
                                aria-label="Type de graphe"
                                value={chartKind}
                                onChange={(ev) => {
                                  const v = ev.target.value
                                  if (!isChartKind(v)) return
                                  const automatic = ['Graphe', `Graphe · ${CHART_KIND_LABELS[chartKind]}`]
                                  patchItem('Type de graphe modifié', item.id, (it) => ({
                                    chartKind: v,
                                    text: automatic.includes(it.text) ? `Graphe · ${CHART_KIND_LABELS[v]}` : it.text,
                                  }))
                                }}
                              >
                                {!PICKER_CHART_KINDS.includes(chartKind) && (
                                  <option value={chartKind} disabled>
                                    {CHART_KIND_LABELS[chartKind]} (plus proposé)
                                  </option>
                                )}
                                {PICKER_CHART_KINDS.map((k) => (
                                  <option key={k} value={k}>
                                    {CHART_KIND_LABELS[k]}
                                  </option>
                                ))}
                              </select>
                            </div>
                            <div
                              className="board-kpi-picker"
                              data-testid="chart-columns"
                              onPointerDown={(ev) => ev.stopPropagation()}
                            >
                              {chartKind !== 'histogram' && (
                                <ColumnSelect
                                  label="Catégorie"
                                  value={item.chartCategoryColumn}
                                  columns={sheetCells?.[0] ?? []}
                                  onPick={(col) =>
                                    patchItem('Catégorie du graphe modifiée', item.id, (it) => ({
                                      chartCategoryColumn: col,
                                      // Stacked bars need two different columns: swap them.
                                      chartSeriesColumn:
                                        it.chartSeriesColumn === col ? it.chartCategoryColumn : it.chartSeriesColumn,
                                    }))
                                  }
                                />
                              )}
                              <ColumnSelect
                                label="Valeur"
                                value={item.chartValueColumn}
                                columns={valueColumns(item.chartValueColumn)}
                                onPick={(col) =>
                                  patchItem('Valeur du graphe modifiée', item.id, () => ({ chartValueColumn: col }))
                                }
                              />
                            </div>
                            <ChartBoundary resetKey={item.chartSeries}>
                              <ChartSvg series={item.chartSeries} />
                            </ChartBoundary>
                          </div>
                        )}
                        {item.type === 'arrow' && <div className="board-arrow-text">{item.text}</div>}
                      </div>
                    )
                  })}

                  {comments.map((c) => {
                    const target = items.find((i) => i.id === c.targetId)
                    if (!target) return null
                    // Top-right of the target card, fully above it (0px card overlap).
                    const left = Math.min(target.x + target.w - 200, canvasW - 220)
                    const top = Math.max(8, target.y - 58)
                    return (
                      <div
                        key={c.id}
                        className="board-pinned-comment"
                        data-testid="pinned-comment"
                        style={{ left, top }}
                      >
                        <span className="author">{c.author}</span>
                        {c.text}
                      </div>
                    )
                  })}

                  {marquee && (
                    <div
                      className="board-marquee"
                      style={{
                        left: marquee.x,
                        top: marquee.y,
                        width: marquee.w,
                        height: marquee.h,
                      }}
                    />
                  )}
                </div>
              </div>
            </div>
          </div>
        </section>
      }
      wid={
        <WhatIveDone
          scope={scopeLabel}
          day="Lun 13"
          items={widItems}
          onUndo={(id) => {
            undo(id)
          }}
        />
      }
      footer={
        <>
          {aiUnconfigured && (
            <div className="ai-unconfigured" data-testid="ai-unconfigured">
              IA non configurée — ajoutez une clé Groq dans Réglages.
            </div>
          )}
          <Footer
            placeholder="Propose une analyse…"
            onSubmit={handleAiQuery}
            action={
              <Link className="btn primary" to="/kpi">
                Vers KPI
              </Link>
            }
          />
          {aiProposal && (
            <AiProposal
              response={aiProposal.response}
              availableColumns={aiProposal.availableColumns}
              onAccept={handleAiAccept}
              onRefuse={handleAiRefuse}
            />
          )}
        </>
      }
    />
  )
}
