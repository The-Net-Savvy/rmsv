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

export const VERSION = '0.4.0'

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

// --- update my profile ---------------------------------------------------------

/** Editable customer profile fields and their maximum lengths. Email and tier are not editable here. */
const PROFILE_FIELDS = { fullName: 80, phone: 30, addressLine: 160, city: 80, state: 80, postalCode: 20, country: 80 } as const

app.patch('/me', async (c) => {
  const { user, token } = await requireUser(c)
  const body = await jsonBody(c)
  onlyFields(body, Object.keys(PROFILE_FIELDS))

  const patch: Record<string, string | null> = {}
  for (const [field, max] of Object.entries(PROFILE_FIELDS)) {
    if (!(field in body)) continue
    const v = body[field]
    if (v !== null && typeof v !== 'string') throw new ApiError(400, `"${field}" must be text or null`)
    const text = typeof v === 'string' ? v.trim() : ''
    if (text.length > max) throw new ApiError(400, `"${field}" is too long (max ${max} characters)`)
    patch[field] = text || null
  }
  if (!Object.keys(patch).length) throw new ApiError(400, 'Nothing to update: send at least one profile field')
  if ('fullName' in patch && !patch.fullName) throw new ApiError(400, 'Full name cannot be empty')
  if (patch.phone && digitCount(patch.phone) < 7) throw new ApiError(400, 'Phone number needs at least 7 digits')

  const role = await getUserRole(user.id)
  if (role === 'main_admin' || role === 'hotel_admin') throw new ApiError(403, 'Staff profiles are managed in the admin panel, not here')
  if (!role) throw new ApiError(404, 'This account has no guest profile yet')

  const row = must(await clientFor(token).from('users').update(keysToSnake<Record<string, string | null>>(patch)).eq('id', user.id).select('*').single(), 'profile')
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

const ADMIN_ROOM_SELECT = 'id, hotel_id, room_number, floor, status, is_active, created_at, ' +
  'room_type:room_types(id, name, description, base_price, max_adults, max_children, beds, size_sqm, images, ' +
  'amenities:room_type_amenities(amenity:amenities(name, sort_order)), ' +
  'hotel:hotels(id, slug, name, city, country, cover_image, star_rating))'

type Row = Record<string, unknown>
interface RawRoom extends Row {
  room_number: string
  room_type: Row & { amenities: { amenity: { name: string; sort_order: number } }[]; hotel: Row & { id: string; name: string } }
}

/** Average review rating per hotel, from the hotels_full view. */
async function hotelRatings(db: SupabaseClient): Promise<Map<string, number | null>> {
  const rows = must(await db.from('hotels_full').select('id, rating'), 'hotel ratings') as { id: string; rating: number | null }[]
  return new Map(rows.map((r) => [r.id, r.rating]))
}

function shapeAdminRoom(raw: RawRoom, ratings: Map<string, number | null>) {
  const { room_type: rt, ...room } = raw
  const { amenities, hotel, ...type } = rt
  return {
    ...room,
    hotel: { ...hotel, rating: ratings.get(hotel.id) ?? null },
    room_type: {
      ...type,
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
  if (!row) throw new ApiError(404, 'Room not found (or it belongs to a hotel you do not manage)')
  return c.json(keysToCamel(shapeAdminRoom(row, ratings)))
})

const ROOM_STATUSES = ['available', 'maintenance'] as const

/** Until the admin panel (Stage 14), staff can only switch a room in and out of maintenance. */
app.patch('/admin/rooms/:id', async (c) => {
  const id = c.req.param('id')
  if (!UUID.test(id)) throw new ApiError(400, 'Room id must be a UUID')
  const { db } = await requireStaff(c)
  const body = await jsonBody(c)
  onlyFields(body, ['status'])
  if (!ROOM_STATUSES.includes(body.status as typeof ROOM_STATUSES[number])) {
    throw new ApiError(400, `"status" must be one of: ${ROOM_STATUSES.join(', ')}`)
  }
  const res = await db.from('rooms').update({ status: body.status }).eq('id', id).select(ADMIN_ROOM_SELECT).maybeSingle()
  const row = must(res, 'room') as unknown as RawRoom | null
  if (!row) throw new ApiError(404, 'Room not found (or it belongs to a hotel you do not manage)')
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
  'adults, children, status_id, total, currency, notes, checked_in_at, checked_out_at, created_at, ' +
  `user:users(id, full_name, email, phone, tier, created_at), room:rooms(${ADMIN_ROOM_SELECT})`

interface RawBooking extends Row {
  status_id: number
  checked_in_at: string | null
  guest_name: string
  guest_email: string
  guest_phone: string | null
  created_at: string
  user: (Row & { id: string }) | null
  room: RawRoom
}

/** Guests are registered users, or (for bookings made without an account) the booking's contact details. */
const contactGuestId = (email: string) => `contact:${email.toLowerCase()}`

function shapeBooking(raw: RawBooking, ratings: Map<string, number | null>) {
  const { user, room, ...b } = raw
  const guest = user
    ? { ...user, registered: true }
    : {
      id: contactGuestId(b.guest_email), full_name: b.guest_name, email: b.guest_email, phone: b.guest_phone,
      tier: 'member', created_at: b.created_at, registered: false,
    }
  return { ...b, guest_id: guest.id, status: deskStatus(raw), room: shapeAdminRoom(room, ratings), guest }
}

app.get('/admin/bookings', async (c) => {
  const { db } = await requireStaff(c)
  // Failed and expired checkouts never held a room; they appear in the admin panel's payment views (Stage 14).
  const [rows, ratings] = await Promise.all([
    db.from('bookings').select(BOOKING_SELECT).in('status_id', [1, 2, 3, 4]).order('check_in', { ascending: false }),
    hotelRatings(db),
  ])
  const items = (must(rows, 'bookings') as unknown as RawBooking[]).map((b) => shapeBooking(b, ratings))
  return c.json(keysToCamel({ items }))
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
  if (!current) throw new ApiError(404, 'Booking not found (or it belongs to a hotel you do not manage)')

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
  return c.json(keysToCamel(shapeBooking(must(updated, 'booking') as unknown as RawBooking, ratings)))
})

// --- guests -----------------------------------------------------------------------

app.get('/admin/guests', async (c) => {
  const { db } = await requireStaff(c)
  const [users, contacts] = await Promise.all([
    db.from('users').select('id, full_name, email, phone, tier, created_at'),
    db.from('bookings').select('guest_name, guest_email, guest_phone, created_at').is('user_id', null).order('created_at'),
  ])
  const registered = (must(users, 'guests') as (Row & { email: string; full_name: string })[]).map((u) => ({ ...u, registered: true }))
  const seen = new Set(registered.map((u) => u.email.toLowerCase()))
  const walkIns: Row[] = []
  for (const b of must(contacts, 'guests') as { guest_name: string; guest_email: string; guest_phone: string | null; created_at: string }[]) {
    const key = b.guest_email.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    walkIns.push({
      id: contactGuestId(b.guest_email), full_name: b.guest_name, email: b.guest_email, phone: b.guest_phone,
      tier: 'member', created_at: b.created_at, registered: false,
    })
  }
  const items = [...registered, ...walkIns].sort((a, b) => String(a.full_name).localeCompare(String(b.full_name)))
  return c.json(keysToCamel({ items }))
})

export { app }

// Tests import this module with SERVER_NO_LISTEN=1 and call app.fetch directly.
if (env('SERVER_NO_LISTEN') !== '1') Deno.serve(app.fetch)
