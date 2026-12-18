import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { createPortal } from 'react-dom'
import type { AskMessage, AskThread } from '@shared/types'
import { errorText, timeWithAgo } from '../lib/format'
import { isAnswering, quoteOf, redoText, suggestions, threadTitle } from '../lib/ask'
import { notify } from '../lib/notify'
import type { AskApi } from '../useAsk'
import { Markdown } from './Markdown'
import { Banner, Button, ConfirmDialog, Icon, IconButton, Spinner } from './ui'

const NEW = 'new'

/** What the panel shows: open or not, which conversation (or a new question), and the passage a new question is about. */
export function useAskUi() {
  const [open, setOpen] = useState(false)
  const [current, setCurrent] = useState<string>(NEW)
  const [draftQuote, setDraftQuote] = useState('')
  /** Counts up whenever the box should take the focus, for example after a passage was selected. */
  const [focusTick, setFocusTick] = useState(0)
  return {
    open,
    current,
    draftQuote,
    focusTick,
    setCurrent,
    setDraftQuote,
    close: () => setOpen(false),
    toggle: () => setOpen((o) => !o),
    /** Opens the panel on a new question, about the passage when there is one. */
    ask: (quote?: string) => {
      setOpen(true)
      setCurrent(NEW)
      setDraftQuote(quote ? quoteOf(quote) : '')
      setFocusTick((n) => n + 1)
    }
  }
}
export type AskUi = ReturnType<typeof useAskUi>

/** The side panel next to the output: conversations about this attempt, and the box to ask in. */
export function AskPanel({
  attemptN,
  ask,
  ui,
  onUseInRedo
}: {
  attemptN: number
  ask: AskApi
  ui: AskUi
  /** Puts text into the feedback of a redo. Missing when the step cannot be redone now. */
  onUseInRedo?: (text: string) => void
}) {
  const thread = ui.current === NEW ? undefined : ask.threads.find((t) => t.id === ui.current)
  // A conversation that was deleted (or never existed) falls back to a new question.
  useEffect(() => {
    if (ui.current !== NEW && !thread) ui.setCurrent(NEW)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, ui.current])

  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const box = useRef<HTMLTextAreaElement>(null)
  const answering = isAnswering(thread)

  useEffect(() => {
    if (ui.focusTick) box.current?.focus()
  }, [ui.focusTick])
  // Another conversation, another draft.
  useEffect(() => {
    setText('')
    setError(null)
  }, [ui.current])

  const quote = thread ? thread.quote : ui.draftQuote
  const submit = async () => {
    const question = text.trim()
    if (!question || sending || answering) return
    setSending(true)
    setError(null)
    try {
      const t = await ask.send({ threadId: thread?.id, question, quote: thread ? undefined : ui.draftQuote || undefined })
      setText('')
      if (!thread) {
        ui.setCurrent(t.id)
        ui.setDraftQuote('')
      }
    } catch (e) {
      setError(errorText(e))
    } finally {
      setSending(false)
    }
  }
  const onKey = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault()
      void submit()
    } else if (e.key === 'Escape' && !answering) {
      ui.close()
    }
  }

  return (
    <aside className="ask-panel" aria-label={`Questions about the output of attempt ${attemptN}`}>
      <div className="ask-head">
        <div className="ask-title">
          <Icon name="message" size={15} />
          <span>Ask about attempt {attemptN}</span>
        </div>
        <IconButton icon="x" label="Close the questions panel" onClick={ui.close} />
      </div>

      <div className="ask-pick">
        <select className="select" aria-label="Conversation" value={thread ? thread.id : NEW} onChange={(e) => ui.setCurrent(e.target.value)}>
          <option value={NEW}>New question</option>
          {ask.threads.map((t, i) => (
            <option key={t.id} value={t.id}>
              {i + 1}. {threadTitle(t)}
            </option>
          ))}
        </select>
        {thread && <IconButton icon="trash" label="Delete this conversation" onClick={() => setConfirmDelete(true)} />}
      </div>

      <Conversation thread={thread} onUseInRedo={onUseInRedo} />

      {!thread && (
        <div className="ask-new">
          {ui.draftQuote && <QuoteBlock text={ui.draftQuote} onRemove={() => ui.setDraftQuote('')} />}
          <p className="small muted">
            {ui.draftQuote
              ? 'Ask about the selected passage. The agent only answers; it does not change anything.'
              : 'Select a passage in the output and press Ask, or type a question about the whole output. The agent only answers; it does not change anything.'}
          </p>
          <div className="ask-suggest">
            {suggestions(!!ui.draftQuote).map((s) => (
              <button key={s} type="button" className="chip-btn" onClick={() => { setText(s); box.current?.focus() }}>
                {s}
              </button>
            ))}
          </div>
        </div>
      )}

      {error && (
        <div className="ask-error">
          <Banner tone="danger" title="The question was not sent" onClose={() => setError(null)}>
            {error}
          </Banner>
        </div>
      )}
      <div className="ask-compose">
        <label className="sr-only" htmlFor="ask-box">
          Your question
        </label>
        <textarea
          id="ask-box"
          ref={box}
          className="textarea"
          rows={3}
          value={text}
          placeholder={thread ? 'Ask a follow-up…' : 'Ask a question…'}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKey}
        />
        <div className="ask-compose-row">
          <span className="small muted">Enter to send, Shift+Enter for a new line</span>
          {answering ? (
            <Button icon="stop" variant="danger" onClick={() => thread && void ask.stop(thread.id)}>
              Stop
            </Button>
          ) : (
            <Button icon="send" variant="primary" busy={sending} disabled={!text.trim()} onClick={() => void submit()}>
              Ask
            </Button>
          )}
        </div>
      </div>

      {confirmDelete && thread && (
        <ConfirmDialog
          title="Delete this conversation?"
          confirmLabel="Delete"
          danger
          onCancel={() => setConfirmDelete(false)}
          onConfirm={() => {
            setConfirmDelete(false)
            void ask.remove(thread.id).catch((e) => notify(errorText(e), 'error'))
            ui.setCurrent(NEW)
          }}
        >
          <p>The questions and answers of "{threadTitle(thread, 60)}" are removed from this attempt.</p>
        </ConfirmDialog>
      )}
    </aside>
  )
}

function QuoteBlock({ text, onRemove }: { text: string; onRemove?: () => void }) {
  const [full, setFull] = useState(false)
  const long = text.length > 160 || text.includes('\n')
  return (
    <blockquote className="ask-quote">
      <span className={full ? '' : 'ask-quote-text'}>{text}</span>
      <span className="ask-quote-actions">
        {long && (
          <button type="button" className="link-btn" onClick={() => setFull((f) => !f)}>
            {full ? 'Less' : 'More'}
          </button>
        )}
        {onRemove && <IconButton icon="x" label="Remove the selected passage" onClick={onRemove} />}
      </span>
    </blockquote>
  )
}

function Conversation({ thread, onUseInRedo }: { thread: AskThread | undefined; onUseInRedo?: (text: string) => void }) {
  const scroller = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const lastText = thread?.messages[thread.messages.length - 1]?.text
  // Follow the answer while it is written, unless the person scrolled up to read.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [thread?.id, thread?.messages.length, lastText])
  useEffect(() => {
    stick.current = true
  }, [thread?.id])
  const onScroll = useCallback(() => {
    const el = scroller.current
    if (el) stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40
  }, [])

  if (!thread) return <div className="ask-body ask-body-empty" />
  return (
    <div className="ask-body" ref={scroller} onScroll={onScroll} aria-live="polite">
      {thread.outputChanged && (
        <p className="small muted ask-note">
          <Icon name="info" size={13} /> The output was changed after this conversation started. The answers are about the earlier text.
        </p>
      )}
      {thread.quote && <QuoteBlock text={thread.quote} />}
      {thread.messages.map((m, i) => (
        <Message key={m.id} message={m} question={m.role === 'assistant' ? thread.messages[i - 1]?.text : undefined} onUseInRedo={onUseInRedo} />
      ))}
    </div>
  )
}

function Message({ message: m, question, onUseInRedo }: { message: AskMessage; question?: string; onUseInRedo?: (text: string) => void }) {
  if (m.role === 'user') {
    return (
      <div className="ask-msg user">
        <div className="ask-bubble">{m.text}</div>
      </div>
    )
  }
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(m.text)
      notify('Copied the answer.', 'ok')
    } catch {
      notify('The answer could not be copied.', 'error')
    }
  }
  return (
    <div className="ask-msg assistant" data-status={m.status}>
      {m.text ? <Markdown source={m.text} /> : null}
      {m.status === 'streaming' && (
        <div className="ask-live small muted" role="status">
          <Spinner label={m.activity ? 'Working' : m.text ? 'Writing' : 'Starting the agent'} />
          {m.activity && <span className="ask-activity mono">{m.activity}</span>}
        </div>
      )}
      {m.status === 'stopped' && <p className="small muted ask-stopped">Stopped{m.text ? '. This is what was written.' : ' before an answer was written.'}</p>}
      {m.status === 'error' && (
        <Banner tone="danger" title="No answer">
          {m.error ?? 'The agent reported a failure.'}
        </Banner>
      )}
      {m.changedFiles && m.changedFiles.length > 0 && (
        <Banner tone="warn" title="Files changed while this was answered">
          A question should not change anything, but these files changed in the repos: <span className="mono">{m.changedFiles.slice(0, 8).join(', ')}</span>
          {m.changedFiles.length > 8 ? ` and ${m.changedFiles.length - 8} more` : ''}. Check them with git.
        </Banner>
      )}
      {(m.status === 'done' || (m.status === 'stopped' && m.text)) && m.text && (
        <div className="ask-actions">
          <Button small variant="ghost" icon="copy" onClick={() => void copy()}>
            Copy
          </Button>
          {onUseInRedo && (
            <Button small variant="ghost" icon="refresh" onClick={() => onUseInRedo(redoText(question ?? '', m.text))} title="Open Redo with feedback and add this answer to the feedback">
              Add to redo feedback
            </Button>
          )}
          <span className="small muted ask-time">{timeWithAgo(m.at)}</span>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------ selecting a passage

interface Picked {
  quote: string
  x: number
  y: number
}

/**
 * Watches the text selection. When a passage inside an element marked `data-askable` is selected, returns it and
 * where to put a button (below the end of the selection). Selecting nothing, or scrolling, hides it.
 */
export function useSelectedPassage(enabled: boolean): [Picked | null, () => void] {
  const [picked, setPicked] = useState<Picked | null>(null)
  const clear = useCallback(() => setPicked(null), [])
  useEffect(() => {
    if (!enabled) {
      setPicked(null)
      return
    }
    const read = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed || sel.rangeCount === 0) return setPicked(null)
      const range = sel.getRangeAt(0)
      const node = range.commonAncestorContainer
      const el = node.nodeType === Node.ELEMENT_NODE ? (node as Element) : node.parentElement
      if (!el?.closest('[data-askable]')) return setPicked(null)
      const quote = quoteOf(sel.toString())
      if (!quote) return setPicked(null)
      const rects = range.getClientRects()
      const rect = rects.length ? rects[rects.length - 1] : range.getBoundingClientRect()
      if (!rect || (rect.width === 0 && rect.height === 0)) return setPicked(null)
      setPicked({ quote, x: rect.right, y: rect.bottom })
    }
    // After the mouse button or a key is released the selection is complete.
    const later = () => window.setTimeout(read, 0)
    const hide = () => setPicked(null)
    const onChange = () => {
      const sel = window.getSelection()
      if (!sel || sel.isCollapsed) setPicked(null)
    }
    document.addEventListener('mouseup', later)
    document.addEventListener('keyup', later)
    document.addEventListener('selectionchange', onChange)
    document.addEventListener('scroll', hide, true)
    window.addEventListener('resize', hide)
    return () => {
      document.removeEventListener('mouseup', later)
      document.removeEventListener('keyup', later)
      document.removeEventListener('selectionchange', onChange)
      document.removeEventListener('scroll', hide, true)
      window.removeEventListener('resize', hide)
    }
  }, [enabled])
  return [picked, clear]
}

/** The small "Ask" button that appears next to a selected passage. */
export function AskSelectionButton({ picked, onAsk }: { picked: Picked | null; onAsk: (quote: string) => void }) {
  if (!picked) return null
  const W = 64
  const left = Math.max(8, Math.min(picked.x - W / 2, window.innerWidth - W - 8))
  const top = Math.min(picked.y + 6, window.innerHeight - 40)
  return createPortal(
    <button
      type="button"
      className="ask-selection-btn"
      style={{ left, top }}
      aria-label="Ask about the selected text"
      title="Ask about the selected text"
      // Pressing the button must not clear the selection before it is read.
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        const quote = picked.quote
        window.getSelection()?.removeAllRanges()
        onAsk(quote)
      }}
    >
      <Icon name="message" size={14} /> Ask
    </button>,
    document.body
  )
}
