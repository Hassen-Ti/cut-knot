import { flushSync } from 'react-dom'

/** Shows a field through `open`, writes `text` in place of what it holds, and types on from `caret`. */
export function typeInField(field: () => HTMLInputElement | null, open: () => void, text: string, caret: number) {
  // The field must be there before the next key is pressed.
  flushSync(open)
  const input = field()
  if (!input) return
  input.focus()
  input.select()
  // As if it were typed, see `insertInField`: Ctrl+Z brings back what was there.
  if (input.value !== text) document.execCommand(text === '' ? 'delete' : 'insertText', false, text)
  input.setSelectionRange(caret, caret)
}

/** Writes `text` where the caret is, in place of what is selected, and keeps typing there. */
export function insertInField(field: HTMLInputElement, text: string, caret = text.length) {
  const start = field.selectionStart ?? field.value.length
  field.focus()
  // As if it were typed: the field reports the change itself, and Ctrl+Z takes it back.
  document.execCommand('insertText', false, text)
  field.setSelectionRange(start + caret, start + caret)
}
