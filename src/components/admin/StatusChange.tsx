import { useState } from 'react'
import { ConfirmModal, Select } from '../ui'
import { useUpdateBookingStatus } from '../../lib/queries'
import { toast } from '../../lib/toast'
import { STATUS_LABEL, type BookingStatus } from '../../lib/types'

/** What the prompt needs to know about the booking; `status` and `confirmBy` tell a request still waiting for a call. */
interface Changing { id: string; reference?: string | null; paymentMethod?: string | null; status?: BookingStatus; confirmBy?: string | null }
const isWaiting = (b: Changing) => b.status === 'pending' && !!b.confirmBy

/** What the guest will see after the change, so staff know what they are about to send. */
function consequence(to: BookingStatus, b: Changing): string {
  if (isWaiting(b) && to === 'confirmed') return 'The guest gets a notification and a confirmation email. They pay at the property: record the payment when they do. Rooms booked together are confirmed together.'
  if (isWaiting(b) && to === 'cancelled') return 'The room goes back on sale, and the guest is told the booking could not be confirmed. Rooms booked together are released together.'
  switch (to) {
    case 'confirmed':
      return b.paymentMethod === 'bank_transfer'
        ? 'The booking is marked paid by bank transfer, and the guest gets a notification and their receipt by email.'
        : 'The guest gets a notification and a confirmation email.'
    case 'checked_in': return 'The guest gets a notification that they are checked in.'
    case 'checked_out': return 'The stay moves to the guest\'s past stays and they are asked for a review of their room.'
    case 'cancelled': return 'The guest gets a notification and an email. A paid online booking is refunded in full.'
    default: return 'The guest gets a notification with the new status.'
  }
}

/** Ask before a booking's status changes: { open(to) } shows the prompt; `modal` renders it. */
export function useStatusChange(booking: Changing, onDone?: (to: BookingStatus) => void) {
  const update = useUpdateBookingStatus()
  const [next, setNext] = useState<BookingStatus | null>(null)
  const label = booking.reference ?? 'this booking'
  const releasing = next === 'cancelled' && isWaiting(booking)
  const modal = (
    <ConfirmModal open={!!next} tone={next === 'cancelled' ? 'danger' : 'primary'} loading={update.isPending}
      title={releasing ? `Release the room of ${label}?` : next ? `Mark ${label} ${STATUS_LABEL[next].toLowerCase()}?` : ''}
      message={next ? consequence(next, booking) : ''}
      confirmLabel={releasing ? 'Yes, release it' : next ? `Yes, mark ${STATUS_LABEL[next].toLowerCase()}` : 'Yes'} cancelLabel="No"
      onClose={() => setNext(null)}
      onConfirm={() => next && update.mutate({ id: booking.id, status: next }, {
        onSuccess: () => { toast.success(releasing ? `${label} released: the room is back on sale` : `${label} marked ${STATUS_LABEL[next].toLowerCase()}`); onDone?.(next); setNext(null) },
        onError: (err) => { toast.fromError(err, 'Could not change the booking status'); setNext(null) },
      })} />
  )
  return { open: setNext, pending: update.isPending, modal }
}

/** The status picker of a booking row or sheet; nothing changes until staff say yes. */
export function StatusChangeSelect({ booking, status, className, wrapperClassName }: {
  booking: Changing; status: BookingStatus; className?: string; wrapperClassName?: string
}) {
  const change = useStatusChange({ ...booking, status })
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
