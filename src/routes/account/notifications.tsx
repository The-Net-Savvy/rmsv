import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { Bell, CalendarCheck, CalendarX, CheckCheck, RotateCcw, type LucideIcon } from 'lucide-react'
import { NotificationItem } from '../../components/NotificationBell'
import { ToneBadge, type StatusTone } from '../../components/shared/StatusBadge'
import { Button, Card, ErrorNote, Skeleton } from '../../components/ui'
import { myNotificationsQuery } from '../../lib/account-api'
import { useAuth } from '../../lib/auth'
import { useNotifications } from '../../lib/notifications'
import type { SentEmail, SentEmailKind } from '../../lib/types'
import { cn, moneyExact } from '../../lib/utils'
import { AccountHeading } from './layout'

const KIND: Record<SentEmailKind, { title: string; icon: LucideIcon; tone: string }> = {
  booking_received: { title: 'Room reserved', icon: CalendarCheck, tone: 'bg-warning-soft text-warning' },
  booking_confirmed: { title: 'Booking confirmed', icon: CalendarCheck, tone: 'bg-success-soft text-success' },
  booking_cancelled: { title: 'Booking cancelled', icon: CalendarX, tone: 'bg-danger-soft text-danger' },
  refund_processed: { title: 'Refund sent', icon: RotateCcw, tone: 'bg-primary-soft text-primary' },
}
const STATUS: Record<SentEmail['status'], { label: string; tone: StatusTone }> = {
  pending: { label: 'Queued', tone: 'neutral' }, sending: { label: 'Sending', tone: 'neutral' }, sent: { label: 'Emailed', tone: 'success' },
  logged: { label: 'Not emailed (test mode)', tone: 'warning' }, failed: { label: 'Delivery failed, retrying', tone: 'danger' },
}
const when = (iso: string) => new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })

/** Account → Notifications: live updates (Stage 13) and the emails we've sent about this account's bookings. */
export function NotificationsPage() {
  const [tab, setTab] = useState<'updates' | 'emails'>('updates')
  const { unreadCount } = useNotifications()
  return (
    <>
      <AccountHeading page="account-notifications" title="Notifications" subtitle="Updates about your bookings, payments and reviews, newest first.">
        <Link to="/account/settings" className="text-sm font-semibold text-primary hover:underline">Email preferences</Link>
      </AccountHeading>
      <div role="tablist" aria-label="Notifications" className="mb-5 inline-flex rounded-2xl bg-surface-2 p-1">
        {(['updates', 'emails'] as const).map((t) => (
          <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
            className={cn('rounded-xl px-4 py-2 text-sm font-semibold transition', tab === t ? 'bg-surface text-strong shadow-sm' : 'text-muted hover:text-text')}>
            {t === 'updates' ? 'Updates' : 'Emails'}{t === 'updates' && unreadCount > 0 && <span className="ml-1 text-primary">{unreadCount}</span>}
          </button>
        ))}
      </div>
      {tab === 'updates' ? <Updates /> : <Emails />}
    </>
  )
}

function Updates() {
  const { items, unreadCount, loading, error, markRead, remove, open } = useNotifications()
  if (error) return <ErrorNote>{error.message}</ErrorNote>
  if (loading) return <Skeleton className="h-64 rounded-3xl" />
  if (!items.length) {
    return (
      <Card className="p-10 text-center">
        <Bell className="mx-auto size-9 text-primary" />
        <p className="mt-3 font-semibold text-strong">No updates yet</p>
        <p className="mt-1 text-sm text-muted">Confirmations, cancellations, refunds and news about your reviews appear here as they happen.</p>
      </Card>
    )
  }
  return (
    <Card className="p-2">
      <div className="flex items-center justify-between px-3 py-2">
        <p className="text-sm text-muted">{unreadCount ? `${unreadCount} unread` : 'All read'}</p>
        <Button size="sm" variant="ghost" disabled={!unreadCount} onClick={() => markRead()}><CheckCheck className="size-4" />Mark all read</Button>
      </div>
      <div className="space-y-1">
        {items.map((n) => <NotificationItem key={n.id} n={n} onOpen={() => open(n)} onRemove={() => remove(n.id)} />)}
      </div>
    </Card>
  )
}

function Emails() {
  const { user } = useAuth()
  const { data, error, isPending } = useQuery(myNotificationsQuery(user?.id))

  return (
    <>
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
