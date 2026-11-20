import { useId, useState, type ReactNode } from 'react'
import { Dialog } from '../runtime/Dialog'

interface Props {
  title: string
  /** What will happen, in the dialog body. */
  children?: ReactNode
  /** Says what the button does, e.g. "Discard changes". */
  confirmLabel: string
  danger?: boolean
  /** When set, the person must say why; the reason is passed to `onConfirm`. */
  reason?: { label: string; minLength: number; placeholder?: string }
  /** When set, the button stays off until this exact word is typed: for changes that widen authority. */
  phrase?: string
  /** When set, the person supplies a short value (a name, an id); it is passed to `onConfirm`. */
  value?: { label: string; initial: string; hint?: string; problem: (value: string) => string | null }
  onConfirm: (reason: string) => void
  onClose: () => void
}

/** Asks before something that replaces or removes work, in the page's own dialog rather than the browser's. */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  danger,
  reason,
  phrase,
  value,
  onConfirm,
  onClose,
}: Props) {
  const [text, setText] = useState(value?.initial ?? '')
  const id = useId()
  const problem = value ? value.problem(text.trim()) : null
  const ready = phrase
    ? text.trim().toUpperCase() === phrase.toUpperCase()
    : value
      ? problem === null
      : !reason || text.trim().length >= reason.minLength
  return (
    <Dialog title={title} onClose={onClose}>
      <form
        className="confirm"
        onSubmit={(event) => {
          event.preventDefault()
          if (ready) onConfirm(text.trim())
        }}
      >
        {children}
        {reason && (
          <div className="field">
            <label htmlFor={id}>{reason.label}</label>
            <textarea
              id={id}
              rows={3}
              value={text}
              autoFocus
              placeholder={reason.placeholder}
              aria-describedby={`${id}-hint`}
              onChange={(event) => setText(event.target.value)}
            />
            <p className="hint" id={`${id}-hint`}>
              At least {reason.minLength} characters. It is recorded in the audit log.
            </p>
          </div>
        )}
        {phrase && (
          <div className="field">
            <label htmlFor={id}>
              Type <b>{phrase}</b> to confirm
            </label>
            <input
              id={id}
              value={text}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => setText(event.target.value)}
            />
          </div>
        )}
        {value && (
          <div className="field">
            <label htmlFor={id}>{value.label}</label>
            <input
              id={id}
              value={text}
              autoFocus
              autoComplete="off"
              spellCheck={false}
              aria-invalid={problem !== null}
              aria-describedby={`${id}-hint`}
              onChange={(event) => setText(event.target.value)}
            />
            <p className={problem ? 'hint failed' : 'hint'} id={`${id}-hint`}>
              {problem ?? value.hint}
            </p>
          </div>
        )}
        <div className="dialog-actions">
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={danger ? 'danger' : 'primary'} disabled={!ready}>
            {confirmLabel}
          </button>
        </div>
      </form>
    </Dialog>
  )
}
