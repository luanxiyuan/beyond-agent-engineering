import { useCallback, useEffect, useState } from 'react'
import { SIDEBAR_COLLAPSED_KEY, isCollapsed, parseChoice, type CollapsedChoice } from './lib/sidebar'

/** Whether the sidebar is the narrow strip. The person's choice is remembered; without one, a narrow window starts with the strip. */
export function useSidebarCollapsed(): { collapsed: boolean; toggle: () => void } {
  const [choice, setChoice] = useState<CollapsedChoice>(() => {
    try {
      return parseChoice(window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY))
    } catch {
      return null
    }
  })
  const [width, setWidth] = useState(() => window.innerWidth)
  useEffect(() => {
    if (choice !== null) return
    const onResize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', onResize)
    return () => window.removeEventListener('resize', onResize)
  }, [choice])
  const collapsed = isCollapsed(choice, width)
  const toggle = useCallback(() => {
    const next = !isCollapsed(choice, window.innerWidth)
    setChoice(next)
    try {
      window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next))
    } catch {
      /* the choice is simply not remembered */
    }
  }, [choice])
  return { collapsed, toggle }
}
