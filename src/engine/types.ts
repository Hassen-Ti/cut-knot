/** JSON-serializable Engine contract. Phase 2 swaps the TS body for Rust/Tauri. */

import type { AiAction, CreateKpiAction } from '../ai/actions.ts'
import type { JoinFanout } from '../csv/fanout.ts'
import type { JoinKey } from '../csv/join.ts'
import type { KpiAgg, KpiSpec } from '../csv/kpi.ts'
import type { ColumnFormula, ColumnNote } from '../formula/columns.ts'
import type { ChartSeriesResult, ChartSpec } from './charts.ts'
import type { GroupByAgg } from './groupby.ts'

export type EngineTable = string[][]

export type EngineKpiResult = {
  value: number | null
  measure: string
  skippedCells: number
  skippedByColumn?: Record<string, number>
  skippedWarning?: string
}

export type EngineJoinResult = {
  cells: EngineTable
  key: JoinKey | null
  aggregatedRightRows: number
  orphanRightRows: number
  aggregateLog?: string
  orphanLog?: string
}

export type ForgeFilterPredicate = {
  column: string
  contains: string
}

export type ForgeSelectRequest = {
  tool: 'Select'
}

export type ForgeFilterRequest = {
  tool: 'Filter'
  predicates: ForgeFilterPredicate[]
}

export type ForgeSortRequest = {
  tool: 'Sort'
  column: string
  direction: 'asc' | 'desc'
}

export type ForgeSumRequest = {
  tool: 'SUM'
  column: string
  groupBy?: string
}

export type ForgeIfRequest = {
  tool: 'IF'
  condition: {
    column: string
    operator: '>' | '<' | '=' | '!=' | '>=' | '<='
    value: string | number
  }
  thenValue: string | number
  elseValue: string | number
  targetColumn: string
}

export type ForgeGroupByRequest = {
  tool: 'GroupBy'
  categoryColumn: string
  valueColumn: string
  agg: GroupByAgg
}

export type ForgeFormulaRequest = {
  tool: 'Formula'
  /** `[Montant] / [Km]`, with or without a leading « = ». */
  formula: string
  targetColumn: string
}

export type ForgeRequest =
  | ForgeSelectRequest
  | ForgeFilterRequest
  | ForgeSortRequest
  | ForgeSumRequest
  | ForgeIfRequest
  | ForgeGroupByRequest
  | ForgeFormulaRequest

export type ForgeToolName = ForgeRequest['tool']

export const FORGE_ENGINE_TOOLS = ['Select', 'Filter', 'Sort', 'SUM', 'Formula', 'IF', 'GroupBy'] as const

export type EngineLoadCsvRequest = {
  op: 'load_csv'
  text: string
}

export type EngineLoadCsvBytesRequest = {
  op: 'load_csv_bytes'
  /** Raw file bytes as base64 — encoding detection stays in the engine. */
  bytesBase64: string
}

export type EngineLoadXlsxBytesRequest = {
  op: 'load_xlsx_bytes'
  /** Raw .xlsx file bytes as base64. */
  bytesBase64: string
}

export type EngineComputeChartRequest = {
  op: 'compute_chart'
  cells: EngineTable
  spec: ChartSpec
  /** Columns of the table copied by a join — each joined row is counted once. */
  fanout?: JoinFanout[]
}

export type EngineGroupByRequest = {
  op: 'group_by'
  cells: EngineTable
  categoryColumn: string
  valueColumn: string
  agg: GroupByAgg
  /** Columns of the table copied by a join — each joined row is counted once. */
  fanout?: JoinFanout[]
}

export type EngineLeftJoinRequest = {
  op: 'left_join'
  left: EngineTable
  right: EngineTable
  rightSourceName?: string
  /** Fan-out already present in `left`. */
  leftFanout?: JoinFanout[]
}

export type EngineComputeKpiRequest = {
  op: 'compute_kpi'
  cells: EngineTable
  spec: KpiSpec
  /** Columns of the table copied by a join — each joined row is counted once. */
  fanout?: JoinFanout[]
}

export type EngineAiActionRequest = {
  op: 'ai_action'
  cells: EngineTable
  action: AiAction
  rightCells?: EngineTable
  /** Columns of `rightCells` copied by an earlier join. */
  rightFanout?: JoinFanout[]
  rightSourceName?: string
  /** Columns of the table copied by a join — each joined row is counted once. */
  fanout?: JoinFanout[]
}

export type EngineForgeRequest = {
  op: 'forge'
  cells: EngineTable
  forge: ForgeRequest
  /** Columns of the table copied by a join — each joined row is counted once. */
  fanout?: JoinFanout[]
  /** Columns filled by a formula, computed again after the tool ran. */
  formulas?: ColumnFormula[]
  /** What to say about the other columns next to a total. */
  notes?: ColumnNote[]
}

export type EngineRequest =
  | EngineLoadCsvRequest
  | EngineLoadCsvBytesRequest
  | EngineLoadXlsxBytesRequest
  | EngineLeftJoinRequest
  | EngineComputeKpiRequest
  | EngineComputeChartRequest
  | EngineGroupByRequest
  | EngineAiActionRequest
  | EngineForgeRequest

export type EngineMutationMeta = {
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
  /** Present when an op yields a KPI measure (SUM / create_kpi). */
  kpi?: CreateKpiAction & { measure: string; skippedWarning?: string }
  orphanLog?: string
  aggregateLog?: string
}

export type EngineLoadCsvResponse = {
  op: 'load_csv'
  ok: true
  cells: EngineTable
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
}

export type EngineLoadCsvBytesResponse = {
  op: 'load_csv_bytes'
  ok: true
  cells: EngineTable
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
}

export type EngineLoadXlsxBytesResponse = {
  op: 'load_xlsx_bytes'
  ok: true
  cells: EngineTable
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
}

export type EngineComputeChartResponse = {
  op: 'compute_chart'
  ok: true
  cells: EngineTable
  chart: ChartSeriesResult
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
}

export type EngineGroupByResponse = {
  op: 'group_by'
  ok: true
  cells: EngineTable
  beforeRows: number
  afterRows: number
  affectedRows: number
  skippedCells: number
  skippedByColumn: Record<string, number>
  total: number
  log: string
}

export type EngineLeftJoinResponse = {
  op: 'left_join'
  ok: true
  cells: EngineTable
  key: JoinKey | null
  aggregatedRightRows: number
  orphanRightRows: number
  /** Left rows (blank keys included) that found nothing on the right. */
  unmatchedLeftRows: number
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
  aggregateLog?: string
  orphanLog?: string
  repeatedLeftRows: number
  /** Pass back as `fanout` when aggregating `cells`. */
  fanout?: JoinFanout[]
  fanoutLog?: string
}

export type EngineComputeKpiResponse = {
  op: 'compute_kpi'
  ok: true
  cells: EngineTable
  kpi: EngineKpiResult
  agg: KpiAgg
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
}

export type EngineAiActionResponse = {
  op: 'ai_action'
  ok: true
  cells: EngineTable
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
  kpi?: CreateKpiAction & { measure: string; skippedWarning?: string }
  orphanLog?: string
  /** Pass back as `fanout` when aggregating `cells`. */
  fanout?: JoinFanout[]
  fanoutLog?: string
}

export type EngineForgeResponse = {
  op: 'forge'
  ok: true
  cells: EngineTable
  tool: ForgeToolName
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
  kpi?: CreateKpiAction & { measure: string; skippedWarning?: string }
  /** Non-mutating SUM measure when no groupBy summary table was built. */
  measure?: string
  /** What the user must know about the result, already part of `log`. */
  note?: string
  /** Copied columns of the new `cells`; absent = same as before the tool ran. */
  fanout?: JoinFanout[]
  /** Formula columns of the new `cells`; absent = same as before the tool ran. */
  formulas?: ColumnFormula[]
}

export type EngineErrorResponse = {
  ok: false
  op: EngineRequest['op']
  error: string
  cells?: EngineTable
  beforeRows: number
  afterRows: number
  affectedRows: number
  log: string
}

export type EngineResponse =
  | EngineLoadCsvResponse
  | EngineLoadCsvBytesResponse
  | EngineLoadXlsxBytesResponse
  | EngineLeftJoinResponse
  | EngineComputeKpiResponse
  | EngineComputeChartResponse
  | EngineGroupByResponse
  | EngineAiActionResponse
  | EngineForgeResponse
  | EngineErrorResponse

/** Round-trip helper — proves the contract is JSON-serializable. */
export function encodeEngineRequest(request: EngineRequest): string {
  return JSON.stringify(request)
}

export function decodeEngineRequest(json: string): EngineRequest {
  return JSON.parse(json) as EngineRequest
}

export function encodeEngineResponse(response: EngineResponse): string {
  return JSON.stringify(response)
}

export function decodeEngineResponse(json: string): EngineResponse {
  return JSON.parse(json) as EngineResponse
}
