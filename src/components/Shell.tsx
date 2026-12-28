import {
  createContext,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction,
  type SVGProps,
} from 'react'
import { Link, NavLink, useLocation } from 'react-router-dom'
import { Panel, Group, Separator } from 'react-resizable-panels'
import { undoableEntries } from '../workspace/store.ts'

/** Board tools for drag-and-drop data flow canvas. */
export const BOARD_TOOLS = ['Select', 'Arrow', 'Source', 'Golden', 'KPI', 'Chart'] as const
/** Keyboard shortcuts when Board focus is not in an input. */
export const BOARD_TOOL_SHORTCUTS: Record<(typeof BOARD_TOOLS)[number], string> = {
  Select: 'V',
  Arrow: 'A',
  Source: 'S',
  Golden: 'G',
  KPI: 'K',
  Chart: 'C',
}
/** Data tools for Forge — labels match wireframe. */
export const FORGE_TOOLS = ['Select', 'Filter', 'Sort', 'SUM', 'Formula', 'IF', 'GroupBy'] as const
export const FORGE_TOOL_LABELS: Record<(typeof FORGE_TOOLS)[number], string> = {
  Select: 'Select',
  Filter: 'Filter',
  Sort: 'Sort',
  SUM: 'SUM',
  Formula: 'Formule',
  IF: 'IF',
  GroupBy: 'Grouper par',
}

/** Slot for Board project actions inside the top header (ghost buttons). */
export const HeaderActionsContext = createContext<Dispatch<SetStateAction<ReactNode>> | null>(null)

export function useHeaderActions() {
  return useContext(HeaderActionsContext)
}

/** @deprecated Prefer BOARD_TOOLS — kept for Board compat. */
export const TOOLS = BOARD_TOOLS

export type BoardToolName = (typeof BOARD_TOOLS)[number]
export type ForgeToolName = (typeof FORGE_TOOLS)[number]
export type ToolName = BoardToolName

export type ToolsVariant = 'board' | 'forge'
type PaletteTool = BoardToolName | ForgeToolName

function isPaletteTool(name: string): name is PaletteTool {
  return (BOARD_TOOLS as readonly string[]).includes(name) || (FORGE_TOOLS as readonly string[]).includes(name)
}

function ToolMark({ name }: { name: PaletteTool }) {
  const props: SVGProps<SVGSVGElement> = {
    className: 'tool-mark',
    width: 18,
    height: 18,
    viewBox: '0 0 20 20',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    strokeLinecap: 'round',
    strokeLinejoin: 'round',
    'aria-hidden': true,
  }
  switch (name) {
    case 'Select':
      return (
        <svg {...props}>
          <path d="M5 3.2v11.1l2.4-2.2 2.1 4.1 1.6-.8-2.1-4.1H13.2L5 3.2z" />
        </svg>
      )
    case 'Arrow':
      return (
        <svg {...props}>
          <path d="M3 10h11" />
          <path d="M10.5 6.2 14.8 10l-4.3 3.8" />
        </svg>
      )
    case 'Source':
      return (
        <svg {...props}>
          <rect x="4" y="3" width="12" height="14" rx="1.5" />
          <path d="M7 7.5h6M7 10.5h6M7 13.5h4" />
        </svg>
      )
    case 'Golden':
      return (
        <svg {...props}>
          <path d="M10 3.2 16.2 6.6 10 10 3.8 6.6 10 3.2z" />
          <path d="M3.8 9.6 10 13l6.2-3.4" />
          <path d="M3.8 12.6 10 16l6.2-3.4" />
        </svg>
      )
    case 'KPI':
      return (
        <svg {...props}>
          <path d="M3.5 16.2h13" />
          <path d="M6 16.2V9.5M10 16.2V5.2M14 16.2V11" />
        </svg>
      )
    case 'Chart':
      return (
        <svg {...props}>
          <path d="M3.5 16.2h13" />
          <path d="M5.5 12.5v3.2M9.5 8.2v7.5M13.5 5.5v10.2" />
        </svg>
      )
    case 'Filter':
      return (
        <svg {...props}>
          <path d="M3.5 4.5h13l-4.6 5.4V15l-3.8 1.8v-7L3.5 4.5z" />
        </svg>
      )
    case 'Sort':
      return (
        <svg {...props}>
          <path d="M6 4.5v9.2M6 4.5 3.6 7M6 4.5 8.4 7M14 15.5V6.3M14 15.5l-2.4-2.5M14 15.5l2.4-2.5" />
        </svg>
      )
    case 'SUM':
      return (
        <svg {...props}>
          <path d="M14 4.5H6.2L11 10 6.2 15.5H14" />
        </svg>
      )
    case 'Formula':
      return (
        <svg {...props}>
          <path d="M9.5 4.2c-2-.6-2.9.5-3.2 2.3L4.8 15.8M4 8.8h5" />
          <path d="M10.5 9.5l5 6M15.5 9.5l-5 6" />
        </svg>
      )
    case 'IF':
      return (
        <svg {...props}>
          <path d="M4.5 4v12M4.5 10h5.2l4.8-4.6M9.7 10l4.8 4.6" />
        </svg>
      )
    case 'GroupBy':
      return (
        <svg {...props}>
          <path d="M4 5.5h12M4 10h8M4 14.5h10" />
          <path d="M14.5 8.5v5M12.5 11.5h4" />
        </svg>
      )
    default: {
      const _exhaustive: never = name
      return _exhaustive
    }
  }
}

function GearIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden>
      <path
        d="M8.2 2.8h3.6l.4 1.6a5.8 5.8 0 0 1 1.5.9l1.6-.5 1.8 1.8-.5 1.6c.3.5.6 1 .8 1.5l1.6.4v3.6l-1.6.4a5.8 5.8 0 0 1-.8 1.5l.5 1.6-1.8 1.8-1.6-.5a5.8 5.8 0 0 1-1.5.8l-.4 1.6H8.2l-.4-1.6a5.8 5.8 0 0 1-1.5-.8l-1.6.5-1.8-1.8.5-1.6a5.8 5.8 0 0 1-.8-1.5L1.2 11V7.4l1.6-.4c.2-.5.5-1 .8-1.5l-.5-1.6L4.9 2.1l1.6.5c.5-.3 1-.6 1.5-.8l.2-1z"
        stroke="currentColor"
        strokeWidth="1.2"
        strokeLinejoin="round"
      />
      <circle cx="10" cy="10" r="2.4" stroke="currentColor" strokeWidth="1.2" />
    </svg>
  )
}

export function AppHeader({
  flux = 'Coût dernier km · Mars',
  actions,
}: {
  flux?: string
  /** Ghost project actions (Enregistrer / Ouvrir / Export CSV) left of avatars. */
  actions?: ReactNode
}) {
  const location = useLocation()
  const onBoard = location.pathname.includes('board') || location.hash.includes('/board')
  const onForge = location.pathname.includes('forge') || location.hash.includes('/forge')
  const canvasMode = onBoard || onForge

  return (
    <header className={`header${canvasMode ? ' header-canvas' : ''}`} data-testid="app-header">
      <div className="header-left">
        <Link to="/board" className="brand">
          Cut Knot
        </Link>
        {canvasMode && (
          <span className="flux-pill" data-testid="flux-pill">
            Flux : {flux}
          </span>
        )}
        {!canvasMode && (
          <nav className="header-nav-legacy" aria-label="Sections">
            <NavLink to="/source">Source</NavLink>
            <NavLink to="/forge">Forge</NavLink>
            <NavLink to="/board">Board</NavLink>
            <NavLink to="/golden">Golden</NavLink>
            <NavLink to="/kpi">KPI</NavLink>
          </nav>
        )}
      </div>
      <div className="header-right">
        {canvasMode && actions ? (
          <div className="header-ghost-actions" data-testid="header-ghost-actions">
            {actions}
          </div>
        ) : null}
        {canvasMode && (
          <>
            <div className="avatar-stack" aria-label="Collaborateurs">
              <span className="avatar" title="Nadia">
                N
              </span>
              <span className="avatar" title="Karim">
                K
              </span>
              <span className="avatar" title="Hassen">
                H
              </span>
            </div>
            <button type="button" className="btn-share" data-testid="btn-share">
              Partager
            </button>
          </>
        )}
        <Link to="/settings" className="btn-settings" title="Réglages" aria-label="Réglages" data-testid="btn-settings">
          <GearIcon />
        </Link>
        {!canvasMode && (
          <NavLink to="/settings" className="header-settings-link">
            Réglages
          </NavLink>
        )}
      </div>
    </header>
  )
}

export function Tools({
  active = 'Select',
  onSelect,
  onTidy,
  tools,
  variant = 'board',
  pill = false,
}: {
  active?: string
  onSelect?: (t: string) => void
  onTidy?: () => void
  tools?: readonly string[]
  variant?: ToolsVariant
  /** Horizontal pill toolbar (Forge zoom mode). */
  pill?: boolean
}) {
  const list = tools ?? (variant === 'forge' ? FORGE_TOOLS : BOARD_TOOLS)

  if (pill) {
    return (
      <div className="forge-pills" role="toolbar" aria-label="Outils Forge">
        {list.map((t) => {
          const label =
            variant === 'forge' && (FORGE_TOOLS as readonly string[]).includes(t)
              ? FORGE_TOOL_LABELS[t as ForgeToolName]
              : t
          return (
            <button
              key={t}
              className={`forge-pill${active === t ? ' active' : ''}`}
              type="button"
              aria-pressed={active === t}
              onClick={() => onSelect?.(t)}
              data-testid={`forge-tool-${t}`}
            >
              {label}
            </button>
          )
        })}
      </div>
    )
  }

  return (
    <aside
      className={`panel tools${variant === 'board' ? ' tools-board' : ''}`}
      role="toolbar"
      aria-label={variant === 'board' ? 'Outils Board' : 'Outils'}
    >
      {list.map((t) => {
        const shortcut =
          variant === 'board' && (BOARD_TOOLS as readonly string[]).includes(t)
            ? BOARD_TOOL_SHORTCUTS[t as BoardToolName]
            : undefined
        const label =
          variant === 'forge' && (FORGE_TOOLS as readonly string[]).includes(t)
            ? FORGE_TOOL_LABELS[t as ForgeToolName]
            : t
        return (
          <button
            key={t}
            className={`tool${active === t ? ' active' : ''}`}
            type="button"
            aria-pressed={active === t}
            title={shortcut ? `${label} (${shortcut})` : label}
            data-testid={variant === 'board' ? `board-tool-${t}` : undefined}
            data-shortcut={shortcut}
            onClick={() => onSelect?.(t)}
          >
            {isPaletteTool(t) ? <ToolMark name={t} /> : <span className="ico" aria-hidden="true" />}
            <span className="tool-label">{label}</span>
          </button>
        )
      })}
      {onTidy && (
        <button className="tool tool-tidy" type="button" onClick={onTidy} title="Snap & pack">
          <span className="ico ico-tidy" aria-hidden="true" />
          Tidy
        </button>
      )}
    </aside>
  )
}

type WidItem = {
  id?: string
  t: string
  a: string
  state?: 'current' | 'done' | 'deleted'
}

export function WhatIveDone({
  scope,
  day,
  items,
  onUndo,
  title = "What I've done",
  journal = false,
}: {
  scope: string
  day: string
  items: WidItem[]
  onUndo?: (id: string) => void
  title?: string
  /** Wireframe Journal style (rounded colored cards). */
  journal?: boolean
}) {
  return (
    <aside className={`panel${journal ? ' journal-panel' : ''}`}>
      <div className="panel-title">
        {journal ? 'Journal (What I\'ve done)' : (
          <>
            {title} <span>· {scope}</span>
          </>
        )}
      </div>
      {!journal && <div className="wid-day">{day}</div>}
      <ul className={`wid-list${journal ? ' journal-list' : ''}`}>
        {(() => {
          const undoable = new Set(onUndo ? undoableEntries() : [])
          const latestUndoId = items.find((x) => x.id && undoable.has(x.id))?.id
          return items.map((x, i) => {
            const state = x.state ?? 'done'
            const canUndo = Boolean(x.id && undoable.has(x.id))
            const isLatestUndo = Boolean(canUndo && x.id && x.id === latestUndoId)
            return (
              <li
                key={x.id ?? `${i}-${x.t}-${x.a}`}
                className={`wid-${state}${canUndo ? ' wid-undoable' : ''}${journal ? ' journal-card' : ''}${
                  state === 'done' ? ' badge-ok' : state === 'current' ? ' badge-transform' : ' badge-error'
                }`}
                data-testid={`wid-${state}`}
                title={canUndo ? 'Cliquer pour annuler' : undefined}
                onClick={() => {
                  if (canUndo && x.id) onUndo!(x.id)
                }}
              >
                {journal ? (
                  <>
                    <span className="journal-mark" aria-hidden>
                      {state === 'done' ? '✓' : state === 'current' ? '●' : '✕'}
                    </span>
                    <span className="a">{x.a}</span>
                    {isLatestUndo ? (
                      <button
                        type="button"
                        className="journal-annuler"
                        data-testid="journal-annuler"
                        aria-label="Annuler cette étape"
                        onClick={(ev) => {
                          ev.stopPropagation()
                          if (x.id) onUndo!(x.id)
                        }}
                      >
                        Annuler
                      </button>
                    ) : null}
                  </>
                ) : (
                  <>
                    <span className="t">{x.t}</span>
                    <span className="a">{x.a}</span>
                  </>
                )}
              </li>
            )
          })
        })()}
      </ul>
    </aside>
  )
}

export function Footer({
  placeholder,
  action,
  label = 'Demande',
  onSubmit,
}: {
  placeholder: string
  action?: ReactNode
  label?: string
  onSubmit?: (value: string) => void
}) {
  const fieldId = useId()
  const [value, setValue] = useState('')

  const handleSubmit = (ev: React.FormEvent) => {
    ev.preventDefault()
    if (value.trim() && onSubmit) {
      onSubmit(value.trim())
      setValue('')
    }
  }

  return (
    <footer className="footer">
      <form onSubmit={handleSubmit} style={{ display: 'contents' }}>
        <label className="footer-label" htmlFor={fieldId}>
          {label}
        </label>
        <input
          id={fieldId}
          type="text"
          placeholder={placeholder}
          value={value}
          onChange={(ev) => setValue(ev.target.value)}
        />
        {action}
      </form>
    </footer>
  )
}

export type ToolProps = {
  active: string
  onSelect: (t: string) => void
  onTidy?: () => void
  tools?: readonly string[]
  variant?: ToolsVariant
}

/** Horizontal mins: tools 160 + center 350 + history 280 + two 8px separators. */
const SIDE_BY_SIDE_MIN = 160 + 350 + 280 + 8 + 8

function useNarrowShell() {
  const shellRef = useRef<HTMLDivElement>(null)
  const [narrow, setNarrow] = useState(
    () => document.documentElement.clientWidth < SIDE_BY_SIDE_MIN,
  )
  useEffect(() => {
    const shell = shellRef.current
    if (!shell) return
    const update = () => setNarrow(shell.clientWidth < SIDE_BY_SIDE_MIN)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(shell)
    return () => observer.disconnect()
  }, [])
  return { shellRef, narrow }
}

export function Shell3({
  center,
  wid,
  footer,
  toolProps,
  hideTools = false,
}: {
  center: ReactNode
  wid: ReactNode
  footer: ReactNode
  toolProps?: ToolProps
  hideTools?: boolean
}) {
  const { shellRef, narrow } = useNarrowShell()
  if (hideTools) {
    return (
      <div ref={shellRef} className="shell shell-canvas">
        <div className="canvas-main">{center}</div>
        {footer}
      </div>
    )
  }
  return (
    <div ref={shellRef} className={narrow ? 'shell shell-stack' : 'shell'}>
      <Group
        key={narrow ? 'stack' : 'wide'}
        orientation={narrow ? 'vertical' : 'horizontal'}
        className="main-panels"
      >
        <Panel
          defaultSize={narrow ? '148px' : '168px'}
          minSize={narrow ? '120px' : '140px'}
          maxSize={narrow ? '220px' : '280px'}
          className="tools-panel-wrapper"
        >
          <Tools
            active={toolProps?.active}
            onSelect={toolProps?.onSelect}
            onTidy={toolProps?.onTidy}
            tools={toolProps?.tools}
            variant={toolProps?.variant}
          />
        </Panel>
        <Separator className="resize-handle" />
        <Panel minSize={narrow ? '160px' : '350px'} className="center-panel-wrapper">
          {center}
        </Panel>
        <Separator className="resize-handle" />
        <Panel
          defaultSize={narrow ? '160px' : '320px'}
          minSize={narrow ? '120px' : '260px'}
          maxSize={narrow ? '240px' : '480px'}
          className="wid-panel-wrapper"
        >
          {wid}
        </Panel>
      </Group>
      {footer}
    </div>
  )
}
