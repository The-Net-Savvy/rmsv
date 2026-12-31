import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { MessageSquareQuote, Pencil, Trash2 } from 'lucide-react'
import { StarRating } from '../../components/shared/StarRating'
import { ToneBadge, type StatusTone } from '../../components/shared/StatusBadge'
import { Button, ConfirmModal, ErrorNote, Field, Input, Modal, Textarea } from '../../components/ui'
import { BODY_MAX, REVIEW_STATUS_LABEL, reviewProblem, reviewsApi, TITLE_MAX } from '../../lib/reviews-api'
import { toast } from '../../lib/toast'
import type { BookingConfirmation, MyReview, ReviewDraft, ReviewStatus } from '../../lib/types'
import { fmtDate } from '../../lib/utils'

const TONE: Record<ReviewStatus, StatusTone> = { pending: 'warning', approved: 'success', hidden: 'neutral' }

/**
 * The review part of a past stay's card: "Write a review" once the guest has checked out, or their
 * review with its moderation status (waiting, published or hidden, plus staff's note), to edit or delete.
 */
export function StayReview({ booking, review, onChanged }: { booking: BookingConfirmation; review: MyReview | undefined; onChanged: () => void }) {
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const remove = useMutation({
    mutationFn: () => reviewsApi.remove(review!.id),
    onSuccess: () => { setDeleting(false); toast.success('Review deleted'); onChanged() },
    onError: (e) => toast.fromError(e, 'Could not delete the review'),
  })

  if (booking.status !== 'completed' && !review) return null

  return (
    <div className="rounded-2xl bg-surface-2 p-4">
      {review ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <StarRating value={review.rating} showValue={false} size="md" label="Your rating" />
              <ToneBadge tone={TONE[review.status]}>{REVIEW_STATUS_LABEL[review.status]}</ToneBadge>
            </div>
            <div className="flex gap-1">
              <Button size="sm" variant="ghost" onClick={() => setEditing(true)}><Pencil className="size-4" />Edit</Button>
              <Button size="sm" variant="ghost" onClick={() => setDeleting(true)}><Trash2 className="size-4" />Delete</Button>
            </div>
          </div>
          {review.title && <p className="font-semibold text-strong">{review.title}</p>}
          {review.body && <p className="whitespace-pre-line text-sm leading-relaxed text-text">{review.body}</p>}
          <p className="text-xs text-subtle">
            {review.status === 'pending' ? 'Staff at the property check reviews before they appear on its page.'
              : review.status === 'approved' ? `On the property's page since ${fmtDate(review.moderatedAt ?? review.updatedAt, { day: 'numeric', month: 'short', year: 'numeric' })}.`
              : 'Hidden from the property\'s page by its staff. Editing it sends it for approval again.'}
          </p>
          {review.moderationNote && (
            <p className="rounded-xl border border-border bg-surface px-3 py-2 text-sm text-muted">
              <span className="font-semibold text-text">Note from the property:</span> {review.moderationNote}
            </p>
          )}
        </div>
      ) : (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="inline-flex items-center gap-2 text-sm text-muted">
            <MessageSquareQuote className="size-4 text-primary" />How was your stay in the {booking.roomType.name}? Rate the room and help other guests.
          </p>
          <Button size="sm" onClick={() => setEditing(true)}>Write a review</Button>
        </div>
      )}

      <ReviewForm open={editing} onClose={() => setEditing(false)} booking={booking} review={review}
        onSaved={() => { setEditing(false); onChanged() }} />
      <ConfirmModal open={deleting} title="Delete your review?" loading={remove.isPending} onConfirm={() => remove.mutate()} onClose={() => setDeleting(false)}
        message={<>Your review of {booking.hotel.name} will be removed{review?.status === 'approved' ? ' from its page' : ''}. You can write a new one afterwards.</>} />
    </div>
  )
}

function ReviewForm({ open, onClose, booking, review, onSaved }: {
  open: boolean; onClose: () => void; booking: BookingConfirmation; review: MyReview | undefined; onSaved: () => void
}) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<ReviewDraft>({ rating: review?.rating ?? 0, title: review?.title ?? '', body: review?.body ?? '' })
  const [error, setError] = useState<string | null>(null)
  const [opened, setOpened] = useState(open)
  // Start from the saved review each time the form opens.
  if (open !== opened) {
    setOpened(open)
    if (open) { setDraft({ rating: review?.rating ?? 0, title: review?.title ?? '', body: review?.body ?? '' }); setError(null) }
  }
  const change = (patch: Partial<ReviewDraft>) => { setDraft((d) => ({ ...d, ...patch })); setError(null) }
  const save = useMutation({
    mutationFn: () => (review ? reviewsApi.update(review.id, draft) : reviewsApi.create(booking.reference, draft)),
    onSuccess: () => {
      toast.success(review ? 'Review updated: it will reappear once the property approves it' : 'Thanks! Your review will appear once the property approves it')
      void qc.invalidateQueries({ queryKey: ['public'] })
      onSaved()
    },
    onError: (e) => setError(e instanceof Error ? e.message : 'Could not save the review'),
  })
  const submit = (e: React.FormEvent) => {
    e.preventDefault()
    const problem = reviewProblem(draft)
    if (problem) { setError(problem); return }
    setError(null)
    save.mutate()
  }

  return (
    <Modal open={open} onClose={onClose} title={review ? 'Edit your review' : `Review ${booking.hotel.name}`}>
      <form onSubmit={submit} className="space-y-4">
        <p className="text-sm text-muted">
          Your stay, {fmtDate(booking.checkIn, { day: 'numeric', month: 'short' })} – {fmtDate(booking.checkOut, { day: 'numeric', month: 'short', year: 'numeric' })}.
          {' '}Other guests see your first name and initial.
        </p>
        <div>
          <span className="mb-1.5 block text-sm font-medium text-muted">Rating</span>
          <StarRating value={draft.rating} onChange={(rating) => change({ rating })} size="lg" label="Your rating" />
        </div>
        <Field label="Title (optional)" hint={`${draft.title.length}/${TITLE_MAX}`}>
          <Input value={draft.title} maxLength={TITLE_MAX} onChange={(e) => change({ title: e.target.value })} placeholder="Sum it up in a few words" />
        </Field>
        <Field label="Your review (optional)" hint={`${draft.body.length}/${BODY_MAX}`}>
          <Textarea rows={5} value={draft.body} maxLength={BODY_MAX} onChange={(e) => change({ body: e.target.value })}
            placeholder="What did you like? What could be better?" />
        </Field>
        {review && <p className="text-xs text-subtle">Saving changes sends your review for approval again.</p>}
        {error && <ErrorNote>{error}</ErrorNote>}
        <div className="flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          <Button type="submit" loading={save.isPending}>{review ? 'Save changes' : 'Send review'}</Button>
        </div>
      </form>
    </Modal>
  )
}
