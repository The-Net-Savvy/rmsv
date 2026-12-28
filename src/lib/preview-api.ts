/**
 * Hotel previews: private pages the super admin sends to hotels that haven't signed up, to show what their booking site
 * could look like. A preview is not a property: no hotel, account or trial is created and nothing can be booked.
 *
 * With Supabase: GET/POST /admin/previews, DELETE /admin/previews/:id and POST /previews/open (create_hotel_preview,
 * hotel_preview; Postgres enforces every rule). Demo mode mirrors them in localStorage.
 */
import { queryOptions } from '@tanstack/react-query'
import { latency, staffToken } from './api'
import { staffAuth } from './auth'
import { demoCatalog } from './content-api'
import { ApiRequestError, fetchAPI } from './http'
import { isSupabaseConfigured } from './supabase'
import { originOf, RESERVED_SLUGS } from './tenant'
import type { HotelPreview, HotelPreviewPage } from './types'
import { uid } from './utils'

export interface PreviewInput { name: string; area: string; slug: string }

export interface PreviewsApi {
  /** Super admin only, like create and remove. */
  list(): Promise<HotelPreview[]>
  /** 409 when the address is reserved, taken by a hotel or already on another preview. */
  create(input: PreviewInput): Promise<HotelPreview>
  remove(id: string): Promise<void>
  /** What a link shows: 404 for no such preview, 410 once it has expired. */
  open(code: string): Promise<HotelPreviewPage>
}

/** The link to send. The code is in the #fragment, so it never reaches a server's logs. */
export const previewLink = (code: string) => `${originOf('marketing') || window.location.origin}/preview#${code}`

/* ---------------------------------------------------------------- demo mode */

const KEY = 'roomsville:demo-previews'
const DAY = 86_400_000
const read = (): HotelPreview[] => { try { return JSON.parse(localStorage.getItem(KEY) ?? '[]') as HotelPreview[] } catch { return [] } }
const write = (rows: HotelPreview[]) => { try { localStorage.setItem(KEY, JSON.stringify(rows)) } catch { /* ignore */ } }
export const resetDemoPreviews = () => { try { localStorage.removeItem(KEY) } catch { /* ignore */ } }

const superOnly = () => { if (staffAuth.user?.role !== 'main_admin') throw new ApiRequestError(403, 'Only the super admin makes hotel previews') }
const slugTaken = (slug: string) => demoCatalog().hotels.some((h) => h.slug === slug)

const demoPreviews: PreviewsApi = {
  async list() { superOnly(); return latency(read()) },
  async create(input) {
    superOnly()
    const [name, area, slug] = [input.name.trim(), input.area.trim(), input.slug.trim().toLowerCase()]
    if (name.length < 2 || name.length > 120) throw new ApiRequestError(400, "Give the hotel's name (2 to 120 characters)")
    if (area.length < 2 || area.length > 80) throw new ApiRequestError(400, "Give the hotel's area or city (2 to 80 characters)")
    if (slug.length < 3 || slug.length > 63 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(slug)) throw new ApiRequestError(400, 'The address must be 3–63 lowercase letters, numbers and single hyphens')
    if (RESERVED_SLUGS.includes(slug)) throw new ApiRequestError(409, `The address "${slug}" is reserved: choose another`)
    if (slugTaken(slug)) throw new ApiRequestError(409, `The address "${slug}" is already taken: choose another`)
    if (read().some((p) => p.slug === slug)) throw new ApiRequestError(409, `There is already a preview with the address "${slug}": remove it first, or choose another`)
    const now = Date.now()
    const code = [...crypto.getRandomValues(new Uint8Array(8))].map((b) => b.toString(16).padStart(2, '0')).join('')
    const row: HotelPreview = {
      id: uid(), code, name, area, slug, views: 0, firstViewedAt: null, lastViewedAt: null,
      createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 30 * DAY).toISOString(),
    }
    write([row, ...read()])
    return latency(row)
  },
  async remove(id) {
    superOnly()
    if (!read().some((p) => p.id === id)) throw new ApiRequestError(404, 'Preview not found: it may already be removed')
    write(read().filter((p) => p.id !== id))
    return latency(undefined)
  },
  async open(code) {
    const rows = read()
    const p = rows.find((x) => x.code === code)
    if (!p) throw new ApiRequestError(404, "This preview link doesn't work. It may have been removed, or part of the link is missing.")
    if (Date.parse(p.expiresAt) <= Date.now()) throw new ApiRequestError(410, 'This preview has expired.')
    if (!p.lastViewedAt || Date.parse(p.lastViewedAt) < Date.now() - 600_000) {
      const at = new Date().toISOString()
      write(rows.map((x) => (x.id === p.id ? { ...x, views: x.views + 1, firstViewedAt: x.firstViewedAt ?? at, lastViewedAt: at } : x)))
    }
    return latency({ name: p.name, area: p.area, slug: slugTaken(p.slug) ? null : p.slug, expiresAt: p.expiresAt })
  },
}

const supabasePreviews: PreviewsApi = {
  list: async () => (await fetchAPI<{ items: HotelPreview[] }>('/admin/previews', { token: await staffToken() })).items,
  create: async (input) => fetchAPI<HotelPreview>('/admin/previews', { method: 'POST', token: await staffToken(), body: input }),
  remove: async (id) => { await fetchAPI(`/admin/previews/${id}`, { method: 'DELETE', token: await staffToken() }) },
  open: (code) => fetchAPI<HotelPreviewPage>('/previews/open', { method: 'POST', body: { code }, readOnly: true }),
}

export const previewsApi: PreviewsApi = isSupabaseConfigured ? supabasePreviews : demoPreviews

export const previewsQuery = () => queryOptions({ queryKey: ['hotel-previews'], queryFn: () => previewsApi.list() })
