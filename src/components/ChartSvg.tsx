/** Dumb SVG chart renderer — consumes engine ChartSeriesResult only. */

import type { ChartSeriesResult } from '../engine/charts.ts'

const PALETTE = ['#3b82f6', '#64748b', '#94a3b8', '#1e40af', '#475569'] as const

function finite(values: number[]): number[] {
  return values.map((v) => (Number.isFinite(v) ? v : 0))
}

export function ChartSvg({
  series,
  width = 220,
  height = 120,
}: {
  series: ChartSeriesResult | undefined
  width?: number
  height?: number
}) {
  if (!series || series.labels.length === 0) {
    return (
      <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
        <text x={width / 2} y={height / 2} textAnchor="middle" fill="#94a3b8" fontSize="11">
          Pas de données
        </text>
      </svg>
    )
  }

  const values = finite(series.values)
  const pad = { t: 8, r: 8, b: 22, l: 28 }
  const iw = width - pad.l - pad.r
  const ih = height - pad.t - pad.b
  const max = Math.max(...values.map(Math.abs), 1)

  switch (series.kind) {
    case 'bar_horizontal': {
      const n = values.length
      const gap = 2
      const barH = Math.max(4, (ih - gap * (n - 1)) / n)
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {values.map((v, i) => {
            const bw = (Math.abs(v) / max) * iw
            const y = pad.t + i * (barH + gap)
            return (
              <g key={i}>
                <rect x={pad.l} y={y} width={Math.max(1, bw)} height={barH} fill={PALETTE[i % PALETTE.length]} rx={1} />
                <text x={4} y={y + barH * 0.75} fontSize="8" fill="#64748b">
                  {(series.labels[i] ?? '').slice(0, 6)}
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
      const gap = 3
      const barW = Math.max(4, (iw - gap * (n - 1)) / Math.max(1, n))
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
                      fill={PALETTE[si % PALETTE.length]}
                    />
                  )
                })}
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
        const y = pad.t + ih - (v / max) * ih
        return `${x},${y}`
      })
      const area = `${pad.l},${pad.t + ih} ${pts.join(' ')} ${pad.l + iw},${pad.t + ih}`
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {series.kind === 'area' && <polygon points={area} fill={PALETTE[0]} opacity={0.18} />}
          <polyline
            points={pts.join(' ')}
            fill="none"
            stroke={PALETTE[0]}
            strokeWidth={1.75}
            strokeLinejoin="round"
            strokeLinecap="round"
          />
        </svg>
      )
    }
    case 'waterfall': {
      const n = values.length
      const gap = 3
      const barW = Math.max(4, (iw - gap * (n - 1)) / n)
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {values.map((v, i) => {
            const bh = (Math.abs(v) / max) * ih
            const x = pad.l + i * (barW + gap)
            const y = pad.t + ih - bh
            const isEnd = i === 0 || i === n - 1
            return (
              <rect
                key={i}
                x={x}
                y={y}
                width={barW}
                height={Math.max(1, bh)}
                fill={isEnd ? PALETTE[0] : PALETTE[1]}
                rx={1}
              />
            )
          })}
        </svg>
      )
    }
    case 'scatter': {
      const pts = series.points ?? []
      const xs = pts.map((p) => p.x)
      const ys = pts.map((p) => p.y)
      const minX = Math.min(...xs, 0)
      const maxX = Math.max(...xs, 1)
      const minY = Math.min(...ys, 0)
      const maxY = Math.max(...ys, 1)
      const rx = maxX - minX || 1
      const ry = maxY - minY || 1
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {pts.map((p, i) => {
            const x = pad.l + ((p.x - minX) / rx) * iw
            const y = pad.t + ih - ((p.y - minY) / ry) * ih
            return <circle key={i} cx={x} cy={y} r={3} fill={PALETTE[0]} opacity={0.75} />
          })}
        </svg>
      )
    }
    case 'donut': {
      const total = values.reduce((a, b) => a + b, 0) || 1
      const cx = width / 2
      const cy = height / 2
      const r = Math.min(iw, ih) / 2
      const r0 = r * 0.55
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
          fill: PALETTE[i % PALETTE.length]!,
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
      const heatMax = Math.max(...heat.map((h) => Math.abs(h.value)), 1)
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {heat.map((h, i) => {
            const ri = rows.indexOf(h.row)
            const ci = cols.indexOf(h.col)
            const opacity = 0.15 + (Math.abs(h.value) / heatMax) * 0.85
            return (
              <rect
                key={i}
                x={pad.l + ci * cellW}
                y={pad.t + ri * cellH}
                width={Math.max(1, cellW - 1)}
                height={Math.max(1, cellH - 1)}
                fill={PALETTE[0]}
                opacity={opacity}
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
      const gap = 3
      const barW = Math.max(4, (iw - gap * (n - 1)) / Math.max(1, n))
      return (
        <svg className="board-chart-svg" viewBox={`0 0 ${width} ${height}`} width="100%" height={height} aria-hidden>
          {values.map((v, i) => {
            const bh = (Math.abs(v) / max) * ih
            const x = pad.l + i * (barW + gap)
            const y = pad.t + ih - bh
            return (
              <rect
                key={i}
                x={x}
                y={y}
                width={barW}
                height={Math.max(1, bh)}
                fill={PALETTE[i % 2 === 0 ? 0 : 1]}
                rx={1}
              />
            )
          })}
        </svg>
      )
    }
  }
}
