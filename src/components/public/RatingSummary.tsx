import { StarRating } from '../shared/StarRating'
import { NO_RATINGS, type RatingCounts } from '../../lib/types'

/** Average of approved reviews, how many, and a bar per star (from hotels_full.rating_counts). */
export function RatingSummary({ rating, reviewCount, ratingCounts }: { rating: number | null; reviewCount: number; ratingCounts?: RatingCounts }) {
  if (rating == null || reviewCount === 0) return null
  const counts = ratingCounts ?? NO_RATINGS
  return (
    <div className="grid gap-5 rounded-[24px] bg-surface p-5 shadow-card sm:grid-cols-[auto_minmax(0,1fr)] sm:items-center sm:gap-8">
      <div className="text-center sm:px-4">
        <p className="text-5xl font-bold tracking-tight text-strong">{Number(rating).toFixed(1)}</p>
        <StarRating value={Number(rating)} showValue={false} size="md" label="Average rating" className="mt-1 justify-center" />
        <p className="mt-1 text-sm text-muted">{reviewCount} review{reviewCount === 1 ? '' : 's'}</p>
      </div>
      <ul className="space-y-1.5" aria-label="Reviews by rating">
        {([5, 4, 3, 2, 1] as const).map((star) => {
          const n = Number(counts[String(star) as keyof RatingCounts] ?? 0)
          const pct = reviewCount ? Math.round((n / reviewCount) * 100) : 0
          return (
            <li key={star} className="flex items-center gap-3 text-sm">
              <span className="w-12 shrink-0 text-muted">{star} star{star === 1 ? '' : 's'}</span>
              <span className="h-2 flex-1 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                <span className="block h-full rounded-full bg-warning" style={{ width: `${pct}%` }} />
              </span>
              <span className="w-8 shrink-0 text-right tabular-nums text-muted" aria-label={`${n} review${n === 1 ? '' : 's'} with ${star} star${star === 1 ? '' : 's'}`}>{n}</span>
            </li>
          )
        })}
      </ul>
    </div>
  )
}
