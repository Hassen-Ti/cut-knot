import { Link } from 'react-router-dom'
import { Footer, Shell3, WhatIveDone } from '../components/Shell'
import { KPI_AGG_LABELS } from '../csv/index.ts'
import { useWorkspace } from '../workspace/useWorkspace.ts'

export default function Kpi() {
  const { items, log } = useWorkspace()
  const kpis = items.filter((it) => it.type === 'kpi')
  const widItems = log.slice(0, 8).map((entry) => ({ t: entry.t, a: entry.a }))

  return (
    <Shell3
      center={
        <section className="panel">
          <div className="panel-title">KPI</div>
          <div className="grid-wrap">
            {kpis.length === 0 ? (
              <div className="status-strip">Aucun KPI — créez-en sur le Board ou via SUM dans Forge</div>
            ) : (
              <table className="sheet">
                <thead>
                  <tr>
                    <th className="corner" />
                    <th>Titre</th>
                    <th>Agg</th>
                    <th>Mesure</th>
                    <th>Remarque</th>
                  </tr>
                </thead>
                <tbody>
                  {kpis.map((kpi, i) => (
                    <tr key={kpi.id}>
                      <td className="rownum">{i + 1}</td>
                      <td>{kpi.text}</td>
                      <td>{kpi.kpiAgg ? KPI_AGG_LABELS[kpi.kpiAgg] : '—'}</td>
                      <td className="selected">{kpi.measure ?? '—'}</td>
                      <td>{kpi.kpiSkippedWarning}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </section>
      }
      wid={<WhatIveDone scope="KPI" day="Board" items={widItems} />}
      footer={
        <Footer
          placeholder="Propose un KPI…"
          action={
            <Link className="btn primary" to="/board">
              Vers Board
            </Link>
          }
        />
      }
    />
  )
}
