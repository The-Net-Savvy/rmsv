import type { ReactNode } from 'react'
import { Eye } from 'lucide-react'

/** Stage 18.3: tells a staff member why a page's controls are switched off for their role. */
export function ViewOnlyNote({ children }: { children: ReactNode }) {
  return (
    <p role="note" className="flex items-start gap-2 rounded-2xl bg-primary-soft px-4 py-3 text-sm text-strong">
      <Eye className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
      <span>{children}</span>
    </p>
  )
}
