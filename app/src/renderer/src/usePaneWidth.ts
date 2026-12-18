import { useCallback, useState } from 'react'
import { clampWidth, parseWidth, type PaneSpec } from './lib/panes'

/** A pane width that is remembered. `set(px, true)` stores it; while dragging use `set(px, false)`. */
export function usePaneWidth(spec: PaneSpec): [number, (px: number, remember: boolean) => void] {
  const [width, setWidth] = useState(() => {
    try {
      return parseWidth(spec, window.localStorage.getItem(spec.key))
    } catch {
      return spec.default
    }
  })
  const set = useCallback(
    (px: number, remember: boolean) => {
      const w = clampWidth(spec, px)
      setWidth(w)
      if (!remember) return
      try {
        window.localStorage.setItem(spec.key, String(w))
      } catch {
        /* the width is simply not remembered */
      }
    },
    [spec]
  )
  return [width, set]
}
