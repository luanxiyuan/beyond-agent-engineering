import { useCallback, useEffect, useRef, useState } from 'react'
import { MAX_MATCHES, findAll, findLabel, stepIndex } from '../lib/find'
import { Icon } from './ui'

const MATCH = 'find-match'
const ACTIVE = 'find-active'

/** The part of the page that is searched: the run (steps, activity, output), or else the whole content area. */
const scopeRoot = (): HTMLElement | null => document.querySelector<HTMLElement>('.run-main') ?? document.getElementById('main')

const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'NOSCRIPT'])

/** A range for every match of `query` in the text of `root`. Hidden text and the find bar itself are left out. */
function collect(root: HTMLElement, query: string): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const el = node.parentElement
      if (!el || SKIP.has(el.tagName) || el.closest('.find-bar')) return NodeFilter.FILTER_REJECT
      if (typeof el.checkVisibility === 'function' && !el.checkVisibility()) return NodeFilter.FILTER_REJECT
      return NodeFilter.FILTER_ACCEPT
    }
  })
  for (let node = walker.nextNode(); node && ranges.length < MAX_MATCHES; node = walker.nextNode()) {
    const text = node.nodeValue ?? ''
    for (const at of findAll(text, query)) {
      const r = document.createRange()
      r.setStart(node, at)
      r.setEnd(node, at + query.length)
      ranges.push(r)
      if (ranges.length >= MAX_MATCHES) break
    }
  }
  return ranges
}

const paint = (ranges: Range[], active: number) => {
  if (!('highlights' in CSS)) return
  CSS.highlights.set(MATCH, new Highlight(...ranges))
  if (ranges[active]) CSS.highlights.set(ACTIVE, new Highlight(ranges[active]))
  else CSS.highlights.delete(ACTIVE)
}

const unpaint = () => {
  if (!('highlights' in CSS)) return
  CSS.highlights.delete(MATCH)
  CSS.highlights.delete(ACTIVE)
}

interface Props {
  onClose: () => void
  /** Changes every time Ctrl/Cmd+F is pressed again: the box is focused and its text selected. */
  focusSignal: number
  /** Text that was selected when the shortcut was pressed. */
  seed?: string
}

export function FindBar({ onClose, focusSignal, seed }: Props) {
  const [query, setQuery] = useState(seed ?? '')
  const [count, setCount] = useState(0)
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const ranges = useRef<Range[]>([])
  const reveal = useRef(false)

  // Pressing the shortcut again (or with new text selected) goes back to the box.
  useEffect(() => {
    if (seed) setQuery(seed)
    input.current?.focus()
    input.current?.select()
  }, [focusSignal, seed])

  const search = useCallback(
    (keepPosition: boolean) => {
      const root = scopeRoot()
      const found = root && query ? collect(root, query) : []
      ranges.current = found
      setCount(found.length)
      setActive((a) => (found.length ? Math.min(keepPosition ? a : 0, found.length - 1) : 0))
      reveal.current = !keepPosition
    },
    [query]
  )

  // A new text starts at the first match.
  useEffect(() => search(false), [search])

  // The page changes while a run goes on (new activity, another step): look again, and stay where we are.
  useEffect(() => {
    const root = document.getElementById('main')
    if (!root || !query) return
    let timer: number | undefined
    const observer = new MutationObserver(() => {
      window.clearTimeout(timer)
      timer = window.setTimeout(() => search(true), 200)
    })
    observer.observe(root, { childList: true, subtree: true, characterData: true })
    return () => {
      window.clearTimeout(timer)
      observer.disconnect()
    }
  }, [query, search])

  useEffect(() => {
    paint(ranges.current, active)
    if (reveal.current && ranges.current[active]) {
      reveal.current = false
      ranges.current[active].startContainer.parentElement?.scrollIntoView({ block: 'center', inline: 'nearest' })
    }
  }, [count, active, query])

  useEffect(() => unpaint, [])

  const step = (direction: 1 | -1) => {
    reveal.current = true
    setActive((a) => stepIndex(a, count, direction))
  }

  return (
    <div className="find-bar" role="search" aria-label="Find on this page">
      <Icon name="search" size={15} />
      <input
        ref={input}
        className="find-input"
        type="text"
        value={query}
        placeholder="Find"
        aria-label="Find on this page"
        autoComplete="off"
        spellCheck={false}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            step(e.shiftKey ? -1 : 1)
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onClose()
          }
        }}
      />
      <span className={`find-count ${query && count === 0 ? 'none' : ''}`} role="status" aria-live="polite">
        {findLabel(query, count, active)}
      </span>
      <button type="button" className="find-btn" aria-label="Previous match" title="Previous match (Shift+Enter)" disabled={count === 0} onClick={() => step(-1)}>
        <Icon name="arrow-up" size={15} />
      </button>
      <button type="button" className="find-btn" aria-label="Next match" title="Next match (Enter)" disabled={count === 0} onClick={() => step(1)}>
        <Icon name="arrow-down" size={15} />
      </button>
      <button type="button" className="find-btn" aria-label="Close find" title="Close (Esc)" onClick={onClose}>
        <Icon name="x" size={15} />
      </button>
    </div>
  )
}
