import { LoaderCircle } from 'lucide-react'
import { cn } from '../../lib/utils'

/** Spinning loader. Pass `label` to show text beside it and announce it to screen readers. */
export function LoadingSpinner({ className, label, center }: { className?: string; label?: string; center?: boolean }) {
  const spinner = (
    <span role="status" aria-live="polite" className={cn('inline-flex items-center gap-2 text-sm text-muted', center && 'w-full justify-center py-10')}>
      <LoaderCircle aria-hidden className={cn('size-5 animate-spin text-primary', className)} />
      {label ? <span>{label}</span> : <span className="sr-only">Loading</span>}
    </span>
  )
  return spinner
}
