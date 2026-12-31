import { createContext, useContext, useLayoutEffect, useState } from 'react'
import { Link, Outlet } from '@tanstack/react-router'
import { BedDouble, Heart, Hotel, Mail, MapPin, Menu, Phone, Rows3, Sparkles, UserRound, X } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import { Logo, ThemeToggle } from '../ui'
import { useAuth } from '../../lib/auth'
import { NotificationProvider } from '../../lib/notifications'
import { NotificationBell } from '../NotificationBell'
import { useCompare } from '../../lib/compare'
import { useWishlist } from '../../lib/wishlist'
import { cn } from '../../lib/utils'
import { useSite } from '../../lib/site'
import { SmartLink } from './SmartLink'
import { SocialLinks } from './SocialLinks'
import { PrivateNotice } from './PrivateNotice'
import { usePropertySite } from '../../lib/property-site'
import { publicHotelQuery } from '../../lib/public-queries'
import { hrefOn, isCataloguePath, site as tenant } from '../../lib/tenant'

const PROMO_KEY = 'roomsville:promo:dismissed'

/** The promo banner from Brand & content. Dismissing hides this version; a new message shows again. */
function PromoBanner({ ownHeader }: { ownHeader: boolean }) {
  const { site } = useSite()
  const promo = site.promo
  const [dismissed, setDismissed] = useState(() => { try { return Number(localStorage.getItem(PROMO_KEY)) || 0 } catch { return 0 } })
  if (!promo.enabled || !promo.message.trim() || dismissed >= promo.version) return null
  // A promo for the all-hotels catalogue has nothing to point at where it is off (Stage 18.6). A property's own
  // site never shows Roomsville's promo (useSite switches it off there).
  // Roomsville's own home speaks to owners, so a promo for guests waits for the marketplace pages.
  if ((!tenant.catalogue || (ownHeader && tenant.kind === 'marketing')) && promo.linkHref && isCataloguePath(promo.linkHref)) return null
  return (
    <div className="bg-primary text-white">
      <div className="mx-auto flex max-w-7xl items-center gap-3 px-4 py-2 text-sm sm:px-8">
        <Sparkles className="size-4 shrink-0" />
        <p className="flex-1">
          {promo.message}{' '}
          {promo.linkHref && promo.linkLabel && (
            <SmartLink href={promo.linkHref} className="font-semibold underline underline-offset-2">{promo.linkLabel}</SmartLink>
          )}
        </p>
        <button type="button" aria-label="Dismiss announcement" className="grid size-7 place-items-center rounded-full hover:bg-white/15"
          onClick={() => { setDismissed(promo.version); try { localStorage.setItem(PROMO_KEY, String(promo.version)) } catch { /* ignore */ } }}>
          <X className="size-4" />
        </button>
      </div>
    </div>
  )
}

function Count({ n }: { n: number }) {
  if (!n) return null
  // On phones it sits on the icon's corner, so a full compare list doesn't push the header wider.
  return (
    <span className="grid min-w-5 place-items-center rounded-full bg-accent px-1.5 text-[11px] font-bold leading-5 text-white max-sm:absolute max-sm:right-0 max-sm:top-0.5 max-sm:min-w-4 max-sm:px-1 max-sm:text-[10px] max-sm:leading-4">{n}</span>
  )
}

/**
 * A page that brings its own header (the marketing home, 18.9) calls useOwnHeader() and the layout leaves its
 * header out while that page is showing. The promo banner and footer stay.
 */
const OwnHeaderContext = createContext<(own: boolean) => void>(() => {})
export function useOwnHeader() {
  const set = useContext(OwnHeaderContext)
  useLayoutEffect(() => { set(true); return () => set(false) }, [set])
}

const navLink = 'relative inline-flex items-center gap-2 rounded-2xl px-1.5 py-2.5 min-[375px]:px-2 sm:px-3 text-sm font-medium text-muted transition hover:bg-surface hover:text-strong data-[status=active]:text-primary'

export function PublicLayout() {
  const { user } = useAuth()
  const { ids: saved } = useWishlist()
  const { ids: comparing } = useCompare()
  const [ownHeader, setOwnHeader] = useState(false)
  const property = usePropertySite()

  return (
    <NotificationProvider audience="customer">
    {/* A hotel's own site is white (its surface colour), not the grey page colour: the theme's bg follows. */}
    <div className={cn('flex min-h-screen flex-col', property && 'bg-bg [--color-bg:var(--color-surface)]')}>
      <PromoBanner ownHeader={ownHeader} />
      {!ownHeader && property && <PropertyHeader comparing={comparing.length} saved={saved.length} />}
      {!ownHeader && !property && <header className="sticky top-0 z-30 border-b border-border/60 bg-bg/85 backdrop-blur-xl">
        <div className="mx-auto flex max-w-7xl items-center gap-1 px-4 py-3 sm:gap-2 sm:px-8">
          <Link to="/" className="mr-auto min-w-0"><Logo /></Link>
          {tenant.hotelPages && <nav aria-label="Main" className="flex items-center sm:gap-1">
            <Link to="/hotels" className={navLink} aria-label="Properties"><Hotel className="size-4" /><span className="hidden sm:inline">Properties</span></Link>
            <Link to="/compare" className={navLink} aria-label={`Compare rooms${comparing.length ? ` (${comparing.length})` : ''}`}>
              <Rows3 className="size-4" /><span className="hidden sm:inline">Compare</span><Count n={comparing.length} />
            </Link>
            <Link to="/wishlist" className={navLink} aria-label={`Wishlist${saved.length ? ` (${saved.length})` : ''}`}>
              <Heart className="size-4" /><span className="hidden sm:inline">Wishlist</span><Count n={saved.length} />
            </Link>
          </nav>}
          {/* On phones a signed-in guest has the bell instead; the theme is also under Account → Settings. */}
          <ThemeToggle className={user || tenant.kind === 'marketing' ? 'max-sm:hidden' : undefined} />
          {user && <NotificationBell allTo="/account/notifications" />}
          {user ? (
            <Link to="/account" aria-label="Your account" className="inline-flex h-11 items-center gap-2 rounded-2xl border border-border bg-surface px-3 text-sm font-semibold text-text hover:border-border-strong">
              <UserRound className="size-4" /><span className="hidden max-w-28 truncate md:inline">{user.name.split(' ')[0]}</span>
            </Link>
          ) : tenant.kind === 'marketing' ? (
            // The marketplace: guests sign in here; owners sign up on app.<root>.
            <>
              <Link to="/login" search={{ redirect: typeof window !== 'undefined' ? location.pathname + location.search : undefined }} className={cn(navLink, 'whitespace-nowrap')}>Sign in</Link>
              <a href={hrefOn('app', '/signup')} className="max-lg:hidden inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-2xl bg-primary px-4 text-sm font-semibold text-white hover:bg-primary-hover">
                <span className="sm:hidden">Get started</span><span className="max-sm:hidden">List your property</span>
              </a>
            </>
          ) : (
            <Link to="/login" search={{ redirect: typeof window !== 'undefined' ? location.pathname + location.search : undefined }}
              className="inline-flex h-11 shrink-0 items-center whitespace-nowrap rounded-2xl bg-primary px-3 text-sm font-semibold text-white hover:bg-primary-hover sm:px-4">
              Sign in
            </Link>
          )}
        </div>
      </header>}
      <main className="flex-1">
        <OwnHeaderContext.Provider value={setOwnHeader}><Outlet /></OwnHeaderContext.Provider>
      </main>
      {property ? <PropertyFooter /> : <Footer />}
    </div>
    </NotificationProvider>
  )
}

/**
 * The header of a property's own site: its logo, links to the parts of its home page (or the group's Hotels),
 * compare and wishlist as icons, and a Book button. Nothing in it leaves the site.
 */
function PropertyHeader({ comparing, saved }: { comparing: number; saved: number }) {
  const property = usePropertySite()!
  const { user } = useAuth()
  const [open, setOpen] = useState(false)
  const pages = [
    ...(property.several ? [{ to: '/hotels', label: 'Properties' }] : []),
    { to: '/rooms', label: 'Rooms' }, { to: '/about', label: 'About' }, { to: '/reviews', label: 'Reviews' }, { to: '/location', label: 'Location' },
  ] as const
  const section = 'rounded-full px-3 py-2 text-sm font-medium text-text transition hover:bg-surface hover:text-strong data-[status=active]:bg-surface data-[status=active]:text-primary'
  const icon = 'relative grid size-11 place-items-center rounded-full text-muted transition hover:bg-surface hover:text-strong data-[status=active]:text-primary'
  return (
    <header className="sticky top-0 z-30 bg-bg/85 backdrop-blur-xl">
      <div className="mx-auto flex max-w-7xl items-center gap-1 px-4 py-3 sm:gap-2 sm:px-8">
        <Link to="/" aria-label={`${property.name} home`} className="mr-auto min-w-0 lg:mr-0 lg:flex-1"><Logo /></Link>
        <nav aria-label="Main" className="hidden items-center gap-1 lg:flex">
          {pages.map((p) => <Link key={p.to} to={p.to} className={section}>{p.label}</Link>)}
        </nav>
        <div className="flex items-center gap-0.5 sm:gap-1 lg:flex-1 lg:justify-end">
          <Link to="/compare" className={cn(icon, 'max-sm:hidden')} aria-label={`Compare rooms${comparing ? ` (${comparing})` : ''}`}><Rows3 className="size-5" /><Dot n={comparing} /></Link>
          {/* On phones the wishlist and account live in the menu, so the bar keeps room to breathe. */}
          <Link to="/wishlist" className={cn(icon, 'max-sm:hidden')} aria-label={`Wishlist${saved ? ` (${saved})` : ''}`}><Heart className="size-5" /><Dot n={saved} /></Link>
          <ThemeToggle className="max-sm:hidden" />
          {user && <NotificationBell allTo="/account/notifications" />}
          {user
            ? <Link to="/account" aria-label="Your account" className={cn(icon, 'max-sm:hidden')}><UserRound className="size-5" /></Link>
            : <Link to="/login" search={{ redirect: typeof window !== 'undefined' ? location.pathname + location.search : undefined }}
                className="hidden h-11 items-center whitespace-nowrap rounded-full px-3 text-sm font-semibold text-text hover:bg-surface sm:inline-flex">Sign in</Link>}
          <Link to="/rooms" className="ml-1 inline-flex h-10 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-strong px-4 text-sm font-semibold text-bg hover:opacity-90 sm:ml-2 sm:h-11 sm:px-5">
            <BedDouble className="size-4 max-sm:hidden" /> Book now
          </Link>
          <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-controls="site-menu" aria-label={open ? 'Close menu' : 'Menu'}
            className={cn(icon, 'lg:hidden')}>{open ? <X className="size-5" /> : <Menu className="size-5" />}</button>
        </div>
      </div>
      {open && (
        <nav id="site-menu" aria-label="Site" className="border-t border-border bg-bg px-4 pb-4 pt-2 sm:px-8 lg:hidden">
          <ul className="mx-auto grid max-w-7xl gap-1">
            {pages.map((p) => (
              <li key={p.to}><Link to={p.to} onClick={() => setOpen(false)} className="block rounded-2xl px-4 py-3 text-base font-semibold text-text hover:bg-surface data-[status=active]:bg-surface data-[status=active]:text-primary">{p.label}</Link></li>
            ))}
            <li className="sm:hidden"><Link to="/compare" onClick={() => setOpen(false)} className="block rounded-2xl px-4 py-3 text-base font-semibold text-text hover:bg-surface">Compare rooms{comparing ? ` (${comparing})` : ''}</Link></li>
            <li className="sm:hidden"><Link to="/wishlist" onClick={() => setOpen(false)} className="block rounded-2xl px-4 py-3 text-base font-semibold text-text hover:bg-surface">Wishlist{saved ? ` (${saved})` : ''}</Link></li>
            <li className="sm:hidden">{user
              ? <Link to="/account" onClick={() => setOpen(false)} className="block rounded-2xl px-4 py-3 text-base font-semibold text-text hover:bg-surface">Your account</Link>
              : <Link to="/login" search={{ redirect: typeof window !== 'undefined' ? location.pathname + location.search : undefined }} onClick={() => setOpen(false)}
                  className="block rounded-2xl px-4 py-3 text-base font-semibold text-text hover:bg-surface">Sign in</Link>}</li>
            <li className="flex items-center justify-between rounded-2xl px-4 py-1 sm:hidden"><span className="text-base font-semibold text-text">Theme</span><ThemeToggle /></li>
          </ul>
        </nav>
      )}
    </header>
  )
}

function Dot({ n }: { n: number }) {
  if (!n) return null
  return <span className="absolute right-1 top-1 grid min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-bold leading-4 text-white">{n}</span>
}

function Footer() {
  const col = 'space-y-2 text-sm'
  const a = 'text-muted hover:text-strong'
  const { site } = useSite()
  const { footer: all, contact } = site
  // Where the all-hotels catalogue is off (Stage 18.6), its links are left out of the footer.
  const keep = (l: { href: string }) => tenant.catalogue || !isCataloguePath(l.href)
  const footer = {
    ...all,
    columns: all.columns.map((c) => ({ ...c, links: c.links.filter(keep) })).filter((c) => c.links.length > 0),
    bottomLinks: all.bottomLinks.filter(keep),
  }
  const hasContact = !!(contact.email || contact.phone || contact.address)
  const cols = footer.columns.length + (hasContact ? 1 : 0)
  return (
    <footer className="mt-16 border-t border-border bg-surface">
      <div className={cn('mx-auto grid max-w-7xl gap-8 px-4 py-10 sm:grid-cols-2 sm:px-8', cols >= 3 ? 'lg:grid-cols-4' : 'lg:grid-cols-3', cols >= 4 && 'xl:grid-cols-5')}>
        <div className="space-y-3">
          <Logo />
          {footer.about && <p className="max-w-xs text-sm text-muted">{footer.about}</p>}
        </div>
        {footer.columns.map((c, i) => (
          <div key={`${i}-${c.title}`} className={col}>
            <p className="font-semibold text-strong">{c.title}</p>
            {c.links.map((l, j) => <p key={`${j}-${l.href}`}><SmartLink href={l.href} className={a}>{l.label}</SmartLink></p>)}
          </div>
        ))}
        {hasContact && (
          <div className={col}>
            <p className="font-semibold text-strong">Contact</p>
            {contact.email && <p><a href={`mailto:${contact.email}`} className={cn(a, 'inline-flex items-center gap-2')}><Mail className="size-4" />{contact.email}</a></p>}
            {contact.phone && <p><a href={`tel:${contact.phone.replace(/[^+\d]/g, '')}`} className={cn(a, 'inline-flex items-center gap-2')}><Phone className="size-4" />{contact.phone}</a></p>}
            {contact.address && <p className="inline-flex items-start gap-2 text-muted"><MapPin className="mt-0.5 size-4 shrink-0" />{contact.address}</p>}
          </div>
        )}
      </div>
      <div className="border-t border-border">
        <div className="mx-auto flex max-w-7xl flex-col items-center gap-3 px-4 py-4 text-xs text-subtle sm:flex-row sm:justify-between sm:px-8">
          <p>© {new Date().getFullYear()} {footer.bottomText || site.siteName}</p>
          {footer.bottomLinks.length > 0 && (
            <nav aria-label="Legal" className="flex flex-wrap justify-center gap-x-4 gap-y-1">
              {footer.bottomLinks.map((l, i) => <SmartLink key={`${i}-${l.href}`} href={l.href} className="hover:text-strong">{l.label}</SmartLink>)}
            </nav>
          )}
        </div>
      </div>
    </footer>
  )
}

/**
 * The footer of a property's own site: the hotel's logo and name, where it is, and links that stay on this site
 * (Rooms or the group's Hotels, compare, wishlist, the guest's booking). Roomsville's own footer content (about,
 * columns, contact, legal links) belongs to the Roomsville site and is never shown here.
 */
function PropertyFooter() {
  const property = usePropertySite()!
  const { user } = useAuth()
  const { data: hotel } = useQuery({ ...publicHotelQuery(property.slug), staleTime: 5 * 60_000 })
  const a = 'text-muted hover:text-strong'
  const where = hotel && (hotel.formattedAddress || [hotel.address, hotel.city, hotel.country].filter(Boolean).join(', '))
  const phone = hotel?.phone?.trim()
  const links = [
    ...(property.several ? [{ to: '/hotels', label: 'Our properties' }] : []),
    { to: '/rooms', label: 'Rooms' }, { to: '/about', label: 'About' }, { to: '/reviews', label: 'Reviews' }, { to: '/location', label: 'Location' },
    { to: '/compare', label: 'Compare rooms' }, { to: '/wishlist', label: 'Wishlist' }, { to: '/booking', label: 'Find my booking' },
  ] as const
  return (
    <footer className="mt-12 border-t border-border">
      <div className="mx-auto grid max-w-7xl gap-6 px-4 py-8 sm:px-8 md:grid-cols-[minmax(0,1fr)_auto] md:items-start">
        <div className="space-y-3">
          <Link to="/" aria-label={`${property.name} home`} className="inline-flex max-w-full"><Logo wrap /></Link>
          <div className="flex flex-wrap gap-x-6 gap-y-1 text-sm text-muted">
            {where && <p className="inline-flex items-start gap-2"><MapPin className="mt-0.5 size-4 shrink-0" />{where}</p>}
            {phone && <a href={`tel:${phone.replace(/[^+\d]/g, '')}`} className={cn(a, 'inline-flex items-center gap-2')}><Phone className="size-4" />{phone}</a>}
          </div>
        </div>
        <SocialLinks hotel={hotel} className="md:justify-end" />
        <nav aria-label="Footer" className="flex flex-wrap gap-x-5 gap-y-2 text-sm md:col-span-2">
          {links.map((l) => <Link key={l.to} to={l.to} className={a}>{l.label}</Link>)}
          {user ? <Link to="/account" className={a}>Your account</Link> : <Link to="/login" className={a}>Sign in</Link>}
        </nav>
        {property.several && (
          <p className="flex flex-wrap gap-x-4 gap-y-1 text-sm md:col-span-2">
            <span className="font-semibold text-strong">Our properties:</span>
            {property.properties.map((p) => p.slug === property.slug
              ? <Link key={p.slug} to="/" className={a}>{p.name}</Link>
              : <Link key={p.slug} to="/hotels/$slug" params={{ slug: p.slug }} className={a}>{p.name}</Link>)}
          </p>
        )}
      </div>
      <div className="border-t border-border">
        <PrivateNotice slug={property.slug} name={property.name} className="mx-auto max-w-7xl px-4 pt-3 sm:px-8 sm:text-left" />
        <p className="mx-auto max-w-7xl px-4 py-3 text-center text-xs text-subtle sm:px-8 sm:text-left">© {new Date().getFullYear()} {property.name}</p>
      </div>
    </footer>
  )
}
