import { useFileWatch } from '../workspace/fileWatch.ts'
import { dismissNotices, liveNotices } from '../workspace/store.ts'
import { useWorkspace } from '../workspace/useWorkspace.ts'

/** What happened to a sheet by itself. On every screen, until answered or closed. */
export function Notices() {
  useWorkspace()
  useFileWatch()
  const notices = liveNotices()
  return (
    <div className="app-notices" role="status" data-testid="app-notices">
      {notices.length > 0 && (
        <>
          <div>
            {notices.map((notice) => (
              <div key={`${notice.kind}-${notice.itemId}`}>{notice.text}</div>
            ))}
          </div>
          <button type="button" aria-label="Fermer les messages" onClick={dismissNotices}>
            ×
          </button>
        </>
      )}
    </div>
  )
}
