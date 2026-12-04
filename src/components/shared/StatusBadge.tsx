import type { ReactNode } from 'react'
import { cn } from '../../lib/utils'

export type StatusTone = 'success' | 'warning' | 'danger' | 'info' | 'neutral' | 'accent'

const TONE: Record<StatusTone, string> = {
  success: 'bg-success-soft text-success',
  warning: 'bg-warning-soft text-warning',
  danger: 'bg-danger-soft text-danger',
  info: 'bg-primary-soft text-primary',
  accent: 'bg-accent-soft text-accent',
  neutral: 'bg-surface-3 text-muted',
}

/** Generic status pill. Domain badges (booking status, review state…) map their values to a tone. */
export function ToneBadge({ tone, children, dot = true, className }: { tone: StatusTone; children: ReactNode; dot?: boolean; className?: string }) {
  return (
    <span className={cn('inline-flex items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1 text-xs font-semibold', TONE[tone], className)}>
      {dot && <span aria-hidden className="size-1.5 rounded-full bg-current" />}
      {children}
    </span>
  )
}
