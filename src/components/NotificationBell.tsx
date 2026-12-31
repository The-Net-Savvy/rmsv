import { useState } from 'react'
import { Link } from '@tanstack/react-router'
import {
  Bell, CalendarCheck, CalendarSync, CalendarX, CheckCheck, CircleAlert, Clock, Globe, Hotel, Mail, MessageSquareQuote, RotateCcw, Star, X, type LucideIcon,
  BadgeCheck, CirclePause, CirclePlay, Hourglass, Lock, PhoneCall, PhoneOff, ShieldAlert,
} from 'lucide-react'
import { Popover } from './public/Popover'
import { useNotifications } from '../lib/notifications'
import type { AppNotification, NotificationKind } from '../lib/types'
import { cn } from '../lib/utils'

export const NOTIFICATION_ICON: Record<NotificationKind, { icon: LucideIcon; tone: string }> = {
  booking_confirmed: { icon: CalendarCheck, tone: 'bg-success-soft text-success' },
  booking_pending: { icon: Clock, tone: 'bg-warning-soft text-warning' },
  booking_updated: { icon: CalendarCheck, tone: 'bg-primary-soft text-primary' },
  stay_completed: { icon: Star, tone: 'bg-success-soft text-success' },
  booking_cancelled: { icon: CalendarX, tone: 'bg-warning-soft text-warning' },
  payment_failed: { icon: CircleAlert, tone: 'bg-danger-soft text-danger' },
  hold_expired: { icon: Clock, tone: 'bg-warning-soft text-warning' },
  refund_processed: { icon: RotateCcw, tone: 'bg-primary-soft text-primary' },
  refund_failed: { icon: CircleAlert, tone: 'bg-danger-soft text-danger' },
  review_pending: { icon: MessageSquareQuote, tone: 'bg-primary-soft text-primary' },
  review_published: { icon: MessageSquareQuote, tone: 'bg-success-soft text-success' },
  review_hidden: { icon: MessageSquareQuote, tone: 'bg-surface-3 text-muted' },
  enquiry_received: { icon: Mail, tone: 'bg-accent-soft text-accent' },
  property_submitted: { icon: Hotel, tone: 'bg-primary-soft text-primary' },
  property_approved: { icon: BadgeCheck, tone: 'bg-success-soft text-success' },
  property_suspended: { icon: CirclePause, tone: 'bg-danger-soft text-danger' },
  property_reactivated: { icon: CirclePlay, tone: 'bg-success-soft text-success' },
  trial_ending: { icon: Hourglass, tone: 'bg-warning-soft text-warning' },
  trial_ended: { icon: Lock, tone: 'bg-danger-soft text-danger' },
  trial_removal_held: { icon: ShieldAlert, tone: 'bg-warning-soft text-warning' },
  subscription_active: { icon: BadgeCheck, tone: 'bg-success-soft text-success' },
  subscription_ending: { icon: Hourglass, tone: 'bg-warning-soft text-warning' },
  subscription_ended: { icon: Hourglass, tone: 'bg-danger-soft text-danger' },
  subscription_locked: { icon: Lock, tone: 'bg-danger-soft text-danger' },
  calendar_clash: { icon: CalendarX, tone: 'bg-danger-soft text-danger' },
  calendar_failed: { icon: CalendarSync, tone: 'bg-warning-soft text-warning' },
  domain_requested: { icon: Globe, tone: 'bg-primary-soft text-primary' },
  domain_connected: { icon: Globe, tone: 'bg-success-soft text-success' },
  demo_requested: { icon: PhoneCall, tone: 'bg-primary-soft text-primary' },
  demo_confirmed: { icon: CalendarCheck, tone: 'bg-success-soft text-success' },
  demo_cancelled: { icon: PhoneOff, tone: 'bg-surface-3 text-muted' },
}

export function timeAgo(iso: string, now = Date.now()) {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
  if (s < 60) return 'just now'
  const m = Math.round(s / 60)
  if (m < 60) return `${m} min ago`
  const h = Math.round(m / 60)
  if (h < 24) return `${h} h ago`
  const d = Math.round(h / 24)
  return d < 7 ? `${d} day${d === 1 ? '' : 's'} ago` : new Date(iso).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })
}

/** One notification: icon by kind, title, body, when; unread ones are marked. */
export function NotificationItem({ n, onOpen, onRemove, compact }: { n: AppNotification; onOpen: () => void; onRemove?: () => void; compact?: boolean }) {
  const { icon: Icon, tone } = NOTIFICATION_ICON[n.kind]
  return (
    <div className={cn('group relative flex gap-3 rounded-2xl p-3 transition', n.readAt ? 'hover:bg-surface-2' : 'bg-primary-tint hover:bg-primary-soft')}>
      <span className={cn('grid size-9 shrink-0 place-items-center rounded-xl', tone)}><Icon className="size-4" /></span>
      <button type="button" onClick={onOpen} className="min-w-0 flex-1 text-left">
        <span className="flex items-center gap-2">
          <span className="truncate text-sm font-semibold text-strong">{n.title}</span>
          {!n.readAt && <span className="size-2 shrink-0 rounded-full bg-primary" aria-label="Unread" />}
        </span>
        <span className={cn('mt-0.5 block text-sm leading-snug text-muted', compact && 'line-clamp-2')}>{n.body}</span>
        <span className="mt-1 block text-xs text-subtle">{timeAgo(n.createdAt)}</span>
      </button>
      {onRemove && (
        <button type="button" onClick={onRemove} aria-label={`Clear "${n.title}"`}
          className="grid size-7 shrink-0 place-items-center rounded-lg text-subtle opacity-0 transition hover:bg-surface-3 hover:text-text focus:opacity-100 group-hover:opacity-100">
          <X className="size-4" />
        </button>
      )}
    </div>
  )
}

/** The header bell: unread count, the latest few, mark all read, and a link to the full list. */
export function NotificationBell({ allTo, className }: { allTo: '/account/notifications' | '/dashboard/notifications'; className?: string }) {
  const { items, unreadCount, loading, error, markRead, open } = useNotifications()
  const [show, setShow] = useState(false)
  return (
    <div className="relative">
      <button type="button" onClick={() => setShow((v) => !v)} aria-expanded={show}
        aria-label={unreadCount ? `Notifications, ${unreadCount} unread` : 'Notifications'}
        className={cn('relative grid size-11 place-items-center rounded-2xl border border-border bg-surface text-muted transition hover:border-border-strong hover:text-strong', className)}>
        <Bell className="size-5" />
        {unreadCount > 0 && (
          <span className="absolute -right-1 -top-1 grid min-w-5 place-items-center rounded-full bg-accent px-1 text-[11px] font-bold leading-5 text-white ring-2 ring-bg">
            {unreadCount > 99 ? '99+' : unreadCount}
          </span>
        )}
      </button>
      <Popover open={show} onClose={() => setShow(false)} align="right" className="w-[380px] p-2 max-sm:fixed max-sm:inset-x-3 max-sm:top-20 max-sm:w-auto">
        <div className="flex items-center justify-between px-2 pb-2 pt-1">
          <p className="font-semibold text-strong">Notifications</p>
          {unreadCount > 0 && (
            <button type="button" onClick={() => markRead()} className="inline-flex items-center gap-1 text-xs font-semibold text-primary hover:underline">
              <CheckCheck className="size-4" /> Mark all read
            </button>
          )}
        </div>
        <div className="max-h-[60vh] space-y-1 overflow-y-auto max-sm:max-h-[calc(100dvh-19rem)]">
          {error ? <p className="p-3 text-sm text-danger">{error.message}</p>
            : loading ? <p className="p-3 text-sm text-muted">Loading…</p>
            : items.length === 0 ? <p className="p-6 text-center text-sm text-muted">Nothing yet. Updates about bookings, payments and reviews appear here.</p>
            : items.slice(0, 8).map((n) => <NotificationItem key={n.id} n={n} compact onOpen={() => { setShow(false); open(n) }} />)}
        </div>
        <Link to={allTo} onClick={() => setShow(false)} className="mt-1 block rounded-2xl px-3 py-2.5 text-center text-sm font-semibold text-primary hover:bg-surface-2">
          See all notifications
        </Link>
      </Popover>
    </div>
  )
}
