/**
 * Demo-mode reviews (Stage 12), kept in localStorage like the rest of the demo backend.
 * The same rules as Postgres (`20261207120000_reviews_moderation.sql`): one review per stay, new and
 * edited reviews wait as pending, and only approved ones count on the public site.
 */
import { NO_RATINGS, type RatingCounts, type Review, type ReviewStatus } from './types'

export interface DemoReview {
  id: string
  hotelId: string
  /** null for the seeded reviews and for accounts that were deleted. */
  userId: string | null
  author: string
  stayReference: string
  bookingReference: string
  checkIn: string
  checkOut: string
  /** The room type of the stay (as reviews.room_type_id); absent on the seeded reviews. */
  roomType?: { id: string; name: string } | null
  rating: number
  title: string
  body: string
  status: ReviewStatus
  moderationNote: string | null
  moderatedAt: string | null
  moderatedBy: string | null
  createdAt: string
  updatedAt: string
}

const KEY = 'roomsville:demo-reviews'

const SEED: Record<string, Pick<Review, 'rating' | 'title' | 'body' | 'createdAt' | 'author'>[]> = {
  'h-valletta': [
    { rating: 5, title: 'Harbour views all day', body: 'Quiet rooms, a breakfast worth waking up for and the old town on the doorstep.', createdAt: '2026-10-02T09:00:00Z', author: 'Amara O.' },
    { rating: 4, title: 'Lovely, a little steep', body: 'The stairs are part of the charm. Staff carried our bags without being asked.', createdAt: '2026-09-14T09:00:00Z', author: 'Luca B.' },
  ],
  'h-oia': [
    { rating: 5, title: 'The sunset is not oversold', body: 'Our cave suite was cool even in August. Book the boat trip.', createdAt: '2026-08-21T09:00:00Z', author: 'Sofia M.' },
  ],
  'h-lagoon': [
    { rating: 5, title: 'Fish from the bedroom floor', body: 'The glass panel never got old. Seaplane transfer was smooth.', createdAt: '2026-07-30T09:00:00Z', author: 'Kenji W.' },
    { rating: 5, title: 'Worth every penny', body: 'Quiet, private and the spa credit went a long way.', createdAt: '2026-06-11T09:00:00Z', author: 'Elena P.' },
  ],
  'h-sliema': [
    { rating: 4, title: 'Easy base for Malta', body: 'Good parking and the ferry to Valletta is a short walk.', createdAt: '2026-05-03T09:00:00Z', author: 'Noah F.' },
  ],
}

function seeded(): DemoReview[] {
  return Object.entries(SEED).flatMap(([hotelId, list]) => list.map((r, i) => ({
    ...r, id: `${hotelId}-review-${i}`, hotelId, userId: null, stayReference: '', bookingReference: '', checkIn: '', checkOut: '',
    status: 'approved' as const, moderationNote: null, moderatedAt: r.createdAt, moderatedBy: null, updatedAt: r.createdAt,
  })))
}

export function readDemoReviews(): DemoReview[] {
  try {
    const raw = localStorage.getItem(KEY)
    return raw ? (JSON.parse(raw) as DemoReview[]) : seeded()
  } catch { return seeded() }
}

export function writeDemoReviews(list: DemoReview[]) {
  try { localStorage.setItem(KEY, JSON.stringify(list)) } catch { /* storage full or blocked */ }
}

/** "Amara Okafor" → "Amara O." (the public sees first name and initial only), as on the server. */
export function shortName(full: string | null | undefined) {
  const [first, ...rest] = (full ?? '').trim().split(/\s+/)
  if (!first) return 'Guest'
  const last = rest.at(-1)
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first
}

/** What the public sees: approved reviews of a hotel, newest first. */
export function approvedDemoReviews(hotelId: string, limit = 10): Review[] {
  return readDemoReviews().filter((r) => r.hotelId === hotelId && r.status === 'approved')
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit)
    .map(({ id, rating, title, body, createdAt, author, roomType }) => ({ id, rating, title, body, createdAt, author, roomType: roomType ?? null }))
}

/** Each room type's average of approved reviews, as the public hotel read gives it. */
export function demoRoomRatings(all = readDemoReviews()) {
  const sums = new Map<string, { sum: number; n: number }>()
  for (const r of all) {
    if (r.status !== 'approved' || !r.roomType) continue
    const s = sums.get(r.roomType.id) ?? { sum: 0, n: 0 }
    s.sum += r.rating; s.n++
    sums.set(r.roomType.id, s)
  }
  return (id: string) => {
    const s = sums.get(id)
    return s ? { rating: Math.round((s.sum / s.n) * 10) / 10, reviewCount: s.n } : { rating: null, reviewCount: 0 }
  }
}

/** hotels_full's summary: average of approved reviews (1 decimal), their count and the count per star. */
export function demoRatingSummary(hotelId: string, all = readDemoReviews()) {
  const approved = all.filter((r) => r.hotelId === hotelId && r.status === 'approved')
  const ratingCounts: RatingCounts = { ...NO_RATINGS }
  for (const r of approved) ratingCounts[String(r.rating) as keyof RatingCounts]++
  return {
    rating: approved.length ? Math.round((approved.reduce((s, r) => s + r.rating, 0) / approved.length) * 10) / 10 : null,
    reviewCount: approved.length,
    ratingCounts,
  }
}
