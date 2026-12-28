import { useMemo, type KeyboardEvent, type RefObject } from 'react'
import { previewFormula, type ColumnFormula } from '../formula/columns.ts'
import { insertInField } from '../formula/insert.ts'
import { columnToken, FormulaError } from '../formula/parse.ts'

/** What each function inserts; the caret goes right after the opening parenthesis. */
const FUNCTIONS: Record<string, string> = {
  SI: 'SI( ; ; )',
  ET: 'ET( ; )',
  OU: 'OU( ; )',
  NON: 'NON( )',
  MIN: 'MIN( ; )',
  MAX: 'MAX( ; )',
}

const LIST_KEYS = ['ArrowDown', 'ArrowUp', 'Home', 'End', 'PageDown', 'PageUp']

/** On Windows a closed list changes value at each key: open it, and insert only what is chosen. */
function openList(e: KeyboardEvent<HTMLSelectElement>) {
  const letter = e.key.length === 1 && !e.ctrlKey && !e.metaKey
  if ((!letter && !LIST_KEYS.includes(e.key)) || e.currentTarget.matches(':open')) return
  e.preventDefault()
  e.currentTarget.showPicker()
}

/** One long text must not push the table off the screen. */
function shorten(value: string): string {
  const text = value.slice(0, 200).replace(/\s+/g, ' ')
  return text.length > 40 ? `${text.slice(0, 40)}…` : text
}

export function FormulaFields({
  cells,
  formulas,
  formula,
  target,
  targetNote,
  fieldRef,
  onFormula,
  onTarget,
}: {
  cells: string[][]
  formulas: ColumnFormula[] | undefined
  formula: string
  target: string
  /** What will happen to an existing column of that name. */
  targetNote: string | null
  fieldRef: RefObject<HTMLInputElement | null>
  onFormula: (formula: string) => void
  onTarget: (target: string) => void
}) {
  const typed = formula.trim().replace(/^=/, '').trim() !== ''
  const preview = useMemo(() => {
    if (!typed) return null
    try {
      return { values: previewFormula(cells, formula, formulas) }
    } catch (error) {
      if (error instanceof FormulaError) return { error: error.message }
      throw error
    }
  }, [cells, formula, formulas, typed])
  const insert = (text: string, caret?: number) => {
    if (fieldRef.current) insertInField(fieldRef.current, text, caret)
  }

  return (
    <>
      <input
        aria-label="Colonne à remplir"
        value={target}
        onChange={(e) => onTarget(e.target.value)}
      />
      <span>=</span>
      <input
        ref={fieldRef}
        className="formula-input"
        aria-label="Formule"
        data-testid="formula-input"
        placeholder="[Montant] / [Km]"
        autoFocus
        autoComplete="off"
        spellCheck={false}
        value={formula}
        onChange={(e) => onFormula(e.target.value)}
      />
      <select
        aria-label="Insérer une colonne"
        value=""
        onKeyDown={openList}
        onChange={(e) => insert(columnToken(e.target.value))}
      >
        <option value="" disabled>
          Colonne…
        </option>
        {(cells[0] ?? []).map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      <select
        aria-label="Insérer une fonction"
        value=""
        onKeyDown={openList}
        onChange={(e) => insert(FUNCTIONS[e.target.value]!, e.target.value.length + 1)}
      >
        <option value="" disabled>
          Fonction…
        </option>
        {Object.keys(FUNCTIONS).map((name) => (
          <option key={name} value={name}>
            {name}
          </option>
        ))}
      </select>
      {targetNote && <span>{targetNote}</span>}
      <div className={`formula-preview${preview?.error ? ' is-error' : ''}`} data-testid="formula-preview">
        {!preview
          ? 'Cliquez sur un en-tête pour ajouter sa colonne. Exemple : SI([Km] > 100; "long"; "court")'
          : (preview.error ??
            (preview.values.length > 0
              ? `Premières lignes : ${preview.values.map((v) => shorten(v) || '(vide)').join('  ·  ')}`
              : 'Aucune ligne à calculer'))}
      </div>
    </>
  )
}
