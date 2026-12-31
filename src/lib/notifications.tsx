/**
 * NotificationContext (Stage 13): the signed-in person's inbox for one audience (guest or staff),
 * kept live. New notifications arrive through Realtime (or the demo events), go into the inbox and pop
 * a toast, unless metadata.suppressToast says the page already told them.
 */
import { createContext, useCallback, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { customerAuth, staffAuth, useAuth, useStaffAuth } from './auth'
import { rememberDemoStaff, setDemoActors } from './demo-notifications'
import { notificationsApi, notificationsKey, type Audience } from './notifications-api'
import { isSupabaseConfigured } from './supabase'
import { toast, type ToastKind } from './toast'
import type { AppNotification, NotificationInbox, NotificationKind } from './types'

interface NotificationState {
  audience: Audience
  items: AppNotification[]
  unreadCount: number
  loading: boolean
  error: Error | null
  markRead: (ids?: string[]) => void
  remove: (id: string) => void
  open: (n: AppNotification) => void
}

const Ctx = createContext<NotificationState | null>(null)

const TONE: Record<NotificationKind, ToastKind> = {
  booking_confirmed: 'success', booking_pending: 'info', booking_updated: 'info', stay_completed: 'success', booking_cancelled: 'warning', payment_failed: 'error', hold_expired: 'warning',
  refund_processed: 'success', refund_failed: 'error', review_pending: 'info', review_published: 'success', review_hidden: 'warning', enquiry_received: 'info', property_submitted: 'info',
  property_approved: 'success', property_suspended: 'warning', property_reactivated: 'success',
  trial_ending: 'warning', trial_ended: 'error', trial_removal_held: 'warning', subscription_active: 'success',
  subscription_ending: 'warning', subscription_ended: 'error', subscription_locked: 'error',
  calendar_clash: 'error', calendar_failed: 'warning',
  domain_requested: 'info', domain_connected: 'success',
  demo_requested: 'info', demo_confirmed: 'success', demo_cancelled: 'info',
}

export function NotificationProvider({ audience, children }: { audience: Audience; children: ReactNode }) {
  const guest = useAuth().user
  const staff = useStaffAuth().user
  const user = audience === 'staff' ? staff : guest
  const qc = useQueryClient()
  const navigate = useNavigate()
  const key = notificationsKey(audience, user?.id)

  // Demo mode: who is acting in this tab (for suppressToast), and which staff exist to be notified.
  useEffect(() => {
    if (isSupabaseConfigured) return
    // The person acting in this tab is the one whose pages are open: guest pages → the guest, dashboard → staff.
    const actor = audience === 'staff' ? staffAuth.user?.id : customerAuth.user?.id
    setDemoActors(actor ? [actor] : [])
    if (staff) rememberDemoStaff({ id: staff.id, email: staff.email, name: staff.name, role: staff.role })
  }, [audience, guest?.id, staff])

  const query = useQuery({ queryKey: key, queryFn: () => notificationsApi.inbox(audience), enabled: !!user, refetchOnWindowFocus: true })

  const open = useCallback((n: AppNotification) => {
    if (!n.readAt) {
      qc.setQueryData<NotificationInbox>(key, (old) => old && ({
        items: old.items.map((x) => (x.id === n.id ? { ...x, readAt: new Date().toISOString() } : x)), unreadCount: Math.max(0, old.unreadCount - 1),
      }))
      void notificationsApi.markRead(audience, [n.id]).catch(() => qc.invalidateQueries({ queryKey: key }))
    }
    // `href` keeps a query string in the link (e.g. /dashboard/brand-content?tab=enquiries).
    if (n.link) void navigate({ href: n.link })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audience, user?.id])

  useEffect(() => {
    if (!user) return
    return notificationsApi.subscribe(audience, user.id, (n) => {
      qc.setQueryData<NotificationInbox>(key, (old) => old && !old.items.some((x) => x.id === n.id)
        ? { items: [n, ...old.items].slice(0, 50), unreadCount: old.unreadCount + (n.readAt ? 0 : 1) } : old)
      // Whatever the event changed (a booking, a review queue) is stale now.
      void qc.invalidateQueries({ queryKey: audience === 'staff' ? ['staff'] : ['account', user.id] })
      if (audience === 'staff') {
        const stale = n.kind === 'enquiry_received' ? ['enquiries'] : n.kind.startsWith('property_') ? ['hotels'] : ['bookings', 'guests']
        for (const k of stale) void qc.invalidateQueries({ queryKey: [k] })
      }
      if (n.metadata.suppressToast) return
      toast[TONE[n.kind]](n.title, {
        description: n.body,
        ...(n.link ? { action: { label: 'View', onClick: () => open(n) } } : {}),
      })
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [audience, user?.id])

  const markRead = useMutation({
    mutationFn: (ids?: string[]) => notificationsApi.markRead(audience, ids),
    onMutate: (ids) => qc.setQueryData<NotificationInbox>(key, (old) => old && ({
      items: old.items.map((x) => (!ids || ids.includes(x.id) ? { ...x, readAt: x.readAt ?? new Date().toISOString() } : x)),
      unreadCount: ids ? old.items.filter((x) => !x.readAt && !ids.includes(x.id)).length : 0,
    })),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.fromError(e, 'Could not mark notifications read'),
  })
  const remove = useMutation({
    mutationFn: (id: string) => notificationsApi.remove(audience, id),
    onMutate: (id) => qc.setQueryData<NotificationInbox>(key, (old) => old && ({
      items: old.items.filter((x) => x.id !== id), unreadCount: old.items.filter((x) => !x.readAt && x.id !== id).length,
    })),
    onSettled: () => qc.invalidateQueries({ queryKey: key }),
    onError: (e) => toast.fromError(e, 'Could not clear the notification'),
  })

  const value = useMemo<NotificationState>(() => ({
    audience,
    items: query.data?.items ?? [],
    unreadCount: query.data?.unreadCount ?? 0,
    loading: !!user && query.isPending,
    error: query.error,
    markRead: (ids) => markRead.mutate(ids),
    remove: (id) => remove.mutate(id),
    open,
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [audience, query.data, query.isPending, query.error, user?.id, open])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useNotifications() {
  const v = useContext(Ctx)
  if (!v) throw new Error('useNotifications needs a NotificationProvider')
  return v
}
