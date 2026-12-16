import { useState } from 'react'
import { ConfirmModal, Select } from '../ui'
import { useUpdateBookingStatus } from '../../lib/queries'
import { toast } from '../../lib/toast'
import { STATUS_LABEL, type BookingStatus } from '../../lib/types'

/** What the guest will see after the change, so staff know what they are about to send. */
function consequence(to: BookingStatus, paymentMethod?: string | null): string {
  switch (to) {
    case 'confirmed':
      return paymentMethod === 'bank_transfer'
        ? 'The booking is marked paid by bank transfer, and the guest gets a notification and their receipt by email.'
        : 'The guest gets a notification and a confirmation email.'
    case 'checked_in': return 'The guest gets a notification that they are checked in.'
    case 'checked_out': return 'The stay moves to the guest\'s past stays and they are asked for a review of their room.'
    case 'cancelled': return 'The guest gets a notification and an email. A paid online booking is refunded in full.'
    default: return 'The guest gets a notification with the new status.'
  }
}

/** Ask before a booking's status changes: { open(to) } shows the prompt; `modal` renders it. */
export function useStatusChange(booking: { id: string; reference?: string | null; paymentMethod?: string | null }, onDone?: (to: BookingStatus) => void) {
  const update = useUpdateBookingStatus()
  const [next, setNext] = useState<BookingStatus | null>(null)
  const label = booking.reference ?? 'this booking'
  const modal = (
    <ConfirmModal open={!!next} tone={next === 'cancelled' ? 'danger' : 'primary'} loading={update.isPending}
      title={next ? `Mark ${label} ${STATUS_LABEL[next].toLowerCase()}?` : ''}
      message={next ? consequence(next, booking.paymentMethod) : ''}
      confirmLabel={next ? `Yes, mark ${STATUS_LABEL[next].toLowerCase()}` : 'Yes'} cancelLabel="No"
      onClose={() => setNext(null)}
      onConfirm={() => next && update.mutate({ id: booking.id, status: next }, {
        onSuccess: () => { toast.success(`${label} marked ${STATUS_LABEL[next].toLowerCase()}`); onDone?.(next); setNext(null) },
        onError: (err) => { toast.fromError(err, 'Could not change the booking status'); setNext(null) },
      })} />
  )
  return { open: setNext, pending: update.isPending, modal }
}

/** The status picker of a booking row or sheet; nothing changes until staff say yes. */
export function StatusChangeSelect({ booking, status, className, wrapperClassName }: {
  booking: { id: string; reference?: string | null; paymentMethod?: string | null }; status: BookingStatus; className?: string; wrapperClassName?: string
}) {
  const change = useStatusChange(booking)
  return (
    <>
      <Select aria-label="Change status" value={status} disabled={change.pending} wrapperClassName={wrapperClassName} className={className}
        onChange={(e) => { const to = e.target.value as BookingStatus; if (to !== status) change.open(to) }}>
        {(Object.keys(STATUS_LABEL) as BookingStatus[]).map((s) => <option key={s} value={s}>{STATUS_LABEL[s]}</option>)}
      </Select>
      {change.modal}
    </>
  )
}
