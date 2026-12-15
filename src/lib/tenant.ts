/**
 * Stage 18.6: what this address is. One resolver for every kind of address:
 *
 *   single     no VITE_ROOT_DOMAIN: one site serves everything, as before (also any host outside the root,
 *              such as a Vercel preview URL)
 *   marketing  roomsville.com, www.roomsville.com: the Roomsville placeholder page and Roomsville's own pages
 *   app        app.roomsville.com: owner sign-up, staff sign-in and the dashboard
 *   admin      admin.roomsville.com: the staff area for the super admin (its own panel comes in 18.8)
 *   property   {slug}.roomsville.com: that property's booking site, and nothing else
 *   unknown    a subdomain no property can have (reserved words, nested names): a 404
 *
 * Locally, set VITE_ROOT_DOMAIN=localhost:5173 and open app.localhost:5173, my-hotel.localhost:5173 …
 * The server mirrors this with ROOT_DOMAIN (CORS, links in emails).
 */
/** Mirrors app.reserved_slugs() in supabase/migrations/20261210180000_owner_signup.sql. */
export const RESERVED_SLUGS = ['www', 'app', 'admin', 'api', 'partners', 'help', 'blog', 'mail', 'hotels', 'book', 'for-hotels']

export type SiteKind = 'single' | 'marketing' | 'app' | 'admin' | 'property' | 'unknown'

export interface Site {
  kind: SiteKind
  /** The root domain (host with optional port), or null in single-tenant mode. */
  root: string | null
  /** The property's address, on a property site. */
  slug: string | null
  /** The all-hotels catalogue (/hotels, compare, wishlist): single-tenant only until the Phase 2 marketplace. */
  catalogue: boolean
  /**
   * The guest's hotel pages (/hotels, compare, wishlist) are served here: every hotel on a single site; on a property
   * site only its own organization's live properties (from site_status), so guests stay on the group's own site.
   */
  hotelPages: boolean
  /** Staff pages (sign-up, staff sign-in, dashboard) are served here. */
  staffArea: boolean
  /** Guest pages (bookings, guest sign-in, account) are served here. */
  guestArea: boolean
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/

export function normalRoot(value: string | undefined | null): string | null {
  const r = (value ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return r || null
}

export function resolveSite(host: string, rootSetting: string | undefined | null): Site {
  const h = host.toLowerCase()
  // Locally with no root domain, {slug}.localhost:5173 still opens that property's site (localhost:5173 stays one
  // site): browsers send *.localhost to this machine, so the address can only mean that property.
  const local = /^([a-z0-9-]+)\.(localhost(?::\d+)?)$/.exec(h)
  const root = normalRoot(rootSetting)
    ?? (local && SLUG.test(local[1]!) && local[1]!.length >= 3 && !RESERVED_SLUGS.includes(local[1]!) ? local[2]! : null)
  const site = (kind: SiteKind, slug: string | null = null): Site => ({
    kind, root: kind === 'single' ? null : root, slug,
    catalogue: kind === 'single',
    hotelPages: kind === 'single' || kind === 'property',
    staffArea: kind === 'single' || kind === 'app' || kind === 'admin',
    guestArea: kind === 'single' || kind === 'marketing' || kind === 'property',
  })
  if (!root) return site('single')
  if (h === root || h === `www.${root}`) return site('marketing')
  if (!h.endsWith(`.${root}`)) return site('single')
  const label = h.slice(0, -root.length - 1)
  if (label === 'app') return site('app')
  if (label === 'admin') return site('admin')
  if (label.length >= 3 && label.length <= 63 && SLUG.test(label) && !RESERVED_SLUGS.includes(label)) return site('property', label)
  return site('unknown')
}

export const site: Site = resolveSite(
  typeof location === 'undefined' ? 'localhost' : location.host,
  import.meta.env?.VITE_ROOT_DOMAIN as string | undefined, // env is undefined outside Vite (unit tests)
)

const schemeFor = (root: string) => (/^(localhost|127\.0\.0\.1)(:|$)|\.localhost(:|$)/.test(root) ? 'http:' : 'https:')

/** The origin of another kind of address ('' in single-tenant mode: everything is on this site). */
export function originOf(target: 'marketing' | 'app' | 'admin' | { slug: string }, s: Site = site): string {
  if (!s.root) return ''
  const sub = target === 'marketing' ? '' : typeof target === 'string' ? `${target}.` : `${target.slug}.`
  return `${schemeFor(s.root)}//${sub}${s.root}`
}

/** A link to a path on another kind of address: the plain path when it is this site anyway. */
export function hrefOn(target: 'marketing' | 'app' | 'admin' | { slug: string }, path = '/', s: Site = site): string {
  const origin = originOf(target, s)
  if (!origin || (typeof location !== 'undefined' && origin === location.origin)) return path
  return origin + path
}

/** Paths of the all-hotels catalogue, hidden where `catalogue` is off. */
export const isCataloguePath = (path: string) => /^\/(hotels|compare|wishlist)(\/|$|\?)/.test(path)
/** Paths of the staff area, served only on the app/admin addresses in SaaS mode. */
export const isStaffPath = (path: string) => /^\/(dashboard|signup|admin)(\/|$|\?)/.test(path)
