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

export const VERSION = '0.3.0'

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
const ANON_KEY = env('SUPABASE_ANON_KEY') ?? firstKey('SUPABASE_PUBLISHABLE_KEYS')!
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY') ?? firstKey('SUPABASE_SECRET_KEYS')!
const ALLOWED_ORIGINS = (env('ALLOWED_ORIGINS') ?? 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',').map((o) => o.trim()).filter(Boolean)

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
  constructor(public status: 400 | 401 | 403 | 404 | 405 | 409 | 422 | 429 | 500 | 502 | 503, message: string) {
    super(message)
  }
}

interface PgError { code?: string; message?: string; details?: string | null; hint?: string | null }

/** Turn a PostgREST/Postgres error into an ApiError that says what actually went wrong. */
function fromDb(err: PgError, what = 'record'): ApiError {
  switch (err.code) {
    case 'PGRST116': return new ApiError(404, `${what[0]!.toUpperCase()}${what.slice(1)} not found`)
    case '42501': return new ApiError(403, `You don't have permission to access this ${what}`)
    case '23505': return new ApiError(409, `A ${what} with these details already exists`)
    case '23P01': return new ApiError(409, 'Those dates overlap an existing booking for this room')
    case '23503': return new ApiError(409, `This ${what} refers to something that doesn't exist or is still in use`)
    case '23514':
    case '22P02':
    case '22007':
    case '22008': return new ApiError(400, `Invalid ${what}: ${err.message ?? 'bad value'}`)
    case 'PGRST301':
    case 'PGRST302': return new ApiError(401, 'Your session has expired. Sign in again.')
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

app.use('*', cors({
  origin: (origin) => (ALLOWED_ORIGINS.includes('*') || ALLOWED_ORIGINS.includes(origin) ? origin : null),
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

app.get('/health', async (c) => {
  const db = await admin.from('reservation_statuses').select('id', { count: 'exact', head: true })
  return c.json({ status: db.error ? 'degraded' : 'ok', version: VERSION, database: db.error ? 'unreachable' : 'ok' }, db.error ? 503 : 200)
})

// --- who am I --------------------------------------------------------------

app.get('/me', async (c) => {
  const { user, token } = await requireUser(c)
  const role = await getUserRole(user.id)
  const db = clientFor(token)
  const profile = role === 'user'
    ? must(await db.from('users').select('*').eq('id', user.id).single(), 'profile')
    : role
      ? must(await db.from('admins').select('*').eq('id', user.id).single(), 'profile')
      : null
  const hotelIds = role === 'hotel_admin'
    ? (must(await db.from('admin_hotels').select('hotel_id').eq('admin_id', user.id), 'hotel scope') as { hotel_id: string }[]).map((r) => r.hotel_id)
    : undefined
  return c.json(keysToCamel({ user: { id: user.id, email: user.email ?? null }, role, profile, hotel_ids: hotelIds ?? null }))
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
        app_metadata: { seeded: true },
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

const HOTEL_SORTS = ['name', 'price_asc', 'price_desc', 'rating'] as const

app.get('/hotels', async (c) => {
  const auth = await verifyUserToken(c)
  const page = intParam(c, 'page', 1, 1, 10_000)
  const pageSize = intParam(c, 'pageSize', 12, 1, 50)
  const sort = enumParam(c, 'sort', HOTEL_SORTS, 'name')
  const q = textParam(c, 'q')
  const city = textParam(c, 'city')
  const country = textParam(c, 'country')
  const minPrice = c.req.query('minPrice') ? intParam(c, 'minPrice', 0, 0, 1_000_000) : undefined
  const maxPrice = c.req.query('maxPrice') ? intParam(c, 'maxPrice', 0, 0, 1_000_000) : undefined

  const db = clientFor(auth?.token)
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
  const items = must(res, 'hotels')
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

const ROOM_TYPE_SELECT = '*, amenities:room_type_amenities(amenity:amenities(id, code, name, icon)), rooms(count)'

/** Flatten PostgREST's nested shapes into what the client wants. */
function shapeRoomType(rt: Record<string, unknown>) {
  const { amenities, rooms, ...rest } = rt as { amenities?: { amenity: unknown }[]; rooms?: { count: number }[] }
  return { ...rest, amenities: (amenities ?? []).map((a) => a.amenity), room_count: rooms?.[0]?.count ?? 0 }
}

app.get('/hotels/:idOrSlug', async (c) => {
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const hotel = await findHotel(db, c.req.param('idOrSlug'))

  const [amenities, roomTypes, services] = await Promise.all([
    db.from('hotel_amenities').select('amenity:amenities(id, code, name, icon, sort_order)').eq('hotel_id', hotel.id),
    db.from('room_types').select(ROOM_TYPE_SELECT).eq('hotel_id', hotel.id).eq('is_active', true).order('base_price'),
    db.from('services').select('id, name, description, price, pricing').eq('hotel_id', hotel.id).eq('is_active', true).order('price'),
  ])

  const amenityList = (must(amenities, 'amenities') as unknown as { amenity: { sort_order: number } }[])
    .map((a) => a.amenity)
    .sort((a, b) => a.sort_order - b.sort_order)

  return c.json(keysToCamel({
    ...hotel,
    amenities: amenityList,
    room_types: (must(roomTypes, 'room types') as Record<string, unknown>[]).map(shapeRoomType),
    services: must(services, 'services'),
  }))
})

app.get('/hotels/:idOrSlug/room-types', async (c) => {
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const hotel = await findHotel(db, c.req.param('idOrSlug'))
  const rows = must(await db.from('room_types').select(ROOM_TYPE_SELECT).eq('hotel_id', hotel.id).eq('is_active', true).order('base_price'), 'room types')
  return c.json(keysToCamel({ items: (rows as Record<string, unknown>[]).map(shapeRoomType) }))
})

app.get('/room-types/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room type id must be a UUID')
  const auth = await verifyUserToken(c)
  const db = clientFor(auth?.token)
  const res = await db.from('room_types')
    .select(`${ROOM_TYPE_SELECT}, hotel:hotels(id, slug, name, city, country, star_rating, cover_image)`)
    .eq('id', id).maybeSingle()
  const row = must(res, 'room type') as Record<string, unknown> | null
  if (!row) throw new ApiError(404, 'Room type not found')
  return c.json(keysToCamel(shapeRoomType(row)))
})

app.get('/amenities', async (c) => {
  const scope = enumParam(c, 'scope', ['hotel', 'room', 'all'] as const, 'all')
  let query = clientFor().from('amenities').select('id, code, name, icon, scope, sort_order').order('sort_order')
  if (scope !== 'all') query = query.in('scope', [scope, 'both'])
  return c.json(keysToCamel({ items: must(await query, 'amenities') }))
})

export { app }

// Tests import this module with SERVER_NO_LISTEN=1 and call app.fetch directly.
if (env('SERVER_NO_LISTEN') !== '1') Deno.serve(app.fetch)
