import { memo, useLayoutEffect, useRef, useState } from 'react'
import type { Repo } from '@shared/types'
import { displayRepoPath } from '@shared/repos'
import { clockTime } from '../lib/format'
import { describeCheck, type StreamItem } from '../lib/runView'
import { Markdown } from './Markdown'
import { Button, Icon } from './ui'

const PAGE = 400

interface Props {
  items: StreamItem[]
  repos: Repo[]
  /** Names for loop events. */
  nodeNames: Record<string, string>
  emptyText: string
  onReveal: (path: string) => void
}

/** The live stream. It follows new items, unless the user scrolled up to read. */
export function Stream({ items, repos, nodeNames, emptyText, onReveal }: Props) {
  const ref = useRef<HTMLDivElement>(null)
  const [stick, setStick] = useState(true)
  const [limit, setLimit] = useState(PAGE)
  const seenCount = useRef(0)
  const [unseen, setUnseen] = useState(0)

  const hidden = Math.max(0, items.length - limit)
  const shown = hidden ? items.slice(hidden) : items

  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (stick) {
      el.scrollTop = el.scrollHeight
      seenCount.current = items.length
      setUnseen(0)
    } else {
      setUnseen(Math.max(0, items.length - seenCount.current))
    }
  }, [items, stick])

  const onScroll = () => {
    const el = ref.current
    if (!el) return
    setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 48)
  }

  const jump = () => {
    const el = ref.current
    if (el) el.scrollTop = el.scrollHeight
    setStick(true)
  }

  return (
    <div className="stream-wrap">
      <div className="stream" ref={ref} onScroll={onScroll} role="log" aria-label="Live activity" tabIndex={0}>
        {items.length === 0 && <p className="muted pad">{emptyText}</p>}
        {hidden > 0 && (
          <div className="stream-more">
            <Button small onClick={() => setLimit((l) => l + PAGE)}>
              Show {Math.min(PAGE, hidden)} earlier events ({hidden} hidden)
            </Button>
          </div>
        )}
        {shown.map((it) => (
          <StreamRow key={it.key} item={it} repos={repos} nodeNames={nodeNames} onReveal={onReveal} />
        ))}
      </div>
      {!stick && (
        <button type="button" className="jump" onClick={jump}>
          <Icon name="arrow-down" size={14} /> {unseen > 0 ? `${unseen} new` : 'Jump to latest'}
        </button>
      )}
    </div>
  )
}

const StreamRow = memo(function StreamRow({ item, repos, nodeNames, onReveal }: { item: StreamItem; repos: Repo[]; nodeNames: Record<string, string>; onReveal: (p: string) => void }) {
  const time = <span className="ev-time">{clockTime(item.ts)}</span>
  switch (item.kind) {
    case 'text':
      return (
        <div className="ev ev-text">
          {time}
          <div className="ev-body">
            <Markdown source={item.text} />
          </div>
        </div>
      )
    case 'reasoning':
      return (
        <div className="ev ev-reasoning">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="bulb" size={13} /> Thinking
            </span>
            <span className="ev-reasoning-text">{item.text}</span>
          </div>
        </div>
      )
    case 'tool':
      return (
        <div className="ev ev-tool">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="terminal" size={13} /> {item.name}
            </span>
            <span className="mono ev-summary">{item.summary}</span>
            {item.result ? (
              <span className={`ev-result ${item.result.ok ? 'ok' : 'bad'}`}>
                <Icon name={item.result.ok ? 'check' : 'x'} size={13} />
                <span className="sr-only">{item.result.ok ? 'Succeeded: ' : 'Failed: '}</span>
                {item.result.summary}
              </span>
            ) : (
              <span className="ev-result running">
                <Icon name="spinner" size={13} /> running
              </span>
            )}
          </div>
        </div>
      )
    case 'file':
      return (
        <div className="ev ev-file">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="file" size={13} /> Wrote
            </span>
            <button type="button" className="link-btn mono" onClick={() => onReveal(item.path)} title="Show in Finder">
              {displayRepoPath(repos, item.path)}
            </button>
          </div>
        </div>
      )
    case 'notice':
      return (
        <div className="ev ev-notice">
          {time}
          <div className="ev-body">
            <Icon name="info" size={14} /> {item.text}
          </div>
        </div>
      )
    case 'run':
      return (
        <div className="ev ev-run">
          {time}
          <div className="ev-body">{item.text}</div>
        </div>
      )
    case 'gate':
      return (
        <div className="ev ev-gate">
          {time}
          <div className="ev-body">
            <Icon name="flag" size={14} /> {item.text}
          </div>
        </div>
      )
    case 'loop':
      return (
        <div className="ev ev-loop">
          {time}
          <div className="ev-body">
            <Icon name="loop" size={14} /> Checks failed. Going back from "{nodeNames[item.from] ?? item.from}" to "{nodeNames[item.to] ?? item.to}" (loop {item.iteration} of {item.max}).
          </div>
        </div>
      )
    case 'question':
      return (
        <div className="ev ev-ask">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="help" size={13} /> Question
            </span>
            {item.questions.map((q) => (
              <div key={q.key} className="ask-line">
                <div>{q.question}</div>
                <div className={item.answers ? 'ask-answer' : 'muted'}>{item.answers ? `Your answer: ${item.answers[q.key] ?? ''}` : 'Waiting for your answer'}</div>
              </div>
            ))}
          </div>
        </div>
      )
    case 'permission':
      return (
        <div className="ev ev-ask">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="shield" size={13} /> Permission
            </span>
            <div className="mono">{item.request.summary}</div>
            <div className={item.allowed === undefined ? 'muted' : 'ask-answer'}>{item.allowed === undefined ? 'Waiting for your decision' : item.allowed ? 'You allowed it' : 'You denied it'}</div>
          </div>
        </div>
      )
    case 'check':
      return (
        <div className="ev ev-check">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="check-circle" size={13} /> Checks
            </span>
            <ul className="check-results">
              {item.results.map((r, i) => (
                <li key={i} className={r.passed ? 'ok' : 'bad'}>
                  <Icon name={r.passed ? 'check' : 'x'} size={13} />
                  <span>
                    <span className="sr-only">{r.passed ? 'Passed: ' : 'Failed: '}</span>
                    {describeCheck(r)}. {r.message}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        </div>
      )
    case 'error':
      return (
        <div className="ev ev-error">
          {time}
          <div className="ev-body">
            <span className="ev-label">
              <Icon name="x-circle" size={13} /> Error
            </span>
            <strong>{item.error.title}</strong> {item.error.reason}
          </div>
        </div>
      )
  }
})
