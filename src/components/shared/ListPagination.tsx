import { useEffect, useState } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import { cn } from '../../lib/utils'

/** Page numbers to show: always first/last, the current page ±1, with gaps as null. */
function pages(current: number, count: number): (number | null)[] {
  const set = new Set([1, count, current - 1, current, current + 1].filter((p) => p >= 1 && p <= count))
  const sorted = [...set].sort((a, b) => a - b)
  const out: (number | null)[] = []
  sorted.forEach((p, i) => {
    if (i && p - sorted[i - 1]! > 1) out.push(null)
    out.push(p)
  })
  return out
}

/** Client-side paging for a list. Resets to page 1 when `resetKey` changes (e.g. a filter). */
export function usePagination<T>(items: T[], pageSize: number, resetKey?: unknown) {
  const [page, setPage] = useState(1)
  useEffect(() => setPage(1), [resetKey])
  const count = Math.max(1, Math.ceil(items.length / pageSize))
  const current = Math.min(page, count)
  return {
    page: current,
    setPage,
    pageItems: items.slice((current - 1) * pageSize, current * pageSize),
    total: items.length,
    pageSize,
  }
}

export function ListPagination({
  page, pageSize, total, onPageChange, className, noun = 'results',
}: {
  page: number
  pageSize: number
  total: number
  onPageChange: (page: number) => void
  className?: string
  noun?: string
}) {
  const count = Math.max(1, Math.ceil(total / pageSize))
  if (total === 0) return null
  const from = (page - 1) * pageSize + 1
  const to = Math.min(total, page * pageSize)
  const btn = 'grid size-9 place-items-center rounded-xl text-sm font-medium transition disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline-2 focus-visible:outline-primary'

  return (
    <nav aria-label="Pagination" className={cn('flex flex-col items-center justify-between gap-3 sm:flex-row', className)}>
      <p className="text-sm text-muted">
        Showing <span className="font-semibold text-strong">{from}–{to}</span> of {total} {noun}
      </p>
      {count > 1 && (
        <div className="flex items-center gap-1">
          <button type="button" className={cn(btn, 'text-muted hover:bg-hover')} disabled={page <= 1} onClick={() => onPageChange(page - 1)} aria-label="Previous page">
            <ChevronLeft className="size-4" />
          </button>
          {pages(page, count).map((p, i) =>
            p === null ? (
              <span key={`gap${i}`} aria-hidden className="w-6 text-center text-subtle">…</span>
            ) : (
              <button
                key={p}
                type="button"
                onClick={() => onPageChange(p)}
                aria-current={p === page ? 'page' : undefined}
                aria-label={`Page ${p}`}
                className={cn(btn, p === page ? 'bg-primary text-white' : 'text-muted hover:bg-hover')}
              >
                {p}
              </button>
            ),
          )}
          <button type="button" className={cn(btn, 'text-muted hover:bg-hover')} disabled={page >= count} onClick={() => onPageChange(page + 1)} aria-label="Next page">
            <ChevronRight className="size-4" />
          </button>
        </div>
      )}
    </nav>
  )
}
