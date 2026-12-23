/**
 * In-app notifications (Stage 13), for guests and for staff, each with their own session. Same pattern
 * as api.ts: the Edge Function (RLS scopes every row to its person) plus Supabase Realtime for live
 * delivery, or demo mode over localStorage with window/storage events standing in for Realtime.
 */
import type { RealtimeChannel } from '@supabase/supabase-js'
import { customerAuth, staffAuth } from './auth'
import {
  DEMO_NOTIFICATION_EVENT, demoStaffEvents, readDemoNotifications, readDemoStaff, writeDemoNotifications, writeDemoNotifySetting,
  type DemoNotification,
} from './demo-notifications'
import { demoReleaseUnconfirmed, demoSweepExpiredHolds } from './hold'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured, supabase, supabaseStaff } from './supabase'
import { keysToCamel } from './case'
import {
  STAFF_NOTIFICATION_KINDS, type AppNotification, type NotificationInbox, type StaffNotificationKind, type StaffNotificationRow,
  type StaffNotificationSettings,
} from './types'

export type Audience = 'customer' | 'staff'

export interface NotificationsApi {
  inbox(audience: Audience): Promise<NotificationInbox>
  /** Mark these read, or all of them when ids is omitted. Returns the new unread count. */
  markRead(audience: Audience, ids?: string[]): Promise<number>
  remove(audience: Audience, id: string): Promise<number>
  /** Live: calls onNew for each notification created for this person. Returns the unsubscribe. */
  subscribe(audience: Audience, userId: string, onNew: (n: AppNotification) => void): () => void
  staffSettings(): Promise<StaffNotificationSettings>
  setStaffSetting(adminId: string, kind: StaffNotificationKind, enabled: boolean): Promise<StaffNotificationRow>
}

const authFor = (a: Audience) => (a === 'staff' ? staffAuth : customerAuth)

function signedIn(a: Audience) {
  const user = authFor(a).user
  if (!user) throw new ApiRequestError(401, 'Your session has ended. Sign in again to see your notifications.')
  return user
}
async function token(a: Audience) {
  const t = await authFor(a).token()
  if (!t) throw new ApiRequestError(401, 'Your session has expired. Sign in again.')
  return t
}

/** Rows from Realtime arrive as the database has them (snake_case); the API sends camelCase. One shape. */
export function normalizeNotification(raw: Record<string, unknown>): AppNotification {
  const n = keysToCamel(raw) as unknown as AppNotification
  return { ...n, metadata: n.metadata ?? {} }
}

/* ---------------------------------------------------------------- demo */

const strip = ({ userId: _u, dedupeKey: _d, actorId: _a, ...n }: DemoNotification): AppNotification => n

const localNotifications: NotificationsApi = {
  async inbox(audience) {
    const user = signedIn(audience)
    demoSweepExpiredHolds()
    demoReleaseUnconfirmed()
    const mine = readDemoNotifications().filter((n) => n.userId === user.id)
    return { items: mine.slice(0, 50).map(strip), unreadCount: mine.filter((n) => !n.readAt).length }
  },
  async markRead(audience, ids) {
    const user = signedIn(audience)
    const at = new Date().toISOString()
    const all = readDemoNotifications().map((n) => (n.userId === user.id && !n.readAt && (!ids || ids.includes(n.id)) ? { ...n, readAt: at } : n))
    writeDemoNotifications(all)
    return all.filter((n) => n.userId === user.id && !n.readAt).length
  },
  async remove(audience, id) {
    const user = signedIn(audience)
    const all = readDemoNotifications()
    if (!all.some((n) => n.id === id && n.userId === user.id)) throw new ApiRequestError(404, 'Notification not found (it may already have been cleared)')
    const left = all.filter((n) => n.id !== id)
    writeDemoNotifications(left)
    return left.filter((n) => n.userId === user.id && !n.readAt).length
  },
  subscribe(_audience, userId, onNew) {
    const here = (e: Event) => {
      const n = (e as CustomEvent<DemoNotification>).detail
      if (n.userId === userId) onNew(strip(n))
    }
    // Other tabs: the list grew in localStorage; show what is new for this person.
    const elsewhere = (e: StorageEvent) => {
      if (e.key !== 'roomsville:demo-notifications' || !e.newValue) return
      const before = new Set(((e.oldValue ? JSON.parse(e.oldValue) : []) as DemoNotification[]).map((n) => n.id))
      for (const n of JSON.parse(e.newValue) as DemoNotification[]) if (!before.has(n.id) && n.userId === userId) onNew(strip(n))
    }
    window.addEventListener(DEMO_NOTIFICATION_EVENT, here)
    window.addEventListener('storage', elsewhere)
    return () => { window.removeEventListener(DEMO_NOTIFICATION_EVENT, here); window.removeEventListener('storage', elsewhere) }
  },
  async staffSettings() {
    const me = signedIn('staff')
    const main = me.role === 'main_admin'
    const staff = readDemoStaff().filter((s) => main || s.id === me.id)
    // The signed-in staff member is always listed, even before anything was remembered about them.
    if (!staff.some((s) => s.id === me.id)) staff.push({ id: me.id, email: me.email, name: me.name, role: me.role })
    return {
      kinds: STAFF_NOTIFICATION_KINDS, canEdit: main,
      staff: staff.map((s) => ({ id: s.id, email: s.email, fullName: s.name, role: s.role, hotels: null, events: demoStaffEvents(s.id) })),
    }
  },
  async setStaffSetting(adminId, kind, enabled) {
    const me = signedIn('staff')
    if (me.role !== 'main_admin') throw new ApiRequestError(403, 'Only the main admin can change who gets notified')
    writeDemoNotifySetting(adminId, kind, enabled)
    const row = (await localNotifications.staffSettings()).staff.find((s) => s.id === adminId)
    if (!row) throw new ApiRequestError(404, 'Staff member not found')
    return row
  },
}

/* ---------------------------------------------------------------- supabase */

const supabaseNotifications: NotificationsApi = {
  async inbox(audience) {
    return fetchAPI<NotificationInbox>('/notifications?limit=50', { token: await token(audience) })
  },
  async markRead(audience, ids) {
    const res = await fetchAPI<{ unreadCount: number }>('/notifications/read', { method: 'POST', token: await token(audience), body: ids ? { ids } : {} })
    return res.unreadCount
  },
  async remove(audience, id) {
    const res = await fetchAPI<{ unreadCount: number }>(`/notifications/${encodeURIComponent(id)}`, { method: 'DELETE', token: await token(audience) })
    return res.unreadCount
  },
  subscribe(audience, userId, onNew) {
    const client = audience === 'staff' ? supabaseStaff : supabase
    if (!client) return () => {}
    let channel: RealtimeChannel | null = null
    let stopped = false
    // Realtime checks the row against RLS with this session's token: only the person's own rows arrive.
    void client.auth.getSession().then(({ data }) => {
      if (stopped) return
      if (data.session) client.realtime.setAuth(data.session.access_token)
      channel = client.channel(`notifications:${audience}:${userId}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'notifications', filter: `user_id=eq.${userId}` },
          (payload) => onNew(normalizeNotification(payload.new as Record<string, unknown>)))
        .subscribe((status, err) => {
          if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') console.warn(`Live notifications are unavailable (${status})`, err?.message ?? '')
        })
    })
    return () => { stopped = true; if (channel) void client.removeChannel(channel) }
  },
  async staffSettings() {
    return fetchAPI<StaffNotificationSettings>('/admin/notification-settings', { token: await token('staff') })
  },
  async setStaffSetting(adminId, kind, enabled) {
    return fetchAPI<StaffNotificationRow>('/admin/notification-settings', { method: 'PUT', token: await token('staff'), body: { adminId, kind, enabled } })
  },
}

export const notificationsApi: NotificationsApi = isSupabaseConfigured ? supabaseNotifications : localNotifications

export const notificationsKey = (audience: Audience, userId: string | undefined) => ['notifications', audience, userId ?? 'none'] as const
export const staffNotificationSettingsKey = ['staff', 'notification-settings'] as const

export const NOTIFICATION_KIND_LABEL: Record<StaffNotificationKind, string> = {
  booking_confirmed: 'New bookings', booking_pending: 'Bookings to confirm (call the guest)', booking_cancelled: 'Cancellations', payment_failed: 'Failed payments', hold_expired: 'Holds expired before payment',
  refund_processed: 'Refunds sent', refund_failed: 'Refunds failed', review_pending: 'Reviews to check', enquiry_received: 'Contact form enquiries',
  calendar_clash: 'Double bookings with other sites', calendar_failed: 'Calendars that stop syncing',
}
