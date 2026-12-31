/**
 * Reviews and moderation (Stage 12). Guests review stays they have checked out of, once per stay; new
 * and edited reviews wait until staff of that hotel approve them; only approved reviews reach the public
 * site and the hotel's rating. Same pattern as api.ts: the Edge Function (RLS and triggers enforce all of
 * this in Postgres), or demo mode over localStorage with the same rules.
 */
import { queryOptions } from '@tanstack/react-query'
import { latency, staffToken } from './api'
import { customerAuth, staffAuth } from './auth'
import { demoCatalog } from './content-api'
import { demoNotifyGuest, demoNotifyStaff } from './demo-notifications'
import { readDemoReviews, shortName, writeDemoReviews, type DemoReview } from './demo-reviews'
import { demoMyBookings } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import type { MyReview, ReviewDraft, ReviewStatus, ReviewStatusFilter, RoomTypeRating, StaffReview, StaffReviews } from './types'

export const TITLE_MAX = 120
export const BODY_MAX = 2000
export const NOTE_MAX = 300

export interface ReviewsApi {
  /** The signed-in guest's reviews, any status. */
  mine(): Promise<MyReview[]>
  /** Review a checked-out stay (any of its booking references). Starts pending. */
  create(bookingReference: string, draft: ReviewDraft): Promise<MyReview>
  /** Change the rating or words: back to pending until approved again. */
  update(id: string, draft: Partial<ReviewDraft>): Promise<MyReview>
  remove(id: string): Promise<void>
  /** Staff: reviews of the hotels they manage. */
  staffList(filter: { status: ReviewStatusFilter; hotelId?: string | null; roomTypeId?: string | null }): Promise<StaffReviews>
  /** Staff: approve, hide or reopen, with an optional note the guest sees. */
  moderate(id: string, status: ReviewStatus, note?: string | null): Promise<StaffReview>
}

/** The same checks the server makes, so the form can say what's wrong before sending. */
export function reviewProblem(d: Partial<ReviewDraft>, partial = false): string | null {
  if (d.rating !== undefined || !partial) {
    if (!Number.isInteger(d.rating) || d.rating! < 1 || d.rating! > 5) return 'Choose a rating from 1 to 5 stars'
  }
  if ((d.title ?? '').trim().length > TITLE_MAX) return `The title can be at most ${TITLE_MAX} characters`
  if ((d.body ?? '').trim().length > BODY_MAX) return `The review can be at most ${BODY_MAX} characters`
  return null
}

const clean = <T extends Partial<ReviewDraft>>(d: T): T => ({
  ...d, ...(d.title !== undefined ? { title: d.title.trim() } : {}), ...(d.body !== undefined ? { body: d.body.trim() } : {}),
})

function guest() {
  const user = customerAuth.user
  if (!user || user.role !== 'user') throw new ApiRequestError(401, 'Your session has ended. Sign in again to see your reviews.')
  return user
}
async function guestToken() {
  const t = await customerAuth.token()
  if (!t) throw new ApiRequestError(401, 'Your session has expired. Sign in again.')
  return t
}

/* ---------------------------------------------------------------- demo */

const hotelRef = (id: string) => {
  const h = demoCatalog().hotels.find((x) => x.id === id)
  return { id, slug: h?.slug ?? id, name: h?.name ?? 'Hotel' }
}
const toMine = (r: DemoReview): MyReview => ({
  id: r.id, rating: r.rating, title: r.title, body: r.body, status: r.status, moderationNote: r.moderationNote, moderatedAt: r.moderatedAt,
  bookingReference: r.bookingReference, stayReference: r.stayReference, hotel: hotelRef(r.hotelId), checkIn: r.checkIn, checkOut: r.checkOut,
  createdAt: r.createdAt, updatedAt: r.updatedAt,
})
const toStaff = (r: DemoReview & { guestName?: string }): StaffReview => ({
  id: r.id, rating: r.rating, title: r.title, body: r.body, status: r.status, moderationNote: r.moderationNote, moderatedAt: r.moderatedAt,
  createdAt: r.createdAt, updatedAt: r.updatedAt, hotel: hotelRef(r.hotelId), roomType: r.roomType ?? null,
  booking: r.stayReference ? { reference: r.stayReference, guestName: r.guestName ?? r.author, checkIn: r.checkIn, checkOut: r.checkOut } : null,
  moderator: r.moderatedBy ? { fullName: staffAuth.user?.id === r.moderatedBy ? staffAuth.user.name : 'Staff' } : null,
})

/** As the reviews trigger: staff hear about new and edited reviews; the author hears when it is published or hidden. */
function demoReviewNotices(r: DemoReview, event: 'new' | 'edited' | 'moderated') {
  const hotel = hotelRef(r.hotelId)
  if (event !== 'moderated') {
    demoNotifyStaff({ kind: 'review_pending', hotelId: r.hotelId, bookingReference: r.stayReference || null, link: '/dashboard/reviews',
      title: event === 'new' ? 'New review to check' : 'Edited review to check', source: 'db:reviews.pending', dedupeKey: `review_pending:${r.id}:${r.updatedAt}`,
      body: `${r.rating} star${r.rating === 1 ? '' : 's'} for ${hotel.name}${r.title ? `: "${r.title.slice(0, 80)}"` : ''}.` })
  } else if (r.status !== 'pending') {
    const published = r.status === 'approved'
    demoNotifyGuest(r.userId, { kind: published ? 'review_published' : 'review_hidden', hotelId: r.hotelId, bookingReference: r.stayReference || null,
      title: published ? 'Your review is live' : 'Your review was hidden', link: published ? `/hotels/${hotel.slug}` : '/account/bookings',
      source: 'db:reviews.moderated', dedupeKey: `review_${r.status}:${r.id}:${r.moderatedAt}`,
      body: `${published ? `Your review of ${hotel.name} is on its page.` : `The property hid your review of ${hotel.name}.`}${r.moderationNote ? ` Note from the property: ${r.moderationNote}` : ''}` })
  }
}

function ownDemoReview(id: string) {
  const user = guest()
  const all = readDemoReviews()
  const i = all.findIndex((r) => r.id === id && r.userId === user.id)
  if (i < 0) throw new ApiRequestError(404, 'Review not found (it may have been deleted)')
  return { all, i }
}

function staffScope() {
  const user = staffAuth.user
  if (!user || (user.role !== 'main_admin' && user.role !== 'hotel_admin')) {
    throw new ApiRequestError(403, 'This needs a staff account. Sign in through the staff login.')
  }
  return (hotelId: string) => user.hotelIds === null || user.hotelIds.includes(hotelId)
}

const localReviews: ReviewsApi = {
  async mine() {
    const user = guest()
    return latency(readDemoReviews().filter((r) => r.userId === user.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(toMine))
  },
  async create(bookingReference, draft) {
    const user = guest()
    const problem = reviewProblem(draft)
    if (problem) throw new ApiRequestError(400, problem)
    const ref = bookingReference.trim().toUpperCase()
    const b = demoMyBookings(user.id).find((x) => x.reference === ref || x.references.includes(ref))
    if (!b) throw new ApiRequestError(404, `Booking ${ref} not found on this account`)
    if (b.status === 'cancelled') throw new ApiRequestError(409, `Booking ${ref} was cancelled, so there is no stay to review`)
    if (b.status !== 'completed') throw new ApiRequestError(409, `You can review ${ref} once you have checked out`)
    const all = readDemoReviews()
    if (all.some((r) => r.stayReference === b.reference)) {
      throw new ApiRequestError(409, `You have already reviewed this stay (${b.reference}): edit that review instead`)
    }
    const now = new Date().toISOString()
    const fullName = user.profile?.fullName || user.name
    const row: DemoReview & { guestName: string } = {
      id: crypto.randomUUID(), hotelId: b.hotel.id, userId: user.id, author: shortName(fullName), guestName: fullName,
      stayReference: b.reference, bookingReference: ref, checkIn: b.checkIn, checkOut: b.checkOut, roomType: b.roomType,
      ...clean(draft), status: 'pending', moderationNote: null, moderatedAt: null, moderatedBy: null, createdAt: now, updatedAt: now,
    }
    writeDemoReviews([row, ...all])
    demoReviewNotices(row, 'new')
    return latency(toMine(row))
  },
  async update(id, draft) {
    const problem = reviewProblem(draft, true)
    if (problem) throw new ApiRequestError(400, problem)
    const { all, i } = ownDemoReview(id)
    const r = { ...all[i]!, ...clean(draft), status: 'pending' as const, moderationNote: null, moderatedAt: null, moderatedBy: null, updatedAt: new Date().toISOString() }
    all[i] = r
    writeDemoReviews(all)
    demoReviewNotices(r, 'edited')
    return latency(toMine(r))
  },
  async remove(id) {
    const { all, i } = ownDemoReview(id)
    all.splice(i, 1)
    writeDemoReviews(all)
    await latency(null)
  },
  async staffList({ status, hotelId, roomTypeId }) {
    const mine = staffScope()
    const hotelScoped = readDemoReviews().filter((r) => mine(r.hotelId) && (!hotelId || r.hotelId === hotelId))
    const scoped = hotelScoped.filter((r) => !roomTypeId || r.roomType?.id === roomTypeId)
    const counts = { pending: 0, approved: 0, hidden: 0 }
    for (const r of scoped) counts[r.status]++
    const items = scoped.filter((r) => status === 'all' || r.status === status).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(toStaff)
    // As the server: each room type's star average from approved reviews, for the room filter.
    const rooms = new Map<string, RoomTypeRating & { sum: number }>()
    for (const r of hotelScoped) {
      if (!r.roomType) continue
      const s = rooms.get(r.roomType.id) ?? { ...r.roomType, hotelId: r.hotelId, rating: null, count: 0, pending: 0, sum: 0 }
      if (r.status === 'approved') { s.sum += r.rating; s.count++ }
      if (r.status === 'pending') s.pending++
      rooms.set(r.roomType.id, s)
    }
    const roomTypes = [...rooms.values()].map(({ sum, ...s }) => ({ ...s, rating: s.count ? Math.round((sum / s.count) * 10) / 10 : null }))
      .sort((a, b) => a.name.localeCompare(b.name))
    return latency({ items, counts, roomTypes })
  },
  async moderate(id, status, note) {
    const mine = staffScope()
    const text = note?.trim() || null
    if (text && text.length > NOTE_MAX) throw new ApiRequestError(400, `The note can be at most ${NOTE_MAX} characters`)
    const all = readDemoReviews()
    const i = all.findIndex((r) => r.id === id && mine(r.hotelId))
    if (i < 0) throw new ApiRequestError(404, 'Review not found (or it belongs to a property you do not manage)')
    const r = { ...all[i]!, status, moderationNote: text, moderatedAt: new Date().toISOString(), moderatedBy: staffAuth.user!.id }
    all[i] = r
    writeDemoReviews(all)
    demoReviewNotices(r, 'moderated')
    return latency(toStaff(r))
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

const supabaseReviews: ReviewsApi = {
  async mine() {
    return (await fetchAPI<{ items: MyReview[] }>('/me/reviews', { token: await guestToken() })).items
  },
  async create(bookingReference, draft) {
    const problem = reviewProblem(draft)
    if (problem) throw new ApiRequestError(400, problem)
    return fetchAPI<MyReview>('/me/reviews', { method: 'POST', token: await guestToken(), body: { bookingReference, ...clean(draft) } })
  },
  async update(id, draft) {
    const problem = reviewProblem(draft, true)
    if (problem) throw new ApiRequestError(400, problem)
    return fetchAPI<MyReview>(`/me/reviews/${encodeURIComponent(id)}`, { method: 'PATCH', token: await guestToken(), body: clean(draft) })
  },
  async remove(id) {
    await fetchAPI(`/me/reviews/${encodeURIComponent(id)}`, { method: 'DELETE', token: await guestToken() })
  },
  async staffList({ status, hotelId, roomTypeId }) {
    const q = new URLSearchParams({ status })
    if (hotelId) q.set('hotelId', hotelId)
    if (roomTypeId) q.set('roomTypeId', roomTypeId)
    return fetchAPI<StaffReviews>(`/admin/reviews?${q}`, { token: await staffToken() })
  },
  async moderate(id, status, note) {
    return fetchAPI<StaffReview>(`/admin/reviews/${encodeURIComponent(id)}`, { method: 'PATCH', token: await staffToken(), body: { status, note: note ?? null } })
  },
}

export const reviewsApi: ReviewsApi = isSupabaseConfigured ? supabaseReviews : localReviews

/* ---------------------------------------------------------------- queries */

export const myReviewsQuery = (userId: string | undefined) => queryOptions({
  queryKey: ['account', userId ?? 'none', 'reviews'], queryFn: () => reviewsApi.mine(),
})
export const staffReviewsKey = ['staff', 'reviews'] as const
export const staffReviewsQuery = (status: ReviewStatusFilter, hotelId: string | null, roomTypeId: string | null = null) => queryOptions({
  queryKey: [...staffReviewsKey, status, hotelId ?? 'all', roomTypeId ?? 'all'], queryFn: () => reviewsApi.staffList({ status, hotelId, roomTypeId }),
})

export const REVIEW_STATUS_LABEL: Record<ReviewStatus, string> = { pending: 'Waiting for approval', approved: 'Published', hidden: 'Hidden' }
