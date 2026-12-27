/** Asks before the window or tab closes while work is unsaved. */

import { getWorkspace, hasUnsavedWork } from './store.ts'

export function installUnsavedGuard() {
  // In Electron this only blocks the close: electron/main.ts shows the question.
  window.addEventListener('beforeunload', (event) => {
    // A value still being typed is only written when its field loses the focus.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
    if (hasUnsavedWork() && getWorkspace().items.length > 0) event.preventDefault()
  })
}
