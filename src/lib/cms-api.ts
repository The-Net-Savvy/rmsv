/**
 * Stage 15: brand and content (site settings, pages, blog) and the Contact form's enquiries.
 * Same pattern as `api.ts`: one interface, a localStorage backend for demo mode and the Edge Function
 * for Supabase. Demo mode follows the Postgres rules (contrast, links, blocks, limits) so it fails the
 * same way, with the same messages.
 */
import { latency, staffToken } from './api'
import { customerAuth, staffAuth } from './auth'
import { demoCatalog } from './content-api'
import { readDemoSettings } from './demo-admin'
import { demoNotifyStaff } from './demo-notifications'
import { ApiRequestError, fetchAPI } from './http'
import { DEFAULT_BLOG_CATEGORIES, DEFAULT_BLOG_POSTS, DEFAULT_PAGES, SITE_DEFAULTS } from './site-defaults'
import { isSupabaseConfigured } from './supabase'
import { contrastChecks } from './theme-tokens'
import {
  ENQUIRY_TOPICS, FEATURE_ICONS, type BlogCategory, type BlogCategoryInput, type BlogIndex, type BlogPost, type BlogPostInput,
  type BlogPostPage, type CmsPage, type CmsPageInput, type CmsPageListItem, type Enquiry, type EnquiryFilter, type EnquiryInput,
  type EnquiryPage, type EnquiryStatus, type PageBlock, type SiteContent, type SiteLink, type SitePatch,
} from './types'

export interface CmsApi {
  /* public */
  site(): Promise<SiteContent>
  page(slug: string): Promise<CmsPage>
  blog(q: { category?: string; page?: number; pageSize?: number }): Promise<BlogIndex>
  post(slug: string): Promise<BlogPostPage>
  sendEnquiry(input: EnquiryInput): Promise<{ received: true }>
  /* main admin */
  adminSite(): Promise<SiteContent>
  updateSite(patch: SitePatch): Promise<SiteContent>
  uploadLogo(mode: 'light' | 'dark', file: File): Promise<SiteContent>
  removeLogo(mode: 'light' | 'dark'): Promise<SiteContent>
  uploadAsset(folder: 'pages' | 'blog', file: File): Promise<{ path: string; url: string }>
  pages(): Promise<CmsPageListItem[]>
  adminPage(id: string): Promise<CmsPage>
  createPage(input: CmsPageInput): Promise<CmsPage>
  updatePage(id: string, patch: CmsPageInput): Promise<CmsPage>
  deletePage(id: string): Promise<void>
  adminBlog(): Promise<{ items: BlogPost[]; categories: BlogCategory[] }>
  adminPost(id: string): Promise<BlogPost & { bodyHtml: string }>
  createPost(input: BlogPostInput): Promise<BlogPost>
  updatePost(id: string, patch: BlogPostInput): Promise<BlogPost>
  deletePost(id: string): Promise<void>
  createCategory(input: BlogCategoryInput): Promise<BlogCategory>
  updateCategory(id: string, patch: BlogCategoryInput): Promise<BlogCategory>
  deleteCategory(id: string): Promise<void>
  /* any staff (main admin: all; hotel admins: their hotels) */
  enquiries(q: { status?: EnquiryFilter; page?: number; pageSize?: number }): Promise<EnquiryPage>
  setEnquiryStatus(id: string, status: EnquiryStatus): Promise<Enquiry>
}

export const TOPIC_LABEL: Record<(typeof ENQUIRY_TOPICS)[number], string> = {
  booking: 'A booking', hotel: 'A property', partnership: 'Partnerships', press: 'Press', other: 'Something else',
}
export const ENQUIRY_STATUS_LABEL: Record<EnquiryStatus, string> = { new: 'New', read: 'Read', replied: 'Replied', archived: 'Archived' }

/** Accepted upload types (no SVG: it can carry scripts) and size, as the brand-assets bucket. */
export const BRAND_IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/avif']
export const BRAND_IMAGE_MAX = 2 * 1024 * 1024

const problem = (status: number, message: string) => new ApiRequestError(status, message)
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const REF_RE = /^RV-[0-9A-F]{8}$/

/** Links the CMS accepts: a page path (/hotels), https://, mailto: or tel:. The same patterns as `app.cms_href_ok`. */
export function hrefOk(href: string) {
  const h = href ?? ''
  return h.length <= 500 && (
    /^\/([A-Za-z0-9_~.%-]+(\/[A-Za-z0-9_~.%-]*)*)?([?#][A-Za-z0-9/_?=&.%#~-]*)?$/.test(h)
    || /^https:\/\/[A-Za-z0-9.-]+(:[0-9]+)?(\/[^\s<>"'`]*)?$/.test(h)
    || /^mailto:[^\s<>"'`/]+@[^\s<>"'`/]+$/.test(h)
    || /^tel:\+?[0-9 ()-]{3,30}$/.test(h))
}
export const isInternalHref = (href: string) => href.startsWith('/') && !href.startsWith('//')
export const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

function checkFile(file: File) {
  if (!BRAND_IMAGE_TYPES.includes(file.type)) {
    throw problem(415, `Images must be JPEG, PNG, WebP or AVIF (this file is ${file.type || 'of an unknown type'}; SVG is not accepted)`)
  }
  if (file.size > BRAND_IMAGE_MAX) throw problem(413, `Images can be at most 2 MB (this one is ${(file.size / 1048576).toFixed(1)} MB)`)
}

/* ---------------------------------------------------------------- demo (browser) */

const CMS_KEY = 'roomsville:demo-cms'
const ENQUIRIES_KEY = 'roomsville:demo-enquiries'

interface DemoCms {
  site: Omit<SiteContent, 'pages' | 'contact'>
  pages: CmsPage[]
  categories: Omit<BlogCategory, 'posts'>[]
  posts: (Omit<BlogPost, 'category' | 'coverUrl'> & { bodyHtml: string; categoryId: string | null })[]
}
type DemoEnquiry = Omit<Enquiry, 'hotelName'> & { clientId: string | null }

const now = () => new Date().toISOString()
function freshCms(): DemoCms {
  const categories = DEFAULT_BLOG_CATEGORIES.map((c) => ({ ...c, id: crypto.randomUUID() }))
  return {
    site: { ...structuredClone(SITE_DEFAULTS), updatedAt: now() },
    pages: DEFAULT_PAGES.map((p) => ({ ...structuredClone(p), id: crypto.randomUUID(), updatedAt: now() })),
    categories,
    posts: DEFAULT_BLOG_POSTS.map(({ categorySlug, ...p }) => ({
      ...p, id: crypto.randomUUID(), updatedAt: now(), categoryId: categories.find((c) => c.slug === categorySlug)?.id ?? null,
    })),
  }
}
function loadCms(): DemoCms {
  try {
    const raw = localStorage.getItem(CMS_KEY)
    if (raw) return JSON.parse(raw) as DemoCms
  } catch { /* fall through to a fresh copy */ }
  const fresh = freshCms()
  saveCms(fresh)
  return fresh
}
function saveCms(db: DemoCms) {
  try { localStorage.setItem(CMS_KEY, JSON.stringify(db)) } catch {
    throw problem(507, 'This browser has no room left for demo content (uploaded images are kept in it). Remove an image or reset the demo data.')
  }
}
const loadEnquiries = (): DemoEnquiry[] => { try { return JSON.parse(localStorage.getItem(ENQUIRIES_KEY) ?? '[]') as DemoEnquiry[] } catch { return [] } }
const saveEnquiries = (list: DemoEnquiry[]) => { try { localStorage.setItem(ENQUIRIES_KEY, JSON.stringify(list.slice(0, 500))) } catch { /* storage full */ } }

/** "Reset demo data": brand, pages, blog and enquiries go back to the start. */
export function resetDemoCms() {
  try { for (const k of [CMS_KEY, ENQUIRIES_KEY]) localStorage.removeItem(k) } catch { /* storage unavailable */ }
}

const isMainAdmin = () => staffAuth.user?.role === 'main_admin'
function mustBeMain(action: string) {
  if (!staffAuth.user) throw problem(401, 'Your staff session has expired. Sign in again.')
  if (!isMainAdmin()) throw problem(403, `Only the main admin can ${action}`)
}
function mustBeStaff() {
  if (!staffAuth.user) throw problem(401, 'Your staff session has expired. Sign in again.')
}
const hotelName = (id: string | null) => (id ? demoCatalog().hotels.find((h) => h.id === id)?.name ?? null : null)
const fileToDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader()
  r.onload = () => resolve(String(r.result))
  r.onerror = () => reject(problem(400, 'Could not read that image'))
  r.readAsDataURL(file)
})
/** Demo images are data: URLs kept in the browser; everything else is an https URL. */
const demoImageUrl = (src: string | null | undefined) => (src ? src : null)

const bad = (code: 400 | 409, msg: string) => problem(code, msg)

function checkLinks(where: string, links: SiteLink[], max: number) {
  if (links.length > max) throw bad(400, `${where}: at most ${max} links`)
  links.forEach((l, i) => {
    if (!l.label?.trim() || l.label.length > 40) throw bad(400, `Footer: every link needs a label (up to 40 characters) (${where}, link ${i + 1})`)
    if (!hrefOk(l.href ?? '')) throw bad(400, `Footer link "${l.label}": use a page path like /about, or an https://, mailto: or tel: address`)
  })
}

/** The Postgres rules from `app.check_site_settings`, with the same messages. */
function checkSite(site: DemoCms['site']) {
  for (const mode of ['light', 'dark'] as const) {
    const failed = contrastChecks(site.brand[mode]).find((c) => !c.ok)
    if (failed) throw bad(400, `${mode === 'light' ? 'Light' : 'Dark'} mode: ${failed.label.toLowerCase()} is ${failed.ratio.toFixed(2)}:1, needs at least ${failed.min}:1`)
  }
  const p = site.promo
  if (p.message.length > 160 || p.linkLabel.length > 30) throw bad(400, 'Promo banner: a message of up to 160 characters and a link label of up to 30')
  if (p.enabled && !p.message.trim()) throw bad(400, 'Promo banner: write a message, or switch the banner off')
  if (p.linkHref && !hrefOk(p.linkHref)) throw bad(400, 'Promo banner: the link needs a page path like /hotels, or an https:// address')
  if (!p.linkHref !== !p.linkLabel.trim()) throw bad(400, 'Promo banner: a link needs both a label and an address')
  const f = site.footer
  if (f.about.length > 300 || f.bottomText.length > 160) throw bad(400, 'Footer: about text (300), columns, bottom text (160) and bottom links')
  if (f.columns.length > 4) throw bad(400, 'Footer: at most 4 columns')
  f.columns.forEach((c, i) => {
    if (!c.title.trim() || c.title.length > 40 || c.links.length > 8) throw bad(400, `Footer column ${i + 1}: a title (up to 40 characters) and at most 8 links`)
    checkLinks(`Footer column "${c.title}"`, c.links, 8)
  })
  checkLinks('Footer bottom bar', f.bottomLinks, 6)
}

const BAD_HTML = /<\s*\/?\s*(script|style|iframe|object|embed|svg|math|form|input|textarea|link|meta|base)\b|javascript:|vbscript:|data:text|\son[a-z]+\s*=/i

/** The block rules from `app.check_cms_page`. */
function checkBlocks(blocks: PageBlock[]) {
  if (blocks.length > 30) throw bad(400, 'A page can have at most 30 blocks')
  blocks.forEach((b, i) => {
    const n = i + 1
    const len = (s: string | undefined, max: number) => (s ?? '').length <= max
    switch (b.type) {
      case 'rich_text':
        if (!len(b.html, 20000)) throw bad(400, `Block ${n} (text): up to 20,000 characters of text`)
        if (BAD_HTML.test(b.html)) throw bad(400, `Block ${n} (text) contains HTML that is not allowed (scripts, frames, styles or event handlers)`)
        break
      case 'features':
        if (!len(b.title, 120) || b.items.length < 1 || b.items.length > 12) throw bad(400, `Block ${n} (features): an optional title and 1 to 12 items`)
        if (b.items.some((it) => !it.title.trim() || !len(it.title, 80) || !len(it.text, 300) || !(FEATURE_ICONS as readonly string[]).includes(it.icon ?? 'sparkles'))) {
          throw bad(400, `Block ${n} (features): each item needs a title (80), optional text (300) and a known icon`)
        }
        break
      case 'faq':
        if (!len(b.title, 120) || b.items.length < 1 || b.items.length > 30) throw bad(400, `Block ${n} (questions): an optional title and 1 to 30 questions`)
        if (b.items.some((it) => !it.question.trim() || !it.answer.trim() || !len(it.question, 200) || !len(it.answer, 2000))) {
          throw bad(400, `Block ${n} (questions): each needs a question (200) and an answer (2,000)`)
        }
        break
      case 'cta':
        if (!b.title.trim() || !len(b.title, 120) || !len(b.text, 300) || !b.label.trim() || !len(b.label, 30)) {
          throw bad(400, `Block ${n} (call to action): a title (120), optional text (300) and a button label (30)`)
        }
        if (!hrefOk(b.href)) throw bad(400, `Block ${n} (call to action): the button needs a page path like /hotels, or an https:// address`)
        break
      case 'image':
        if (!b.image || !len(b.alt, 200) || !len(b.caption, 200)) throw bad(400, `Block ${n} (image): an image (uploaded, or an https:// address), alt text and a caption (200 each)`)
        break
      case 'contact_form':
        if (!len(b.title, 120) || !len(b.text, 300)) throw bad(400, `Block ${n} (contact form): an optional title (120) and text (300)`)
        break
      default:
        throw bad(400, `Block ${n}: "${(b as { type: string }).type}" is not a block type`)
    }
  })
}

const stripDerived = (blocks: PageBlock[]): PageBlock[] => blocks.map((b) => {
  if (b.type !== 'image') return b
  const { imageUrl: _u, ...rest } = b
  return rest
})
const withUrls = (p: CmsPage): CmsPage => ({
  ...p,
  hero: { ...p.hero, imageUrl: demoImageUrl(p.hero.image) },
  blocks: p.blocks.map((b) => (b.type === 'image' ? { ...b, imageUrl: demoImageUrl(b.image) } : b)),
})

function demoSiteContent(db: DemoCms): SiteContent {
  return {
    ...db.site,
    contact: readDemoSettings().contact,
    pages: db.pages.filter((p) => p.isPublished).map(({ slug, kind, title, subtitle }) => ({ slug, kind, title, subtitle }))
      .sort((a, b) => a.slug.localeCompare(b.slug)),
  }
}

const isLive = (p: DemoCms['posts'][number]) => p.status === 'published' && !!p.publishedAt && Date.parse(p.publishedAt) <= Date.now()
function shapeDemoPost(db: DemoCms, p: DemoCms['posts'][number]): BlogPost {
  const { categoryId, bodyHtml: _b, ...rest } = p
  const c = db.categories.find((x) => x.id === categoryId)
  return { ...rest, coverUrl: demoImageUrl(p.coverImage), category: c ? { id: c.id, slug: c.slug, name: c.name } : null }
}
const byDate = (a: { publishedAt: string | null }, b: { publishedAt: string | null }) =>
  (b.publishedAt ? Date.parse(b.publishedAt) : Infinity) - (a.publishedAt ? Date.parse(a.publishedAt) : Infinity)
const withCounts = (db: DemoCms, live: boolean): BlogCategory[] => [...db.categories]
  .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
  .map((c) => ({ ...c, posts: db.posts.filter((p) => p.categoryId === c.id && (!live || isLive(p))).length }))

function checkPost(p: DemoCms['posts'][number], db: DemoCms) {
  if (!SLUG.test(p.slug) || p.slug.length > 80) throw bad(400, '"slug" must be lower-case words joined by hyphens, like gift-cards')
  if (!p.title.trim() || p.title.length > 160) throw bad(400, 'A post needs a title of up to 160 characters')
  if (p.excerpt.length > 300) throw bad(400, 'The excerpt can be at most 300 characters')
  if (p.bodyHtml.length > 50000) throw bad(400, 'A post can be at most 50,000 characters')
  if (BAD_HTML.test(p.bodyHtml)) throw bad(400, 'The post contains HTML that is not allowed (scripts, frames, styles or event handlers)')
  if (db.posts.some((x) => x.id !== p.id && x.slug === p.slug)) throw bad(409, `Another post already uses the address "${p.slug}"`)
}

const localCms: CmsApi = {
  async site() { return latency(demoSiteContent(loadCms())) },
  async page(slug) {
    const p = loadCms().pages.find((x) => x.slug === slug && x.kind === 'page' && x.isPublished)
    if (!p) throw problem(404, 'No page at this address (it may be unpublished)')
    return latency(withUrls(p))
  },
  async blog({ category, page = 1, pageSize = 9 }) {
    const db = loadCms()
    const cat = category ? db.categories.find((c) => c.slug === category) : undefined
    if (category && !cat) throw problem(404, `There is no blog category "${category}"`)
    const live = db.posts.filter(isLive).filter((p) => !cat || p.categoryId === cat.id).sort(byDate)
    const from = (page - 1) * pageSize
    return latency({ items: live.slice(from, from + pageSize).map((p) => shapeDemoPost(db, p)), total: live.length, page, pageSize, categories: withCounts(db, true) })
  },
  async post(slug) {
    const db = loadCms()
    const p = db.posts.find((x) => x.slug === slug && isLive(x))
    if (!p) throw problem(404, 'No post at this address (it may not be published yet)')
    const more = db.posts.filter((x) => x.id !== p.id && isLive(x)).sort(byDate).slice(0, 3).map((x) => shapeDemoPost(db, x))
    return latency({ ...shapeDemoPost(db, p), bodyHtml: p.bodyHtml, more })
  },
  async sendEnquiry(input) {
    if (input.website?.trim()) return latency({ received: true as const })
    const name = input.name.trim()
    const email = input.email.trim().toLowerCase()
    const message = input.message.trim()
    const ref = input.bookingReference?.trim().toUpperCase() || null
    if (!name) throw bad(400, 'Add your name')
    if (!EMAIL_RE.test(email)) throw bad(400, 'Add an email address we can reply to')
    if (message.length < 10) throw bad(400, 'Write a message of at least 10 characters')
    if (message.length > 4000) throw bad(400, 'A message can be at most 4,000 characters')
    if (ref && !REF_RE.test(ref)) throw bad(400, 'A booking reference looks like RV-1A2B3C4D')
    const all = loadEnquiries()
    const hourAgo = Date.now() - 3600_000
    const recent = all.filter((e) => Date.parse(e.createdAt) > hourAgo)
    const clientId = input.clientId ?? null
    if (recent.filter((e) => e.email === email).length >= 3 || (clientId && recent.filter((e) => e.clientId === clientId).length >= 5)) {
      throw problem(429, 'You have sent several messages in the last hour. Please wait a little before sending another.')
    }
    const hotel = input.hotelId ? demoCatalog().hotels.find((h) => h.id === input.hotelId && h.isActive) : undefined
    const row: DemoEnquiry = {
      id: crypto.randomUUID(), name, email, phone: input.phone?.trim() || null, topic: input.topic, hotelId: hotel?.id ?? null,
      bookingReference: ref, message, status: 'new', userId: customerAuth.user?.id ?? null, handledBy: null, handledAt: null,
      createdAt: now(), clientId,
    }
    saveEnquiries([row, ...all])
    demoNotifyStaff({
      kind: 'enquiry_received', hotelId: row.hotelId, bookingReference: ref, title: `New message from ${name}`,
      body: `${TOPIC_LABEL[row.topic]}${hotel ? ` · ${hotel.name}` : ''}: ${message.slice(0, 120)}${message.length > 120 ? '…' : ''}`,
      link: '/dashboard/brand-content?tab=enquiries', source: 'db:enquiries.new', dedupeKey: `enquiry:${row.id}`,
    })
    return latency({ received: true as const })
  },

  async adminSite() { mustBeMain('edit the brand and content'); return latency(demoSiteContent(loadCms())) },
  async updateSite(patch) {
    mustBeMain('edit the brand and content')
    const db = loadCms()
    const before = db.site
    const next = { ...before, ...structuredClone(patch), updatedAt: now() }
    if (patch.siteName !== undefined && (!patch.siteName.trim() || patch.siteName.length > 40)) throw bad(400, 'The site name needs 1 to 40 characters')
    if (patch.brand) next.brand = { light: lower(patch.brand.light), dark: lower(patch.brand.dark) }
    checkSite(next)
    const p = next.promo
    const moved = p.message !== before.promo.message || p.linkHref !== before.promo.linkHref || (p.enabled && !before.promo.enabled)
    next.promo = { ...p, version: moved ? before.promo.version + 1 : before.promo.version }
    db.site = next
    saveCms(db)
    return latency(demoSiteContent(db))
  },
  async uploadLogo(mode, file) {
    mustBeMain('change the logo')
    checkFile(file)
    const db = loadCms()
    db.site = { ...db.site, logos: { ...db.site.logos, [mode]: await fileToDataUrl(file) }, updatedAt: now() }
    saveCms(db)
    return latency(demoSiteContent(db))
  },
  async removeLogo(mode) {
    mustBeMain('change the logo')
    const db = loadCms()
    db.site = { ...db.site, logos: { ...db.site.logos, [mode]: null }, updatedAt: now() }
    saveCms(db)
    return latency(demoSiteContent(db))
  },
  async uploadAsset(_folder, file) {
    mustBeMain('upload images')
    checkFile(file)
    const url = await fileToDataUrl(file)
    return latency({ path: url, url })
  },

  async pages() {
    mustBeMain('edit pages')
    return latency(loadCms().pages.map(({ hero: _h, blocks: _b, seoDescription: _s, ...p }) => p)
      .sort((a, b) => a.kind.localeCompare(b.kind) || a.slug.localeCompare(b.slug)))
  },
  async adminPage(id) {
    mustBeMain('edit pages')
    const p = loadCms().pages.find((x) => x.id === id)
    if (!p) throw problem(404, 'Page not found')
    return latency(withUrls(p))
  },
  async createPage(input) {
    mustBeMain('add pages')
    const db = loadCms()
    const page: CmsPage = {
      id: crypto.randomUUID(), slug: input.slug ?? '', kind: 'page', isSystem: false, title: input.title ?? '', subtitle: input.subtitle ?? '',
      hero: { eyebrow: input.hero?.eyebrow, image: input.hero?.image ?? null }, blocks: stripDerived(input.blocks ?? []),
      seoDescription: input.seoDescription ?? '', isPublished: input.isPublished ?? true, updatedAt: now(),
    }
    checkPage(page, db)
    db.pages.push(page)
    saveCms(db)
    return latency(withUrls(page))
  },
  async updatePage(id, patch) {
    mustBeMain('edit pages')
    const db = loadCms()
    const i = db.pages.findIndex((x) => x.id === id)
    if (i < 0) throw problem(404, 'Page not found')
    const old = db.pages[i]!
    const page: CmsPage = {
      ...old, ...patch, kind: old.kind, isSystem: old.isSystem, updatedAt: now(),
      hero: patch.hero ? { eyebrow: patch.hero.eyebrow, image: patch.hero.image ?? null } : old.hero,
      blocks: patch.blocks ? stripDerived(patch.blocks) : old.blocks,
    }
    if (old.isSystem && page.slug !== old.slug) throw bad(409, `"${old.title}" is a built-in page: its address stays /${old.slug}`)
    checkPage(page, db)
    db.pages[i] = page
    saveCms(db)
    return latency(withUrls(page))
  },
  async deletePage(id) {
    mustBeMain('delete pages')
    const db = loadCms()
    const p = db.pages.find((x) => x.id === id)
    if (!p) throw problem(404, 'Page not found (it may already have been deleted)')
    if (p.isSystem) throw bad(409, `"${p.title}" is a built-in page: unpublish it instead of deleting it`)
    db.pages = db.pages.filter((x) => x.id !== id)
    saveCms(db)
    await latency(null)
  },

  async adminBlog() {
    mustBeMain('edit the blog')
    const db = loadCms()
    const items = [...db.posts].sort((a, b) => a.status.localeCompare(b.status) || byDate(a, b)).map((p) => shapeDemoPost(db, p))
    return latency({ items, categories: withCounts(db, false) })
  },
  async adminPost(id) {
    mustBeMain('edit the blog')
    const db = loadCms()
    const p = db.posts.find((x) => x.id === id)
    if (!p) throw problem(404, 'Post not found')
    return latency({ ...shapeDemoPost(db, p), bodyHtml: p.bodyHtml })
  },
  async createPost(input) {
    mustBeMain('write blog posts')
    const db = loadCms()
    const status = input.status ?? 'draft'
    const post: DemoCms['posts'][number] = {
      id: crypto.randomUUID(), slug: input.slug ?? '', title: input.title ?? '', excerpt: input.excerpt ?? '', bodyHtml: input.bodyHtml ?? '',
      coverImage: input.coverImage ?? null, coverAlt: input.coverAlt ?? '', categoryId: input.categoryId ?? null, status,
      publishedAt: input.publishedAt ?? (status === 'published' ? now() : null), authorName: input.authorName ?? '', updatedAt: now(),
    }
    checkPost(post, db)
    db.posts.push(post)
    saveCms(db)
    return latency(shapeDemoPost(db, post))
  },
  async updatePost(id, patch) {
    mustBeMain('edit blog posts')
    const db = loadCms()
    const i = db.posts.findIndex((x) => x.id === id)
    if (i < 0) throw problem(404, 'Post not found')
    const post = { ...db.posts[i]!, ...patch, updatedAt: now() } as DemoCms['posts'][number]
    if (post.status === 'published' && !post.publishedAt) post.publishedAt = now()
    checkPost(post, db)
    db.posts[i] = post
    saveCms(db)
    return latency(shapeDemoPost(db, post))
  },
  async deletePost(id) {
    mustBeMain('delete blog posts')
    const db = loadCms()
    if (!db.posts.some((x) => x.id === id)) throw problem(404, 'Post not found (it may already have been deleted)')
    db.posts = db.posts.filter((x) => x.id !== id)
    saveCms(db)
    await latency(null)
  },
  async createCategory(input) {
    mustBeMain('edit blog categories')
    const db = loadCms()
    const name = input.name?.trim() ?? ''
    if (!name || name.length > 60) throw bad(400, 'A category needs a name of up to 60 characters')
    const slug = input.slug ?? slugify(name)
    if (db.categories.some((c) => c.slug === slug || c.name.toLowerCase() === name.toLowerCase())) {
      throw bad(409, `A category called "${name}" (or with the address "${slug}") already exists`)
    }
    const cat = { id: crypto.randomUUID(), slug, name, description: input.description ?? '', sortOrder: input.sortOrder ?? 0 }
    db.categories.push(cat)
    saveCms(db)
    return latency({ ...cat, posts: 0 })
  },
  async updateCategory(id, patch) {
    mustBeMain('edit blog categories')
    const db = loadCms()
    const i = db.categories.findIndex((c) => c.id === id)
    if (i < 0) throw problem(404, 'Category not found')
    const cat = { ...db.categories[i]!, ...patch }
    if (!cat.name.trim() || cat.name.length > 60) throw bad(400, 'A category needs a name of up to 60 characters')
    if (db.categories.some((c) => c.id !== id && (c.slug === cat.slug || c.name.toLowerCase() === cat.name.toLowerCase()))) {
      throw bad(409, 'Another category already has that name or address')
    }
    db.categories[i] = cat
    saveCms(db)
    return latency({ ...cat, posts: db.posts.filter((p) => p.categoryId === id).length })
  },
  async deleteCategory(id) {
    mustBeMain('edit blog categories')
    const db = loadCms()
    if (!db.categories.some((c) => c.id === id)) throw problem(404, 'Category not found (it may already have been deleted)')
    db.categories = db.categories.filter((c) => c.id !== id)
    db.posts = db.posts.map((p) => (p.categoryId === id ? { ...p, categoryId: null } : p))
    saveCms(db)
    await latency(null)
  },

  async enquiries({ status = 'open', page = 1, pageSize = 20 }) {
    mustBeStaff()
    const scope = isMainAdmin() ? 'all' : 'hotels'
    const mine = new Set(staffAuth.user?.hotelIds ?? [])
    const visible = loadEnquiries().filter((e) => scope === 'all' || (e.hotelId && mine.has(e.hotelId)))
    const list = visible.filter((e) => (status === 'open' ? e.status === 'new' || e.status === 'read' : status === 'all' || e.status === status))
    const counts = { new: 0, read: 0, replied: 0, archived: 0 } as Record<EnquiryStatus, number>
    for (const e of visible) counts[e.status]++
    const from = (page - 1) * pageSize
    const items = list.slice(from, from + pageSize).map(({ clientId: _c, ...e }) => ({ ...e, hotelName: hotelName(e.hotelId) }))
    return latency({ items, total: list.length, page, pageSize, counts, scope } as EnquiryPage)
  },
  async setEnquiryStatus(id, status) {
    mustBeStaff()
    const all = loadEnquiries()
    const mine = new Set(staffAuth.user?.hotelIds ?? [])
    const i = all.findIndex((e) => e.id === id && (isMainAdmin() || (e.hotelId && mine.has(e.hotelId))))
    if (i < 0) throw problem(404, 'Message not found (or it is about a property you do not manage)')
    const e = { ...all[i]!, status, handledBy: staffAuth.user?.id ?? null, handledAt: now() }
    all[i] = e
    saveEnquiries(all)
    const { clientId: _c, ...rest } = e
    return latency({ ...rest, hotelName: hotelName(e.hotelId) })
  },
}

const lower = (s: Record<string, string>) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v.toLowerCase()])) as SiteContent['brand']['light']

function checkPage(p: CmsPage, db: DemoCms) {
  if (!SLUG.test(p.slug) || p.slug.length > 60) throw bad(400, '"slug" must be lower-case words joined by hyphens, like gift-cards')
  if (!p.title.trim() || p.title.length > 120) throw bad(400, 'A page needs a title of up to 120 characters')
  if (p.subtitle.length > 300 || p.seoDescription.length > 300) throw bad(400, 'The intro and search description can be at most 300 characters each')
  if ((p.hero.eyebrow ?? '').length > 40) throw bad(400, 'Page hero: a label of up to 40 characters and an optional image')
  if (p.kind === 'app' && (p.blocks.length || p.hero.image)) throw bad(400, 'This page is drawn by the app: only its title and intro can change')
  checkBlocks(p.blocks)
  if (db.pages.some((x) => x.id !== p.id && x.slug === p.slug)) throw bad(409, `Another page already uses the address "${p.slug}"`)
}

/* ---------------------------------------------------------------- supabase (via the Edge Function) */

const PUBLIC_TIMEOUT = 6000
const enc = encodeURIComponent
const qs = (q: Record<string, string | number | undefined>) => {
  const s = new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)])).toString()
  return s ? `?${s}` : ''
}
const staff = async <T,>(path: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE' = 'GET', body?: unknown) =>
  fetchAPI<T>(path, { method, body, token: await staffToken() })
const upload = async <T,>(path: string, file: File) => {
  checkFile(file)
  const form = new FormData()
  form.append('file', file)
  return fetchAPI<T>(path, { method: 'POST', form, token: await staffToken() })
}

const supabaseCms: CmsApi = {
  // Public reads give up after a while, so the built-in content shows instead of a spinner that never ends.
  site: () => fetchAPI('/site', { timeoutMs: PUBLIC_TIMEOUT }),
  page: (slug) => fetchAPI(`/pages/${enc(slug)}`, { timeoutMs: PUBLIC_TIMEOUT }),
  blog: (q) => fetchAPI(`/blog${qs(q)}`, { timeoutMs: PUBLIC_TIMEOUT }),
  post: (slug) => fetchAPI(`/blog/${enc(slug)}`, { timeoutMs: PUBLIC_TIMEOUT }),
  async sendEnquiry(input) {
    // Signed-in guests send as themselves (the message is linked to the account); others anonymously.
    const token = customerAuth.user ? await customerAuth.token().catch(() => null) : null
    return fetchAPI('/enquiries', { method: 'POST', body: input, token })
  },
  adminSite: () => staff('/admin/site'),
  updateSite: (patch) => staff('/admin/site', 'PATCH', patch),
  uploadLogo: (mode, file) => upload(`/admin/site/logos/${mode}`, file),
  removeLogo: (mode) => staff(`/admin/site/logos/${mode}`, 'DELETE'),
  uploadAsset: (folder, file) => upload(`/admin/assets?folder=${folder}`, file),
  pages: async () => (await staff<{ items: CmsPageListItem[] }>('/admin/pages')).items,
  adminPage: (id) => staff(`/admin/pages/${enc(id)}`),
  createPage: (input) => staff('/admin/pages', 'POST', input),
  updatePage: (id, patch) => staff(`/admin/pages/${enc(id)}`, 'PATCH', patch),
  deletePage: (id) => staff(`/admin/pages/${enc(id)}`, 'DELETE'),
  adminBlog: () => staff('/admin/blog'),
  adminPost: (id) => staff(`/admin/blog/posts/${enc(id)}`),
  createPost: (input) => staff('/admin/blog/posts', 'POST', input),
  updatePost: (id, patch) => staff(`/admin/blog/posts/${enc(id)}`, 'PATCH', patch),
  deletePost: (id) => staff(`/admin/blog/posts/${enc(id)}`, 'DELETE'),
  createCategory: (input) => staff('/admin/blog/categories', 'POST', input),
  updateCategory: (id, patch) => staff(`/admin/blog/categories/${enc(id)}`, 'PATCH', patch),
  deleteCategory: (id) => staff(`/admin/blog/categories/${enc(id)}`, 'DELETE'),
  enquiries: (q) => staff(`/admin/enquiries${qs(q)}`),
  setEnquiryStatus: (id, status) => staff(`/admin/enquiries/${enc(id)}`, 'PATCH', { status }),
}

export const cmsApi: CmsApi = isSupabaseConfigured ? supabaseCms : localCms
