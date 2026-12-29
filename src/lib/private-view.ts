/**
 * A registered hotel's private link: {slug}.<root>/#view=<code> (or /hotels/{slug}#view=<code> on a single site) opens the
 * real booking site before the hotel is live, with payment off, so no booking can be finished. The code comes in the #fragment, so it never reaches a
 * server's logs; it is taken out of the address bar at once and kept for this tab only.
 *
 * A registered hotel's own address opens for anyone, with or without the code (loadPrivateSite's `address`).
 *
 * Imported first in main.tsx, before the router reads the address. The API layer (public-api.ts) does the loading.
 */
import type { PrivateSite } from './types'

const KEY = 'roomsville:private-view'
const HASH = /^#view=([0-9a-f]{16})$/i

const store = (code: string | null) => {
  try { if (code) sessionStorage.setItem(KEY, code); else sessionStorage.removeItem(KEY) } catch { /* private browsing: this page only */ }
}

let opened = false
let code: string | null = null
if (typeof window !== 'undefined') {
  const hit = HASH.exec(window.location.hash)?.[1]?.toLowerCase()
  if (hit) {
    code = hit
    opened = true
    store(hit)
    history.replaceState(null, '', window.location.pathname + window.location.search)
  } else {
    try { code = sessionStorage.getItem(KEY) } catch { /* ignore */ }
  }
  // Another private link pasted into this same tab.
  window.addEventListener('hashchange', () => { if (HASH.test(window.location.hash)) window.location.reload() })
}

export type PrivateKey = { code: string } | { slug: string }

/** An example site must not turn up in search results as if it were the hotel's own. */
function hideFromSearch() {
  const robots = document.createElement('meta')
  robots.name = 'robots'
  robots.content = 'noindex, nofollow'
  document.head.append(robots)
}

let site: PrivateSite | null = null
let problem: string | null = null
let loading: Promise<PrivateSite | null> | null = null

/** Why the link didn't open anything ("has expired", "may have been replaced"), once it has been tried. */
export const privateProblem = () => problem

/**
 * The registered hotel this tab shows, read once: by its link's code, or by `address` (the slug of this pending hotel's own
 * site). Null when there is neither, once it is live, or when there is nothing to open.
 */
export function loadPrivateSite(open: (key: PrivateKey, count: boolean) => Promise<PrivateSite | { live: true }>, address: string | null = null): Promise<PrivateSite | null> {
  const byCode = !!code
  const key: PrivateKey | null = code ? { code } : address ? { slug: address } : null
  if (!key) return loading ?? Promise.resolve(null)
  loading ??= open(key, opened || !byCode).then(
    (r) => {
      opened = false
      if (r.live) { code = null; store(null); return null }
      hideFromSearch()
      return (site = r)
    },
    (err: Error & { status?: number }) => {
      if (err.status === 404 || err.status === 410) {
        code = null
        store(null)
        if (byCode) problem = err.message // without a link, an address with nothing to open just says "coming soon"
        if (byCode && address) { loading = null; return loadPrivateSite(open, address) } // an old link: the address still opens
        return null
      }
      loading = null // the network: try again next time
      throw err
    },
  )
  return loading
}

/** Is this hotel being seen through its private link (so payment is off)? */
export const privateViewOf = (slug: string): PrivateSite | null => (site?.slug === slug ? site : null)
