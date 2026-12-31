/**
 * The words and photos of a hotel's own booking site (hotel_site_content), edited by its owner or manager on the
 * dashboard's Website card. Demo mode keeps them in localStorage; photos uploaded there are stored as data URLs.
 */
import { queryOptions } from '@tanstack/react-query'
import { latency, staffToken } from './api'
import { downscale } from './content-api'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import { contrastRatio } from './theme-tokens'
import type { HotelSiteContent, HotelSiteContentKey } from './types'

/** Text fields, with the label the editor shows and how long they may be. */
export const SITE_TEXT_FIELDS: { key: HotelSiteContentKey; label: string; hint?: string; long?: boolean; page: 'home' | 'about' }[] = [
  { key: 'heroEyebrow', label: 'Banner small line', hint: 'Above the property name, e.g. "Welcome to"', page: 'home' },
  { key: 'heroSubtitle', label: 'Banner text', hint: 'Two lines under the property name', long: true, page: 'home' },
  { key: 'howTitle', label: '"How booking works" title', page: 'home' },
  { key: 'howText', label: '"How booking works" text', long: true, page: 'home' },
  { key: 'storyLine1', label: 'Big story line 1', hint: 'e.g. "Stay a little"', page: 'home' },
  { key: 'storyLine2', label: 'Big story line 2', hint: 'e.g. "longer in"', page: 'home' },
  { key: 'storyLine3', label: 'Big story line 3', hint: 'Shown in your brand colour; your city if empty', page: 'home' },
  { key: 'storyAside', label: 'Story side note', long: true, page: 'home' },
  { key: 'storyText', label: 'Story text', long: true, page: 'home' },
  { key: 'aboutTitle', label: 'About: heading', hint: 'e.g. "Welcome to LuxuryHQ"', page: 'about' },
  { key: 'aboutLead', label: 'About: opening line', long: true, page: 'about' },
  { key: 'aboutStory', label: 'About: your story', hint: 'Leave a blank line between paragraphs', long: true, page: 'about' },
  { key: 'aboutRoomsTitle', label: 'About: rooms heading', page: 'about' },
  { key: 'aboutRoomsText', label: 'About: rooms text', long: true, page: 'about' },
  { key: 'aboutFacilitiesText', label: 'About: facilities text', long: true, page: 'about' },
  { key: 'supportLabel', label: 'Guest support figure', hint: 'Shown with "Guest support", e.g. "24/7"', page: 'about' },
]
/** Photo fields: lists hold up to 3 photos. */
export const SITE_PHOTO_FIELDS: { key: HotelSiteContentKey; label: string; many?: boolean; page: 'home' | 'about' | 'location' }[] = [
  { key: 'heroImages', label: 'Banner photos', many: true, page: 'home' },
  { key: 'storyImages', label: 'Story photos (two)', many: true, page: 'home' },
  { key: 'aboutImage', label: 'About: story photo', page: 'about' },
  { key: 'aboutRoomsImage', label: 'About: rooms photo', page: 'about' },
  { key: 'aboutFacilitiesImage', label: 'About: facilities photo', page: 'about' },
  { key: 'locationImage', label: 'Location photo (beside the map)', page: 'location' },
]
export const SITE_TEXT_MAX = 4000

/** What the editor works with: `content` holds photos as stored (link or uploaded path), `shown` as addresses. */
export interface HotelSiteContentState { content: HotelSiteContent; shown: HotelSiteContent }
export interface SitePhoto { path: string; url: string }

export interface SiteContentApi {
  get(hotelId: string): Promise<HotelSiteContentState>
  save(hotelId: string, content: HotelSiteContent): Promise<HotelSiteContentState>
  uploadPhoto(hotelId: string, file: File): Promise<SitePhoto>
}

/** Roomsville's default dark card colour: a hotel's dark-mode colour must stand out on it. */
const DARK_SURFACE = '#141a26'
/**
 * Why a hotel brand colour can't be used, or null when it can. Mirrors hotelColourProblem() on the server and
 * app.site_content_ok in Postgres: white button text needs 3:1 on it; the dark-mode one also 3:1 on dark cards.
 */
export function hotelColourProblem(colour: string, dark = false): string | null {
  if (!/^#[0-9a-f]{6}$/.test(colour)) return 'must be a colour like #1d4ed8'
  if (contrastRatio('#ffffff', colour) < 3) return 'is too light: white button text on it would be hard to read'
  if (dark && contrastRatio(colour, DARK_SURFACE) < 3) return 'is too dark to stand out in dark mode'
  return null
}
/** The colours a hotel's site uses: light mode, and dark mode (the light one when it reads well there). As the server. */
export function hotelColours(c: HotelSiteContent): { brandColor: string | null; brandColorDark: string | null } {
  const light = c.brandColor && !hotelColourProblem(c.brandColor) ? c.brandColor : null
  const dark = c.brandColorDark && !hotelColourProblem(c.brandColorDark, true) ? c.brandColorDark
    : light && !hotelColourProblem(light, true) ? light : null
  return { brandColor: light, brandColorDark: dark }
}

export function siteContentProblem(content: HotelSiteContent): string | null {
  for (const [key, label, dark] of [['brandColor', 'brand colour', false], ['brandColorDark', 'dark-mode colour', true]] as const) {
    const v = content[key]?.trim().toLowerCase()
    const problem = v ? hotelColourProblem(v, dark) : null
    if (problem) return `The ${label} ${v} ${problem}`
  }
  for (const f of SITE_TEXT_FIELDS) {
    const v = content[f.key]
    if (typeof v === 'string' && v.trim().length > SITE_TEXT_MAX) return `"${f.label}" can be at most ${SITE_TEXT_MAX} characters`
  }
  for (const f of SITE_PHOTO_FIELDS) {
    const v = content[f.key]
    const list = Array.isArray(v) ? v : v ? [v] : []
    if (list.length > 3) return `"${f.label}" can hold at most 3 photos`
  }
  return null
}

/* ---------------------------------------------------------------- demo */

const KEY = 'roomsville:demo-site-content'
function readAll(): Record<string, HotelSiteContent> {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Record<string, HotelSiteContent> } catch { return {} }
}
export function readDemoSiteContent(hotelId: string): HotelSiteContent {
  return readAll()[hotelId] ?? {}
}
const tidy = (c: HotelSiteContent): HotelSiteContent => Object.fromEntries(Object.entries(c)
  .map(([k, v]) => [k, Array.isArray(v) ? v.filter(Boolean) : typeof v === 'string' ? (k.startsWith('brandColor') ? v.trim().toLowerCase() : v.trim()) : v])
  .filter(([, v]) => (Array.isArray(v) ? v.length > 0 : !!v))) as HotelSiteContent

const demoSiteContent: SiteContentApi = {
  async get(hotelId) {
    const c = readDemoSiteContent(hotelId)
    return latency({ content: c, shown: c })
  },
  async save(hotelId, content) {
    const problem = siteContentProblem(content)
    if (problem) throw new ApiRequestError(400, problem)
    const all = readAll()
    all[hotelId] = tidy(content)
    try { localStorage.setItem(KEY, JSON.stringify(all)) } catch {
      throw new Error("This browser's demo storage is full. Remove a photo, or reset the demo data.")
    }
    return latency({ content: all[hotelId]!, shown: all[hotelId]! })
  },
  async uploadPhoto(_hotelId, file) {
    const url = await downscale(file, 1600)
    return latency({ path: url, url })
  },
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

const PHOTO_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/avif']
const supabaseSiteContent: SiteContentApi = {
  async get(hotelId) {
    return fetchAPI(`/admin/hotels/${hotelId}/site-content`, { token: await staffToken() })
  },
  async save(hotelId, content) {
    const problem = siteContentProblem(content)
    if (problem) throw new ApiRequestError(400, problem)
    return fetchAPI(`/admin/hotels/${hotelId}/site-content`, { method: 'PUT', token: await staffToken(), body: { content: tidy(content) } })
  },
  async uploadPhoto(hotelId, file) {
    if (!PHOTO_TYPES.includes(file.type)) throw new ApiRequestError(415, 'Photos must be PNG, JPEG, WebP or AVIF')
    if (file.size > 8 * 1024 * 1024) throw new ApiRequestError(413, 'Photos can be at most 8 MB')
    const form = new FormData()
    form.append('file', file)
    return fetchAPI(`/admin/hotels/${hotelId}/site-images`, { method: 'POST', form, token: await staffToken() })
  },
}

export const siteContentApi: SiteContentApi = isSupabaseConfigured ? supabaseSiteContent : demoSiteContent

export const siteContentKey = (hotelId: string) => ['staff', 'site-content', hotelId] as const
export const siteContentQuery = (hotelId: string) => queryOptions({ queryKey: siteContentKey(hotelId), queryFn: () => siteContentApi.get(hotelId) })
