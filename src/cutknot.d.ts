import type { AiAction } from './ai/actions'
import type { CutKnotBridge } from './bridge'
import type { BoardItem, Connector, SourceView } from './board/model'
import type { KpiAgg } from './csv/kpi'
import type { ChartKind } from './engine/charts'
import type { ForgeRequest } from './engine/types'
import type { PinnedComment } from './engine/project'

export type CutKnotBoardTestApi = {
  getState: () => { items: BoardItem[]; connectors: Connector[]; comments: PinnedComment[] }
  getLog: () => Array<{ id: string; t: string; a: string; state?: string }>
  loadFromPath: (id: string, filePath: string) => Promise<void>
  loadFromText: (id: string, fileName: string, text: string) => void
  /** Direct cells injection for large harness datasets (skips CSV parse). */
  loadCells: (id: string, cells: string[][], fileName?: string) => void
  createSource: (x: number, y: number) => string
  createGolden: (x: number, y: number) => string
  createKpi: (x: number, y: number) => string
  createChart: (x: number, y: number) => string
  connect: (fromId: string, toId: string) => string
  retarget: (connectorId: string, fromId?: string, toId?: string) => void
  setKpiPicker: (
    id: string,
    spec: { agg: KpiAgg; column?: string; numerator?: string; denominator?: string; title?: string },
  ) => void
  setChartKind: (id: string, kind: ChartKind) => void
  setView: (id: string, view: SourceView) => void
  addComment: (targetId: string, author: string, text: string) => PinnedComment
  getComments: () => PinnedComment[]
  saveProjectJson: () => string
  loadProjectJson: (json: string) => void
  zoomToForge: (id: string) => void
  zoomToFit: () => void
  reset: () => void
  /** Simulated AI accept for harness (deterministic fixture, no live Groq). */
  acceptSimulatedProposal: (
    sourceId: string,
    action: AiAction,
  ) => { beforeRows: number; afterRows: number; log: string; measure?: string }
  refuseSimulatedProposal: () => void
}

export type CutKnotForgeTestApi = {
  listTables: () => Array<{ id: string; name: string; type: 'source' | 'golden'; rowCount: number }>
  setActive: (id: string) => void
  run: (
    tableId: string,
    forge: ForgeRequest,
  ) => { beforeRows: number; afterRows: number; log: string; measure?: string }
}

declare global {
  interface Window {
    /** Secure desktop bridge. Defined only in the Electron renderer. */
    readonly cutknot?: CutKnotBridge
    /** Harness / smoke hook. Present on the Board route. */
    __cutknotBoard?: CutKnotBoardTestApi
    /** Harness hook. Present on the Forge route. */
    __cutknotForge?: CutKnotForgeTestApi
  }
}

export {}
