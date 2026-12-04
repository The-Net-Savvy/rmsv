import { useState } from 'react'
import { Star } from 'lucide-react'
import { cn } from '../../lib/utils'

const fmt = (v: number) => v.toFixed(1).replace('.', ',')

/**
 * Read-only when `onChange` is omitted (supports half stars), otherwise a 1–5 picker
 * that works with mouse, touch and keyboard (arrow keys, as a radio group).
 */
export function StarRating({
  value, onChange, size = 'sm', showValue = true, className, label = 'Rating',
}: {
  value: number
  onChange?: (v: number) => void
  size?: 'sm' | 'md' | 'lg'
  showValue?: boolean
  className?: string
  label?: string
}) {
  const [hover, setHover] = useState<number | null>(null)
  const px = size === 'lg' ? 'size-7' : size === 'md' ? 'size-5' : 'size-3.5'
  const shown = hover ?? value

  if (!onChange) {
    return (
      <span className={cn('inline-flex items-center gap-1.5 text-sm text-muted', className)} aria-label={`${label}: ${fmt(value)} out of 5`}>
        <span className="inline-flex" aria-hidden>
          {Array.from({ length: 5 }, (_, i) => {
            const fill = Math.max(0, Math.min(1, value - i)) // 0, 0.5-ish, 1
            return (
              <span key={i} className="relative">
                <Star className={cn(px, 'fill-border text-subtle')} />
                {fill > 0 && (
                  <span className="absolute inset-0 overflow-hidden" style={{ width: `${Math.round(fill * 2) * 50}%` }}>
                    <Star className={cn(px, 'fill-warning text-warning')} />
                  </span>
                )}
              </span>
            )
          })}
        </span>
        {showValue && fmt(value)}
      </span>
    )
  }

  return (
    <span className={cn('inline-flex items-center gap-2', className)}>
      <span role="radiogroup" aria-label={label} className="inline-flex" onMouseLeave={() => setHover(null)}>
        {Array.from({ length: 5 }, (_, i) => {
          const n = i + 1
          return (
            <button
              key={n}
              type="button"
              role="radio"
              aria-checked={value === n}
              aria-label={`${n} star${n > 1 ? 's' : ''}`}
              tabIndex={value === n || (value === 0 && n === 1) ? 0 : -1}
              onMouseEnter={() => setHover(n)}
              onClick={() => onChange(n)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowRight' || e.key === 'ArrowUp') { e.preventDefault(); onChange(Math.min(5, value + 1)) }
                if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') { e.preventDefault(); onChange(Math.max(1, value - 1)) }
              }}
              className="rounded-md p-0.5 outline-none transition focus-visible:ring-2 focus-visible:ring-primary"
            >
              <Star className={cn(px, 'transition', n <= shown ? 'fill-warning text-warning' : 'fill-border text-subtle')} />
            </button>
          )
        })}
      </span>
      {showValue && <span className="text-sm font-medium text-muted">{value ? `${value} / 5` : 'Not rated'}</span>}
    </span>
  )
}
