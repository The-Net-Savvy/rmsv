import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Bell, CalendarCheck, CalendarX, RotateCcw, type LucideIcon } from 'lucide-react'
import { ToneBadge, type StatusTone } from '../../components/shared/StatusBadge'
import { Card, ErrorNote, Skeleton } from '../../components/ui'
import { myNotificationsQuery } from '../../lib/account-api'
import { useAuth } from '../../lib/auth'
import type { SentEmail, SentEmailKind } from '../../lib/types'
import { moneyExact } from '../../lib/utils'
import { AccountHeading } from './layout'

const KIND: Record<SentEmailKind, { title: string; icon: LucideIcon; tone: string }> = {
  booking_confirmed: { title: 'Booking confirmed', icon: CalendarCheck, tone: 'bg-success-soft text-success' },
  booking_cancelled: { title: 'Booking cancelled', icon: CalendarX, tone: 'bg-danger-soft text-danger' },
  refund_processed: { title: 'Refund sent', icon: RotateCcw, tone: 'bg-primary-soft text-primary' },
}
const STATUS: Record<SentEmail['status'], { label: string; tone: StatusTone }> = {
  pending: { label: 'Queued', tone: 'neutral' }, sending: { label: 'Sending', tone: 'neutral' }, sent: { label: 'Emailed', tone: 'success' },
  logged: { label: 'Not emailed (test mode)', tone: 'warning' }, failed: { label: 'Delivery failed, retrying', tone: 'danger' },
}
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Account → Notifications: the emails we've sent about this account's bookings. */
export function NotificationsPage() {
  const { user } = useAuth()
  const { data, error, isPending } = useQuery(myNotificationsQuery(user?.id))

  return (
    <>
      <AccountHeading title="Notifications" subtitle="Emails about your bookings, newest first.">
        <Link to="/account/settings" className="text-sm font-semibold text-primary hover:underline">Email preferences</Link>
      </AccountHeading>
      {data?.emailMode === 'log' && (
        <p className="mb-4 rounded-2xl bg-warning-soft px-4 py-3 text-sm text-warning">
          Email sending isn't set up on this server yet, so these messages were recorded but not delivered.
        </p>
      )}
      {error ? <ErrorNote>{error.message}</ErrorNote>
        : isPending ? <Skeleton className="h-64 rounded-3xl" />
        : data.emails.length === 0 ? (
          <Card className="p-10 text-center">
            <Bell className="mx-auto size-9 text-primary" />
            <p className="mt-3 font-semibold text-strong">Nothing yet</p>
            <p className="mt-1 text-sm text-muted">Confirmations, cancellations and refunds for your bookings show up here.</p>
          </Card>
        ) : (
          <Card className="overflow-hidden">
            <ul className="divide-y divide-border">
              {data.emails.map((e) => {
                const k = KIND[e.kind]
                const s = STATUS[e.status]
                return (
                  <li key={e.id} className="flex items-start gap-4 px-5 py-4">
                    <span className={`grid size-10 shrink-0 place-items-center rounded-2xl ${k.tone}`}><k.icon className="size-5" /></span>
                    <div className="min-w-0 flex-1">
                      <p className="font-medium text-text">
                        {k.title}{e.kind === 'refund_processed' && e.amount != null && e.currency ? `: ${moneyExact(e.amount, e.currency)}` : ''}
                      </p>
                      <p className="text-sm text-muted">
                        <Link to="/booking/$reference" params={{ reference: e.bookingReference }} className="font-mono text-xs text-primary hover:underline">{e.bookingReference}</Link>
                        {' '}at {e.hotel.name} · to {e.toEmail}
                      </p>
                      <p className="mt-0.5 text-xs text-subtle">{when(e.createdAt)}</p>
                    </div>
                    <ToneBadge tone={s.tone} className="shrink-0">{s.label}</ToneBadge>
                  </li>
                )
              })}
            </ul>
          </Card>
        )}
    </>
  )
}
