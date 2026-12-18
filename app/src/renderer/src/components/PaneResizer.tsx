import { useEffect, useRef, type CSSProperties, type KeyboardEvent } from 'react'
import { KEY_STEP, type PaneSpec } from '../lib/panes'

interface Props {
  /** Accessible name, for example "Sidebar width". */
  label: string
  spec: PaneSpec
  width: number
  /** Which way the pane grows when the divider moves: the sidebar grows to the right, a pane on the right grows to the left. */
  grows: 'right' | 'left'
  /** The pane width that goes with a pointer position (page x). */
  fromPointer: (clientX: number) => number
  onResize: (px: number, remember: boolean) => void
  className?: string
  style?: CSSProperties
}

/** A draggable divider between two panes. The arrow keys move it, Home and End jump to the limits, a double click restores the default. */
export function PaneResizer({ label, spec, width, grows, fromPointer, onResize, className = '', style }: Props) {
  // While dragging, the window follows the pointer. That keeps the drag going even when the divider is redrawn under the pointer.
  const latest = useRef({ fromPointer, onResize })
  latest.current = { fromPointer, onResize }
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])
  const begin = (pointerId: number, target: HTMLDivElement) => {
    stop.current?.()
    document.body.classList.add('resizing')
    try {
      target.setPointerCapture(pointerId)
    } catch {
      /* the window listeners below are enough */
    }
    const move = (e: globalThis.PointerEvent) => latest.current.onResize(latest.current.fromPointer(e.clientX), false)
    const end = (e: globalThis.PointerEvent) => {
      finish()
      latest.current.onResize(latest.current.fromPointer(e.clientX), true)
    }
    const finish = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', end)
      window.removeEventListener('pointercancel', end)
      document.body.classList.remove('resizing')
      stop.current = null
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', end)
    window.addEventListener('pointercancel', end)
    stop.current = finish
  }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? KEY_STEP * 3 : KEY_STEP
    const sign = grows === 'right' ? 1 : -1
    const next = e.key === 'ArrowRight' ? width + sign * step : e.key === 'ArrowLeft' ? width - sign * step : e.key === 'Home' ? spec.min : e.key === 'End' ? spec.max : null
    if (next === null) return
    e.preventDefault()
    onResize(next, true)
  }
  return (
    <div
      className={`pane-resizer ${className}`}
      style={style}
      role="separator"
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={spec.min}
      aria-valuemax={spec.max}
      aria-valuenow={width}
      tabIndex={0}
      title="Drag to resize. Double-click to reset."
      onPointerDown={(e) => begin(e.pointerId, e.currentTarget)}
      onKeyDown={key}
      onDoubleClick={() => onResize(spec.default, true)}
    />
  )
}
