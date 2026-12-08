import { Link, Outlet, useNavigate } from '@tanstack/react-router'
import { Bell, CalendarDays, CreditCard, Heart, LayoutDashboard, LogOut, ReceiptText, Settings, Trash2, UserRound, type LucideIcon } from 'lucide-react'
import { Avatar, TierBadge } from '../../components/ui'
import { useAuth } from '../../lib/auth'
import { useDocumentTitle, useSite } from '../../lib/site'
import { toast } from '../../lib/toast'
import { cn } from '../../lib/utils'

type AccountPath = '/account' | '/account/bookings' | '/account/transactions' | '/account/wishlist' | '/account/payment-methods'
  | '/account/notifications' | '/account/settings' | '/account/delete'

const NAV: { to: AccountPath; label: string; icon: LucideIcon; exact?: boolean }[] = [
  { to: '/account', label: 'Profile', icon: UserRound, exact: true },
  { to: '/account/bookings', label: 'My bookings', icon: CalendarDays },
  { to: '/account/transactions', label: 'Transactions', icon: ReceiptText },
  { to: '/account/wishlist', label: 'Wishlist', icon: Heart },
  { to: '/account/payment-methods', label: 'Payment methods', icon: CreditCard },
  { to: '/account/notifications', label: 'Notifications', icon: Bell },
  { to: '/account/settings', label: 'Settings', icon: Settings },
]

const item = 'flex shrink-0 items-center gap-2.5 rounded-2xl px-3.5 py-2.5 text-sm font-medium transition'
const idle = 'text-muted hover:bg-hover hover:text-text'
const active = 'bg-primary-soft text-primary'

/** The guest's own area: a sidebar (a scrolling row on phones) and the page. Guarded in the router. */
export function UserLayout() {
  const { user, logout, isAdmin } = useAuth()
  const navigate = useNavigate()
  if (!user) return null

  async function signOut() {
    // Leave the guarded page first, or the guard sends us to /login when the session clears.
    await navigate({ to: '/' })
    await logout()
    toast.info('Signed out')
  }

  return (
    <div className="mx-auto grid w-full max-w-7xl grid-cols-[minmax(0,1fr)] gap-6 px-4 pb-12 pt-6 sm:px-8 lg:grid-cols-[260px_minmax(0,1fr)] lg:pt-8">
      <aside className="lg:sticky lg:top-24 lg:self-start">
        <div className="hidden items-center gap-3 rounded-3xl border border-border bg-surface p-4 lg:flex">
          <Avatar name={user.name} className="size-12 rounded-2xl text-base" />
          <div className="min-w-0">
            <p className="truncate font-semibold text-strong">{user.name}</p>
            <p className="truncate text-xs text-muted">{user.email}</p>
            {user.profile?.tier && <div className="mt-1.5"><TierBadge tier={user.profile.tier} /></div>}
          </div>
        </div>
        <nav aria-label="Your account" className="-mx-4 flex gap-1 overflow-x-auto px-4 pb-1 lg:mx-0 lg:mt-4 lg:flex-col lg:overflow-visible lg:px-0">
          {NAV.map(({ to, label, icon: Icon, exact }) => (
            <Link key={to} to={to} activeOptions={{ exact: !!exact }} className={item}
              activeProps={{ className: active, 'aria-current': 'page' }} inactiveProps={{ className: idle }}>
              <Icon className="size-4" /> {label}
            </Link>
          ))}
          <div className="hidden lg:my-2 lg:block lg:border-t lg:border-border" />
          {isAdmin && (
            <Link to="/dashboard" className={cn(item, idle)}><LayoutDashboard className="size-4" /> Staff dashboard</Link>
          )}
          <button type="button" onClick={signOut} className={cn(item, idle, 'text-left')}><LogOut className="size-4" /> Sign out</button>
          <Link to="/account/delete" className={item} activeProps={{ className: 'bg-danger-soft text-danger', 'aria-current': 'page' }}
            inactiveProps={{ className: 'text-danger/80 hover:bg-danger-soft hover:text-danger' }}>
            <Trash2 className="size-4" /> Delete profile
          </Link>
        </nav>
      </aside>
      <main className="min-w-0">
        <Outlet />
      </main>
    </div>
  )
}

/** Heading for an account page. */
/**
 * An account page's heading. With `page`, the title and intro come from Brand & content (app pages, Stage 15);
 * `title` and `subtitle` are the fallback when the site content is unavailable.
 */
export function AccountHeading({ page, children, ...fallback }: { page?: string; title: string; subtitle?: string; children?: React.ReactNode }) {
  const site = useSite()
  const { title, subtitle } = page ? site.page(page, fallback) : { title: fallback.title, subtitle: fallback.subtitle ?? '' }
  useDocumentTitle(title)
  return (
    <div className="mb-6 flex flex-wrap items-end justify-between gap-3">
      <div>
        <h1 className="text-2xl font-bold tracking-tight text-strong">{title}</h1>
        {subtitle && <p className="mt-1 text-sm text-muted">{subtitle}</p>}
      </div>
      {children}
    </div>
  )
}
