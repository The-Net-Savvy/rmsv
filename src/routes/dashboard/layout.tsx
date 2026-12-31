import { useState } from 'react'
import { Link, Outlet, useNavigate, useRouterState } from '@tanstack/react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { hotelsQuery } from '../../lib/content-queries'
import {
  Bell, BedDouble, Building2, ListChecks, CalendarDays, Compass, Database, LayoutDashboard, LogOut, MessageSquareQuote, Palette, MapPin, RotateCcw, Users,
  Banknote, Brush, CreditCard, Ellipsis, Globe, KeyRound, PhoneCall, Settings, UsersRound,
} from 'lucide-react'
import { NotificationBell } from '../../components/NotificationBell'
import { TrialBanner, TrialEnded, useTrialLocked } from '../../components/admin/TrialNotice'
import { Avatar, Logo, ThemeToggle } from '../../components/ui'
import { api, backendMode } from '../../lib/api'
import { resetDemoContent } from '../../lib/content-api'
import { resetDemoAdmin } from '../../lib/demo-admin'
import { resetDemoCms } from '../../lib/cms-api'
import { resetDemoOrganizations } from '../../lib/platform-api'
import { resetDemoPreviews } from '../../lib/preview-api'
import { resetDemoRegistrations } from '../../lib/register-api'
import { resetDemoCallRequests } from '../../lib/demo-requests-api'
import { resetDemoBilling } from '../../lib/billing-api'
import { brandTokens, DEFAULT_BRAND } from '../../lib/theme-tokens'
import { useStaffAuth } from '../../lib/auth'
import { useStaffPermissions } from '../../lib/permissions'
import { NotificationProvider } from '../../lib/notifications'
import { cn } from '../../lib/utils'
import { toast } from '../../lib/toast'

const NAV = [
  { to: '/dashboard/platform', label: 'Platform', icon: Globe, exact: false },
  { to: '/dashboard', label: 'Overview', icon: LayoutDashboard, exact: true },
  { to: '/dashboard/rooms', label: 'Rooms', icon: BedDouble, exact: false },
  { to: '/dashboard/bookings', label: 'Bookings', icon: CalendarDays, exact: false },
  { to: '/dashboard/guests', label: 'Guests', icon: Users, exact: false },
  { to: '/dashboard/earnings', label: 'Earnings', icon: Banknote, exact: false },
  { to: '/dashboard/hotels', label: 'Properties', icon: Building2, exact: false },
  { to: '/dashboard/reviews', label: 'Reviews', icon: MessageSquareQuote, exact: false },
  { to: '/dashboard/brand-content', label: 'Brand & content', icon: Brush, exact: false },
  { to: '/dashboard/team', label: 'Team', icon: UsersRound, exact: false },
  { to: '/dashboard/notifications', label: 'Notifications', icon: Bell, exact: false },
  { to: '/dashboard/reference', label: 'Reference data', icon: ListChecks, exact: false },
  { to: '/dashboard/settings', label: 'Settings', icon: Settings, exact: false },
  { to: '/dashboard/billing', label: 'Billing', icon: CreditCard, exact: false },
  { to: '/dashboard/demo', label: 'Book a demo', icon: PhoneCall, exact: false },
] as const

/** The phone tab bar shows the first four; the rest sit behind "More". */
const FIRST = 4

export function DashboardLayout() {
  const { user, logout } = useStaffAuth()
  // Stage 18.3: earnings are for owners and managers (Postgres refuses front desk anyway).
  const can = useStaffPermissions()
  // Stage 18.8: the platform panel is the super admin's alone.
  // Owners book demo calls; the super admin schedules them in Platform.
  const ownsOrg = !can.isSuperAdmin && (user?.organizations ?? []).some((o) => o.role === 'owner')
  const NAV_FOR_ME = NAV.filter((n) => (n.to !== '/dashboard/earnings' || can.canSeeEarnings) && (n.to !== '/dashboard/platform' || can.isSuperAdmin)
    && (n.to !== '/dashboard/demo' || ownsOrg)
    // Billing is the owners' (the demo manager previews it in demo mode).
    && (n.to !== '/dashboard/billing' || ownsOrg || (backendMode === 'local' && can.isSuperAdmin))
    // Brand & content is Roomsville's own site (the super admin's); hotels edit theirs on each hotel's Website card.
    && (n.to !== '/dashboard/brand-content' || can.isSuperAdmin)
    // Website managers see only their hotels (each opens on its Website card).
    && (!can.websiteOnly || n.to === '/dashboard/hotels'))
    // A shortlet has units, not rooms.
    .map((n) => (n.to === '/dashboard/rooms' ? { ...n, label: can.words.Rooms, icon: can.shortlet ? KeyRound : n.icon } : n))
  const MAIN_NAV = NAV_FOR_ME.slice(0, FIRST)
  const MORE_NAV = NAV_FOR_ME.slice(FIRST)
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [resetting, setResetting] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const pathname = useRouterState({ select: (st) => st.location.pathname })
  const inMore = MORE_NAV.some(({ to }) => pathname === to || pathname.startsWith(to + '/'))
  // Stage 18.10: every organization's free trial has run out.
  const trialLocked = useTrialLocked()

  async function signOut() {
    await logout()
    navigate({ to: '/admin/login' })
  }

  async function resetData() {
    if (!api.resetDemoData) return
    setResetting(true)
    try {
      await api.resetDemoData()
      resetDemoContent()
      resetDemoAdmin()
      resetDemoCms()
      resetDemoOrganizations()
      resetDemoCallRequests(); resetDemoBilling(); resetDemoPreviews(); resetDemoRegistrations()
      brandTokens.setSite(DEFAULT_BRAND)
      await qc.invalidateQueries()
      toast.info('Demo data reset', { description: 'Rooms, guests, bookings, property content, brand, pages and blog are back to the starting set.' })
    } catch (err) {
      toast.fromError(err, 'Could not reset the demo data')
    } finally {
      setResetting(false)
    }
  }

  return (
    <NotificationProvider audience="staff">
    <div className="min-h-screen lg:pl-72">
      {/* Sidebar */}
      <aside className="fixed inset-y-0 left-0 z-30 hidden w-72 flex-col p-4 lg:flex">
        <div className="flex h-full flex-col rounded-[32px] bg-surface p-5 shadow-card">
          <Link to="/" className="px-1"><Logo /></Link>
          <nav className="-mx-1 mt-8 min-h-0 space-y-1.5 overflow-y-auto px-1">
            {NAV_FOR_ME.map(({ to, label, icon: Icon, exact }) => (
              <Link
                key={to}
                to={to}
                activeOptions={{ exact }}
                className="group flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-medium text-muted transition hover:bg-surface-2 hover:text-strong data-[status=active]:bg-primary data-[status=active]:text-white data-[status=active]:shadow-[0_12px_24px_-12px_var(--color-primary)]"
              >
                <Icon className="size-5" /> {label}
              </Link>
            ))}
          </nav>
          <Link
            to="/dashboard/design"
            className="mt-6 flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-medium text-muted transition hover:bg-surface-2 hover:text-strong data-[status=active]:bg-primary-soft data-[status=active]:text-primary"
          >
            <Palette className="size-5" /> Design system
          </Link>

          <div className="mt-auto space-y-3">
            {/* Demo mode only: on a real site where data is saved is a developer's detail, not the hotel's. */}
            {backendMode !== 'supabase' && <div className="rounded-2xl bg-surface-2 p-4 text-xs text-muted">
              <p className="flex items-center gap-2 font-semibold text-text">
                <Database className="size-4 text-primary" /> Local demo data
              </p>
              <p className="mt-1.5 leading-relaxed">Changes are saved in this browser only.</p>
              {api.resetDemoData && (
                <button onClick={resetData} disabled={resetting} className="mt-3 inline-flex items-center gap-1.5 font-semibold text-accent hover:text-accent disabled:opacity-50">
                  <RotateCcw className={cn('size-3.5', resetting && 'animate-spin')} /> Reset demo data
                </button>
              )}
            </div>}
            <div className="flex items-center gap-3 rounded-2xl border border-border p-3">
              <Avatar name={user?.name ?? 'User'} className="size-10 rounded-xl" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold text-text">{user?.name}</p>
                <p className="truncate text-xs text-subtle">{user?.email}</p>
              </div>
              <button onClick={signOut} aria-label="Sign out" title="Sign out" className="grid size-9 place-items-center rounded-xl text-subtle hover:bg-surface-3 hover:text-text">
                <LogOut className="size-4" />
              </button>
            </div>
          </div>
        </div>
      </aside>

      {/* Top bar */}
      <header className="sticky top-0 z-20 bg-bg/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <Link to="/" className="lg:hidden"><Logo /></Link>
          <BusinessBadge />
          <div className="flex items-center gap-2">
            <span className="hidden text-sm text-subtle sm:block">
              {new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}
            </span>
            <ThemeToggle />
            <Link to="/dashboard/design" aria-label="Design system" title="Design system"
              className="grid size-11 shrink-0 place-items-center rounded-2xl border border-border bg-surface text-muted transition hover:border-border-strong hover:text-strong lg:hidden">
              <Palette className="size-5" />
            </Link>
            <NotificationBell allTo="/dashboard/notifications" />
            <button onClick={signOut} className="lg:hidden" aria-label="Sign out" title="Sign out">
              <Avatar name={user?.name ?? 'User'} />
            </button>
          </div>
        </div>
      </header>

      <main className="mx-auto max-w-6xl px-4 pb-32 pt-2 sm:px-8 lg:pb-12">
        {/* Locked: only Billing stays open, so an owner can pay to reopen everything. */}
        {trialLocked && !pathname.startsWith('/dashboard/billing') ? <TrialEnded onSignOut={signOut} /> : <><TrialBanner /><Outlet /></>}
      </main>

      {/* Mobile bottom bar — the first four sections plus "More" for the rest */}
      {moreOpen && (
        <div className="fixed inset-0 z-30 lg:hidden" onClick={() => setMoreOpen(false)}>
          <div
            id="dashboard-more"
            className="absolute inset-x-4 bottom-24 rounded-3xl border border-border bg-surface p-2 shadow-soft"
            onClick={(e) => e.stopPropagation()}
          >
            {MORE_NAV.map(({ to, label, icon: Icon, exact }) => (
              <Link
                key={to}
                to={to}
                activeOptions={{ exact }}
                onClick={() => setMoreOpen(false)}
                className="flex items-center gap-3 rounded-2xl px-4 py-3 text-sm font-medium text-muted transition hover:bg-surface-2 hover:text-strong data-[status=active]:bg-primary-soft data-[status=active]:text-primary"
              >
                <Icon className="size-5" /> {label}
              </Link>
            ))}
          </div>
        </div>
      )}
      <nav className="fixed inset-x-4 bottom-4 z-30 flex items-center justify-around rounded-[28px] bg-surface px-2 py-3 shadow-soft lg:hidden">
        {MAIN_NAV.map(({ to, label, icon: Icon, exact }, i) => (
          <Link
            key={to}
            to={to}
            activeOptions={{ exact }}
            aria-label={label}
            onClick={() => setMoreOpen(false)}
            className="grid size-11 place-items-center rounded-full text-subtle transition data-[status=active]:bg-primary data-[status=active]:text-white"
          >
            {i === 0 ? <Compass className="size-5" strokeWidth={2.4} /> : <Icon className="size-5" />}
          </Link>
        ))}
        <button
          type="button"
          aria-label="More sections"
          aria-expanded={moreOpen}
          aria-controls="dashboard-more"
          onClick={() => setMoreOpen((o) => !o)}
          className={cn(
            'grid size-11 place-items-center rounded-full text-subtle transition',
            (moreOpen || inMore) && 'bg-primary text-white',
          )}
        >
          <Ellipsis className="size-5" />
        </button>
      </nav>
    </div>
    </NotificationProvider>
  )
}

/**
 * The business this dashboard belongs to: the organization's name (or its one hotel's) with the hotel's logo,
 * instead of the platform's name. The super admin without an organization sees the platform.
 */
function BusinessBadge() {
  const { user } = useStaffAuth()
  const { data: hotels } = useQuery(hotelsQuery())
  // The super admin sees every hotel on Roomsville, so the first one (or the only one) isn't their business.
  if (user?.role === 'main_admin') {
    return (
      <span className="hidden items-center gap-2 rounded-2xl border border-border bg-surface px-3 py-2 text-sm font-semibold text-text lg:inline-flex">
        <Globe className="size-4 shrink-0 text-primary" /> Roomsville platform
      </span>
    )
  }
  const org = user?.organizations?.[0]
  const withLogo = hotels?.find((h) => h.logoUrl)
  const name = hotels?.length === 1 ? hotels[0]!.name : org?.name ?? hotels?.[0]?.name ?? 'Your properties'
  return (
    <span className="hidden max-w-xs items-center gap-2 rounded-2xl border border-border bg-surface px-3 py-2 text-sm font-semibold text-text lg:inline-flex">
      {withLogo?.logoUrl
        ? <img src={withLogo.logoUrl} alt="" className="size-7 shrink-0 rounded-lg object-contain" />
        : <MapPin className="size-4 shrink-0 text-accent" />}
      <span className="truncate">{name}</span>
    </span>
  )
}
