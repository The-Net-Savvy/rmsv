/**
 * BrandWebsiteContext (Stage 15): the site's name, brand colours, logos, promo banner, footer, contact
 * details and page titles, loaded once from GET /site. Whatever happens to that call, the site renders:
 * until it answers, or if it fails, everything falls back to `SITE_DEFAULTS` (the same content as the seed).
 */
import { setSiteIcon } from './favicon'
import { createContext, useContext, useEffect, useMemo, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { siteQuery } from './cms-queries'
import { DEFAULT_PAGES, SITE_DEFAULTS } from './site-defaults'
import { brandTokens } from './theme-tokens'
import { usePropertySite } from './property-site'
import type { PageSummary, SiteContent } from './types'

export interface SiteState {
  site: SiteContent
  /** True while the server's content hasn't arrived, or when it couldn't be loaded. */
  isFallback: boolean
  error: Error | null
  /** Title and intro of a page (app pages use them as headings), with the given fallback. */
  page(slug: string, fallback?: { title: string; subtitle?: string }): { title: string; subtitle: string }
  /** Whether a published content page exists at this address. */
  hasPage(slug: string): boolean
}

const FALLBACK: SiteContent = {
  ...SITE_DEFAULTS,
  pages: DEFAULT_PAGES.filter((p) => p.isPublished).map(({ slug, kind, title, subtitle }) => ({ slug, kind, title, subtitle })),
  updatedAt: '',
}

function stateFor(site: SiteContent, isFallback: boolean, error: Error | null): SiteState {
  const bySlug = new Map<string, PageSummary>(site.pages.map((p) => [p.slug, p]))
  return {
    site, isFallback, error,
    page(slug, fallback) {
      const p = bySlug.get(slug)
      return p ? { title: p.title, subtitle: p.subtitle } : { title: fallback?.title ?? '', subtitle: fallback?.subtitle ?? '' }
    },
    hasPage: (slug) => bySlug.get(slug)?.kind === 'page',
  }
}

const SiteContext = createContext<SiteState>(stateFor(FALLBACK, true, null))

export function BrandWebsiteProvider({ children }: { children: ReactNode }) {
  const { data, error } = useQuery(siteQuery())
  const property = usePropertySite()
  useEffect(() => { if (data?.brand) brandTokens.setSite(data.brand) }, [data?.brand])
  // A hotel's own site uses its main colour (chosen on the dashboard's Website card) over Roomsville's.
  useEffect(() => { brandTokens.setHotel(property?.brandColor ?? null, property?.brandColorDark ?? null) }, [property?.brandColor, property?.brandColorDark])
  // The tab shows the hotel's name on its own site (pages with a title of their own add it in front).
  useEffect(() => { if (property?.name) document.title = property.name }, [property?.name])
  // ...and its own icon: the hotel's logo, or its initial.
  useEffect(() => {
    if (property?.name) void setSiteIcon({ name: property.name, logoUrl: property.logoUrl })
  }, [property?.name, property?.logoUrl])
  const value = useMemo(() => {
    const state = siteState(data, error)
    if (!property?.name) return state
    // A property's address is that hotel's own site: its name and logo everywhere (header, footer, sign-in pages,
    // tab titles), and no Roomsville promo.
    const logo = property.logoUrl
    return stateFor({
      ...state.site, siteName: property.name, logos: { light: logo, dark: logo },
      promo: { ...state.site.promo, enabled: false },
    }, state.isFallback, state.error)
  }, [data, error, property?.name, property?.logoUrl])
  return <SiteContext.Provider value={value}>{children}</SiteContext.Provider>
}

function siteState(data: SiteContent | undefined, error: Error | null): SiteState {
  if (!data) return stateFor(FALLBACK, true, error)
  // Fill anything a partial response lacks from the defaults, so a missing field never blanks a section.
  const site: SiteContent = {
    ...FALLBACK, ...data,
    promo: { ...FALLBACK.promo, ...data.promo },
    footer: { ...FALLBACK.footer, ...data.footer },
    logos: { ...FALLBACK.logos, ...data.logos },
    contact: { ...FALLBACK.contact, ...data.contact },
    pages: data.pages ?? FALLBACK.pages,
  }
  return stateFor(site, false, null)
}

export const useSite = () => useContext(SiteContext)

/** Sets the browser tab title for a page: "About us · Roomsville". */
export function useDocumentTitle(title: string | undefined) {
  const { site } = useSite()
  useEffect(() => {
    if (!title) return
    const before = document.title
    document.title = title === site.siteName ? title : `${title} · ${site.siteName}`
    return () => { document.title = before }
  }, [title, site.siteName])
}
