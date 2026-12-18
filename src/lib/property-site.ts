/**
 * Stage 18: a property's address ({slug}.<root>) is that hotel's own booking site. Its name, logo and the
 * organization's live properties come from site_status (the same read SiteGate makes, so it is already loaded).
 * One live property: the site offers its Rooms. Several: a Hotels page with the group's properties, and their hotel
 * and room pages stay on this site. Never Roomsville's brand or links to Roomsville's own site.
 */
import { queryOptions, useQuery } from '@tanstack/react-query'
import { ApiRequestError } from './http'
import { publicApi } from './public-api'
import { site as tenant } from './tenant'
import type { PropertyLink } from './types'

export const siteStatusQuery = (slug: string) => queryOptions({
  queryKey: ['site-status', slug],
  queryFn: () => publicApi.siteStatus(slug),
  staleTime: 5 * 60_000,
  retry: (n: number, e: Error) => !(e instanceof ApiRequestError && e.status === 404) && n < 2,
  // Pages under SiteGate (its own 404 page's logo included) read this too. By default a new reader of a failed query
  // fetches again and shows it as loading, so the gate swapped its 404 for a spinner, the logo unmounted, and the
  // failure came back: an endless loop on unknown addresses. A failure stays a failure until "Try again" refetches.
  retryOnMount: false,
})

export interface PropertySite {
  /** This address's property. */
  slug: string
  name: string
  logoUrl: string | null
  /** The hotel's own main colour, light and dark mode (null: Roomsville's). */
  brandColor: string | null
  brandColorDark: string | null
  /** The organization's live properties, by name. */
  properties: PropertyLink[]
  /** More than one live property: the site has a Hotels page; otherwise its Rooms. */
  several: boolean
  /** Is this hotel one of the group's (so its pages stay on this site)? */
  owns(slug: string): boolean
}

export function propertySiteFrom(slug: string, s: { name: string; logoUrl?: string | null; properties?: PropertyLink[]; brandColor?: string | null; brandColorDark?: string | null } | undefined): PropertySite {
  const properties = s?.properties ?? []
  const slugs = new Set([slug, ...properties.map((p) => p.slug)])
  return {
    slug, name: s?.name ?? '', logoUrl: s?.logoUrl ?? null, properties,
    brandColor: s?.brandColor ?? null, brandColorDark: s?.brandColorDark ?? null,
    several: properties.length > 1,
    owns: (x) => slugs.has(x),
  }
}

/** The property site this address is, or null anywhere else (a single site, the marketing site, the staff app). */
export function usePropertySite(): PropertySite | null {
  const slug = tenant.kind === 'property' ? tenant.slug : null
  const q = useQuery({ ...siteStatusQuery(slug ?? ''), enabled: !!slug })
  return slug ? propertySiteFrom(slug, q.data) : null
}
