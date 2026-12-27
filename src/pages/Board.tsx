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
import { applyCsvToSource, markSourceAndGoldensStale } from '../board/compute.ts'
import {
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
  EMPTY_SOURCE_LABEL,
  KPI_H,
  KPI_W,
  MAX_SOURCES,
  ZOOM_STEP,
  bezierConnectorPath,
  canvasPoint,
  clampZoom,
  goldenChipLabel,
  goldenDims,
  inboundGolden,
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
import { ChartSvg } from '../components/ChartSvg'
import { KPI_AGG_LABELS, KPI_AGGS, isKpiAgg, numericColumnNames, parseCsv } from '../csv/index.ts'
import { AiProposal } from '../components/AiProposal'
import type { AiAction } from '../ai/actions'
import {
  CHART_KIND_LABELS,
  CHART_KINDS,
  chartKindIndex,
  engineDispatch,
  exportGoldenCsv,
  exportKpiSummaryCsv,
  isChartKind,
  kpiContributingRows,
  type ChartKind,
} from '../engine/index.ts'
import {
  allocId,
  applyWorkspaceConnectors,
  applyWorkspaceItems,
  getWorkspace,
  resetWorkspace,
  setWorkspaceItemsRaw,
} from '../workspace/store.ts'
import { useWorkspace } from '../workspace/useWorkspace.ts'

function kpiFormulaLabel(item: BoardItem): string {
  if (item.kpiAgg === 'ratio') {
    const num = item.kpiNumerator ?? '€'
    const den = item.kpiDenominator ?? 'Km'
    return `SUM(${num}) / SUM(${den})`
  }
  if (item.kpiAgg === 'sum') return `SUM(${item.kpiColumn ?? '…'})`
  if (item.kpiAgg === 'mean') return `AVG(${item.kpiColumn ?? '…'})`
  if (item.kpiAgg === 'count') return 'COUNT(*)'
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

function makeSource(x: number, y: number, alt: boolean): BoardItem {
  const dims = sourceDims('chip', EMPTY_SOURCE_LABEL)
  return {
    id: allocId('s'),
    type: 'source',
    x: snap(x, alt),
    y: snap(y, alt),
    w: dims.w,
    h: dims.h,
    text: EMPTY_SOURCE_LABEL,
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
    beginUndoable,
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
    count: number
    connectorId?: string
    end?: 'from' | 'to'
  } | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const zoomRef = useRef(zoom)
  zoomRef.current = zoom
  const pendingScrollRef = useRef<{ left: number; top: number } | null>(null)
  const editRef = useRef<HTMLDivElement>(null)
  const clickToggleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const itemsRef = useRef(items)
  itemsRef.current = items
  const connectorsRef = useRef(connectors)
  connectorsRef.current = connectors
  const selectedRef = useRef(selectedIds)
  selectedRef.current = selectedIds
  const marqueeRef = useRef(marquee)
  marqueeRef.current = marquee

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

  const applyCsv = useCallback(
    (id: string, loaded: LoadedCsv) => {
      applyItems(
        itemsRef.current.map((item) => (item.id === id ? applyCsvToSource(item, loaded) : item)),
      )
      if (loaded.error) {
        pushLog(`Erreur « ${loaded.name} »`)
      } else {
        pushLog(`Import « ${loaded.name} »`)
      }
    },
    [applyItems, pushLog],
  )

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

  const sourceWatchKey = items
    .filter((it) => it.type === 'source' && it.filePath)
    .map((it) => `${it.id}:${it.filePath}`)
    .sort()
    .join('|')

  useEffect(() => {
    const api = window.cutknot
    if (!api) return
    const watched = itemsRef.current.filter((item) => item.type === 'source' && item.filePath)
    const stops: Array<() => void> = []
    for (const item of watched) {
      const sourceId = item.id
      const filePath = item.filePath
      if (!filePath) continue
      stops.push(
        api.watchFile(filePath, () => {
          applyItems(markSourceAndGoldensStale(itemsRef.current, connectorsRef.current, sourceId))
          pushLog('Fichier modifié')
        }),
      )
    }
    return () => {
      for (const stop of stops) stop()
    }
  }, [sourceWatchKey, pushLog, applyItems])

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const tag = target?.tagName
      const typing =
        editingId != null ||
        target?.isContentEditable ||
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT'
      if (e.code === 'Space' && !typing) {
        e.preventDefault()
        setSpaceDown(true)
        return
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
      if (e.key === 'Delete' || e.key === 'Backspace') {
        e.preventDefault()
        const ids = selectedRef.current
        if (!ids.length) return
        const idSet = new Set(ids)
        applyConnectors(
          connectorsRef.current.filter(
            (c) => !idSet.has(c.id) && !idSet.has(c.fromId) && !idSet.has(c.toId),
          ),
        )
        applyItems(itemsRef.current.filter((it) => !idSet.has(it.id)))
        setSelectedIds([])
        setConnectorDraft(null)
        pushLog(ids.length === 1 ? 'Deleted 1 item' : `Deleted ${ids.length} items`)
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
  }, [editingId, pushLog, applyItems, applyConnectors])

  useEffect(() => {
    if (editingId && editRef.current) {
      editRef.current.focus()
      const range = document.createRange()
      range.selectNodeContents(editRef.current)
      const sel = window.getSelection()
      sel?.removeAllRanges()
      sel?.addRange(range)
    }
  }, [editingId])

  const commitEdit = useCallback(() => {
    if (!editingId || !editRef.current) {
      setEditingId(null)
      return
    }
    const text = (editRef.current.textContent ?? '').trim() || '…'
    const id = editingId
    setWorkspaceItemsRaw(
      itemsRef.current.map((it) => {
        if (it.id !== id) return it
        if (it.type === 'source' && it.view !== 'apercu') {
          const dims = sourceDims('chip', text)
          return { ...it, text, w: dims.w, h: dims.h }
        }
        if (it.type === 'golden' && it.view !== 'apercu') {
          const dims = goldenDims('chip', text)
          return { ...it, text, w: dims.w, h: dims.h }
        }
        return { ...it, text }
      }),
    )
    syncRefsFromStore()
    setEditingId(null)
    pushLog(`Edited “${text.slice(0, 28)}”`)
  }, [editingId, pushLog, syncRefsFromStore])

  const handleAiQuery = useCallback(async (query: string, sourceId?: string) => {
    const api = window.cutknot?.ai
    if (!api) {
      pushLog('AI non disponible (mode web)')
      setAiUnconfigured(true)
      return
    }

    const sources = items.filter((it) => it.type === 'source' && it.cells && it.cells.length > 0)
    if (sources.length === 0) {
      pushLog('Aucune Source avec données')
      return
    }

    const selected = sourceId ? sources.find((s) => s.id === sourceId) : undefined
    const primary =
      selected ??
      (selectedIds.length === 1 ? sources.find((s) => s.id === selectedIds[0]) : undefined) ??
      sources[0]!
    const headers = primary.cells?.[0] ?? []

    try {
      pushLog(`Demande AI: ${query}`, 'current')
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
      pushLog(`Erreur AI: ${String(error)}`)
    }
  }, [items, pushLog, selectedIds])

  const handleAiAccept = useCallback((action: AiAction) => {
    if (!aiProposal) return
    const target = items.find((it) => it.id === aiProposal.targetSourceId && it.type === 'source')
    if (!target?.cells) {
      pushLog('Source cible introuvable')
      setAiProposal(null)
      return
    }

    const otherSources = items.filter(
      (it) => it.type === 'source' && it.id !== target.id && it.cells && it.cells.length > 0,
    )
    const right = action.type === 'join' ? otherSources[0] : undefined
    const result = engineDispatch({
      op: 'ai_action',
      cells: target.cells,
      fanout: target.joinFanout,
      rightCells: right?.cells,
      rightSourceName: right?.text,
      action,
    })
    if (!result.ok || result.op !== 'ai_action') {
      pushLog(result.log)
      setAiProposal(null)
      return
    }

    beginUndoable(
      `${result.log} (avant: ${result.beforeRows} lignes, après: ${result.afterRows} lignes)`,
    )
    let nextItems = items.map((item) =>
      item.id === target.id
        ? { ...item, cells: result.cells, joinFanout: result.fanout ?? item.joinFanout }
        : item,
    )

    if (result.kpi) {
      const kpiItem = makeKpi(target.x + 220, target.y + 40, false)
      kpiItem.text = result.kpi.title
      kpiItem.measure = result.kpi.measure
      kpiItem.kpiReady = true
      kpiItem.kpiAgg = result.kpi.agg
      kpiItem.kpiColumn = result.kpi.column
      kpiItem.kpiNumerator = result.kpi.numerator
      kpiItem.kpiDenominator = result.kpi.denominator
      kpiItem.kpiSkippedWarning = result.kpi.skippedWarning
      nextItems = [...nextItems, kpiItem]
    }

    applyItems(nextItems)
    if (result.orphanLog) pushLog(result.orphanLog)
    if (result.fanoutLog) pushLog(result.fanoutLog)
    setAiProposal(null)
  }, [aiProposal, items, pushLog, applyItems, beginUndoable])

  const handleAiRefuse = useCallback(() => {
    pushLog('Proposition AI refusée')
    setAiProposal(null)
  }, [pushLog])

  const acceptSimulatedProposal = useCallback(
    (sourceId: string, action: AiAction) => {
      const target = itemsRef.current.find((it) => it.id === sourceId && it.type === 'source')
      if (!target?.cells) throw new Error('target source missing')
      setAiProposal({
        response: { proposal: action, deterministic: true },
        availableColumns: target.cells[0] ?? [],
        targetSourceId: sourceId,
      })
      const otherSources = itemsRef.current.filter(
        (it) => it.type === 'source' && it.id !== sourceId && it.cells && it.cells.length > 0,
      )
      const right = action.type === 'join' ? otherSources[0] : undefined
      const result = engineDispatch({
        op: 'ai_action',
        cells: target.cells,
        fanout: target.joinFanout,
        rightCells: right?.cells,
        rightSourceName: right?.text,
        action,
      })
      if (!result.ok || result.op !== 'ai_action') {
        throw new Error(result.log)
      }
      let nextItems = itemsRef.current.map((item) =>
        item.id === sourceId
          ? { ...item, cells: result.cells, joinFanout: result.fanout ?? item.joinFanout }
          : item,
      )
      if (result.kpi) {
        const kpiItem = makeKpi(target.x + 220, target.y + 40, false)
        kpiItem.text = result.kpi.title
        kpiItem.measure = result.kpi.measure
        kpiItem.kpiReady = true
        kpiItem.kpiAgg = result.kpi.agg
        kpiItem.kpiColumn = result.kpi.column
        kpiItem.kpiNumerator = result.kpi.numerator
        kpiItem.kpiDenominator = result.kpi.denominator
        kpiItem.kpiSkippedWarning = result.kpi.skippedWarning
        nextItems = [...nextItems, kpiItem]
      }
      applyItems(nextItems)
      if (result.orphanLog) pushLog(result.orphanLog)
      if (result.fanoutLog) pushLog(result.fanoutLog)
      pushLog(
        `${result.log} (avant: ${result.beforeRows} lignes, après: ${result.afterRows} lignes)`,
      )
      setAiProposal(null)
      return {
        beforeRows: result.beforeRows,
        afterRows: result.afterRows,
        log: result.log,
        measure: result.kpi?.measure,
      }
    },
    [applyItems, pushLog],
  )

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
      if (connectorDraft === item.id) return
      const id = allocId('c')
      applyConnectors([...connectorsRef.current, { id, type: 'connector', fromId: connectorDraft, toId: item.id }])
      setConnectorDraft(null)
      setSelectedIds([id])
      setTool('Select')
      pushLog('Created connector')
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
    const disableSnap = e.altKey
    setWorkspaceItemsRaw(
      itemsRef.current.map((it) => {
        const o = d.origins[it.id]
        if (!o) return it
        return {
          ...it,
          x: snap(o.x + dx, disableSnap),
          y: snap(o.y + dy, disableSnap),
        }
      }),
    )
    syncRefsFromStore()
  }

  const itemAtPoint = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current
    if (!canvas) return undefined
    const p = canvasPoint(canvas, clientX, clientY, zoomRef.current)
    const hit = [...itemsRef.current]
      .reverse()
      .find((it) => rectsIntersect({ x: p.x, y: p.y, w: 1, h: 1 }, { x: it.x, y: it.y, w: it.w, h: it.h }))
    return hit
  }

  const onPointerUp = (e: ReactPointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const canvas = canvasRef.current

    if (d.mode === 'retarget' && d.connectorId && d.end) {
      const hit = itemAtPoint(e.clientX, e.clientY)
      if (hit) {
        applyConnectors(
          connectorsRef.current.map((c) => {
            if (c.id !== d.connectorId) return c
            if (d.end === 'from' && hit.id !== c.toId) return { ...c, fromId: hit.id }
            if (d.end === 'to' && hit.id !== c.fromId) return { ...c, toId: hit.id }
            return c
          }),
        )
        pushLog('Flèche déplacée')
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
    } else if (d.mode === 'move' && d.moved) {
      pushLog(d.count === 1 ? 'Moved 1 item' : `Moved ${d.count} items`)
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
      const type: ItemType =
        tool === 'Source' ? 'source' : tool === 'Golden' ? 'golden' : tool === 'KPI' ? 'kpi' : 'chart'
      if (type === 'source' && sourceCount(items) >= MAX_SOURCES) {
        pushLog('10 sources max')
        return
      }
      const item =
        type === 'source'
          ? makeSource(p.x, p.y, e.altKey)
          : type === 'golden'
            ? makeGolden(p.x, p.y, e.altKey)
            : type === 'kpi'
              ? makeKpi(p.x, p.y, e.altKey)
              : makeChart(p.x, p.y, e.altKey)
      applyItems([...items, item])
      setSelectedIds([item.id])
      setTool('Select')
      pushLog(`Created ${type} “${item.text}”`)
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

  const dropOnSource = async (id: string, file: File) => {
    const loaded = await loadedCsvFromFile(file)
    applyCsv(id, loaded)
  }

  const dropOnCanvas = async (file: File, x: number, y: number) => {
    if (sourceCount(itemsRef.current) >= MAX_SOURCES) {
      pushLog('10 sources max')
      return
    }
    const item = makeSource(x, y, false)
    applyItems([...itemsRef.current, item])
    setSelectedIds([item.id])
    const loaded = await loadedCsvFromFile(file)
    applyCsv(item.id, loaded)
  }

  const onDropCanvas = (e: ReactDragEvent) => {
    if (![...e.dataTransfer.types].includes('Files')) return
    e.preventDefault()
    finishDrop()
    const file = [...e.dataTransfer.files].find((f) => {
      const n = f.name.toLowerCase()
      return n.endsWith('.csv') || n.endsWith('.xlsx')
    })
    if (!file) return
    const canvas = canvasRef.current
    if (!canvas) return
    const p = canvasPoint(canvas, e.clientX, e.clientY, zoomRef.current)
    void dropOnCanvas(file, p.x, p.y)
  }

  const onDropItem = (e: ReactDragEvent, item: BoardItem) => {
    if (item.type !== 'source') return
    if (![...e.dataTransfer.types].includes('Files')) return
    e.preventDefault()
    e.stopPropagation()
    finishDrop()
    const file = [...e.dataTransfer.files].find((f) => {
      const n = f.name.toLowerCase()
      return n.endsWith('.csv') || n.endsWith('.xlsx')
    })
    if (!file) return
    void dropOnSource(item.id, file)
  }

  const setKpiPicker = (id: string, patch: Partial<Pick<BoardItem, 'kpiAgg' | 'kpiColumn' | 'kpiNumerator' | 'kpiDenominator'>>) => {
    applyItems(
      itemsRef.current.map((item) => (item.id === id ? { ...item, ...patch, kpiReady: true } : item)),
    )
  }

  const openZoom = (id: string) => {
    navigate(`/forge?table=${encodeURIComponent(id)}`)
  }

  const toggleKpiProvenance = (item: BoardItem) => {
    if (item.type !== 'kpi') return
    if (provenanceKpiId === item.id) {
      clearKpiProvenance()
      return
    }
    const golden = inboundGolden(item.id, itemsRef.current, connectorsRef.current)
    if (!golden?.cells || !item.kpiAgg) return
    const prov = kpiContributingRows(
      golden.cells,
      {
        agg: item.kpiAgg,
        column: item.kpiColumn,
        numerator: item.kpiNumerator,
        denominator: item.kpiDenominator,
      },
      golden.joinFanout,
    )
    setKpiProvenance(item.id, prov.rowIndices)
  }

  const saveProject = async () => {
    const json = exportJson(zoom)
    const path = await saveTextFile(json, {
      defaultPath: 'projet.cutknot',
      filters: [
        { name: 'Cut Knot', extensions: ['cutknot'] },
        { name: 'All files', extensions: ['*'] },
      ],
    })
    if (path) pushLog(`Enregistré « ${path.split(/[/\\]/).pop()} »`)
  }

  const openProject = async () => {
    const opened = await openTextFile([
      { name: 'Cut Knot', extensions: ['cutknot'] },
      { name: 'All files', extensions: ['*'] },
    ])
    if (!opened) return
    importJson(opened.text, opened.path)
    pushLog(`Ouvert « ${opened.path.split(/[/\\]/).pop()} »`)
  }

  const exportCsv = async () => {
    const golden = itemsRef.current.find((i) => i.type === 'golden' && i.cells)
    const kpis = itemsRef.current
      .filter((i) => i.type === 'kpi')
      .map((i) => ({
        title: i.text,
        measure: i.measure ?? '—',
        agg: i.kpiAgg,
        column: i.kpiColumn ?? i.kpiNumerator,
      }))
    const body = [
      golden?.cells ? exportGoldenCsv(golden.cells) : '',
      '',
      exportKpiSummaryCsv(kpis),
    ].join('\n')
    await saveTextFile(body, {
      defaultPath: 'golden-export.csv',
      filters: [{ name: 'CSV', extensions: ['csv'] }],
    })
    pushLog('Export CSV Golden + KPI')
  }

  useEffect(() => {
    if (!setHeaderActions) return
    setHeaderActions(
      <>
        <button
          type="button"
          className="header-ghost-btn"
          data-testid="header-save"
          onClick={() => void saveProject()}
        >
          Enregistrer
        </button>
        <button
          type="button"
          className="header-ghost-btn"
          data-testid="header-open"
          onClick={() => void openProject()}
        >
          Ouvrir
        </button>
        <button
          type="button"
          className="header-ghost-btn"
          data-testid="header-export-csv"
          onClick={() => void exportCsv()}
        >
          Export CSV
        </button>
      </>,
    )
    return () => setHeaderActions(null)
    // Stable chrome: callbacks close over latest refs via function bodies.
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
      createSource: (x, y) => {
        const item = makeSource(x, y, false)
        applyItems([...itemsRef.current, item])
        return item.id
      },
      createGolden: (x, y) => {
        const item = makeGolden(x, y, false)
        applyItems([...itemsRef.current, item])
        return item.id
      },
      createKpi: (x, y) => {
        const item = makeKpi(x, y, false)
        applyItems([...itemsRef.current, item])
        return item.id
      },
      createChart: (x, y) => {
        const item = makeChart(x, y, false)
        applyItems([...itemsRef.current, item])
        return item.id
      },
      connect: (fromId, toId) => {
        const id = allocId('c')
        const from = itemsRef.current.find((i) => i.id === fromId)
        const to = itemsRef.current.find((i) => i.id === toId)
        let label: string | undefined
        if (from?.type === 'source' && to?.type === 'golden') label = 'Join · ID'
        if (from?.type === 'golden' && to?.type === 'kpi') label = 'Ratio'
        if ((from?.type === 'golden' || from?.type === 'source') && to?.type === 'chart') {
          label = 'Grouper · Zone'
        }
        applyConnectors([
          ...connectorsRef.current,
          { id, type: 'connector', fromId, toId, label },
        ])
        return id
      },
      retarget: (connectorId, fromId, toId) => {
        applyConnectors(
          connectorsRef.current.map((c) => {
            if (c.id !== connectorId) return c
            return { ...c, fromId: fromId ?? c.fromId, toId: toId ?? c.toId }
          }),
        )
      },
      setKpiPicker: (id, spec) => {
        applyItems(
          itemsRef.current.map((item) =>
            item.id === id
              ? {
                  ...item,
                  kpiReady: true,
                  kpiAgg: spec.agg,
                  kpiColumn: spec.column ?? item.kpiColumn,
                  kpiNumerator: spec.numerator ?? item.kpiNumerator,
                  kpiDenominator: spec.denominator ?? item.kpiDenominator,
                  text: spec.title ?? item.text,
                }
              : item,
          ),
        )
      },
      setChartKind: (id, kind) => {
        applyItems(
          itemsRef.current.map((item) =>
            item.id === id && item.type === 'chart'
              ? {
                  ...item,
                  chartKind: kind,
                  text:
                    kind === 'bar_vertical'
                      ? 'GRAPHE · COÛT PAR ZONE (€)'
                      : `GRAPHE · ${CHART_KIND_LABELS[kind]}`,
                }
              : item,
          ),
        )
      },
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
      loadProjectJson: (json) => importJson(json),
      zoomToForge: (id) => openZoom(id),
      zoomToFit: () => zoomToFit(),
      reset: () => {
        resetWorkspace()
        syncRefsFromStore()
        setSelectedIds([])
        setZoom(1)
      },
      acceptSimulatedProposal: (sourceId, action) => acceptSimulatedProposal(sourceId, action),
      refuseSimulatedProposal: () => {
        pushLog('Proposition AI refusée')
        setAiProposal(null)
      },
    }
    return () => {
      delete window.__cutknotBoard
    }
  }, [
    applyCsv,
    applyItems,
    applyConnectors,
    acceptSimulatedProposal,
    pushLog,
    addComment,
    exportJson,
    importJson,
    navigate,
  ])

  const primaryItem = selectedIds.length === 1 ? items.find((i) => i.id === selectedIds[0]) : undefined
  const primaryConn = selectedIds.length === 1 ? connectors.find((c) => c.id === selectedIds[0]) : undefined

  const widItems =
    selectedIds.length > 1
      ? [
          { t: 'now', a: `Selected ${selectedIds.length} items`, state: 'current' as const },
          ...log.slice(0, 5).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
        ]
      : primaryItem
        ? [
            {
              t: 'now',
              a: `Selected ${primaryItem.type}: “${primaryItem.text}”`,
              state: 'current' as const,
            },
            {
              t: 'pos',
              a: `at (${Math.round(primaryItem.x)}, ${Math.round(primaryItem.y)})`,
              state: 'current' as const,
            },
            ...log.slice(0, 4).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
          ]
        : primaryConn
          ? [
              { t: 'now', a: 'Selected connector', state: 'current' as const },
              ...log.slice(0, 5).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
            ]
          : connectorDraft
            ? [
                { t: 'now', a: 'Pick connector target…', state: 'current' as const },
                ...log.slice(0, 5).map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state })),
              ]
            : log.map((e) => ({ id: e.id, t: e.t, a: e.a, state: e.state }))

  const scopeLabel =
    selectedIds.length > 1
      ? `${selectedIds.length} selected`
      : primaryItem
        ? primaryItem.text.slice(0, 28)
        : primaryConn
          ? 'Connector'
          : 'Global'

  const canvasW = Math.max(1200, ...items.map((i) => i.x + i.w + 200))
  const canvasH = Math.max(800, ...items.map((i) => i.y + i.h + 200))

  return (
    <Shell3
      hideTools
      center={
        <section className="panel board-vision" data-testid="board-vision">
          <div className="board-canvas-wrap">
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
            <div
              className={`board-canvas tool-${tool.toLowerCase()}${spaceDown ? ' panning' : ''}${connectorDraft ? ' connecting' : ''}${dropTargetId === 'canvas' ? ' is-drop-target' : ''}`}
              ref={canvasRef}
              data-testid="board-canvas"
              onPointerDown={onCanvasPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onDragOver={onDragOverCanvas}
              onDragLeave={() => setDropTargetId(null)}
              onDrop={onDropCanvas}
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
                      const path = bezierConnectorPath(from, to)
                      const selected = selectedIds.includes(c.id)
                      const label = c.label ?? ''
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
                    const isChip = (item.type === 'source' || item.type === 'golden') && item.view !== 'apercu'
                    const mini =
                      isApercu && grid
                        ? miniPreviewColumns(grid)
                        : { rows: [] as string[][], colIndices: [] as number[], hiddenCols: 0 }
                    const headers = mini.rows[0] ?? grid?.[0] ?? []
                    const fullHeaderCount = grid?.[0]?.length ?? 0
                    const kpiCols =
                      item.type === 'kpi'
                        ? numericColumnNames(
                            items.find((row) =>
                              connectors.some(
                                (c) => c.fromId === row.id && c.toId === item.id && row.type === 'golden',
                              ),
                            )?.cells,
                          )
                        : []
                    const chartKind: ChartKind =
                      item.chartKind && isChartKind(String(item.chartKind))
                        ? (item.chartKind as ChartKind)
                        : CHART_KINDS[0]
                    return (
                      <div
                        key={item.id}
                        data-testid={`item-${item.id}`}
                        data-item-type={item.type}
                        className={`board-item board-${item.type}${isApercu ? ' is-apercu' : ''}${selected ? ' selected' : ''}${connectorDraft === item.id ? ' connect-source' : ''}${dropTargetId === item.id ? ' is-drop-target' : ''}${item.stale ? ' is-stale' : ''}${item.error ? ' is-error' : ''}`}
                        style={{
                          left: item.x,
                          top: item.y,
                          width: item.w,
                          minHeight: item.h,
                          height: isChip || item.type === 'kpi' || item.type === 'chart' ? item.h : undefined,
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
                              contentEditable={isEditing}
                              suppressContentEditableWarning
                              ref={isEditing ? editRef : undefined}
                              onBlur={isEditing ? commitEdit : undefined}
                              onKeyDown={isEditing ? onEditKeyDown : undefined}
                              onPointerDown={isEditing ? (ev) => ev.stopPropagation() : undefined}
                            >
                              {goldenChipLabel(item)}
                            </div>
                          </div>
                        )}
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
                                {item.type === 'golden' ? goldenChipLabel(item) : item.text}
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
                                          item.type === 'golden' &&
                                          provenanceKpiId != null &&
                                          provenanceRows.includes(ri)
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
                                <div className="board-table-foot">
                                  <span>
                                    {rowCountOf(item.cells)} lignes
                                    {item.type === 'golden'
                                      ? ` · ${item.lostRows ?? 0} ligne${(item.lostRows ?? 0) === 1 ? '' : 's'} perdue${(item.lostRows ?? 0) === 1 ? '' : 's'}`
                                      : ' · Source'}
                                    {mini.hiddenCols > 0
                                      ? ` · +${mini.hiddenCols} col.`
                                      : fullHeaderCount > headers.length
                                        ? ` · +${fullHeaderCount - headers.length} col.`
                                        : ''}
                                  </span>
                                  {item.type === 'golden' && (item.lostRows ?? 0) === 0 && (
                                    <span className="board-zero-loss" data-testid="zero-loss">
                                      0 ligne perdue
                                    </span>
                                  )}
                                </div>
                              </>
                            ) : (
                              <div className="board-empty-grid">Choisir CSV</div>
                            )}
                          </div>
                        )}
                        {item.error && (
                          <div className="board-source-error" data-testid="source-error">
                            {item.error}
                          </div>
                        )}
                        {item.stale && (
                          <button
                            type="button"
                            className="board-stale"
                            data-testid="source-stale"
                            onPointerDown={(ev) => ev.stopPropagation()}
                            onClick={(ev) => {
                              ev.stopPropagation()
                              if (item.type === 'source') void reloadSource(item.id)
                            }}
                          >
                            {item.type === 'source' ? 'fichier modifié' : 'obsolète'}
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
                                className={`board-kpi-measure${provenanceKpiId === item.id ? ' is-provenance' : ''}`}
                                data-testid="kpi-measure"
                                data-provenance={provenanceKpiId === item.id ? '1' : undefined}
                                title="1 clic — provenance des lignes"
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
                            <div
                              className={`board-kpi-caption${item.kpiSkippedWarning ? ' has-warning' : ''}`}
                              data-testid="kpi-provenance"
                            >
                              {item.kpiSkippedWarning
                                ? `${provenanceKpiId === item.id ? `${provenanceRows.length} lignes sources surlignées · ` : ''}${item.kpiSkippedWarning}`
                                : provenanceKpiId === item.id
                                  ? `Cliquer sur le chiffre surligne les ${provenanceRows.length} lignes sources · Traçabilité 1 clic · 0 cellule ignorée`
                                  : 'Cliquer sur le chiffre surligne les lignes sources · Traçabilité 1 clic · 0 cellule ignorée'}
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
                                  <select
                                    aria-label="Numérateur"
                                    value={item.kpiNumerator ?? ''}
                                    onChange={(ev) => setKpiPicker(item.id, { kpiNumerator: ev.target.value })}
                                  >
                                    <option value="">—</option>
                                    {kpiCols.map((col) => (
                                      <option key={`n-${col}`} value={col}>
                                        {col}
                                      </option>
                                    ))}
                                  </select>
                                  <span className="board-kpi-ratio-sep">/</span>
                                  <select
                                    aria-label="Dénominateur"
                                    value={item.kpiDenominator ?? ''}
                                    onChange={(ev) => setKpiPicker(item.id, { kpiDenominator: ev.target.value })}
                                  >
                                    <option value="">—</option>
                                    {kpiCols.map((col) => (
                                      <option key={`d-${col}`} value={col}>
                                        {col}
                                      </option>
                                    ))}
                                  </select>
                                </>
                              ) : (
                                <select
                                  aria-label="Colonne"
                                  value={item.kpiColumn ?? ''}
                                  onChange={(ev) => setKpiPicker(item.id, { kpiColumn: ev.target.value })}
                                >
                                  <option value="">—</option>
                                  {kpiCols.map((col) => (
                                    <option key={col} value={col}>
                                      {col}
                                    </option>
                                  ))}
                                </select>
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
                                  if (isChartKind(v)) {
                                    applyItems(
                                      itemsRef.current.map((it) =>
                                        it.id === item.id
                                          ? {
                                              ...it,
                                              chartKind: v,
                                              text: `Graphe · ${CHART_KIND_LABELS[v]}`,
                                            }
                                          : it,
                                      ),
                                    )
                                  }
                                }}
                              >
                                {CHART_KINDS.map((k, i) => (
                                  <option key={k} value={k}>
                                    {CHART_KIND_LABELS[k]} ({i + 1} / 10)
                                  </option>
                                ))}
                              </select>
                              <span data-testid="chart-kind-index" hidden>
                                {chartKindIndex(chartKind)} / 10
                              </span>
                            </div>
                            <ChartSvg series={item.chartSeries} />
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
