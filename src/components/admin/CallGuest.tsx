import { Check, Clock, DoorOpen, MessageCircle, Phone } from 'lucide-react'
import { Button } from '../ui'
import { useStatusChange } from './StatusChange'
import type { BookingWithRelations } from '../../lib/types'
import { cn, telHref, whatsappHref } from '../../lib/utils'

/** Reserved online to pay at the property, and nobody has confirmed it yet. */
export const needsCall = (b: Pick<BookingWithRelations, 'status' | 'confirmBy'>) => b.status === 'pending' && !!b.confirmBy

/** "by 15:05", or "by Thu 15:05" when that isn't today (the desk's own clock). */
export function confirmByLabel(iso: string) {
  const d = new Date(iso)
  if (d.getTime() <= Date.now()) return 'now: the time is up'
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return d.toDateString() === new Date().toDateString() ? `by ${time}` : `by ${d.toLocaleDateString('en-GB', { weekday: 'short' })} ${time}`
}

const link = 'inline-flex h-10 items-center gap-2 rounded-xl px-4 text-sm font-semibold transition'

/** Call the guest, then confirm the booking or release its room. */
export function CallGuest({ booking: b, className }: { booking: BookingWithRelations; className?: string }) {
  const change = useStatusChange(b)
  const phone = b.guest.phone?.trim()
  const whatsapp = phone ? whatsappHref(phone, b.currency) : null
  return (
    <section aria-label="Call the guest to confirm" className={cn('space-y-4 rounded-2xl border border-warning bg-warning-soft p-4', className)}>
      {change.modal}
      <div>
        <p className="font-semibold text-strong">Call {b.guest.fullName} to confirm</p>
        <p className="mt-1 text-sm text-text">Nothing is paid yet: they pay at the property. Check they are coming, then confirm.</p>
        <p className="mt-1.5 flex items-center gap-1.5 text-sm font-medium text-text"><Clock className="size-4 text-warning" /> Confirm {confirmByLabel(b.confirmBy!)}, or the room goes back on sale.</p>
      </div>
      {phone ? (
        <div className="flex flex-wrap items-center gap-2">
          <a href={telHref(phone)} className={cn(link, 'bg-primary text-white hover:bg-primary-hover')}><Phone className="size-4" /> Call {phone}</a>
          {whatsapp && <a href={whatsapp} target="_blank" rel="noreferrer" className={cn(link, 'border border-border-strong bg-surface text-text hover:bg-hover')}><MessageCircle className="size-4" /> WhatsApp</a>}
        </div>
      ) : <p className="text-sm text-muted">No phone number was given. Their email is {b.guest.email}.</p>}
      <div className="flex flex-wrap gap-2 border-t border-border-strong pt-4">
        <Button type="button" variant="success" disabled={change.pending} onClick={() => change.open('confirmed')}><Check className="size-4" /> Confirm booking</Button>
        <Button type="button" variant="outline" disabled={change.pending} onClick={() => change.open('cancelled')}><DoorOpen className="size-4" /> Release room</Button>
      </div>
    </section>
  )
}
