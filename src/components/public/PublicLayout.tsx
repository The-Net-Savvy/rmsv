import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link, Outlet } from '@tanstack/react-router'
import { Heart, Hotel, Mail, MapPin, Phone, Rows3, Sparkles, UserRound, X } from 'lucide-react'
import { Logo, ThemeToggle } from '../ui'
import { useAuth } from '../../lib/auth'
import { NotificationProvider } from '../../lib/notifications'
import { NotificationBell } from '../NotificationBell'
import { useCompare } from '../../lib/compare'
import { useWishlist } from '../../lib/wishlist'
import { cn } from '../../lib/utils'
import { contactQuery } from '../../lib/public-queries'

const PROMO_KEY = 'roomsville:promo:dismissed:v1'

function PromoBanner() {
  const [hidden, setHidden] = useState(() => { try { return localStorage.getItem(PROMO_KEY) === '1' } catch { return false } })
  if (hidden) return null
  return (
    <div className="bg-primary text-white">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-2 text-sm sm:px-8">
        <Sparkles className="size-4 shrink-0" />
        <p className="flex-1">
          New: compare rooms side by side and save hotels to your wishlist.{' '}
          <Link to="/hotels" className="font-semibold underline underline-offset-2">Start browsing</Link>
        </p>
        <button type="button" aria-label="Dismiss announcement" className="grid size-7 place-items-center rounded-full hover:bg-white/15"
          onClick={() => { setHidden(true); try { localStorage.setItem(PROMO_KEY, '1') } catch { /* ignore */ } }}>
          <X className="size-4" />
        </button>
      </div>
    </div>
  )
}

function Count({ n }: { n: number }) {
  if (!n) return null
  return <span className="grid min-w-5 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-bold leading-5 text-white">{n}</span>
}

const navLink = 'inline-flex items-center gap-2 rounded-2xl px-2 py-2.5 sm:px-3 text-sm font-medium text-muted transition hover:bg-surface hover:text-strong data-[status=active]:text-primary'

export function PublicLayout() {
  const { user } = useAuth()
  const { ids: saved } = useWishlist()
  const { ids: comparing } = useCompare()

  return (
    <NotificationProvider audience="customer">
    <div className="flex min-h-screen flex-col">
      <PromoBanner />
      <header className="sticky top-0 z-30 border-b border-border/60 bg-bg/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center gap-1 px-4 py-3 sm:gap-2 sm:px-8">
          <Link to="/" className="mr-auto"><Logo /></Link>
          <nav aria-label="Main" className="flex items-center gap-1">
            <Link to="/hotels" className={navLink} aria-label="Hotels"><Hotel className="size-4" /><span className="hidden sm:inline">Hotels</span></Link>
            <Link to="/compare" className={navLink} aria-label={`Compare rooms${comparing.length ? ` (${comparing.length})` : ''}`}>
              <Rows3 className="size-4" /><span className="hidden sm:inline">Compare</span><Count n={comparing.length} />
            </Link>
            <Link to="/wishlist" className={navLink} aria-label={`Wishlist${saved.length ? ` (${saved.length})` : ''}`}>
              <Heart className="size-4" /><span className="hidden sm:inline">Wishlist</span><Count n={saved.length} />
            </Link>
          </nav>
          {/* On phones a signed-in guest has the bell instead; the theme is also under Account → Settings. */}
          <ThemeToggle className={user ? 'max-sm:hidden' : undefined} />
          {user && <NotificationBell allTo="/account/notifications" />}
          {user ? (
            <Link to="/account" aria-label="Your account" className="inline-flex h-11 items-center gap-2 rounded-2xl border border-border bg-surface px-3 text-sm font-semibold text-text hover:border-border-strong">
              <UserRound className="size-4" /><span className="hidden max-w-28 truncate md:inline">{user.name.split(' ')[0]}</span>
            </Link>
          ) : (
            <Link to="/login" search={{ redirect: typeof window !== 'undefined' ? location.pathname + location.search : undefined }}
              className="inline-flex h-11 items-center rounded-2xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">
              Sign in
            </Link>
          )}
        </div>
      </header>
      <main className="flex-1">
        <Outlet />
      </main>
      <Footer />
    </div>
    </NotificationProvider>
  )
}

function Footer() {
  const col = 'space-y-2 text-sm'
  const a = 'text-muted hover:text-strong'
  const { data: contact } = useQuery(contactQuery())
  const hasContact = !!(contact && (contact.email || contact.phone || contact.address))
  return (
    <footer className="mt-16 border-t border-border bg-surface">
      <div className="mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:grid-cols-2 sm:px-8 lg:grid-cols-4">
        <div className="space-y-3">
          <Logo />
          <p className="max-w-xs text-sm text-muted">Hand-picked hotels across Europe, Africa and the Indian Ocean.</p>
        </div>
        <div className={col}>
          <p className="font-semibold text-strong">Explore</p>
          <p><Link to="/hotels" className={a}>All hotels</Link></p>
          <p><Link to="/compare" className={a}>Compare rooms</Link></p>
          <p><Link to="/wishlist" className={a}>Your wishlist</Link></p>
          <p><Link to="/booking" search={{}} className={a}>Find a booking</Link></p>
        </div>
        <div className={col}>
          <p className="font-semibold text-strong">Your account</p>
          <p><Link to="/login" className={a}>Sign in</Link></p>
          <p><Link to="/register" className={a}>Create an account</Link></p>
          <p><Link to="/account" className={a}>Profile</Link></p>
        </div>
        <div className={col}>
          <p className="font-semibold text-strong">{hasContact ? 'Contact' : 'Hotel partners'}</p>
          {contact?.email && <p><a href={`mailto:${contact.email}`} className={cn(a, 'inline-flex items-center gap-2')}><Mail className="size-4" />{contact.email}</a></p>}
          {contact?.phone && <p><a href={`tel:${contact.phone.replace(/[^+\d]/g, '')}`} className={cn(a, 'inline-flex items-center gap-2')}><Phone className="size-4" />{contact.phone}</a></p>}
          {contact?.address && <p className="inline-flex items-start gap-2 text-muted"><MapPin className="mt-0.5 size-4 shrink-0" />{contact.address}</p>}
          <p><Link to="/admin/login" className={a}>Staff sign-in</Link></p>
        </div>
      </div>
      <p className={cn('border-t border-border px-4 py-4 text-center text-xs text-subtle')}>© {new Date().getFullYear()} Roomsville</p>
    </footer>
  )
}
