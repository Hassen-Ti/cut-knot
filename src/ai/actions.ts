/** Typed actions proposed by AI, validated and executed by deterministic engine. */

import { parseNumber } from '../csv/numbers.ts'

export const AI_ACTION_TYPES = [
  'clean_column',
  'drop_column',
  'deduplicate',
  'join',
  'filter',
  'sort',
  'sum',
  'if',
  'create_kpi',
] as const

export type AiActionType = (typeof AI_ACTION_TYPES)[number]

export const COMPARE_OPERATORS = ['>', '<', '=', '!=', '>=', '<='] as const
export type CompareOperator = (typeof COMPARE_OPERATORS)[number]

export const CLEAN_OPERATIONS = ['trim', 'remove_duplicates', 'remove_blanks'] as const

export type CleanColumnAction = {
  type: 'clean_column'
  column: string
  operation: (typeof CLEAN_OPERATIONS)[number]
}

export type DropColumnAction = {
  type: 'drop_column'
  column: string
}

export type DeduplicateAction = {
  type: 'deduplicate'
  keyColumns: string[]
}

export type JoinAction = {
  type: 'join'
  /** Right-side source name (for logs). Left is the targeted Source. */
  rightSourceName?: string
}

export type FilterAction = {
  type: 'filter'
  column: string
  operator: CompareOperator
  value: string | number
}

export type SortAction = {
  type: 'sort'
  column: string
  direction: 'asc' | 'desc'
}

export type SumAction = {
  type: 'sum'
  column: string
  groupBy?: string
}

export type IfAction = {
  type: 'if'
  condition: {
    column: string
    operator: CompareOperator
    value: string | number
  }
  thenValue: string | number
  elseValue: string | number
  targetColumn: string
}

export type CreateKpiAction = {
  type: 'create_kpi'
  title: string
  agg: 'sum' | 'mean' | 'count' | 'ratio'
  column?: string
  numerator?: string
  denominator?: string
}

export type AiAction =
  | CleanColumnAction
  | DropColumnAction
  | DeduplicateAction
  | JoinAction
  | FilterAction
  | SortAction
  | SumAction
  | IfAction
  | CreateKpiAction

export type AiProposal = {
  id: string
  action: AiAction
  reason: string
  affectedRows?: number
}

export function isAiActionType(value: unknown): value is AiActionType {
  return typeof value === 'string' && (AI_ACTION_TYPES as readonly string[]).includes(value)
}

function isScalar(value: unknown): value is string | number {
  return typeof value === 'string' || typeof value === 'number'
}

function validateComparison(operator: unknown, value: unknown): string | null {
  if (!(COMPARE_OPERATORS as readonly unknown[]).includes(operator)) {
    return `Unknown operator: ${String(operator)}. Available: ${COMPARE_OPERATORS.join(' ')}`
  }
  if (!isScalar(value)) return 'value must be a string or a number'
  // Ordering a column against text matches no row: a filter would empty the table.
  if (operator !== '=' && operator !== '!=' && parseNumber(String(value)) === null) {
    return `Operator ${String(operator)} requires a numeric value, got "${value}"`
  }
  return null
}

export function validateAiAction(action: unknown, availableColumns: string[]): string | null {
  if (!action || typeof action !== 'object') {
    return 'Action must be an object'
  }

  const { type } = action as { type: unknown }
  if (!isAiActionType(type)) {
    return `Unknown action type: ${String(type)}`
  }

  const columnSet = new Set(availableColumns)

  switch (type) {
    case 'clean_column':
    case 'drop_column': {
      const { column } = action as { column: unknown }
      if (typeof column !== 'string') return 'column must be a string'
      if (!columnSet.has(column)) {
        return `Unknown column: ${column}. Available: ${availableColumns.join(', ')}`
      }
      if (type === 'clean_column') {
        const { operation } = action as { operation: unknown }
        if (!(CLEAN_OPERATIONS as readonly unknown[]).includes(operation)) {
          return `Unknown operation: ${String(operation)}. Available: ${CLEAN_OPERATIONS.join(', ')}`
        }
      }
      return null
    }

    case 'deduplicate': {
      const { keyColumns } = action as { keyColumns: unknown }
      if (!Array.isArray(keyColumns) || keyColumns.length === 0) {
        return 'keyColumns must be a non-empty array'
      }
      for (const col of keyColumns) {
        if (typeof col !== 'string') return 'All keyColumns must be strings'
        if (!columnSet.has(col)) {
          return `Unknown column: ${col}. Available: ${availableColumns.join(', ')}`
        }
      }
      return null
    }

    case 'join':
      return null

    case 'filter':
    case 'sort': {
      const { column } = action as { column: unknown }
      if (typeof column !== 'string') return 'column must be a string'
      if (!columnSet.has(column)) {
        return `Unknown column: ${column}. Available: ${availableColumns.join(', ')}`
      }
      if (type === 'filter') {
        const { operator, value } = action as { operator: unknown; value: unknown }
        return validateComparison(operator, value)
      }
      const { direction } = action as { direction: unknown }
      if (direction !== 'asc' && direction !== 'desc') return 'direction must be asc or desc'
      return null
    }

    case 'sum': {
      const { column, groupBy } = action as { column: unknown; groupBy?: unknown }
      if (typeof column !== 'string') return 'column must be a string'
      if (!columnSet.has(column)) {
        return `Unknown column: ${column}. Available: ${availableColumns.join(', ')}`
      }
      if (groupBy !== undefined && typeof groupBy !== 'string') return 'groupBy must be a string'
      if (groupBy && !columnSet.has(groupBy)) {
        return `Unknown groupBy column: ${groupBy}. Available: ${availableColumns.join(', ')}`
      }
      return null
    }

    case 'if': {
      const { condition, targetColumn, thenValue, elseValue } = action as {
        condition: unknown
        targetColumn: unknown
        thenValue: unknown
        elseValue: unknown
      }
      if (!condition || typeof condition !== 'object') return 'condition must be an object'
      const { column, operator, value } = condition as {
        column: unknown
        operator: unknown
        value: unknown
      }
      if (typeof column !== 'string') return 'condition.column must be a string'
      if (!columnSet.has(column)) {
        return `Unknown column: ${column}. Available: ${availableColumns.join(', ')}`
      }
      if (typeof targetColumn !== 'string' || targetColumn.trim() === '') {
        return 'targetColumn must be a non-empty string'
      }
      if (!isScalar(thenValue)) return 'thenValue must be a string or a number'
      if (!isScalar(elseValue)) return 'elseValue must be a string or a number'
      return validateComparison(operator, value)
    }

    case 'create_kpi': {
      const { agg, column, numerator, denominator } = action as {
        agg: unknown
        column?: unknown
        numerator?: unknown
        denominator?: unknown
      }
      if (typeof agg !== 'string' || !['sum', 'mean', 'count', 'ratio'].includes(agg)) {
        return 'agg must be one of: sum, mean, count, ratio'
      }
      if (agg === 'ratio') {
        if (typeof numerator !== 'string' || typeof denominator !== 'string') {
          return 'ratio requires numerator and denominator'
        }
        if (!columnSet.has(numerator)) {
          return `Unknown numerator column: ${numerator}. Available: ${availableColumns.join(', ')}`
        }
        if (!columnSet.has(denominator)) {
          return `Unknown denominator column: ${denominator}. Available: ${availableColumns.join(', ')}`
        }
      } else {
        if (typeof column !== 'string') return `${agg} requires a column`
        if (!columnSet.has(column)) {
          return `Unknown column: ${column}. Available: ${availableColumns.join(', ')}`
        }
      }
      return null
    }

    default: {
      const _exhaustive: never = type
      return _exhaustive
    }
  }
}
