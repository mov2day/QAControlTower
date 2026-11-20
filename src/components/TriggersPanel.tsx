import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router'
import { api, apiOrigin } from '../api'
import { can } from '../lib/permissions'
import type { Binding, QueuedRun, Role, RunTrigger, TriggerSchedule } from '../types'
import { ConfirmDialog } from './ui/ConfirmDialog'

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const WEEKDAYS = [1, 2, 3, 4, 5]

/** "Every day at 02:30", "Weekdays at 06:15", "Mon, Thu at 09:00". */
export function describeSchedule(schedule: TriggerSchedule): string {
  const days = [...schedule.days].sort()
  const which =
    days.length === 0 || days.length === 7
      ? 'Every day'
      : days.join() === WEEKDAYS.join()
        ? 'Weekdays'
        : days.map((day) => DAYS[day]).join(', ')
  return `${which} at ${schedule.time}`
}

/** `{{name}}` placeholders a webhook's caller has to fill. */
export const placeholdersOf = (task: string): string[] => [
  ...new Set([...task.matchAll(/\{\{\s*([A-Za-z][A-Za-z0-9_]{0,39})\s*\}\}/g)].map((match) => match[1])),
]

const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, {
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  })

const SOURCE: Record<QueuedRun['source'], string> = {
  manual: 'asked for by',
  schedule: 'scheduled by',
  webhook: 'sent by',
}

function curlFor(trigger: RunTrigger, token: string) {
  const params = placeholdersOf(trigger.task)
  const body = params.length ? `{"params":{${params.map((name) => `"${name}":"…"`).join(',')}}}` : '{}'
  return `curl -X POST ${apiOrigin()}/api/triggers/${trigger.id}/fire \\\n  -H "Authorization: Bearer ${token}" -H "Content-Type: application/json" \\\n  -d '${body}'`
}

/** Schedules and inbound webhooks that start runs in one repository, and the runs waiting their turn. */
export function TriggersPanel({ binding, role }: { binding: Binding; role: Role }) {
  const [triggers, setTriggers] = useState<RunTrigger[] | null>(null)
  const [queue, setQueue] = useState<QueuedRun[]>([])
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [secret, setSecret] = useState<{ trigger: RunTrigger; token: string } | null>(null)
  const [asking, setAsking] = useState<{ trigger: RunTrigger; action: 'token' | 'remove' } | null>(null)
  const [kind, setKind] = useState<RunTrigger['kind']>('schedule')
  const [name, setName] = useState('')
  const [task, setTask] = useState('')
  const [time, setTime] = useState('02:00')
  const [days, setDays] = useState<number[]>([])
  const [busy, setBusy] = useState(false)
  const manage = can(role, 'run:start')

  const load = useCallback(async () => {
    try {
      const next = await api.triggers(binding.id)
      setTriggers(next.triggers)
      setQueue(next.queue)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Could not load triggers.')
    }
  }, [binding.id])

  useEffect(() => {
    void load()
    const timer = setInterval(() => void load(), 10_000)
    return () => clearInterval(timer)
  }, [load])

  const act = async (action: () => Promise<string | void>) => {
    setBusy(true)
    setError(null)
    setNotice(null)
    try {
      const said = await action()
      if (said) setNotice(said)
      await load()
    } catch (caught) {
      // A refusal is recorded on the trigger, so the list is worth reading again.
      await load()
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    } finally {
      setBusy(false)
    }
  }

  const scheduleHasPlaceholders = kind === 'schedule' && placeholdersOf(task).length > 0
  const ready = name.trim().length > 0 && task.trim().length >= 8 && !scheduleHasPlaceholders

  return (
    <>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="banner" role="status">
          {notice}
        </div>
      )}

      {queue.length > 0 && (
        <section className="panel">
          <h3>Waiting for this repository ({queue.length})</h3>
          <p className="hint">
            One run at a time works in a repository. These start in order as each one finishes.
          </p>
          <ol className="queue-list">
            {queue.map((entry) => (
              <li key={entry.id}>
                <span>
                  {entry.task}
                  <small className="meta">
                    {' '}
                    {SOURCE[entry.source]} {entry.requestedBy}, {when(entry.requestedAt)}
                  </small>
                </span>
                {can(role, 'run:cancel') && (
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => void act(() => api.removeQueued(entry.id).then(() => undefined))}
                  >
                    Remove
                  </button>
                )}
              </li>
            ))}
          </ol>
        </section>
      )}

      <section className="panel">
        <h3>Triggers</h3>
        <p className="hint">
          A trigger starts a run without anyone opening the Tower: on a schedule, or when another system calls
          its webhook. Every run it starts passes the same checks, gates and reviews as one you start here.
        </p>
        {triggers === null ? (
          <p className="meta">Loading…</p>
        ) : triggers.length === 0 ? (
          <p className="empty">No triggers yet.</p>
        ) : (
          <div className="table-wrap">
            <table className="triggers">
              <thead>
                <tr>
                  <th scope="col">Trigger</th>
                  <th scope="col">Runs</th>
                  <th scope="col">Last time</th>
                  {manage && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {triggers.map((trigger) => (
                  <tr key={trigger.id} className={trigger.enabled ? undefined : 'paused'}>
                    <th scope="row">
                      {trigger.name}
                      <small className="meta">{trigger.task}</small>
                    </th>
                    <td>
                      {trigger.kind === 'schedule' && trigger.schedule ? (
                        <>
                          {describeSchedule(trigger.schedule)}
                          <small className="meta">
                            {trigger.enabled && trigger.nextRunAt
                              ? `next ${when(trigger.nextRunAt)}`
                              : 'paused'}
                          </small>
                        </>
                      ) : (
                        <>
                          When its webhook is called
                          <small className="meta">
                            {trigger.enabled ? <code>{trigger.id}</code> : 'paused'}
                          </small>
                        </>
                      )}
                    </td>
                    <td>
                      {trigger.last ? (
                        <>
                          <span className={`badge trigger-${trigger.last.outcome}`}>
                            {trigger.last.outcome}
                          </span>{' '}
                          {trigger.last.runId ? (
                            <Link to={`/runs/${trigger.last.runId}`}>{trigger.last.runId}</Link>
                          ) : null}
                          <small className="meta">
                            {when(trigger.last.at)}
                            {trigger.last.outcome !== 'started' ? `: ${trigger.last.detail}` : ''}
                          </small>
                        </>
                      ) : (
                        <span className="meta">Not yet</span>
                      )}
                    </td>
                    {manage && (
                      <td className="actions">
                        {placeholdersOf(trigger.task).length === 0 && (
                          <button
                            type="button"
                            disabled={busy || !trigger.enabled}
                            onClick={() =>
                              void act(async () => {
                                const fired = await api.fireTrigger(trigger.id)
                                return fired.runId
                                  ? `Started ${fired.runId}.`
                                  : 'The repository is busy, so the run is waiting its turn.'
                              })
                            }
                          >
                            Run now
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() =>
                            void act(() =>
                              api
                                .updateTrigger(trigger.id, { enabled: !trigger.enabled })
                                .then(() => undefined),
                            )
                          }
                        >
                          {trigger.enabled ? 'Pause' : 'Resume'}
                        </button>
                        {trigger.kind === 'webhook' && (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setAsking({ trigger, action: 'token' })}
                          >
                            New token
                          </button>
                        )}
                        <button
                          type="button"
                          className="danger quiet"
                          disabled={busy}
                          onClick={() => setAsking({ trigger, action: 'remove' })}
                        >
                          Remove
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {secret && (
          <div className="banner token-once" role="status">
            <p>
              Copy the token for <strong>{secret.trigger.name}</strong> now. It is not shown again:{' '}
              <code>{secret.token}</code>
            </p>
            <p className="meta">It can start this trigger and nothing else. To call it:</p>
            <pre>{curlFor(secret.trigger, secret.token)}</pre>
            <button type="button" onClick={() => setSecret(null)}>
              I have copied it
            </button>
          </div>
        )}
      </section>

      {manage && (
        <section className="panel">
          <h3>Add a trigger</h3>
          <div className="trigger-form">
            <label>
              Name
              <input
                value={name}
                placeholder="Nightly regression"
                onChange={(event) => setName(event.target.value)}
              />
            </label>
            <label>
              Starts
              <select value={kind} onChange={(event) => setKind(event.target.value as RunTrigger['kind'])}>
                <option value="schedule">On a schedule</option>
                <option value="webhook">When a webhook is called</option>
              </select>
            </label>
            <label className="wide">
              Task
              <textarea
                rows={3}
                value={task}
                placeholder={
                  kind === 'webhook'
                    ? 'Write tests for pull request {{pr}} on branch {{branch}}'
                    : 'Run the regression suite and fix or report what fails'
                }
                onChange={(event) => setTask(event.target.value)}
              />
            </label>
            {kind === 'schedule' ? (
              <>
                <label>
                  Time (Tower's clock)
                  <input type="time" value={time} onChange={(event) => setTime(event.target.value)} />
                </label>
                <fieldset className="wide days">
                  <legend>Days (none ticked means every day)</legend>
                  {DAYS.map((label, day) => (
                    <label key={label}>
                      <input
                        type="checkbox"
                        checked={days.includes(day)}
                        onChange={(event) =>
                          setDays((current) =>
                            event.target.checked
                              ? [...current, day]
                              : current.filter((entry) => entry !== day),
                          )
                        }
                      />
                      {label}
                    </label>
                  ))}
                </fieldset>
              </>
            ) : (
              <p className="hint wide">
                Put <code>{'{{name}}'}</code> where the caller supplies a value, such as a branch or a pull
                request number. Values may hold letters, digits and <code>. _ / # @ : + -</code> only, so a
                caller can point the task at something but cannot add instructions to it.
              </p>
            )}
            {scheduleHasPlaceholders && (
              <p className="error wide" role="alert">
                A scheduled task cannot have {'{{placeholders}}'}: nothing would fill them.
              </p>
            )}
          </div>
          <div className="row">
            <button
              type="button"
              className="primary"
              disabled={!ready || busy}
              onClick={() =>
                void act(async () => {
                  const made = await api.createTrigger({
                    bindingId: binding.id,
                    name: name.trim(),
                    kind,
                    task: task.trim(),
                    ...(kind === 'schedule' ? { schedule: { time, days } } : {}),
                  })
                  if (made.token) setSecret({ trigger: made.trigger, token: made.token })
                  setName('')
                  setTask('')
                  return `Trigger "${made.trigger.name}" added.`
                })
              }
            >
              Add trigger
            </button>
          </div>
        </section>
      )}
      {asking && (
        <ConfirmDialog
          title={
            asking.action === 'remove'
              ? `Remove the trigger "${asking.trigger.name}"?`
              : `Replace the token for "${asking.trigger.name}"?`
          }
          confirmLabel={asking.action === 'remove' ? 'Remove trigger' : 'Replace token'}
          danger={asking.action === 'remove'}
          onClose={() => setAsking(null)}
          onConfirm={() => {
            const { trigger, action } = asking
            setAsking(null)
            if (action === 'remove') void act(() => api.removeTrigger(trigger.id).then(() => undefined))
            else
              void act(async () => {
                const { token } = await api.replaceTriggerToken(trigger.id)
                setSecret({ trigger, token })
              })
          }}
        >
          <p>
            {asking.action === 'remove'
              ? 'It stops starting runs. Runs it already started are kept.'
              : 'The current token stops working at once. Anything that calls this trigger needs the new one.'}
          </p>
        </ConfirmDialog>
      )}
    </>
  )
}
