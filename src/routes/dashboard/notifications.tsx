import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Bell, CheckCheck } from 'lucide-react'
import { NotificationItem } from '../../components/NotificationBell'
import { BannerBar, BannerStats, PageBanner } from '../../components/PageBanner'
import { ListPagination } from '../../components/shared'
import { Button, Card, ErrorNote, Skeleton } from '../../components/ui'
import { useNotifications } from '../../lib/notifications'
import { NOTIFICATION_KIND_LABEL, notificationsApi, staffNotificationSettingsKey } from '../../lib/notifications-api'
import { IMG } from '../../lib/seed'
import { toast } from '../../lib/toast'
import type { AppNotification, NotificationKind, StaffNotificationKind, StaffNotificationRow, StaffNotificationSettings } from '../../lib/types'
import { cn } from '../../lib/utils'

/** The inbox's categories: every notification kind belongs to exactly one. */
const CATEGORIES = [
  { id: 'bookings', label: 'Bookings', kinds: ['booking_confirmed', 'booking_pending', 'booking_updated', 'stay_completed', 'booking_cancelled', 'hold_expired',
    'calendar_clash', 'calendar_failed'] },
  { id: 'payments', label: 'Payments & refunds', kinds: ['payment_failed', 'refund_processed', 'refund_failed'] },
  { id: 'reviews', label: 'Reviews', kinds: ['review_pending', 'review_published', 'review_hidden'] },
  { id: 'enquiries', label: 'Enquiries', kinds: ['enquiry_received'] },
  { id: 'account', label: 'Properties & account', kinds: ['property_submitted', 'property_approved', 'property_suspended', 'property_reactivated',
    'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active', 'subscription_ending', 'subscription_ended', 'subscription_locked',
    'demo_requested', 'demo_confirmed', 'demo_cancelled'] },
] as const satisfies readonly { id: string; label: string; kinds: readonly NotificationKind[] }[]
type CategoryId = (typeof CATEGORIES)[number]['id'] | 'all'
const categoryOf = (n: AppNotification): CategoryId =>
  CATEGORIES.find((c) => (c.kinds as readonly NotificationKind[]).includes(n.kind))?.id ?? 'account'
const PAGE_SIZE = 10

/** Dashboard → Notifications: this staff member's inbox, and who gets notified about what. */
export function StaffNotificationsPage() {
  const { items, unreadCount, loading, error, markRead, remove, open } = useNotifications()
  const [tab, setTab] = useState<'inbox' | 'settings'>('inbox')
  const [unreadOnly, setUnreadOnly] = useState(false)
  const [category, setCategory] = useState<CategoryId>('all')
  const [page, setPage] = useState(1)
  const pool = unreadOnly ? items.filter((n) => !n.readAt) : items
  // Counts per category (of what the Unread switch leaves), so empty categories can be skipped.
  const counts = useMemo(() => {
    const c = new Map<CategoryId, number>()
    for (const n of pool) c.set(categoryOf(n), (c.get(categoryOf(n)) ?? 0) + 1)
    return c
  }, [pool])
  const filtered = category === 'all' ? pool : pool.filter((n) => categoryOf(n) === category)
  const pages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE))
  const current = Math.min(page, pages)
  const shown = filtered.slice((current - 1) * PAGE_SIZE, current * PAGE_SIZE)
  const pick = (c: CategoryId) => { setCategory(c); setPage(1) }

  return (
    <div>
      <PageBanner
        image={IMG.pool}
        chip={unreadCount ? `${unreadCount} unread` : 'All caught up'}
        eyebrow="Notifications"
        title="Know first,"
        accent="act fast."
        subtitle="Bookings, payments, refunds and reviews for the properties you manage, as they happen."
        aside={<BannerStats items={[
          { label: 'Unread', value: unreadCount },
          { label: 'Latest', value: items.length },
          { label: 'Today', value: items.filter((n) => n.createdAt.slice(0, 10) === new Date().toISOString().slice(0, 10)).length },
        ]} />}
        overlap
      />
      <BannerBar className="flex flex-wrap items-center justify-between gap-2">
        <div role="tablist" aria-label="Notifications" className="flex gap-1">
          {(['inbox', 'settings'] as const).map((t) => (
            <button key={t} type="button" role="tab" aria-selected={tab === t} onClick={() => setTab(t)}
              className={cn('rounded-2xl px-4 py-2.5 text-sm font-semibold transition', tab === t ? 'bg-primary text-white' : 'text-muted hover:bg-surface-2')}>
              {t === 'inbox' ? 'Inbox' : 'Who gets what'}
            </button>
          ))}
        </div>
        {tab === 'inbox' && (
          <div className="flex items-center gap-2 px-2">
            <label className="inline-flex items-center gap-2 text-sm text-muted">
              <input type="checkbox" checked={unreadOnly} onChange={(e) => { setUnreadOnly(e.target.checked); setPage(1) }} className="size-4 accent-primary" />
              Unread only
            </label>
            <Button size="sm" variant="ghost" disabled={!unreadCount} onClick={() => markRead()}><CheckCheck className="size-4" />Mark all read</Button>
          </div>
        )}
      </BannerBar>

      {tab === 'inbox' && !loading && !error && items.length > 0 && (
        <div role="tablist" aria-label="Notification categories" className="mt-6 flex flex-wrap gap-2">
          {[{ id: 'all' as const, label: 'All', count: pool.length }, ...CATEGORIES.map((c) => ({ id: c.id, label: c.label, count: counts.get(c.id) ?? 0 }))]
            .filter((c) => c.id === 'all' || c.count > 0 || category === c.id)
            .map((c) => (
              <button key={c.id} type="button" role="tab" aria-selected={category === c.id} onClick={() => pick(c.id)}
                className={cn('inline-flex items-center gap-2 rounded-full border px-4 py-2 text-sm font-semibold transition',
                  category === c.id ? 'border-primary bg-primary-soft text-primary' : 'border-border text-muted hover:bg-surface-2')}>
                {c.label}
                <span className={cn('rounded-full px-2 py-0.5 text-xs', category === c.id ? 'bg-primary text-white' : 'bg-surface-3 text-muted')}>{c.count}</span>
              </button>
            ))}
        </div>
      )}
      <div className="mt-4">
        {tab === 'settings' ? <SettingsGrid /> : error ? <ErrorNote>{error.message}</ErrorNote>
          : loading ? <Skeleton className="h-64 rounded-3xl" />
          : shown.length === 0 ? (
            <Card className="p-10 text-center">
              <Bell className="mx-auto size-9 text-primary" />
              <p className="mt-3 font-semibold text-strong">{category !== 'all' ? 'Nothing in this category' : unreadOnly ? 'Nothing unread' : 'No notifications yet'}</p>
              <p className="mt-1 text-sm text-muted">New bookings, cancellations, failed payments, refunds and reviews waiting for you appear here live.</p>
            </Card>
          ) : (
            <div className="space-y-4">
              <Card className="space-y-1 p-2">
                {shown.map((n) => <NotificationItem key={n.id} n={n} onOpen={() => open(n)} onRemove={() => remove(n.id)} />)}
              </Card>
              <ListPagination page={current} pageSize={PAGE_SIZE} total={filtered.length} onPageChange={setPage} noun="notifications" />
              {items.length >= 50 && <p className="text-center text-xs text-subtle">Showing your latest 50 notifications.</p>}
            </div>
          )}
      </div>
    </div>
  )
}

function SettingsGrid() {
  const qc = useQueryClient()
  const { data, error, isPending } = useQuery({ queryKey: staffNotificationSettingsKey, queryFn: () => notificationsApi.staffSettings() })
  const save = useMutation({
    mutationFn: (v: { adminId: string; kind: StaffNotificationKind; enabled: boolean }) => notificationsApi.setStaffSetting(v.adminId, v.kind, v.enabled),
    onMutate: (v) => qc.setQueryData<StaffNotificationSettings>(staffNotificationSettingsKey, (old) => old && ({
      ...old, staff: old.staff.map((s) => (s.id === v.adminId ? { ...s, events: { ...s.events, [v.kind]: v.enabled } } : s)),
    })),
    onSuccess: (row: StaffNotificationRow) => qc.setQueryData<StaffNotificationSettings>(staffNotificationSettingsKey, (old) => old && ({
      ...old, staff: old.staff.map((s) => (s.id === row.id ? row : s)),
    })),
    onError: (e) => { toast.fromError(e, 'Could not save the setting'); void qc.invalidateQueries({ queryKey: staffNotificationSettingsKey }) },
  })

  if (error) return <ErrorNote>{error.message}</ErrorNote>
  if (isPending) return <Skeleton className="h-64 rounded-3xl" />
  return (
    <Card className="overflow-hidden">
      <p className="border-b border-border px-5 py-4 text-sm text-muted">
        {data.canEdit
          ? 'Choose which events notify each staff member. Everyone else only ever hears about the properties they manage.'
          : 'The main admin chooses which events notify you. You only hear about the properties you manage.'}
      </p>
      <div className="overflow-x-auto">
        <table className="w-full min-w-[720px] text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wide text-subtle">
              <th className="px-5 py-3 font-semibold">Staff member</th>
              {data.kinds.map((k) => <th key={k} className="px-2 py-3 text-center font-semibold">{NOTIFICATION_KIND_LABEL[k]}</th>)}
            </tr>
          </thead>
          <tbody>
            {data.staff.map((s) => (
              <tr key={s.id} className="border-t border-border">
                <td className="px-5 py-3">
                  <p className="font-semibold text-strong">{s.fullName || s.email}</p>
                  <p className="text-xs text-muted">{s.role === 'main_admin' ? 'Main admin · every property' : `Team · ${s.hotels?.map((h) => h.name).join(', ') || 'no properties yet'}`}</p>
                </td>
                {data.kinds.map((k) => (
                  <td key={k} className="px-2 py-3 text-center">
                    <input type="checkbox" checked={s.events[k]} disabled={!data.canEdit}
                      aria-label={`${NOTIFICATION_KIND_LABEL[k]} for ${s.fullName || s.email}`}
                      onChange={(e) => save.mutate({ adminId: s.id, kind: k, enabled: e.target.checked })}
                      className="size-4 accent-primary disabled:opacity-60" />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  )
}
