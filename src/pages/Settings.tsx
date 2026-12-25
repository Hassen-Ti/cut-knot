import { useEffect, useState } from 'react'
import { Footer, Shell3, WhatIveDone } from '../components/Shell'

export default function Settings() {
  const [hasKey, setHasKey] = useState<boolean | null>(null)
  const [draft, setDraft] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const desktop = Boolean(window.cutknot?.ai)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (!window.cutknot?.ai?.hasKey) {
        if (!cancelled) setHasKey(false)
        return
      }
      const ok = await window.cutknot.ai.hasKey()
      if (!cancelled) setHasKey(ok)
    })()
    return () => {
      cancelled = true
    }
  }, [])

  const saveKey = async () => {
    if (!window.cutknot?.ai?.setKey) {
      setStatus('Réglages IA disponibles uniquement dans l’app desktop')
      return
    }
    const ok = await window.cutknot.ai.setKey(draft)
    setHasKey(ok)
    setDraft('')
    setStatus(ok ? 'Clé Groq enregistrée (chiffrée)' : 'Clé effacée')
  }

  const clearKey = async () => {
    if (!window.cutknot?.ai?.clearKey) return
    await window.cutknot.ai.clearKey()
    setHasKey(false)
    setStatus('Clé Groq supprimée')
  }

  return (
    <Shell3
      center={
        <section className="panel">
          <div className="panel-title">Réglages</div>
          <div className="settings-block" data-testid="settings-ai">
            <h2 className="settings-heading">IA · Groq</h2>
            {!desktop && (
              <p className="settings-note" data-testid="ai-unconfigured">
                IA non configurée — ouvrez Cut Knot en desktop Electron pour stocker une clé.
              </p>
            )}
            {desktop && hasKey === false && (
              <p className="settings-note" data-testid="ai-unconfigured">
                IA non configurée — ajoutez une clé API Groq pour activer les propositions.
              </p>
            )}
            {desktop && hasKey === true && (
              <p className="settings-note settings-ok" data-testid="ai-configured">
                Clé Groq présente (stockée chiffrée via safeStorage).
              </p>
            )}
            <label className="settings-label" htmlFor="groq-key">
              Clé API Groq
            </label>
            <input
              id="groq-key"
              className="settings-input"
              type="password"
              autoComplete="off"
              placeholder="gsk_…"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              disabled={!desktop}
            />
            <div className="settings-actions">
              <button className="btn primary" type="button" onClick={() => void saveKey()} disabled={!desktop}>
                Enregistrer
              </button>
              <button className="btn" type="button" onClick={() => void clearKey()} disabled={!desktop || !hasKey}>
                Effacer
              </button>
            </div>
            {status && <p className="settings-status">{status}</p>}
          </div>
        </section>
      }
      wid={
        <WhatIveDone
          scope="Réglages"
          day="Local"
          items={[
            { t: '—', a: 'Clé Groq chiffrée (safeStorage)', state: 'done' },
            { t: '—', a: 'Fixture IA réservée aux tests', state: 'done' },
          ]}
        />
      }
      footer={<Footer placeholder="Réglages locaux — pas d’IA ici" />}
    />
  )
}
