import { useState, type ReactNode } from 'react'
import { Navigate, Route, Routes } from 'react-router-dom'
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

export default function App() {
  const [headerActions, setHeaderActions] = useState<ReactNode>(null)

  return (
    <HeaderActionsContext.Provider value={setHeaderActions}>
      <div style={{ height: '100%', display: 'flex', flexDirection: 'column' }}>
        <AppHeader actions={headerActions} />
        <div style={{ flex: 1, minHeight: 0 }}>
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
        </div>
      </div>
    </HeaderActionsContext.Provider>
  )
}
