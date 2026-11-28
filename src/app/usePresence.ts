import { useEffect, useState } from 'react'

/**
 * 保留卸载前的退场动画：状态变为关闭后继续挂载指定时长，
 * 让 CSS 有机会播放离场动画，再真正卸载。
 */
export const usePresence = (open: boolean, duration = 240) => {
  const [mounted, setMounted] = useState(open)

  useEffect(() => {
    if (open) {
      setMounted(true)
      return
    }
    if (!mounted) {
      return
    }
    const timer = window.setTimeout(() => setMounted(false), duration)
    return () => window.clearTimeout(timer)
  }, [open, mounted, duration])

  return { mounted, closing: mounted && !open }
}
