/** Dumb SVG chart renderer — consumes engine ChartSeriesResult only. */

import type { ChartSeriesResult } from '../engine/charts.ts'

const PRIMARY = '#2563eb'
const SECONDARY = '#94a3b8'
const VALUE = '#0f172a'
const AXIS = '#64748b'

function finite(values: number[]): number[] {
  return values.map((v) => (Number.isFinite(v) ? v : 0))
}

function maxAbs(values: number[], fallback = 1): number {
  let m = fallback
  for (const v of values) {
    const a = Math.abs(v)
    if (a > m) m = a
  }
  return m
}

function fmt(n: number): string {
  if (Number.isInteger(n)) return String(n)
  return n.toLocaleString('fr-FR', { maximumFractionDigits: 2 })
}

export function ChartSvg({
  series,
  width = 240,
  height = 140,
}: {
  series: ChartSeriesResult | undefined
  width?: number
  height?: number
}) {
  if (!series || series.labels.length === 0) {
    return (
      <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
        <text x={width / 2} y={height / 2} textAnchor="middle" fill={AXIS} fontSize="11">
          Pas de données
        </text>
      </svg>
    )
  }

  const values = finite(series.values)
  const pad = { t: 18, r: 8, b: 28, l: 10 }
  const iw = width - pad.l - pad.r
  const ih = height - pad.t - pad.b
  const max = maxAbs(values, 1)

  switch (series.kind) {
    case 'bar_horizontal': {
      const n = values.length
      const gap = 6
      const barH = Math.max(10, (ih - gap * (n - 1)) / n)
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {values.map((v, i) => {
            const bw = (Math.abs(v) / max) * iw
            const y = pad.t + i * (barH + gap)
            return (
              <g key={i}>
                <rect x={pad.l} y={y} width={Math.max(1, bw)} height={barH} fill={i % 2 ? SECONDARY : PRIMARY} rx={3} />
                <text x={4} y={y + barH * 0.72} fontSize="9" fill={AXIS}>
                  {(series.labels[i] ?? '').slice(0, 8)}
                </text>
              </g>
            )
          })}
        </svg>
      )
    }
    case 'bar_stacked': {
      const seriesList = series.series ?? []
      const n = series.labels.length
      const gap = 8
      const barW = Math.max(12, (iw - gap * (n - 1)) / Math.max(1, n))
      const stackMax = Math.max(
        ...series.labels.map((_, i) => seriesList.reduce((s, row) => s + Math.abs(row.values[i] ?? 0), 0)),
        1,
      )
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {series.labels.map((label, i) => {
            let y = pad.t + ih
            const x = pad.l + i * (barW + gap)
            return (
              <g key={label}>
                {seriesList.map((row, si) => {
                  const v = Math.abs(row.values[i] ?? 0)
                  const bh = (v / stackMax) * ih
                  y -= bh
                  return (
                    <rect
                      key={row.name}
                      x={x}
                      y={y}
                      width={barW}
                      height={Math.max(1, bh)}
                      fill={si % 2 ? SECONDARY : PRIMARY}
                      rx={si === seriesList.length - 1 ? 2 : 0}
                    />
                  )
                })}
                <text x={x + barW / 2} y={height - 8} textAnchor="middle" fontSize="9" fill={AXIS}>
                  {label.slice(0, 6)}
                </text>
              </g>
            )
          })}
        </svg>
      )
    }
    case 'line':
    case 'area': {
      const n = values.length
      const pts = values.map((v, i) => {
        const x = pad.l + (i / Math.max(1, n - 1)) * iw
        const y = pad.t + ih - (Math.abs(v) / max) * ih
        return { x, y, v }
      })
      const line = pts.map((p) => `${p.x},${p.y}`).join(' ')
      const area = `${pad.l},${pad.t + ih} ${line} ${pad.l + iw},${pad.t + ih}`
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {series.kind === 'area' && <polygon points={area} fill={PRIMARY} opacity={0.15} />}
          <polyline points={line} fill="none" stroke={PRIMARY} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          {pts.map((p, i) => (
            <circle key={i} cx={p.x} cy={p.y} r={2.5} fill={PRIMARY} />
          ))}
        </svg>
      )
    }
    case 'waterfall': {
      const n = values.length
      const gap = 6
      const barW = Math.max(10, (iw - gap * (n - 1)) / n)
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {values.map((v, i) => {
            const bh = (Math.abs(v) / max) * ih
            const x = pad.l + i * (barW + gap)
            const y = pad.t + ih - bh
            const isEnd = i === 0 || i === n - 1
            return (
              <rect key={i} x={x} y={y} width={barW} height={Math.max(1, bh)} fill={isEnd ? PRIMARY : SECONDARY} rx={2} />
            )
          })}
        </svg>
      )
    }
    case 'scatter': {
      const pts = series.points ?? []
      let minX = 0
      let maxX = 1
      let minY = 0
      let maxY = 1
      for (const p of pts) {
        if (p.x < minX) minX = p.x
        if (p.x > maxX) maxX = p.x
        if (p.y < minY) minY = p.y
        if (p.y > maxY) maxY = p.y
      }
      const rx = maxX - minX || 1
      const ry = maxY - minY || 1
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {pts.map((p, i) => {
            const x = pad.l + ((p.x - minX) / rx) * iw
            const y = pad.t + ih - ((p.y - minY) / ry) * ih
            return <circle key={i} cx={x} cy={y} r={3.5} fill={PRIMARY} opacity={0.8} />
          })}
        </svg>
      )
    }
    case 'donut': {
      const total = values.reduce((a, b) => a + b, 0) || 1
      const cx = width / 2
      const cy = height / 2 - 4
      const r = Math.min(iw, ih) / 2.2
      const r0 = r * 0.58
      let angle = -Math.PI / 2
      const arcs: Array<{ d: string; fill: string }> = []
      for (let i = 0; i < values.length; i += 1) {
        const slice = (values[i]! / total) * Math.PI * 2
        const a1 = angle
        const a2 = angle + slice
        const x1 = cx + r * Math.cos(a1)
        const y1 = cy + r * Math.sin(a1)
        const x2 = cx + r * Math.cos(a2)
        const y2 = cy + r * Math.sin(a2)
        const x3 = cx + r0 * Math.cos(a2)
        const y3 = cy + r0 * Math.sin(a2)
        const x4 = cx + r0 * Math.cos(a1)
        const y4 = cy + r0 * Math.sin(a1)
        const large = slice > Math.PI ? 1 : 0
        arcs.push({
          d: `M ${x1} ${y1} A ${r} ${r} 0 ${large} 1 ${x2} ${y2} L ${x3} ${y3} A ${r0} ${r0} 0 ${large} 0 ${x4} ${y4} Z`,
          fill: i % 2 ? SECONDARY : PRIMARY,
        })
        angle = a2
      }
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {arcs.map((a, i) => (
            <path key={i} d={a.d} fill={a.fill} />
          ))}
        </svg>
      )
    }
    case 'heatmap': {
      const heat = series.heat ?? []
      const rows = [...new Set(heat.map((h) => h.row))]
      const cols = [...new Set(heat.map((h) => h.col))]
      const cellW = iw / Math.max(1, cols.length)
      const cellH = ih / Math.max(1, rows.length)
      const heatMax = maxAbs(
        heat.map((h) => h.value),
        1,
      )
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {heat.map((h, i) => {
            const ri = rows.indexOf(h.row)
            const ci = cols.indexOf(h.col)
            const opacity = 0.18 + (Math.abs(h.value) / heatMax) * 0.82
            return (
              <rect
                key={i}
                x={pad.l + ci * cellW}
                y={pad.t + ri * cellH}
                width={Math.max(1, cellW - 2)}
                height={Math.max(1, cellH - 2)}
                fill={PRIMARY}
                opacity={opacity}
                rx={2}
              />
            )
          })}
        </svg>
      )
    }
    case 'histogram':
    case 'bar_vertical':
    default: {
      const n = values.length
      const gap = 10
      const barW = Math.max(14, (iw - gap * (n - 1)) / Math.max(1, n))
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {values.map((v, i) => {
            const bh = (Math.abs(v) / max) * ih
            const x = pad.l + i * (barW + gap)
            const y = pad.t + ih - bh
            return (
              <g key={i}>
                <rect x={x} y={y} width={barW} height={Math.max(1, bh)} fill={i % 3 === 2 ? SECONDARY : PRIMARY} rx={3} />
                <text x={x + barW / 2} y={y - 4} textAnchor="middle" fontSize="10" fontWeight="600" fill={VALUE}>
                  {fmt(v)}
                </text>
                <text x={x + barW / 2} y={height - 8} textAnchor="middle" fontSize="10" fill={AXIS}>
                  {(series.labels[i] ?? '').slice(0, 8)}
                </text>
              </g>
            )
          })}
        </svg>
      )
    }
  }
}
