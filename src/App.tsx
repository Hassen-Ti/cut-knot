import { Component, useState, type ReactNode } from 'react'
import { Navigate, Route, Routes, useLocation } from 'react-router-dom'
import { Notices } from './components/Notices'
import { AppHeader, HeaderActionsContext } from './components/Shell'
import Source from './pages/Source'
import Forge from './pages/Forge'
import Board from './pages/Board'
import AddFiles from './pages/AddFiles'
import Golden from './pages/Golden'
import Kpi from './pages/Kpi'
import Settings from './pages/Settings'
import './styles.css'
import './vision.css'

type ScreenState = { failed: boolean; path: string }

/** A crashed screen can be opened again: the work lives in the workspace store, not in the routes. */
class ScreenBoundary extends Component<{ children: ReactNode; path: string }, ScreenState> {
  state = { failed: false, path: this.props.path }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: { path: string }, state: ScreenState) {
    return props.path === state.path ? null : { failed: false, path: props.path }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" style={{ padding: 40, textAlign: 'center' }}>
        <p>Une erreur est survenue</p>
        <button type="button" onClick={() => this.setState({ failed: false })}>
          Recharger l'écran
        </button>
      </div>
    )
  }
}

export default function App() {
  const { pathname } = useLocation()
  const [headerActions, setHeaderActions] = useState<ReactNode>(null)

  return (
    <HeaderActionsContext.Provider value={setHeaderActions}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <AppHeader actions={headerActions} />
        <Notices />
        <div style={{ flex: 1, minHeight: 0 }}>
          <ScreenBoundary path={pathname}>
            <Routes>
              <Route path="/" element={<Navigate to="/board" replace />} />
              <Route path="/source" element={<Source />} />
              <Route path="/forge" element={<Forge />} />
              <Route path="/board" element={<Board />} />
              <Route path="/add-files" element={<AddFiles />} />
              <Route path="/golden" element={<Golden />} />
              <Route path="/kpi" element={<Kpi />} />
              <Route path="/settings" element={<Settings />} />
              <Route path="/laboratoire" element={<Navigate to="/forge" replace />} />
              <Route path="/atelier" element={<Navigate to="/board" replace />} />
              <Route path="/blank" element={<Navigate to="/board" replace />} />
            </Routes>
          </ScreenBoundary>
        </div>
      </div>
    </HeaderActionsContext.Provider>
  )
}
