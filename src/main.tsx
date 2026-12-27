
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, HashRouter } from 'react-router-dom'
import App from './App'
import { installUnsavedGuard } from './workspace/unsavedGuard.ts'

const Router = window.cutknot ? HashRouter : BrowserRouter

installUnsavedGuard()

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Router>
      <App />
    </Router>
  </StrictMode>,
)
