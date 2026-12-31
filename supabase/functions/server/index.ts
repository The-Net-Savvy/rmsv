// Roomsville API: one Hono app on Deno, served by Supabase Edge Functions under /server.
//
//   local:  supabase start                      (serves every function in supabase/functions)
//           → http://127.0.0.1:54321/functions/v1/server/health
//   deploy: supabase functions deploy server --use-api
//
// Conventions (see CLAUDE.md):
//   • The database is snake_case, the API is camelCase. keysToCamel/keysToSnake are the only converters.
//   • Every error is { "error": "message" } with a real HTTP status, and the message names the cause.
//   • Reads run with the caller's own token, so Postgres RLS decides what they see. The service-role
//     client is used only where the caller can't act for themselves (/seed, role lookup).

import '@supabase/functions-js/edge-runtime.d.ts'
import { Hono, type Context } from 'hono'
import { cors } from 'hono/cors'
import { createClient, type SupabaseClient, type User } from '@supabase/supabase-js'

/** Bump on every change to this function: `npm run env:check` compares it with what each project runs. */
export const VERSION = '0.18.24'

// ---------------------------------------------------------------------------
// Environment
// ---------------------------------------------------------------------------

function env(name: string): string | undefined {
  const v = Deno.env.get(name)
  return v && v.trim() ? v.trim() : undefined
}
/** First key from Supabase's newer JSON key maps (SUPABASE_PUBLISHABLE_KEYS / SUPABASE_SECRET_KEYS). */
function firstKey(name: string): string | undefined {
  try {
    const map = JSON.parse(env(name) ?? '{}') as Record<string, string>
    return Object.values(map)[0]
  } catch {
    return undefined
  }
}

const SUPABASE_URL = env('SUPABASE_URL')!
/** The URL browsers use. Locally SUPABASE_URL is the internal gateway (http://kong:8000), so set this. */
const PUBLIC_URL = (env('PUBLIC_SUPABASE_URL') ?? SUPABASE_URL).replace(/\/$/, '')
const ROOM_IMAGES_BUCKET = 'room-images'
const ANON_KEY = env('SUPABASE_ANON_KEY') ?? firstKey('SUPABASE_PUBLISHABLE_KEYS')!
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY') ?? firstKey('SUPABASE_SECRET_KEYS')!
const ALLOWED_ORIGINS = (env('ALLOWED_ORIGINS') ?? 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',').map((o) => o.trim()).filter(Boolean)

/**
 * Stage 18.6: with ROOT_DOMAIN set (e.g. roomsville.com, or localhost:5173 locally) Roomsville runs as a SaaS:
 * the marketing site on the root, staff on app.<root>, each property on <slug>.<root>. Without it, one site at
 * PUBLIC_SITE_URL serves everything (single-tenant, as before). Local roots (localhost, *.localhost) use http.
 */
export function rootDomain(): string | null {
  const r = (env('ROOT_DOMAIN') ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
  return r || null
}
const schemeFor = (host: string) => (/^(localhost|127\.0\.0\.1)(:|$)|\.localhost(:|$)/.test(host) ? 'http' : 'https')
/** Where an origin is one of this deployment's own addresses: the root or any subdomain of it. */
export function ownOrigin(origin: string, root = rootDomain()): boolean {
  if (!root) return false
  const m = /^(https?):\/\/([a-z0-9.-]+(?::\d+)?)$/.exec(origin.toLowerCase())
  if (!m || m[1] !== schemeFor(root)) return false
  return m[2] === root || (m[2]!.endsWith(`.${root}`) && /^[a-z0-9-]+$/.test(m[2]!.slice(0, -root.length - 1)))
}

const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
/** Bypasses RLS. Only for work the caller can't do as themselves. */
const admin = createClient(SUPABASE_URL, SERVICE_KEY, noSession)

/** A client that acts as the caller (anon key + their token), so RLS applies. */
function clientFor(token?: string): SupabaseClient {
  return createClient(SUPABASE_URL, ANON_KEY, {
    ...noSession,
    global: { headers: token ? { Authorization: `Bearer ${token}` } : {} },
  })
}

// ---------------------------------------------------------------------------
// Case conversion — the single place snake_case ⇄ camelCase happens
// ---------------------------------------------------------------------------

type Json = null | boolean | number | string | Json[] | { [k: string]: Json }

const toCamel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase())
const toSnake = (s: string) => s.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)

function convertKeys(value: unknown, fn: (k: string) => string): unknown {
  if (Array.isArray(value)) return value.map((v) => convertKeys(v, fn))
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [fn(k), convertKeys(v, fn)]))
  }
  return value
}
export const keysToCamel = <T = Json>(value: unknown) => convertKeys(value, toCamel) as T
export const keysToSnake = <T = Json>(value: unknown) => convertKeys(value, toSnake) as T

// ---------------------------------------------------------------------------
// Errors: always { error } with the right status
// ---------------------------------------------------------------------------

export class ApiError extends Error {
  constructor(public status: 400 | 401 | 402 | 403 | 404 | 405 | 409 | 410 | 413 | 415 | 422 | 429 | 500 | 502 | 503, message: string) {
    super(message)
  }
}

interface PgError { code?: string; message?: string; details?: string | null; hint?: string | null }

/** Turn a PostgREST/Postgres error into an ApiError that says what actually went wrong. */
function fromDb(err: PgError, what = 'record'): ApiError {
  switch (err.code) {
    case 'PGRST116': return new ApiError(404, `${what[0]!.toUpperCase()}${what.slice(1)} not found`)
    case '42501':
      // Our own triggers raise 42501 with a message that names the rule; RLS denials don't.
      if (err.message && !/row-level security|permission denied/i.test(err.message)) return new ApiError(403, err.message)
      return new ApiError(403, `You don't have permission to change this ${what}`)
    // Checkout names the hotel; the insert trigger only knows its id.
    case 'RVH01': return new ApiError(409, err.message && !/^Hotel [0-9a-f-]{36} /.test(err.message)
      ? `${err.message} (it is inactive)` : 'This hotel is not taking bookings right now (it is inactive)')
    // Holds (Stage 8): not enough rooms left (the message says how many), or the hold is over.
    case 'RVH02': return new ApiError(409, err.message ?? 'Not enough rooms are left for those dates')
    // Payments (Stage 10): the option isn't offered, nothing to pay, or the currency is locked.
    case 'RVP01':
    case 'RVP02':
    case 'RVP04': // Stage 14b: online payment switched off for the whole platform
    case 'RVC01':
    case 'RVQ01': // too many rooms, nights or unpaid bookings to reserve without paying
      return new ApiError(409, err.message ?? 'That payment option is not available')
    // Cancellations (Stage 10b): already checked in, too late online, or reopening a refunded booking.
    case 'RVB01':
    case 'RVB02':
    case 'RVB03': return new ApiError(409, err.message ?? 'This booking can no longer be changed')
    // Stage 18.7: a manage-booking link past its expiry.
    case 'RVT01': return new ApiError(410, err.message ?? 'This booking link has expired')
    // Accounts (Stage 11): an upcoming stay blocks deleting the account.
    // Admin operations (Stage 14a): a room switched off or under maintenance, a block over a booking,
    // or a desk payment that doesn't fit the booking.
    case 'RVR01':
    case 'RVR02':
    case 'RVP03': return new ApiError(409, err.message ?? 'That change is not possible for this room or booking')
    // Staff (Stage 14b): a guest account can't be staff, nobody changes or removes themselves, and
    // there is always a main admin.
    case 'RVS01':
    case 'RVS02':
    case 'RVS03':
    case 'RVS04': // Stage 18.3: every organization keeps an owner
      return new ApiError(409, err.message ?? 'That change to the team is not allowed')
    // Owners and properties (Stage 18.4–18.5): a reserved or taken address, an unfinished or already live property.
    case 'RVO01':
    case 'RVO02':
    case 'RVO03':
    case 'RVO04':
    // Stage 18.8: a move the super admin can't make (already there, suspending a pending one) or approving
    // a property its team hasn't submitted.
    case 'RVO06':
    case 'RVO07':
    case 'RVO08':
    case 'RVO09': return new ApiError(409, err.message ?? 'That property change is not possible')
    // Stage 18.10: the organization's free trial has ended (no bookings, no new properties).
    case 'RVO10': return new ApiError(409, err.message ?? 'The free trial has ended: subscribe to continue')
    // Registered hotels: no owner yet (it can't go live or be subscribed), or it already has one.
    case 'RVO12':
    case 'RVO13': return new ApiError(409, err.message ?? 'That is not possible for this property')
    case 'RVO11': return new ApiError(409, err.message ?? 'Some sample rooms have bookings: keep them instead')
    case 'RVD01': return new ApiError(409, err.message ?? 'You already have a demo request open')
    // Billing: over the plan's property limit, no online price in this currency, the platform's own organization.
    case 'RVG01':
    case 'RVG02':
    case 'RVG03': return new ApiError(409, err.message ?? 'That plan can\'t be paid for online')
    // Property types: the plan doesn't include this (a website, calendars, analytics, an own domain, another type), or the type is fixed.
    case 'RVG05': return new ApiError(409, err.message ?? 'Your plan does not include this')
    case 'RVO14': return new ApiError(409, err.message ?? 'The property type is fixed once the property is live')
    // Calendar sync: a room already follows 5 calendars.
    case 'RVI01': return new ApiError(409, err.message ?? 'This room follows too many calendars')
    case 'RVG04': return new ApiError(429, err.message ?? 'Too many payment attempts: wait a while and try again')
    case 'RVD02': return new ApiError(409, err.message ?? 'That demo request has already moved on')
    case 'RVO05': return new ApiError(403, err.message ?? 'Sign-ups are closed on this site')
    case 'RVU01': return new ApiError(409, err.message ?? 'This account has an upcoming stay, so it cannot be deleted yet')
    // Brand and content (Stage 15): unreadable colours, bad links or blocks (the message names which),
    // and built-in pages that keep their address. Too many contact messages is a 429.
    case 'RVW01':
    case 'RVW02':
    case 'RVW03': return new ApiError(400, err.message ?? 'That content is not allowed')
    case 'RVW04': return new ApiError(409, err.message ?? 'Built-in pages keep their address and cannot be deleted')
    case 'RVE01': return new ApiError(429, err.message ?? 'Too many messages: wait a little before sending another')
    case 'RVH03':
    case 'RVH04': return new ApiError(410, err.message ?? 'This hold is no longer active')
    // Our availability functions raise these with a message meant for people.
    case '22023': return new ApiError(400, err.message ?? 'Invalid dates')
    case 'P0002': return new ApiError(404, err.message ?? `${what} not found`)
    case '23505': return new ApiError(409, `A ${what} with these details already exists`)
    case '23P01': return new ApiError(409, 'Those dates overlap an existing booking for this room')
    case '23503': return new ApiError(409, `This ${what} refers to something that doesn't exist or is still in use`)
    case '23514':
    case '22P02':
    case '22007':
    case '22008': return new ApiError(400, `Invalid ${what}: ${err.message ?? 'bad value'}`)
    case 'PGRST301':
    case 'PGRST302': return new ApiError(401, 'Your session has expired. Sign in again.')
    // Claims check failed, e.g. a token issued "in the future" because the server clocks disagree.
    case 'PGRST303': return new ApiError(401, 'Your session token was rejected (its time claims did not check out). Sign in again.')
  }
  console.error('Unhandled database error', err)
  return new ApiError(500, `Could not load ${what} (database error ${err.code ?? 'unknown'})`)
}

/** Unwrap a supabase-js result or throw an ApiError naming the cause. */
function must<T>(res: { data: T | null; error: PgError | null }, what?: string): T {
  if (res.error) throw fromDb(res.error, what)
  return res.data as T
}

// ---------------------------------------------------------------------------
// Auth helpers
// ---------------------------------------------------------------------------

export type Role = 'main_admin' | 'hotel_admin' | 'user'

function bearer(c: Context): string | undefined {
  const h = c.req.header('Authorization') ?? ''
  const m = /^Bearer\s+(.+)$/i.exec(h)
  return m?.[1]?.trim() || undefined
}

/** True for the project's public key (legacy anon JWT or sb_publishable_…), i.e. "no user". */
function isPublicKey(token: string): boolean {
  if (token === ANON_KEY || token.startsWith('sb_publishable_')) return true
  try {
    const payload = JSON.parse(atob(token.split('.')[1]!.replace(/-/g, '+').replace(/_/g, '/')))
    return payload?.role === 'anon'
  } catch {
    return false
  }
}

/**
 * The signed-in user behind the request, or null for anonymous callers.
 * A token that is present but invalid/expired is an error (401), not "anonymous",
 * so the client can tell the user to sign in again instead of silently showing less.
 */
export async function verifyUserToken(c: Context): Promise<{ user: User; token: string } | null> {
  const token = bearer(c)
  if (!token || isPublicKey(token)) return null
  const { data, error } = await admin.auth.getUser(token)
  if (error || !data.user) throw new ApiError(401, 'Your session has expired or is invalid. Sign in again.')
  return { user: data.user, token }
}

/** Staff role first (admins), then customer (users). null = signed in but no profile yet. */
export async function getUserRole(userId: string): Promise<Role | null> {
  const a = await admin.from('admins').select('role').eq('id', userId).maybeSingle()
  if (a.error) throw fromDb(a.error, 'admin profile')
  if (a.data) return a.data.role as Role
  const u = await admin.from('users').select('id').eq('id', userId).maybeSingle()
  if (u.error) throw fromDb(u.error, 'user profile')
  return u.data ? 'user' : null
}

async function requireUser(c: Context) {
  const auth = await verifyUserToken(c)
  if (!auth) throw new ApiError(401, 'Sign in to continue')
  return auth
}

// ---------------------------------------------------------------------------
// Query-string validation
// ---------------------------------------------------------------------------

function intParam(c: Context, name: string, def: number, min: number, max: number): number {
  const raw = c.req.query(name)
  if (raw === undefined || raw === '') return def
  const n = Number(raw)
  if (!Number.isInteger(n) || n < min || n > max) throw new ApiError(400, `"${name}" must be a whole number from ${min} to ${max}`)
  return n
}
function enumParam<T extends string>(c: Context, name: string, allowed: readonly T[], def: T): T {
  const raw = c.req.query(name)
  if (raw === undefined || raw === '') return def
  if (!allowed.includes(raw as T)) throw new ApiError(400, `"${name}" must be one of: ${allowed.join(', ')}`)
  return raw as T
}
function textParam(c: Context, name: string, max = 80): string | undefined {
  const raw = c.req.query(name)?.trim()
  if (!raw) return undefined
  if (raw.length > max) throw new ApiError(400, `"${name}" is too long (max ${max} characters)`)
  return raw
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/
/** PostgREST filter values must not carry its own syntax (commas, parentheses, wildcards). */
const safeLike = (s: string) => s.replace(/[%_,()*\\"]/g, ' ').trim()

// ---------------------------------------------------------------------------
// App
// ---------------------------------------------------------------------------

const app = new Hono().basePath('/server')

/**
 * Properties' own domains (https://www.sunrise.com): allowed once the super admin connected them. Each answer is kept for
 * five minutes, and at most 500 of them, so a stream of made-up origins neither fills memory nor asks Postgres every time.
 */
const ownDomains = new Map<string, { ok: boolean; until: number }>()
const knownOrigin = (origin: string) => ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin) || ownOrigin(origin)
export const originDomain = (origin: string) => /^https:\/\/((?:[a-z0-9-]+\.)+[a-z][a-z0-9-]*)$/.exec(origin.toLowerCase())?.[1] ?? null
app.use('*', async (c, next) => {
  const origin = c.req.header('origin')
  const host = origin && !knownOrigin(origin) ? originDomain(origin) : null
  if (host && rootDomain() && (ownDomains.get(origin!)?.until ?? 0) < Date.now()) {
    const { data, error } = await clientFor().rpc('site_by_domain', { p_domain: host })
    if (ownDomains.size >= 500) ownDomains.clear()
    if (!error) ownDomains.set(origin!, { ok: !!data, until: Date.now() + 5 * 60_000 })
  }
  await next()
})

app.use('*', cors({
  origin: (origin) => (knownOrigin(origin) || ownDomains.get(origin)?.ok ? origin : null),
  allowHeaders: ['authorization', 'apikey', 'content-type', 'x-client-info'],
  allowMethods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  maxAge: 86400,
}))

app.onError((err, c) => {
  if (err instanceof ApiError) return c.json({ error: err.message }, err.status)
  if (err instanceof SyntaxError) return c.json({ error: 'Request body is not valid JSON' }, 400)
  console.error('Unhandled error', err)
  return c.json({ error: 'Something went wrong on our side. Please try again.' }, 500)
})
app.notFound((c) => c.json({ error: `No such endpoint: ${c.req.method} ${new URL(c.req.url).pathname}` }, 404))

// --- health ----------------------------------------------------------------

/**
 * Is the API up, which function version runs, and which migration the database has reached (Stage 16).
 * The admin client because deployment_info and job_health are server-only: they return only a migration version, a
 * count, and whether the scheduled jobs (Stage 18.14) are off, ok or late.
 */
app.get('/health', async (c) => {
  const [db, info, jobs] = await Promise.all([
    admin.from('reservation_statuses').select('id', { count: 'exact', head: true }),
    admin.rpc('deployment_info'),
    admin.rpc('job_health'),
  ])
  const migration = info.error ? null : (info.data as { latest_migration: string | null; migrations: number | null } | null)
  return c.json({
    status: db.error ? 'degraded' : 'ok',
    version: VERSION,
    database: db.error ? 'unreachable' : 'ok',
    // null when the database predates Stage 16 (deployment_info missing): push the migrations.
    migration: migration?.latest_migration ?? null,
    migrations: migration?.migrations ?? null,
    jobs: jobs.error ? null : (jobs.data as { state: string } | null)?.state ?? null,
  }, db.error ? 503 : 200)
})

// --- who am I --------------------------------------------------------------

interface MemberHotel { hotel_id: string; organization_id: string; role: OrgRole }
interface MyMembership {
  organization_id: string; role: OrgRole; all_properties: boolean
  organization: { name: string; subscription?: string; trial_ends_at?: string | null; plan?: string | null; paid_until?: string | null; hotels?: { property_type: string }[] } | null
}

/**
 * The hotels a staff member works on, with their role at each (Stages 18.2–18.3): every hotel of an
 * organization they belong to with all_properties, plus the ones their limited memberships list. Same rule
 * as app.user_hotel_role; read as the caller (RLS shows people their own memberships and limits).
 */
async function memberHotels(db: SupabaseClient, userId: string, memberships?: MyMembership[]): Promise<MemberHotel[]> {
  const mine = memberships ?? must(await db.from('memberships').select('organization_id, role, all_properties, organization:organizations(name)')
    .eq('user_id', userId), 'memberships') as unknown as MyMembership[]
  const roleIn = new Map(mine.map((m) => [m.organization_id, m.role]))
  const wholeOrgs = mine.filter((m) => m.all_properties).map((m) => m.organization_id)
  const limitedOrgs = mine.filter((m) => !m.all_properties).map((m) => m.organization_id)
  const out = new Map<string, MemberHotel>()
  if (wholeOrgs.length) {
    const rows = must(await db.from('hotels').select('id, organization_id').in('organization_id', wholeOrgs), 'hotels') as { id: string; organization_id: string }[]
    rows.forEach((r) => out.set(r.id, { hotel_id: r.id, organization_id: r.organization_id, role: roleIn.get(r.organization_id)! }))
  }
  if (limitedOrgs.length) {
    const rows = must(await db.from('membership_hotels').select('hotel_id, organization_id').eq('user_id', userId).in('organization_id', limitedOrgs), 'hotel scope') as
      { hotel_id: string; organization_id: string }[]
    rows.forEach((r) => out.set(r.hotel_id, { hotel_id: r.hotel_id, organization_id: r.organization_id, role: roleIn.get(r.organization_id)! }))
  }
  return [...out.values()].sort((x, y) => x.hotel_id.localeCompare(y.hotel_id))
}
const memberHotelIds = async (db: SupabaseClient, userId: string) => (await memberHotels(db, userId)).map((h) => h.hotel_id)

/** Days a paid subscription keeps working after its paid time (app_config billing_grace_days). Service role: a setting. */
let graceCache: { days: number; at: number } | null = null
async function billingGraceDays(): Promise<number> {
  if (graceCache && Date.now() - graceCache.at < 600_000) return graceCache.days
  const row = await admin.from('app_config').select('value').eq('key', 'billing_grace_days').maybeSingle()
  const days = Number((row.data as { value?: unknown } | null)?.value ?? 7)
  graceCache = { days: Number.isFinite(days) ? days : 7, at: Date.now() }
  return graceCache.days
}
/** Mirrors app.subscription_locked: an ended trial, or paid time over for longer than the grace days. */
export function subscriptionLocked(subscription: string, trialEndsAt: string | null, paidUntil: string | null, graceDays: number, now = Date.now()) {
  if (subscription === 'trial') return !!trialEndsAt && Date.parse(trialEndsAt) <= now
  return subscription === 'active' && !!paidUntil && Date.parse(paidUntil) + graceDays * 86_400_000 <= now
}

/**
 * Who is signed in. Staff also get their organizations (with their role in each) and, unless they are a main
 * admin (every hotel, as owner), the hotels they work on and their role at each, so the dashboard shows only
 * what they may do. Postgres enforces it either way.
 */
app.get('/me', async (c) => {
  const { user, token } = await requireUser(c)
  const role = await getUserRole(user.id)
  const db = clientFor(token)
  const profile = role === 'user'
    ? must(await db.from('users').select('*').eq('id', user.id).single(), 'profile')
    : role
      ? must(await db.from('admins').select('*').eq('id', user.id).single(), 'profile')
      : null
  let organizations: { id: string; name: string; role: OrgRole; subscription: string; trial_ends_at: string | null; plan: string | null
    paid_until: string | null; locked: boolean; shortlet: boolean }[] | null = null
  let hotels: MemberHotel[] | null = null
  if (role === 'main_admin' || role === 'hotel_admin') {
    const mine = must(await db.from('memberships').select('organization_id, role, all_properties, organization:organizations(name, subscription, trial_ends_at, plan, paid_until, hotels(property_type))')
      .eq('user_id', user.id), 'memberships') as unknown as MyMembership[]
    // Stage 18.10: each organization's trial or paid time, and whether it has run out (Postgres locks it either way,
    // by the same rule: app.subscription_locked).
    const grace = await billingGraceDays()
    organizations = mine.map((m) => {
      const o = m.organization
      const trialEnds = o?.trial_ends_at ?? null
      const subscription = o?.subscription ?? 'active'
      return {
        id: m.organization_id, name: o?.name ?? '', role: m.role, subscription, trial_ends_at: trialEnds, plan: o?.plan ?? null,
        paid_until: o?.paid_until ?? null, locked: subscriptionLocked(subscription, trialEnds, o?.paid_until ?? null, grace),
        // Every property they can see is a shortlet: the dashboard speaks of units.
        shortlet: !!o?.hotels?.length && o.hotels.every((h) => h.property_type === 'shortlet'),
      }
    }).sort((a, b) => a.name.localeCompare(b.name))
    if (role === 'hotel_admin') hotels = await memberHotels(db, user.id, mine)
  }
  return c.json(keysToCamel({
    user: { id: user.id, email: user.email ?? null }, role, profile,
    hotel_ids: hotels?.map((h) => h.hotel_id) ?? null,
    hotel_roles: hotels?.map((h) => ({ hotel_id: h.hotel_id, role: h.role })) ?? null,
    organizations,
  }))
})

// --- Stage 18.4: owner self-signup ------------------------------------------------------------------

const SLUG_REASON: Record<string, string> = {
  invalid: 'The address must be 3–63 lowercase letters, numbers and single hyphens',
  reserved: 'That address is reserved: choose another',
  taken: 'That address is already taken: choose another',
}
async function slugCheck(slug: string) {
  const res = must(await clientFor().rpc('slug_available', { p_slug: slug }), 'address') as { slug: string; available: boolean; reason: string | null }
  return res
}

/** Is a property address free? (For the signup form; anyone may ask.) */
/**
 * Stage 18.6: what a property address shows. { slug, name, status: active | pending | suspended }, or 404 for an
 * address no property uses. Public: whether an address is taken was already public (/signup/slug).
 */
app.get('/site/:slug', async (c) => {
  const slug = c.req.param('slug').toLowerCase()
  if (slug.length > 63 || !SLUG.test(slug)) throw new ApiError(404, 'No property uses this address')
  const db = clientFor()
  const row = must(await db.rpc('site_status', { p_slug: slug }), 'property') as Row | null
  if (!row) throw new ApiError(404, 'No property uses this address')
  // The hotel's own brand colours, for every page of its site (readable only while the hotel is public).
  const look = must(await db.from('hotel_site_content').select('content, hotels!inner(slug)').eq('hotels.slug', slug).maybeSingle(), 'site content') as { content: Row } | null
  // An uploaded logo (a path in the room-images bucket) becomes its public address; the path itself stays private.
  const withLogo = (r: Row) => {
    const { logo_path, ...rest } = r
    return { ...rest, logo_url: logoAddress(r.logo_url as string | null, logo_path as string | null) }
  }
  return c.json(keysToCamel({ ...withLogo(row), ...hotelColours(look?.content ?? {}), properties: ((row.properties ?? []) as Row[]).map(withLogo) }))
})

/** Which property an own domain opens: { slug }, or 404. Public: the domain shows that property anyway. */
app.get('/site-by-domain/:domain', async (c) => {
  const domain = c.req.param('domain').toLowerCase()
  if (domain.length > 253 || !/^[a-z0-9.-]+$/.test(domain)) throw new ApiError(404, 'No property uses this domain')
  const slug = must(await clientFor().rpc('site_by_domain', { p_domain: domain }), 'property') as string | null
  if (!slug) throw new ApiError(404, 'No property uses this domain')
  c.header('Cache-Control', 'public, max-age=60')
  return c.json({ slug })
})

app.get('/signup/slug/:slug', async (c) => {
  const slug = c.req.param('slug')
  if (slug.length > 100) throw new ApiError(400, 'That address is too long')
  const res = await slugCheck(slug)
  return c.json(keysToCamel({ ...res, message: res.reason ? SLUG_REASON[res.reason] : null }))
})

/** What a property is. Hotels, guest houses and hostels take the hotel plans; shortlets have their own. */
const PROPERTY_TYPES = ['hotel', 'shortlet', 'guest_house', 'hostel'] as const

const OWNER_SIGNUP_FIELDS: Record<string, FieldSpec> = {
  propertyType: { kind: 'enum', values: [...PROPERTY_TYPES] },
  fullName: { kind: 'text', min: 1, max: 120 },
  organizationName: { kind: 'text', max: 120, nullable: true },
  propertyName: { kind: 'text', min: 1, max: 120 },
  slug: { kind: 'text', min: 3, max: 63 },
  city: { kind: 'text', min: 1, max: 80 },
  country: { kind: 'text', min: 1, max: 80 },
  phone: { kind: 'text', max: 40, nullable: true },
  currency: { kind: 'text', min: 3, max: 3, nullable: true },
}

/**
 * A hotel owner signs up: their account, organization, pending property and owner membership are created
 * together by Postgres (create_owner_signup, in the same transaction as the account). Supabase Auth sends
 * the confirmation email; they sign in at the staff login once confirmed. Everything is checked here first
 * so each problem gets its own message; Postgres checks it all again.
 */
app.post('/signup/owner', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['email', 'password', ...Object.keys(OWNER_SIGNUP_FIELDS)])
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) throw new ApiError(400, '"email" must be an email address')
  const password = typeof body.password === 'string' ? body.password : ''
  if (password.length < 8 || password.length > 72) throw new ApiError(400, 'The password must be 8 to 72 characters')
  const f = readFieldsFrom({ ...body, email: undefined, password: undefined }, OWNER_SIGNUP_FIELDS,
    ['fullName', 'propertyName', 'slug', 'city', 'country']) as Record<string, string | null | undefined>
  const slug = String(f.slug).trim().toLowerCase()
  const currency = f.currency ? String(f.currency).toUpperCase() : 'USD'
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(400, '"currency" must be a 3-letter code like USD')

  if ((await readConfig(clientFor())).ownerSignup === 'off') throw new ApiError(403, 'Sign-ups are closed on this site')
  const check = await slugCheck(slug)
  if (!check.available) throw new ApiError(check.reason === 'invalid' ? 400 : 409, SLUG_REASON[check.reason ?? 'invalid'])
  // Whether the email is already an account needs the service role (auth.users isn't readable otherwise).
  const found = must(await admin.rpc('staff_lookup_email', { p_email: email }), 'account') as { id: string } | null
  if (found) throw new ApiError(409, 'An account with this email already exists. Sign in instead, or use another email for your property.')

  // Sign up as the owner would from the browser (anon key), so Supabase Auth sends its confirmation email.
  const { data, error } = await clientFor().auth.signUp({
    email, password,
    options: {
      emailRedirectTo: `${APP_URL()}/admin/login?verified=1`,
      data: {
        signup: 'owner', full_name: f.fullName, organization_name: f.organizationName ?? null, property_name: f.propertyName,
        slug, city: f.city, country: f.country, phone: f.phone ?? null, currency, property_type: f.propertyType ?? 'hotel',
      },
    },
  })
  if (error) {
    const status = (error as { status?: number }).status
    if (status === 429 || /rate limit/i.test(error.message)) throw new ApiError(429, 'Too many sign-up emails were sent just now. Wait a few minutes, then try again.')
    if (/password/i.test(error.message)) throw new ApiError(400, error.message)
    if (/closed on this site/i.test(error.message)) throw new ApiError(403, 'Sign-ups are closed on this site')
    if (/already registered|already exists/i.test(error.message)) throw new ApiError(409, 'An account with this email already exists. Sign in instead, or use another email for your property.')
    // Postgres refused the signup (create_owner_signup): most likely the address was taken a moment ago.
    const again = await slugCheck(slug)
    if (!again.available) throw new ApiError(409, SLUG_REASON[again.reason ?? 'taken'])
    throw new ApiError(502, `Your account could not be created: ${error.message}`)
  }
  if (!data.user) throw new ApiError(502, 'Your account could not be created: the sign-up service returned no account')
  return c.json(keysToCamel({ email, slug, needs_confirmation: !data.session }), 201)
})

// --- /seed: default auth users (idempotent) ----------------------------------

interface SeedAccount {
  email: string
  password: string
  fullName: string
  kind: 'main_admin' | 'user'
}

function seedAccounts(): SeedAccount[] {
  return [
    {
      email: env('SEED_ADMIN_EMAIL') ?? 'admin@roomsville.test',
      password: env('SEED_ADMIN_PASSWORD') ?? 'roomsville-admin',
      fullName: 'Roomsville Admin',
      kind: 'main_admin',
    },
    {
      email: env('SEED_USER_EMAIL') ?? 'guest@roomsville.test',
      password: env('SEED_USER_PASSWORD') ?? 'roomsville-guest',
      fullName: 'Demo Guest',
      kind: 'user',
    },
  ]
}

async function findAuthUserByEmail(email: string): Promise<User | null> {
  const target = email.toLowerCase()
  for (let page = 1; page <= 50; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage: 200 })
    if (error) throw new ApiError(502, `Could not list auth users: ${error.message}`)
    const hit = data.users.find((u) => u.email?.toLowerCase() === target)
    if (hit) return hit
    if (data.users.length < 200) return null
  }
  return null
}

app.post('/seed', async (c) => {
  // Creates accounts with known passwords, so it must be switched on explicitly per environment.
  if (env('SEED_ENABLED') !== 'true') {
    throw new ApiError(403, 'Seeding is disabled in this environment (set SEED_ENABLED=true to allow it)')
  }

  const created: string[] = []
  const existing: string[] = []

  for (const acct of seedAccounts()) {
    let user = await findAuthUserByEmail(acct.email)
    if (user) {
      existing.push(acct.email)
    } else {
      const res = await admin.auth.admin.createUser({
        email: acct.email,
        password: acct.password,
        email_confirm: true,
        user_metadata: { full_name: acct.fullName },
        // staff: true stops the sign-up trigger from also creating a customer profile.
        app_metadata: acct.kind === 'main_admin' ? { seeded: true, staff: true } : { seeded: true },
      })
      if (res.error) {
        // Another tab may have created it between our lookup and now.
        user = await findAuthUserByEmail(acct.email)
        if (!user) throw new ApiError(502, `Could not create ${acct.email}: ${res.error.message}`)
        existing.push(acct.email)
      } else {
        user = res.data.user
        created.push(acct.email)
      }
    }

    // Profile rows are upserted every time, so a half-finished earlier run is repaired.
    if (acct.kind === 'main_admin') {
      must(await admin.from('admins').upsert(
        { id: user.id, email: acct.email, full_name: acct.fullName, role: 'main_admin' },
        { onConflict: 'id', ignoreDuplicates: true },
      ), 'admin profile')
      // Stage 18: the seeded main admin also owns the demo organization (when the seed created one).
      const org = must(await admin.from('organizations').select('id, owner_user_id').eq('is_default', true).maybeSingle(),
        'default organization') as { id: string; owner_user_id: string | null } | null
      if (org) {
        if (!org.owner_user_id) {
          must(await admin.from('organizations').update({ owner_user_id: user.id }).eq('id', org.id), 'default organization')
        }
        must(await admin.from('memberships').upsert(
          { user_id: user.id, organization_id: org.id, role: 'owner' },
          { onConflict: 'user_id,organization_id', ignoreDuplicates: true },
        ), 'membership')
      }
    } else {
      must(await admin.from('users').upsert(
        {
          id: user.id, email: acct.email, full_name: acct.fullName, phone: '+234 800 555 0100',
          address_line: '18 Adeola Odeku Street', city: 'Lagos', state: 'Lagos', postal_code: '101241', country: 'Nigeria',
        },
        { onConflict: 'id', ignoreDuplicates: true },
      ), 'user profile')
    }
  }

  return c.json({ created, existing }, created.length ? 201 : 200)
})

// --- reads ------------------------------------------------------------------

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/

interface Stay { checkIn: string; checkOut: string; rooms: number; adults: number; children: number }

/**
 * Optional stay in the query string: checkIn, checkOut (YYYY-MM-DD), rooms, adults, children.
 * Both dates or neither; the database checks the range itself (past dates, length).
 */
function stayParams(c: Context): Stay | null {
  const checkIn = c.req.query('checkIn')
  const checkOut = c.req.query('checkOut')
  if (!checkIn && !checkOut) return null
  if (!checkIn || !checkOut) throw new ApiError(400, 'Send both "checkIn" and "checkOut", or neither')
  for (const [k, v] of [['checkIn', checkIn], ['checkOut', checkOut]] as const) {
    if (!ISO_DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
  }
  const rooms = intParam(c, 'rooms', 1, 1, 9)
  const adults = intParam(c, 'adults', 2, 1, 36)
  const children = intParam(c, 'children', 0, 0, 36)
  if (adults < rooms) throw new ApiError(400, `Each room needs at least one adult (${rooms} rooms, ${adults} adults)`)
  return { checkIn, checkOut, rooms, adults, children }
}

/** Does one room of this type sleep its share of the party? Children may use adult beds, not the reverse. */
function fitsShare(type: { max_adults: number; max_children: number }, stay: Stay) {
  const adults = Math.ceil(stay.adults / stay.rooms)
  const children = Math.ceil(stay.children / stay.rooms)
  return type.max_adults >= adults && type.max_adults + type.max_children >= adults + children
}

interface Availability { hotel_id: string; room_type_id: string; total_rooms: number; available_rooms: number }

/** Free rooms per room type for the stay, from the room_type_availability RPC (bookings, holds, blocks). */
async function availability(db: SupabaseClient, stay: Stay, hotelId?: string) {
  const res = await db.rpc('room_type_availability', { p_check_in: stay.checkIn, p_check_out: stay.checkOut, p_hotel: hotelId ?? null })
  return new Map((must(res, 'availability') as Availability[]).map((a) => [a.room_type_id, a]))
}

const HOTEL_SORTS = ['name', 'price_asc', 'price_desc', 'rating'] as const

app.get('/hotels', async (c) => {
  const auth = await verifyUserToken(c)
  const page = intParam(c, 'page', 1, 1, 10_000)
  const pageSize = intParam(c, 'pageSize', 12, 1, 50)
  const sort = enumParam(c, 'sort', HOTEL_SORTS, 'name')
  const q = textParam(c, 'q')
  const city = textParam(c, 'city')
  const country = textParam(c, 'country')
  const minPrice = c.req.query('minPrice') ? intParam(c, 'minPrice', 0, 0, 1_000_000_000) : undefined
  const maxPrice = c.req.query('maxPrice') ? intParam(c, 'maxPrice', 0, 0, 1_000_000_000) : undefined
  // Prices are in each hotel's own currency, so a price filter compares within one currency only.
  const currency = (c.req.query('currency') ?? 'USD').toUpperCase()
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(400, '"currency" must be a 3-letter code like USD or NGN')
  const featured = enumParam(c, 'featured', ['true', 'false', 'any'] as const, 'any')
  const minStars = c.req.query('minStars') ? intParam(c, 'minStars', 1, 1, 5) : undefined
  const minRating = c.req.query('minRating') ? intParam(c, 'minRating', 1, 1, 5) : undefined
  const amenityCodes = (textParam(c, 'amenities', 300) ?? '').split(',').map((a) => a.trim()).filter(Boolean)
  if (amenityCodes.some((a) => !/^[a-z0-9-]+$/.test(a))) throw new ApiError(400, '"amenities" must be amenity codes separated by commas, e.g. wifi,pool')
  // Roomsville's marketplace: only live properties that are listed on it, all types or one.
  const marketplace = enumParam(c, 'marketplace', ['true', 'false'] as const, 'false') === 'true'
  const type = enumParam(c, 'type', ['any', ...PROPERTY_TYPES] as const, 'any')
  const stay = stayParams(c)

  const db = clientFor(auth?.token)

  // Narrow to hotels that have every requested amenity, and (with a stay) enough free rooms that fit.
  let onlyIds: string[] | null = null
  const roomsLeft = new Map<string, number>()
  if (amenityCodes.length) {
    const rows = must(await db.from('hotel_amenities').select('hotel_id, amenity:amenities!inner(code)').in('amenity.code', amenityCodes), 'amenities') as
      unknown as { hotel_id: string }[]
    const count = new Map<string, number>()
    for (const r of rows) count.set(r.hotel_id, (count.get(r.hotel_id) ?? 0) + 1)
    onlyIds = [...count].filter(([, n]) => n === amenityCodes.length).map(([id]) => id)
  }
  if (stay) {
    const [avail, types] = await Promise.all([
      availability(db, stay),
      db.from('room_types').select('id, hotel_id, max_adults, max_children').eq('is_active', true),
    ])
    for (const t of must(types, 'room types') as { id: string; hotel_id: string; max_adults: number; max_children: number }[]) {
      if (!fitsShare(t, stay)) continue
      roomsLeft.set(t.hotel_id, (roomsLeft.get(t.hotel_id) ?? 0) + (avail.get(t.id)?.available_rooms ?? 0))
    }
    const enough = [...roomsLeft].filter(([, n]) => n >= stay.rooms).map(([id]) => id)
    onlyIds = onlyIds ? onlyIds.filter((id) => enough.includes(id)) : enough
  }
  if (onlyIds && !onlyIds.length) return c.json({ items: [], page, pageSize, total: 0 })
  // The same filters feed the page query and, if needed, a count-only query.
  // deno-lint-ignore no-explicit-any
  const filtered = (query: any) => {
    // Guests never see inactive hotels in listings, even staff browsing the public site.
    query = query.eq('is_active', true)
    if (q) {
      const s = safeLike(q)
      if (s) query = query.or(`name.ilike.*${s}*,city.ilike.*${s}*,country.ilike.*${s}*`)
    }
    if (city) query = query.ilike('city', safeLike(city))
    if (country) query = query.ilike('country', safeLike(country))
    if (minPrice !== undefined) query = query.gte('min_price', minPrice)
    if (maxPrice !== undefined) query = query.lte('min_price', maxPrice)
    if (minPrice !== undefined || maxPrice !== undefined) query = query.eq('currency', currency)
    if (featured !== 'any') query = query.eq('is_featured', featured === 'true')
    if (minStars !== undefined) query = query.gte('star_rating', minStars)
    if (minRating !== undefined) query = query.gte('rating', minRating)
    if (marketplace) query = query.eq('on_marketplace', true)
    if (type !== 'any') query = query.eq('property_type', type)
    if (onlyIds) query = query.in('id', onlyIds)
    return query
  }

  let query = filtered(db.from('hotels_full').select('*', { count: 'exact' }))
  query = sort === 'price_asc' ? query.order('min_price', { ascending: true, nullsFirst: false })
    : sort === 'price_desc' ? query.order('max_price', { ascending: false, nullsFirst: false })
    : sort === 'rating' ? query.order('rating', { ascending: false, nullsFirst: false }).order('review_count', { ascending: false })
    : query.order('name')

  const from = (page - 1) * pageSize
  const res = await query.range(from, from + pageSize - 1)
  // A page past the end is a normal empty page, not an error. PostgREST omits the count then, so fetch it.
  if (res.error?.code === 'PGRST103') {
    const head = await filtered(db.from('hotels_full').select('id', { count: 'exact', head: true }))
    if (head.error) throw fromDb(head.error, 'hotels')
    return c.json({ items: [], page, pageSize, total: head.count ?? 0 })
  }
  const items = (must(res, 'hotels') as Row[]).map((h) => stay ? { ...h, available_rooms: roomsLeft.get(h.id as string) ?? 0 } : h)
  return c.json({ items: keysToCamel(items), page, pageSize, total: res.count ?? 0 })
})

/** Resolve :idOrSlug to a hotel row the caller may see, or 404. */
async function findHotel(db: SupabaseClient, idOrSlug: string) {
  const col = UUID.test(idOrSlug) ? 'id' : SLUG.test(idOrSlug) ? 'slug' : null
  if (!col) throw new ApiError(400, 'Hotel id must be a UUID or a slug like "harbour-house-valletta"')
  const res = await db.from('hotels_full').select('*').eq(col, idOrSlug).maybeSingle()
  const hotel = must(res, 'hotel') as Record<string, unknown> | null
  if (!hotel) throw new ApiError(404, `Hotel "${idOrSlug}" not found`)
  return hotel as { id: string } & Record<string, unknown>
}

const SETTINGS_SELECT = 'check_in_time, check_out_time, infant_max_age, child_max_age, min_check_in_age, ' +
  'cancellation_policy, house_rules, pets_allowed, smoking_allowed, infant_fee, child_fee, teen_fee, tax_rate, tax_label, ' +
  'accept_pay_at_hotel, accept_online_payment, free_cancellation_hours, late_cancellation_refund_percent, extra, updated_at'

/** Times come back as "15:00:00"; the API speaks "15:00". */
function shapeSettings(row: Row | null) {
  if (!row) return null
  const hhmm = (t: unknown) => (typeof t === 'string' ? t.slice(0, 5) : t)
  return { ...row, check_in_time: hhmm(row.check_in_time), check_out_time: hhmm(row.check_out_time) }
}

type Row = Record<string, unknown>

const PHOTO_SELECT = 'photos:room_type_images(id, url, storage_path, alt, sort_order)'
const ROOM_TYPE_SELECT = `*, amenities:room_type_amenities(amenity:amenities(id, code, name, icon)), rooms(count), ${PHOTO_SELECT}`

interface RawPhoto { id: string; url: string | null; storage_path: string | null; alt: string; sort_order: number }

/** A stored photo's public URL, or the external URL it was saved with. */
const photoUrl = (p: RawPhoto) =>
  p.url ?? `${PUBLIC_URL}/storage/v1/object/public/${ROOM_IMAGES_BUCKET}/${p.storage_path}`

/** Photos in display order: `images` (URLs, first = cover) and `photos` (with ids, for editing). */
function shapePhotos(photos: RawPhoto[] | undefined) {
  const sorted = [...(photos ?? [])].sort((a, b) => a.sort_order - b.sort_order)
  return {
    images: sorted.map(photoUrl),
    photos: sorted.map((p) => ({ id: p.id, url: photoUrl(p), alt: p.alt, sort_order: p.sort_order, stored: !!p.storage_path })),
  }
}

/** Flatten PostgREST's nested shapes into what the client wants. */
function shapeRoomType(rt: Record<string, unknown>) {
  const { amenities, rooms, photos, ...rest } = rt as {
    amenities?: { amenity: unknown }[]; rooms?: { count: number }[]; photos?: RawPhoto[]
  }
  return { ...rest, ...shapePhotos(photos), amenities: (amenities ?? []).map((a) => a.amenity), room_count: rooms?.[0]?.count ?? 0 }
}

/** "Amara Okafor" → "Amara O." (reviews show first name and initial only). */
const shortName = (full: string | null | undefined) => {
  const [first, ...rest] = (full ?? '').trim().split(/\s+/)
  if (!first) return 'Guest'
  const last = rest.at(-1)
  return last ? `${first} ${last[0]!.toUpperCase()}.` : first
}

/** Latest approved reviews of a hotel with the author's short name (RLS would also show a signed-in author or staff their pending ones). */
async function hotelReviews(db: SupabaseClient, hotelId: string, limit = 10) {
  const rows = must(await db.from('reviews').select('id, user_id, rating, title, body, created_at, room_type:room_types(id, name)')
    .eq('hotel_id', hotelId).eq('status', 'approved').order('created_at', { ascending: false }).limit(limit), 'reviews') as unknown as
    { id: string; user_id: string; rating: number; title: string; body: string; created_at: string; room_type: { id: string; name: string } | null }[]
  if (!rows.length) return []
  // Guests can't read other guests' profiles (RLS), but a review shows its author's first name.
  // Only full_name is read, and only "First L." leaves the function.
  const ids = [...new Set(rows.map((r) => r.user_id))]
  const names = must(await admin.from('users').select('id, full_name').in('id', ids), 'review authors') as { id: string; full_name: string }[]
  const byId = new Map(names.map((n) => [n.id, n.full_name]))
  return rows.map(({ user_id, ...r }) => ({ ...r, author: shortName(byId.get(user_id)) }))
}

/**
 * Each room type's rating from approved reviews (anyone may read those): { [roomTypeId]: { rating, review_count } }.
 * A room with no reviews yet has none; the site shows it as new.
 */
async function roomTypeRatings(db: SupabaseClient, filter: { hotelId?: string; roomTypeId?: string }) {
  let q = db.from('reviews').select('room_type_id, rating').eq('status', 'approved').not('room_type_id', 'is', null).limit(5000)
  if (filter.hotelId) q = q.eq('hotel_id', filter.hotelId)
  if (filter.roomTypeId) q = q.eq('room_type_id', filter.roomTypeId)
  const rows = must(await q, 'room ratings') as { room_type_id: string; rating: number }[]
  const sums = new Map<string, { sum: number; n: number }>()
  for (const r of rows) {
    const s = sums.get(r.room_type_id) ?? { sum: 0, n: 0 }
    s.sum += r.rating; s.n++
    sums.set(r.room_type_id, s)
  }
  return new Map([...sums].map(([id, s]) => [id, { rating: Math.round((s.sum / s.n) * 10) / 10, review_count: s.n }]))
}
const withRatings = (types: Row[], ratings: Map<string, { rating: number; review_count: number }>) =>
  types.map((t) => ({ ...t, rating: ratings.get(t.id as string)?.rating ?? null, review_count: ratings.get(t.id as string)?.review_count ?? 0 }))

/** A site photo: an https link as it is, an uploaded file ({hotel}/site/…) as its public address. */
const sitePhoto = (v: string) => (v.startsWith('https://') ? v : `${PUBLIC_URL}/storage/v1/object/public/${ROOM_IMAGES_BUCKET}/${v}`)
/** The hotel's own site words and photos, with photo paths turned into addresses. */
async function siteContent(db: SupabaseClient, hotelId: string, raw = false): Promise<Row> {
  const row = must(await db.from('hotel_site_content').select('content').eq('hotel_id', hotelId).maybeSingle(), 'site content') as { content: Row } | null
  const content = row?.content ?? {}
  if (raw) return content
  return Object.fromEntries(Object.entries(content).map(([k, v]) => [k,
    typeof v === 'string' && SITE_PHOTO_KEYS.includes(k) ? sitePhoto(v)
      : Array.isArray(v) ? v.map((x) => sitePhoto(String(x))) : v]))
}
const SITE_TEXT_KEYS = ['hero_eyebrow', 'hero_subtitle', 'how_title', 'how_text', 'story_line1', 'story_line2', 'story_line3',
  'story_aside', 'story_text', 'about_title', 'about_lead', 'about_story', 'about_rooms_title', 'about_rooms_text',
  'about_facilities_text', 'support_label']
const SITE_PHOTO_KEYS = ['hero_images', 'story_images', 'about_image', 'about_rooms_image', 'about_facilities_image', 'location_image']
const SITE_COLOUR_KEYS = ['brand_color', 'brand_color_dark']
/** Roomsville's default dark card colour: a hotel's dark-mode colour must stand out on it (as app.site_content_ok). */
const DARK_SURFACE = '#141a26'

/** WCAG contrast ratio of two #rrggbb colours, as app.contrast_ratio in Postgres. */
export function contrastRatio(a: string, b: string): number {
  const lum = (hex: string) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255
      return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * bl!
  }
  const [x, y] = [lum(a), lum(b)].sort((m, n) => n - m)
  return (x! + 0.05) / (y! + 0.05)
}
/** Why a hotel brand colour can't be used, or null when it can. `dark`: the dark-mode colour. */
export function hotelColourProblem(colour: string, dark = false): string | null {
  if (!/^#[0-9a-f]{6}$/.test(colour)) return 'must be a colour like #1d4ed8'
  if (contrastRatio('#ffffff', colour) < 3) return 'is too light: white button text on it would be hard to read'
  if (dark && contrastRatio(colour, DARK_SURFACE) < 3) return 'is too dark to stand out in dark mode'
  return null
}
/** The colours a hotel's own site uses: light mode, and dark mode (the light one when it reads well there). */
export function hotelColours(content: Row): { brand_color: string | null; brand_color_dark: string | null } {
  const light = typeof content.brand_color === 'string' && !hotelColourProblem(content.brand_color) ? content.brand_color : null
  const dark = typeof content.brand_color_dark === 'string' && !hotelColourProblem(content.brand_color_dark, true) ? content.brand_color_dark
    : light && !hotelColourProblem(light, true) ? light : null
  return { brand_color: light, brand_color_dark: dark }
}

/** Add the stay's free rooms (and whether one room fits the party) to shaped room types. */
function withAvailability(types: Row[], avail: Map<string, Availability> | null, stay: Stay | null) {
  if (!avail || !stay) return types
  return types.map((t) => ({
    ...t,
    available_rooms: avail.get(t.id as string)?.available_rooms ?? 0,
    fits_party: fitsShare(t as unknown as { max_adults: number; max_children: number }, stay),
  }))
}

app.get('/hotels/:idOrSlug', async (c) => {
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const stay = stayParams(c)
  const hotel = await findHotel(db, c.req.param('idOrSlug'))
  return c.json(keysToCamel(await hotelPage(db, hotel, stay)))
})

/** Everything a hotel's page shows, read as `db` may see it. */
async function hotelPage(db: SupabaseClient, hotel: { id: string } & Row, stay: ReturnType<typeof stayParams>) {
  const [avail, reviews, amenities, roomTypes, services, settings, contact, ratings, site] = await Promise.all([
    stay ? availability(db, stay, hotel.id) : null,
    hotelReviews(db, hotel.id, 30),
    db.from('hotel_amenities').select('amenity:amenities(id, code, name, icon, sort_order)').eq('hotel_id', hotel.id),
    db.from('room_types').select(ROOM_TYPE_SELECT).eq('hotel_id', hotel.id).eq('is_active', true).order('base_price'),
    db.from('services').select('id, name, description, price, pricing').eq('hotel_id', hotel.id).eq('is_active', true).order('price'),
    db.from('hotel_settings').select(SETTINGS_SELECT).eq('hotel_id', hotel.id).maybeSingle(),
    hotelContact(db, hotel.id as string),
    roomTypeRatings(db, { hotelId: hotel.id as string }),
    siteContent(db, hotel.id as string),
  ])

  const amenityList = (must(amenities, 'amenities') as unknown as { amenity: { sort_order: number } }[])
    .map((a) => a.amenity)
    .sort((a, b) => a.sort_order - b.sort_order)

  return {
    ...hotel,
    ...contact,
    amenities: amenityList,
    room_types: withRatings(withAvailability((must(roomTypes, 'room types') as Record<string, unknown>[]).map(shapeRoomType), avail, stay), ratings),
    services: must(services, 'services'),
    settings: shapeSettings(must(settings, 'hotel settings') as unknown as Row | null),
    reviews,
    site_content: site,
    stay,
  }
}

app.get('/hotels/:idOrSlug/room-types', async (c) => {
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const hotel = await findHotel(db, c.req.param('idOrSlug'))
  const [rows, ratings] = await Promise.all([
    db.from('room_types').select(ROOM_TYPE_SELECT).eq('hotel_id', hotel.id).eq('is_active', true).order('base_price'),
    roomTypeRatings(db, { hotelId: hotel.id as string }),
  ])
  return c.json(keysToCamel({ items: withRatings((must(rows, 'room types') as Record<string, unknown>[]).map(shapeRoomType), ratings) }))
})

app.get('/room-types/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room type id must be a UUID')
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const stay = stayParams(c)
  const res = await db.from('room_types')
    .select(`${ROOM_TYPE_SELECT}, hotel:hotels(id, slug, name, city, country, star_rating, cover_image, is_active, currency, settings:hotel_settings(${SETTINGS_SELECT}))`)
    .eq('id', id).eq('is_active', true).maybeSingle()
  const row = must(res, 'room type') as Record<string, unknown> | null
  if (!row) throw new ApiError(404, 'Room type not found')
  const { settings, ...hotel } = row.hotel as Row & { id: string; settings: Row | null }
  const [avail, services, ratings] = await Promise.all([
    stay ? availability(db, stay, hotel.id) : null,
    db.from('services').select('id, name, description, price, pricing').eq('hotel_id', hotel.id).eq('is_active', true).order('price'),
    roomTypeRatings(db, { roomTypeId: id }),
  ])
  const [shaped] = withRatings(withAvailability([shapeRoomType({ ...row, hotel: { ...hotel, settings: shapeSettings(settings) } })], avail, stay), ratings)
  return c.json(keysToCamel({ ...shaped, services: must(services, 'services'), stay }))
})

/** Free rooms of a room type per night, for the date picker: ?from=YYYY-MM-DD&to=YYYY-MM-DD (≤ 120 nights). */
app.get('/room-types/:id/calendar', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room type id must be a UUID')
  const from = c.req.query('from')
  const to = c.req.query('to')
  for (const [k, v] of [['from', from], ['to', to]] as const) {
    if (!v || !ISO_DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
  }
  const auth = await verifyUserToken(c)
  const res = await clientFor(auth?.token).rpc('room_type_calendar', { p_room_type: id, p_from: from, p_to: to })
  const nights = must(res, 'room type') as { night: string; available_rooms: number }[]
  return c.json(keysToCamel({ items: nights }))
})

/**
 * Price of a stay, computed by Postgres (quote_stay: the same rules the booking trigger uses).
 * ?roomTypeId&checkIn&checkOut&rooms&adults&ages=4,9&services=<serviceId>:<quantity>,…
 * `ages` has one age (0–17) per child; `children`, if sent, must match it.
 */
app.get('/quote', async (c) => {
  const roomTypeId = c.req.query('roomTypeId') ?? ''
  if (!UUID.test(roomTypeId)) throw new ApiError(400, '"roomTypeId" must be a UUID')
  const stay = stayParams(c)
  if (!stay) throw new ApiError(400, 'Choose both a check-in and a check-out date')
  const agesRaw = c.req.query('ages') ?? ''
  const ages = agesRaw === '' ? [] : agesRaw.split(',').map((a) => Number(a.trim()))
  if (ages.some((a) => !Number.isInteger(a) || a < 0 || a > 17)) throw new ApiError(400, '"ages" must be whole numbers from 0 to 17, comma-separated')
  if (c.req.query('children') !== undefined && stay.children !== ages.length) {
    throw new ApiError(400, `Add the age of each child (${stay.children} children, ${ages.length} ages)`)
  }
  const servicesRaw = c.req.query('services') ?? ''
  const services = servicesRaw === '' ? [] : servicesRaw.split(',').map((part) => {
    const [id, qty = '1'] = part.split(':')
    const quantity = Number(qty)
    if (!UUID.test(id ?? '')) throw new ApiError(400, '"services" must look like <serviceId>:<quantity>,…')
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 20) throw new ApiError(400, 'Service quantity must be from 1 to 20')
    return { service_id: id, quantity }
  })
  if (services.length > 20) throw new ApiError(400, 'Too many extras in one quote (max 20)')
  const auth = await verifyUserToken(c)
  const res = await clientFor(auth?.token).rpc('quote_stay', {
    p_room_type: roomTypeId, p_check_in: stay.checkIn, p_check_out: stay.checkOut,
    p_rooms: stay.rooms, p_adults: stay.adults, p_child_ages: ages, p_services: services,
  })
  return c.json(keysToCamel(must(res, 'room type') as Row))
})

// --- holds (Stage 8) ---------------------------------------------------------------------------

const CLIENT_ID = /^[A-Za-z0-9_-]{8,64}$/

/** The browser id sent as ?clientId= or in the body: one hold per browser. */
function clientIdFrom(value: unknown, required: boolean): string | null {
  if (value === undefined || value === null || value === '') {
    if (required) throw new ApiError(400, '"clientId" is required (the browser id that owns the hold)')
    return null
  }
  if (typeof value !== 'string' || !CLIENT_ID.test(value)) throw new ApiError(400, '"clientId" must be 8–64 letters, digits, - or _')
  return value
}

/**
 * Hold rooms for checkout: POST { roomTypeId, checkIn, checkOut, rooms?, adults?, childAges?, clientId }.
 * Replaces this browser's (or this guest's) previous hold; `released` lists what that freed.
 */
app.post('/holds', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['roomTypeId', 'checkIn', 'checkOut', 'rooms', 'adults', 'childAges', 'clientId'])
  const { roomTypeId, checkIn, checkOut } = body
  if (typeof roomTypeId !== 'string' || !UUID.test(roomTypeId)) throw new ApiError(400, '"roomTypeId" must be a UUID')
  for (const [k, v] of [['checkIn', checkIn], ['checkOut', checkOut]] as const) {
    if (typeof v !== 'string' || !ISO_DATE.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
  }
  const int = (k: string, def: number, min: number, max: number) => {
    const v = body[k] ?? def
    if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) throw new ApiError(400, `"${k}" must be a whole number from ${min} to ${max}`)
    return v
  }
  const rooms = int('rooms', 1, 1, 9)
  const adults = int('adults', 2, 1, 36)
  const childAges = body.childAges ?? []
  if (!Array.isArray(childAges) || childAges.length > 36 || childAges.some((a) => typeof a !== 'number' || !Number.isInteger(a) || a < 0 || a > 17)) {
    throw new ApiError(400, '"childAges" must be a list of ages from 0 to 17, one per child')
  }
  const clientId = clientIdFrom(body.clientId, true)
  const auth = await verifyUserToken(c)
  const res = await clientFor(auth?.token).rpc('create_hold', {
    p_room_type: roomTypeId, p_check_in: checkIn, p_check_out: checkOut, p_rooms: rooms, p_adults: adults,
    p_child_ages: childAges, p_client_id: clientId,
  })
  return c.json(keysToCamel(must(res, 'room type') as Row), 201)
})

/** The caller's live hold (for the booking page and, later, payment). Expired or released → 410. */
app.get('/holds/:group', async (c) => {
  const group = c.req.param('group')
  if (!UUID.test(group)) throw new ApiError(400, 'Hold id must be a UUID')
  const clientId = clientIdFrom(c.req.query('clientId'), false)
  const auth = await verifyUserToken(c)
  if (!clientId && !auth) throw new ApiError(400, '"clientId" is required (the browser id that owns the hold)')
  const res = await clientFor(auth?.token).rpc('get_payment_hold', { p_group: group, p_client_id: clientId })
  return c.json(keysToCamel(must(res, 'hold') as Row))
})

/** Release a hold (safe to repeat). → { released: [{ reference, hotelName, holdGroup }] } */
app.delete('/holds/:group', async (c) => {
  const group = c.req.param('group')
  if (!UUID.test(group)) throw new ApiError(400, 'Hold id must be a UUID')
  const clientId = clientIdFrom(c.req.query('clientId'), false)
  const auth = await verifyUserToken(c)
  if (!clientId && !auth) throw new ApiError(400, '"clientId" is required (the browser id that owns the hold)')
  const res = await clientFor(auth?.token).rpc('release_hold', { p_group: group, p_client_id: clientId })
  return c.json(keysToCamel(must(res, 'hold') as Row))
})

// --- checkout (Stage 9) ------------------------------------------------------------------------

const MAX_TEXT = (v: unknown, field: string, max: number): string | null => {
  if (v === undefined || v === null) return null
  if (typeof v !== 'string') throw new ApiError(400, `"${field}" must be text`)
  if (v.length > max) throw new ApiError(400, `"${field}" can be at most ${max} characters`)
  return v
}

/**
 * Confirm a live hold: POST { clientId, guest: { fullName, email, phone }, services: [{ serviceId, quantity }],
 * specialRequests }. Signed-in guests may leave guest fields out (their profile fills them; no address
 * needed). Pay at the property (for Pay now see /holds/:group/payments): the booking stays pending until the hotel has
 * called the guest and confirms it at the desk, or until confirmBy, when its rooms are released. 409 past the limits. 201 with the booking; a repeated submit gets 200 and the same booking with
 * alreadyConfirmed: true.
 */
app.post('/holds/:group/checkout', async (c) => {
  const group = c.req.param('group')
  if (!UUID.test(group)) throw new ApiError(400, 'Hold id must be a UUID')
  const body = await jsonBody(c)
  onlyFields(body, ['clientId', 'guest', 'services', 'specialRequests'])
  const auth = await verifyUserToken(c)
  const clientId = clientIdFrom(body.clientId, !auth)
  const res = await clientFor(auth?.token).rpc('complete_checkout', { p_group: group, p_client_id: clientId, ...checkoutArgs(body) })
  const booking = must(res, 'hold') as Row
  later(sendQueuedEmails())
  return c.json(keysToCamel(booking), booking.already_confirmed ? 200 : 201)
})

// --- online payment (Stage 10a) -----------------------------------------------------------------
//
// Pay now = three steps, and the browser never decides the outcome:
//   1. POST /holds/:group/payments    saves guest details + extras on the hold, creates the payment
//      (amount = the hold's own total, currency = the hotel's), and opens it with Paystack.
//   2. the browser shows Paystack's popup (or, in local unverified dev mode, a simulated one).
//   3. POST /payments/:reference/verify  asks Paystack whether it was paid, then confirms the hold.
//      Paystack also calls POST /webhooks/paystack (signed); both paths are idempotent.

const PAYSTACK_API = 'https://api.paystack.co'
/**
 * Paystack's window offers whatever the merchant has switched on in Paystack (Settings → Preferences): card, and in naira
 * "Pay with Transfer" (a one-time account number, confirmed through the same webhook). We never name channels: naming
 * one the account hasn't enabled makes Paystack refuse the whole payment ("No active channel"). Only reusable cards are
 * ever saved (save_payment_method).
 */
const PAYSTACK_SECRET = () => env('PAYSTACK_SECRET_KEY')
const PAYMENT_REF = /^RVP-[0-9A-F]{20}$/

/** Is the API itself running on a developer machine? Unverified payments are never allowed elsewhere. */
function isLocalStack(): boolean {
  try {
    return ['127.0.0.1', 'localhost', 'kong', 'host.docker.internal'].includes(new URL(SUPABASE_URL).hostname)
  } catch {
    return false
  }
}

/**
 * How this server takes online payment: real Paystack (secret key set), simulated (no key, local
 * stack, PAYSTACK_ALLOW_UNVERIFIED_DEV=true), or not at all.
 */
export function paymentMode(): 'paystack' | 'simulated' | null {
  if (PAYSTACK_SECRET()) return 'paystack'
  if (env('PAYSTACK_ALLOW_UNVERIFIED_DEV') === 'true' && isLocalStack()) return 'simulated'
  return null
}
const NO_PAYSTACK = 'Online payment is not set up on this server (PAYSTACK_SECRET_KEY is missing). Choose Pay at the property.'

async function paystack<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response
  try {
    res = await fetch(`${PAYSTACK_API}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${PAYSTACK_SECRET()}`, 'Content-Type': 'application/json', ...init.headers },
      signal: AbortSignal.timeout(15_000),
    })
  } catch {
    throw new ApiError(502, 'Could not reach Paystack. Check your connection and try again; you have not been charged.')
  }
  const body = await res.json().catch(() => ({})) as { status?: boolean; message?: string; data?: T }
  if (res.status === 401) throw new ApiError(502, 'Paystack rejected this server\'s secret key: the site owner needs to check PAYSTACK_SECRET_KEY')
  if (!res.ok || !body.status) throw new ApiError(502, `Paystack could not handle the payment: ${body.message ?? `HTTP ${res.status}`}`)
  return body.data as T
}

/** Hex HMAC-SHA512 of the raw body with the secret key: Paystack's x-paystack-signature. */
export async function paystackSignature(secret: string, rawBody: string): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-512' }, false, ['sign'])
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody)))
  return [...mac].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** Constant-time comparison, so the signature check doesn't leak how much of a guess was right. */
function sameText(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

/** Guest details, extras and requests from a checkout or payment body (validated, snake_case for the RPC). */
function checkoutArgs(body: Record<string, unknown>) {
  const guest = body.guest ?? {}
  if (typeof guest !== 'object' || Array.isArray(guest)) throw new ApiError(400, '"guest" must be an object with fullName, email and phone')
  onlyFields(guest as Record<string, unknown>, ['fullName', 'email', 'phone'])
  const g = guest as Record<string, unknown>
  const services = body.services ?? []
  if (!Array.isArray(services) || services.length > 20) throw new ApiError(400, '"services" must be a list of at most 20 extras')
  const lines = services.map((x, i) => {
    const line = x as Record<string, unknown>
    if (!line || typeof line !== 'object' || typeof line.serviceId !== 'string' || !UUID.test(line.serviceId)) {
      throw new ApiError(400, `services[${i}].serviceId must be a UUID`)
    }
    if (typeof line.quantity !== 'number' || !Number.isInteger(line.quantity) || line.quantity < 1 || line.quantity > 20) {
      throw new ApiError(400, `services[${i}].quantity must be a whole number from 1 to 20`)
    }
    return { service_id: line.serviceId, quantity: line.quantity }
  })
  return {
    p_guest_name: MAX_TEXT(g.fullName, 'guest.fullName', 120), p_guest_email: MAX_TEXT(g.email, 'guest.email', 254),
    p_guest_phone: MAX_TEXT(g.phone, 'guest.phone', 40),
    p_services: lines, p_special_requests: MAX_TEXT(body.specialRequests, 'specialRequests', 1000),
  }
}

interface StartedPayment {
  already_confirmed: boolean
  booking?: Row
  reused?: boolean
  reference: string
  amount: number
  amount_subunit: number
  currency: string
  email: string
  access_code: string | null
  provider: 'paystack' | 'simulated'
  expires_at: string
}

/**
 * Pay now: POST { clientId, guest, services, specialRequests } (same as checkout).
 * 201 { reference, amount, currency, email, provider, accessCode, expiresAt } — open Paystack's popup with
 * accessCode (or the simulated one when provider is "simulated"). Asking again with the same total
 * returns the same payment. A hold that is already booked → 200 { alreadyConfirmed: true, booking }.
 */
app.post('/holds/:group/payments', async (c) => {
  const group = c.req.param('group')
  if (!UUID.test(group)) throw new ApiError(400, 'Hold id must be a UUID')
  const body = await jsonBody(c)
  onlyFields(body, ['clientId', 'guest', 'services', 'specialRequests'])
  const auth = await verifyUserToken(c)
  const clientId = clientIdFrom(body.clientId, !auth)
  const args = checkoutArgs(body)
  const mode = paymentMode()
  if (!mode) throw new ApiError(503, NO_PAYSTACK)

  const res = await clientFor(auth?.token).rpc('start_payment', { p_group: group, p_client_id: clientId, ...args, p_provider: mode })
  const p = must(res, 'hold') as unknown as StartedPayment
  if (p.already_confirmed) return c.json(keysToCamel({ already_confirmed: true, booking: p.booking }))

  let accessCode = p.access_code
  if (mode === 'paystack' && !accessCode) {
    const init = await paystack<{ access_code: string }>('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email: p.email, amount: p.amount_subunit, currency: p.currency, reference: p.reference,
        metadata: { hold_group: group },
      }),
    })
    accessCode = init.access_code
    // Service role: only the server records Paystack's checkout code (guests have no write access).
    must(await admin.rpc('set_payment_access_code', { p_reference: p.reference, p_access_code: accessCode }), 'payment')
  }
  return c.json(keysToCamel({
    already_confirmed: false, reference: p.reference, amount: p.amount, currency: p.currency, email: p.email,
    provider: p.provider, access_code: accessCode, expires_at: p.expires_at, reused: p.reused ?? false,
  }), p.reused ? 200 : 201)
})

interface ConfirmResult { outcome: 'confirmed' | 'already_confirmed' | 'needs_refund'; booking: Row | null; reason?: string | null }

/** The card details Paystack returns with a transaction (verify and charge.success). */
export interface PaystackAuthorization {
  authorization_code?: string; signature?: string; card_type?: string; brand?: string; last4?: string
  exp_month?: string; exp_year?: string; bank?: string; reusable?: boolean; channel?: string
}

/** The test card simulated payments "use", so saved cards work without Paystack keys. */
export const SIMULATED_CARD: PaystackAuthorization = {
  authorization_code: 'AUTH_simulated', signature: 'SIG_simulated_visa_4081', brand: 'visa', last4: '4081',
  exp_month: '12', exp_year: '2030', bank: 'Test Bank (simulated)', reusable: true, channel: 'card',
}

/**
 * Keep the card on the payer's account (Stage 11). Postgres decides: only signed-in payers, only reusable
 * cards, one entry per card. Never fails the payment it follows.
 */
async function saveCard(reference: string, card: PaystackAuthorization | null | undefined) {
  if (!card) return
  const res = await admin.rpc('save_payment_method', {
    p_payment_reference: reference,
    p_card: { ...card, brand: (card.brand ?? card.card_type ?? 'card').trim() },
  })
  if (res.error) console.error('Could not save the card for payment', reference, res.error.message)
}

/** Record a verified payment (service role: only the server, after checking with Paystack, may do this). */
async function confirmPaid(reference: string, amountSubunit: number | null, currency: string | null, providerRef: string | null,
  card?: PaystackAuthorization | null) {
  const res = await admin.rpc('confirm_paid_hold', {
    p_reference: reference, p_amount_subunit: amountSubunit, p_currency: currency, p_provider_reference: providerRef,
  })
  const result = must(res, 'payment') as unknown as ConfirmResult
  if (result.outcome !== 'needs_refund') await saveCard(reference, card)
  // Paid but not booked queues a full refund; a confirmation queues an email.
  later(result.outcome === 'needs_refund' ? processRefunds().then(() => sendQueuedEmails()) : sendQueuedEmails())
  return result
}

function paidAnswer(c: Context, r: ConfirmResult, reference: string) {
  if (r.outcome === 'needs_refund') {
    throw new ApiError(409, `Your payment went through, but we could not book the rooms: ${r.reason ?? 'they are no longer free'}. ` +
      `You are owed a full refund; quote payment ${reference} if you contact us.`)
  }
  return c.json(keysToCamel({ status: 'paid', already_confirmed: r.outcome === 'already_confirmed', booking: r.booking }))
}

/**
 * After the popup: POST { clientId, outcome? } → 200 { status: "paid", booking } | 202 { status: "pending" }.
 * Declined → 402, paid-but-rooms-gone → 409, each with its own message. `outcome` (success | failed |
 * closed) is only read for simulated payments; real ones are checked with Paystack.
 */
app.post('/payments/:reference/verify', async (c) => {
  const reference = c.req.param('reference').toUpperCase()
  if (!PAYMENT_REF.test(reference)) throw new ApiError(400, 'Payment references look like RVP- followed by 20 letters and digits')
  const body = await jsonBody(c)
  onlyFields(body, ['clientId', 'outcome'])
  const auth = await verifyUserToken(c)
  const clientId = clientIdFrom(body.clientId, !auth)
  if (body.outcome !== undefined && !['success', 'failed', 'closed'].includes(body.outcome as string)) {
    throw new ApiError(400, '"outcome" must be success, failed or closed')
  }
  // Only the browser (or account) that owns the hold may ask: get_payment says "not found" otherwise.
  const mine = must(await clientFor(auth?.token).rpc('get_payment', { p_reference: reference, p_client_id: clientId }), 'payment') as unknown as
    { status: string; amount: number; currency: string; provider: string; needs_refund: boolean; failure_reason: string | null }
  if (mine.status === 'success') return paidAnswer(c, await confirmPaid(reference, null, null, null), reference)

  if (mine.provider === 'simulated') {
    if (paymentMode() !== 'simulated') throw new ApiError(409, 'This was a simulated test payment, and unverified payments are switched off on this server')
    if (body.outcome === 'success') {
      return paidAnswer(c, await confirmPaid(reference, Math.round(Number(mine.amount) * 100), mine.currency, `sim_${reference}`, SIMULATED_CARD), reference)
    }
    if (body.outcome === 'failed') {
      must(await admin.rpc('fail_payment', { p_reference: reference, p_status: 'failed', p_reason: 'Declined (simulated)' }), 'payment')
      throw new ApiError(402, 'The card was declined (simulated). Nothing was charged and your rooms are still held: try again or choose Pay at the property.')
    }
    return c.json({ status: 'pending' }, 202)
  }

  if (!PAYSTACK_SECRET()) throw new ApiError(503, NO_PAYSTACK)
  const trx = await paystack<{ id: number; status: string; amount: number; currency: string; gateway_response?: string; authorization?: PaystackAuthorization }>(
    `/transaction/verify/${encodeURIComponent(reference)}`)
  if (trx.status === 'success') return paidAnswer(c, await confirmPaid(reference, trx.amount, trx.currency, String(trx.id), trx.authorization), reference)
  if (trx.status === 'failed' || trx.status === 'reversed') {
    must(await admin.rpc('fail_payment', { p_reference: reference, p_status: 'failed', p_reason: trx.gateway_response ?? trx.status }), 'payment')
    throw new ApiError(402, `The payment did not go through${trx.gateway_response ? ` (${trx.gateway_response})` : ''}. ` +
      'Nothing was charged and your rooms are still held: try again or choose Pay at the property.')
  }
  // abandoned / ongoing / pending: not paid (yet). A later success still arrives through the webhook.
  return c.json({ status: 'pending' }, 202)
})

/** Paystack's server-to-server notice. Signed with HMAC-SHA512 of the raw body; anything unsigned is refused. */
app.post('/webhooks/paystack', async (c) => {
  const secret = PAYSTACK_SECRET()
  if (!secret) throw new ApiError(503, 'Webhooks need PAYSTACK_SECRET_KEY to check signatures')
  const raw = await c.req.text()
  if (raw.length > 100_000) throw new ApiError(413, 'Webhook body is too large')
  const signature = c.req.header('x-paystack-signature') ?? ''
  if (!sameText(signature.toLowerCase(), await paystackSignature(secret, raw))) throw new ApiError(401, 'Invalid Paystack signature')
  let event: { event?: string; data?: { id?: number; reference?: string; amount?: number; currency?: string; authorization?: PaystackAuthorization } }
  try {
    event = JSON.parse(raw)
  } catch {
    throw new ApiError(400, 'Webhook body must be JSON')
  }
  if (event.event === 'refund.processed' || event.event === 'refund.failed') {
    return c.json({ received: true, ...(await refundEvent(event.event, event.data as RefundEventData)) })
  }
  const ref = event.data?.reference?.toUpperCase() ?? ''
  if (event.event === 'charge.success' && SUB_REF.test(ref)) {
    try {
      const r = await confirmSubscription(ref, event.data?.amount ?? null, event.data?.currency ?? null, event.data?.id ? String(event.data.id) : null)
      return c.json({ received: true, handled: true, outcome: r.outcome })
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return c.json({ received: true, handled: false })
      throw e
    }
  }
  if (event.event !== 'charge.success' || !PAYMENT_REF.test(ref)) return c.json({ received: true, handled: false })
  try {
    const r = await confirmPaid(ref, event.data?.amount ?? null, event.data?.currency ?? null, event.data?.id ? String(event.data.id) : null,
      event.data?.authorization)
    return c.json({ received: true, handled: true, outcome: r.outcome })
  } catch (e) {
    // Not one of ours (another app on the same Paystack account): acknowledge so Paystack stops retrying.
    if (e instanceof ApiError && e.status === 404) return c.json({ received: true, handled: false })
    throw e
  }
})

// --- subscription billing: owners pay for their plan --------------------------------------------------
//
// GET  /admin/billing                         → { organizations (billing_overview), onlinePayment }
// POST /admin/billing/:orgId/payments         { plan, months } → Paystack's access code (or the simulated window)
// POST /admin/billing/payments/:reference/verify { outcome? } → 200 paid | 202 pending | 402 declined
// Prices come from Postgres (plan_prices); a payment is confirmed only after Paystack says so (verify or webhook).
const SUB_REF = /^RVS-[0-9A-F]{20}$/
const PLAN_MONTHS = [1, 3, 6, 12]

interface SubscriptionPayment {
  reference: string; organization_id: string | null; organization_name: string; plan: string; months: number; currency: string
  amount: number; amount_subunit: number; status: 'pending' | 'paid' | 'failed'; provider: 'paystack' | 'simulated'
  payer_email: string; period_end: string | null; failure_reason: string | null
}
interface SubscriptionConfirm { outcome: 'paid' | 'already_paid' | 'mismatch'; payment: SubscriptionPayment }

app.get('/admin/billing', async (c) => {
  const { token } = await requireStaff(c)
  const organizations = must(await clientFor(token).rpc('billing_overview'), 'billing') as unknown as Row[]
  return c.json(keysToCamel({ organizations, online_payment: paymentMode() }))
})

/** Plans paid online: Starter and Group for hotels, guest houses and hostels; Basic, Business and Scale for shortlets (Postgres checks which fits). */
const PAID_PLANS = ['starter', 'group', 'basic', 'business', 'scale']

app.post('/admin/billing/:orgId/payments', async (c) => {
  const orgId = c.req.param('orgId')
  if (!UUID.test(orgId)) throw new ApiError(400, 'Organization id must be a UUID')
  const body = await jsonBody(c)
  onlyFields(body, ['plan', 'months'])
  if (typeof body.plan !== 'string' || !PAID_PLANS.includes(body.plan)) throw new ApiError(400, `"plan" must be one of: ${PAID_PLANS.join(', ')}`)
  if (typeof body.months !== 'number' || !PLAN_MONTHS.includes(body.months)) throw new ApiError(400, '"months" must be 1, 3, 6 or 12')
  const { user, token } = await requireStaff(c)
  const mode = paymentMode()
  if (!mode) {
    // Tell a non-owner they can't pay before saying payment is off: billing_overview lists exactly the
    // organizations the caller owns.
    const mine = must(await clientFor(token).rpc('billing_overview'), 'billing') as unknown as { id: string }[] | null
    if (!(mine ?? []).some((o) => o.id === orgId)) throw new ApiError(403, 'Only an owner of this organization can pay for its plan')
    throw new ApiError(503, 'Online payment is not set up on this server yet. Contact us to subscribe.')
  }
  const p = must(await clientFor(token).rpc('start_subscription_payment', {
    p_organization: orgId, p_plan: body.plan, p_months: body.months, p_provider: mode,
  }), 'subscription payment') as unknown as SubscriptionPayment
  const email = p.payer_email || user.email || ''
  let accessCode: string | null = null
  if (mode === 'paystack') {
    const init = await paystack<{ access_code: string }>('/transaction/initialize', {
      method: 'POST',
      body: JSON.stringify({
        email, amount: p.amount_subunit, currency: p.currency, reference: p.reference,
        metadata: { kind: 'subscription', organization_id: orgId, plan: p.plan, months: p.months },
      }),
    })
    accessCode = init.access_code
  }
  return c.json(keysToCamel({
    reference: p.reference, amount: p.amount, currency: p.currency, email, provider: p.provider, access_code: accessCode,
    plan: p.plan, months: p.months,
  }), 201)
})

/** Record a verified subscription payment. Service role: only this server, after Paystack confirms it, may. */
async function confirmSubscription(reference: string, amountSubunit: number | null, currency: string | null, providerRef: string | null) {
  const r = must(await admin.rpc('confirm_subscription_payment', {
    p_reference: reference, p_amount_subunit: amountSubunit, p_currency: currency, p_provider_reference: providerRef,
  }), 'subscription payment') as unknown as SubscriptionConfirm
  if (r.outcome === 'paid') later(sendQueuedEmails())
  return r
}

function subscriptionAnswer(c: Context, r: SubscriptionConfirm) {
  if (r.outcome === 'mismatch') {
    throw new ApiError(409, `Your payment didn't match the price, so the plan wasn't changed. Contact us and quote ${r.payment.reference}.`)
  }
  return c.json(keysToCamel({ status: 'paid', already_paid: r.outcome === 'already_paid', payment: r.payment }))
}

app.post('/admin/billing/payments/:reference/verify', async (c) => {
  const reference = c.req.param('reference').toUpperCase()
  if (!SUB_REF.test(reference)) throw new ApiError(400, 'Subscription payment references look like RVS- followed by 20 letters and digits')
  const body = await jsonBody(c)
  onlyFields(body, ['outcome'])
  if (body.outcome !== undefined && !['success', 'failed', 'closed'].includes(body.outcome as string)) {
    throw new ApiError(400, '"outcome" must be success, failed or closed')
  }
  const { token } = await requireStaff(c)
  // Read as the caller: RLS shows a payment only to its organization's owners (and the super admin).
  const mine = must(await clientFor(token).from('subscription_payments')
    .select('reference, status, amount, amount_subunit, currency, provider').eq('reference', reference).maybeSingle(), 'subscription payment') as
    { status: string; amount: number; amount_subunit: number; currency: string; provider: string } | null
  if (!mine) throw new ApiError(404, 'Subscription payment not found')
  if (mine.status === 'paid') return subscriptionAnswer(c, await confirmSubscription(reference, null, null, null))

  if (mine.provider === 'simulated') {
    if (paymentMode() !== 'simulated') throw new ApiError(409, 'This was a simulated test payment, and unverified payments are switched off on this server')
    if (body.outcome === 'success') return subscriptionAnswer(c, await confirmSubscription(reference, Number(mine.amount_subunit), mine.currency, `sim_${reference}`))
    if (body.outcome === 'failed') {
      must(await admin.rpc('fail_subscription_payment', { p_reference: reference, p_reason: 'Declined (simulated)' }), 'subscription payment')
      throw new ApiError(402, 'The card was declined (simulated). Nothing was charged: try again.')
    }
    return c.json({ status: 'pending' }, 202)
  }

  if (!PAYSTACK_SECRET()) throw new ApiError(503, 'Online payment is not set up on this server yet. Contact us to subscribe.')
  const trx = await paystack<{ id: number; status: string; amount: number; currency: string; gateway_response?: string }>(
    `/transaction/verify/${encodeURIComponent(reference)}`)
  if (trx.status === 'success') return subscriptionAnswer(c, await confirmSubscription(reference, trx.amount, trx.currency, String(trx.id)))
  if (trx.status === 'failed' || trx.status === 'reversed') {
    must(await admin.rpc('fail_subscription_payment', { p_reference: reference, p_reason: trx.gateway_response ?? trx.status }), 'subscription payment')
    throw new ApiError(402, `The payment did not go through${trx.gateway_response ? ` (${trx.gateway_response})` : ''}. Nothing was charged: try again.`)
  }
  // abandoned / ongoing (a bank transfer still on its way): a later success arrives through the webhook.
  return c.json({ status: 'pending' }, 202)
})

// --- cancellations, refunds and emails (Stage 10b) ----------------------------------------------
//
// Postgres decides everything: cancel_booking (or a desk status change) cancels and queues refunds and
// emails. This server only carries them out: refunds go to Paystack (or are simulated for simulated
// payments), emails go to Resend (or are logged when RESEND_API_KEY is missing). Both queues are
// claimed with SKIP LOCKED, so overlapping runs never send twice.

const REFUND_REF = /^RVR-[0-9A-F]{20}$/
/** Stage 18.7: manage-booking tokens are 64 lowercase hex characters. */
const MANAGE_TOKEN = /^[0-9a-f]{64}$/
async function manageToken(c: Context): Promise<string> {
  const body = await jsonBody(c)
  onlyFields(body, ['token'])
  const token = typeof body.token === 'string' ? body.token.trim().toLowerCase() : ''
  if (!MANAGE_TOKEN.test(token)) throw new ApiError(400, 'This booking link isn\'t complete: copy the whole link from your email')
  return token
}
const BOOKING_REF = /^RV-[0-9A-F]{8}$/

/** Run work after the response when the runtime allows it; errors are logged, never thrown at the guest. */
function later(work: Promise<unknown>) {
  const guarded = work.catch((e) => console.error('Background work failed', e))
  const rt = (globalThis as { EdgeRuntime?: { waitUntil(p: Promise<unknown>): void } }).EdgeRuntime
  rt?.waitUntil(guarded)
}

interface ClaimedRefund {
  reference: string; amount: number; amount_subunit: number; currency: string; provider: 'paystack' | 'simulated'
  payment_reference: string; payment_provider_reference: string | null; reason: string
}

/**
 * Send queued refunds. Service role: guests and staff can't move a refund on themselves; this server
 * does it after Paystack answers. Simulated payments get simulated refunds (no money ever moved).
 */
export async function processRefunds(limit = 10): Promise<{ processed: number; sent: number; failed: number }> {
  const claimed = must(await admin.rpc('claim_refunds', { p_limit: limit }), 'refunds') as unknown as ClaimedRefund[]
  const out = { processed: 0, sent: 0, failed: 0 }
  for (const r of claimed ?? []) {
    let status: 'processed' | 'processing' | 'failed' = 'failed'
    let providerRef: string | null = null
    let reason: string | null = null
    if (r.provider === 'simulated') {
      status = 'processed'
      providerRef = `sim_${r.reference}`
    } else if (!PAYSTACK_SECRET()) {
      reason = 'PAYSTACK_SECRET_KEY is missing, so the refund could not be sent: retry once it is set'
    } else {
      try {
        const res = await paystack<{ id?: number; status?: string }>('/refund', {
          method: 'POST',
          body: JSON.stringify({
            transaction: r.payment_provider_reference ?? r.payment_reference, amount: Number(r.amount_subunit),
            currency: r.currency, merchant_note: r.reason.slice(0, 200),
          }),
        })
        providerRef = res.id ? String(res.id) : null
        status = res.status === 'processed' ? 'processed' : 'processing'
      } catch (e) {
        reason = e instanceof Error ? e.message : 'Paystack refused the refund'
      }
    }
    must(await admin.rpc('update_refund', { p_reference: r.reference, p_status: status, p_provider_reference: providerRef, p_reason: reason }), 'refund')
    out[status === 'processing' ? 'sent' : status]++
  }
  return out
}

interface RefundEventData { id?: number; status?: string; transaction_reference?: string; refund_reference?: string; amount?: number }

/** Paystack's refund.processed / refund.failed: match the refund by the id Paystack gave when it was sent. */
async function refundEvent(kind: string, data: RefundEventData | undefined) {
  if (!data?.id) return { handled: false }
  // Service role: the webhook has no user; it was authenticated by its signature.
  const row = must(await admin.from('refunds').select('reference, status').eq('provider_reference', String(data.id)).maybeSingle(), 'refund') as
    { reference: string; status: string } | null
  if (!row) return { handled: false }
  const status = kind === 'refund.processed' ? 'processed' : 'failed'
  must(await admin.rpc('update_refund', { p_reference: row.reference, p_status: status, p_reason: status === 'failed' ? 'Paystack could not complete the refund' : null }), 'refund')
  later(sendQueuedEmails())
  return { handled: true, refund: row.reference, status }
}

// Emails ------------------------------------------------------------------------------------------

const SITE_URL = () => (env('PUBLIC_SITE_URL') ?? 'http://localhost:5173').replace(/\/$/, '')
/** Staff links (sign-up confirmation, invites): app.<root> in SaaS mode, else the one site. */
const APP_URL = () => { const r = rootDomain(); return r ? `${schemeFor(r)}://app.${r}` : SITE_URL() }
/** A property's own booking site: <slug>.<root> in SaaS mode, else the one site. */
export const propertyUrl = (slug: string | null | undefined) => {
  const r = rootDomain()
  return r && slug && SLUG.test(slug) ? `${schemeFor(r)}://${slug}.${r}` : SITE_URL()
}
const EMAIL_FROM = () => env('EMAIL_FROM') ?? 'Roomsville <onboarding@resend.dev>'
/** The sender for a hotel's own emails: the same address, shown under the hotel's name ("LuxuryHQ <bookings@…>"). */
export function emailFromHotel(hotelName: string | null | undefined, from = EMAIL_FROM()) {
  const name = (hotelName ?? '').replace(/[<>"\r\n,;]/g, '').trim().slice(0, 80)
  const address = /<([^>]+)>/.exec(from)?.[1] ?? from.trim()
  return name ? `"${name}" <${address}>` : from
}
export function emailMode(): 'resend' | 'log' {
  return env('RESEND_API_KEY') ? 'resend' : 'log'
}

const esc = (s: unknown) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!)
function fmtMoney(amount: unknown, currency: string) {
  try {
    return new Intl.NumberFormat('en', { style: 'currency', currency, currencyDisplay: 'narrowSymbol' }).format(Number(amount))
  } catch {
    return `${currency} ${Number(amount).toFixed(2)}`
  }
}
const fmtDay = (d: unknown) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })

/** Who an email comes from, as its header and button show it. */
export interface EmailBrand {
  /** The hotel's (or Roomsville's) name, shown when there is no logo and as the logo's alt text. */
  name: string
  /** An https (or local http) address of the logo, if the hotel has one. */
  logoUrl?: string | null
  /** The button colour: the hotel's own (white text reads on it, checked when saved), else Roomsville blue. */
  colour?: string | null
  /** Hotel emails end with "Powered by Roomsville"; Roomsville's own emails with its name and address. */
  poweredBy?: boolean
}

const EMAIL_BLUE = '#2563eb'
const EMAIL_INK = '#141a26'
const EMAIL_MUTED = '#5b6474'
const EMAIL_LINE = '#e4e7ee'
const EMAIL_PAGE = '#f3f5f9'

/** The Roomsville address a footer links to: the root domain in SaaS mode, else the one site. */
const ROOMSVILLE_URL = () => { const r = rootDomain(); return r ? `${schemeFor(r)}://${r}` : SITE_URL() }

/**
 * Every email's HTML: a header with the sender's logo (or name), a white card with the message, one button and a
 * footer. Tables and inline styles only, so it looks the same in Gmail, Outlook and phone mail apps. Everything
 * passed in is escaped here; `blocks` are already-built HTML from this file.
 */
export function emailLayout(brand: EmailBrand, blocks: string[], action: { href: string; label: string } | null, note?: string | null): string {
  const colour = brand.colour && /^#[0-9a-f]{6}$/i.test(brand.colour) ? brand.colour : EMAIL_BLUE
  const logo = brand.logoUrl && /^https?:\/\/[^\s"']+$/.test(brand.logoUrl) ? brand.logoUrl : null
  const name = `<span style="font-size:20px;font-weight:700;color:${EMAIL_INK};letter-spacing:-0.2px">${esc(brand.name)}</span>`
  const header = logo
    ? `<table role="presentation" cellpadding="0" cellspacing="0"><tr><td style="padding-right:12px;vertical-align:middle">` +
      `<img src="${esc(logo)}" alt="" height="44" style="display:block;max-height:44px;max-width:160px;border:0;outline:none"></td>` +
      `<td style="vertical-align:middle">${name}</td></tr></table>`
    : name
  const button = action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:24px 0 8px"><tr><td style="border-radius:10px;background:${colour}">` +
      `<a href="${esc(action.href)}" style="display:inline-block;padding:12px 22px;font-weight:600;font-size:15px;color:#ffffff;text-decoration:none;border-radius:10px">${esc(action.label)}</a>` +
      `</td></tr></table>` + (note ? `<p style="margin:0;font-size:13px;color:${EMAIL_MUTED}">${esc(note)}</p>` : '')
    : ''
  const site = ROOMSVILLE_URL()
  const footer = brand.poweredBy
    ? `Powered by <a href="${esc(site)}" style="color:${EMAIL_MUTED};font-weight:600;text-decoration:none">Roomsville</a>`
    : `<a href="${esc(site)}" style="color:${EMAIL_MUTED};font-weight:600;text-decoration:none">Roomsville</a> · Booking software for hotels and shortlets`
  return `<!DOCTYPE html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="color-scheme" content="light"></head>` +
    `<body style="margin:0;padding:0;background:${EMAIL_PAGE}">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${EMAIL_PAGE};font-family:-apple-system,'Segoe UI',Roboto,Helvetica,Arial,sans-serif">` +
    `<tr><td align="center" style="padding:32px 16px">` +
    `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px">` +
    `<tr><td style="padding:0 4px 20px">${header}</td></tr>` +
    `<tr><td style="background:#ffffff;border:1px solid ${EMAIL_LINE};border-top:4px solid ${colour};border-radius:14px;padding:28px 28px 24px;font-size:15px;line-height:1.6;color:${EMAIL_INK}">` +
    blocks.join('') + button +
    `</td></tr>` +
    `<tr><td align="center" style="padding:20px 4px 0;font-size:12px;color:${EMAIL_MUTED}">${footer}</td></tr>` +
    `</table></td></tr></table></body></html>`
}

const emailPara = (line: string) => `<p style="margin:0 0 12px">${esc(line)}</p>`
/** A grey box of lines (stay details, a receipt): the first line in bold. */
const emailBox = (lines: string[]) => lines.length
  ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:16px 0;background:${EMAIL_PAGE};border-radius:10px"><tr><td style="padding:14px 16px;font-size:14px;line-height:1.7">` +
    lines.map((l, i) => `<div style="${i === 0 ? 'font-weight:600;' : ''}color:${EMAIL_INK}">${esc(l)}</div>`).join('') + `</td></tr></table>`
  : ''

export interface EmailBooking {
  reference: string; references: string[]; status: string; payment_status: string; payment_method: string | null
  hotel: { name: string; slug?: string; check_in_time: string | null; phone?: string | null }; room_type: { name: string }
  check_in: string; check_out: string; rooms: number; total: number; currency: string
  guest: { name: string; email?: string; phone?: string | null }; confirm_by?: string | null; special_requests?: string | null; cancellation?: { free_until?: string; late_refund_percent?: number }
  room_total?: number; child_fees?: number; services_total?: number; tax_total?: number
  services?: { name: string; total: number }[]
}

/** How long the hotel still has to call: "24 hours", "1 hour". */
const hoursLeft = (until: string | null | undefined) => {
  const h = until ? Math.max(1, Math.round((Date.parse(until) - Date.now()) / 3_600_000)) : 24
  return `${h} hour${h === 1 ? '' : 's'}`
}

/** To the hotel's own people: a guest reserved without paying, so call them and confirm (or release) the booking. */
export function renderCallGuestEmail(b: EmailBooking, appUrl = APP_URL()) {
  const refs = b.references?.length ? b.references.join(', ') : b.reference
  const subject = `Call ${b.guest.name} to confirm ${b.reference} at ${b.hotel.name}`
  const lines = ['Hello,', `${b.guest.name} reserved a room at ${b.hotel.name} and will pay at the property. Call them to check they are coming, then confirm the booking.`]
  const box = [`Call: ${b.guest.phone ?? 'no phone number'}`, `Reference: ${refs}`,
    `${fmtDay(b.check_in)} to ${fmtDay(b.check_out)} · ${b.rooms > 1 ? `${b.rooms} × ` : ''}${b.room_type.name}`,
    `To pay at the property: ${fmtMoney(b.total, b.currency)}`, ...(b.special_requests ? [`Requests: ${b.special_requests}`] : [])]
  const after = `If nobody confirms it within ${hoursLeft(b.confirm_by)}, the room goes back on sale.`
  const link = `${appUrl}/dashboard/bookings?show=to_confirm`
  const text = [...lines, '', ...box, '', after, '', `Open bookings: ${link}`, '', '--', 'Roomsville'].join('\n')
  const html = emailLayout({ name: 'Roomsville' }, [...lines.map(emailPara), emailBox(box), emailPara(after)], { href: link, label: 'Open bookings' })
  return { subject, text, html }
}

/** A paid booking's receipt: what was bought and how it was paid, from the hotel. */
function receiptLines(b: EmailBooking): string[] {
  const nights = Math.round((Date.parse(`${b.check_out}T00:00:00Z`) - Date.parse(`${b.check_in}T00:00:00Z`)) / 86_400_000)
  const by = b.payment_method === 'bank_transfer' ? 'bank transfer' : b.payment_method === 'online' ? 'card, online' : 'at the property'
  return [
    `Receipt from ${b.hotel.name}`,
    `${b.rooms > 1 ? `${b.rooms} × ` : ''}${b.room_type.name}, ${nights} night${nights === 1 ? '' : 's'}: ${fmtMoney(b.room_total ?? b.total, b.currency)}`,
    ...(Number(b.child_fees) > 0 ? [`Child fees: ${fmtMoney(b.child_fees, b.currency)}`] : []),
    ...(b.services ?? []).map((s) => `${s.name}: ${fmtMoney(s.total, b.currency)}`),
    ...(Number(b.tax_total) > 0 ? [`Taxes: ${fmtMoney(b.tax_total, b.currency)}`] : []),
    `Total paid: ${fmtMoney(b.total, b.currency)} (${by})`,
  ]
}

/**
 * Subject, HTML and text for one outbox email. The link never carries the guest's email. With a manage token
 * (Stage 18.7) it opens the booking straight away: the token is in the URL fragment, which browsers never send
 * to a server. Without one it opens the reference + email lookup.
 */
/** The manage link's token opens the booking without any other check, so it must never reach a log. */
export const redactManageToken = (text: string) => text.replace(/(\/manage#k=)[^\s"'<>]+/gi, '$1[hidden]')

/** "ada@example.com" → "a***@example.com": enough to follow in a log, without the guest's address. */
export const maskEmail = (email: string) => email.replace(/^(.)[^@]*@/, '$1***@')

export function renderEmail(kind: string, b: EmailBooking, payload: Record<string, unknown>, siteUrl = propertyUrl(b.hotel.slug), manageToken?: string | null,
  look: { logoUrl?: string | null; colour?: string | null } = {}) {
  const manage = !!manageToken && MANAGE_TOKEN.test(manageToken)
  const link = manage ? `${siteUrl}/manage#k=${manageToken}` : `${siteUrl}/booking/${encodeURIComponent(b.reference)}`
  const linkLabel = manage ? (b.status === 'cancelled' ? 'View your booking' : 'View or cancel your booking') : 'Open your booking'
  const linkNote = manage ? 'This private link is just for you: don\'t share it.' : '(you will be asked for this email address)'
  const refs = b.references?.length ? b.references.join(', ') : b.reference
  const stay = `${fmtDay(b.check_in)} to ${fmtDay(b.check_out)} · ${b.rooms > 1 ? `${b.rooms} × ` : ''}${b.room_type.name}`
  let subject: string
  let lines: string[]
  // What the HTML shows in boxes: the stay, and a paid booking's receipt.
  let details: string[] = []
  let receipt: string[] = []
  if (kind === 'booking_confirmed') {
    subject = `Booking confirmed: ${b.reference} at ${b.hotel.name}`
    const paid = b.payment_status === 'paid'
      ? receiptLines(b)
      : [b.payment_method === 'bank_transfer'
        ? `Total ${fmtMoney(b.total, b.currency)}, by bank transfer.`
        : `Total ${fmtMoney(b.total, b.currency)}, paid at the property.`]
    const free = b.cancellation?.free_until ? `Free cancellation until ${new Date(b.cancellation.free_until).toUTCString()}.` : ''
    if (b.payment_status === 'paid') subject = `Booking confirmed and paid: ${b.reference} at ${b.hotel.name} (receipt)`
    lines = [`Hi ${b.guest.name},`, `Your stay at ${b.hotel.name} is confirmed.`, `Reference: ${refs}`, stay, ...paid, free]
    details = [`Reference: ${refs}`, stay]
    if (b.payment_status === 'paid') receipt = paid
  } else if (kind === 'booking_received') {
    subject = `Room reserved: ${b.reference} at ${b.hotel.name}`
    const phone = b.hotel.phone?.trim()
    lines = [`Hi ${b.guest.name},`, `Your room at ${b.hotel.name} is reserved. The property will call you${b.guest.phone ? ` on ${b.guest.phone}` : ''} to confirm.`,
      `Reference: ${refs}`, stay, `To pay at the property: ${fmtMoney(b.total, b.currency)}`,
      `Please keep your phone close: if the property can't confirm within ${hoursLeft(b.confirm_by)}, the room is released.${phone ? ` You can also call them first on ${phone}.` : ''}`]
    details = [`Reference: ${refs}`, stay, `To pay at the property: ${fmtMoney(b.total, b.currency)}`]
  } else if (kind === 'booking_cancelled' && payload.unconfirmed === true && payload.cancelled_by !== 'guest') {
    subject = `Booking not confirmed: ${b.reference} at ${b.hotel.name}`
    lines = [`Hi ${b.guest.name},`, payload.cancelled_by === 'system'
      ? `${b.hotel.name} couldn't confirm booking ${refs} in time, so the room was released.`
      : `${b.hotel.name} couldn't confirm booking ${refs}, so the room was released.`,
      stay, 'Nothing was charged. You are welcome to book again, or call the property.']
    details = [`Reference: ${refs}`, stay]
  } else if (kind === 'booking_cancelled') {
    subject = `Booking cancelled: ${b.reference} at ${b.hotel.name}`
    const who = payload.cancelled_by === 'guest' ? 'as you asked' : 'by the property'
    const money = b.payment_method === 'online' ? 'Any refund due is on its way; we will email you when it is done.' : 'Nothing was charged.'
    lines = [`Hi ${b.guest.name},`, `Booking ${refs} at ${b.hotel.name} was cancelled ${who}.`, stay, money]
    details = [`Reference: ${refs}`, stay]
  } else {
    subject = `Refund of ${fmtMoney(payload.amount, String(payload.currency ?? b.currency))} for ${b.reference}`
    lines = [`Hi ${b.guest.name},`, `We have refunded ${fmtMoney(payload.amount, String(payload.currency ?? b.currency))} for booking ${refs} at ${b.hotel.name}.`,
      `Refund reference: ${payload.refund_reference ?? ''}`, 'Your bank may take a few days to show it.']
  }
  lines = lines.filter(Boolean)
  const text = [...lines, '', `${linkLabel}: ${link}`, linkNote, '', '--', b.hotel.name, 'Powered by Roomsville'].join('\n')
  // The HTML says the same, with the stay and the receipt in boxes instead of loose lines.
  const boxed = new Set([...details, ...receipt])
  const blocks: string[] = []
  let placed = false
  for (const l of lines) {
    if (!boxed.has(l)) { blocks.push(emailPara(l)); continue }
    if (placed) continue
    placed = true
    blocks.push(emailBox(details), emailBox(receipt))
  }
  const html = emailLayout({ name: b.hotel.name, logoUrl: look.logoUrl, colour: look.colour, poweredBy: true }, blocks,
    { href: link, label: linkLabel }, linkNote)
  return { subject, text, html }
}

interface OutboxRow { id: string; kind: string; booking_reference: string | null; to_email: string; payload: Record<string, unknown> }

const fmtWhen = (d: unknown) => new Date(String(d)).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' })

/**
 * Stage 18.10: emails to an organization's owners about its free trial (ending soon, ended, removal soon, removed).
 * The payload is what sweep_trials stored: organization, trial_ends_at, removal_at, properties [{ name, slug }].
 */
export function renderTrialEmail(kind: string, payload: Record<string, unknown>, appUrl = APP_URL()) {
  const org = String(payload.organization ?? 'your property')
  const props = Array.isArray(payload.properties) ? (payload.properties as { name?: string; slug?: string }[]) : []
  const sites = props.map((p) => `${p.name ?? ''} (${propertyUrl(p.slug)})`).join(', ')
  const ends = fmtWhen(payload.trial_ends_at)
  const removal = fmtWhen(payload.removal_at)
  let subject: string
  let lines: string[]
  let action = 'Subscribe'
  if (kind === 'trial_ending') {
    subject = `Your Roomsville free trial ends ${ends}`
    lines = ['Hello,', `The free trial for ${org} ends on ${ends}.`,
      'Subscribe before then to keep taking bookings. When the trial ends without a subscription, your booking site is paused.',
      sites ? `Your booking sites: ${sites}.` : '']
  } else if (kind === 'trial_ended') {
    subject = 'Your Roomsville free trial has ended'
    lines = ['Hello,', `The free trial for ${org} ended on ${ends}, so your booking site is paused and isn't taking bookings.`,
      `Subscribe to open it again. If you don't, ${org} and its details will be removed on ${removal}.`]
  } else if (kind === 'trial_removal_soon') {
    subject = `${org} will be removed on ${removal}`
    lines = ['Hello,', `Your free trial for ${org} has ended and there is no subscription yet.`,
      `On ${removal} we will remove ${org}, its properties and their details from Roomsville. Subscribe before then to keep them.`]
  } else {
    subject = `${org} has been removed from Roomsville`
    lines = ['Hello,', `The free trial for ${org} ended without a subscription, so ${org} and its properties have been removed.`,
      'You are welcome to sign up again whenever you are ready.']
    action = 'Sign up again'
  }
  lines = lines.filter(Boolean)
  const link = kind === 'trial_removed' ? `${appUrl}/signup` : `${appUrl}/dashboard`
  const text = [...lines, '', `${action}: ${link}`, '', '--', 'Roomsville'].join('\n')
  const html = emailLayout({ name: 'Roomsville' }, lines.map(emailPara), { href: link, label: action })
  return { subject, text, html }
}

/**
 * Subscription billing: the payer's receipt (subscription_paid) and the owners' renewal reminders (ending soon, run out,
 * paused). Payloads come from confirm_subscription_payment and sweep_subscriptions.
 */
export function renderSubscriptionEmail(kind: string, payload: Record<string, unknown>, appUrl = APP_URL()) {
  const org = String(payload.organization ?? 'your property')
  const plan = String(payload.plan ?? '').replace(/^./, (x) => x.toUpperCase())
  const day = (d: unknown) => new Date(String(d)).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
  let subject: string
  let lines: string[]
  let box: string[] = []
  let action = 'Renew now'
  if (kind === 'subscription_paid') {
    const months = Number(payload.months ?? 1)
    subject = `Receipt: Roomsville ${plan} plan for ${org}`
    lines = ['Hello,', `Thank you: we've received your payment, and ${org} is on the ${plan} plan until ${day(payload.paid_until)}.`]
    box = [`Plan: ${plan}, ${months} month${months === 1 ? '' : 's'}`, `Paid: ${fmtMoney(payload.amount, String(payload.currency ?? 'NGN'))}`,
      `Reference: ${String(payload.reference ?? '')}`, `Paid until: ${day(payload.paid_until)}`]
    action = 'See billing'
  } else if (kind === 'subscription_ending') {
    subject = `Your Roomsville subscription ends on ${day(payload.paid_until)}`
    lines = ['Hello,', `The ${plan} plan for ${org} is paid until ${day(payload.paid_until)}.`,
      'Renew before then to keep your booking site open and taking bookings.']
  } else if (kind === 'subscription_ended') {
    subject = 'Your Roomsville subscription has run out'
    lines = ['Hello,', `The ${plan} plan for ${org} ran out on ${day(payload.paid_until)}.`,
      `Everything still works until ${day(payload.locks_at)}. Renew before then, or your booking site will be paused.`]
  } else {
    subject = 'Your booking site is paused'
    lines = ['Hello,', `The subscription for ${org} ran out, so its booking site is paused and isn't taking bookings.`,
      'Your bookings and details are kept. Renew to open it again straight away.']
  }
  const link = `${appUrl}/dashboard/billing`
  const text = [...lines, ...box, '', `${action}: ${link}`, '', '--', 'Roomsville'].join('\n')
  const html = emailLayout({ name: 'Roomsville' }, [...lines.map(emailPara), ...(box.length ? [emailBox(box)] : [])], { href: link, label: action })
  return { subject, text, html }
}

/**
 * Demo calls: the super admin confirmed a time (demo_confirmed) or cancelled the request (demo_cancelled). The payload
 * is what admin_set_demo_request stored: organization, name, phone, scheduled_at, meeting_link, message.
 */
export function renderDemoEmail(kind: string, payload: Record<string, unknown>, appUrl = APP_URL()) {
  const org = String(payload.organization ?? 'your property')
  const name = String(payload.name ?? '').trim()
  const message = String(payload.message ?? '').trim()
  const meeting = typeof payload.meeting_link === 'string' && /^https:\/\/\S+$/.test(payload.meeting_link) ? payload.meeting_link : null
  let subject: string
  let lines: string[]
  if (kind === 'demo_confirmed') {
    const when = fmtWhen(payload.scheduled_at)
    subject = `Your Roomsville demo is booked for ${when}`
    lines = [`Hello${name ? ` ${name}` : ''},`, `Your demo call for ${org} is booked for ${when}.`,
      meeting ? `Join here at that time: ${meeting}` : `We'll call you on ${String(payload.phone ?? 'the number you gave us')}.`,
      message, 'If the time no longer suits you, cancel it from your dashboard and ask for another.']
  } else {
    subject = 'Your Roomsville demo call was cancelled'
    lines = [`Hello${name ? ` ${name}` : ''},`, `We've had to cancel the demo call for ${org}.`, message,
      'You can ask for another one from your dashboard whenever suits you.']
  }
  lines = lines.filter(Boolean)
  const link = `${appUrl}/dashboard/demo`
  const text = [...lines, '', `Your demo request: ${link}`, '', '--', 'Roomsville'].join('\n')
  const html = emailLayout({ name: 'Roomsville' }, lines.map(emailPara), { href: link, label: 'Your demo request' })
  return { subject, text, html }
}

/** Send queued emails: Resend when RESEND_API_KEY is set, otherwise log them (local dev, demo projects). */
let lastSweep = 0
/**
 * Holds that ran out after the guest started paying (Stage 13): nothing fires when a hold lapses, so the
 * queue runner sweeps for them. At most once a minute per instance unless forced. Service role: the
 * sweep is server-only.
 */
export async function sweepExpiredHolds(force = false): Promise<number> {
  if (!force && Date.now() - lastSweep < 60_000) return 0
  lastSweep = Date.now()
  return Number(must(await admin.rpc('sweep_expired_holds', { p_limit: 100 }), 'expired holds') ?? 0)
}

/**
 * Stage 18.10: trial reminders and removal. At most every 10 minutes per instance unless forced. Service role: the
 * sweep is server-only. For what it removed it also deletes the properties' room photos and the accounts of owners
 * left with nothing (Auth Admin API; only this server can).
 */
let lastTrialSweep = 0
/**
 * Pay-at-hotel requests nobody confirmed in time: their rooms go back on sale and both sides are told (triggers). At
 * most once a minute per instance unless forced. Service role: the job is server-only.
 */
let lastRelease = 0
export async function releaseUnconfirmed(force = false): Promise<number> {
  if (!force && Date.now() - lastRelease < 60_000) return 0
  lastRelease = Date.now()
  return Number(must(await admin.rpc('release_unconfirmed_bookings', { p_limit: 100 }), 'unconfirmed bookings') ?? 0)
}

/** Every file of a hotel that has been deleted. Service role: its staff's access went with it. A failure only leaves files. */
async function removeHotelPhotos(hotelId: string) {
  try {
    const bucket = admin.storage.from('room-images')
    const folders = must(await bucket.list(hotelId, { limit: 1000 }), 'photos') as unknown as { name: string; id: string | null }[]
    const paths: string[] = []
    for (const f of folders) {
      if (f.id) { paths.push(`${hotelId}/${f.name}`); continue }
      const files = must(await bucket.list(`${hotelId}/${f.name}`, { limit: 1000 }), 'photos') as unknown as { name: string }[]
      paths.push(...files.map((x) => `${hotelId}/${f.name}/${x.name}`))
    }
    if (paths.length) must(await bucket.remove(paths), 'photos')
  } catch (e) {
    console.error('Photos of a removed property were not deleted', hotelId, e)
  }
}

export interface TrialSweep { reminded: number; ended: number; warned: number; held: number; removed: number; removedHotels: number; removedAccounts: number }
export async function sweepTrials(force = false): Promise<TrialSweep | null> {
  if (!force && Date.now() - lastTrialSweep < 600_000) return null
  lastTrialSweep = Date.now()
  const r = must(await admin.rpc('sweep_trials', { p_limit: 50 }), 'trials') as unknown as {
    reminded: number; ended: number; warned: number; held: number; removed: number; removed_hotels: string[]; removed_owners: string[]
  }
  for (const hotelId of r.removed_hotels ?? []) await removeHotelPhotos(hotelId)
  let removedAccounts = 0
  for (const userId of r.removed_owners ?? []) {
    const res = await admin.auth.admin.deleteUser(userId)
    if (res.error) console.error('Account of a removed organization was not deleted', userId, res.error.message)
    else removedAccounts++
  }
  return { reminded: r.reminded, ended: r.ended, warned: r.warned, held: r.held, removed: r.removed,
    removedHotels: r.removed_hotels?.length ?? 0, removedAccounts }
}

/**
 * The hotel's logo and site colour for its booking emails. Service role: the queue runs with no signed-in user, and
 * these are what the property's public site shows anyway. A missing logo or colour falls back to its name and Roomsville blue.
 */
async function emailLook(slug: string | null | undefined): Promise<{ logoUrl: string | null; colour: string | null }> {
  if (!slug) return { logoUrl: null, colour: null }
  try {
    const h = must(await admin.from('hotels').select('id, logo_url, logo_path').eq('slug', slug).maybeSingle(), 'hotel') as
      { id: string; logo_url: string | null; logo_path: string | null } | null
    if (!h) return { logoUrl: null, colour: null }
    const look = must(await admin.from('hotel_site_content').select('content').eq('hotel_id', h.id).maybeSingle(), 'site') as { content: Row } | null
    return { logoUrl: logoAddress(h.logo_url, h.logo_path), colour: hotelColours(look?.content ?? {}).brand_color }
  } catch (e) {
    console.error('Email look not loaded', slug, e)
    return { logoUrl: null, colour: null }
  }
}

export async function sendQueuedEmails(limit = 10): Promise<{ sent: number; logged: number; failed: number }> {
  await sweepExpiredHolds().catch((e) => console.error('Hold sweep failed', e))
  await sweepTrials().catch((e) => console.error('Trial sweep failed', e))
  await releaseUnconfirmed().catch((e) => console.error('Unconfirmed bookings not released', e))
  // Service role: the outbox is server-only (guests and staff can read their own rows at most).
  const rows = must(await admin.rpc('claim_emails', { p_limit: limit }), 'emails') as unknown as OutboxRow[]
  const out = { sent: 0, logged: 0, failed: 0 }
  for (const row of rows ?? []) {
    let status: 'sent' | 'logged' | 'failed' = 'failed'
    let providerId: string | null = null
    let error: string | null = null
    try {
      let mail: { subject: string; text: string; html: string }
      let from = EMAIL_FROM()
      if (row.kind.startsWith('trial_')) {
        mail = renderTrialEmail(row.kind, row.payload ?? {})
      } else if (row.kind.startsWith('demo_')) {
        mail = renderDemoEmail(row.kind, row.payload ?? {})
      } else if (row.kind.startsWith('subscription_')) {
        mail = renderSubscriptionEmail(row.kind, row.payload ?? {})
      } else {
        const booking = must(await admin.rpc('booking_for_email', { p_reference: row.booking_reference }), 'booking') as unknown as EmailBooking | null
        if (!booking) throw new Error(`Booking ${row.booking_reference} not found`)
        if (row.kind === 'booking_to_confirm' && booking.status !== 'pending') {
          // Already confirmed or released: there is nobody left to call.
          must(await admin.rpc('finish_email', { p_id: row.id, p_status: 'logged', p_provider_id: null, p_error: 'Not sent: already settled' }), 'email')
          out.logged++
          continue
        }
        // A fresh manage link for this email (Stage 18.7). Service role: links are issued only by this server.
        // The hotel's own email gets none: the link opens the booking as the guest.
        if (row.kind === 'booking_to_confirm') {
          mail = renderCallGuestEmail(booking)
        } else {
          const token = await admin.rpc('issue_booking_link', { p_reference: row.booking_reference })
          if (token.error) console.error('Manage link not issued', token.error.message)
          mail = renderEmail(row.kind, booking, row.payload ?? {}, undefined, typeof token.data === 'string' ? token.data : null,
            await emailLook(booking.hotel?.slug))
          // Booking emails come from the hotel itself.
          from = emailFromHotel(booking.hotel?.name)
        }
      }
      const key = env('RESEND_API_KEY')
      if (!key) {
        console.log(`[email:logged] from=${from} to=${maskEmail(row.to_email)} subject="${mail.subject}"\n${redactManageToken(mail.text)}`)
        status = 'logged'
      } else {
        const res = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Idempotency-Key': row.id },
          body: JSON.stringify({ from, to: [row.to_email], subject: mail.subject, html: mail.html, text: mail.text }),
          signal: AbortSignal.timeout(15_000),
        })
        const body = await res.json().catch(() => ({})) as { id?: string; message?: string }
        if (!res.ok) throw new Error(`Resend answered ${res.status}: ${body.message ?? 'no message'}`)
        providerId = body.id ?? null
        status = 'sent'
      }
    } catch (e) {
      error = e instanceof Error ? e.message : String(e)
    }
    must(await admin.rpc('finish_email', { p_id: row.id, p_status: status, p_provider_id: providerId, p_error: error }), 'email')
    out[status]++
  }
  return out
}

/**
 * Registered before /bookings/:reference/cancel, which would otherwise match /bookings/manage/cancel.
 * Stage 18.7: the "manage my booking" link. POST { token } (in the body, never the URL) → the booking, as the
 * lookup returns it. 404 for a link that doesn't exist, 410 once it has expired.
 */
app.post('/bookings/manage', async (c) => {
  const token = await manageToken(c)
  const res = await clientFor().rpc('booking_by_link', { p_token: token })
  return c.json(keysToCamel(must(res, 'booking') as Row))
})

/** The guest cancels from their link: POST { token }. Same rules and answer as POST /bookings/:reference/cancel. */
app.post('/bookings/manage/cancel', async (c) => {
  const token = await manageToken(c)
  const db = clientFor()
  const res = must(await db.rpc('cancel_booking_by_link', { p_token: token }), 'booking') as Row
  await processRefunds().catch((e) => console.error('Refunds failed', e))
  later(sendQueuedEmails())
  const fresh = must(await db.rpc('booking_by_link', { p_token: token }), 'booking') as Row
  return c.json(keysToCamel({ ...fresh, already_cancelled: res.already_cancelled, refund_percent: res.refund_percent ?? null }))
})

/**
 * The guest cancels: POST { email? } (email optional for the signed-in guest who booked). Every room
 * booked together is cancelled; a paid booking is refunded by the hotel's policy (full inside the free
 * window, the late percentage after it). 200 with the confirmation, now showing refunds; a repeat
 * answers alreadyCancelled. Checked in or past check-in time → 409 naming why.
 */
app.post('/bookings/:reference/cancel', async (c) => {
  const reference = c.req.param('reference').toUpperCase()
  if (!BOOKING_REF.test(reference)) throw new ApiError(400, 'Booking references look like RV-1A2B3C4D')
  const body = await jsonBody(c)
  onlyFields(body, ['email'])
  const email = MAX_TEXT(body.email, 'email', 254)?.trim() || null
  const auth = await verifyUserToken(c)
  if (!email && !auth) throw new ApiError(400, 'Enter the email address the booking was made with')
  const db = clientFor(auth?.token)
  const res = must(await db.rpc('cancel_booking', { p_reference: reference, p_email: email }), 'booking') as Row
  // Send the refunds now, so the answer can say whether they went through; emails can follow.
  await processRefunds().catch((e) => console.error('Refunds failed', e))
  later(sendQueuedEmails())
  const fresh = must(await db.rpc('find_booking', { p_reference: reference, p_email: email }), 'booking') as Row
  return c.json(keysToCamel({ ...fresh, already_cancelled: res.already_cancelled, refund_percent: res.refund_percent ?? null }))
})

/** Staff: put a failed (or stuck) refund back in the queue and try it now. */
app.post('/admin/refunds/:reference/retry', async (c) => {
  const reference = c.req.param('reference').toUpperCase()
  if (!REFUND_REF.test(reference)) throw new ApiError(400, 'Refund references look like RVR- followed by 20 letters and digits')
  const { db } = await requireStaff(c)
  // RLS: a hotel admin only sees their own hotels' refunds.
  const row = must(await db.from('refunds').select('reference, status').eq('reference', reference).maybeSingle(), 'refund') as { status: string } | null
  if (!row) throw new ApiError(404, 'Refund not found (or it belongs to a property you do not manage)')
  if (row.status === 'processed') throw new ApiError(409, `Refund ${reference} was already processed`)
  if (row.status !== 'pending') {
    // Service role: refunds are written only by this server (staff can read, not change them).
    must(await admin.rpc('update_refund', { p_reference: reference, p_status: 'pending' }), 'refund')
  }
  const run = await processRefunds()
  later(sendQueuedEmails())
  const after = must(await db.from('refunds').select('reference, status, amount, currency, failure_reason, provider_reference').eq('reference', reference).single(), 'refund') as Row
  return c.json(keysToCamel({ ...after, run }))
})

/** Main admin: run both queues now (refunds, then emails) → counts. Also what the tests use. */
app.post('/admin/outbox/run', async (c) => {
  await requireMainAdmin(c, 'run the refund and email queues')
  const refunds = await processRefunds(50)
  const expiredHolds = await sweepExpiredHolds(true)
  const trials = await sweepTrials(true)
  const released = await releaseUnconfirmed(true)
  const emails = await sendQueuedEmails(50)
  return c.json({ refunds, emails, expiredHolds, trials, released, emailMode: emailMode() })
})

/** One run of everything that waits for time to pass. A step that fails is named and doesn't stop the others. */
/**
 * Check out confirmed stays whose check-out day has passed, so they move to the guest's Past list (and can be
 * reviewed). Service role: guests can't check bookings out. Throttled to once every 10 minutes per server unless forced.
 */
let pastStaysAt = 0
async function completePastStays(force = false): Promise<number> {
  if (!force && Date.now() - pastStaysAt < 10 * 60_000) return 0
  pastStaysAt = Date.now()
  return must(await admin.rpc('complete_past_stays'), 'past stays') as unknown as number
}

async function runScheduledJobs() {
  const errors: string[] = []
  const step = async <T>(name: string, work: () => Promise<T>): Promise<T | null> => {
    try {
      return await work()
    } catch (e) {
      console.error(`Scheduled job failed: ${name}`, e)
      errors.push(`${name}: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }
  const refunds = await step('refunds', () => processRefunds(50))
  const expiredHolds = await step('expired holds', () => sweepExpiredHolds(true))
  const trials = await step('trials', () => sweepTrials(true))
  // Billing: renewal reminders (ending soon, run out, paused). Safe to run twice: each email and note is deduplicated.
  const subscriptions = await step('subscriptions', async () => must(await admin.rpc('sweep_subscriptions', { p_limit: 50 }), 'subscriptions'))
  const released = await step('unconfirmed bookings', () => releaseUnconfirmed(true))
  const pastStays = await step('past stays', () => completePastStays(true))
  const calendars = await step('calendars', () => syncCalendars())
  const emails = await step('emails', () => sendQueuedEmails(50))
  return { result: { refunds, expiredHolds, trials, subscriptions, released, pastStays, calendars, emails }, error: errors.length ? errors.join('; ') : null }
}

/**
 * Stage 18.14: what the database's timer calls every 10 minutes: POST { token }. No session: the token was made for
 * this run, works once and for 10 minutes, and only its hash is stored. Service role: runs are server-only.
 */
app.post('/jobs/run', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['token'])
  if (typeof body.token !== 'string' || !MANAGE_TOKEN.test(body.token)) throw new ApiError(400, '"token" must be the token made for this run')
  const run = must(await admin.rpc('start_job_run', { p_token: body.token }), 'job run') as unknown as string | null
  if (!run) throw new ApiError(401, 'This job token is unknown, already used or too old')
  const { result, error } = await runScheduledJobs()
  must(await admin.rpc('finish_job_run', { p_id: run, p_result: result, p_error: error }), 'job run')
  return c.json({ ok: !error, ...result }, error ? 500 : 200)
})

/**
 * Reopen a confirmation: POST { reference, email? } (email optional for the signed-in guest who booked).
 * A POST so the guest's email stays out of URLs, and so out of access logs and browser history.
 */
app.post('/bookings/lookup', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['reference', 'email'])
  if (body.reference !== undefined && typeof body.reference !== 'string') throw new ApiError(400, '"reference" must be text')
  if (body.email !== undefined && body.email !== null && typeof body.email !== 'string') throw new ApiError(400, '"email" must be text')
  const reference = body.reference?.trim()
  const email = body.email?.trim() || null
  if (!reference) throw new ApiError(400, '"reference" is required (it looks like RV-1A2B3C4D)')
  if (email !== null && email.length > 254) throw new ApiError(400, '"email" is too long')
  const auth = await verifyUserToken(c)
  if (!email && !auth) throw new ApiError(400, 'Enter the email address the booking was made with')
  const res = await clientFor(auth?.token).rpc('find_booking', { p_reference: reference, p_email: email })
  return c.json(keysToCamel(must(res, 'booking') as Row))
})

// --- platform settings ------------------------------------------------------------------------

const CONFIG_KEYS = ['hold_minutes', 'online_payments', 'owner_signup', 'contact_email', 'contact_phone', 'contact_address'] as const

async function readConfig(db: SupabaseClient) {
  const rows = must(await db.from('app_config').select('key, value').in('key', [...CONFIG_KEYS]), 'settings') as { key: string; value: unknown }[]
  const get = (k: string) => rows.find((r) => r.key === k)?.value
  const text = (k: string) => (typeof get(k) === 'string' ? (get(k) as string) : '')
  return {
    holdMinutes: Number(get('hold_minutes') ?? 15),
    onlinePayments: get('online_payments') === 'off' ? 'off' as const : 'on' as const,
    ownerSignup: get('owner_signup') === 'off' ? 'off' as const : 'on' as const,
    contact: { email: text('contact_email'), phone: text('contact_phone'), address: text('contact_address') },
  }
}

/**
 * Settings guests may see: { holdMinutes, onlinePayment, email, contact, ownerSignup }. onlinePayment is how this
 * server takes Pay now (paystack | simulated), or null when it isn't set up or the main admin has
 * switched it off for now.
 */
app.get('/config', async (c) => {
  const cfg = await readConfig(clientFor())
  return c.json({ holdMinutes: cfg.holdMinutes, onlinePayment: cfg.onlinePayments === 'off' ? null : paymentMode(), email: emailMode(), contact: cfg.contact, ownerSignup: cfg.ownerSignup === 'on' })
})

/** Platform settings for the staff settings page (everyone on the team reads; the main admin edits). */
app.get('/admin/settings', async (c) => {
  const { db, role } = await requireStaff(c)
  const cfg = await readConfig(db)
  return c.json({ ...cfg, paymentProvider: paymentMode(), emailMode: emailMode(), canEdit: role === 'main_admin' })
})

app.patch('/admin/config', async (c) => {
  const { db, role } = await requireMainAdmin(c, 'change platform settings')
  const body = await readFields(c, {
    holdMinutes: { kind: 'int', min: 1, max: 60 },
    onlinePayments: { kind: 'enum', values: ['on', 'off'] },
    ownerSignup: { kind: 'enum', values: ['on', 'off'] },
    contactEmail: { kind: 'text', max: 200 },
    contactPhone: { kind: 'text', max: 40 },
    contactAddress: { kind: 'text', max: 300 },
  })
  if (typeof body.contactEmail === 'string' && body.contactEmail && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(body.contactEmail)) {
    throw new ApiError(400, '"contactEmail" must be an email address')
  }
  const keyOf: Record<string, string> = { holdMinutes: 'hold_minutes', onlinePayments: 'online_payments', ownerSignup: 'owner_signup', contactEmail: 'contact_email', contactPhone: 'contact_phone', contactAddress: 'contact_address' }
  for (const [field, value] of Object.entries(body)) {
    const res = await db.from('app_config').update({ value }).eq('key', keyOf[field]!).select('key').maybeSingle()
    if (!must(res, 'settings')) throw new ApiError(404, `The ${keyOf[field]} setting is missing: run the migrations`)
  }
  const cfg = await readConfig(db)
  return c.json({ ...cfg, paymentProvider: paymentMode(), emailMode: emailMode(), canEdit: role === 'main_admin' })
})

// --- Stage 18.8: the super-admin panel --------------------------------------------------------------

/** Every organization, its owner and properties, and platform counts (super admin only; Postgres checks too). */
app.get('/admin/platform', async (c) => {
  const { db } = await requireMainAdmin(c, 'see the whole platform')
  return c.json(keysToCamel(must(await db.rpc('admin_platform_overview'), 'platform')))
})

/** Approve (pending → active), suspend (active → suspended, with a reason) or reactivate a property. */
app.post('/admin/properties/:id/status', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Property id must be a UUID')
  const { db } = await requireMainAdmin(c, 'approve, suspend or reactivate properties')
  const body = await readFields(c, {
    status: { kind: 'enum', values: ['active', 'suspended'] },
    reason: { kind: 'text', max: 500, nullable: true },
  }, ['status'])
  const res = await db.rpc('admin_set_property_status', { p_hotel: id, p_status: body.status, p_reason: body.reason ?? null })
  return c.json(keysToCamel(must(res, 'property')))
})

/**
 * Stage 18.10: the super admin marks an organization subscribed ({ action: 'activate', plan }) or gives it more
 * trial ({ action: 'extend', days }). As the caller: Postgres checks it is the super admin.
 */
app.post('/admin/organizations/:id/subscription', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Organization id must be a UUID')
  const { db } = await requireMainAdmin(c, 'change subscriptions')
  const body = await readFields(c, {
    action: { kind: 'enum', values: ['activate', 'extend'] },
    plan: { kind: 'enum', values: [...PAID_PLANS, 'enterprise'] },
    days: { kind: 'int', min: 1, max: 90, nullable: true },
  }, ['action'])
  if (body.action === 'activate' && !body.plan) throw new ApiError(400, `Pick a plan: ${PAID_PLANS.join(', ')} or enterprise`)
  if (body.action === 'extend' && !body.days) throw new ApiError(400, 'Say how many days to extend the trial by (1 to 90)')
  const res = await db.rpc('admin_set_subscription', { p_organization: id, p_action: body.action, p_plan: body.plan ?? null, p_days: body.days ?? null })
  return c.json(keysToCamel(must(res, 'subscription')))
})

// --- Demo calls --------------------------------------------------------------------------------------

/** Demo requests: owners see their organizations' (RLS), the super admin sees all. ?status=open|all (default all). */
app.get('/admin/demo-requests', async (c) => {
  const { db } = await requireStaff(c)
  const status = c.req.query('status') ?? 'all'
  if (!['open', 'all'].includes(status)) throw new ApiError(400, 'status must be open or all')
  let q = db.from('demo_requests').select('*, organizations(name)').order('created_at', { ascending: false }).limit(200)
  if (status === 'open') q = q.in('status', ['requested', 'confirmed'])
  const rows = must(await q, 'demo requests') as (Row & { organizations?: { name?: string } | null })[]
  const items = rows.map(({ organizations, ...r }) => ({ ...r, organization_name: organizations?.name ?? null }))
  return c.json({ items: keysToCamel(items) })
})

/** An owner asks for a demo call. As the caller: Postgres checks they own the organization and takes the email from their account. */
app.post('/admin/demo-requests', async (c) => {
  const { db } = await requireStaff(c)
  const body = await readFields(c, {
    organizationId: { kind: 'text', max: 36, min: 1 },
    name: { kind: 'text', max: 100, min: 1 },
    phone: { kind: 'text', max: 30, min: 1 },
    preferredTimes: { kind: 'text', max: 300, min: 1 },
    notes: { kind: 'text', max: 1000, nullable: true },
  }, ['organizationId', 'name', 'phone', 'preferredTimes'])
  if (!UUID.test(String(body.organizationId))) throw new ApiError(400, 'Organization id must be a UUID')
  if (String(body.name).length < 2) throw new ApiError(400, 'Tell us your name')
  const digits = digitCount(String(body.phone))
  if (digits < 7 || digits > 15) throw new ApiError(400, 'Give a phone number we can call (7 to 15 digits)')
  if (String(body.preferredTimes).length < 3) throw new ApiError(400, 'Say when suits you for the call')
  const res = await db.rpc('request_demo', { p_organization: body.organizationId, p_name: body.name, p_phone: body.phone,
    p_preferred_times: body.preferredTimes, p_notes: body.notes ?? '' })
  return c.json(keysToCamel(must(res, 'demo request')), 201)
})

/** An owner cancels their open request. */
app.post('/admin/demo-requests/:id/cancel', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Demo request id must be a UUID')
  const { db } = await requireStaff(c)
  return c.json(keysToCamel(must(await db.rpc('cancel_demo_request', { p_id: id }), 'demo request')))
})

/** The super admin confirms a time ({ action: 'confirm', scheduledAt, meetingLink?, message? }), marks it done, or cancels. */
app.post('/admin/demo-requests/:id/status', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Demo request id must be a UUID')
  const { db } = await requireMainAdmin(c, 'schedule demo calls')
  const body = await readFields(c, {
    action: { kind: 'enum', values: ['confirm', 'complete', 'cancel'] },
    scheduledAt: { kind: 'text', max: 40, nullable: true },
    meetingLink: { kind: 'url', nullable: true },
    message: { kind: 'text', max: 500, nullable: true },
  }, ['action'])
  let when: string | null = null
  if (body.action === 'confirm') {
    const ms = typeof body.scheduledAt === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(body.scheduledAt) ? Date.parse(body.scheduledAt) : NaN
    if (Number.isNaN(ms)) throw new ApiError(400, 'scheduledAt must be a date and time like 2027-01-31T14:00:00Z')
    if (ms <= Date.now()) throw new ApiError(400, 'Pick a time in the future for the call')
    when = new Date(ms).toISOString()
  }
  if (body.meetingLink && String(body.meetingLink).length > 500) throw new ApiError(400, '"meetingLink" is too long (max 500 characters)')
  const res = await db.rpc('admin_set_demo_request', { p_id: id, p_action: body.action, p_scheduled_at: when,
    p_meeting_link: body.meetingLink ?? null, p_message: body.message ?? null })
  return c.json(keysToCamel(must(res, 'demo request')))
})

// --- Hotel previews ----------------------------------------------------------------------------------

/** Private pages the super admin sends to hotels that haven't signed up. No hotel or account is created. */
app.get('/admin/previews', async (c) => {
  const { db } = await requireMainAdmin(c, 'see hotel previews')
  const rows = must(await db.from('hotel_previews').select('*').order('created_at', { ascending: false }).limit(500), 'previews')
  return c.json({ items: keysToCamel(rows) })
})

app.post('/admin/previews', async (c) => {
  const { db } = await requireMainAdmin(c, 'make hotel previews')
  const body = await readFields(c, {
    name: { kind: 'text', min: 1, max: 120 }, area: { kind: 'text', min: 1, max: 80 }, slug: { kind: 'text', min: 1, max: 63 },
  }, ['name', 'area', 'slug'])
  const res = await db.rpc('create_hotel_preview', { p_name: body.name, p_area: body.area, p_slug: body.slug })
  return c.json(keysToCamel(must(res, 'preview')), 201)
})

app.delete('/admin/previews/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Preview id must be a UUID')
  const { db } = await requireMainAdmin(c, 'remove hotel previews')
  const rows = must(await db.from('hotel_previews').delete().eq('id', id).select('id'), 'preview') as Row[]
  if (!rows.length) throw new ApiError(404, 'Preview not found: it may already be removed')
  return c.json({ id })
})

/** What a preview link shows. The code comes in the body, never the URL. 404 for no such preview, 410 once expired. */
app.post('/previews/open', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['code'])
  const code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : ''
  if (!/^[0-9a-f]{16}$/.test(code)) throw new ApiError(400, "This preview link isn't complete: copy the whole link")
  return c.json(keysToCamel(must(await clientFor().rpc('hotel_preview', { p_code: code }), 'preview')))
})

// --- Register a hotel ----------------------------------------------------------------------------------

/**
 * Real properties the super admin set up for hotels whose owner has no account yet: a private link shows the site, and
 * handing it over invites the owner and starts their trial. Postgres enforces every rule.
 */
app.get('/admin/registrations', async (c) => {
  const { db } = await requireMainAdmin(c, 'see registered hotels')
  const rows = must(await db.from('hotel_registrations')
    .select('hotel_id, code, link_expires_at, views, last_viewed_at, owner_email, handed_over_at, created_at, hotel:hotels(name, slug, city, country, phone, status)')
    .order('created_at', { ascending: false }).limit(500), 'registered hotels') as unknown as (Row & { hotel: Row })[]
  return c.json(keysToCamel({ items: rows.map(({ hotel, ...r }) => ({ ...r, ...hotel })) }))
})

app.post('/admin/registrations', async (c) => {
  const { db } = await requireMainAdmin(c, 'register hotels')
  const f = await readFields(c, {
    name: { kind: 'text', min: 1, max: 120 }, slug: { kind: 'text', min: 1, max: 63 }, city: { kind: 'text', min: 1, max: 80 },
    country: { kind: 'text', min: 1, max: 80 }, phone: { kind: 'text', max: 40, nullable: true }, currency: { kind: 'text', min: 3, max: 3 },
    propertyType: { kind: 'enum', values: [...PROPERTY_TYPES] },
  }, ['name', 'slug', 'city', 'country', 'currency'])
  const res = await db.rpc('register_hotel', { p_name: f.name, p_slug: f.slug, p_city: f.city, p_country: f.country, p_phone: f.phone ?? null, p_currency: f.currency,
    p_property_type: f.propertyType ?? 'hotel' })
  return c.json(keysToCamel(must(res, 'hotel')), 201)
})

const registrationId = (c: Context) => {
  const id = c.req.param('id') ?? ''
  if (!UUID.test(id)) throw new ApiError(400, 'Hotel id must be a UUID')
  return id
}

/** A new private link (30 days). The old one stops working. */
app.post('/admin/registrations/:id/link', async (c) => {
  const id = registrationId(c)
  const { db } = await requireMainAdmin(c, 'make private links')
  return c.json(keysToCamel(must(await db.rpc('renew_private_link', { p_hotel: id }), 'hotel')))
})

/** Hand the hotel to its owner: { email, fullName? }. A new email gets an invite to choose a password. Their trial starts now. */
app.post('/admin/registrations/:id/owner', async (c) => {
  const id = registrationId(c)
  const { db } = await requireMainAdmin(c, 'hand a hotel over')
  const body = await jsonBody(c)
  onlyFields(body, ['email', 'fullName'])
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) throw new ApiError(400, '"email" must be an email address')
  if (body.fullName != null && (typeof body.fullName !== 'string' || body.fullName.length > 120)) throw new ApiError(400, '"fullName" must be text (max 120 characters)')
  const fullName = String(body.fullName ?? '').trim()
  // Before any email goes out: is there still something to hand over? (Postgres checks again.)
  const reg = must(await db.from('hotel_registrations').select('handed_over_at').eq('hotel_id', id).maybeSingle(), 'hotel') as { handed_over_at: string | null } | null
  if (!reg) throw new ApiError(404, 'Hotel not found: it may have been removed')
  if (reg.handed_over_at) throw new ApiError(409, 'This property already has an owner')
  // Looking an email up in auth needs the service role.
  const found = must(await admin.rpc('staff_lookup_email', { p_email: email }), 'account') as { id: string; is_guest: boolean } | null
  if (found?.is_guest) throw new ApiError(409, `${email} is a guest account: the owner needs another email for the property`)
  const { userId, invited } = found ? { userId: found.id, invited: false } : await inviteStaff(email, fullName)
  const done = must(await db.rpc('hand_over_hotel', { p_hotel: id, p_user: userId, p_full_name: fullName || null }), 'hotel') as unknown as Row
  return c.json(keysToCamel({ ...done, email, invited }))
})

app.delete('/admin/registrations/:id', async (c) => {
  const id = registrationId(c)
  const { db } = await requireMainAdmin(c, 'remove a registered hotel')
  const res = await db.rpc('remove_registered_hotel', { p_hotel: id })
  if (res.error) throw fromDb(res.error, 'hotel')
  await removeHotelPhotos(id)
  return c.json({ id })
})

/**
 * The real site of a registered hotel that isn't live yet: { slug } (its own address, open to anyone) or { code } (its link), with
 * count? → the hotel's page (as GET /hotels/:id) with { awaitingOwner }, or
 * { live: true } once the address is open to everyone. The code comes in the body, never the URL. 404 no such link, or a hotel Roomsville didn't register (one its owner is still
 * setting up stays hidden); 410 expired. Service role for the reads: a pending hotel is hidden from everyone but its staff.
 */
app.post('/private-site/open', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['code', 'slug', 'count'])
  let code = typeof body.code === 'string' ? body.code.trim().toLowerCase() : ''
  if (body.slug !== undefined) {
    const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : ''
    if (body.code !== undefined || slug.length > 63 || !SLUG.test(slug)) throw new ApiError(400, 'Send either the property\'s address or its private link')
    const reg = must(await admin.from('hotel_registrations').select('code, hotels!inner(slug)').eq('hotels.slug', slug).maybeSingle(), 'hotel') as { code: string } | null
    if (!reg) throw new ApiError(404, "This hotel's site isn't open yet")
    code = reg.code
  }
  if (!/^[0-9a-f]{16}$/.test(code)) throw new ApiError(400, "This private link isn't complete: copy the whole link")
  const link = must(await admin.rpc('private_hotel', { p_code: code, p_count: body.count === true }), 'private link') as unknown as
    { hotel_id: string; slug: string; pending: boolean; awaiting_owner: boolean }
  c.header('Cache-Control', 'no-store')
  if (!link.pending) return c.json({ live: true, slug: link.slug })
  const hotel = await hotelPage(admin, await findHotel(admin, link.hotel_id), null)
  return c.json(keysToCamel({ live: false, slug: link.slug, awaiting_owner: link.awaiting_owner, hotel }))
})

/** Places guests can search: cities and countries with active hotels, matching ?q= (optional). */
app.get('/locations', async (c) => {
  const q = textParam(c, 'q', 60)
  let query = clientFor().from('hotels').select('city, country').eq('is_active', true)
  if (c.req.query('marketplace') === 'true') query = query.eq('on_marketplace', true)
  if (q) {
    const s = safeLike(q)
    if (s) query = query.or(`city.ilike.*${s}*,country.ilike.*${s}*`)
  }
  const rows = must(await query, 'locations') as { city: string; country: string }[]
  const byPlace = new Map<string, { city: string; country: string; hotels: number }>()
  for (const r of rows) {
    const key = `${r.city}|${r.country}`
    const hit = byPlace.get(key) ?? { city: r.city, country: r.country, hotels: 0 }
    hit.hotels++
    byPlace.set(key, hit)
  }
  const items = [...byPlace.values()].sort((a, b) => b.hotels - a.hotels || a.city.localeCompare(b.city)).slice(0, 10)
  return c.json({ items })
})

app.get('/amenities', async (c) => {
  const scope = enumParam(c, 'scope', ['hotel', 'room', 'all'] as const, 'all')
  let query = clientFor().from('amenities').select('id, code, name, icon, scope, sort_order').order('sort_order')
  if (scope !== 'all') query = query.in('scope', [scope, 'both'])
  return c.json(keysToCamel({ items: must(await query, 'amenities') }))
})

// ---------------------------------------------------------------------------
// Request bodies
// ---------------------------------------------------------------------------

async function jsonBody(c: Context): Promise<Record<string, unknown>> {
  if (!(c.req.header('Content-Type') ?? '').includes('application/json')) {
    throw new ApiError(400, 'Send the request body as JSON (Content-Type: application/json)')
  }
  const body = await c.req.json() // a SyntaxError becomes a 400 in onError
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Request body must be a JSON object')
  return body as Record<string, unknown>
}

function onlyFields(body: Record<string, unknown>, allowed: readonly string[]) {
  const extra = Object.keys(body).filter((k) => !allowed.includes(k))
  if (extra.length) throw new ApiError(400, `Unknown field${extra.length > 1 ? 's' : ''}: ${extra.join(', ')} (allowed: ${allowed.join(', ')})`)
}

const digitCount = (s: string) => s.replace(/\D/g, '').length
const todayISO = () => new Date().toISOString().slice(0, 10)
const isoPlusDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10)

type FieldSpec =
  | { kind: 'text'; max: number; min?: number; nullable?: boolean }
  | { kind: 'int'; min: number; max: number; nullable?: boolean }
  | { kind: 'number'; min: number; max: number; nullable?: boolean }
  | { kind: 'bool' }
  | { kind: 'time' }
  | { kind: 'date'; nullable?: boolean }
  | { kind: 'enum'; values: readonly string[] }
  | { kind: 'object' }
  | { kind: 'url'; nullable?: boolean }

/**
 * Read a JSON body against a field spec: unknown fields, wrong types and out-of-range values are a 400
 * that names the field. Returns camelCase keys (convert with keysToSnake before writing).
 */
async function readFields(c: Context, specs: Record<string, FieldSpec>, required: string[] = []): Promise<Record<string, unknown>> {
  return readFieldsFrom(await jsonBody(c), specs, required)
}
/** readFields for a body already read (fields set to undefined are ignored). */
function readFieldsFrom(raw: Record<string, unknown>, specs: Record<string, FieldSpec>, required: string[] = []): Record<string, unknown> {
  const body = Object.fromEntries(Object.entries(raw).filter(([, v]) => v !== undefined))
  onlyFields(body, Object.keys(specs))
  for (const r of required) if (!(r in body)) throw new ApiError(400, `"${r}" is required`)
  if (!Object.keys(body).length) throw new ApiError(400, 'Nothing to update: send at least one field')
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(body)) {
    const spec = specs[k]!
    if (v === null) {
      if ('nullable' in spec && spec.nullable) { out[k] = null; continue }
      throw new ApiError(400, `"${k}" cannot be empty`)
    }
    switch (spec.kind) {
      case 'text': case 'url': {
        if (typeof v !== 'string') throw new ApiError(400, `"${k}" must be text`)
        const t = v.trim()
        const max = spec.kind === 'url' ? 2000 : spec.max
        if (t.length > max) throw new ApiError(400, `"${k}" is too long (max ${max} characters)`)
        if (!t) {
          if (spec.nullable) { out[k] = null; break }
          if (spec.kind === 'url' || (spec.min ?? 0) > 0) throw new ApiError(400, `"${k}" cannot be empty`)
        }
        if (spec.kind === 'url' && t && !/^https:\/\/\S+$/.test(t)) throw new ApiError(400, `"${k}" must be an https:// URL`)
        out[k] = t
        break
      }
      case 'int': case 'number': {
        if (typeof v !== 'number' || !Number.isFinite(v) || (spec.kind === 'int' && !Number.isInteger(v))) {
          throw new ApiError(400, `"${k}" must be a ${spec.kind === 'int' ? 'whole number' : 'number'}`)
        }
        if (v < spec.min || v > spec.max) throw new ApiError(400, `"${k}" must be from ${spec.min} to ${spec.max}`)
        out[k] = v
        break
      }
      case 'bool':
        if (typeof v !== 'boolean') throw new ApiError(400, `"${k}" must be true or false`)
        out[k] = v
        break
      case 'time':
        if (typeof v !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(v)) throw new ApiError(400, `"${k}" must be a time like 14:00`)
        out[k] = v
        break
      case 'date':
        if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) {
          throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
        }
        out[k] = v
        break
      case 'enum':
        if (typeof v !== 'string' || !spec.values.includes(v)) throw new ApiError(400, `"${k}" must be one of: ${spec.values.join(', ')}`)
        out[k] = v
        break
      case 'object':
        if (typeof v !== 'object' || Array.isArray(v)) throw new ApiError(400, `"${k}" must be a JSON object`)
        out[k] = v
        break
    }
  }
  return out
}

/** "Sea view (west)" → "sea-view-west", for codes derived from labels. */
const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60)

// --- update my profile ---------------------------------------------------------

/** Editable customer profile fields and their maximum lengths. Email and tier are not editable here. */
const PROFILE_FIELDS = { fullName: 80, phone: 30, addressLine: 160, city: 80, state: 80, postalCode: 20, country: 80 } as const
/** Guest settings (users.settings, Stage 11). Postgres checks them too (users_settings_valid). */
const SETTINGS_FIELDS = { theme: ['system', 'light', 'dark'], marketingEmails: 'boolean', tripReminders: 'boolean' } as const

/** { theme?, marketingEmails?, tripReminders? } → the snake_case keys stored in users.settings. */
function readSettings(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw new ApiError(400, '"settings" must be an object')
  const out: Record<string, unknown> = {}
  for (const [k, val] of Object.entries(v)) {
    const spec = SETTINGS_FIELDS[k as keyof typeof SETTINGS_FIELDS]
    if (!spec) throw new ApiError(400, `Unknown setting "${k}" (allowed: ${Object.keys(SETTINGS_FIELDS).join(', ')})`)
    if (spec === 'boolean' ? typeof val !== 'boolean' : !(spec as readonly string[]).includes(val as string)) {
      throw new ApiError(400, spec === 'boolean' ? `"${k}" must be true or false` : `"${k}" must be one of: ${spec.join(', ')}`)
    }
    out[toSnake(k)] = val
  }
  return out
}

app.patch('/me', async (c) => {
  const { user, token } = await requireUser(c)
  const body = await jsonBody(c)
  onlyFields(body, [...Object.keys(PROFILE_FIELDS), 'settings', 'defaultPaymentMethodId'])

  const patch: Record<string, unknown> = {}
  for (const [field, max] of Object.entries(PROFILE_FIELDS)) {
    if (!(field in body)) continue
    const v = body[field]
    if (v !== null && typeof v !== 'string') throw new ApiError(400, `"${field}" must be text or null`)
    const text = typeof v === 'string' ? v.trim() : ''
    if (text.length > max) throw new ApiError(400, `"${field}" is too long (max ${max} characters)`)
    patch[field] = text || null
  }
  if ('defaultPaymentMethodId' in body) {
    const id = body.defaultPaymentMethodId
    if (id !== null && (typeof id !== 'string' || !UUID.test(id))) throw new ApiError(400, '"defaultPaymentMethodId" must be a card id or null')
    patch.defaultPaymentMethodId = id
  }
  const settings = 'settings' in body ? readSettings(body.settings) : null
  if (!Object.keys(patch).length && !settings) throw new ApiError(400, 'Nothing to update: send at least one profile field')
  if ('fullName' in patch && !patch.fullName) throw new ApiError(400, 'Full name cannot be empty')
  if (typeof patch.phone === 'string' && digitCount(patch.phone) < 7) throw new ApiError(400, 'Phone number needs at least 7 digits')

  const role = await getUserRole(user.id)
  if (role === 'main_admin' || role === 'hotel_admin') throw new ApiError(403, 'Staff profiles are managed in the admin panel, not here')
  if (!role) throw new ApiError(404, 'This account has no guest profile yet')

  const db = clientFor(token)
  const update = keysToSnake<Record<string, unknown>>(patch)
  if (settings) {
    // A partial change: keep the settings that weren't sent.
    const now = must(await db.from('users').select('settings').eq('id', user.id).single(), 'profile') as { settings: Record<string, unknown> | null }
    update.settings = { ...(now.settings ?? {}), ...settings }
  }
  // The default card must be one of the guest's own: the users trigger refuses anything else (404).
  const row = must(await db.from('users').update(update).eq('id', user.id).select('*').single(), 'profile')
  return c.json(keysToCamel({ profile: row }))
})

// ---------------------------------------------------------------------------
// Staff (dashboard) endpoints. Every query runs as the staff member, so RLS
// limits a hotel admin to their own hotels; the main admin sees all of them.
// ---------------------------------------------------------------------------

async function requireStaff(c: Context) {
  const auth = await requireUser(c)
  const role = await getUserRole(auth.user.id)
  if (role !== 'main_admin' && role !== 'hotel_admin') {
    throw new ApiError(403, 'This needs a staff account. Sign in through the staff login.')
  }
  return { ...auth, role, db: clientFor(auth.token) }
}

const ADMIN_ROOM_SELECT = 'id, hotel_id, room_number, floor, status, reopens_on, is_active, is_sample, created_at, ' +
  `room_type:room_types(id, name, description, base_price, max_adults, max_children, beds, size_sqm, bedrooms, bathrooms, is_active, ${PHOTO_SELECT}, ` +
  'amenities:room_type_amenities(amenity:amenities(name, sort_order)), ' +
  'hotel:hotels(id, slug, name, city, country, cover_image, star_rating, is_active, currency, ' +
  'settings:hotel_settings(check_in_time, check_out_time)))'

interface RawRoom extends Row {
  room_number: string
  room_type: Row & {
    amenities: { amenity: { name: string; sort_order: number } }[]
    photos: RawPhoto[]
    hotel: Row & { id: string; name: string; settings: Row | null }
  }
}

/** Average review rating per hotel, from the hotels_full view. */
async function hotelRatings(db: SupabaseClient): Promise<Map<string, number | null>> {
  const rows = must(await db.from('hotels_full').select('id, rating'), 'hotel ratings') as { id: string; rating: number | null }[]
  return new Map(rows.map((r) => [r.id, r.rating]))
}

function shapeAdminRoom(raw: RawRoom, ratings: Map<string, number | null>) {
  const { room_type: rt, ...room } = raw
  const { amenities, hotel, photos, ...type } = rt
  const { settings, ...hotelRest } = hotel
  return {
    ...room,
    hotel: { ...hotelRest, rating: ratings.get(hotel.id) ?? null, settings: shapeSettings(settings) },
    room_type: {
      ...type,
      ...shapePhotos(photos),
      amenities: [...amenities].sort((a, b) => a.amenity.sort_order - b.amenity.sort_order).map((a) => a.amenity.name),
    },
  }
}
const byHotelThenNumber = (a: RawRoom, b: RawRoom) =>
  a.room_type.hotel.name.localeCompare(b.room_type.hotel.name) || a.room_number.localeCompare(b.room_number, undefined, { numeric: true })

app.get('/admin/rooms', async (c) => {
  const { db } = await requireStaff(c)
  const [rooms, ratings] = await Promise.all([db.from('rooms').select(ADMIN_ROOM_SELECT), hotelRatings(db)])
  const items = (must(rooms, 'rooms') as unknown as RawRoom[]).sort(byHotelThenNumber).map((r) => shapeAdminRoom(r, ratings))
  return c.json(keysToCamel({ items }))
})

app.get('/admin/rooms/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room id must be a UUID')
  const { db } = await requireStaff(c)
  const [room, ratings] = await Promise.all([db.from('rooms').select(ADMIN_ROOM_SELECT).eq('id', id).maybeSingle(), hotelRatings(db)])
  const row = must(room, 'room') as unknown as RawRoom | null
  if (!row) throw new ApiError(404, 'Room not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel(shapeAdminRoom(row, ratings)))
})

const ROOM_STATUSES = ['available', 'maintenance'] as const

/**
 * A unit (physical room): maintenance with an optional reopen date, its number and floor, and whether
 * it is switched on. Making it available clears the reopen date.
 */
app.patch('/admin/rooms/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await readFields(c, {
    status: { kind: 'enum', values: ROOM_STATUSES },
    reopensOn: { kind: 'date', nullable: true },
    roomNumber: { kind: 'text', max: 20, min: 1 },
    floor: { kind: 'int', min: -5, max: 200, nullable: true },
    isActive: { kind: 'bool' },
  })
  if ('reopensOn' in body && !('status' in body)) throw new ApiError(400, 'Send "status": "maintenance" with a reopen date')
  if (body.status === 'available' && body.reopensOn) throw new ApiError(400, 'A reopen date only applies to a room under maintenance')
  if (typeof body.reopensOn === 'string' && body.reopensOn <= todayISO()) throw new ApiError(400, 'The reopen date must be after today')
  const patch: Row = {}
  if ('status' in body) Object.assign(patch, { status: body.status, reopens_on: body.status === 'available' ? null : body.reopensOn ?? null })
  if ('roomNumber' in body) patch.room_number = body.roomNumber
  if ('floor' in body) patch.floor = body.floor
  if ('isActive' in body) patch.is_active = body.isActive
  const res = await db.from('rooms').update(patch).eq('id', id).select(ADMIN_ROOM_SELECT).maybeSingle()
  if (res.error?.code === '23505') throw new ApiError(409, `This property already has ${body.roomNumber}`)
  const row = must(res, 'room') as unknown as RawRoom | null
  if (!row) throw new ApiError(404, 'Room not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel(shapeAdminRoom(row, await hotelRatings(db))))
})

// --- bookings at the front desk ---------------------------------------------------

/**
 * The front desk works with five states. In the database a stay in progress is "confirmed"
 * (status 2) with checked_in_at set, and a finished stay is "completed" (3).
 */
const DESK_STATUSES = ['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled'] as const
type DeskStatus = typeof DESK_STATUSES[number]
const DESK_LABEL: Record<DeskStatus, string> = {
  pending: 'pending', confirmed: 'confirmed', checked_in: 'checked in', checked_out: 'checked out', cancelled: 'cancelled',
}

function deskStatus(b: { status_id: number; checked_in_at: string | null }): DeskStatus | 'failed' | 'expired' {
  switch (b.status_id) {
    case 1: return 'pending'
    case 2: return b.checked_in_at ? 'checked_in' : 'confirmed'
    case 3: return 'checked_out'
    case 4: return 'cancelled'
    case 5: return 'failed'
    default: return 'expired'
  }
}

/** Which moves the front desk may make. Anything else is refused with a 409 that says why. */
const DESK_MOVES: Record<DeskStatus, DeskStatus[]> = {
  pending: ['confirmed', 'checked_in', 'cancelled'],
  confirmed: ['pending', 'checked_in', 'cancelled'],
  checked_in: ['confirmed', 'checked_out'],
  checked_out: ['checked_in'],
  cancelled: ['pending', 'confirmed'],
}

const BOOKING_SELECT = 'id, reference, hotel_id, room_id, user_id, guest_name, guest_email, guest_phone, check_in, check_out, ' +
  'adults, children, status_id, total, currency, notes, checked_in_at, checked_out_at, created_at, hold_group, hold_expires_at, ' +
  'payment_status, payment_method, special_requests, confirmed_at, confirm_by, ' +
  `user:users(id, full_name, email, phone, tier, created_at), room:rooms(${ADMIN_ROOM_SELECT})`

interface RawBooking extends Row {
  status_id: number
  checked_in_at: string | null
  guest_name: string | null
  guest_email: string | null
  guest_phone: string | null
  created_at: string
  hold_group: string | null
  hold_expires_at: string | null
  user: (Row & { id: string }) | null
  room: RawRoom
}

/** Guests are registered users, or (for bookings made without an account) the booking's contact details. */
const contactGuestId = (email: string) => `contact:${email.toLowerCase()}`

function shapeBooking(raw: RawBooking, ratings: Map<string, number | null>) {
  const { user, room, ...b } = raw
  const guest = user
    ? { ...user, registered: true }
    : b.guest_email
      ? {
        id: contactGuestId(b.guest_email), full_name: b.guest_name, email: b.guest_email, phone: b.guest_phone,
        tier: 'member', created_at: b.created_at, registered: false,
      }
      // An online hold before checkout: nobody has given their details yet.
      : { id: `hold:${b.id}`, full_name: 'Online hold (no details yet)', email: '', phone: null, tier: 'member', created_at: b.created_at, registered: false }
  return { ...b, guest_id: guest.id, status: deskStatus(raw), room: shapeAdminRoom(room, ratings), guest }
}

/** Full bookings for these ids, by id (RLS still applies: an id the caller may not see is simply missing). */
async function bookingsById(db: SupabaseClient, ids: string[]) {
  if (!ids.length) return new Map<string, Row>()
  const [rows, ratings] = await Promise.all([db.from('bookings').select(BOOKING_SELECT).in('id', ids), hotelRatings(db)])
  return new Map((must(rows, 'bookings') as unknown as RawBooking[]).map((b) => [b.id as string, shapeBooking(b, ratings) as Row]))
}
const inOrder = (byId: Map<string, Row>, ids: string[]) => ids.map((id) => byId.get(id)).filter((b) => !!b)

const BOOKING_FILTERS = ['upcoming', 'in_house', 'past', 'cancelled', 'all', 'scheduled', 'to_confirm'] as const

/** A list search's fields. Unlike readFields, an empty body is fine: it is the first page of everything. */
function searchFields(body: Record<string, unknown>, allowed: readonly string[]) {
  onlyFields(body, allowed)
  const whole = (k: string, fallback: number, max: number) => {
    const v = body[k] ?? fallback
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > max) throw new ApiError(400, `"${k}" must be a whole number from 1 to ${max}`)
    return v
  }
  const text = (k: string) => {
    const v = body[k] ?? ''
    if (typeof v !== 'string' || v.length > 100) throw new ApiError(400, `"${k}" must be text of at most 100 characters`)
    return v.trim()
  }
  const id = (k: string) => {
    const v = body[k] ?? null
    if (v !== null && (typeof v !== 'string' || !UUID.test(v))) throw new ApiError(400, `${k} must be a UUID`)
    return v as string | null
  }
  const date = (k: string) => {
    const v = body[k] ?? null
    if (v !== null && (typeof v !== 'string' || !isDate(v))) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
    return v as string | null
  }
  return { whole, text, id, date }
}
const isDate = (v: string) => ISO_DATE.test(v) && new Date(`${v}T00:00:00Z`).toJSON()?.slice(0, 10) === v

/**
 * The desk's bookings, one page at a time: { filter?, q?, hotelId?, roomId?, from?, to?, today?, page?, pageSize? } →
 * { items, total, page, pageSize, counts, booked, hotels }. A POST because staff search by a guest's email, which
 * must not end up in a URL. Postgres does the searching, counting and paging (admin_bookings_page).
 */
app.post('/admin/bookings/search', async (c) => {
  const { db } = await requireStaff(c)
  const body = await jsonBody(c)
  const f = searchFields(body, ['filter', 'q', 'hotelId', 'roomId', 'from', 'to', 'today', 'page', 'pageSize'])
  const filter = (body.filter ?? 'all') as typeof BOOKING_FILTERS[number]
  if (!BOOKING_FILTERS.includes(filter)) throw new ApiError(400, `"filter" must be one of: ${BOOKING_FILTERS.join(', ')}`)
  const { ids, ...page } = must(await db.rpc('admin_bookings_page', {
    p_filter: filter, p_search: f.text('q'), p_hotel: f.id('hotelId'), p_room: f.id('roomId'), p_from: f.date('from'), p_to: f.date('to'),
    p_today: f.date('today') ?? todayISO(), p_page: f.whole('page', 1, 100_000), p_page_size: f.whole('pageSize', 20, 100),
  }), 'bookings') as Row & { ids: string[] }
  return c.json(keysToCamel({ ...page, items: inOrder(await bookingsById(db, ids), ids) }))
})

/** The overview's numbers for the desk's own date (?today=YYYY-MM-DD), with the bookings it lists. */
app.get('/admin/overview', async (c) => {
  const { db } = await requireStaff(c)
  const today = c.req.query('today') ?? todayISO()
  if (!isDate(today)) throw new ApiError(400, '"today" must be a date like 2027-01-31')
  const { arrival_ids, departure_ids, recent_ids, ...numbers } = must(await db.rpc('admin_desk_overview', { p_today: today }), 'overview') as
    Row & { arrival_ids: string[]; departure_ids: string[]; recent_ids: string[] }
  const byId = await bookingsById(db, [...new Set([...arrival_ids, ...departure_ids, ...recent_ids])])
  return c.json(keysToCamel({
    ...numbers, arriving: inOrder(byId, arrival_ids), departing: inOrder(byId, departure_ids), recent: inOrder(byId, recent_ids),
  }))
})

app.patch('/admin/bookings/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Booking id must be a UUID')
  const { db } = await requireStaff(c)
  const body = await jsonBody(c)
  onlyFields(body, ['status'])
  const to = body.status as DeskStatus
  if (!DESK_STATUSES.includes(to)) throw new ApiError(400, `"status" must be one of: ${DESK_STATUSES.join(', ')}`)

  const current = must(
    await db.from('bookings').select('id, reference, status_id, checked_in_at').eq('id', id).maybeSingle(), 'booking',
  ) as { reference: string; status_id: number; checked_in_at: string | null } | null
  if (!current) throw new ApiError(404, 'Booking not found (or it belongs to a property you do not manage)')

  const from = deskStatus(current)
  if (from === 'failed' || from === 'expired') {
    throw new ApiError(409, `Booking ${current.reference} ${from === 'failed' ? 'failed at payment' : 'expired before payment'} and can't be changed`)
  }
  if (from !== to && !DESK_MOVES[from].includes(to)) {
    const hint = to === 'checked_out' ? ' Check the guest in first.' : ''
    throw new ApiError(409, `Booking ${current.reference} is ${DESK_LABEL[from]}, so it can't be marked ${DESK_LABEL[to]}.${hint}`)
  }

  const now = new Date().toISOString()
  const patch = {
    pending: { status_id: 1, checked_in_at: null, checked_out_at: null },
    confirmed: { status_id: 2, checked_in_at: null, checked_out_at: null },
    checked_in: { status_id: 2, checked_in_at: current.checked_in_at ?? now, checked_out_at: null },
    checked_out: { status_id: 3, checked_out_at: now },
    cancelled: { status_id: 4 },
  }[to]

  // Re-confirming a cancelled booking can collide with a newer one; the exclusion constraint answers 409.
  const [updated, ratings] = await Promise.all([
    db.from('bookings').update(patch).eq('id', id).select(BOOKING_SELECT).single(),
    hotelRatings(db),
  ])
  const shaped = shapeBooking(must(updated, 'booking') as unknown as RawBooking, ratings)
  if (to === 'cancelled' && from !== 'cancelled') {
    // A paid online booking cancelled at the desk is refunded in full (queued by the bookings trigger).
    await processRefunds().catch((e) => console.error('Refunds failed', e))
    later(sendQueuedEmails())
  }
  // Confirming a pending booking queues its confirmation email (trigger): send it now.
  if ((to === 'confirmed' || to === 'checked_in') && from === 'pending') later(sendQueuedEmails())
  return c.json(keysToCamel(shaped))
})

// --- admin operations (Stage 14a) --------------------------------------------------------
// Desk bookings, booking details with money and history, room types, units, blocks and guest edits.
// Everything runs as the staff member (RLS + the RPCs' own app.manages_hotel checks).

const LEDGER_SELECT = 'id, kind, amount, currency, provider, method, provider_reference, created_at, recorded_by'
const LOG_SELECT = 'id, from_status, to_status, actor_id, actor_kind, created_at'

/** A booking with its extras, payments, refunds and status history, and what is still owed. */
async function bookingDetail(db: SupabaseClient, id: string) {
  const [row, ratings] = await Promise.all([db.from('bookings').select(BOOKING_SELECT).eq('id', id).maybeSingle(), hotelRatings(db)])
  const raw = must(row, 'booking') as unknown as RawBooking | null
  if (!raw) throw new ApiError(404, 'Booking not found (or it belongs to a property you do not manage)')
  const ref = String(raw.reference)
  const [lines, ledger, refunds, logs, extra] = await Promise.all([
    db.from('booking_services').select('id, quantity, unit_price, total, service:services(name, pricing)').eq('booking_id', id),
    db.from('payment_transactions').select(LEDGER_SELECT).eq('booking_reference', ref).order('created_at'),
    db.from('refunds').select('reference, amount, currency, status, reason, created_at').eq('booking_reference', ref).order('created_at'),
    db.from('booking_status_logs').select(LOG_SELECT).eq('booking_id', id).order('created_at'),
    db.from('bookings').select('nightly_rate, room_total, child_fees, services_total, tax_rate, tax_total, child_ages, created_by, updated_by, cancelled_at')
      .eq('id', id).single(),
  ])
  const money = must(ledger, 'payments') as { amount: number }[]
  const history = must(logs, 'status history') as { actor_id: string | null }[]
  // Names for the people in the history and ledger (staff read the admins they can see; else just the kind).
  const ids = [...new Set([...history.map((h) => h.actor_id), ...(money as { recorded_by?: string | null }[]).map((m) => m.recorded_by)]
    .filter((x): x is string => !!x))]
  const people = ids.length ? must(await db.from('admins').select('id, full_name, email').in('id', ids), 'staff') as { id: string; full_name: string; email: string }[] : []
  const nameOf = (uid: string | null | undefined) => {
    const p = people.find((x) => x.id === uid)
    return p ? p.full_name || p.email : null
  }
  const paid = money.reduce((s, m) => s + Number(m.amount), 0)
  const total = Number(raw.total)
  return {
    ...shapeBooking(raw, ratings),
    ...(must(extra, 'booking') as Row),
    services: must(lines, 'extras'),
    payments: (money as unknown as (Row & { recorded_by: string | null })[]).map((m) => ({ ...m, recorded_by_name: nameOf(m.recorded_by) })),
    refunds: must(refunds, 'refunds'),
    history: (history as (Row & { actor_id: string | null })[]).map((h) => ({ ...h, actor_name: nameOf(h.actor_id) })),
    paid: Math.round(paid * 100) / 100,
    owed: raw.status_id === 2 || raw.status_id === 3 ? Math.max(0, Math.round((total - paid) * 100) / 100) : 0,
  }
}

app.get('/admin/bookings/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Booking id must be a UUID')
  const { db } = await requireStaff(c)
  return c.json(keysToCamel(await bookingDetail(db, id)))
})

/** A desk booking for one room: confirmed, paid at the property. The confirmation email goes as for online bookings. */
app.post('/admin/bookings', async (c) => {
  const { db } = await requireStaff(c)
  const body = await jsonBody(c)
  onlyFields(body, ['roomId', 'checkIn', 'checkOut', 'adults', 'childAges', 'guestName', 'guestEmail', 'guestPhone', 'userId', 'specialRequests'])
  for (const k of ['roomId', 'checkIn', 'checkOut', 'adults', 'guestName', 'guestEmail']) if (body[k] === undefined || body[k] === null) throw new ApiError(400, `"${k}" is required`)
  if (typeof body.roomId !== 'string' || !UUID.test(body.roomId)) throw new ApiError(400, '"roomId" must be a room id')
  for (const k of ['checkIn', 'checkOut']) {
    if (typeof body[k] !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(body[k] as string)) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
  }
  if (!Number.isInteger(body.adults) || (body.adults as number) < 1 || (body.adults as number) > 20) throw new ApiError(400, '"adults" must be a whole number from 1 to 20')
  const ages = body.childAges ?? []
  if (!Array.isArray(ages) || ages.length > 10 || !ages.every((a) => Number.isInteger(a) && a >= 0 && a <= 17)) {
    throw new ApiError(400, '"childAges" must be a list of ages from 0 to 17 (one per child)')
  }
  for (const k of ['guestName', 'guestEmail', 'guestPhone', 'specialRequests']) {
    if (body[k] != null && typeof body[k] !== 'string') throw new ApiError(400, `"${k}" must be text`)
  }
  if ((body.guestName as string).trim().length > 120) throw new ApiError(400, '"guestName" is too long (max 120 characters)')
  if (typeof body.specialRequests === 'string' && body.specialRequests.length > 1000) throw new ApiError(400, '"specialRequests" is too long (max 1000 characters)')
  if (body.userId != null && (typeof body.userId !== 'string' || !UUID.test(body.userId))) throw new ApiError(400, '"userId" must be a guest account id')
  const made = must(await db.rpc('admin_create_booking', {
    p_room: body.roomId, p_check_in: body.checkIn, p_check_out: body.checkOut, p_adults: body.adults, p_child_ages: ages,
    p_guest_name: body.guestName, p_guest_email: body.guestEmail, p_guest_phone: body.guestPhone ?? null,
    p_user: body.userId ?? null, p_special_requests: body.specialRequests ?? null,
  }), 'booking') as { id: string }
  later(sendQueuedEmails())
  return c.json(keysToCamel(await bookingDetail(db, made.id)), 201)
})

/** Money taken at the desk for a pay-at-hotel booking: never more than is owed. */
app.post('/admin/bookings/:id/payments', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Booking id must be a UUID')
  const { db } = await requireStaff(c)
  const body = await readFields(c, {
    amount: { kind: 'number', min: 0.01, max: 100_000_000 },
    method: { kind: 'enum', values: ['cash', 'card', 'transfer'] },
  }, ['amount', 'method'])
  must(await db.rpc('admin_record_payment', { p_booking: id, p_amount: body.amount, p_method: body.method }), 'payment')
  return c.json(keysToCamel(await bookingDetail(db, id)), 201)
})

// Room types and units ------------------------------------------------------------------------

const ROOM_TYPE_FIELDS: Record<string, FieldSpec> = {
  name: { kind: 'text', max: 120, min: 1 },
  description: { kind: 'text', max: 4000 },
  basePrice: { kind: 'number', min: 0, max: 100_000_000 },
  maxAdults: { kind: 'int', min: 1, max: 20 },
  maxChildren: { kind: 'int', min: 0, max: 20 },
  beds: { kind: 'text', max: 120, nullable: true },
  sizeSqm: { kind: 'int', min: 1, max: 10_000, nullable: true },
  bedrooms: { kind: 'int', min: 0, max: 20, nullable: true },
  bathrooms: { kind: 'int', min: 0, max: 20, nullable: true },
  isActive: { kind: 'bool' },
}

app.post('/admin/hotels/:id/room-types', async (c) => {
  const hotelId = c.req.param('id')
  const { db, user, role } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, hotelId, { edit: true })
  const body = await readFields(c, ROOM_TYPE_FIELDS, ['name', 'basePrice'])
  const res = await db.from('room_types').insert({ ...keysToSnake<Row>(body), hotel_id: hotelId }).select(ROOM_TYPE_SELECT).single()
  return c.json(keysToCamel(shapeRoomType(must(res, 'room type') as Row)), 201)
})

app.patch('/admin/room-types/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room type id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await readFields(c, ROOM_TYPE_FIELDS)
  const res = await db.from('room_types').update(keysToSnake<Row>(body)).eq('id', id).select(ROOM_TYPE_SELECT).maybeSingle()
  const row = must(res, 'room type') as Row | null
  if (!row) throw new ApiError(404, 'Room type not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel(shapeRoomType(row)))
})

/** A new unit (physical room) of a room type. Room numbers are unique within the hotel. */
app.post('/admin/room-types/:id/rooms', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room type id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await readFields(c, {
    roomNumber: { kind: 'text', max: 20, min: 1 },
    floor: { kind: 'int', min: -5, max: 200, nullable: true },
  }, ['roomNumber'])
  const type = must(await db.from('room_types').select('id, hotel_id').eq('id', id).maybeSingle(), 'room type') as { hotel_id: string } | null
  if (!type) throw new ApiError(404, 'Room type not found (or it belongs to a property you do not manage)')
  const res = await db.from('rooms').insert({ hotel_id: type.hotel_id, room_type_id: id, room_number: body.roomNumber, floor: body.floor ?? null })
    .select(ADMIN_ROOM_SELECT).single()
  if (res.error?.code === '23505') throw new ApiError(409, `This property already has ${body.roomNumber}`)
  return c.json(keysToCamel(shapeAdminRoom(must(res, 'room') as unknown as RawRoom, await hotelRatings(db))), 201)
})

// Team, transactions and earnings (Stage 14b) ------------------------------------------------------

// Stage 18.3: hotel staff belong to organizations (owner | manager | front_desk | website); main admins are the
// super admin's own team. Owners manage their organization's people; the database enforces every rule.
type OrgRole = 'owner' | 'manager' | 'front_desk' | 'website'
const ORG_ROLES: readonly OrgRole[] = ['owner', 'manager', 'front_desk', 'website']
interface StaffMembership { organization_id: string; organization_name: string; role: OrgRole; all_properties: boolean; hotel_ids: string[] }
interface StaffRow extends Row {
  id: string; email: string; full_name: string; role: Role; hotel_ids: string[]; invite_pending?: boolean; memberships: StaffMembership[]
}

const STAFF_FIELDS: Record<string, FieldSpec> = {
  fullName: { kind: 'text', max: 120 },
  role: { kind: 'enum', values: ['main_admin', ...ORG_ROLES] },
  allProperties: { kind: 'bool' },
}
function hotelIdsOf(v: unknown): string[] | undefined {
  if (v === undefined) return undefined
  if (!Array.isArray(v) || v.length > 200 || !v.every((x) => typeof x === 'string' && UUID.test(x))) {
    throw new ApiError(400, '"hotelIds" must be a list of hotel ids')
  }
  return [...new Set(v as string[])]
}
function orgIdOf(v: unknown): string | undefined {
  if (v === undefined || v === null || v === '') return undefined
  if (typeof v !== 'string' || !UUID.test(v)) throw new ApiError(400, '"organizationId" must be an organization id')
  return v
}
const inviteRedirect = () => `${APP_URL()}/admin/accept-invite`

/** The organizations whose team the caller runs: every one for the super admin, else those they own. Read as the caller. */
async function teamOrganizations(db: SupabaseClient, userId: string, role: Role): Promise<{ id: string; name: string }[]> {
  if (role === 'main_admin') {
    return must(await db.from('organizations').select('id, name').order('name'), 'organizations') as { id: string; name: string }[]
  }
  const rows = must(await db.from('memberships').select('organization:organizations(id, name)').eq('user_id', userId).eq('role', 'owner'), 'organizations') as
    unknown as { organization: { id: string; name: string } }[]
  return rows.map((r) => r.organization).sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * Which organization a team change is about: the one named, or the caller's only one. Checked here
 * (as well as in Postgres) because adding someone may send an invite with the service role first.
 */
async function teamOrganization(db: SupabaseClient, userId: string, role: Role, requested: string | undefined) {
  const orgs = await teamOrganizations(db, userId, role)
  if (requested) {
    if (!orgs.some((o) => o.id === requested)) throw new ApiError(403, 'Only an owner of this organization manages its team')
    return requested
  }
  if (orgs.length === 1) return orgs[0].id
  if (!orgs.length) throw new ApiError(403, 'Only an owner of the organization manages its team')
  throw new ApiError(400, 'Choose the organization ("organizationId")')
}

/** The team as the caller may see it (super admin: everyone; others: their own organizations' members). */
app.get('/admin/staff', async (c) => {
  const { db, role, user } = await requireStaff(c)
  const [items, organizations] = await Promise.all([
    db.rpc('admin_staff_list').then((r) => must(r, 'team') as StaffRow[]),
    teamOrganizations(db, user.id, role),
  ])
  return c.json(keysToCamel({ items, can_edit: organizations.length > 0, can_add_main_admins: role === 'main_admin', organizations }))
})

/** Set someone's place: main admin (super admin only) or a role in an organization. */
async function placeStaff(db: SupabaseClient, id: string, role: Role | OrgRole, org: string | null, allProperties: boolean, hotelIds: string[], fullName: string | null, current?: StaffRow) {
  if (role === 'main_admin') {
    return must(await db.rpc('admin_set_staff', { p_admin: id, p_role: 'main_admin', p_full_name: fullName }), 'staff member') as StaffRow
  }
  let row = must(await db.rpc('admin_set_member', {
    p_user: id, p_org: org, p_role: role, p_all_properties: allProperties, p_hotels: hotelIds, p_full_name: fullName,
  }), 'staff member') as StaffRow
  // A main admin given an organization role becomes organization staff (the super admin only; Postgres checks).
  if (current?.role === 'main_admin') row = must(await db.rpc('admin_set_staff', { p_admin: id, p_role: 'hotel_admin' }), 'staff member') as StaffRow
  return row
}

/** Email a new person an invite to choose a password at /admin/accept-invite (service role: only it can create accounts). */
async function inviteStaff(email: string, fullName: string) {
  const res = await admin.auth.admin.inviteUserByEmail(email, { data: { full_name: fullName }, redirectTo: inviteRedirect() })
  if (res.error || !res.data.user) {
    const status = (res.error as { status?: number } | null)?.status
    throw new ApiError(status === 429 ? 429 : 502, `The invite email could not be sent: ${res.error?.message ?? 'no account was created'}`)
  }
  const userId = res.data.user.id
  // Mark the account as staff, so it never gets a guest profile and the guest login refuses it.
  await admin.auth.admin.updateUserById(userId, { app_metadata: { staff: true } })
  return { userId, invited: true }
}

/**
 * Shortlet plans include a number of team members (app.limit_team refuses one too many). Asked before an invite is sent, so
 * nobody gets an email for a place that doesn't exist. The admin client because an owner can't read plan limits themselves.
 */
const PLAN_TEAM: Record<string, number> = { basic: 0, business: 3, scale: 10 }
async function checkTeamPlace(org: string) {
  const o = must(await admin.from('organizations').select('plan, subscription').eq('id', org).single(), 'organization') as { plan: string | null; subscription: string }
  const limit = o.subscription === 'active' && o.plan ? PLAN_TEAM[o.plan] : undefined
  if (limit === undefined) return
  const team = await admin.from('memberships').select('user_id', { count: 'exact', head: true }).eq('organization_id', org)
  if (team.error) throw fromDb(team.error, 'team')
  if ((team.count ?? 0) <= limit) return
  throw new ApiError(409, limit === 0 ? 'The Basic plan is for you alone: move to the Business plan on Billing to add your team'
    : `The ${o.plan === 'scale' ? 'Scale' : 'Business'} plan includes ${limit} team members besides you: ${o.plan === 'scale' ? 'talk to us about Enterprise' : 'move to the Scale plan on Billing to add more'}`)
}

/**
 * Add someone to the team by email. An account that already exists (and isn't a guest) is given the
 * role straight away; a new email gets a Supabase invite to choose a password at /admin/accept-invite.
 */
app.post('/admin/staff', async (c) => {
  const { db, role: myRole, user } = await requireStaff(c)
  const body = await jsonBody(c)
  onlyFields(body, ['email', 'hotelIds', 'organizationId', ...Object.keys(STAFF_FIELDS)])
  const email = typeof body.email === 'string' ? body.email.trim().toLowerCase() : ''
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email) || email.length > 254) throw new ApiError(400, '"email" must be an email address')
  const fields = readFieldsFrom({ ...body, email: undefined, hotelIds: undefined, organizationId: undefined }, STAFF_FIELDS, ['role'])
  const role = fields.role as Role | OrgRole
  const hotelIds = hotelIdsOf(body.hotelIds) ?? []
  const allProperties = (fields.allProperties as boolean | undefined) ?? hotelIds.length === 0
  // Check the caller may do this before anything is sent: the invite below runs with the service role.
  let org: string | null = null
  if (role === 'main_admin') {
    if (myRole !== 'main_admin') throw new ApiError(403, 'Only the main admin can add main admins')
  } else {
    org = await teamOrganization(db, user.id, myRole, orgIdOf(body.organizationId))
  }
  // Looking an email up in auth and sending an invite need the service role: the caller can't do either as themselves.
  const found = must(await admin.rpc('staff_lookup_email', { p_email: email }), 'account') as { id: string; is_guest: boolean; is_staff: boolean } | null
  if (found?.is_guest) throw new ApiError(409, `${email} is a guest account: staff need their own work email`)
  if (found?.is_staff) {
    const visible = (must(await db.rpc('admin_staff_list'), 'team') as StaffRow[]).find((s) => s.id === found.id)
    const alreadyHere = role === 'main_admin' ? visible?.role === 'main_admin' : visible?.memberships.some((m) => m.organization_id === org)
    if (alreadyHere || role === 'main_admin') throw new ApiError(409, `${email} is already on the team: change their role or properties instead`)
  }
  if (org && myRole !== 'main_admin') await checkTeamPlace(org)
  const { userId, invited } = found ? { userId: found.id, invited: false } : await inviteStaff(email, (fields.fullName as string | undefined) ?? '')
  const row = await placeStaff(db, userId, role, org, allProperties, hotelIds, (fields.fullName as string | undefined) ?? null)
  return c.json(keysToCamel({ ...row, invited, invite_pending: invited || row.invite_pending }), 201)
})

app.patch('/admin/staff/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Staff id must be a UUID')
  const { db, role: myRole, user } = await requireStaff(c)
  const body = await jsonBody(c)
  onlyFields(body, ['hotelIds', 'organizationId', ...Object.keys(STAFF_FIELDS)])
  const hotelIds = hotelIdsOf(body.hotelIds)
  const fields = readFieldsFrom({ ...body, hotelIds: undefined, organizationId: undefined }, STAFF_FIELDS)
  const current = (must(await db.rpc('admin_staff_list'), 'team') as StaffRow[]).find((s) => s.id === id)
  if (!current) throw new ApiError(404, 'That person is not on the team')
  const wanted = (fields.role as Role | OrgRole | undefined)
  if (wanted === 'main_admin' || (!wanted && current.role === 'main_admin' && hotelIds === undefined && fields.allProperties === undefined)) {
    if (myRole !== 'main_admin') throw new ApiError(403, 'Only the main admin can change main admins')
    return c.json(keysToCamel(await placeStaff(db, id, 'main_admin', null, true, [], (fields.fullName as string | undefined) ?? null)))
  }
  const requested = orgIdOf(body.organizationId) ?? (current.memberships.length === 1 ? current.memberships[0].organization_id : undefined)
  const org = await teamOrganization(db, user.id, myRole, requested)
  const mine = current.memberships.find((m) => m.organization_id === org)
  const role = (wanted ?? mine?.role) as OrgRole | undefined
  if (!role || !ORG_ROLES.includes(role)) throw new ApiError(400, 'Choose their role: owner, manager, front desk or website manager')
  const nextHotels = hotelIds ?? mine?.hotel_ids ?? []
  const allProperties = (fields.allProperties as boolean | undefined) ?? (hotelIds !== undefined ? hotelIds.length === 0 : mine?.all_properties ?? true)
  return c.json(keysToCamel(await placeStaff(db, id, role, org, allProperties, nextHotels, (fields.fullName as string | undefined) ?? null, current)))
})

/** Remove someone from an organization (?organizationId=…, or their only one), or a main admin from the team. */
app.delete('/admin/staff/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Staff id must be a UUID')
  const { db, role: myRole, user } = await requireStaff(c)
  const current = (must(await db.rpc('admin_staff_list'), 'team') as StaffRow[]).find((s) => s.id === id)
  if (!current) throw new ApiError(404, 'That person is not on the team')
  const requested = orgIdOf(c.req.query('organizationId'))
  if (current.role === 'main_admin' && !requested) {
    if (myRole !== 'main_admin') throw new ApiError(403, 'Only the main admin can remove main admins')
    must(await db.rpc('admin_remove_staff', { p_admin: id }), 'staff member')
    return c.body(null, 204)
  }
  const org = await teamOrganization(db, user.id, myRole,
    requested ?? (current.memberships.length === 1 ? current.memberships[0].organization_id : undefined))
  must(await db.rpc('admin_remove_member', { p_user: id, p_org: org }), 'staff member')
  return c.body(null, 204)
})

/** Send the invite again to someone who hasn't signed in yet (their organization's owner, or the super admin). */
app.post('/admin/staff/:id/invite', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Staff id must be a UUID')
  const { db, role: myRole, user } = await requireStaff(c)
  const who = (must(await db.rpc('admin_staff_list'), 'team') as StaffRow[]).find((x) => x.id === id)
  if (!who) throw new ApiError(404, 'That person is not on the team')
  const mine = new Set((await teamOrganizations(db, user.id, myRole)).map((o) => o.id))
  if (myRole !== 'main_admin' && !who.memberships.some((m) => mine.has(m.organization_id))) {
    throw new ApiError(403, "Only an owner of their organization can resend this person's invite")
  }
  if (!who.invite_pending) throw new ApiError(409, `${who.email} has already signed in: they can reset their password from the staff login`)
  // Sending an auth invite needs the service role (the caller can't as themselves).
  const res = await admin.auth.admin.inviteUserByEmail(who.email, { redirectTo: inviteRedirect() })
  if (res.error) throw new ApiError(502, `The invite email could not be sent: ${res.error.message}`)
  return c.json({ sent: true, email: who.email })
})

function dateRange(c: Context, maxDays = 366) {
  const from = c.req.query('from') ?? isoPlusDays(todayISO(), -29)
  const to = c.req.query('to') ?? todayISO()
  for (const [k, v] of [['from', from], ['to', to]]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
  }
  if (to < from) throw new ApiError(400, '"to" can\'t be before "from"')
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > maxDays * 86_400_000) throw new ApiError(400, 'Ask for at most a year at a time')
  return { from, to }
}
function hotelQuery(c: Context) {
  const h = c.req.query('hotelId')
  if (h && !UUID.test(h)) throw new ApiError(400, '"hotelId" must be a UUID')
  return h || null
}

/** Booked value by confirmation date, collected, refunded and still to collect, per currency, hotel and day. */
app.get('/admin/earnings', async (c) => {
  const { from, to } = dateRange(c)
  const hotelId = hotelQuery(c)
  const { db } = await requireStaff(c)
  const res = await db.rpc('admin_earnings', { p_from: from, p_to: to, p_hotel: hotelId })
  return c.json(keysToCamel(must(res, 'earnings') as Row))
})

/** Every unit the caller manages with what fills its nights: stays, blocked nights and bookings from other sites. ?from=&days= */
app.get('/admin/units/board', async (c) => {
  const from = c.req.query('from') ?? todayISO()
  if (!ISO_DATE.test(from) || Number.isNaN(Date.parse(from))) throw new ApiError(400, '"from" must be a date like 2027-01-31')
  const days = intParam(c, 'days', 14, 1, 62)
  const { db } = await requireStaff(c)
  return c.json({ items: keysToCamel(must(await db.rpc('admin_unit_board', { p_from: from, p_days: days }), 'units')) })
})
/** Nights sold and earned per unit in a period (owners and managers, on plans with analytics). */
app.get('/admin/units/performance', async (c) => {
  const { from, to } = dateRange(c)
  const { db } = await requireStaff(c)
  return c.json({ items: keysToCamel(must(await db.rpc('admin_unit_performance', { p_from: from, p_to: to }), 'units')) })
})

/** The ledger (payments and refunds) of the hotels the caller manages, newest first, with totals. */
app.get('/admin/transactions', async (c) => {
  const { from, to } = dateRange(c)
  const hotelId = hotelQuery(c)
  const kind = c.req.query('kind')
  if (kind && kind !== 'payment' && kind !== 'refund') throw new ApiError(400, '"kind" must be payment or refund')
  const provider = c.req.query('provider')
  if (provider && !['paystack', 'simulated', 'desk'].includes(provider)) throw new ApiError(400, '"provider" must be paystack, simulated or desk')
  const page = intParam(c, 'page', 1, 1, 10_000)
  const pageSize = intParam(c, 'pageSize', 25, 1, 100)
  const { db } = await requireStaff(c)
  const base = (select: string, opts?: { count: 'exact' }) => {
    let q = db.from('payment_transactions').select(select, opts)
      .gte('created_at', `${from}T00:00:00Z`).lt('created_at', `${isoPlusDays(to, 1)}T00:00:00Z`)
    if (hotelId) q = q.eq('hotel_id', hotelId)
    if (kind) q = q.eq('kind', kind)
    if (provider) q = q.eq('provider', provider)
    return q
  }
  const [rows, all] = await Promise.all([
    base(`${LEDGER_SELECT}, booking_reference, hotel_id, hotel:hotels(name)`, { count: 'exact' })
      .order('created_at', { ascending: false }).range((page - 1) * pageSize, page * pageSize - 1),
    base('kind, amount, currency'),
  ])
  const items = must(rows, 'transactions') as unknown as (Row & { booking_reference: string; recorded_by: string | null })[]
  const sums = new Map<string, { currency: string; payments: number; refunds: number; count: number }>()
  for (const t of must(all, 'transactions') as unknown as { kind: string; amount: number; currency: string }[]) {
    const s = sums.get(t.currency) ?? { currency: t.currency, payments: 0, refunds: 0, count: 0 }
    if (t.kind === 'payment') s.payments += Number(t.amount)
    else s.refunds += -Number(t.amount)
    s.count++
    sums.set(t.currency, s)
  }
  const refs = [...new Set(items.map((t) => t.booking_reference))]
  const guests = refs.length
    ? must(await db.from('bookings').select('reference, guest_name, guest_email').in('reference', refs), 'bookings') as { reference: string; guest_name: string | null; guest_email: string | null }[]
    : []
  const team = items.some((t) => t.recorded_by) ? must(await db.rpc('admin_staff_list'), 'team') as StaffRow[] : []
  const round = (n: number) => Math.round(n * 100) / 100
  return c.json(keysToCamel({
    items: items.map((t) => {
      const g = guests.find((x) => x.reference === t.booking_reference)
      const who = team.find((x) => x.id === t.recorded_by)
      return { ...t, guest_name: g?.guest_name ?? null, recorded_by_name: who ? who.full_name || who.email : null }
    }),
    total: (rows as { count: number | null }).count ?? items.length, page, page_size: pageSize,
    totals: [...sums.values()].map((s) => ({ ...s, payments: round(s.payments), refunds: round(s.refunds), net: round(s.payments - s.refunds) })),
  }))
})

// Blocks and the per-room calendar ----------------------------------------------------------------

/** Each night of [from, to) for one room: free, booked, held, blocked or closed for maintenance. */
app.get('/admin/rooms/:id/calendar', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room id must be a UUID')
  const from = c.req.query('from') ?? todayISO()
  const to = c.req.query('to') ?? isoPlusDays(from, 60)
  for (const [k, v] of [['from', from], ['to', to]]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(`${v}T00:00:00Z`))) throw new ApiError(400, `"${k}" must be a date like 2027-01-31`)
  }
  if (to <= from) throw new ApiError(400, '"to" must be after "from"')
  if (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) > 366 * 86_400_000) throw new ApiError(400, 'Ask for at most a year of nights at a time')
  const { db } = await requireStaff(c)
  const room = must(await db.from('rooms').select('id, status, reopens_on, is_active').eq('id', id).maybeSingle(), 'room') as
    { status: string; reopens_on: string | null; is_active: boolean } | null
  if (!room) throw new ApiError(404, 'Room not found (or it belongs to a property you do not manage)')
  const [bookings, blocks, outside] = await Promise.all([
    db.from('bookings').select('id, reference, check_in, check_out, status_id, hold_expires_at, guest_name')
      .eq('room_id', id).in('status_id', [1, 2, 3]).lt('check_in', to).gt('check_out', from),
    db.from('room_blocks').select('id, starts_on, ends_on, reason, created_at').eq('room_id', id).order('starts_on'),
    db.from('calendar_events').select('starts_on, ends_on, feed:calendar_feeds(name)').eq('room_id', id).lt('starts_on', to).gt('ends_on', from),
  ])
  const now = Date.now()
  const live = (must(bookings, 'bookings') as { id: string; reference: string; check_in: string; check_out: string; status_id: number; hold_expires_at: string | null; guest_name: string | null }[])
    .filter((b) => b.status_id !== 1 || !b.hold_expires_at || Date.parse(b.hold_expires_at) > now)
  const blockRows = must(blocks, 'room blocks') as { id: string; starts_on: string; ends_on: string; reason: string }[]
  const outsideRows = must(outside, 'dates booked elsewhere') as unknown as { starts_on: string; ends_on: string; feed: { name: string } | null }[]
  const nights: Row[] = []
  for (let d = from; d < to; d = isoPlusDays(d, 1)) {
    const o = outsideRows.find((x) => x.starts_on <= d && d < x.ends_on)
    const b = live.find((x) => x.check_in <= d && d < x.check_out)
    const k = blockRows.find((x) => x.starts_on <= d && d < x.ends_on)
    const closed = room.status === 'maintenance' && (!room.reopens_on || d < room.reopens_on)
    nights.push(b ? { date: d, state: b.status_id === 1 ? 'held' : 'booked', reference: b.reference, booking_id: b.id, guest_name: b.guest_name }
      : k ? { date: d, state: 'blocked', block_id: k.id, reason: k.reason }
      : o ? { date: d, state: 'external', reason: o.feed?.name ?? '' }
      : closed ? { date: d, state: 'maintenance' }
      : { date: d, state: room.is_active ? 'free' : 'off' })
  }
  return c.json(keysToCamel({ from, to, nights, blocks: blockRows.filter((x) => x.ends_on > todayISO()) }))
})

app.post('/admin/rooms/:id/blocks', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await readFields(c, {
    startsOn: { kind: 'date' }, endsOn: { kind: 'date' }, reason: { kind: 'text', max: 200 },
  }, ['startsOn', 'endsOn'])
  if ((body.endsOn as string) <= (body.startsOn as string)) throw new ApiError(400, 'The block must end after it starts')
  if ((body.endsOn as string) <= todayISO()) throw new ApiError(400, 'The block is already over: pick nights from today on')
  const room = must(await db.from('rooms').select('id, hotel_id').eq('id', id).maybeSingle(), 'room') as { hotel_id: string } | null
  if (!room) throw new ApiError(404, 'Room not found (or it belongs to a property you do not manage)')
  const res = await db.from('room_blocks').insert({ hotel_id: room.hotel_id, room_id: id, starts_on: body.startsOn, ends_on: body.endsOn, reason: body.reason ?? '' })
    .select('id, starts_on, ends_on, reason, created_at').single()
  if (res.error?.code === '23P01') throw new ApiError(409, 'Those nights overlap another block on this room')
  if (res.error?.code === 'RVR02') throw new ApiError(409, res.error.message)
  return c.json(keysToCamel(must(res, 'room block') as Row), 201)
})

app.delete('/admin/room-blocks/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Block id must be a UUID')
  const { db } = await requireEditor(c)
  const gone = must(await db.from('room_blocks').delete().eq('id', id).select('id'), 'room block') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Block not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel({ removed: id }))
})

// Calendar sync (iCal) ---------------------------------------------------------------------------
// In: staff paste a room's .ics link from Airbnb, Booking.com…; the scheduled jobs read it and Postgres swaps the
// dates (apply_calendar_import). Out: /calendar/<token>.ics gives the nights sold or blocked here, dates only.

const CALENDAR_MAX_BYTES = 2_000_000
const CALENDAR_MAX_EVENTS = 2000

/** Why a calendar can't be used, in words staff can act on. */
export class CalendarError extends Error {}
export interface CalendarDates { starts_on: string; ends_on: string; kind: 'reserved' | 'closed' }

/**
 * The dates in an .ics file. Names and descriptions are dropped: only whether the site calls it a reservation or
 * just closed. Anything unclear blocks more rather than less, and a cut-off file is an error, never "no bookings".
 */
export function parseCalendar(text: string, today = todayISO()): CalendarDates[] {
  const lines = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n').map((l) => l.trimEnd()).filter(Boolean)
  if (lines[0]?.toUpperCase() !== 'BEGIN:VCALENDAR') throw new CalendarError("That link isn't a calendar: copy the one ending in .ics from the site's calendar export")
  if (lines[lines.length - 1]!.toUpperCase() !== 'END:VCALENDAR') throw new CalendarError('The calendar came through incomplete')
  const day = (v: string) => {
    const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})\d{4}Z?)?$/.exec(v.trim())
    const iso = m && `${m[1]}-${m[2]}-${m[3]}`
    if (!m || !iso || Number.isNaN(Date.parse(`${iso}T00:00:00Z`)) || new Date(`${iso}T00:00:00Z`).toISOString().slice(0, 10) !== iso) {
      throw new CalendarError('The calendar has a date that makes no sense')
    }
    return { iso, hour: m[4] === undefined ? null : Number(m[4]) }
  }
  const out: CalendarDates[] = []
  const horizon = isoPlusDays(today, 730)
  let ev: Record<string, string> | null = null
  let nested = 0 // a VALARM inside an event has its own properties
  for (const line of lines) {
    const colon = /^([^:"]|"[^"]*")*:/.exec(line)?.[0].length
    if (!colon) continue
    const name = line.slice(0, colon - 1).split(';')[0]!.toUpperCase()
    const value = line.slice(colon)
    if (name === 'BEGIN') {
      if (ev) nested++
      else if (value.toUpperCase() === 'VEVENT') ev = {}
      continue
    }
    if (name !== 'END') { if (ev && !nested) ev[name] ??= value; continue }
    if (nested) { nested--; continue }
    if (!ev) continue
    const e: Record<string, string> = ev
    ev = null
    if (e.STATUS?.toUpperCase() === 'CANCELLED' || e.TRANSP?.toUpperCase() === 'TRANSPARENT') continue
    if (e.RRULE || e.RDATE) throw new CalendarError("The calendar has repeating events, which can't be read: use a calendar with single bookings")
    if (!e.DTSTART) throw new CalendarError('The calendar has an event without a start date')
    const start = day(e.DTSTART)
    let end = isoPlusDays(start.iso, 1)
    const days = /^P(?:(\d{1,3})W)?(?:(\d{1,4})D)?/.exec(e.DURATION ?? '')
    if (e.DTEND) {
      const d = day(e.DTEND)
      // A timed event ending in the evening takes that night too (late evening UTC is already the next day in Lagos).
      end = d.hour !== null && d.hour >= 18 ? isoPlusDays(d.iso, 1) : d.iso
    } else if (days) end = isoPlusDays(start.iso, Number(days[1] ?? 0) * 7 + Number(days[2] ?? 0))
    if (end <= start.iso) end = isoPlusDays(start.iso, 1)
    if (end <= today || start.iso >= horizon) continue
    const closed = /not available|unavailable|closed|blocked/i.test(e.SUMMARY ?? '')
    out.push({ starts_on: start.iso, ends_on: end > horizon ? horizon : end, kind: closed ? 'closed' : 'reserved' })
    if (out.length > CALENDAR_MAX_EVENTS) throw new CalendarError('The calendar has too many events to be one room')
  }
  return out
}

const PRIVATE_IP = /^(0|10|127)\.|^169\.254\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.168\.|^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.|^::1?$|^f[cde]|^::ffff:/i

/** The address to read: https on a public site by name. Never an IP, a port, a login or a private network. */
export function calendarUrl(raw: string): URL {
  let url: URL
  try { url = new URL(raw.trim().replace(/^webcals?:\/\//i, 'https://')) } catch { throw new CalendarError('That is not a link: paste the whole address, starting with https://') }
  if (url.protocol !== 'https:') throw new CalendarError('The calendar link must start with https://')
  const host = url.hostname.toLowerCase()
  if (url.username || url.password || url.port || !/^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$/.test(host)
    || /\.(local|localhost|internal|intranet|lan|home|corp|test|invalid|arpa)$/.test(host)) {
    throw new CalendarError("That address can't be read: use the calendar link from the booking site")
  }
  if (host === new URL(SUPABASE_URL).hostname || url.pathname.includes('/functions/v1/server/')) {
    throw new CalendarError("That is this room's own Roomsville link: paste it on the other site, and that site's link here")
  }
  url.hash = ''
  return url
}

/** Does the name lead to a private network? Where the runtime has no DNS lookup, the address rules above stand alone. */
async function leadsInside(host: string): Promise<boolean> {
  const look = async (type: 'A' | 'AAAA') => { try { return await Deno.resolveDns(host, type) } catch { return [] } }
  return (await Promise.all([look('A'), look('AAAA')])).flat().some((ip) => PRIVATE_IP.test(ip))
}

/** Read a calendar link. Redirects are followed by hand so each address gets the same checks. */
export async function readCalendar(raw: string): Promise<CalendarDates[]> {
  const signal = AbortSignal.timeout(10_000)
  try {
    let url = calendarUrl(raw)
    for (let hop = 0; hop < 4; hop++) {
      if (await leadsInside(url.hostname)) throw new CalendarError("That address can't be read: use the calendar link from the booking site")
      const res = await fetch(url, { redirect: 'manual', signal, headers: { Accept: 'text/calendar, text/plain;q=0.8, */*;q=0.5', 'User-Agent': 'Roomsville-Calendar/1.0' } })
      if (res.status >= 300 && res.status < 400) {
        const to = res.headers.get('location')
        await res.body?.cancel()
        if (!to) break
        url = calendarUrl(new URL(to, url).href)
        continue
      }
      if (!res.ok) {
        await res.body?.cancel()
        throw new CalendarError([400, 401, 403, 404, 410].includes(res.status)
          ? `The other site no longer accepts this link (${res.status}): copy a new one from it`
          : `The other site answered with an error (${res.status})`)
      }
      const chunks: Uint8Array[] = []
      let size = 0
      for await (const chunk of res.body ?? []) {
        size += chunk.length
        if (size > CALENDAR_MAX_BYTES) throw new CalendarError('The calendar is too big to be one room')
        chunks.push(chunk)
      }
      return parseCalendar(await new Blob(chunks as BlobPart[]).text())
    }
    throw new CalendarError('The calendar link keeps redirecting')
  } catch (e) {
    if (e instanceof CalendarError) throw e
    throw new CalendarError(signal.aborted ? 'The other site took too long to answer' : "The other site couldn't be reached")
  }
}

interface CalendarImport { events: number | null; clashes: number }
/** Save what a read found, or why it failed. Service role: only the server writes imported dates. */
async function importCalendar(id: string, read: Promise<CalendarDates[]>): Promise<string | null> {
  let events: CalendarDates[] | null = null
  let error: string | null = null
  try { events = await read } catch (e) {
    if (!(e instanceof CalendarError)) throw e
    error = e.message
  }
  must(await admin.rpc('apply_calendar_import', { p_feed: id, p_events: events, p_error: error }), 'calendar') as unknown as CalendarImport | null
  return error
}

/** Read every feed whose turn it is, eight at a time. Service role: the job acts for no one. */
async function syncCalendars(limit = 40) {
  const feeds = must(await admin.rpc('claim_calendar_feeds', { p_limit: limit }), 'calendars') as unknown as { id: string; url: string }[]
  let failed = 0
  const queue = [...feeds]
  await Promise.all(Array.from({ length: Math.min(8, queue.length) }, async () => {
    for (let f = queue.shift(); f; f = queue.shift()) {
      // One feed's trouble (even a database error) must not stop the rest.
      const error = await importCalendar(f.id, readCalendar(f.url)).catch((e) => { console.error('Calendar import failed', e); return 'failed' })
      if (error) failed++
    }
  }))
  return { read: feeds.length, failed }
}

const CALENDAR_SITES: [RegExp, string][] = [
  [/(^|\.)airbnb\./, 'Airbnb'], [/(^|\.)booking\.com$/, 'Booking.com'], [/(^|\.)(vrbo|homeaway)\./, 'Vrbo'], [/(^|\.)expedia\./, 'Expedia'],
  [/(^|\.)agoda\./, 'Agoda'], [/(^|\.)tripadvisor\./, 'Tripadvisor'], [/(^|\.)google\.com$/, 'Google Calendar'],
]
export const calendarSiteName = (host: string) => CALENDAR_SITES.find(([re]) => re.test(host))?.[1] ?? host.replace(/^www\./, '').slice(0, 40)

async function calendarSync(db: SupabaseClient, roomId: string) {
  return keysToCamel(must(await db.rpc('room_calendar_sync', { p_room: roomId }), 'room') as Json)
}
function roomParam(c: Context) {
  const id = c.req.param('id') ?? ''
  if (!UUID.test(id)) throw new ApiError(400, 'Id must be a UUID')
  return id
}

app.get('/admin/rooms/:id/calendar-sync', async (c) => {
  const id = roomParam(c)
  const { db } = await requireStaff(c)
  return c.json(await calendarSync(db, id))
})

/** The room's own link for other sites: { renew: true } replaces it, and the old one stops working. */
app.post('/admin/rooms/:id/calendar-link', async (c) => {
  const id = roomParam(c)
  const { db } = await requireEditor(c)
  const body = await jsonBody(c)
  onlyFields(body, ['renew'])
  if (body.renew !== undefined && typeof body.renew !== 'boolean') throw new ApiError(400, '"renew" must be true or false')
  must(await db.rpc('room_calendar_link', { p_room: id, p_renew: body.renew === true }), 'room')
  return c.json(await calendarSync(db, id), 201)
})

app.post('/admin/rooms/:id/calendar-feeds', async (c) => {
  const id = roomParam(c)
  const { db, user, role } = await requireEditor(c)
  const body = await readFields(c, { url: { kind: 'text', max: 2000, min: 1 }, name: { kind: 'text', max: 40, nullable: true } }, ['url'])
  const room = must(await db.from('rooms').select('hotel_id').eq('id', id).maybeSingle(), 'room') as { hotel_id: string } | null
  if (!room) throw new ApiError(404, 'Room not found (or it belongs to a property you do not manage)')
  // Before reading anything: only someone who may add it gets the server to open a link.
  await requireManagedHotel(db, user.id, role, room.hotel_id, { edit: true })
  let url: URL, events: CalendarDates[]
  try {
    url = calendarUrl(body.url as string)
    events = await readCalendar(url.href)
  } catch (e) {
    if (e instanceof CalendarError) throw new ApiError(422, e.message)
    throw e
  }
  // As the caller (RLS). The link can't be selected back, so ask for the id only.
  const res = await db.from('calendar_feeds').insert({ hotel_id: room.hotel_id, room_id: id, name: body.name || calendarSiteName(url.hostname), url: url.href })
    .select('id').single()
  if (res.error?.code === '23505') throw new ApiError(409, 'This room already follows that calendar')
  await importCalendar((must(res, 'calendar') as { id: string }).id, Promise.resolve(events))
  return c.json(await calendarSync(db, id), 201)
})

/** Read one feed now instead of waiting for the next run (at most once a minute). */
app.post('/admin/calendar-feeds/:id/sync', async (c) => {
  const id = roomParam(c)
  const { db } = await requireEditor(c)
  const feed = must(await db.from('calendar_feeds').select('room_id, hotel_id').eq('id', id).maybeSingle(), 'calendar') as { room_id: string } | null
  if (!feed) throw new ApiError(404, 'Calendar not found (it may have been removed)')
  const due = must(await admin.rpc('claim_calendar_feeds', { p_limit: 1, p_feed: id }), 'calendar') as unknown as { id: string; url: string }[]
  if (!due.length) throw new ApiError(429, 'This calendar was read less than a minute ago: try again shortly')
  await importCalendar(id, readCalendar(due[0]!.url))
  return c.json(await calendarSync(db, feed.room_id))
})

app.delete('/admin/calendar-feeds/:id', async (c) => {
  const id = roomParam(c)
  const { db } = await requireEditor(c)
  const gone = must(await db.from('calendar_feeds').delete().eq('id', id).select('id'), 'calendar') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Calendar not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel({ removed: id }))
})

export interface CalendarExport { hotel: string; room: string; events: { id: string; kind: 'reserved' | 'closed'; starts_on: string; ends_on: string }[] }
/** The .ics file other sites read: CRLF lines, at most 75 bytes each, dates only. */
export function renderCalendar(x: CalendarExport, now = new Date()): string {
  const text = (s: string) => s.replace(/[\\;,]/g, '\\$&').replace(/[\r\n]+/g, ' ')
  const date = (iso: string) => iso.replaceAll('-', '')
  const stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, '')
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Roomsville//Calendar sync//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${text(`${x.hotel} – room ${x.room}`)}`,
    ...x.events.flatMap((e) => ['BEGIN:VEVENT', `UID:${e.id}@roomsville.com`, `DTSTAMP:${stamp}`, `DTSTART;VALUE=DATE:${date(e.starts_on)}`,
      `DTEND;VALUE=DATE:${date(e.ends_on)}`, `SUMMARY:${e.kind === 'reserved' ? 'Reserved' : 'Not available'}`, 'END:VEVENT']),
    'END:VCALENDAR']
  const bytes = new TextEncoder()
  const fold = (line: string) => {
    let out = '', width = 0
    for (const ch of line) {
      const w = bytes.encode(ch).length
      if (width + w > 74) { out += '\r\n '; width = 1 }
      out += ch
      width += w
    }
    return out
  }
  return lines.map(fold).join('\r\n') + '\r\n'
}

/**
 * What Airbnb, Booking.com… read. No session: the token in the address is the key, as calendar sites need, and it
 * opens dates only (no guest, price or reference). Service role: the caller has no account.
 */
app.get('/calendar/:file', async (c) => {
  const token = /^([0-9a-f]{64})(?:\.ics)?$/.exec(c.req.param('file'))?.[1]
  const data = token ? must(await admin.rpc('room_calendar_export', { p_token: token }), 'calendar') as unknown as CalendarExport | null : null
  if (!data) throw new ApiError(404, 'This calendar link is not valid any more: copy the current one from the room in Roomsville')
  return c.body(renderCalendar(data), 200, {
    'Content-Type': 'text/calendar; charset=utf-8', 'Content-Disposition': 'inline; filename="roomsville.ics"', 'Cache-Control': 'no-store',
  })
})

// Guests ----------------------------------------------------------------------------------------

/** Staff correct a registered guest's name, phone and address (never the email: it is their login). */
app.patch('/admin/guests/:id', async (c) => {
  const id = c.req.param('id')
  if (id.startsWith('contact:')) throw new ApiError(400, 'This guest booked without an account: their details live on each booking')
  if (!UUID.test(id)) throw new ApiError(400, 'Guest id must be a UUID')
  const { db } = await requireStaff(c)
  const body = await readFields(c, {
    fullName: { kind: 'text', max: 120, min: 1 }, phone: { kind: 'text', max: 40, nullable: true },
    addressLine: { kind: 'text', max: 200, nullable: true }, city: { kind: 'text', max: 100, nullable: true },
    state: { kind: 'text', max: 100, nullable: true }, postalCode: { kind: 'text', max: 20, nullable: true },
    country: { kind: 'text', max: 100, nullable: true },
  })
  const res = must(await db.rpc('admin_update_guest', { p_user: id, p_patch: keysToSnake(body) }), 'guest') as Row
  return c.json(keysToCamel({ ...res, registered: true }))
})

// --- notifications (Stage 13) -------------------------------------------------------
// Rows are written only by database triggers (and the hold sweep). Each person reads, marks read and
// clears their own (RLS), as guest or staff, through their own token. New ones arrive live through
// Supabase Realtime; these endpoints are the inbox and the fallback.

export const NOTIFICATION_KINDS = ['booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired',
  'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden', 'enquiry_received',
  'property_submitted', 'calendar_clash', 'calendar_failed'] as const
export const STAFF_NOTIFICATION_KINDS = ['booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired',
  'refund_processed', 'refund_failed', 'review_pending', 'enquiry_received', 'calendar_clash', 'calendar_failed'] as const
type StaffKind = typeof STAFF_NOTIFICATION_KINDS[number]

const NOTIFICATION_SELECT = 'id, recipient, kind, hotel_id, booking_reference, title, body, link, source, metadata, read_at, created_at'

async function unreadCount(db: SupabaseClient, userId: string) {
  const res = await db.from('notifications').select('id', { count: 'exact', head: true }).eq('user_id', userId).is('read_at', null)
  if (res.error) throw fromDb(res.error, 'notifications')
  return res.count ?? 0
}

/** The caller's inbox, newest first: ?limit=1..100 (default 30), ?unread=true for unread only. */
app.get('/notifications', async (c) => {
  const { token, user } = await requireUser(c)
  const db = clientFor(token)
  const limit = intParam(c, 'limit', 30, 1, 100)
  const unread = c.req.query('unread')
  if (unread !== undefined && unread !== 'true' && unread !== 'false') throw new ApiError(400, '"unread" must be true or false')
  let q = db.from('notifications').select(NOTIFICATION_SELECT).eq('user_id', user.id).order('created_at', { ascending: false }).limit(limit)
  if (unread === 'true') q = q.is('read_at', null)
  const [rows, count] = await Promise.all([q, unreadCount(db, user.id)])
  later(sweepExpiredHolds())
  return c.json(keysToCamel({ items: must(rows, 'notifications'), unread_count: count }))
})

/** Mark read: { ids: [...] } (up to 100), or {} for all of them. */
app.post('/notifications/read', async (c) => {
  const { token, user } = await requireUser(c)
  const body = await jsonBody(c)
  onlyFields(body, ['ids'])
  let ids: string[] | null = null
  if (body.ids !== undefined) {
    if (!Array.isArray(body.ids) || body.ids.length > 100 || !body.ids.every((x) => typeof x === 'string' && UUID.test(x))) {
      throw new ApiError(400, '"ids" must be a list of up to 100 notification ids')
    }
    ids = body.ids as string[]
  }
  const db = clientFor(token)
  let q = db.from('notifications').update({ read_at: new Date().toISOString() }).eq('user_id', user.id).is('read_at', null)
  if (ids) q = q.in('id', ids)
  const done = must(await q.select('id'), 'notifications') as { id: string }[]
  return c.json(keysToCamel({ updated: done.length, unread_count: await unreadCount(db, user.id) }))
})

app.delete('/notifications/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Notification id must be a UUID')
  const { token, user } = await requireUser(c)
  const db = clientFor(token)
  const gone = must(await db.from('notifications').delete().eq('id', id).select('id'), 'notification') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Notification not found (it may already have been cleared)')
  return c.json(keysToCamel({ removed: id, unread_count: await unreadCount(db, user.id) }))
})

interface StaffRow { id: string; email: string; full_name: string; role: Role; hotels: { hotel: { id: string; name: string } | null }[] }

async function staffSettings(db: SupabaseClient, onlyId?: string) {
  let q = db.from('admins').select('id, email, full_name, role, hotels:admin_hotels(hotel:hotels(id, name))').order('role').order('full_name')
  if (onlyId) q = q.eq('id', onlyId)
  const [staff, settings] = await Promise.all([q, db.from('staff_notification_settings').select('admin_id, kind, enabled')])
  const rows = must(settings, 'notification settings') as { admin_id: string; kind: StaffKind; enabled: boolean }[]
  return (must(staff, 'staff') as unknown as StaffRow[]).map((a) => ({
    ...keysToCamel({ id: a.id, email: a.email, full_name: a.full_name, role: a.role,
      hotels: a.role === 'main_admin' ? null : a.hotels.flatMap((h) => (h.hotel ? [h.hotel] : [])) }) as Record<string, unknown>,
    // keyed by event name (not camelCased: these are values elsewhere); no row = on
    events: Object.fromEntries(STAFF_NOTIFICATION_KINDS.map((k) => [k, rows.find((r) => r.admin_id === a.id && r.kind === k)?.enabled ?? true])),
  }))
}

/** Which events notify which staff. The main admin sees everyone; a hotel admin sees their own row. */
app.get('/admin/notification-settings', async (c) => {
  const { db, role, user } = await requireStaff(c)
  const staff = await staffSettings(db, role === 'main_admin' ? undefined : user.id)
  return c.json({ kinds: STAFF_NOTIFICATION_KINDS, canEdit: role === 'main_admin', staff })
})

/** Switch one event on or off for one staff member: { adminId, kind, enabled }. Main admin only. */
app.put('/admin/notification-settings', async (c) => {
  const { db, user } = await requireMainAdmin(c, 'change who gets notified')
  const body = await jsonBody(c)
  onlyFields(body, ['adminId', 'kind', 'enabled'])
  if (typeof body.adminId !== 'string' || !UUID.test(body.adminId)) throw new ApiError(400, '"adminId" must be a staff member\'s id')
  if (!STAFF_NOTIFICATION_KINDS.includes(body.kind as StaffKind)) {
    throw new ApiError(400, `"kind" must be one of: ${STAFF_NOTIFICATION_KINDS.join(', ')}`)
  }
  if (typeof body.enabled !== 'boolean') throw new ApiError(400, '"enabled" must be true or false')
  const target = must(await db.from('admins').select('id').eq('id', body.adminId).maybeSingle(), 'staff member')
  if (!target) throw new ApiError(404, 'Staff member not found')
  must(await db.from('staff_notification_settings').upsert(
    { admin_id: body.adminId, kind: body.kind, enabled: body.enabled, updated_by: user.id }, { onConflict: 'admin_id,kind' },
  ), 'notification settings')
  const [row] = await staffSettings(db, body.adminId)
  return c.json(row)
})

// --- reviews ----------------------------------------------------------------------

const ADMIN_REVIEW_SELECT = 'id, rating, title, body, status, moderation_note, moderated_at, created_at, updated_at, ' +
  'hotel:hotels(id, slug, name, star_rating), room_type:room_types(id, name), booking:bookings(reference, guest_name, check_in, check_out), moderator:admins(full_name)'

/** Reviews of the hotels this staff member manages (RLS): ?status=pending|approved|hidden|all&hotelId=… */
app.get('/admin/reviews', async (c) => {
  const { db } = await requireStaff(c)
  const status = c.req.query('status') ?? 'pending'
  if (status !== 'all' && !REVIEW_STATUSES.includes(status as ReviewStatus)) {
    throw new ApiError(400, `"status" must be one of: ${REVIEW_STATUSES.join(', ')}, all`)
  }
  const hotelId = c.req.query('hotelId')
  if (hotelId && !UUID.test(hotelId)) throw new ApiError(400, 'hotelId must be a UUID')
  const roomTypeId = c.req.query('roomTypeId')
  if (roomTypeId && !UUID.test(roomTypeId)) throw new ApiError(400, 'roomTypeId must be a UUID')
  let q = db.from('reviews').select(ADMIN_REVIEW_SELECT).order('created_at', { ascending: false }).limit(200)
  if (status !== 'all') q = q.eq('status', status)
  if (hotelId) q = q.eq('hotel_id', hotelId)
  if (roomTypeId) q = q.eq('room_type_id', roomTypeId)
  let counts = db.from('reviews').select('status, rating, room_type_id, room_type:room_types(id, name, hotel_id)').limit(5000)
  if (hotelId) counts = counts.eq('hotel_id', hotelId)
  // Every room type of these hotels (RLS: staff see their own), so rooms without reviews show too (as new).
  let types = db.from('room_types').select('id, name, hotel_id').order('name').limit(1000)
  if (hotelId) types = types.eq('hotel_id', hotelId)
  const [rows, all, typeRows] = await Promise.all([q, counts, types])
  const tally = { pending: 0, approved: 0, hidden: 0 }
  // Star average per room type, from approved reviews (what guests see), for the room filter.
  const rooms = new Map<string, { id: string; name: string; hotel_id: string; sum: number; count: number; pending: number }>()
  for (const rt of must(typeRows, 'room types') as { id: string; name: string; hotel_id: string }[]) rooms.set(rt.id, { ...rt, sum: 0, count: 0, pending: 0 })
  for (const r of must(all, 'reviews') as unknown as { status: ReviewStatus; rating: number; room_type: { id: string; name: string; hotel_id: string } | null }[]) {
    if (!roomTypeId || r.room_type?.id === roomTypeId) tally[r.status]++
    if (!r.room_type) continue
    const s = rooms.get(r.room_type.id) ?? { ...r.room_type, sum: 0, count: 0, pending: 0 }
    if (r.status === 'approved') { s.sum += r.rating; s.count++ }
    if (r.status === 'pending') s.pending++
    rooms.set(r.room_type.id, s)
  }
  const roomTypes = [...rooms.values()].map(({ sum, ...s }) => ({ ...s, rating: s.count ? Math.round((sum / s.count) * 10) / 10 : null }))
    .sort((a, b) => a.name.localeCompare(b.name))
  return c.json(keysToCamel({ items: must(rows, 'reviews'), counts: tally, room_types: roomTypes }))
})

/** Approve, hide or reopen a review: PATCH /admin/reviews/:id { status, note? }. Staff never edit the words. */
app.patch('/admin/reviews/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Review id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await jsonBody(c)
  onlyFields(body, ['status', 'note'])
  const status = body.status as ReviewStatus
  if (!REVIEW_STATUSES.includes(status)) throw new ApiError(400, `"status" must be one of: ${REVIEW_STATUSES.join(', ')}`)
  let note: string | null = null
  if (body.note !== undefined && body.note !== null) {
    if (typeof body.note !== 'string') throw new ApiError(400, '"note" must be text')
    note = body.note.trim() || null
    if (note && note.length > 300) throw new ApiError(400, `"note" can be at most 300 characters (it has ${note.length})`)
  }
  const done = must(await db.from('reviews').update({ status, moderation_note: note }).eq('id', id).select(ADMIN_REVIEW_SELECT), 'review') as Row[]
  if (!done.length) throw new ApiError(404, 'Review not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel(done[0]))
})

// --- guests -----------------------------------------------------------------------

/**
 * The guest directory, one page at a time: { q?, page?, pageSize? } → { items, total, page, pageSize, summary }. Each guest
 * comes with their stays and what they spent per currency. A POST for the same reason as the bookings search.
 */
app.post('/admin/guests/search', async (c) => {
  const { db } = await requireStaff(c)
  const f = searchFields(await jsonBody(c), ['q', 'page', 'pageSize'])
  return c.json(keysToCamel(must(await db.rpc('admin_guests_page', {
    p_search: f.text('q'), p_page: f.whole('page', 1, 100_000), p_page_size: f.whole('pageSize', 20, 100),
  }), 'guests')))
})

// ---------------------------------------------------------------------------
// Stage 5: hotel content (staff) — hotels, settings, services, photos
// ---------------------------------------------------------------------------

async function requireMainAdmin(c: Context, action: string) {
  const staff = await requireStaff(c)
  if (staff.role !== 'main_admin') throw new ApiError(403, `Only the main admin can ${action}`)
  return staff
}

/** The hotels this staff member manages: null = all (main admin). */
async function managedHotelIds(db: SupabaseClient, userId: string, role: Role): Promise<string[] | null> {
  return role === 'main_admin' ? null : await memberHotelIds(db, userId)
}

const EDIT_ROLES: readonly OrgRole[] = ['owner', 'manager']
const FRONT_DESK_REFUSAL = "Front desk can't change property details, rooms, prices, photos or reviews: ask an owner or manager"

const SITE_ROLES: readonly OrgRole[] = ['owner', 'manager', 'website']
const WEBSITE_ONLY_REFUSAL = 'Website managers only edit the property\'s website: ask an owner or manager'

/**
 * Staff work only on hotels their memberships cover (18.2); changing a hotel needs owner or manager (18.3).
 * Website managers pass only where `site` is set (the hotel page and its Website card); `site` with `edit`
 * lets owners, managers and website managers change the site. Postgres enforces the same (app.edits_site).
 */
async function requireManagedHotel(db: SupabaseClient, userId: string, role: Role, hotelId: string, opts: { edit?: boolean; site?: boolean } = {}) {
  if (!UUID.test(hotelId)) throw new ApiError(400, 'Hotel id must be a UUID')
  if (role === 'main_admin') return
  const mine = (await memberHotels(db, userId)).find((h) => h.hotel_id === hotelId)
  if (!mine) throw new ApiError(403, "You don't manage this property")
  if (mine.role === 'website' && !opts.site) throw new ApiError(403, WEBSITE_ONLY_REFUSAL)
  if (opts.edit && !(opts.site ? SITE_ROLES : EDIT_ROLES).includes(mine.role)) {
    throw new ApiError(403, opts.site ? "Front desk can't change the website: ask an owner, manager or website manager" : FRONT_DESK_REFUSAL)
  }
}

/**
 * For endpoints that change a room, room type, service, photo, block or review: the caller must be owner
 * or manager somewhere, so front desk gets a clear answer. RLS (app.edits_hotel) then limits which rows.
 */
async function requireEditor(c: Context) {
  const staff = await requireStaff(c)
  if (staff.role === 'hotel_admin' && !(await memberHotels(staff.db, staff.user.id)).some((h) => EDIT_ROLES.includes(h.role))) {
    throw new ApiError(403, FRONT_DESK_REFUSAL)
  }
  return staff
}

app.get('/admin/hotels', async (c) => {
  const { db, role, user } = await requireStaff(c)
  const ids = await managedHotelIds(db, user.id, role)
  let hotels = db.from('hotels_full').select('*').order('name')
  if (ids) hotels = hotels.in('id', ids)
  const [h, settings, units, setup, orgs] = await Promise.all([
    hotels,
    db.from('hotel_settings').select(`hotel_id, ${SETTINGS_SELECT}`),
    db.from('rooms').select('hotel_id'),
    db.from('hotel_setup').select('hotel_id, step, submitted_at'),
    db.from('hotels').select('id, organization_id'),
  ])
  const orgOf = new Map((must(orgs, 'hotels') as { id: string; organization_id: string }[]).map((x) => [x.id, x.organization_id]))
  const byHotel = new Map((must(settings, 'hotel settings') as Row[]).map((s) => [s.hotel_id as string, s]))
  // Stage 18.5: properties still in the setup wizard (null = set up before 18.5, or no wizard).
  const setupOf = new Map((must(setup, 'setup') as Row[]).map(({ hotel_id, ...s }) => [hotel_id as string, s]))
  const unitCount = new Map<string, number>()
  for (const r of must(units, 'rooms') as { hotel_id: string }[]) unitCount.set(r.hotel_id, (unitCount.get(r.hotel_id) ?? 0) + 1)
  const items = (must(h, 'hotels') as Row[]).map((hotel) => ({
    ...hotel,
    organization_id: orgOf.get(hotel.id as string) ?? null,
    settings: shapeSettings(byHotel.get(hotel.id as string) ?? null),
    unit_count: unitCount.get(hotel.id as string) ?? 0,
    setup: setupOf.get(hotel.id as string) ?? null,
  }))
  return c.json(keysToCamel({ items }))
})

const PROPERTY_FIELDS: Record<string, FieldSpec> = {
  name: { kind: 'text', min: 1, max: 120 },
  slug: { kind: 'text', min: 3, max: 63 },
  city: { kind: 'text', min: 1, max: 80 },
  country: { kind: 'text', min: 1, max: 80 },
  phone: { kind: 'text', max: 40, nullable: true },
  currency: { kind: 'text', min: 3, max: 3, nullable: true },
  propertyType: { kind: 'enum', values: [...PROPERTY_TYPES] },
}

/**
 * Stage 18.9: an owner adds another property (a branch) to their organization. It starts pending, with its
 * own address and setup wizard, and goes live only when the super admin approves it. Postgres
 * (create_property) checks ownership, the address and the limits again, as the caller.
 */
app.post('/admin/properties', async (c) => {
  const { db } = await requireStaff(c)
  const body = await jsonBody(c)
  onlyFields(body, ['organizationId', ...Object.keys(PROPERTY_FIELDS)])
  const organizationId = typeof body.organizationId === 'string' ? body.organizationId : ''
  if (!UUID.test(organizationId)) throw new ApiError(400, '"organizationId" must be a UUID')
  const f = readFieldsFrom({ ...body, organizationId: undefined }, PROPERTY_FIELDS, ['name', 'slug', 'city', 'country']) as Record<string, string | null | undefined>
  const slug = String(f.slug).trim().toLowerCase()
  const currency = f.currency ? String(f.currency).toUpperCase() : 'USD'
  if (!/^[A-Z]{3}$/.test(currency)) throw new ApiError(400, '"currency" must be a 3-letter code like USD')
  const check = await slugCheck(slug)
  if (!check.available) throw new ApiError(check.reason === 'invalid' ? 400 : 409, SLUG_REASON[check.reason ?? 'invalid'])
  const created = must(await db.rpc('create_property', {
    p_organization: organizationId, p_name: f.name, p_slug: slug, p_city: f.city, p_country: f.country,
    p_phone: f.phone ?? null, p_currency: currency, p_property_type: f.propertyType ?? 'hotel',
  }), 'property')
  return c.json(keysToCamel(created as Row), 201)
})
app.get('/admin/hotels/:id', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { site: true })
  const [hotel, settings, roomTypes, services, amenities, setup, logo, domain, org] = await Promise.all([
    db.from('hotels_full').select('*').eq('id', id).maybeSingle(),
    db.from('hotel_settings').select(SETTINGS_SELECT).eq('hotel_id', id).maybeSingle(),
    // Staff see inactive room types and services too.
    db.from('room_types').select(ROOM_TYPE_SELECT).eq('hotel_id', id).order('base_price', { ascending: false }),
    db.from('services').select('id, name, description, price, pricing, is_active, is_sample').eq('hotel_id', id).order('name'),
    db.from('hotel_amenities').select('amenity:amenities(id, code, name, icon, sort_order)').eq('hotel_id', id),
    db.rpc('hotel_setup_status', { p_hotel: id }),
    hotelLogo(db, id),
    db.from('custom_domains').select('domain, status, connected_at').eq('hotel_id', id).maybeSingle(),
    db.from('hotels').select('organization_id').eq('id', id).maybeSingle(),
  ])
  const row = must(hotel, 'hotel') as Row | null
  if (!row) throw new ApiError(404, 'Hotel not found')
  return c.json(keysToCamel({
    ...row,
    ...(await hotelContact(db, id)),
    logo_url: logo.logo_url,
    logo_uploaded: logo.logo_uploaded,
    settings: shapeSettings(must(settings, 'hotel settings') as unknown as Row | null),
    room_types: (must(roomTypes, 'room types') as Row[]).map(shapeRoomType),
    services: must(services, 'services'),
    amenities: (must(amenities, 'amenities') as unknown as { amenity: { sort_order: number } }[])
      .map((a) => a.amenity).sort((a, b) => a.sort_order - b.sort_order),
    setup: shapeSetup(must(setup, 'setup')),
    custom_domain: must(domain, 'domain'),
    organization_id: (must(org, 'hotel') as Row | null)?.organization_id ?? null,
  }))
})

// --- Stage 18.5: the setup wizard ----------------------------------------------------------------

/** hotel_setup_status / submit_hotel_for_review → the dashboard's shape (null when there is no wizard). */
function shapeSetup(s: unknown) {
  if (!s) return null
  const { hotel_id: _h, ...rest } = s as Row
  return rest
}

/** Remember the wizard step the team got to (1 details … 5 policies, 6 review). */
app.patch('/admin/hotels/:id/setup', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const body = await readFields(c, { step: { kind: 'int', min: 1, max: 6 } }, ['step'])
  const updated = must(await db.from('hotel_setup').update({ step: body.step }).eq('hotel_id', id).select('hotel_id'), 'setup') as Row[]
  if (updated.length === 0) throw new ApiError(404, 'This property has no setup wizard')
  return c.json(keysToCamel(shapeSetup(must(await db.rpc('hotel_setup_status', { p_hotel: id }), 'setup'))))
})

/** Submit a finished property for review: the super admin is told; it goes live only when they approve it. */
app.post('/admin/hotels/:id/setup/submit', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  return c.json(keysToCamel(shapeSetup(must(await db.rpc('submit_hotel_for_review', { p_hotel: id }), 'setup'))))
})

/**
 * Stage 18.12: a new property's sample data. { action: 'keep' } makes every remaining sample the team's own as it is;
 * { action: 'remove' } deletes them. As the caller: Postgres checks they edit the hotel.
 */
app.post('/admin/hotels/:id/samples', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const body = await readFields(c, { action: { kind: 'enum', values: ['keep', 'remove'] } }, ['action'])
  const r = must(await db.rpc('resolve_sample_data', { p_hotel: id, p_action: body.action }), 'sample data') as Row & { setup: unknown }
  return c.json(keysToCamel({ ...r, setup: shapeSetup(r.setup) }))
})
const HOTEL_FIELDS: Record<string, FieldSpec> = {
  name: { kind: 'text', max: 120, min: 1 },
  description: { kind: 'text', max: 4000 },
  address: { kind: 'text', max: 200 },
  city: { kind: 'text', max: 80, min: 1 },
  country: { kind: 'text', max: 80, min: 1 },
  starRating: { kind: 'int', min: 1, max: 5, nullable: true },
  coverImage: { kind: 'url', nullable: true },
  logoUrl: { kind: 'url', nullable: true },
  phone: { kind: 'text', max: 40, nullable: true },
  facebookUrl: { kind: 'url', nullable: true },
  instagramUrl: { kind: 'url', nullable: true },
  xUrl: { kind: 'url', nullable: true },
  tiktokUrl: { kind: 'url', nullable: true },
  youtubeUrl: { kind: 'url', nullable: true },
  latitude: { kind: 'number', min: -90, max: 90, nullable: true },
  longitude: { kind: 'number', min: -180, max: 180, nullable: true },
  placeId: { kind: 'text', max: 300, nullable: true },
  formattedAddress: { kind: 'text', max: 300, nullable: true },
  isActive: { kind: 'bool' },
  isFeatured: { kind: 'bool' },
  currency: { kind: 'text', max: 3, min: 3 },
  propertyType: { kind: 'enum', values: [...PROPERTY_TYPES] },
  onMarketplace: { kind: 'bool' },
}

/**
 * A property's own domain (Scale and Enterprise). The team asks for it; the super admin adds it to the hosting by hand and
 * then marks it connected, and from then on it opens the property's site. Postgres checks the plan and who may do what.
 */
app.put('/admin/hotels/:id/domain', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const body = await readFields(c, { domain: { kind: 'text', min: 4, max: 260 } }, ['domain'])
  const host = String(body.domain).trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/:].*$/, '')
  const taken = [rootDomain()?.replace(/:\d+$/, ''), 'vercel.app', 'supabase.co', 'localhost'].filter((d): d is string => !!d)
  if (taken.some((d) => host === d || host.endsWith(`.${d}`))) throw new ApiError(400, `${host} can't be a property's own domain: use one you bought, like yourname.com`)
  return c.json(keysToCamel(must(await db.rpc('request_custom_domain', { p_hotel: id, p_domain: host }), 'domain')))
})
app.delete('/admin/hotels/:id/domain', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const res = await db.rpc('remove_custom_domain', { p_hotel: id })
  if (res.error) throw fromDb(res.error, 'domain')
  ownDomains.clear()
  return c.body(null, 204)
})
app.post('/admin/properties/:id/domain/connect', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Property id must be a UUID')
  const { db } = await requireMainAdmin(c, 'connect domains')
  const row = must(await db.rpc('connect_custom_domain', { p_hotel: id }), 'domain')
  ownDomains.clear()
  return c.json(keysToCamel(row))
})

app.patch('/admin/hotels/:id', async (c) => {
  const id = c.req.param('id')
  const { db, role, user, token } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const body = await readFields(c, HOTEL_FIELDS)
  if (('isActive' in body || 'isFeatured' in body) && role !== 'main_admin') {
    throw new ApiError(403, 'Only the main admin can activate, deactivate or feature a property')
  }
  if ('onMarketplace' in body && role !== 'main_admin') throw new ApiError(403, 'Only the main admin can put a property on the marketplace or take it off')
  if ('currency' in body) {
    if (role !== 'main_admin') throw new ApiError(403, "Only the main admin can change a property's currency")
    body.currency = String(body.currency).toUpperCase()
    if (!/^[A-Z]{3}$/.test(body.currency as string)) throw new ApiError(400, '"currency" must be a 3-letter code like USD or NGN')
  }
  if (('latitude' in body) !== ('longitude' in body)) throw new ApiError(400, 'Send latitude and longitude together')
  if (body.isActive === false && body.isFeatured === true) throw new ApiError(400, 'An inactive property cannot be featured')
  // Deactivating takes the hotel off the featured list too.
  if (body.isActive === false) body.isFeatured = false
  // A logo link replaces an uploaded logo (a hotel has one at most); null only clears the link.
  const oldLogoFile = typeof body.logoUrl === 'string' ? (await hotelLogo(db, id)).logo_path : null
  const update = keysToSnake<Row>(body)
  if (oldLogoFile) update.logo_path = null
  const res = await db.from('hotels').update(update).eq('id', id).select('id').maybeSingle()
  if (res.error?.code === '23514' && /featured/.test(res.error.message ?? '')) {
    throw new ApiError(409, 'Activate the property before featuring it')
  }
  // The payment-options trigger explains itself (e.g. online-only in a currency Paystack can't charge).
  if (res.error?.code === '23514' && /Paystack/.test(res.error.message ?? '')) throw new ApiError(409, res.error.message!)
  if (!must(res, 'hotel')) throw new ApiError(404, 'Hotel not found')
  await removeLogoFile(token, oldLogoFile)
  const full = must(await db.from('hotels_full').select('*').eq('id', id).single(), 'hotel') as Row
  const { logo_path: _, ...logo } = await hotelLogo(db, id)
  return c.json(keysToCamel({ ...full, ...(await hotelContact(db, id)), ...logo }))
})

/** A hotel's logo address: its uploaded file (public room-images bucket), else its https link, else null. */
function logoAddress(url: string | null, path: string | null): string | null {
  return path ? `${PUBLIC_URL}/storage/v1/object/public/${ROOM_IMAGES_BUCKET}/${path}` : url
}

/**
 * The hotel's own logo (hotels_full froze its columns before the logo columns were added, so it is read from hotels):
 * { logo_url: the address to show, logo_uploaded: whether it is a file (then the dashboard offers Remove, not a link) }.
 */
/** The hotel's phone and social links (not in hotels_full), for its own site and the Details card. */
const CONTACT_COLUMNS = 'phone, facebook_url, instagram_url, x_url, tiktok_url, youtube_url'
async function hotelContact(db: SupabaseClient, id: string): Promise<Row> {
  return (must(await db.from('hotels').select(CONTACT_COLUMNS).eq('id', id).maybeSingle(), 'hotel') as Row | null) ?? {}
}

async function hotelLogo(db: SupabaseClient, id: string): Promise<{ logo_url: string | null; logo_uploaded: boolean; logo_path: string | null }> {
  const r = must(await db.from('hotels').select('logo_url, logo_path').eq('id', id).maybeSingle(), 'hotel') as
    { logo_url: string | null; logo_path: string | null } | null
  return { logo_url: logoAddress(r?.logo_url ?? null, r?.logo_path ?? null), logo_uploaded: !!r?.logo_path, logo_path: r?.logo_path ?? null }
}

const LOGO_MAX_BYTES = 2 * 1024 * 1024

/** Remove a hotel's old logo file, as the caller (the bucket's policies apply). A failure only leaves a stray file. */
async function removeLogoFile(token: string, path: string | null) {
  if (!path) return
  const rm = await clientFor(token).storage.from(ROOM_IMAGES_BUCKET).remove([path])
  if (rm.error) console.warn('Logo replaced but the old file stayed in storage:', path, rm.error.message)
}

/**
 * Upload the hotel's logo (multipart: `file`; PNG, JPEG, WebP or AVIF, at most 2 MB). It replaces a logo link or an
 * earlier file. The upload runs with the caller's token, so the bucket's policies decide whether they may write here.
 */
app.post('/admin/hotels/:id/logo', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Hotel id must be a UUID')
  const { db, role, user, token } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  if (!(c.req.header('Content-Type') ?? '').includes('multipart/form-data')) {
    throw new ApiError(400, 'Send the logo as multipart/form-data with a "file" field')
  }
  const file = (await c.req.parseBody()).file
  if (!(file instanceof File)) throw new ApiError(400, 'Add the logo in a "file" field')
  const ext = PHOTO_TYPES[file.type]
  if (!ext) throw new ApiError(415, `Logos must be PNG, JPEG, WebP or AVIF (this file is ${file.type || 'of an unknown type'})`)
  if (file.size > LOGO_MAX_BYTES) throw new ApiError(413, `Logos can be at most 2 MB (this one is ${(file.size / 1048576).toFixed(1)} MB)`)

  const before = await hotelLogo(db, id)
  const path = `${id}/logo/${crypto.randomUUID()}.${ext}`
  const up = await clientFor(token).storage.from(ROOM_IMAGES_BUCKET).upload(path, file, { contentType: file.type, upsert: false })
  if (up.error) {
    const status = Number((up.error as { statusCode?: string }).statusCode)
    if (status === 403 || /row-level security/i.test(up.error.message)) throw new ApiError(403, "You can't change this property's logo")
    if (status === 413) throw new ApiError(413, 'Logos can be at most 2 MB')
    throw new ApiError(502, `Storage refused the upload: ${up.error.message}`)
  }
  const res = await db.from('hotels').update({ logo_path: path, logo_url: null }).eq('id', id).select('id').maybeSingle()
  if (res.error || !res.data) {
    // Don't leave an orphaned file behind if the hotel could not be updated.
    await removeLogoFile(token, path)
    if (res.error) throw fromDb(res.error, 'logo')
    throw new ApiError(404, 'Hotel not found')
  }
  await removeLogoFile(token, before.logo_path)
  const { logo_path: _, ...logo } = await hotelLogo(db, id)
  return c.json(keysToCamel(logo), 201)
})

/** The uploaded files ({hotel}/site/…) a site's content points at. */
function uploadedPaths(content: Row): Set<string> {
  const paths = new Set<string>()
  for (const k of SITE_PHOTO_KEYS) {
    for (const v of Array.isArray(content[k]) ? content[k] as unknown[] : [content[k]]) {
      if (typeof v === 'string' && !v.startsWith('https://')) paths.add(v)
    }
  }
  return paths
}

/** Uploads not saved within a day are abandoned (the editor was closed without saving). */
const ABANDONED_UPLOAD_MS = 24 * 60 * 60 * 1000

/**
 * After a save, delete the hotel's site photos nothing uses any more: those this save removed, and uploads that were
 * never saved and are over a day old (newer ones may belong to an editor still open). As the caller, so the bucket's
 * policies apply. A failure only leaves a stray file, never a broken site.
 */
async function removeUnusedSitePhotos(token: string, hotelId: string, before: Set<string>, kept: Set<string>) {
  try {
    const bucket = clientFor(token).storage.from(ROOM_IMAGES_BUCKET)
    const stale = new Set([...before].filter((p) => !kept.has(p)))
    const listed = await bucket.list(`${hotelId}/site`, { limit: 1000 })
    if (listed.error) console.warn('Site photos not listed for clean-up:', listed.error.message)
    for (const f of listed.data ?? []) {
      const path = `${hotelId}/site/${f.name}`
      const made = Date.parse(f.created_at ?? '')
      if (!kept.has(path) && Number.isFinite(made) && Date.now() - made > ABANDONED_UPLOAD_MS) stale.add(path)
    }
    if (!stale.size) return
    const rm = await bucket.remove([...stale])
    if (rm.error) console.warn('Unused site photos stayed in storage:', rm.error.message)
  } catch (e) {
    console.warn('Site photo clean-up failed', e)
  }
}

/** The hotel's own site words and photos, for the dashboard's Website card: { content (paths as stored), photos (addresses) }. */
app.get('/admin/hotels/:id/site-content', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { site: true })
  const [raw, shown] = await Promise.all([siteContent(db, id, true), siteContent(db, id)])
  return c.json(keysToCamel({ content: raw, shown }))
})

/**
 * Save the site's words and photos: PUT { content }. Known keys only; empty text falls back to the site's own words.
 * Photos are https links or files uploaded with POST /admin/hotels/:id/site-images. Postgres checks it again.
 */
app.put('/admin/hotels/:id/site-content', async (c) => {
  const id = c.req.param('id')
  const { db, role, user, token } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true, site: true })
  const body = await jsonBody(c)
  onlyFields(body, ['content'])
  const input = body.content
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new ApiError(400, '"content" must be an object')
  const content: Row = {}
  for (const [key, v] of Object.entries(input as Row)) {
    const k = key.replace(/[A-Z]/g, (m) => `_${m.toLowerCase()}`)
    if (SITE_TEXT_KEYS.includes(k)) {
      if (v === null || v === undefined) continue
      if (typeof v !== 'string') throw new ApiError(400, `"${key}" must be text`)
      const s = v.trim()
      if (s.length > 4000) throw new ApiError(400, `"${key}" can be at most 4000 characters`)
      if (s) content[k] = s
    } else if (SITE_COLOUR_KEYS.includes(k)) {
      if (v === null || v === undefined || v === '') continue
      if (typeof v !== 'string') throw new ApiError(400, `"${key}" must be a colour like #1d4ed8`)
      const colour = v.trim().toLowerCase()
      const problem = hotelColourProblem(colour, k === 'brand_color_dark')
      if (problem) throw new ApiError(400, `The ${k === 'brand_color_dark' ? 'dark-mode colour' : 'brand colour'} ${colour} ${problem}`)
      content[k] = colour
    } else if (SITE_PHOTO_KEYS.includes(k)) {
      const list = Array.isArray(v) ? v : v ? [v] : []
      if (list.length > 3) throw new ApiError(400, `"${key}" can hold at most 3 photos`)
      const ok = list.map((x) => String(x).trim()).filter(Boolean)
      for (const x of ok) {
        if (!/^https:\/\/[^\s<>"]{1,500}$/.test(x) && !new RegExp(`^${id}/site/[0-9a-f-]{36}\\.(png|jpe?g|webp|avif)$`).test(x)) {
          throw new ApiError(400, `Photos in "${key}" must be https links or photos uploaded here`)
        }
      }
      if (!ok.length) continue
      content[k] = k.endsWith('_images') ? ok : ok[0]
    } else {
      throw new ApiError(400, `Unknown site field "${key}"`)
    }
  }
  const before = await siteContent(db, id, true)
  const res = await db.from('hotel_site_content').upsert({ hotel_id: id, content }).select('hotel_id').maybeSingle()
  if (res.error) throw fromDb(res.error, 'site content')
  if (!res.data) throw new ApiError(403, "You can't change this property's website")
  await removeUnusedSitePhotos(token, id, uploadedPaths(before), uploadedPaths(content))
  const [raw, shown] = await Promise.all([siteContent(db, id, true), siteContent(db, id)])
  return c.json(keysToCamel({ content: raw, shown }))
})

/** Upload a photo for the hotel's site (multipart `file`; PNG, JPEG, WebP or AVIF, at most 8 MB): { path, url }. As the caller. */
app.post('/admin/hotels/:id/site-images', async (c) => {
  const id = c.req.param('id')
  const { db, role, user, token } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true, site: true })
  if (!(c.req.header('Content-Type') ?? '').includes('multipart/form-data')) throw new ApiError(400, 'Send the photo as multipart/form-data with a "file" field')
  const file = (await c.req.parseBody()).file
  if (!(file instanceof File)) throw new ApiError(400, 'Add the photo in a "file" field')
  const ext = PHOTO_TYPES[file.type]
  if (!ext) throw new ApiError(415, `Photos must be PNG, JPEG, WebP or AVIF (this file is ${file.type || 'of an unknown type'})`)
  if (file.size > 8 * 1024 * 1024) throw new ApiError(413, `Photos can be at most 8 MB (this one is ${(file.size / 1048576).toFixed(1)} MB)`)
  const path = `${id}/site/${crypto.randomUUID()}.${ext}`
  const up = await clientFor(token).storage.from(ROOM_IMAGES_BUCKET).upload(path, file, { contentType: file.type, upsert: false })
  if (up.error) {
    const status = Number((up.error as { statusCode?: string }).statusCode)
    if (status === 403 || /row-level security/i.test(up.error.message)) throw new ApiError(403, "You can't add photos to this property's website")
    throw new ApiError(502, `Storage refused the upload: ${up.error.message}`)
  }
  return c.json({ path, url: sitePhoto(path) }, 201)
})

/** Remove the hotel's uploaded logo (its site shows its name again). */
app.delete('/admin/hotels/:id/logo', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Hotel id must be a UUID')
  const { db, role, user, token } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const before = await hotelLogo(db, id)
  if (!before.logo_path) throw new ApiError(404, 'This property has no uploaded logo')
  must(await db.from('hotels').update({ logo_path: null }).eq('id', id), 'logo')
  await removeLogoFile(token, before.logo_path)
  return c.body(null, 204)
})

app.patch('/admin/hotels/:id/settings', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const body = await readFields(c, {
    checkInTime: { kind: 'time' },
    checkOutTime: { kind: 'time' },
    infantMaxAge: { kind: 'int', min: 0, max: 5 },
    childMaxAge: { kind: 'int', min: 1, max: 17 },
    minCheckInAge: { kind: 'int', min: 16, max: 25 },
    cancellationPolicy: { kind: 'text', max: 2000 },
    houseRules: { kind: 'text', max: 4000 },
    petsAllowed: { kind: 'bool' },
    smokingAllowed: { kind: 'bool' },
    infantFee: { kind: 'number', min: 0, max: 10_000_000 },
    childFee: { kind: 'number', min: 0, max: 10_000_000 },
    teenFee: { kind: 'number', min: 0, max: 10_000_000 },
    taxRate: { kind: 'number', min: 0, max: 50 },
    taxLabel: { kind: 'text', max: 60, min: 1 },
    acceptPayAtHotel: { kind: 'bool' },
    acceptOnlinePayment: { kind: 'bool' },
    freeCancellationHours: { kind: 'int', min: 0, max: 720 },
    lateCancellationRefundPercent: { kind: 'int', min: 0, max: 100 },
    extra: { kind: 'object' },
  })
  for (const k of ['infantFee', 'childFee', 'teenFee', 'taxRate'] as const) {
    const v = body[k]
    if (typeof v === 'number' && Math.abs(Math.round(v * 100) - v * 100) > 1e-6) throw new ApiError(400, `"${k}" can have at most 2 decimals`)
  }
  const res = await db.from('hotel_settings').update(keysToSnake<Row>(body)).eq('hotel_id', id).select(SETTINGS_SELECT).maybeSingle()
  if (res.error?.code === '23514') {
    const m = res.error.message ?? ''
    if (/payment_option/.test(m)) throw new ApiError(400, 'Keep at least one way to pay: pay at the property or online')
    if (/Paystack/.test(m)) throw new ApiError(409, m)
    throw new ApiError(400, 'The infant age limit must be below the child age limit')
  }
  const row = must(res, 'hotel settings') as unknown as Row | null
  if (!row) throw new ApiError(404, 'Hotel not found')
  return c.json(keysToCamel(shapeSettings(row)))
})

// --- services (per hotel) -------------------------------------------------------------

const SERVICE_PRICING = ['per_booking', 'per_night', 'per_guest', 'per_guest_night'] as const
const SERVICE_FIELDS: Record<string, FieldSpec> = {
  name: { kind: 'text', max: 80, min: 1 },
  description: { kind: 'text', max: 500 },
  price: { kind: 'number', min: 0, max: 10_000_000 },
  pricing: { kind: 'enum', values: SERVICE_PRICING },
  isActive: { kind: 'bool' },
}
const SERVICE_SELECT = 'id, hotel_id, name, description, price, pricing, is_active'

app.post('/admin/hotels/:id/services', async (c) => {
  const id = c.req.param('id')
  const { db, role, user } = await requireStaff(c)
  await requireManagedHotel(db, user.id, role, id, { edit: true })
  const body = await readFields(c, SERVICE_FIELDS, ['name', 'price', 'pricing'])
  const row = must(await db.from('services').insert({ ...keysToSnake<Row>(body), hotel_id: id }).select(SERVICE_SELECT).single(), 'service')
  return c.json(keysToCamel(row), 201)
})

app.patch('/admin/services/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Service id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await readFields(c, SERVICE_FIELDS)
  const row = must(await db.from('services').update(keysToSnake<Row>(body)).eq('id', id).select(SERVICE_SELECT).maybeSingle(), 'service')
  if (!row) throw new ApiError(404, 'Service not found (or it belongs to a property you do not manage)')
  return c.json(keysToCamel(row))
})

app.delete('/admin/services/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Service id must be a UUID')
  const { db } = await requireEditor(c)
  const res = await db.from('services').delete().eq('id', id).select('id').maybeSingle()
  if (res.error?.code === '23503') throw new ApiError(409, 'This service is on existing bookings. Deactivate it instead of deleting it.')
  if (!must(res, 'service')) throw new ApiError(404, 'Service not found (or it belongs to a property you do not manage)')
  return c.body(null, 204)
})

// --- room type photos (Storage bucket room-images) ----------------------------------------

const PHOTO_TYPES: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/avif': 'avif' }
const PHOTO_MAX_BYTES = 5 * 1024 * 1024

/**
 * Upload a photo (multipart: `file`, optional `alt`). The upload runs with the caller's token,
 * so the bucket's policies decide whether they may write into this hotel's folder.
 */
app.post('/admin/room-types/:id/images', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room type id must be a UUID')
  const { db, token } = await requireEditor(c)
  if (!(c.req.header('Content-Type') ?? '').includes('multipart/form-data')) {
    throw new ApiError(400, 'Send the photo as multipart/form-data with a "file" field')
  }
  const form = await c.req.parseBody()
  const file = form.file
  if (!(file instanceof File)) throw new ApiError(400, 'Add the photo in a "file" field')
  const ext = PHOTO_TYPES[file.type]
  if (!ext) throw new ApiError(415, `Photos must be JPEG, PNG, WebP or AVIF (this file is ${file.type || 'of an unknown type'})`)
  if (file.size > PHOTO_MAX_BYTES) throw new ApiError(413, `Photos can be at most 5 MB (this one is ${(file.size / 1048576).toFixed(1)} MB)`)
  const alt = typeof form.alt === 'string' ? form.alt.trim().slice(0, 200) : ''

  const type = must(await db.from('room_types').select('id, hotel_id, name').eq('id', id).maybeSingle(), 'room type') as
    { id: string; hotel_id: string; name: string } | null
  if (!type) throw new ApiError(404, 'Room type not found')

  const path = `${type.hotel_id}/${type.id}/${crypto.randomUUID()}.${ext}`
  const up = await clientFor(token).storage.from(ROOM_IMAGES_BUCKET).upload(path, file, { contentType: file.type, upsert: false })
  if (up.error) {
    const status = Number((up.error as { statusCode?: string }).statusCode)
    if (status === 403 || /row-level security/i.test(up.error.message)) throw new ApiError(403, "You can't add photos to this property's rooms")
    if (status === 413) throw new ApiError(413, 'Photos can be at most 5 MB')
    throw new ApiError(502, `Storage refused the upload: ${up.error.message}`)
  }

  const last = must(await db.from('room_type_images').select('sort_order').eq('room_type_id', id)
    .order('sort_order', { ascending: false }).limit(1), 'photos') as { sort_order: number }[]
  const res = await db.from('room_type_images').insert({
    room_type_id: id, hotel_id: type.hotel_id, storage_path: path, alt: alt || type.name,
    sort_order: (last[0]?.sort_order ?? -1) + 1, created_by: (await verifyUserToken(c))!.user.id,
  }).select('id, url, storage_path, alt, sort_order').single()
  if (res.error) {
    // Don't leave an orphaned file behind if the row could not be saved.
    await clientFor(token).storage.from(ROOM_IMAGES_BUCKET).remove([path])
    throw fromDb(res.error, 'photo')
  }
  return c.json(keysToCamel(shapePhotos([res.data as RawPhoto]).photos[0]), 201)
})

/** Renumber a room type's photos 0..n-1 in the given order (or their current order). */
async function renumberPhotos(db: SupabaseClient, roomTypeId: string, place?: { id: string; at: number }) {
  const ids = (must(await db.from('room_type_images').select('id, sort_order').eq('room_type_id', roomTypeId)
    .order('sort_order'), 'photos') as { id: string }[]).map((p) => p.id).filter((pid) => pid !== place?.id)
  if (place) ids.splice(Math.min(place.at, ids.length), 0, place.id)
  for (const [i, pid] of ids.entries()) {
    const r = await db.from('room_type_images').update({ sort_order: i }).eq('id', pid)
    if (r.error) throw fromDb(r.error, 'photo')
  }
}

/** Move a photo to the front (cover) or anywhere else: { sortOrder }. Others shift to make room. */
app.patch('/admin/room-images/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Photo id must be a UUID')
  const { db } = await requireEditor(c)
  const body = await readFields(c, { sortOrder: { kind: 'int', min: 0, max: 999 }, alt: { kind: 'text', max: 200 } })
  const photo = must(await db.from('room_type_images').select('id, room_type_id').eq('id', id).maybeSingle(), 'photo') as
    { id: string; room_type_id: string } | null
  if (!photo) throw new ApiError(404, 'Photo not found')
  if (typeof body.sortOrder === 'number') await renumberPhotos(db, photo.room_type_id, { id, at: body.sortOrder })
  if (typeof body.alt === 'string') must(await db.from('room_type_images').update({ alt: body.alt }).eq('id', id), 'photo')
  const row = must(await db.from('room_type_images').select('id, url, storage_path, alt, sort_order').eq('id', id).single(), 'photo')
  return c.json(keysToCamel(shapePhotos([row as unknown as RawPhoto]).photos[0]))
})

app.delete('/admin/room-images/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Photo id must be a UUID')
  const { db, token } = await requireEditor(c)
  const res = await db.from('room_type_images').delete().eq('id', id).select('storage_path, room_type_id').maybeSingle()
  const row = must(res, 'photo') as { storage_path: string | null; room_type_id: string } | null
  if (!row) throw new ApiError(404, 'Photo not found (or it belongs to a property you do not manage)')
  if (row.storage_path) {
    const rm = await clientFor(token).storage.from(ROOM_IMAGES_BUCKET).remove([row.storage_path])
    if (rm.error) console.warn('Photo row deleted but the file stayed in storage:', row.storage_path, rm.error.message)
  }
  await renumberPhotos(db, row.room_type_id)
  return c.body(null, 204)
})

// ---------------------------------------------------------------------------
// Lookup lists and amenities (reference data)
// ---------------------------------------------------------------------------

app.get('/lookups', async (c) => {
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const list = textParam(c, 'list', 60)
  let lists = db.from('lookup_lists').select('code, name, description, is_system').order('name')
  let items = db.from('lookup_items').select('id, list_code, code, label, sort_order, is_active, meta').order('sort_order').order('label')
  if (list) { lists = lists.eq('code', list); items = items.eq('list_code', list) }
  const [l, i] = await Promise.all([lists, items])
  const rows = must(l, 'lookup lists') as (Row & { code: string })[]
  if (list && !rows.length) throw new ApiError(404, `Lookup list "${list}" not found`)
  const byList = Map.groupBy(must(i, 'lookup items') as (Row & { list_code: string })[], (x) => x.list_code)
  return c.json(keysToCamel({ items: rows.map((r) => ({ ...r, items: byList.get(r.code) ?? [] })) }))
})

const LOOKUP_ITEM_FIELDS: Record<string, FieldSpec> = {
  code: { kind: 'text', max: 60, min: 1 },
  label: { kind: 'text', max: 120, min: 1 },
  sortOrder: { kind: 'int', min: 0, max: 999 },
  isActive: { kind: 'bool' },
  meta: { kind: 'object' },
}
const LOOKUP_ITEM_SELECT = 'id, list_code, code, label, sort_order, is_active, meta'
const CODE = /^[a-z0-9][a-z0-9_-]*$/

app.post('/admin/lookups/:code/items', async (c) => {
  const list = c.req.param('code')
  const { db } = await requireMainAdmin(c, 'change lookup lists')
  const body = await readFields(c, LOOKUP_ITEM_FIELDS, ['label'])
  const code = (body.code as string | undefined) ?? slugify(body.label as string)
  if (!CODE.test(code)) throw new ApiError(400, '"code" may use lowercase letters, digits, - and _')
  const res = await db.from('lookup_items').insert({ ...keysToSnake<Row>(body), code, list_code: list }).select(LOOKUP_ITEM_SELECT).single()
  if (res.error?.code === '23503') throw new ApiError(404, `Lookup list "${list}" not found`)
  if (res.error?.code === '23505') throw new ApiError(409, `"${body.label}" is already in this list`)
  return c.json(keysToCamel(must(res, 'lookup item')), 201)
})

app.patch('/admin/lookup-items/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Lookup item id must be a UUID')
  const { db } = await requireMainAdmin(c, 'change lookup lists')
  const body = await readFields(c, LOOKUP_ITEM_FIELDS)
  if (typeof body.code === 'string' && !CODE.test(body.code)) throw new ApiError(400, '"code" may use lowercase letters, digits, - and _')
  const res = await db.from('lookup_items').update(keysToSnake<Row>(body)).eq('id', id).select(LOOKUP_ITEM_SELECT).maybeSingle()
  if (res.error?.code === '23505') throw new ApiError(409, 'Another item in this list already has that code or label')
  const row = must(res, 'lookup item')
  if (!row) throw new ApiError(404, 'Lookup item not found')
  return c.json(keysToCamel(row))
})

app.delete('/admin/lookup-items/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Lookup item id must be a UUID')
  const { db } = await requireMainAdmin(c, 'change lookup lists')
  const row = must(await db.from('lookup_items').delete().eq('id', id).select('id').maybeSingle(), 'lookup item')
  if (!row) throw new ApiError(404, 'Lookup item not found')
  return c.body(null, 204)
})

const AMENITY_FIELDS: Record<string, FieldSpec> = {
  code: { kind: 'text', max: 60, min: 1 },
  name: { kind: 'text', max: 60, min: 1 },
  icon: { kind: 'text', max: 40, min: 1 },
  scope: { kind: 'enum', values: ['hotel', 'room', 'both'] },
  sortOrder: { kind: 'int', min: 0, max: 999 },
}
const AMENITY_SELECT = 'id, code, name, icon, scope, sort_order'

app.post('/admin/amenities', async (c) => {
  const { db } = await requireMainAdmin(c, 'change amenities')
  const body = await readFields(c, AMENITY_FIELDS, ['name'])
  const code = (body.code as string | undefined) ?? slugify(body.name as string)
  if (!/^[a-z0-9-]+$/.test(code)) throw new ApiError(400, '"code" may use lowercase letters, digits and -')
  const res = await db.from('amenities').insert({ icon: 'sparkles', ...keysToSnake<Row>(body), code }).select(AMENITY_SELECT).single()
  if (res.error?.code === '23505') throw new ApiError(409, `An amenity with the code "${code}" already exists`)
  return c.json(keysToCamel(must(res, 'amenity')), 201)
})

app.patch('/admin/amenities/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Amenity id must be a UUID')
  const { db } = await requireMainAdmin(c, 'change amenities')
  const body = await readFields(c, AMENITY_FIELDS)
  const res = await db.from('amenities').update(keysToSnake<Row>(body)).eq('id', id).select(AMENITY_SELECT).maybeSingle()
  if (res.error?.code === '23505') throw new ApiError(409, 'Another amenity already uses that code')
  const row = must(res, 'amenity')
  if (!row) throw new ApiError(404, 'Amenity not found')
  return c.json(keysToCamel(row))
})

app.delete('/admin/amenities/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Amenity id must be a UUID')
  const { db } = await requireMainAdmin(c, 'change amenities')
  // Links to hotels and room types are removed with it (on delete cascade).
  const row = must(await db.from('amenities').delete().eq('id', id).select('id').maybeSingle(), 'amenity')
  if (!row) throw new ApiError(404, 'Amenity not found')
  return c.body(null, 204)
})

// ---------------------------------------------------------------------------
// Stage 6: wishlist (guests). Anonymous visitors keep theirs in the browser and
// merge it in with POST /me/wishlist/merge after signing in.
// ---------------------------------------------------------------------------

// --- reviews (Stage 12) ------------------------------------------------------------

const REVIEW_STATUSES = ['pending', 'approved', 'hidden'] as const
type ReviewStatus = typeof REVIEW_STATUSES[number]

/** rating 1–5 (whole stars), title ≤ 120 and body ≤ 2000 characters, plain text. */
export function reviewFields(body: Record<string, unknown>, partial: boolean) {
  const out: { rating?: number; title?: string; body?: string } = {}
  if (body.rating !== undefined || !partial) {
    const r = body.rating
    if (typeof r !== 'number' || !Number.isInteger(r) || r < 1 || r > 5) throw new ApiError(400, '"rating" must be a whole number of stars from 1 to 5')
    out.rating = r
  }
  for (const [key, max] of [['title', 120], ['body', 2000]] as const) {
    const v = body[key]
    if (v === undefined) continue
    if (typeof v !== 'string') throw new ApiError(400, `"${key}" must be text`)
    const t = v.trim()
    if (t.length > max) throw new ApiError(400, `"${key}" can be at most ${max} characters (it has ${t.length})`)
    out[key] = t
  }
  if (partial && !Object.keys(out).length) throw new ApiError(400, 'Send at least one of: rating, title, body')
  return out
}

/** The prepare_review trigger names the stay when it is already reviewed; the unique index doesn't. */
function reviewConflict(err: PgError | null) {
  if (err?.code === '23505') {
    return new ApiError(409, err.message && /already reviewed/.test(err.message) ? err.message : 'You have already reviewed this stay: edit that review instead')
  }
  return null
}

const myReview = async (db: SupabaseClient, id: string) => {
  const all = must(await db.rpc('my_reviews'), 'reviews') as { id: string }[]
  return all.find((r) => r.id === id)
}

async function requireGuest(c: Context) {
  const auth = await requireUser(c)
  const role = await getUserRole(auth.user.id)
  if (role === 'main_admin' || role === 'hotel_admin') {
    throw new ApiError(403, "Staff accounts don't have a wishlist. Sign in as a guest to save properties.")
  }
  if (role !== 'user') throw new ApiError(403, 'Your guest profile is not set up yet. Sign out and in again.')
  return { ...auth, db: clientFor(auth.token) }
}

async function wishlistHotels(db: SupabaseClient, userId: string) {
  const rows = must(await db.from('wishlists').select('hotel_id, created_at').eq('user_id', userId).order('created_at', { ascending: false }), 'wishlist') as
    { hotel_id: string; created_at: string }[]
  if (!rows.length) return []
  // Saved hotels that were deactivated since drop out of the list (RLS hides them).
  const hotels = must(await db.from('hotels_full').select('*').in('id', rows.map((r) => r.hotel_id)), 'hotels') as Row[]
  const byId = new Map(hotels.map((h) => [h.id as string, h]))
  return rows.flatMap((r) => byId.has(r.hotel_id) ? [{ ...byId.get(r.hotel_id)!, saved_at: r.created_at }] : [])
}

app.get('/me/wishlist', async (c) => {
  const { db, user } = await requireGuest(c)
  return c.json(keysToCamel({ items: await wishlistHotels(db, user.id) }))
})

app.put('/me/wishlist/:hotelId', async (c) => {
  const hotelId = c.req.param('hotelId')
  if (!UUID.test(hotelId)) throw new ApiError(400, 'Hotel id must be a UUID')
  const { db, user } = await requireGuest(c)
  const visible = must(await db.from('hotels').select('id').eq('id', hotelId).eq('is_active', true).maybeSingle(), 'hotel')
  if (!visible) throw new ApiError(404, 'Hotel not found (or no longer taking guests)')
  must(await db.from('wishlists').upsert({ user_id: user.id, hotel_id: hotelId }, { onConflict: 'user_id,hotel_id', ignoreDuplicates: true }), 'wishlist')
  return c.body(null, 204)
})

app.delete('/me/wishlist/:hotelId', async (c) => {
  const hotelId = c.req.param('hotelId')
  if (!UUID.test(hotelId)) throw new ApiError(400, 'Hotel id must be a UUID')
  const { db, user } = await requireGuest(c)
  must(await db.from('wishlists').delete().eq('user_id', user.id).eq('hotel_id', hotelId), 'wishlist')
  return c.body(null, 204)
})

/** { hotelIds: [...] } from the browser's wishlist. Unknown or inactive hotels are skipped and reported. */
app.post('/me/wishlist/merge', async (c) => {
  const { db, user } = await requireGuest(c)
  const body = await jsonBody(c)
  onlyFields(body, ['hotelIds'])
  const ids = body.hotelIds
  if (!Array.isArray(ids) || ids.length > 100 || ids.some((x) => typeof x !== 'string' || !UUID.test(x))) {
    throw new ApiError(400, '"hotelIds" must be a list of up to 100 hotel UUIDs')
  }
  const unique = [...new Set(ids as string[])]
  const visible = unique.length
    ? (must(await db.from('hotels').select('id').in('id', unique).eq('is_active', true), 'hotels') as { id: string }[]).map((h) => h.id)
    : []
  if (visible.length) {
    must(await db.from('wishlists').upsert(visible.map((hotel_id) => ({ user_id: user.id, hotel_id })),
      { onConflict: 'user_id,hotel_id', ignoreDuplicates: true }), 'wishlist')
  }
  return c.json(keysToCamel({
    merged: visible.length,
    skipped: unique.filter((id) => !visible.includes(id)),
    items: await wishlistHotels(db, user.id),
  }))
})

// ---------------------------------------------------------------------------
// Stage 11: the guest's own area. Everything runs as the guest (RLS and the my_* functions scope it
// to their account); only deleting the login needs the service role.
// ---------------------------------------------------------------------------

/** Bookings made on this account (one entry per group of rooms), newest stay first. */
app.get('/me/bookings', async (c) => {
  const { db } = await requireGuest(c)
  // The timer may be off (no jobs configured): finished stays still move to Past when the guest looks.
  await completePastStays().catch((e) => console.error('Past stays not completed', e))
  return c.json(keysToCamel({ items: must(await db.rpc('my_bookings'), 'bookings') }))
})

/** Payments and refunds for this account's bookings, newest first. */
app.get('/me/transactions', async (c) => {
  const { db } = await requireGuest(c)
  return c.json(keysToCamel({ items: must(await db.rpc('my_transactions'), 'transactions') }))
})

/** Emails sent (or queued) about this account's bookings: the Notifications page. */
app.get('/me/notifications', async (c) => {
  const { db } = await requireGuest(c)
  return c.json(keysToCamel({ emails: must(await db.rpc('my_emails'), 'notifications'), emailMode: emailMode() }))
})

const CARD_SELECT = 'id, provider, brand, last4, exp_month, exp_year, bank, created_at, last_used_at'

/** Saved cards (brand, last 4, expiry; never Paystack's authorization code) and which one is the default. */
app.get('/me/payment-methods', async (c) => {
  const { db, user } = await requireGuest(c)
  const items = must(await db.from('payment_methods').select(CARD_SELECT).order('last_used_at', { ascending: false }), 'cards')
  const me = must(await db.from('users').select('default_payment_method_id').eq('id', user.id).single(), 'profile') as { default_payment_method_id: string | null }
  return c.json(keysToCamel({ items, default_id: me.default_payment_method_id }))
})

/** Remove a saved card. Removing the default makes the most recently used remaining card the default. */
app.delete('/me/payment-methods/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Card id must be a UUID')
  const { db, user } = await requireGuest(c)
  const gone = must(await db.from('payment_methods').delete().eq('id', id).select('id'), 'card') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Card not found (it may already have been removed)')
  const me = must(await db.from('users').select('default_payment_method_id').eq('id', user.id).single(), 'profile') as { default_payment_method_id: string | null }
  return c.json(keysToCamel({ removed: id, default_id: me.default_payment_method_id }))
})

/** What stops this account being deleted right now: upcoming or current stays. */
app.get('/me/deletion', async (c) => {
  const { db } = await requireGuest(c)
  return c.json(keysToCamel({ blockers: must(await db.rpc('account_deletion_blockers'), 'account') }))
})

/** The guest's reviews, any status, each with the stay (My bookings reference) it belongs to. */
app.get('/me/reviews', async (c) => {
  const { db } = await requireGuest(c)
  return c.json(keysToCamel({ items: must(await db.rpc('my_reviews'), 'reviews') }))
})

/** Review a completed stay: POST /me/reviews { bookingReference, rating, title?, body? }. It waits for approval. */
app.post('/me/reviews', async (c) => {
  const { db, user } = await requireGuest(c)
  const body = await jsonBody(c)
  onlyFields(body, ['bookingReference', 'rating', 'title', 'body'])
  const ref = typeof body.bookingReference === 'string' ? body.bookingReference.trim().toUpperCase() : ''
  if (!/^RV-[0-9A-F]{8}$/.test(ref)) throw new ApiError(400, '"bookingReference" must look like RV-1A2B3C4D')
  const fields = reviewFields(body, false)
  // RLS: a guest reads only bookings linked to their account.
  const booking = must(await db.from('bookings').select('id, hotel_id, status_id, check_out').eq('reference', ref).maybeSingle(), 'booking') as
    { id: string; hotel_id: string; status_id: number; check_out: string } | null
  if (!booking) throw new ApiError(404, `Booking ${ref} not found on this account`)
  if (booking.status_id === 4) throw new ApiError(409, `Booking ${ref} was cancelled, so there is no stay to review`)
  if (booking.status_id !== 3) {
    throw new ApiError(409, `You can review ${ref} once you have checked out${booking.check_out > todayISO() ? ` (after ${booking.check_out})` : ''}`)
  }
  const res = await db.from('reviews').insert({ booking_id: booking.id, hotel_id: booking.hotel_id, user_id: user.id, ...fields })
    .select('id').single()
  const conflict = reviewConflict(res.error)
  if (conflict) throw conflict
  const { id } = must(res, 'review') as { id: string }
  return c.json(keysToCamel(await myReview(db, id)), 201)
})

/** Change your review's rating or words. It goes back to pending until staff approve it again. */
app.patch('/me/reviews/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Review id must be a UUID')
  const { db } = await requireGuest(c)
  const body = await jsonBody(c)
  onlyFields(body, ['rating', 'title', 'body'])
  const fields = reviewFields(body, true)
  const done = must(await db.from('reviews').update(fields).eq('id', id).select('id'), 'review') as { id: string }[]
  if (!done.length) throw new ApiError(404, 'Review not found (it may have been deleted)')
  return c.json(keysToCamel(await myReview(db, id)))
})

app.delete('/me/reviews/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Review id must be a UUID')
  const { db } = await requireGuest(c)
  const gone = must(await db.from('reviews').delete().eq('id', id).select('id'), 'review') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Review not found (it may already have been deleted)')
  return c.json({ removed: id })
})

/**
 * Delete the guest's account: DELETE /me { confirmEmail }. The login, profile, wishlist and saved cards go;
 * bookings stay with the hotels, unlinked. Refused (409) while a stay is upcoming or under way.
 */
app.delete('/me', async (c) => {
  const { db, user } = await requireGuest(c)
  const body = await jsonBody(c)
  onlyFields(body, ['confirmEmail'])
  const typed = MAX_TEXT(body.confirmEmail, 'confirmEmail', 254)?.trim().toLowerCase()
  if (!typed) throw new ApiError(400, 'Type your email address to confirm')
  if (typed !== (user.email ?? '').toLowerCase()) throw new ApiError(400, "That isn't this account's email address, so nothing was deleted")
  const blockers = must(await db.rpc('account_deletion_blockers'), 'account') as { reference: string; hotel_name: string }[]
  if (blockers.length) {
    const b = blockers[0]!
    throw new ApiError(409, `This account has ${blockers.length === 1 ? 'an upcoming stay' : `${blockers.length} upcoming stays`} (${b.reference} at ${b.hotel_name}): ` +
      'cancel it or wait until it ends before deleting the account')
  }
  // Service role: nobody can delete their own login through the Auth API, only an admin client can.
  // The users trigger still refuses (RVU01) if a stay was booked in the meantime.
  const { error } = await admin.auth.admin.deleteUser(user.id)
  if (error) {
    const again = must(await db.rpc('account_deletion_blockers'), 'account') as unknown[]
    if (again.length) throw new ApiError(409, 'A stay was booked on this account just now, so it was not deleted: cancel it first')
    console.error('Account deletion failed', error.message)
    throw new ApiError(502, 'Your account could not be deleted right now. Nothing was removed; try again in a minute.')
  }
  return c.json({ deleted: true })
})

// ---------------------------------------------------------------------------
// Brand and content CMS (Stage 15)
// ---------------------------------------------------------------------------
// Postgres checks every rule (contrast, links, blocks: RVW01–RVW04; enquiry limits: RVE01). These
// endpoints check shapes, so a mistake gets a 400 naming the field before it reaches the database.

const BRAND_BUCKET = 'brand-assets'
/**
 * Public CMS reads are revalidated on every request: the app caches them itself (TanStack Query), and a
 * browser HTTP cache would keep serving the old brand or page for a while after the admin saves.
 */
const CMS_CACHE = 'no-cache'
const BRAND_MAX_BYTES = 2 * 1024 * 1024
const BRAND_KEYS = ['primary', 'bg', 'surface', 'text'] as const
const HEX = /^#[0-9a-f]{6}$/i
const ENQUIRY_TOPICS = ['booking', 'hotel', 'partnership', 'press', 'other'] as const
const ENQUIRY_STATUSES = ['new', 'read', 'replied', 'archived'] as const

/** Public URL of a file in the brand-assets bucket. */
const assetUrl = (path: string | null | undefined) =>
  path ? `${PUBLIC_URL}/storage/v1/object/public/${BRAND_BUCKET}/${path}` : null
/** A stored image reference (brand-assets path or https URL) as a URL the browser can load. */
const imageUrl = (src: unknown) => (typeof src === 'string' && src ? (src.startsWith('https://') ? src : assetUrl(src)) : null)

const SITE_SELECT = 'site_name, tagline, brand, logo_light_path, logo_dark_path, promo, footer, updated_at'
type SiteRow = { site_name: string; tagline: string; brand: unknown; logo_light_path: string | null; logo_dark_path: string | null
  promo: Record<string, unknown>; footer: Record<string, unknown>; updated_at: string }

function shapeSite(row: SiteRow) {
  const { logo_light_path, logo_dark_path, ...rest } = row
  return {
    ...keysToCamel<Record<string, unknown>>(rest),
    logos: { light: assetUrl(logo_light_path), dark: assetUrl(logo_dark_path) },
  }
}

const PAGE_SELECT = 'id, slug, kind, is_system, title, subtitle, hero, blocks, seo_description, is_published, updated_at'
type PageRow = { hero: Record<string, unknown>; blocks: Record<string, unknown>[] } & Record<string, unknown>

/** Page as the app reads it: camelCase, with each image resolved to `imageUrl`. */
function shapePage(row: PageRow) {
  const page = keysToCamel<Record<string, unknown> & { hero: Record<string, unknown>; blocks: Record<string, unknown>[] }>(row)
  page.hero = { ...page.hero, imageUrl: imageUrl(page.hero?.image) }
  page.blocks = (page.blocks ?? []).map((b) => (b.type === 'image' ? { ...b, imageUrl: imageUrl(b.image) } : b))
  return page
}

/** Hero and blocks from the client: drop derived fields, convert keys, check the outline (Postgres checks the rest). */
function pageContent(body: Record<string, unknown>) {
  const out: Record<string, unknown> = {}
  if ('hero' in body) {
    if (!body.hero || typeof body.hero !== 'object' || Array.isArray(body.hero)) throw new ApiError(400, '"hero" must be a JSON object')
    const { imageUrl: _u, ...hero } = body.hero as Record<string, unknown>
    out.hero = keysToSnake(hero)
  }
  if ('blocks' in body) {
    if (!Array.isArray(body.blocks)) throw new ApiError(400, '"blocks" must be a list')
    if (body.blocks.length > 30) throw new ApiError(400, 'A page can have at most 30 blocks')
    out.blocks = body.blocks.map((b, i) => {
      if (!b || typeof b !== 'object' || Array.isArray(b)) throw new ApiError(400, `Block ${i + 1} must be a JSON object`)
      const { imageUrl: _u, ...rest } = b as Record<string, unknown>
      return keysToSnake(rest)
    })
  }
  return out
}

function slugOf(value: unknown, field = 'slug'): string {
  if (typeof value !== 'string' || !SLUG.test(value) || value.length > 80) {
    throw new ApiError(400, `"${field}" must be lower-case words joined by hyphens, like gift-cards`)
  }
  return value
}

/** A unique-address clash reads as a sentence, not a constraint name. */
function slugTaken(err: PgError | null, what: string, slug: unknown) {
  if (err?.code === '23505') throw new ApiError(409, `Another ${what} already uses the address "${slug}"`)
  if (err) throw fromDb(err, what)
}

async function uploadBrandFile(c: Context, token: string, folder: 'logos' | 'pages' | 'blog') {
  if (!(c.req.header('Content-Type') ?? '').includes('multipart/form-data')) {
    throw new ApiError(400, 'Send the image as multipart/form-data with a "file" field')
  }
  const form = await c.req.parseBody()
  const file = form.file
  if (!(file instanceof File)) throw new ApiError(400, 'Add the image in a "file" field')
  const ext = PHOTO_TYPES[file.type]
  if (!ext) throw new ApiError(415, `Images must be JPEG, PNG, WebP or AVIF (this file is ${file.type || 'of an unknown type'}; SVG is not accepted)`)
  if (file.size > BRAND_MAX_BYTES) throw new ApiError(413, `Images can be at most 2 MB (this one is ${(file.size / 1048576).toFixed(1)} MB)`)
  const path = `${folder}/${crypto.randomUUID()}.${ext}`
  const up = await clientFor(token).storage.from(BRAND_BUCKET).upload(path, file, { contentType: file.type, upsert: false })
  if (up.error) {
    const status = Number((up.error as { statusCode?: string }).statusCode)
    if (status === 403 || /row-level security/i.test(up.error.message)) throw new ApiError(403, 'Only the main admin can upload brand images')
    if (status === 413) throw new ApiError(413, 'Images can be at most 2 MB')
    throw new ApiError(502, `Storage refused the upload: ${up.error.message}`)
  }
  return path
}

async function removeBrandFile(token: string, path: string | null | undefined) {
  if (!path) return
  const { error } = await clientFor(token).storage.from(BRAND_BUCKET).remove([path])
  if (error) console.error('Could not remove brand file', path, error.message)
}

// --- public ------------------------------------------------------------------

/**
 * Everything the public layout needs in one call: name, brand colours, logos, promo banner, footer,
 * contact details and the published pages' titles (app pages use them as headings).
 */
app.get('/site', async (c) => {
  const db = clientFor()
  const [site, pages, cfg] = await Promise.all([
    db.from('site_settings').select(SITE_SELECT).maybeSingle(),
    db.from('cms_pages').select('slug, kind, title, subtitle').order('slug'),
    readConfig(db),
  ])
  const row = must(site, 'site settings') as SiteRow | null
  if (!row) throw new ApiError(503, 'Site settings are missing: run the migrations')
  c.header('Cache-Control', CMS_CACHE)
  return c.json({ ...shapeSite(row), contact: cfg.contact, pages: keysToCamel(must(pages, 'pages')) })
})

app.get('/pages/:slug', async (c) => {
  const slug = slugOf(c.req.param('slug'))
  const row = must(await clientFor().from('cms_pages').select(PAGE_SELECT).eq('slug', slug).eq('kind', 'page').maybeSingle(), 'page') as PageRow | null
  if (!row) throw new ApiError(404, 'No page at this address (it may be unpublished)')
  c.header('Cache-Control', CMS_CACHE)
  return c.json(shapePage(row))
})

const POST_LIST_SELECT = 'id, slug, title, excerpt, cover_image, cover_alt, status, published_at, author_name, updated_at, ' +
  'category:blog_categories(id, slug, name)'
type PostRow = { cover_image: string | null } & Record<string, unknown>
const shapePost = (row: PostRow) => keysToCamel<Record<string, unknown>>({ ...row, cover_url: imageUrl(row.cover_image) })

/** The blog index: ?category=<slug>&page&pageSize → { items, total, page, pageSize, categories }. */
app.get('/blog', async (c) => {
  const db = clientFor()
  const page = intParam(c, 'page', 1, 1, 1000)
  const pageSize = intParam(c, 'pageSize', 9, 1, 30)
  const catSlug = textParam(c, 'category', 60)
  const cats = must(await db.from('blog_categories').select('id, slug, name, description, sort_order').order('sort_order').order('name'), 'categories') as
    { id: string; slug: string }[]
  const counts = must(await db.from('blog_posts').select('category_id'), 'posts') as { category_id: string | null }[]
  let category: { id: string } | undefined
  if (catSlug) {
    category = cats.find((x) => x.slug === catSlug)
    if (!category) throw new ApiError(404, `There is no blog category "${catSlug}"`)
  }
  let q = db.from('blog_posts').select(POST_LIST_SELECT, { count: 'exact' }).order('published_at', { ascending: false })
  if (category) q = q.eq('category_id', category.id)
  const from = (page - 1) * pageSize
  const res = await q.range(from, from + pageSize - 1)
  if (res.error) throw fromDb(res.error, 'posts')
  c.header('Cache-Control', CMS_CACHE)
  return c.json({
    items: (res.data as unknown as PostRow[]).map(shapePost), total: res.count ?? 0, page, pageSize,
    categories: keysToCamel(cats.map((x) => ({ ...x, posts: counts.filter((p) => p.category_id === x.id).length }))),
  })
})

app.get('/blog/:slug', async (c) => {
  const slug = slugOf(c.req.param('slug'))
  const db = clientFor()
  const row = must(await db.from('blog_posts').select(`${POST_LIST_SELECT}, body_html`).eq('slug', slug).maybeSingle(), 'post') as PostRow | null
  if (!row) throw new ApiError(404, 'No post at this address (it may not be published yet)')
  const more = must(await db.from('blog_posts').select(POST_LIST_SELECT).neq('slug', slug).order('published_at', { ascending: false }).limit(3), 'posts') as unknown as PostRow[]
  c.header('Cache-Control', CMS_CACHE)
  return c.json({ ...shapePost(row), more: more.map(shapePost) })
})

/**
 * The Contact form: POST { name, email, phone?, topic?, hotelId?, bookingReference?, message, clientId?, website }.
 * `website` is a field people never see: a bot that fills it gets the same answer and nothing is stored.
 * Postgres limits messages per email and per browser (429).
 */
app.post('/enquiries', async (c) => {
  const body = await jsonBody(c)
  onlyFields(body, ['name', 'email', 'phone', 'topic', 'hotelId', 'bookingReference', 'message', 'clientId', 'website'])
  if (typeof body.website === 'string' && body.website.trim()) return c.json({ received: true }, 201)
  const name = MAX_TEXT(body.name, 'name', 80)?.trim()
  if (!name) throw new ApiError(400, 'Add your name')
  const email = MAX_TEXT(body.email, 'email', 254)?.trim().toLowerCase()
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new ApiError(400, 'Add an email address we can reply to')
  const phone = MAX_TEXT(body.phone, 'phone', 30)?.trim() || null
  const topic = body.topic === undefined ? 'other' : body.topic
  if (typeof topic !== 'string' || !(ENQUIRY_TOPICS as readonly string[]).includes(topic)) {
    throw new ApiError(400, `"topic" must be one of: ${ENQUIRY_TOPICS.join(', ')}`)
  }
  const hotelId = body.hotelId === undefined || body.hotelId === null || body.hotelId === '' ? null : body.hotelId
  if (hotelId !== null && (typeof hotelId !== 'string' || !UUID.test(hotelId))) throw new ApiError(400, '"hotelId" must be a hotel id')
  const ref = MAX_TEXT(body.bookingReference, 'bookingReference', 20)?.trim().toUpperCase() || null
  if (ref && !BOOKING_REF.test(ref)) throw new ApiError(400, 'A booking reference looks like RV-1A2B3C4D')
  const message = MAX_TEXT(body.message, 'message', 4000)?.trim() ?? ''
  if (message.length < 10) throw new ApiError(400, 'Write a message of at least 10 characters')
  const clientId = clientIdFrom(body.clientId, false)
  const auth = await verifyUserToken(c)
  const res = await clientFor(auth?.token).rpc('submit_enquiry', {
    p_name: name, p_email: email, p_message: message, p_topic: topic, p_phone: phone, p_hotel: hotelId,
    p_reference: ref, p_client_id: clientId,
  })
  must(res, 'message')
  return c.json({ received: true }, 201)
})

// --- admin: site ---------------------------------------------------------------

app.get('/admin/site', async (c) => {
  const { db } = await requireMainAdmin(c, 'edit the brand and content')
  const row = must(await db.from('site_settings').select(SITE_SELECT).maybeSingle(), 'site settings') as SiteRow | null
  if (!row) throw new ApiError(503, 'Site settings are missing: run the migrations')
  return c.json(shapeSite(row))
})

app.patch('/admin/site', async (c) => {
  const { db } = await requireMainAdmin(c, 'edit the brand and content')
  const raw = await jsonBody(c)
  const body = readFieldsFrom(raw, {
    siteName: { kind: 'text', max: 40, min: 1 },
    tagline: { kind: 'text', max: 160 },
    brand: { kind: 'object' },
    promo: { kind: 'object' },
    footer: { kind: 'object' },
  })
  const patch: Record<string, unknown> = {}
  if ('siteName' in body) patch.site_name = body.siteName
  if ('tagline' in body) patch.tagline = body.tagline
  if ('brand' in body) {
    const b = body.brand as Record<string, Record<string, unknown>>
    const clean: Record<string, Record<string, string>> = {}
    for (const mode of ['light', 'dark'] as const) {
      const set = b[mode]
      if (!set || typeof set !== 'object') throw new ApiError(400, `"brand.${mode}" is required`)
      clean[mode] = {}
      for (const k of BRAND_KEYS) {
        const v = set[k]
        if (typeof v !== 'string' || !HEX.test(v)) throw new ApiError(400, `"brand.${mode}.${k}" must be a colour like #1e293b`)
        clean[mode][k] = v.toLowerCase()
      }
    }
    patch.brand = clean
  }
  if ('promo' in body) patch.promo = keysToSnake(body.promo)
  if ('footer' in body) patch.footer = keysToSnake(body.footer)
  const res = await db.from('site_settings').update(patch).eq('id', true).select(SITE_SELECT).maybeSingle()
  const row = must(res, 'site settings') as SiteRow | null
  if (!row) throw new ApiError(404, 'Site settings are missing: run the migrations')
  return c.json(shapeSite(row))
})

/** Upload the logo for light or dark mode (replaces the old file). */
app.post('/admin/site/logos/:mode', async (c) => {
  const mode = c.req.param('mode')
  if (mode !== 'light' && mode !== 'dark') throw new ApiError(400, 'The logo mode is light or dark')
  const { db, token } = await requireMainAdmin(c, 'change the logo')
  const before = must(await db.from('site_settings').select(`logo_${mode}_path`).maybeSingle(), 'site settings') as Record<string, string | null> | null
  const path = await uploadBrandFile(c, token, 'logos')
  const res = await db.from('site_settings').update({ [`logo_${mode}_path`]: path }).eq('id', true).select(SITE_SELECT).maybeSingle()
  if (res.error) {
    await removeBrandFile(token, path)
    throw fromDb(res.error, 'logo')
  }
  await removeBrandFile(token, before?.[`logo_${mode}_path`])
  return c.json(shapeSite(res.data as SiteRow), 201)
})

/** Go back to the built-in logo for one mode. */
app.delete('/admin/site/logos/:mode', async (c) => {
  const mode = c.req.param('mode')
  if (mode !== 'light' && mode !== 'dark') throw new ApiError(400, 'The logo mode is light or dark')
  const { db, token } = await requireMainAdmin(c, 'change the logo')
  const before = must(await db.from('site_settings').select(`logo_${mode}_path`).maybeSingle(), 'site settings') as Record<string, string | null> | null
  const row = must(await db.from('site_settings').update({ [`logo_${mode}_path`]: null }).eq('id', true).select(SITE_SELECT).maybeSingle(), 'logo') as SiteRow
  await removeBrandFile(token, before?.[`logo_${mode}_path`])
  return c.json(shapeSite(row))
})

/** An image for a page or a post: multipart { file, folder: pages | blog } → { path, url }. */
app.post('/admin/assets', async (c) => {
  const { token } = await requireMainAdmin(c, 'upload images')
  const folder = c.req.query('folder')
  if (folder !== 'pages' && folder !== 'blog') throw new ApiError(400, '?folder= must be pages or blog')
  const path = await uploadBrandFile(c, token, folder)
  return c.json({ path, url: assetUrl(path) }, 201)
})

// --- admin: pages ---------------------------------------------------------------

const PAGE_FIELDS: Record<string, FieldSpec> = {
  slug: { kind: 'text', max: 60, min: 1 },
  title: { kind: 'text', max: 120, min: 1 },
  subtitle: { kind: 'text', max: 300 },
  seoDescription: { kind: 'text', max: 300 },
  isPublished: { kind: 'bool' },
}

function pageBody(raw: Record<string, unknown>, required: string[]) {
  const { hero, blocks, ...rest } = raw
  const fields = Object.keys(rest).length || required.length ? readFieldsFrom(rest, PAGE_FIELDS, required) : {}
  if ('slug' in fields) slugOf(fields.slug)
  const content = pageContent({ ...(hero !== undefined ? { hero } : {}), ...(blocks !== undefined ? { blocks } : {}) })
  const row = { ...keysToSnake<Record<string, unknown>>(fields), ...content }
  if (!Object.keys(row).length) throw new ApiError(400, 'Nothing to update: send at least one field')
  return row
}

app.get('/admin/pages', async (c) => {
  const { db } = await requireMainAdmin(c, 'edit pages')
  const rows = must(await db.from('cms_pages').select('id, slug, kind, is_system, title, subtitle, is_published, updated_at')
    .order('kind').order('slug'), 'pages')
  return c.json({ items: keysToCamel(rows) })
})

app.get('/admin/pages/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Page id must be a UUID')
  const { db } = await requireMainAdmin(c, 'edit pages')
  const row = must(await db.from('cms_pages').select(PAGE_SELECT).eq('id', id).maybeSingle(), 'page') as PageRow | null
  if (!row) throw new ApiError(404, 'Page not found')
  return c.json(shapePage(row))
})

app.post('/admin/pages', async (c) => {
  const { db } = await requireMainAdmin(c, 'add pages')
  const row = pageBody(await jsonBody(c), ['slug', 'title'])
  const res = await db.from('cms_pages').insert({ ...row, kind: 'page' }).select(PAGE_SELECT).single()
  slugTaken(res.error, 'page', row.slug)
  return c.json(shapePage(res.data as PageRow), 201)
})

app.patch('/admin/pages/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Page id must be a UUID')
  const { db } = await requireMainAdmin(c, 'edit pages')
  const row = pageBody(await jsonBody(c), [])
  const res = await db.from('cms_pages').update(row).eq('id', id).select(PAGE_SELECT).maybeSingle()
  slugTaken(res.error, 'page', row.slug)
  if (!res.data) throw new ApiError(404, 'Page not found')
  return c.json(shapePage(res.data as PageRow))
})

app.delete('/admin/pages/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Page id must be a UUID')
  const { db } = await requireMainAdmin(c, 'delete pages')
  const gone = must(await db.from('cms_pages').delete().eq('id', id).select('id'), 'page') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Page not found (it may already have been deleted)')
  return c.body(null, 204)
})

// --- admin: blog ------------------------------------------------------------------

const POST_FIELDS: Record<string, FieldSpec> = {
  slug: { kind: 'text', max: 80, min: 1 },
  title: { kind: 'text', max: 160, min: 1 },
  excerpt: { kind: 'text', max: 300 },
  bodyHtml: { kind: 'text', max: 50000 },
  coverImage: { kind: 'text', max: 2000, nullable: true },
  coverAlt: { kind: 'text', max: 200 },
  categoryId: { kind: 'text', max: 36, nullable: true },
  status: { kind: 'enum', values: ['draft', 'published'] },
  publishedAt: { kind: 'text', max: 40, nullable: true },
  authorName: { kind: 'text', max: 80 },
}

function postBody(raw: Record<string, unknown>, required: string[]) {
  const f = readFieldsFrom(raw, POST_FIELDS, required)
  if (typeof f.slug === 'string') slugOf(f.slug)
  if (typeof f.categoryId === 'string' && !UUID.test(f.categoryId)) throw new ApiError(400, '"categoryId" must be a category id')
  if (typeof f.publishedAt === 'string' && Number.isNaN(Date.parse(f.publishedAt))) {
    throw new ApiError(400, '"publishedAt" must be a date and time like 2027-01-31T09:00:00Z')
  }
  return keysToSnake<Record<string, unknown>>(f)
}

app.get('/admin/blog', async (c) => {
  const { db } = await requireMainAdmin(c, 'edit the blog')
  const [posts, cats] = await Promise.all([
    db.from('blog_posts').select(POST_LIST_SELECT).order('status').order('published_at', { ascending: false, nullsFirst: true }),
    db.from('blog_categories').select('id, slug, name, description, sort_order').order('sort_order').order('name'),
  ])
  const list = must(posts, 'posts') as unknown as PostRow[]
  const categories = (must(cats, 'categories') as { id: string }[]).map((x) => ({
    ...x, posts: list.filter((p) => (p.category as { id: string } | null)?.id === x.id).length,
  }))
  return c.json({ items: list.map(shapePost), categories: keysToCamel(categories) })
})

app.get('/admin/blog/posts/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Post id must be a UUID')
  const { db } = await requireMainAdmin(c, 'edit the blog')
  const row = must(await db.from('blog_posts').select(`${POST_LIST_SELECT}, body_html`).eq('id', id).maybeSingle(), 'post') as PostRow | null
  if (!row) throw new ApiError(404, 'Post not found')
  return c.json(shapePost(row))
})

app.post('/admin/blog/posts', async (c) => {
  const { db } = await requireMainAdmin(c, 'write blog posts')
  const row = postBody(await jsonBody(c), ['slug', 'title'])
  const res = await db.from('blog_posts').insert(row).select(`${POST_LIST_SELECT}, body_html`).single()
  slugTaken(res.error, 'post', row.slug)
  return c.json(shapePost(res.data as PostRow), 201)
})

app.patch('/admin/blog/posts/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Post id must be a UUID')
  const { db } = await requireMainAdmin(c, 'edit blog posts')
  const row = postBody(await jsonBody(c), [])
  const res = await db.from('blog_posts').update(row).eq('id', id).select(`${POST_LIST_SELECT}, body_html`).maybeSingle()
  slugTaken(res.error, 'post', row.slug)
  if (!res.data) throw new ApiError(404, 'Post not found')
  return c.json(shapePost(res.data as PostRow))
})

app.delete('/admin/blog/posts/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Post id must be a UUID')
  const { db } = await requireMainAdmin(c, 'delete blog posts')
  const gone = must(await db.from('blog_posts').delete().eq('id', id).select('id'), 'post') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Post not found (it may already have been deleted)')
  return c.body(null, 204)
})

const CATEGORY_FIELDS: Record<string, FieldSpec> = {
  slug: { kind: 'text', max: 60, min: 1 },
  name: { kind: 'text', max: 60, min: 1 },
  description: { kind: 'text', max: 300 },
  sortOrder: { kind: 'int', min: 0, max: 999 },
}

app.post('/admin/blog/categories', async (c) => {
  const { db } = await requireMainAdmin(c, 'edit blog categories')
  const f = readFieldsFrom(await jsonBody(c), CATEGORY_FIELDS, ['name'])
  const slug = slugOf(f.slug ?? slugify(String(f.name)))
  const res = await db.from('blog_categories').insert({ ...keysToSnake<Record<string, unknown>>(f), slug })
    .select('id, slug, name, description, sort_order').single()
  if (res.error?.code === '23505') throw new ApiError(409, `A category called "${f.name}" (or with the address "${slug}") already exists`)
  if (res.error) throw fromDb(res.error, 'category')
  return c.json(keysToCamel(res.data), 201)
})

app.patch('/admin/blog/categories/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Category id must be a UUID')
  const { db } = await requireMainAdmin(c, 'edit blog categories')
  const f = readFieldsFrom(await jsonBody(c), CATEGORY_FIELDS)
  if (typeof f.slug === 'string') slugOf(f.slug)
  const res = await db.from('blog_categories').update(keysToSnake<Record<string, unknown>>(f)).eq('id', id).select('id, slug, name, description, sort_order').maybeSingle()
  if (res.error?.code === '23505') throw new ApiError(409, 'Another category already has that name or address')
  if (res.error) throw fromDb(res.error, 'category')
  if (!res.data) throw new ApiError(404, 'Category not found')
  return c.json(keysToCamel(res.data))
})

/** Deleting a category keeps its posts (they become uncategorised). */
app.delete('/admin/blog/categories/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Category id must be a UUID')
  const { db } = await requireMainAdmin(c, 'edit blog categories')
  const gone = must(await db.from('blog_categories').delete().eq('id', id).select('id'), 'category') as { id: string }[]
  if (!gone.length) throw new ApiError(404, 'Category not found (it may already have been deleted)')
  return c.body(null, 204)
})

// --- admin: enquiries ------------------------------------------------------------

const ENQUIRY_SELECT = 'id, name, email, phone, topic, hotel_id, booking_reference, message, status, user_id, handled_by, handled_at, created_at, ' +
  'hotel:hotels(name)'

/** The inbox (RLS: the main admin sees all, hotel admins those about their hotels). ?status=open|all|new|read|replied|archived */
app.get('/admin/enquiries', async (c) => {
  const { db, role } = await requireStaff(c)
  const status = enumParam(c, 'status', ['open', 'all', ...ENQUIRY_STATUSES] as const, 'open')
  const page = intParam(c, 'page', 1, 1, 1000)
  const pageSize = intParam(c, 'pageSize', 20, 1, 100)
  let q = db.from('contact_enquiries').select(ENQUIRY_SELECT, { count: 'exact' }).order('created_at', { ascending: false })
  if (status === 'open') q = q.in('status', ['new', 'read'])
  else if (status !== 'all') q = q.eq('status', status)
  const from = (page - 1) * pageSize
  const res = await q.range(from, from + pageSize - 1)
  if (res.error) throw fromDb(res.error, 'messages')
  const counts = Object.fromEntries(await Promise.all(ENQUIRY_STATUSES.map(async (s) => {
    const r = await db.from('contact_enquiries').select('id', { count: 'exact', head: true }).eq('status', s)
    if (r.error) throw fromDb(r.error, 'messages')
    return [s, r.count ?? 0] as const
  })))
  const items = (res.data as unknown as Record<string, unknown>[]).map(({ hotel, ...e }) => ({ ...e, hotel_name: (hotel as { name: string } | null)?.name ?? null }))
  return c.json({ items: keysToCamel(items), total: res.count ?? 0, page, pageSize, counts, scope: role === 'main_admin' ? 'all' : 'hotels' })
})

app.patch('/admin/enquiries/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Message id must be a UUID')
  const { db } = await requireStaff(c)
  const { status } = await readFields(c, { status: { kind: 'enum', values: ENQUIRY_STATUSES } }, ['status'])
  const res = await db.from('contact_enquiries').update({ status }).eq('id', id).select(ENQUIRY_SELECT).maybeSingle()
  if (res.error) throw fromDb(res.error, 'message')
  if (!res.data) throw new ApiError(404, 'Message not found (or it is about a property you do not manage)')
  const { hotel, ...e } = res.data as unknown as Record<string, unknown>
  return c.json(keysToCamel({ ...e, hotel_name: (hotel as { name: string } | null)?.name ?? null }))
})

export { app }

// Tests import this module with SERVER_NO_LISTEN=1 and call app.fetch directly.
if (env('SERVER_NO_LISTEN') !== '1') Deno.serve(app.fetch)
