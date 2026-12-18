import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { errorText } from '../lib/format'
import { ICONS, type IconName } from '../lib/icons'
import { subscribeNotices, type Notice } from '../lib/notify'
import type { StatusInfo, Tone } from '../lib/status'

// ------------------------------------------------------------------ icon

export function Icon({ name, size = 16, className = '' }: { name: IconName; size?: number; className?: string }) {
  return (
    <svg
      className={`icon ${name === 'spinner' ? 'spin' : ''} ${className}`}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[name].map((d, i) => (
        <path key={i} d={d} />
      ))}
    </svg>
  )
}

// ------------------------------------------------------------------ buttons

type Variant = 'primary' | 'secondary' | 'ghost' | 'danger'

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant
  icon?: IconName
  small?: boolean
  busy?: boolean
}

export function Button({ variant = 'secondary', icon, small, busy, children, className = '', disabled, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={`btn ${variant} ${small ? 'sm' : ''} ${className}`} disabled={disabled || busy} aria-busy={busy || undefined} {...rest}>
      {busy ? <Icon name="spinner" /> : icon ? <Icon name={icon} /> : null}
      {children}
    </button>
  )
}

export function IconButton({ icon, label, className = '', ...rest }: { icon: IconName; label: string } & ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" className={`icon-btn ${className}`} aria-label={label} title={label} {...rest}>
      <Icon name={icon} />
    </button>
  )
}

// ------------------------------------------------------------------ chips and banners

export function StatusChip({ info, className = '' }: { info: StatusInfo; className?: string }) {
  return (
    <span className={`chip tone-${info.tone} ${className}`}>
      <Icon name={info.icon} size={13} />
      {info.label}
    </span>
  )
}

export function Chip({ tone = 'neutral', icon, children, title }: { tone?: Tone; icon?: IconName; children: ReactNode; title?: string }) {
  return (
    <span className={`chip tone-${tone}`} title={title}>
      {icon && <Icon name={icon} size={13} />}
      {children}
    </span>
  )
}

export function Banner({ tone = 'info', icon, title, children, actions, role, onClose }: { tone?: Tone; icon?: IconName; title?: ReactNode; children?: ReactNode; actions?: ReactNode; role?: 'alert' | 'status'; onClose?: () => void }) {
  const defaultIcon: IconName = tone === 'danger' ? 'x-circle' : tone === 'warn' ? 'alert' : tone === 'ok' ? 'check-circle' : 'info'
  return (
    <div className={`banner tone-${tone}`} role={role ?? (tone === 'danger' ? 'alert' : 'status')}>
      <Icon name={icon ?? defaultIcon} size={18} className="banner-icon" />
      <div className="banner-body">
        {title && <div className="banner-title">{title}</div>}
        {children && <div className="banner-text">{children}</div>}
      </div>
      {actions && <div className="banner-actions">{actions}</div>}
      {onClose && (
        <button type="button" className="banner-close" aria-label="Dismiss" title="Dismiss" onClick={onClose}>
          <Icon name="x" size={14} />
        </button>
      )}
    </div>
  )
}

export function Spinner({ label = 'Loading' }: { label?: string }) {
  return (
    <span className="loading" role="status">
      <Icon name="spinner" /> {label}...
    </span>
  )
}

export function EmptyState({ icon, title, children, actions }: { icon: IconName; title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon name={icon} size={28} />
      </div>
      <h2>{title}</h2>
      {children && <p className="muted">{children}</p>}
      {actions && <div className="row center">{actions}</div>}
    </div>
  )
}

// ------------------------------------------------------------------ form field

/**
 * A small "?" that opens a short explanation next to it. For text that most people only need once, so the form can stay short.
 * It opens on click or Enter, closes with Escape, a click elsewhere, or scrolling.
 */
export function HelpTip({ label = 'More information', children }: { label?: string; children: ReactNode }) {
  const [at, setAt] = useState<{ left: number; top: number } | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  const id = useId()
  useEffect(() => {
    if (!at) return
    const close = () => setAt(null)
    const onDown = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) close()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation()
        close()
      }
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('scroll', close, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('keydown', onKey, true)
      document.removeEventListener('scroll', close, true)
      window.removeEventListener('resize', close)
    }
  }, [at])
  const toggle = (el: HTMLElement) => {
    if (at) return setAt(null)
    const r = el.getBoundingClientRect()
    const width = Math.min(320, window.innerWidth - 16)
    setAt({ left: Math.max(8, Math.min(r.left - 8, window.innerWidth - width - 8)), top: r.bottom + 6 })
  }
  return (
    <span className="help-tip" ref={box}>
      <button type="button" className="help-btn" aria-label={label} aria-expanded={!!at} aria-controls={at ? id : undefined} onClick={(e) => toggle(e.currentTarget)}>
        <Icon name="help" size={14} />
      </button>
      {at && (
        <span id={id} role="note" className="help-pop" style={{ left: at.left, top: at.top }}>
          {children}
        </span>
      )}
    </span>
  )
}

/** A block of a form that can be folded. `open` is only the starting state; the person's choice is kept until the block is replaced. */
export function Fold({ title, summary, open: initial = false, children }: { title: ReactNode; summary?: ReactNode; open?: boolean; children: ReactNode }) {
  const [open, setOpen] = useState(initial)
  return (
    <details className="fold" open={open} onToggle={(e) => setOpen((e.currentTarget as HTMLDetailsElement).open)}>
      <summary>
        <span className="fold-title">{title}</span>
        {summary ? <span className="fold-summary">{summary}</span> : null}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  )
}

export function Field({
  label,
  hint,
  help,
  error,
  children,
  htmlFor
}: {
  label: ReactNode
  hint?: ReactNode
  /** A longer explanation, shown behind a "?" next to the label. */
  help?: ReactNode
  error?: string | null
  children: (ids: { id: string; describedBy: string | undefined }) => ReactNode
  htmlFor?: string
}) {
  const uid = useId()
  const id = htmlFor ?? `f${uid}`
  const hintId = hint || error ? `${id}-d` : undefined
  return (
    <div className="field">
      {help ? (
        <div className="field-label-row">
          <label htmlFor={id} className="field-label">
            {label}
          </label>
          <HelpTip label={`More about ${typeof label === 'string' ? label.toLowerCase() : 'this setting'}`}>{help}</HelpTip>
        </div>
      ) : (
        <label htmlFor={id} className="field-label">
          {label}
        </label>
      )}
      {children({ id, describedBy: hintId })}
      {error ? (
        <div id={hintId} className="field-error" role="alert">
          <Icon name="alert" size={14} /> {error}
        </div>
      ) : hint ? (
        <div id={hintId} className="field-hint">
          {hint}
        </div>
      ) : null}
    </div>
  )
}

// ------------------------------------------------------------------ dialogs

const dialogStack: symbol[] = []

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

export function Dialog({
  title,
  onClose,
  children,
  footer,
  width = 520,
  description
}: {
  title: string
  onClose: () => void
  children: ReactNode
  footer?: ReactNode
  width?: number
  description?: ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  const titleId = useId()
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose

  useLayoutEffect(() => {
    const token = Symbol('dialog')
    dialogStack.push(token)
    const previous = document.activeElement as HTMLElement | null
    const root = ref.current
    const auto = root?.querySelector<HTMLElement>('[data-autofocus]')
    const first = auto ?? root?.querySelector<HTMLElement>(FOCUSABLE)
    first?.focus()

    const onKey = (e: KeyboardEvent) => {
      if (dialogStack[dialogStack.length - 1] !== token) return
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
      } else if (e.key === 'Tab' && root) {
        const items = [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement)
        if (!items.length) return
        const firstEl = items[0]
        const lastEl = items[items.length - 1]
        if (e.shiftKey && document.activeElement === firstEl) {
          e.preventDefault()
          lastEl.focus()
        } else if (!e.shiftKey && document.activeElement === lastEl) {
          e.preventDefault()
          firstEl.focus()
        } else if (!root.contains(document.activeElement)) {
          e.preventDefault()
          firstEl.focus()
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      const i = dialogStack.indexOf(token)
      if (i >= 0) dialogStack.splice(i, 1)
      previous?.focus?.()
    }
  }, [])

  return (
    <div className="overlay" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div ref={ref} className="dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} style={{ maxWidth: width }}>
        <div className="dialog-head">
          <h2 id={titleId}>{title}</h2>
          <IconButton icon="x" label="Close" onClick={onClose} />
        </div>
        {description && <p className="muted dialog-desc">{description}</p>}
        <div className="dialog-body">{children}</div>
        {footer && <div className="dialog-foot">{footer}</div>}
      </div>
    </div>
  )
}

export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  cancelLabel = 'Cancel',
  danger,
  onConfirm,
  onCancel
}: {
  title: string
  children: ReactNode
  confirmLabel: string
  cancelLabel?: string
  danger?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  return (
    <Dialog
      title={title}
      onClose={onCancel}
      width={460}
      footer={
        <>
          <Button onClick={onCancel}>{cancelLabel}</Button>
          <Button variant={danger ? 'danger' : 'primary'} onClick={onConfirm} data-autofocus>
            {confirmLabel}
          </Button>
        </>
      }
    >
      <div className="stack">{children}</div>
    </Dialog>
  )
}

// ------------------------------------------------------------------ toasts

export function Toasts() {
  const [items, setItems] = useState<Notice[]>([])
  useEffect(
    () =>
      subscribeNotices((n) => {
        setItems((cur) => [...cur.slice(-3), n])
        window.setTimeout(() => setItems((cur) => cur.filter((x) => x.id !== n.id)), n.tone === 'error' ? 8000 : 4500)
      }),
    []
  )
  return (
    <div className="toasts" aria-live="polite">
      {items.map((n) => (
        <div key={n.id} className={`toast tone-${n.tone === 'error' ? 'danger' : n.tone === 'ok' ? 'ok' : 'info'}`}>
          <Icon name={n.tone === 'error' ? 'x-circle' : n.tone === 'ok' ? 'check-circle' : 'info'} />
          <span>{n.text}</span>
          <IconButton icon="x" label="Dismiss" onClick={() => setItems((cur) => cur.filter((x) => x.id !== n.id))} />
        </div>
      ))}
    </div>
  )
}

// ------------------------------------------------------------------ hooks

/** Runs an async function with busy and error state. Errors are returned as text, never thrown. */
export function useAction() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = useCallback(async <T,>(fn: () => Promise<T>, onError?: (message: string) => void): Promise<T | undefined> => {
    setBusy(true)
    setError(null)
    try {
      return await fn()
    } catch (e) {
      const message = errorText(e)
      setError(message)
      onError?.(message)
      return undefined
    } finally {
      setBusy(false)
    }
  }, [])
  return { busy, error, setError, run }
}
