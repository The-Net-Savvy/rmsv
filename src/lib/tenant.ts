/**
 * Stage 18.6: what this address is. One resolver for every kind of address:
 *
 *   single     no VITE_ROOT_DOMAIN: one site serves everything, as before (also any host outside the root,
 *              such as a Vercel preview URL)
 *   marketing  roomsville.com, www.roomsville.com: Roomsville's own pages and the marketplace (/hotels: every listed property)
 *   app        app.roomsville.com: owner sign-up, staff sign-in and the dashboard
 *   admin      admin.roomsville.com: the staff area for the super admin (its own panel comes in 18.8)
 *   property   {slug}.roomsville.com, or the property's own domain: that property's booking site, and nothing else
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
  /** The property's own domain (www.lekkistays.com) rather than its {slug}. address. */
  ownDomain?: boolean
  /** Every property (/hotels, compare, wishlist): a single site, and Roomsville's marketplace on the root domain. */
  catalogue: boolean
  /**
   * The guest's hotel pages (/hotels, compare, wishlist) are served here: every hotel on a single site or the marketplace; on a property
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
    catalogue: kind === 'single' || kind === 'marketing',
    hotelPages: kind === 'single' || kind === 'marketing' || kind === 'property',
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

/** A host that may be a property's own domain: a real name outside the root (not a preview address, this machine or an IP). */
export function ownDomainOf(host: string, rootSetting: string | undefined | null): string | null {
  const root = normalRoot(rootSetting)
  const h = host.toLowerCase()
  if (!root || h.includes(':') || h === root || h.endsWith(`.${root}`) || /(^|\.)(vercel\.app|localhost)$/.test(h) || !/\.[a-z][a-z0-9-]*$/.test(h)) return null
  return h
}
export const propertyOnOwnDomain = (slug: string, rootSetting: string): Site => ({ ...resolveSite(`${slug}.${normalRoot(rootSetting)}`, rootSetting), ownDomain: true })

/** The lookup of an own domain failed (no connection): the page says so instead of a 404. */
export let ownDomainUnreachable = false

/** Asks the API which property a domain opens. The answer is kept, so a returning guest doesn't wait for it. */
async function siteOnOwnDomain(domain: string, root: string): Promise<Site> {
  const key = `roomsville:own-domain:${domain}`
  const ask = async () => {
    const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/$/, '')
    const anon = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined
    const res = await fetch(`${url}/functions/v1/server/site-by-domain/${encodeURIComponent(domain)}`, {
      headers: anon ? { apikey: anon, Authorization: `Bearer ${anon}` } : {}, signal: AbortSignal.timeout(10_000),
    })
    const slug = res.ok ? ((await res.json()) as { slug: string }).slug : null
    if (!slug && res.status !== 404) throw new Error(`The API answered ${res.status}`)
    try { if (slug) localStorage.setItem(key, slug); else localStorage.removeItem(key) } catch { /* storage unavailable */ }
    return slug
  }
  let known: string | null = null
  try { known = localStorage.getItem(key) } catch { /* storage unavailable */ }
  if (known) {
    void ask().catch(() => {})
    return propertyOnOwnDomain(known, root)
  }
  const slug = await ask().catch(() => { ownDomainUnreachable = true; return null })
  return slug ? propertyOnOwnDomain(slug, root) : { ...resolveSite(`-.${normalRoot(root)}`, root), ownDomain: true }
}

const here = typeof location === 'undefined' ? 'localhost' : location.host
const rootHere = import.meta.env?.VITE_ROOT_DOMAIN as string | undefined // env is undefined outside Vite (unit tests)
const domainHere = ownDomainOf(here, rootHere)
export const site: Site = domainHere ? await siteOnOwnDomain(domainHere, rootHere!) : resolveSite(here, rootHere)

const schemeFor = (root: string) => (/^(localhost|127\.0\.0\.1)(:|$)|\.localhost(:|$)/.test(root) ? 'http:' : 'https:')

/** The origin of another kind of address ('' in single-tenant mode: everything is on this site). */
export function originOf(target: 'marketing' | 'app' | 'admin' | { slug: string }, s: Site = site): string {
  if (!s.root) return ''
  // On its own domain the property stays there.
  if (s.ownDomain && typeof target === 'object' && target.slug === s.slug) return location.origin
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
