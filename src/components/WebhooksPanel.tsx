import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import { NOTIFY_EVENTS, type NotifyEvent, type WebhookDelivery, type WebhookInfo } from '../types'

const EVENT_LABEL: Record<NotifyEvent, string> = {
  'review.needed': 'A human is needed',
  'run.finished': 'A run finished',
  emergency: 'Emergency deny',
  revocation: 'Revocations',
  'security.alert': 'Security alerts',
  budget: 'Token budget warnings and stops',
}

/** Admin-only: where to send "a human is needed" and other moments, e.g. a Slack channel. */
export function WebhooksPanel() {
  const [hooks, setHooks] = useState<WebhookInfo[]>([])
  const [recent, setRecent] = useState<WebhookDelivery[]>([])
  const [url, setUrl] = useState('')
  const [format, setFormat] = useState<'json' | 'slack'>('slack')
  const [events, setEvents] = useState<NotifyEvent[]>(['review.needed', 'emergency'])
  const [secret, setSecret] = useState('')
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const result = await api.webhooks()
      setHooks(result.webhooks)
      setRecent(result.recent)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const run = async (action: () => Promise<unknown>) => {
    setError(null)
    setMessage(null)
    try {
      await action()
      await load()
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'Request failed.')
    }
  }

  return (
    <details className="webhooks">
      <summary>Notifications{hooks.length ? ` (${hooks.length})` : ''}</summary>
      <p className="hint">
        Post to a webhook when a human is needed, a run finishes, or something is revoked or blocked. The URL
        is stored on the Tower and never shown again.
      </p>
      {error && (
        <div className="banner error" role="alert">
          {error}
        </div>
      )}
      {message && <p className="hint">{message}</p>}
      <ul className="hooks">
        {hooks.map((hook) => (
          <li key={hook.id}>
            <span>
              {hook.host} <em>{hook.format}</em>
              {hook.events.length ? ` · ${hook.events.join(', ')}` : ' · all events'}
            </span>
            <button
              type="button"
              onClick={() =>
                void run(async () => {
                  const result = await api.testWebhook(hook.id)
                  setMessage(result.ok ? `Test delivered to ${hook.host}.` : `Test failed: ${result.error}`)
                })
              }
            >
              Test
            </button>
            <button type="button" onClick={() => void run(() => api.removeWebhook(hook.id))}>
              Remove
            </button>
          </li>
        ))}
      </ul>
      {recent.slice(0, 3).map((entry) => (
        <p key={entry.at + entry.webhookId} className={entry.ok ? 'hint' : 'hint failed'}>
          {new Date(entry.at).toLocaleTimeString()} {entry.event}:{' '}
          {entry.ok ? 'delivered' : `failed (${entry.error})`}
        </p>
      ))}
      <label>
        Webhook URL
        <input
          type="url"
          aria-label="Webhook URL"
          placeholder="https://hooks.slack.com/services/…"
          value={url}
          onChange={(event) => setUrl(event.target.value)}
        />
      </label>
      <label>
        Format
        <select
          aria-label="Webhook format"
          value={format}
          onChange={(event) => setFormat(event.target.value as 'json' | 'slack')}
        >
          <option value="slack">Slack message</option>
          <option value="json">Signed JSON</option>
        </select>
      </label>
      {format === 'json' && (
        <label>
          Signing secret (optional, 8+ characters)
          <input
            type="password"
            aria-label="Webhook signing secret"
            autoComplete="off"
            value={secret}
            onChange={(event) => setSecret(event.target.value)}
          />
        </label>
      )}
      <fieldset>
        <legend>Send</legend>
        {NOTIFY_EVENTS.map((name) => (
          <label key={name} className="inline">
            <input
              type="checkbox"
              checked={events.includes(name)}
              onChange={(event) =>
                setEvents(event.target.checked ? [...events, name] : events.filter((entry) => entry !== name))
              }
            />
            {EVENT_LABEL[name]}
          </label>
        ))}
      </fieldset>
      <button
        type="button"
        disabled={url.trim().length === 0}
        onClick={() =>
          void run(async () => {
            await api.addWebhook({
              url: url.trim(),
              format,
              events,
              ...(format === 'json' && secret.length >= 8 ? { secret } : {}),
            })
            setUrl('')
            setSecret('')
          })
        }
      >
        Add webhook
      </button>
    </details>
  )
}
