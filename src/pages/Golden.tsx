import { Link } from 'react-router-dom'
import { Footer, Shell3, WhatIveDone } from '../components/Shell'
import { useWorkspace } from '../workspace/useWorkspace.ts'

export default function Golden() {
  const { items, log } = useWorkspace()
  const golden = items.find((it) => it.type === 'golden' && it.cells && it.cells.length > 0)
  const cells = golden?.cells ?? []
  const headers = cells[0] ?? []
  const rows = cells.slice(1)
  const widItems = log.slice(0, 8).map((entry) => ({ t: entry.t, a: entry.a }))

  return (
    <Shell3
      center={
        <section className="panel">
          <div className="panel-title">Golden source</div>
          <div className="join-chips">
            {golden ? (
              <span className="chip">{golden.text}</span>
            ) : (
              <span className="chip">Aucune Golden</span>
            )}
          </div>
          <div className="grid-wrap">
            <table className="sheet">
              <thead>
                <tr>
                  <th className="corner" />
                  {headers.map((h) => (
                    <th key={h}>{h}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, ri) => (
                  <tr key={ri}>
                    <td className="rownum">{ri + 1}</td>
                    {headers.map((_, ci) => (
                      <td key={ci}>{row[ci] ?? ''}</td>
                    ))}
                  </tr>
                ))}
                {rows.length === 0 && (
                  <tr>
                    <td className="rownum">—</td>
                    <td colSpan={Math.max(1, headers.length)} style={{ color: 'var(--muted)', padding: 12 }}>
                      Connectez des Sources sur le Board, ou transformez-les dans Forge
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </section>
      }
      wid={
        <WhatIveDone
          scope={golden?.text ?? 'Golden source'}
          day="Board"
          items={widItems}
        />
      }
      footer={
        <Footer
          placeholder="Aide-moi sur les jointures…"
          action={
            <Link className="btn primary" to="/kpi">
              Vers KPI
            </Link>
          }
        />
      }
    />
  )
}
