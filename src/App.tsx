import { useCallback, useEffect, useState } from 'react'
import { BrowserRouter, Link, Route, Routes, useParams } from 'react-router'
import { api, setToken } from './api'
import { AuditFeed } from './components/AuditFeed'
import { AuditPage } from './components/AuditPage'
import { RunInspector } from './components/inspector/RunInspector'
import { Dashboard } from './components/Dashboard'
import { RolloutPanel } from './components/RolloutPanel'
import { BindingPage } from './components/BindingPage'
import { RepositoryList } from './components/RepositoryList'
import { SignIn } from './components/SignIn'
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

function Shell({ me, onSignOut }: { me: Principal; onSignOut: (reason?: string) => void }) {
  const tower = useTower(onSignOut)

  return (
    <div className="shell">
      <header className="top">
        <h1>
          <Link to="/">QA Control Tower</Link>
        </h1>
        <p className="whoami">
          {me.name} · {me.role}{' '}
          <button type="button" onClick={() => onSignOut()}>
            Sign out
          </button>
        </p>
      </header>

      {tower.state.settings.emergencyDeny && (
        <div className="banner error" role="alert">
          EMERGENCY DENY in force: {tower.state.settings.emergencyDeny.reason} (since{' '}
          {new Date(tower.state.settings.emergencyDeny.at).toLocaleString()}). Every governed agent is refused
          every tool.
        </div>
      )}

      {tower.error && (
        <div className="banner error" role="alert">
          {tower.error}
        </div>
      )}

      <div className="layout">
        <RepositoryList tower={tower} />
        <main>
          <Routes>
            <Route path="/bindings/:bindingId" element={<BindingRoute tower={tower} role={me.role} />} />
            <Route
              path="/runs/:runId"
              element={<RunInspector role={me.role} onChanged={tower.refresh} onSignOut={onSignOut} />}
            />
            <Route path="/audit" element={<AuditPage bindings={tower.state.bindings} />} />
            <Route
              path="*"
              element={
                <>
                  <p className="empty">Select a repository to configure its governed agents.</p>
                  <RolloutPanel role={me.role} refreshKey={tower.state.settings.orgPolicyHash ?? ''} />
                  <Dashboard />
                </>
              }
            />
          </Routes>
        </main>
        <AuditFeed tower={tower} me={me} />
      </div>
    </div>
  )
}

function BindingRoute({ tower, role }: { tower: Tower; role: Role }) {
  const { bindingId } = useParams()
  const binding = tower.state.bindings.find((entry) => entry.id === bindingId)
  if (!binding) return <p className="empty">Select a repository to configure its governed agents.</p>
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
