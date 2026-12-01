import { useCallback, useEffect, useRef, useState } from 'react'
import {
  BrowserRouter,
  Link,
  NavLink,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router'
import { api, setToken } from './api'
import { AdminPage } from './components/AdminPage'
import { AuditFeed } from './components/AuditFeed'
import { AuditPage } from './components/AuditPage'
import { RunInspector } from './components/inspector/RunInspector'
import { Dashboard } from './components/Dashboard'
import { ErrorBoundary } from './components/ErrorBoundary'
import { BindingPage } from './components/BindingPage'
import { CommandPalette } from './components/CommandPalette'
import { Icon } from './components/ui/Icon'
import { RepositoriesPage } from './components/RepositoriesPage'
import { RepositoryList } from './components/RepositoryList'
import { RunsPage } from './components/RunsPage'
import { SignIn } from './components/SignIn'
import { useNarrow } from './hooks/useNarrow'
import { useTower, type Tower } from './hooks/useTower'
import type { Principal, Role } from './types'

export default function App() {
  const [me, setMe] = useState<Principal | null>(null)
  const [checked, setChecked] = useState(false)
  const [notice, setNotice] = useState<string | undefined>()

  useEffect(() => {
    api
      .me()
      .then(setMe)
      .catch(() => undefined)
      .finally(() => setChecked(true))
  }, [])

  const signOut = useCallback((reason?: string) => {
    setToken(null)
    setMe(null)
    setNotice(reason)
  }, [])

  if (!checked) return null
  if (!me) return <SignIn onSignedIn={setMe} notice={notice} />
  return (
    <BrowserRouter>
      <Shell me={me} onSignOut={signOut} />
    </BrowserRouter>
  )
}

const ACTIVITY_KEY = 'ct.activityOpen'
const COLLAPSED_KEY = 'ct.navCollapsed'

/** Whether the sidebar was left collapsed to icons, remembered per browser; storage may be unavailable. */
function useCollapsedNav() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(COLLAPSED_KEY) === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(COLLAPSED_KEY, collapsed ? '1' : '0')
    } catch {
      // A preference only.
    }
  }, [collapsed])
  return [collapsed, setCollapsed] as const
}

const GO_KEYS: Record<string, string> = { o: '/', p: '/repositories', r: '/runs', a: '/audit', m: '/admin' }

/** Whether the activity drawer was left open, remembered per browser; storage may be unavailable. */
function useActivityDrawer() {
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(ACTIVITY_KEY) === '1'
    } catch {
      return false
    }
  })
  useEffect(() => {
    try {
      localStorage.setItem(ACTIVITY_KEY, open ? '1' : '0')
    } catch {
      // A preference only; the drawer still works without it.
    }
  }, [open])
  return [open, setOpen] as const
}

const PAGE_TITLES: Record<string, string> = {
  bindings: 'Repository',
  repositories: 'Repositories',
  runs: 'Runs',
  audit: 'Audit',
  admin: 'Admin',
}

function pageTitle(pathname: string) {
  const [first] = pathname.split('/').filter(Boolean)
  return first ? (PAGE_TITLES[first] ?? 'Overview') : 'Overview'
}

function Shell({ me, onSignOut }: { me: Principal; onSignOut: (reason?: string) => void }) {
  const tower = useTower(onSignOut)
  const location = useLocation()
  const narrow = useNarrow(860)
  const [navOpen, setNavOpen] = useState(false)
  const [activityOpen, setActivityOpen] = useActivityDrawer()
  const activityButton = useRef<HTMLButtonElement>(null)
  const [openedByClick, setOpenedByClick] = useState(false)
  const [collapsedPref, setCollapsed] = useCollapsedNav()
  const collapsed = collapsedPref && !narrow
  const [paletteOpen, setPaletteOpen] = useState(false)
  const navigate = useNavigate()
  const waiting = tower.state.runs.filter((run) => run.status === 'awaiting_review').length

  // On a phone the navigation is a drawer: close it once the person has picked somewhere to go.
  useEffect(() => setNavOpen(false), [location.pathname])

  // Ctrl/⌘ K opens the palette anywhere; "g" then a letter jumps between pages unless a field has focus.
  useEffect(() => {
    let pending = 0
    const onKey = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setPaletteOpen((value) => !value)
        return
      }
      const target = event.target as HTMLElement | null
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (target && (/^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) || target.isContentEditable)) return
      const key = event.key.toLowerCase()
      if (pending && Date.now() - pending < 900) {
        pending = 0
        if (GO_KEYS[key]) navigate(GO_KEYS[key])
        return
      }
      if (key === 'g') pending = Date.now()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navigate])

  useEffect(() => {
    if (!navOpen) return
    const onKey = (event: KeyboardEvent) => event.key === 'Escape' && setNavOpen(false)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [navOpen])

  const closeActivity = useCallback(() => {
    setActivityOpen(false)
    activityButton.current?.focus()
  }, [setActivityOpen])

  return (
    <div
      className={`shell${activityOpen ? ' activity-open' : ''}${navOpen ? ' nav-open' : ''}${collapsed ? ' collapsed' : ''}`}
    >
      <aside className="sidebar" id="sidebar" aria-label="Navigation" inert={narrow && !navOpen}>
        <p className="brand">
          <Link to="/">
            <span className="logo" aria-hidden="true">
              ✳
            </span>
            <span className="name">QA Control Tower</span>
          </Link>
          {!narrow && (
            <button
              type="button"
              className="collapse"
              aria-label={collapsed ? 'Expand navigation' : 'Collapse navigation'}
              aria-pressed={collapsed}
              onClick={() => setCollapsed(!collapsed)}
            >
              <Icon name="chevron" />
            </button>
          )}
        </p>
        <button type="button" className="jump" onClick={() => setPaletteOpen(true)} aria-label="Jump to">
          <Icon name="search" />
          <span className="lbl">Jump to…</span>
          <kbd>Ctrl K</kbd>
        </button>
        <p className="section-label">Workspace</p>
        <nav className="main-nav" aria-label="Main">
          <NavLink to="/" end title="Overview">
            <Icon name="home" />
            <span className="lbl">Overview</span>
          </NavLink>
          <NavLink to="/repositories" title="Repositories">
            <Icon name="repo" />
            <span className="lbl">Repositories</span>
          </NavLink>
          <NavLink to="/runs" title="Runs">
            <Icon name="run" />
            <span className="lbl">Runs</span>
            {waiting > 0 && (
              <span className="count" title={`${waiting} awaiting review`}>
                {waiting}
                <span className="sr-only"> awaiting review</span>
              </span>
            )}
          </NavLink>
          <NavLink to="/audit" title="Audit">
            <Icon name="audit" />
            <span className="lbl">Audit</span>
          </NavLink>
          <NavLink to="/admin" title="Admin">
            <Icon name="admin" />
            <span className="lbl">Admin</span>
          </NavLink>
        </nav>
        <RepositoryList tower={tower} />
      </aside>
      {navOpen && (
        <button
          type="button"
          className="scrim"
          aria-label="Close navigation"
          tabIndex={-1}
          onClick={() => setNavOpen(false)}
        />
      )}

      <div className="workspace">
        <header className="top">
          <button
            type="button"
            className="menu-button"
            aria-controls="sidebar"
            aria-expanded={navOpen}
            onClick={() => setNavOpen((value) => !value)}
          >
            Menu
          </button>
          <p className="brand compact">
            <Link to="/">QA Control Tower</Link>
          </p>
          <p className="top-crumbs">
            Workspace <span aria-hidden="true">/</span> <strong>{pageTitle(location.pathname)}</strong>
          </p>
          <div className="top-actions">
            <button
              type="button"
              ref={activityButton}
              className={activityOpen ? 'toggle icon-toggle on' : 'toggle icon-toggle'}
              aria-label="Activity"
              title="Activity"
              aria-controls="activity"
              aria-expanded={activityOpen}
              onClick={() => {
                setOpenedByClick(!activityOpen)
                setActivityOpen(!activityOpen)
              }}
            >
              <Icon name="bell" />
            </button>
            <span className="account" title={`${me.name} · ${me.role}`}>
              <span className="avatar" aria-hidden="true">
                {me.name.trim().charAt(0).toUpperCase() || '?'}
              </span>
              <span className="whoami">
                {me.name} · {me.role}
              </span>
            </span>
            <button type="button" className="ghost" onClick={() => onSignOut()}>
              Sign out
            </button>
          </div>
        </header>

        {tower.state.settings.emergencyDeny && (
          <div className="banner error" role="alert">
            EMERGENCY DENY in force: {tower.state.settings.emergencyDeny.reason} (since{' '}
            {new Date(tower.state.settings.emergencyDeny.at).toLocaleString()}). Every governed agent is
            refused every tool.
          </div>
        )}

        {tower.error && (
          <div className="banner error" role="alert">
            {tower.error}
          </div>
        )}

        <main>
          {tower.opening ? (
            <PendingRepository name={tower.opening.name} />
          ) : (
            <ErrorBoundary resetKey={location.pathname}>
              <Routes>
                <Route
                  path="/bindings/:bindingId/*"
                  element={<BindingRoute tower={tower} role={me.role} />}
                />
                <Route path="/repositories" element={<RepositoriesPage tower={tower} />} />
                <Route path="/runs" element={<RunsPage runs={tower.state.runs} loaded={tower.loaded} />} />
                <Route
                  path="/runs/:runId"
                  element={<RunInspector role={me.role} onChanged={tower.refresh} onSignOut={onSignOut} />}
                />
                <Route path="/audit" element={<AuditPage bindings={tower.state.bindings} />} />
                <Route path="/admin/:section?" element={<AdminPage me={me} tower={tower} />} />
                <Route
                  path="*"
                  element={
                    <>
                      <Dashboard
                        name={me.name}
                        runs={tower.state.runs}
                        bindings={tower.state.bindings}
                        loaded={tower.loaded}
                      />
                    </>
                  }
                />
              </Routes>
            </ErrorBoundary>
          )}
        </main>
      </div>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        bindings={tower.state.bindings}
        runs={tower.state.runs}
      />
      {activityOpen && <AuditFeed tower={tower} onClose={closeActivity} focusOnOpen={openedByClick} />}
    </div>
  )
}

/** Shown from the moment a not-yet-governed repository is clicked until its binding exists. */
function PendingRepository({ name }: { name: string }) {
  return (
    <section className="pending-page" aria-busy="true" aria-live="polite">
      <header className="binding-header">
        <div className="binding-title">
          <h2>{name}</h2>
          <p className="meta">Setting up governance with the default pipeline…</p>
        </div>
      </header>
      <div className="skeleton" aria-hidden="true">
        <span />
        <span />
        <span />
      </div>
    </section>
  )
}

function BindingRoute({ tower, role }: { tower: Tower; role: Role }) {
  const { bindingId } = useParams()
  const binding = tower.state.bindings.find((entry) => entry.id === bindingId)
  if (!binding) {
    if (!tower.loaded) return <p className="hint">Loading…</p>
    return <p className="empty">This repository is not governed. Select one from the list.</p>
  }
  return (
    <BindingPage
      key={binding.id}
      binding={binding}
      runs={tower.state.runs.filter((run) => run.bindingId === binding.id)}
      compilerVersion={tower.state.compilerVersion}
      orgPolicyHash={tower.state.settings.orgPolicyHash}
      emergency={Boolean(tower.state.settings.emergencyDeny)}
      role={role}
      tower={tower}
    />
  )
}
