import { useState } from 'react'
import { useStaffPermissions } from '../../lib/permissions'
import { useMutation, useQuery, useQueryClient, useSuspenseQuery } from '@tanstack/react-query'
import { Check, EyeOff, MessageSquareQuote, RotateCcw } from 'lucide-react'
import { BannerBar, BannerStats, PageBanner } from '../../components/PageBanner'
import { StarRating } from '../../components/shared/StarRating'
import { ToneBadge, type StatusTone } from '../../components/shared/StatusBadge'
import { Button, Card, ErrorNote, Field, Modal, Select, Skeleton, Textarea } from '../../components/ui'
import { hotelsQuery } from '../../lib/content-queries'
import { NOTE_MAX, reviewsApi, staffReviewsKey, staffReviewsQuery } from '../../lib/reviews-api'
import { IMG } from '../../lib/seed'
import { toast } from '../../lib/toast'
import type { ReviewStatus, ReviewStatusFilter, StaffReview } from '../../lib/types'
import { cn, fmtDate } from '../../lib/utils'

const TABS: { id: ReviewStatusFilter; label: string }[] = [
  { id: 'pending', label: 'Waiting' }, { id: 'approved', label: 'Published' }, { id: 'hidden', label: 'Hidden' }, { id: 'all', label: 'All' },
]
const STATUS: Record<ReviewStatus, { label: string; tone: StatusTone }> = {
  pending: { label: 'Waiting for approval', tone: 'warning' }, approved: { label: 'Published', tone: 'success' }, hidden: { label: 'Hidden', tone: 'neutral' },
}

/**
 * Dashboard → Reviews: guests' reviews of the hotels this staff member manages. New and edited reviews
 * wait here until approved; staff publish or hide them (with a note the guest sees) but never edit the words.
 */
export function ReviewsPage() {
  const { data: hotels } = useSuspenseQuery(hotelsQuery())
  const [status, setStatus] = useState<ReviewStatusFilter>('pending')
  const [hotelId, setHotelId] = useState<string | null>(null)
  const [roomTypeId, setRoomTypeId] = useState<string | null>(null)
  const { data, error, isPending } = useQuery(staffReviewsQuery(status, hotelId, roomTypeId))
  const rooms = data?.roomTypes ?? []
  const shownRooms = hotelId ? rooms.filter((r) => r.hotelId === hotelId) : rooms
  const hotelName = (id: string) => hotels.find((h) => h.id === id)?.name
  const [acting, setActing] = useState<{ review: StaffReview; to: ReviewStatus } | null>(null)
  const counts = data?.counts

  return (
    <div>
      <PageBanner
        image={IMG.santoriniBay}
        chip={counts ? `${counts.pending} waiting for approval` : 'Loading reviews'}
        eyebrow="Guest reviews"
        title="What guests say,"
        accent="checked first."
        subtitle="Reviews appear on a property's page only once you publish them. Edited reviews come back here."
        aside={<BannerStats items={[
          { label: 'Waiting', value: counts?.pending ?? '–' },
          { label: 'Published', value: counts?.approved ?? '–' },
          { label: 'Hidden', value: counts?.hidden ?? '–' },
        ]} />}
        overlap
      />

      <BannerBar className="flex flex-col gap-2 xl:flex-row xl:items-center xl:justify-between">
        <div role="tablist" aria-label="Review status" className="flex flex-wrap gap-1 xl:flex-nowrap">
          {TABS.map((t) => (
            <button key={t.id} type="button" role="tab" aria-selected={status === t.id} onClick={() => setStatus(t.id)}
              className={cn('rounded-2xl px-4 py-2.5 text-sm font-semibold transition', status === t.id ? 'bg-primary text-white' : 'text-muted hover:bg-surface-2')}>
              {t.label}{counts && t.id !== 'all' ? <span className="ml-1.5 opacity-75">{counts[t.id]}</span> : null}
            </button>
          ))}
        </div>
        <div className="flex flex-col gap-2 sm:flex-row">
          {hotels.length > 1 && (
            <Select aria-label="Hotel" value={hotelId ?? ''} onChange={(e) => { setHotelId(e.target.value || null); setRoomTypeId(null) }} wrapperClassName="sm:w-56" className="border-transparent bg-surface-2">
              <option value="">All my properties</option>
              {hotels.map((h) => <option key={h.id} value={h.id}>{h.name}</option>)}
            </Select>
          )}
          <Select aria-label="Room" value={roomTypeId ?? ''} onChange={(e) => setRoomTypeId(e.target.value || null)} wrapperClassName="sm:w-56" className="border-transparent bg-surface-2">
            <option value="">All rooms</option>
            {shownRooms.map((r) => <option key={r.id} value={r.id}>{r.name}{!hotelId && hotels.length > 1 ? ` (${hotelName(r.hotelId) ?? 'hotel'})` : ''}</option>)}
          </Select>
        </div>
      </BannerBar>

      {shownRooms.length > 0 && (
        <section aria-label="Stars per room" className="mt-6">
          <h2 className="mb-3 text-sm font-semibold text-strong">Stars per room <span className="font-normal text-muted">(published reviews; a room without any shows as new, 5.0)</span></h2>
          <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
            {shownRooms.map((r) => (
              <li key={r.id}>
                <button type="button" onClick={() => setRoomTypeId(roomTypeId === r.id ? null : r.id)} aria-pressed={roomTypeId === r.id}
                  className={cn('flex w-full items-center justify-between gap-3 rounded-2xl border p-4 text-left transition',
                    roomTypeId === r.id ? 'border-primary bg-primary-soft' : 'border-border bg-surface hover:border-border-strong')}>
                  <span className="min-w-0">
                    <span className="block truncate font-semibold text-strong">{r.name}</span>
                    <span className="block text-xs text-muted">
                      {hotels.length > 1 && `${hotelName(r.hotelId) ?? ''} · `}{r.count} published{r.pending ? ` · ${r.pending} waiting` : ''}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    <StarRating value={r.rating ?? 5} showValue={false} size="sm" label={`${r.name} rating`} />
                    <span className="text-lg font-bold text-strong">{(r.rating ?? 5).toFixed(1)}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <div className="mt-6">
        {error ? <ErrorNote>{error.message}</ErrorNote>
          : isPending ? <div className="space-y-4">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-36 rounded-3xl" />)}</div>
          : data.items.length === 0 ? (
            <Card className="p-10 text-center">
              <MessageSquareQuote className="mx-auto size-9 text-primary" />
              <p className="mt-3 font-semibold text-strong">{status === 'pending' ? 'Nothing waiting' : 'No reviews here'}</p>
              <p className="mt-1 text-sm text-muted">{status === 'pending' ? 'New and edited reviews appear here for approval.' : 'Try another tab or property.'}</p>
            </Card>
          ) : (
            <ul className="space-y-4">
              {data.items.map((r) => <li key={r.id}><ReviewRow review={r} onAct={(to) => setActing({ review: r, to })} /></li>)}
            </ul>
          )}
      </div>

      {acting && <ModerateModal review={acting.review} to={acting.to} onClose={() => setActing(null)} />}
    </div>
  )
}

function ReviewRow({ review: r, onAct }: { review: StaffReview; onAct: (to: ReviewStatus) => void }) {
  const s = STATUS[r.status]
  const edited = r.updatedAt > r.createdAt
  // Stage 18.3: owners and managers moderate; front desk reads.
  const canModerate = useStaffPermissions().canEditHotel(r.hotel.id)
  return (
    <Card className="space-y-3 p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <StarRating value={r.rating} showValue={false} size="md" label="Guest's rating" />
            <ToneBadge tone={s.tone}>{s.label}</ToneBadge>
            {edited && r.status === 'pending' && <ToneBadge tone="info" dot={false}>Edited</ToneBadge>}
          </div>
          <p className="mt-1.5 text-sm text-muted">
            <span className="font-semibold text-text">{r.hotel.name}</span>
            {r.hotel.starRating ? <span className="text-warning" aria-label={`${r.hotel.starRating} star hotel`}> {'★'.repeat(r.hotel.starRating)}</span> : null}
            {r.roomType && <> · <span className="font-semibold text-text">{r.roomType.name}</span></>}
            {r.booking && <> · {r.booking.guestName} · <span className="font-mono text-xs">{r.booking.reference}</span> · stayed {fmtDate(r.booking.checkIn, { day: 'numeric', month: 'short' })} – {fmtDate(r.booking.checkOut, { day: 'numeric', month: 'short', year: 'numeric' })}</>}
          </p>
        </div>
        {canModerate && <div className="flex flex-wrap gap-2">
          {r.status !== 'approved' && <Button size="sm" variant="success" onClick={() => onAct('approved')}><Check className="size-4" />Publish</Button>}
          {r.status !== 'hidden' && <Button size="sm" variant="outline" onClick={() => onAct('hidden')}><EyeOff className="size-4" />Hide</Button>}
          {r.status === 'hidden' && <Button size="sm" variant="ghost" onClick={() => onAct('pending')}><RotateCcw className="size-4" />Back to waiting</Button>}
        </div>}
      </div>
      {r.title && <p className="font-semibold text-strong">{r.title}</p>}
      {r.body ? <p className="whitespace-pre-line text-sm leading-relaxed text-text">{r.body}</p> : !r.title && <p className="text-sm italic text-subtle">A rating without words.</p>}
      <p className="text-xs text-subtle">
        Written {fmtDate(r.createdAt.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })}
        {edited && `, edited ${fmtDate(r.updatedAt.slice(0, 10), { day: 'numeric', month: 'short', year: 'numeric' })}`}
        {r.moderatedAt && r.status !== 'pending' && ` · ${s.label.toLowerCase()} ${fmtDate(r.moderatedAt.slice(0, 10), { day: 'numeric', month: 'short' })}${r.moderator ? ` by ${r.moderator.fullName}` : ''}`}
      </p>
      {r.moderationNote && <p className="rounded-xl bg-surface-2 px-3 py-2 text-sm text-muted"><span className="font-semibold text-text">Note to the guest:</span> {r.moderationNote}</p>}
    </Card>
  )
}

function ModerateModal({ review, to, onClose }: { review: StaffReview; to: ReviewStatus; onClose: () => void }) {
  const qc = useQueryClient()
  const [note, setNote] = useState(review.moderationNote ?? '')
  const save = useMutation({
    mutationFn: () => reviewsApi.moderate(review.id, to, note),
    onSuccess: () => {
      toast.success(to === 'approved' ? 'Published on the property page' : to === 'hidden' ? 'Review hidden' : 'Moved back to waiting')
      void Promise.all([qc.invalidateQueries({ queryKey: staffReviewsKey }), qc.invalidateQueries({ queryKey: ['public'] })])
      onClose()
    },
    onError: (e) => toast.fromError(e, 'Could not update the review'),
  })
  const title = to === 'approved' ? 'Publish this review?' : to === 'hidden' ? 'Hide this review?' : 'Move back to waiting?'
  return (
    <Modal open onClose={onClose} title={title}>
      <p className="text-sm text-muted">
        {to === 'approved' ? `It will appear on ${review.hotel.name}'s page and count towards its rating.`
          : to === 'hidden' ? `It stays off ${review.hotel.name}'s page. The guest still sees it, with your note.`
          : 'It leaves the property page until someone publishes it.'}
      </p>
      <div className="mt-4">
        <Field label="Note to the guest (optional)" hint={`${note.length}/${NOTE_MAX}`}>
          <Textarea value={note} maxLength={NOTE_MAX} onChange={(e) => setNote(e.target.value)}
            placeholder={to === 'hidden' ? 'Why it is hidden, e.g. it names a member of staff' : 'e.g. Thank you for staying with us!'} />
        </Field>
      </div>
      <div className="mt-6 flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        <Button type="button" variant={to === 'approved' ? 'success' : 'primary'} loading={save.isPending} onClick={() => save.mutate()}>
          {to === 'approved' ? 'Publish' : to === 'hidden' ? 'Hide review' : 'Move back'}
        </Button>
      </div>
    </Modal>
  )
}
