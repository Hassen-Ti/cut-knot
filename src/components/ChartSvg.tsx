/** Dumb SVG chart renderer — consumes engine ChartSeriesResult only. */

import { Component, memo, type ReactNode } from 'react'
import { CHART_KIND_LABELS, type ChartSeriesResult } from '../engine/charts.ts'

const PRIMARY = '#2563eb'
const SECONDARY = '#94a3b8'
const VALUE = '#0f172a'
const AXIS = '#64748b'
const GRID = '#e2e8f0'
/** Fixed order: neighbours stay distinct for colour-blind readers. Grey is kept for « Autres ». */
const PALETTE = [PRIMARY, '#f47230', '#00b894', '#f2a600', '#ee7fac', '#008a17', '#6a4ce2', '#ec4647']

const FONT = 10
const NOTE_LINE = 15

const fullFormat = new Intl.NumberFormat('fr-FR', {
  maximumFractionDigits: 2,
  maximumSignificantDigits: 3,
  roundingPriority: 'morePrecision',
})
const compactFormat = new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumSignificantDigits: 3 })
/** 1e300 written in full would be hundreds of characters long. */
const extremeFormat = new Intl.NumberFormat('fr-FR', { notation: 'scientific', maximumSignificantDigits: 3 })
const isExtreme = (n: number) => n !== 0 && (Math.abs(n) >= 1e15 || Math.abs(n) < 1e-6)
const shareFormat = new Intl.NumberFormat('fr-FR', { style: 'percent', maximumFractionDigits: 1 })

// `+ 0` turns -0 into 0.
const fmt = (n: number) => (isExtreme(n) ? extremeFormat : fullFormat).format(n + 0)
const fmtShort = (n: number) => (isExtreme(n) ? extremeFormat : compactFormat).format(n + 0)
const fmtShare = (n: number) => (n > 0 && n < 0.001 ? `< ${shareFormat.format(0.001)}` : shareFormat.format(n))

const nameOf = (label: string | undefined) => (label?.trim() ? label : '(vide)')

function finite(values: number[]): number[] {
  return values.map((v) => (Number.isFinite(v) ? v : 0))
}

function maxOf(values: number[], fallback: number): number {
  let m = fallback
  for (const v of values) if (v > m) m = v
  return m
}

/** Estimated on the wide side, so that labels placed with it never touch. */
function textWidth(text: string, size = FONT): number {
  let em = 0
  for (const ch of text) {
    if (/[\s.,:;'’!|iljI()-]/.test(ch)) em += 0.36
    else if (/[MWmw@%…—]/.test(ch)) em += 0.95
    else if (/[A-ZÀ-Þ]/.test(ch)) em += 0.72
    else em += ch > '\u2e80' ? 1 : 0.57
  }
  return em * size
}

function shorten(text: string, max: number, size = FONT): string {
  const start = text.slice(0, 80)
  if (start === text && textWidth(text, size) <= max) return text
  const chars = [...start]
  while (chars.length > 0 && textWidth(`${chars.join('')}…`, size) > max) chars.pop()
  return chars.length > 0 ? `${chars.join('').trimEnd()}…` : ''
}

function wrap(text: string, max: number, maxLines: number, size: number): string[] {
  const lines: string[] = []
  for (const word of text.split(/\s+/)) {
    const last = lines[lines.length - 1]
    if (last !== undefined && textWidth(`${last} ${word}`, size) <= max) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  const kept = lines.slice(0, maxLines)
  if (lines.length > maxLines) kept[maxLines - 1] += ' …'
  return kept.map((line) => shorten(line, max, size))
}

type Scale = { lo: number; hi: number; at: (v: number) => number }

/** Value scale that always contains zero; `at` gives 0 (lowest) to 1 (highest). */
function scaleOf(values: number[]): Scale {
  let lo = 0
  let hi = 0
  for (const v of values) {
    if (v < lo) lo = v
    if (v > hi) hi = v
  }
  if (lo === 0 && hi === 0) hi = 1
  // Divide first: hi - lo may overflow.
  const m = Math.max(-lo, hi)
  return { lo, hi, at: (v) => (v / m - lo / m) / (hi / m - lo / m) }
}

const axisWidth = ({ lo, hi }: Scale) =>
  Math.max(textWidth(fmtShort(lo)), textWidth(fmtShort(hi)), textWidth('0')) + 6

/** Highest value, zero line and lowest value of a vertical scale. */
function ValueAxis({ scale, left, right, y }: { scale: Scale; left: number; right: number; y: (v: number) => number }) {
  const zero = y(0)
  const marks = [{ v: 0, line: zero, text: zero }]
  // Labels keep 10px from the zero one, even when the values are close to zero.
  if (scale.hi > 0) marks.push({ v: scale.hi, line: y(scale.hi), text: Math.min(y(scale.hi), zero - FONT) })
  if (scale.lo < 0) marks.push({ v: scale.lo, line: y(scale.lo), text: Math.max(y(scale.lo), zero + FONT) })
  return (
    <g>
      {marks.map((m) => (
        <g key={m.v}>
          <line x1={left} x2={right} y1={m.line} y2={m.line} stroke={m.v === 0 ? SECONDARY : GRID} />
          <text x={left - 4} y={m.text + 3.5} textAnchor="end" fontSize={FONT} fill={AXIS}>
            {fmtShort(m.v)}
          </text>
        </g>
      ))}
    </g>
  )
}

/** Category names under the plot: all of them if they fit, else one every `step`. */
function CategoryAxis({
  labels,
  left,
  band,
  y,
  width,
  whole = false,
}: {
  labels: string[]
  left: number
  band: number
  y: number
  width: number
  /** Skip labels rather than shorten them: half an interval says nothing. */
  whole?: boolean
}) {
  const names = labels.map(nameOf)
  const longest = maxOf(names.map((name) => textWidth(name.slice(0, 20))), 0)
  const step = band >= 34 && !whole ? 1 : Math.ceil((Math.min(longest, whole ? 120 : 62) + 6) / band)
  return (
    <g>
      {names.map((name, i) => {
        if (i % step !== 0) return null
        const x = left + (i + 0.5) * band
        const text = shorten(name, Math.min(band * step - 6, 2 * x, 2 * (width - x)))
        return (
          <text key={i} x={x} y={y} textAnchor="middle" fontSize={FONT} fill={AXIS}>
            <title>{name}</title>
            {text}
          </text>
        )
      })}
    </g>
  )
}

/** One colour per name, in order; the bucket made by the engine is grey. */
function colorsOf(names: string[], isRest: (name: string, i: number) => boolean): string[] {
  let next = 0
  return names.map((name, i) => (isRest(name, i) ? SECONDARY : (PALETTE[next++] ?? SECONDARY)))
}

/** Places the names on two rows at most, shortening them as needed. */
function legendLayout(names: string[], width: number) {
  let placed: Array<{ text: string; x: number; row: number }> = []
  for (const max of [110, 80, 56, 36, 22]) {
    let x = 0
    let row = 0
    placed = names.map((name) => {
      const text = shorten(name, max)
      const w = 11 + textWidth(text) + 8
      if (x > 0 && x + w > width) {
        x = 0
        row += 1
      }
      const at = { text, x, row }
      x += w
      return at
    })
    if (row < 2) break
  }
  return placed
}

function describe(series: ChartSeriesResult, values: number[]): string {
  const kind = CHART_KIND_LABELS[series.kind]
  let min = 0
  let max = 0
  for (let i = 1; i < values.length; i += 1) {
    if (values[i]! < values[min]!) min = i
    if (values[i]! > values[max]!) max = i
  }
  const point = (i: number) => `${fmt(values[i] ?? 0)} (${nameOf(series.labels[i])})`
  if (values.length < 2) return `${kind} : ${point(0)}`
  return `${kind}, ${values.length} valeurs : de ${point(min)} à ${point(max)}`
}

export const ChartSvg = memo(function ChartSvg({
  series,
  width = 290,
  height: fullHeight = 152,
}: {
  series: ChartSeriesResult | undefined
  width?: number
  /** Total height, notes under the chart included. */
  height?: number
}) {
  const skipped = series?.skippedCells ?? 0
  const note = [
    series?.note,
    skipped > 0 ? `${fmt(skipped)} ${skipped > 1 ? 'valeurs ignorées' : 'valeur ignorée'}` : undefined,
  ]
    .filter(Boolean)
    .join(' · ')
  const noteLines = note === '' ? 0 : textWidth(note, 11) > width ? 2 : 1
  const height = fullHeight - noteLines * NOTE_LINE

  const frame = (drawing: ReactNode, label = describe(series!, values)) => (
    <div className="board-chart-svg-wrap">
      <svg
        className="board-chart-svg"
        viewBox={`0 0 ${width} ${height}`}
        width="100%"
        height={height}
        role="img"
        aria-label={label}
      >
        {drawing}
      </svg>
      {note !== '' && (
        <p className="board-chart-svg-note" style={{ height: noteLines * NOTE_LINE }} title={note}>
          {note}
        </p>
      )}
    </div>
  )

  const message = (text: string) => {
    const lines = wrap(text, width - 16, Math.floor(height / 16), 12)
    return frame(
      <text textAnchor="middle" fill={AXIS} fontSize="12">
        <title>{text}</title>
        {lines.map((line, i) => (
          <tspan key={i} x={width / 2} y={height / 2 + 4 + (i - (lines.length - 1) / 2) * 16}>
            {line}
          </tspan>
        ))}
      </text>,
      `Graphique vide : ${text}`,
    )
  }

  const values = finite(series?.values ?? [])
  if (!series || series.labels.length === 0) return message(series?.reason ?? 'Pas de données')

  const labels = series.labels
  const n = labels.length
  const pad = { t: 18, r: 8, b: 28, l: 10 }
  const iw = width - pad.l - pad.r
  const ih = height - pad.t - pad.b
  const max = maxOf(values.map(Math.abs), 1)

  switch (series.kind) {
    case 'bar_horizontal': {
      const scale = scaleOf(values)
      const top = 2
      const plotH = height - top - 14
      const band = plotH / n
      const step = Math.ceil(11 / band)
      const names = labels.map(nameOf)
      const left = Math.min(maxOf(names.map((name) => textWidth(name.slice(0, 20))), 0) + 8, width * 0.36)
      const showValues = band >= 11
      const full = maxOf(values.map((v) => textWidth(fmt(v))), 0)
      const valueText = full <= 60 ? fmt : fmtShort
      const right = width - (showValues ? maxOf(values.map((v) => textWidth(valueText(v))), 0) + 6 : 4)
      const x = (v: number) => left + scale.at(v) * (right - left)
      const barH = Math.max(1, Math.min(18, band * 0.72))
      const zeroText = textWidth('0') / 2 + 4
      const showZero =
        x(0) - zeroText > left + (scale.lo < 0 ? textWidth(fmtShort(scale.lo)) : -zeroText * 2) &&
        x(0) + zeroText < right - (scale.hi > 0 ? textWidth(fmtShort(scale.hi)) : -zeroText * 2)
      return frame(
        <>
          {scale.lo < 0 && <line x1={left} x2={left} y1={top} y2={top + plotH} stroke={GRID} />}
          {scale.hi > 0 && <line x1={right} x2={right} y1={top} y2={top + plotH} stroke={GRID} />}
          {values.map((v, i) => {
            const cy = top + (i + 0.5) * band
            const w = v === 0 ? 0 : Math.max(1, Math.abs(x(v) - x(0)))
            return (
              <g key={i}>
                <title>{`${names[i]} : ${fmt(v)}`}</title>
                <rect x={0} y={cy - band / 2} width={width} height={band} fill="transparent" />
                <rect x={v < 0 ? x(0) - w : x(0)} y={cy - barH / 2} width={w} height={barH} fill={PRIMARY} rx={Math.min(2, barH / 4)} />
                {i % step === 0 && (
                  <text x={left - 4} y={cy + 3.5} textAnchor="end" fontSize={FONT} fill={AXIS}>
                    {shorten(names[i]!, left - 6)}
                  </text>
                )}
                {showValues && (
                  <text x={width} y={cy + 3.5} textAnchor="end" fontSize={FONT} fontWeight="600" fill={VALUE}>
                    {valueText(v)}
                  </text>
                )}
              </g>
            )
          })}
          <line x1={x(0)} x2={x(0)} y1={top} y2={top + plotH} stroke={SECONDARY} />
          <g fontSize={FONT} fill={AXIS}>
            {scale.lo < 0 && (
              <text x={left} y={height - 3}>
                {fmtShort(scale.lo)}
              </text>
            )}
            {showZero && (
              <text x={x(0)} y={height - 3} textAnchor="middle">
                0
              </text>
            )}
            {scale.hi > 0 && (
              <text x={right} y={height - 3} textAnchor="end">
                {fmtShort(scale.hi)}
              </text>
            )}
          </g>
        </>,
      )
    }
    case 'bar_stacked': {
      const rows = (series.series ?? []).map((row) => ({ name: nameOf(row.name), values: finite(row.values) }))
      // Positives pile up above zero, negatives below.
      const stacks = labels.map((_, i) => {
        let up = 0
        let down = 0
        const parts = rows.map((row) => {
          const v = row.values[i] ?? 0
          const from = v < 0 ? down : up
          if (v < 0) down += v
          else up += v
          return { v, from, to: from + v }
        })
        return { up, down, parts }
      })
      const scale = scaleOf(stacks.flatMap((s) => [s.up, s.down]))
      const colors = colorsOf(rows.map((row) => row.name), (name) => /^Autres \(\d+\)$/.test(name))
      const legend = legendLayout(rows.map((row) => row.name), width)
      const legendH = ((legend[legend.length - 1]?.row ?? 0) + 1) * 13
      const left = axisWidth(scale)
      const top = 8
      const plotH = height - top - legendH - 18
      const band = (width - left) / n
      const barW = Math.max(1, Math.min(40, band * 0.72))
      const y = (v: number) => top + (1 - scale.at(v)) * plotH
      return frame(
        <>
          <ValueAxis scale={scale} left={left} right={width} y={y} />
          {stacks.map((stack, i) => (
            <g key={i}>
              {stack.parts.map((part, si) => {
                if (part.v === 0) return null
                const h = Math.abs(y(part.to) - y(part.from))
                return (
                  <rect
                    key={si}
                    x={left + (i + 0.5) * band - barW / 2}
                    y={Math.min(y(part.to), y(part.from))}
                    width={barW}
                    height={Math.max(0.5, h > 4 ? h - 1 : h)}
                    fill={colors[si]}
                  >
                    <title>{`${nameOf(labels[i])} · ${rows[si]!.name} : ${fmt(part.v)}`}</title>
                  </rect>
                )
              })}
            </g>
          ))}
          <CategoryAxis labels={labels} left={left} band={band} y={top + plotH + 13} width={width} />
          {legend.map((item, si) => (
            <g key={si} transform={`translate(${item.x} ${height - legendH + item.row * 13})`}>
              <title>{rows[si]!.name}</title>
              <rect y={2} width={8} height={8} rx={2} fill={colors[si]} />
              <text x={11} y={10} fontSize={FONT} fill={AXIS}>
                {item.text}
              </text>
            </g>
          ))}
        </>,
      )
    }
    case 'waterfall': {
      const n = values.length
      const gap = 6
      const barW = Math.max(10, (iw - gap * (n - 1)) / n)
      return frame(
        <>
          {values.map((v, i) => {
            const bh = (Math.abs(v) / max) * ih
            const x = pad.l + i * (barW + gap)
            const y = pad.t + ih - bh
            const isEnd = i === 0 || i === n - 1
            return (
              <rect key={i} x={x} y={y} width={barW} height={Math.max(1, bh)} fill={isEnd ? PRIMARY : SECONDARY} rx={2} />
            )
          })}
        </>,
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
      return frame(
        <>
          {pts.map((p, i) => {
            const x = pad.l + ((p.x - minX) / rx) * iw
            const y = pad.t + ih - ((p.y - minY) / ry) * ih
            return <circle key={i} cx={x} cy={y} r={3.5} fill={PRIMARY} opacity={0.8} />
          })}
        </>,
      )
    }
    case 'donut': {
      const total = values.reduce((a, b) => a + b, 0)
      if (values.some((v) => v < 0)) return message('Un donut ne peut pas montrer de valeurs négatives : choisissez des barres')
      if (total === 0) return message('Toutes les valeurs sont à zéro')
      const names = labels.map(nameOf)
      // The engine keeps five slices and folds the others into a sixth.
      const colors = colorsOf(names, (_, i) => i === 5)
      const r = Math.min(height, width * 0.45) / 2 - 2
      const thick = r * 0.42
      const legendX = 2 * r + 20
      const rowH = Math.min(20, height / n)
      const legendTop = (height - rowH * n) / 2
      const drawn = values.filter((v) => v > 0).length
      const starts = values.map((_, i) => values.slice(0, i).reduce((a, b) => a + b, 0) / total)
      return frame(
        <>
          {values.map((v, i) => {
            const share = v / total
            const title = `${names[i]} : ${fmt(v)} (${fmtShare(share)})`
            const shareText = fmtShare(share)
            const textY = legendTop + (i + 0.5) * rowH + 4
            return (
              <g key={i}>
                <title>{title}</title>
                {share > 0 && (
                  <circle
                    cx={r + 2}
                    cy={height / 2}
                    r={r - thick / 2}
                    fill="none"
                    stroke={colors[i]}
                    strokeWidth={thick}
                    pathLength={100}
                    strokeDasharray={`${drawn > 1 ? Math.max(share * 100 - 0.6, 0.3) : 100} 100`}
                    strokeDashoffset={-starts[i]! * 100}
                    transform={`rotate(-90 ${r + 2} ${height / 2})`}
                  />
                )}
                <rect x={legendX} y={textY - 8} width={8} height={8} rx={2} fill={colors[i]} />
                <text x={legendX + 12} y={textY} fontSize="11" fill={AXIS}>
                  {shorten(names[i]!, width - legendX - 18 - textWidth(shareText, 11), 11)}
                </text>
                <text x={width} y={textY} textAnchor="end" fontSize="11" fontWeight="600" fill={VALUE}>
                  {shareText}
                </text>
              </g>
            )
          })}
        </>,
      )
    }
    case 'heatmap': {
      const heat = series.heat ?? []
      const rows = [...new Set(heat.map((h) => h.row))]
      const cols = [...new Set(heat.map((h) => h.col))]
      const cellW = iw / Math.max(1, cols.length)
      const cellH = ih / Math.max(1, rows.length)
      const heatMax = maxOf(
        heat.map((h) => Math.abs(h.value)),
        1,
      )
      return frame(
        <>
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
        </>,
      )
    }
    case 'line':
    case 'area':
    case 'histogram':
    case 'bar_vertical':
    default: {
      const isLine = series.kind === 'line' || series.kind === 'area'
      const scale = scaleOf(values)
      const left = axisWidth(scale)
      const band = (width - left) / n
      const fits = (format: (v: number) => string) => values.every((v) => textWidth(format(v)) * 1.05 <= band - 2)
      const valueText = isLine ? undefined : fits(fmt) ? fmt : fits(fmtShort) ? fmtShort : undefined
      const top = valueText ? 14 : 8
      const plotH = height - top - (valueText && scale.lo < 0 ? 28 : 18)
      const x = (i: number) => left + (i + 0.5) * band
      const y = (v: number) => top + (1 - scale.at(v)) * plotH
      const barW = series.kind === 'histogram' ? Math.max(1, band - 2) : Math.max(1, Math.min(40, band * 0.72))
      const line = values.map((v, i) => `${x(i)},${y(v)}`).join(' ')
      return frame(
        <>
          <ValueAxis scale={scale} left={left} right={width} y={y} />
          {series.kind === 'area' && (
            <polygon points={`${x(0)},${y(0)} ${line} ${x(n - 1)},${y(0)}`} fill={PRIMARY} opacity={0.15} />
          )}
          {isLine && (
            <polyline points={line} fill="none" stroke={PRIMARY} strokeWidth={n > 150 ? 1.25 : 2} strokeLinejoin="round" strokeLinecap="round" />
          )}
          {values.map((v, i) => {
            const h = v === 0 ? 0 : Math.max(1, Math.abs(y(v) - y(0)))
            return (
              <g key={i}>
                <title>{`${nameOf(labels[i])} : ${fmt(v)}`}</title>
                <rect x={x(i) - band / 2} y={top} width={band} height={plotH} fill="transparent" />
                {isLine
                  ? n <= 40 && <circle cx={x(i)} cy={y(v)} r={2.5} fill={PRIMARY} />
                  : h > 0 && (
                      <rect x={x(i) - barW / 2} y={v < 0 ? y(0) : y(0) - h} width={barW} height={h} fill={PRIMARY} rx={Math.min(2, barW / 4)} />
                    )}
                {valueText && (
                  <text x={x(i)} y={v < 0 ? y(0) + h + 10 : y(0) - h - 4} textAnchor="middle" fontSize={FONT} fontWeight="600" fill={VALUE}>
                    {valueText(v)}
                  </text>
                )}
              </g>
            )
          })}
          <CategoryAxis labels={labels} left={left} band={band} y={height - 4} width={width} whole={series.kind === 'histogram'} />
        </>,
      )
    }
  }
})

type BoundaryState = { failed: boolean; resetKey: unknown }

/** Keeps a chart that crashes from taking the whole board down. */
export class ChartBoundary extends Component<{ children: ReactNode; resetKey?: unknown }, BoundaryState> {
  state = { failed: false, resetKey: this.props.resetKey }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  static getDerivedStateFromProps(props: { resetKey?: unknown }, state: BoundaryState) {
    return Object.is(props.resetKey, state.resetKey) ? null : { failed: false, resetKey: props.resetKey }
  }

  render() {
    if (!this.state.failed) return this.props.children
    return (
      <p className="board-chart-svg-error" role="alert">
        Graphique impossible à dessiner
      </p>
    )
  }
}
