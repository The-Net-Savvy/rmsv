import { useEffect, useRef, type ReactNode } from 'react'
import { cn } from '../../lib/utils'

/** A panel anchored under its trigger. Closes on outside click and Escape. */
export function Popover({ open, onClose, children, className, align = 'left' }: {
  open: boolean
  onClose: () => void
  children: ReactNode
  className?: string
  align?: 'left' | 'right'
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const onDown = (e: MouseEvent) => {
      const anchor = ref.current?.parentElement
      if (anchor && !anchor.contains(e.target as Node)) onClose()
    }
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    document.addEventListener('mousedown', onDown)
    window.addEventListener('keydown', onKey)
    return () => { document.removeEventListener('mousedown', onDown); window.removeEventListener('keydown', onKey) }
  }, [open, onClose])
  if (!open) return null
  return (
    <div ref={ref} role="dialog"
      className={cn('animate-rise absolute top-full z-40 mt-2 rounded-3xl border border-border bg-surface p-4 shadow-soft',
        align === 'right' ? 'right-0' : 'left-0', className)}>
      {children}
    </div>
  )
}
