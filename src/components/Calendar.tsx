import { ChevronLeft, ChevronRight } from 'lucide-react'
import { addDays, cn, toISO, todayISO } from '../lib/utils'

interface Props {
  month: Date
  onMonthChange?: (d: Date) => void
  start?: string
  end?: string
  onSelect?: (iso: string) => void
  isDisabled?: (iso: string) => boolean
  disablePast?: boolean
  compact?: boolean
  className?: string
}

const WEEKDAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

/** Month calendar with a range highlight, styled after the “Schedule” card. */
export function Calendar({ month, onMonthChange, start, end, onSelect, isDisabled, disablePast = true, compact, className }: Props) {
  const first = new Date(month.getFullYear(), month.getMonth(), 1)
  const gridStart = addDays(first, -first.getDay())
  const days = Array.from({ length: 42 }, (_, i) => addDays(gridStart, i))
  // trim trailing week if it's entirely next month
  const visible = days[35]!.getMonth() !== month.getMonth() ? days.slice(0, 35) : days
  const today = todayISO()

  const shift = (n: number) => onMonthChange?.(new Date(month.getFullYear(), month.getMonth() + n, 1))

  return (
    <div className={cn('rounded-3xl border border-slate-200/80 bg-surface', compact ? 'p-3 text-xs' : 'p-4 sm:p-5', className)}>
      <div className="mb-4 flex items-center justify-between">
        <button type="button" onClick={() => shift(-1)} aria-label="Previous month"
          className="grid size-7 place-items-center rounded-full border border-slate-300 text-slate-400 transition hover:border-brand-400 hover:text-brand-500">
          <ChevronLeft className="size-4" />
        </button>
        <span className={cn('font-medium text-slate-700', compact ? 'text-sm' : 'text-[15px]')}>
          {month.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}
        </span>
        <button type="button" onClick={() => shift(1)} aria-label="Next month"
          className="grid size-7 place-items-center rounded-full border border-slate-300 text-slate-400 transition hover:border-brand-400 hover:text-brand-500">
          <ChevronRight className="size-4" />
        </button>
      </div>
      <div className={cn('grid grid-cols-7 gap-y-1.5 text-center', compact ? 'text-xs' : 'text-sm')}>
        {WEEKDAYS.map((d, i) => (
          <span key={i} className="pb-2 text-xs font-medium text-slate-400">{d}</span>
        ))}
        {visible.map((d) => {
          const iso = toISO(d)
          const outside = d.getMonth() !== month.getMonth()
          const past = disablePast && iso < today
          const blocked = isDisabled?.(iso) ?? false
          const disabled = outside || past || blocked
          const isStart = iso === start
          const isEnd = iso === end
          const inRange = start && end && iso > start && iso < end
          const edge = isStart || isEnd
          return (
            <div
              key={iso}
              className={cn(
                'flex items-center justify-center', compact ? 'h-8' : 'h-10',
                (inRange || (edge && start && end)) && 'bg-brand-50',
                isStart && end && 'rounded-l-full',
                isEnd && 'rounded-r-full',
              )}
            >
              <button
                type="button"
                disabled={disabled || !onSelect}
                onClick={() => onSelect?.(iso)}
                className={cn(
                  'grid place-items-center rounded-full transition', compact ? 'size-7' : 'size-9',
                  outside && 'invisible',
                  edge
                    ? 'bg-brand-500 font-semibold text-white shadow-[0_8px_16px_-8px_var(--color-brand-500)]'
                    : past || blocked ? 'text-slate-300' : 'text-slate-600',
                  !edge && !disabled && onSelect && 'hover:bg-brand-100',
                  blocked && !past && !edge && 'line-through decoration-slate-300',
                  iso === today && !edge && 'ring-1 ring-brand-200',
                )}
              >
                {d.getDate()}
              </button>
            </div>
          )
        })}
      </div>
    </div>
  )
}
