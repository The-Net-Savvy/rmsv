// End-to-end checks for the `server` Edge Function against a running local stack.
//
//   supabase start
//   supabase functions serve --env-file supabase/functions/.env
//   npm run api:test
//
// API_URL and ANON_KEY are read from `supabase status -o env` unless set in the environment.
// Calls POST /seed (idempotent) and signs in as the seeded admin and guest.

import { execSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdirSync } from 'node:fs'

function stackEnv() {
  if (process.env.API_URL && process.env.ANON_KEY) return { API_URL: process.env.API_URL, ANON_KEY: process.env.ANON_KEY, SERVICE_KEY: process.env.SERVICE_ROLE_KEY }
  const out = execSync('supabase status -o env', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const get = (k) => out.match(new RegExp(`^${k}="?([^"\\n]*)"?`, 'm'))?.[1]
  return { API_URL: get('API_URL'), ANON_KEY: get('ANON_KEY'), SERVICE_KEY: get('SERVICE_ROLE_KEY') }
}
const { API_URL, ANON_KEY, SERVICE_KEY } = stackEnv()
if (!API_URL || !ANON_KEY) throw new Error('Could not find API_URL / ANON_KEY. Is `supabase start` running?')
const BASE = `${API_URL}/functions/v1/server`
const ADMIN = { email: process.env.SEED_ADMIN_EMAIL ?? 'admin@roomsville.test', password: process.env.SEED_ADMIN_PASSWORD ?? 'roomsville-admin' }
const GUEST = { email: process.env.SEED_USER_EMAIL ?? 'guest@roomsville.test', password: process.env.SEED_USER_PASSWORD ?? 'roomsville-guest' }

let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) passed++
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
  console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

async function call(path, { method = 'GET', token = ANON_KEY, headers = {}, body, json: payload } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      apikey: ANON_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(payload !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers,
    },
    body: payload !== undefined ? JSON.stringify(payload) : body,
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}
const isErr = (r, status, re) => r.status === status && typeof r.json?.error === 'string' && Object.keys(r.json).length === 1 && (!re || re.test(r.json.error))
const show = (r) => `${r.status} ${JSON.stringify(r.json).slice(0, 160)}`
/** Reopen a confirmation: the email travels in the body, never in the URL (Stage 17). */
const lookup = (reference, email, token) => call('/bookings/lookup', { method: 'POST', token, json: { reference, email } })

/** Every row of a paged staff list (Stage 17), as the last answer with all the items. */
async function listAll(path, token) {
  const items = []
  for (let page = 1; ; page++) {
    const r = await call(path, { method: 'POST', token, json: { page, pageSize: 100 } })
    if (r.status !== 200) return r
    items.push(...r.json.items)
    if (page * 100 >= r.json.total) return { ...r, json: { ...r.json, items } }
  }
}

async function signIn({ email, password }) {
  const res = await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  })
  const j = await res.json()
  if (!j.access_token) throw new Error(`Sign-in failed for ${email}: ${j.error_description ?? j.msg ?? res.status}`)
  return j.access_token
}

/**
 * A guest signs up the way the register page does. Since Stage 18.4 the local stack confirms email (as
 * hosted projects do), so the account is confirmed through the admin API, then signs in.
 */
async function signUpConfirmed(email, password, data) {
  const res = await fetch(`${API_URL}/auth/v1/signup`, {
    method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, data }),
  }).then((x) => x.json())
  const id = res.user?.id ?? res.id
  let token = res.access_token ?? res.session?.access_token
  if (id && !token && SERVICE_KEY) {
    await fetch(`${API_URL}/auth/v1/admin/users/${id}`, { method: 'PUT', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email_confirm: true }) })
    token = await signIn({ email, password })
  }
  return { id, token, raw: res }
}

// --- health, routing, CORS ----------------------------------------------------------
let r = await call('/health')
check('GET /health → 200 ok with version', r.status === 200 && r.json.status === 'ok' && /^\d+\.\d+\.\d+$/.test(r.json.version), show(r))
{
  // Stage 16: the newest applied migration, so npm run env:check can spot a stale project.
  const files = readdirSync(new URL('../migrations/', import.meta.url)).filter((f) => /^\d{14}_.+\.sql$/.test(f)).sort()
  check('Stage 16 GET /health names the newest applied migration (this checkout\'s newest file)', r.json.migration === files.at(-1).slice(0, 14)
    && r.json.migrations === files.length, show(r))
}
check('18.14 GET /health says whether the scheduled jobs run', ['off', 'ok', 'late'].includes(r.json.jobs), show(r))
r = await call('/nope')
check('unknown endpoint → 404 { error }', isErr(r, 404, /No such endpoint: GET \/server\/nope/), show(r))
r = await call('/hotels', { method: 'DELETE' })
check('wrong method → 404 { error } naming the method', isErr(r, 404, /DELETE/), show(r))
// Locally, Supabase's Kong gateway answers CORS itself with "*", so the function's own CORS rules
// can't be observed here; they're covered by supabase/functions/server/index.test.ts.
r = await call('/hotels', { method: 'OPTIONS', headers: { Origin: 'http://localhost:5173', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,apikey' } })
if (r.headers.get('access-control-allow-origin') === '*') {
  console.log('- CORS: answered by the local gateway ("*"); see npm run functions:test')
} else {
  check('CORS preflight allows the dev origin', r.status === 204 && r.headers.get('access-control-allow-origin') === 'http://localhost:5173', `${r.status} ${r.headers.get('access-control-allow-origin')}`)
  r = await call('/hotels', { headers: { Origin: 'https://evil.example' } })
  check('CORS does not allow an unknown origin', !r.headers.get('access-control-allow-origin'), r.headers.get('access-control-allow-origin') ?? '')
}

// --- seed ------------------------------------------------------------------------------
const seed1 = await call('/seed', { method: 'POST' })
check('POST /seed → 200/201 with created + existing', [200, 201].includes(seed1.status) && Array.isArray(seed1.json.created) && Array.isArray(seed1.json.existing), show(seed1))
check('seed response never contains passwords', !JSON.stringify(seed1.json).includes(ADMIN.password) && !JSON.stringify(seed1.json).includes(GUEST.password))
const seed2 = await call('/seed', { method: 'POST' })
check('POST /seed again is idempotent (200, nothing created)', seed2.status === 200 && seed2.json.created.length === 0 && seed2.json.existing.length === 2, show(seed2))

const adminToken = await signIn(ADMIN)
const guestToken = await signIn(GUEST)

// --- auth: /me ------------------------------------------------------------------------
r = await call('/me', { token: null })
check('GET /me without a token → 401 "Sign in"', isErr(r, 401, /sign in/i), show(r))
r = await call('/me')
check('GET /me with only the anon key → 401', isErr(r, 401, /sign in/i), show(r))
r = await call('/me', { token: 'not-a-real-token' })
check('GET /me with a bad token → 401 naming an expired/invalid session', isErr(r, 401, /expired or is invalid/), show(r))
r = await call('/me', { token: guestToken })
check('GET /me as guest → role user + camelCase profile', r.status === 200 && r.json.role === 'user' && r.json.profile?.fullName === 'Demo Guest' && 'addressLine' in r.json.profile && !('full_name' in r.json.profile), show(r))
r = await call('/me', { token: adminToken })
check('GET /me as admin → role main_admin', r.status === 200 && r.json.role === 'main_admin' && r.json.hotelIds === null, show(r))

// --- hotels list -------------------------------------------------------------------------
r = await call('/hotels')
check('GET /hotels → 8 active hotels, paged', r.status === 200 && r.json.total === 8 && r.json.items.length === 8 && r.json.page === 1 && r.json.pageSize === 12, show(r))
check('hotel items are camelCase (minPrice, reviewCount, isActive)', r.json.items?.every((h) => 'minPrice' in h && 'reviewCount' in h && 'isActive' in h && !('min_price' in h)))
check('inactive hotel is not listed', !r.json.items?.some((h) => h.slug === 'medina-riad-marrakech'))
r = await call('/hotels', { token: adminToken })
check('inactive hotel is not listed even for the main admin', r.status === 200 && r.json.total === 8, show(r))
r = await call('/hotels?sort=price_asc')
const prices = r.json.items?.map((h) => Number(h.minPrice)) ?? []
check('sort=price_asc orders by lowest price', prices.length === 8 && prices.every((p, i) => i === 0 || prices[i - 1] <= p), prices.join(','))
r = await call('/hotels?page=2&pageSize=5')
check('page=2&pageSize=5 → 3 items, total 8', r.status === 200 && r.json.items.length === 3 && r.json.total === 8, show(r))
r = await call('/hotels?page=9&pageSize=5')
check('page past the end → 200 with no items', r.status === 200 && r.json.items.length === 0 && r.json.total === 8, show(r))
r = await call('/hotels?q=lagos')
check('q=lagos finds Eko Bay Suites', r.status === 200 && r.json.items.length === 1 && r.json.items[0].slug === 'eko-bay-suites', show(r))
r = await call(`/hotels?q=${encodeURIComponent('a),name.eq.x')}`)
check('PostgREST syntax in q is neutralised (no 500)', r.status === 200, show(r))
r = await call('/hotels?maxPrice=200')
check('maxPrice=200 keeps USD hotels whose cheapest room is ≤ 200 (Eko prices in NGN, so it is left out)', r.status === 200 && r.json.items.every((h) => Number(h.minPrice) <= 200 && h.currency === 'USD') && r.json.total === 2, show(r))
r = await call('/hotels?sort=cheapest')
check('invalid sort → 400 listing allowed values', isErr(r, 400, /sort.*name, price_asc, price_desc, rating/), show(r))
r = await call('/hotels?pageSize=500')
check('pageSize too large → 400', isErr(r, 400, /pageSize.*1 to 50/), show(r))

// --- hotel detail ------------------------------------------------------------------------
r = await call('/hotels/eko-bay-suites')
const eko = r.json
check('GET /hotels/:slug → hotel + amenities + roomTypes + services', r.status === 200 && eko.name === 'Eko Bay Suites' && eko.amenities?.length >= 3 && eko.roomTypes?.length === 2 && eko.services?.length >= 3, show(r))
check('room types carry roomCount and amenities (camelCase)', eko.roomTypes?.every((t) => t.roomCount > 0 && Array.isArray(t.amenities) && 'basePrice' in t && 'maxAdults' in t))
r = await call(`/hotels/${eko.id}`)
check('GET /hotels/:id works with the UUID too', r.status === 200 && r.json.slug === 'eko-bay-suites', show(r))
r = await call('/hotels/medina-riad-marrakech')
check('inactive hotel detail → 404 for guests', isErr(r, 404, /not found/), show(r))
r = await call('/hotels/medina-riad-marrakech', { token: adminToken })
check('inactive hotel detail → 200 for the main admin (RLS passes through)', r.status === 200 && r.json.isActive === false, show(r))
r = await call('/hotels/Not_A_Slug!')
check('malformed hotel id → 400 explaining the format', isErr(r, 400, /UUID or a slug/), show(r))
r = await call('/hotels/no-such-hotel')
check('unknown hotel → 404', isErr(r, 404, /"no-such-hotel" not found/), show(r))

// --- room types ----------------------------------------------------------------------------
r = await call('/hotels/caldera-cliffs-oia/room-types')
check('GET /hotels/:slug/room-types → items with roomCount', r.status === 200 && r.json.items.length === 2 && r.json.items.every((t) => t.roomCount >= 2), show(r))
const rtId = r.json.items?.[0]?.id
r = await call(`/room-types/${rtId}`)
check('GET /room-types/:id → room type with its hotel', r.status === 200 && r.json.hotel?.slug === 'caldera-cliffs-oia' && r.json.amenities?.length >= 3, show(r))
r = await call('/room-types/123')
check('GET /room-types/:id with a bad id → 400', isErr(r, 400, /UUID/), show(r))
r = await call('/room-types/00000000-0000-4000-8000-000000000000')
check('GET /room-types/:id unknown → 404', isErr(r, 404, /not found/i), show(r))

// --- amenities ------------------------------------------------------------------------------
r = await call('/amenities')
check('GET /amenities → all 12', r.status === 200 && r.json.items.length === 12, show(r))
r = await call('/amenities?scope=room')
check('scope=room → room + both amenities only', r.status === 200 && r.json.items.length > 0 && r.json.items.every((a) => a.scope !== 'hotel'), show(r))
r = await call('/amenities?scope=spaceship')
check('invalid scope → 400', isErr(r, 400, /scope/), show(r))

// --- my profile (Stage 4) ---------------------------------------------------------------
r = await call('/me', { method: 'PATCH', token: null, json: { city: 'Abuja' } })
check('PATCH /me without a token → 401', isErr(r, 401, /sign in/i), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, json: { phone: '12-34' } })
check('PATCH /me with a short phone → 400 naming the 7-digit rule', isErr(r, 400, /7 digits/), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, json: { tier: 'superstar' } })
check('PATCH /me cannot set tier (unknown field → 400)', isErr(r, 400, /Unknown field: tier/), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, body: 'city=Abuja' })
check('PATCH /me without JSON → 400', isErr(r, 400, /JSON/), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, json: { city: 'Abuja', addressLine: '  2 Unity Close  ' } })
check('PATCH /me updates and trims the guest profile', r.status === 200 && r.json.profile?.city === 'Abuja' && r.json.profile.addressLine === '2 Unity Close', show(r))
await call('/me', { method: 'PATCH', token: guestToken, json: { city: 'Lagos', addressLine: '18 Adeola Odeku Street' } })
r = await call('/me', { method: 'PATCH', token: adminToken, json: { fullName: 'X' } })
check('PATCH /me as staff → 403 (managed in the admin panel)', isErr(r, 403, /admin panel/), show(r))

// --- registration: metadata becomes the users row (sign-up trigger) ------------------------
const regEmail = `reg-${Date.now()}@roomsville.test`
const signup = await signUpConfirmed(regEmail, 'register-test-1',
  { full_name: 'Reg Tester', phone: '+234 803 000 1111', address_line: '9 Broad Street', city: 'Lagos', state: 'Lagos', postal_code: '100001', country: 'Nigeria' })
const regToken = signup.token
const regId = signup.id
check('sign-up waits for email confirmation, then signs in', !signup.raw.access_token && !!regToken, JSON.stringify(signup.raw).slice(0, 160))
if (regToken) {
  r = await call('/me', { token: regToken })
  check('new account → role user with phone and address from registration', r.status === 200 && r.json.role === 'user' &&
    r.json.profile?.fullName === 'Reg Tester' && r.json.profile.phone === '+234 803 000 1111' && r.json.profile.addressLine === '9 Broad Street' && r.json.profile.country === 'Nigeria', show(r))
}
if (regId && SERVICE_KEY) {
  const del = await fetch(`${API_URL}/auth/v1/admin/users/${regId}`, { method: 'DELETE', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } })
  check('test account cleaned up', del.ok, String(del.status))
}

// --- staff: rooms ---------------------------------------------------------------------------
r = await call('/admin/rooms', { token: guestToken })
check('GET /admin/rooms as a guest → 403', isErr(r, 403, /staff/), show(r))
r = await call('/admin/rooms', { token: null })
check('GET /admin/rooms signed out → 401', isErr(r, 401), show(r))
r = await call('/admin/rooms', { token: adminToken })
const rooms = r.json.items ?? []
check('GET /admin/rooms as main admin → all 61 rooms', r.status === 200 && rooms.length === 61, show(r))
check('rooms carry hotel + roomType (camelCase, amenity names)', rooms.every((x) => x.hotel?.name && x.roomType?.basePrice !== undefined && Array.isArray(x.roomType.amenities) && typeof (x.roomType.amenities[0] ?? '') === 'string' && 'roomNumber' in x))
const room = rooms.find((x) => x.status === 'available')
r = await call(`/admin/rooms/${room.id}`, { token: adminToken })
check('GET /admin/rooms/:id → the room', r.status === 200 && r.json.id === room.id && r.json.hotel.id === room.hotel.id, show(r))
r = await call('/admin/rooms/nope', { token: adminToken })
check('GET /admin/rooms/:id with a bad id → 400', isErr(r, 400, /UUID/), show(r))
r = await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { status: 'maintenance' } })
check('PATCH /admin/rooms/:id → maintenance', r.status === 200 && r.json.status === 'maintenance', show(r))
r = await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { status: 'available' } })
check('PATCH /admin/rooms/:id → back to available', r.status === 200 && r.json.status === 'available', show(r))
r = await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { floor: 7 } })
check('PATCH /admin/rooms/:id changes the floor (Stage 14a)', r.status === 200 && r.json.floor === 7 && r.json.roomNumber === room.roomNumber, show(r))
await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { floor: room.floor } })
r = await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { reopensOn: '2099-01-01' } })
check('… a reopen date needs the maintenance status → 400', isErr(r, 400, /"status"/), show(r))
r = await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { colour: 'red' } })
check('PATCH /admin/rooms/:id refuses unknown fields', isErr(r, 400, /Unknown field: colour/), show(r))
r = await call(`/admin/rooms/${room.id}`, { method: 'PATCH', token: adminToken, json: { status: 'closed' } })
check('PATCH /admin/rooms/:id with a bad status → 400', isErr(r, 400, /available, maintenance/), show(r))

const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10)
const rest = (path, init = {}) => fetch(`${API_URL}/rest/v1/${path}`, { ...init,
  headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json', ...(init.headers ?? {}) } })

// --- staff: bookings ---------------------------------------------------------------------------
// Sample stays are checked out once their dates pass, so make a confirmed one when none is left. Its client id has the
// test prefix, which the clean-ups below remove.
if (!(await listAll('/admin/bookings/search', adminToken)).json.items?.some((b) => b.status === 'confirmed')) {
  r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: { roomId: room.id, checkIn: day(480), checkOut: day(482), adults: 1, guestName: 'Api Tester', guestEmail: 'api.tester@example.com' } })
  check('fixture: a confirmed desk booking', r.status === 201, show(r))
  await rest(`bookings?reference=eq.${r.json.reference}`, { method: 'PATCH', body: JSON.stringify({ client_id: 'apitest-confirmed' }) })
}
r = await listAll('/admin/bookings/search', guestToken)
check('POST /admin/bookings/search as a guest → 403', isErr(r, 403), show(r))
r = await listAll('/admin/bookings/search', adminToken)
const bookings = r.json.items ?? []
const DESK = ['pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled']
check('POST /admin/bookings/search → seeded bookings with desk status, room and guest', r.status === 200 && bookings.length >= 11 &&
  bookings.every((b) => DESK.includes(b.status) && b.room?.hotel && b.guest?.email && b.guestId === b.guest.id), show(r))
const conf = bookings.find((b) => b.status === 'confirmed')
r = await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: adminToken, json: { status: 'checked_in' } })
check('confirmed → checked_in sets checkedInAt', r.status === 200 && r.json.status === 'checked_in' && r.json.statusId === 2 && !!r.json.checkedInAt, show(r))
r = await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: adminToken, json: { status: 'checked_out' } })
check('checked_in → checked_out completes the stay (status 3)', r.status === 200 && r.json.status === 'checked_out' && r.json.statusId === 3 && !!r.json.checkedOutAt, show(r))
r = await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: adminToken, json: { status: 'cancelled' } })
check('checked_out → cancelled is refused with a 409 naming the states', isErr(r, 409, /is checked out, so it can't be marked cancelled/), show(r))
await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: adminToken, json: { status: 'checked_in' } })
r = await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: adminToken, json: { status: 'confirmed' } })
check('booking restored to confirmed (checkedInAt cleared)', r.status === 200 && r.json.status === 'confirmed' && r.json.checkedInAt === null, show(r))
r = await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: adminToken, json: { status: 'done' } })
check('invalid booking status → 400 listing the states', isErr(r, 400, /pending, confirmed, checked_in/), show(r))
r = await call(`/admin/bookings/${conf.id}`, { method: 'PATCH', token: guestToken, json: { status: 'cancelled' } })
check('a guest cannot change bookings through the staff endpoint → 403', isErr(r, 403), show(r))
r = await call('/admin/bookings/00000000-0000-4000-8000-000000000000', { method: 'PATCH', token: adminToken, json: { status: 'cancelled' } })
check('unknown booking → 404', isErr(r, 404, /Booking not found/), show(r))

// paging, search and filters (Stage 17)
const bsearch = (json, token = adminToken) => call('/admin/bookings/search', { method: 'POST', token, json })
r = await bsearch({ pageSize: 2 })
const pg1 = r.json
check('bookings come a page at a time, with the real total and a count per tab', r.status === 200 && pg1.items.length === 2 && pg1.page === 1 && pg1.total === bookings.length
  && pg1.counts.all === bookings.length && pg1.counts.cancelled === bookings.filter((b) => b.status === 'cancelled').length
  && pg1.counts.inHouse === bookings.filter((b) => b.status === 'checked_in').length, show(r))
r = await bsearch({ pageSize: 2, page: 2 })
check('… the next page carries on where the first stopped', r.json.items?.length === 2 && r.json.items.every((b) => !pg1.items.some((a) => a.id === b.id))
  && pg1.items[1].checkIn >= r.json.items[0].checkIn, show(r))
r = await bsearch({ pageSize: 2, page: 99999 })
check('… a page past the end is the last page', r.status === 200 && r.json.page === Math.ceil(pg1.total / 2) && r.json.items.length >= 1, show(r))
r = await bsearch({ q: conf.reference.toLowerCase() })
check('search by reference, any case', r.json.total === 1 && r.json.items[0].id === conf.id, show(r))
r = await bsearch({ q: conf.guest.email })
check('search by guest email finds all of their bookings', r.json.total === bookings.filter((b) => b.guest.email === conf.guest.email).length && r.json.total >= 1, show(r))
r = await bsearch({ q: '%' })
check('a % in the search is a character, not a wildcard', r.status === 200 && r.json.total === 0, show(r))
r = await bsearch({ filter: 'cancelled', hotelId: conf.room.hotel.id })
check('filter and hotel together', r.status === 200 && r.json.items.every((b) => b.status === 'cancelled' && b.room.hotel.id === conf.room.hotel.id), show(r))
r = await bsearch({ roomId: conf.roomId, filter: 'scheduled' })
check("a room's stays from today on", r.status === 200 && r.json.items.every((b) => b.roomId === conf.roomId && b.status !== 'cancelled'), show(r))
for (const [json, re] of [[{ filter: 'soon' }, /"filter" must be one of/], [{ page: 0 }, /"page" must be a whole number/], [{ pageSize: 101 }, /"pageSize"/],
  [{ hotelId: 'x' }, /must be a UUID/], [{ from: '2027-02-31' }, /"from" must be a date/], [{ q: 5 }, /"q" must be text/], [{ sort: 'x' }, /Unknown field: sort/]]) {
  r = await bsearch(json)
  check(`bookings search refuses ${JSON.stringify(json)} → 400`, isErr(r, 400, re), show(r))
}
r = await call('/admin/bookings?email=a@b.co', { token: adminToken })
check('the old full list is gone', r.status === 404, show(r))
r = await call('/admin/overview', { token: adminToken })
check('GET /admin/overview → numbers, today at the desk and 14 nights', r.status === 200 && r.json.occupancy?.length === 14 && r.json.arriving.length === Math.min(40, r.json.arrivals)
  && r.json.inHouse === pg1.counts.inHouse && r.json.recent.length === 5 && !!r.json.recent[0].guest && Array.isArray(r.json.month), show(r))
r = await call('/admin/overview?today=2027-02-31', { token: adminToken })
check('… with a date that does not exist → 400', isErr(r, 400, /"today" must be a date/), show(r))
r = await call('/admin/overview', { token: guestToken })
check('… as a guest → 403', isErr(r, 403), show(r))

// --- staff: guests -----------------------------------------------------------------------------
r = await listAll('/admin/guests/search', adminToken)
const guests = r.json.items ?? []
check('POST /admin/guests/search → registered users and walk-in contacts, deduped by email', r.status === 200 &&
  guests.some((g) => g.email === GUEST.email && g.registered) &&
  new Set(guests.map((g) => g.email.toLowerCase())).size === guests.length, show(r))
check('every booking guest appears in the guest list', bookings.every((b) => guests.some((g) => g.id === b.guestId)))
r = await call('/admin/guests/search', { method: 'POST', token: adminToken, json: { q: GUEST.email.toUpperCase(), pageSize: 1 } })
const mine17 = bookings.filter((b) => b.guest.email === GUEST.email && b.status !== 'cancelled')
check('guest search by email brings their stays and spend; the summary still covers everyone', r.status === 200 && r.json.total === 1 && r.json.items[0].stays === mine17.length
  && r.json.items[0].spent.reduce((s, m) => s + m.amount, 0).toFixed(2) === mine17.reduce((s, b) => s + Number(b.total), 0).toFixed(2) && r.json.summary.guests === guests.length, show(r))
r = await listAll('/admin/guests/search', guestToken)
check('POST /admin/guests/search as a guest → 403', isErr(r, 403), show(r))

// --- Stage 5: hotel content ----------------------------------------------------------------
r = await call('/hotels?featured=true')
check('GET /hotels?featured=true → the 4 featured hotels', r.status === 200 && r.json.total === 4 && r.json.items.every((h) => h.isFeatured === true), show(r))
r = await call('/hotels/eko-bay-suites')
check('hotel detail carries settings (check-in time as HH:MM, child age)', r.status === 200 && /^\d\d:\d\d$/.test(r.json.settings?.checkInTime ?? '') && r.json.settings.childMaxAge === 12, show(r))
check('hotel detail carries coordinates', typeof r.json.latitude === 'number' || typeof r.json.latitude === 'string', show(r))
check('room types carry photos in order (images[] + photos[])', r.json.roomTypes?.every((t) => t.images.length >= 2 && t.photos.length === t.images.length && t.photos[0].url === t.images[0]), show(r))
const ekoId = r.json.id
const ekoTypeId = r.json.roomTypes?.[0]?.id

r = await call('/admin/hotels', { token: guestToken })
check('GET /admin/hotels as a guest → 403', isErr(r, 403), show(r))
r = await call('/admin/hotels', { token: adminToken })
check('GET /admin/hotels as main admin → all 9 (inactive too) with settings and unit counts', r.status === 200 && r.json.items.length === 9 && r.json.items.every((h) => h.settings && h.unitCount > 0), show(r))
r = await call(`/admin/hotels/${ekoId}`, { token: adminToken })
check('GET /admin/hotels/:id → hotel, settings, room types, services', r.status === 200 && r.json.settings && r.json.roomTypes.length === 2 && r.json.services.length >= 3, show(r))
r = await call('/admin/hotels/nope', { token: adminToken })
check('GET /admin/hotels/:id with a bad id → 400', isErr(r, 400, /UUID/), show(r))

r = await call(`/admin/hotels/${ekoId}/settings`, { method: 'PATCH', token: adminToken, json: { checkInTime: '13:30', petsAllowed: true } })
check('PATCH settings → saved, times as HH:MM', r.status === 200 && r.json.checkInTime === '13:30' && r.json.petsAllowed === true, show(r))
r = await call(`/admin/hotels/${ekoId}/settings`, { method: 'PATCH', token: adminToken, json: { checkInTime: '25:00' } })
check('PATCH settings with a bad time → 400 naming the field', isErr(r, 400, /checkInTime.*14:00/), show(r))
r = await call(`/admin/hotels/${ekoId}/settings`, { method: 'PATCH', token: adminToken, json: { infantMaxAge: 5, childMaxAge: 4 } })
check('PATCH settings: infant age must be below child age → 400', isErr(r, 400, /infant/), show(r))
r = await call(`/admin/hotels/${ekoId}/settings`, { method: 'PATCH', token: adminToken, json: { wifi: true } })
check('PATCH settings with an unknown field → 400', isErr(r, 400, /Unknown field: wifi/), show(r))
await call(`/admin/hotels/${ekoId}/settings`, { method: 'PATCH', token: adminToken, json: { checkInTime: '14:00', petsAllowed: false } })

r = await call(`/admin/hotels/${ekoId}`, { method: 'PATCH', token: adminToken, json: { latitude: 6.5 } })
check('PATCH hotel: latitude without longitude → 400', isErr(r, 400, /together/), show(r))
r = await call(`/admin/hotels/${ekoId}`, { method: 'PATCH', token: adminToken, json: { isActive: false } })
check('PATCH hotel: deactivating also unfeatures it', r.status === 200 && r.json.isActive === false && r.json.isFeatured === false, show(r))
r = await call('/hotels/eko-bay-suites')
check('an inactive hotel is hidden from guests', isErr(r, 404), show(r))
const caldera = (await call('/hotels/caldera-cliffs-oia')).json
r = await call(`/admin/hotels/${ekoId}`, { method: 'PATCH', token: adminToken, json: { isFeatured: true } })
check('PATCH hotel: featuring an inactive hotel → 409', isErr(r, 409, /Activate/), show(r))
r = await call(`/admin/hotels/${ekoId}`, { method: 'PATCH', token: adminToken, json: { isActive: true, isFeatured: true } })
check('PATCH hotel: reactivate and feature again', r.status === 200 && r.json.isActive && r.json.isFeatured, show(r))
r = await call(`/admin/hotels/${caldera.id}`, { method: 'PATCH', token: guestToken, json: { name: 'Mine now' } })
check('PATCH hotel as a guest → 403', isErr(r, 403), show(r))

r = await call(`/admin/hotels/${ekoId}/services`, { method: 'POST', token: adminToken, json: { name: 'Late checkout', price: 25, pricing: 'per_booking' } })
const svc = r.json
check('POST service → 201', r.status === 201 && svc.name === 'Late checkout' && svc.hotelId === ekoId, show(r))
r = await call(`/admin/hotels/${ekoId}/services`, { method: 'POST', token: adminToken, json: { name: 'X', price: 5, pricing: 'per_hour' } })
check('POST service with a bad pricing → 400 listing the options', isErr(r, 400, /per_booking/), show(r))
r = await call(`/admin/services/${svc.id}`, { method: 'PATCH', token: adminToken, json: { price: 30, isActive: false } })
check('PATCH service → updated', r.status === 200 && Number(r.json.price) === 30 && r.json.isActive === false, show(r))
r = await call(`/admin/services/${svc.id}`, { method: 'DELETE', token: adminToken })
check('DELETE service → 204', r.status === 204, show(r))
r = await call(`/admin/services/${svc.id}`, { method: 'DELETE', token: adminToken })
check('DELETE service again → 404', isErr(r, 404), show(r))

// Photo upload: a 1x1 PNG.
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='), (ch) => ch.charCodeAt(0))
const form = new FormData()
form.append('file', new Blob([png], { type: 'image/png' }), 'dot.png')
form.append('alt', 'Test photo')
r = await call(`/admin/room-types/${ekoTypeId}/images`, { method: 'POST', token: adminToken, body: form })
const photo = r.json
check('POST room-type photo → 201, stored, public URL', r.status === 201 && photo.stored === true && /\/storage\/v1\/object\/public\/room-images\//.test(photo.url), show(r))
if (photo?.url) {
  const file = await fetch(photo.url)
  check('the uploaded photo is served from the public bucket', file.status === 200 && (file.headers.get('content-type') ?? '').includes('image/png'), String(file.status))
}
const txt = new FormData()
txt.append('file', new Blob(['hello'], { type: 'text/plain' }), 'a.txt')
r = await call(`/admin/room-types/${ekoTypeId}/images`, { method: 'POST', token: adminToken, body: txt })
check('POST photo that is not an image → 415', isErr(r, 415, /JPEG, PNG/), show(r))
r = await call(`/admin/room-types/${ekoTypeId}/images`, { method: 'POST', token: guestToken, body: form })
check('POST photo as a guest → 403', isErr(r, 403), show(r))
r = await call(`/admin/room-images/${photo.id}`, { method: 'PATCH', token: adminToken, json: { sortOrder: 0 } })
check('PATCH photo sortOrder 0 → it becomes the cover', r.status === 200 && r.json.sortOrder === 0, show(r))
r = await call(`/room-types/${ekoTypeId}`)
check('the cover photo leads images[]', r.status === 200 && r.json.photos[0].id === photo.id && r.json.images[0] === photo.url, show(r))
r = await call(`/admin/room-images/${photo.id}`, { method: 'DELETE', token: adminToken })
check('DELETE photo → 204', r.status === 204, show(r))
if (photo?.url) {
  const gone = await fetch(photo.url)
  check('the deleted photo file is removed from storage', gone.status === 400 || gone.status === 404, String(gone.status))
}
r = await call(`/room-types/${ekoTypeId}`)
check('photo order is compact again after the delete', r.json.photos.every((p, i) => p.sortOrder === i), JSON.stringify(r.json.photos?.map((p) => p.sortOrder)))

// Reopen date on a room under maintenance.
const unit = (await call('/admin/rooms', { token: adminToken })).json.items.find((x) => x.status === 'available')
const inFive = new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10)
r = await call(`/admin/rooms/${unit.id}`, { method: 'PATCH', token: adminToken, json: { status: 'maintenance', reopensOn: inFive } })
check('PATCH room → maintenance with a reopen date', r.status === 200 && r.json.status === 'maintenance' && r.json.reopensOn === inFive, show(r))
r = await call(`/admin/rooms/${unit.id}`, { method: 'PATCH', token: adminToken, json: { status: 'maintenance', reopensOn: '2020-01-01' } })
check('PATCH room with a past reopen date → 400', isErr(r, 400, /after today/), show(r))
r = await call(`/admin/rooms/${unit.id}`, { method: 'PATCH', token: adminToken, json: { status: 'available' } })
check('making a room available clears its reopen date', r.status === 200 && r.json.reopensOn === null, show(r))
check('admin rooms carry hotel check-in/out times', r.json.hotel?.settings?.checkInTime?.length === 5, show(r))

// Lookup lists.
r = await call('/lookups')
check('GET /lookups → 4 system lists with items', r.status === 200 && r.json.items.length >= 4 && r.json.items.find((l) => l.code === 'bed_types')?.items.length >= 6, show(r))
r = await call('/lookups?list=nope')
check('GET /lookups?list=unknown → 404', isErr(r, 404), show(r))
r = await call('/admin/lookups/room_views/items', { method: 'POST', token: guestToken, json: { label: 'Lake view' } })
check('POST lookup item as a guest → 403', isErr(r, 403), show(r))
r = await call('/admin/lookups/room_views/items', { method: 'POST', token: adminToken, json: { label: 'Lake view', sortOrder: 9 } })
const item = r.json
check('POST lookup item → 201 with a code derived from the label', r.status === 201 && item.code === 'lake-view', show(r))
r = await call('/admin/lookups/room_views/items', { method: 'POST', token: adminToken, json: { label: 'LAKE VIEW', code: 'lake2' } })
check('POST duplicate label (any case) → 409', isErr(r, 409, /already/), show(r))
r = await call('/admin/lookups/nope/items', { method: 'POST', token: adminToken, json: { label: 'X' } })
check('POST into an unknown list → 404', isErr(r, 404), show(r))
r = await call(`/admin/lookup-items/${item.id}`, { method: 'PATCH', token: adminToken, json: { isActive: false } })
check('PATCH lookup item → inactive', r.status === 200 && r.json.isActive === false, show(r))
r = await call('/lookups?list=room_views')
check('guests do not see inactive lookup items', r.status === 200 && !r.json.items[0].items.some((i) => i.id === item.id), show(r))
r = await call(`/admin/lookup-items/${item.id}`, { method: 'DELETE', token: adminToken })
check('DELETE lookup item → 204', r.status === 204, show(r))

// Amenities CRUD.
r = await call('/admin/amenities', { method: 'POST', token: adminToken, json: { name: 'EV charging', icon: 'plug', scope: 'hotel' } })
const am = r.json
check('POST amenity → 201', r.status === 201 && am.code === 'ev-charging', show(r))
r = await call('/admin/amenities', { method: 'POST', token: adminToken, json: { name: 'EV charging' } })
check('POST duplicate amenity → 409', isErr(r, 409), show(r))
r = await call(`/admin/amenities/${am.id}`, { method: 'PATCH', token: adminToken, json: { name: 'EV charger' } })
check('PATCH amenity → renamed', r.status === 200 && r.json.name === 'EV charger', show(r))
r = await call(`/admin/amenities/${am.id}`, { method: 'DELETE', token: adminToken })
check('DELETE amenity → 204', r.status === 204, show(r))

// --- Stage 6: public browsing ----------------------------------------------------------------
const stayQ = `checkIn=${day(100)}&checkOut=${day(103)}`
r = await call(`/hotels?${stayQ}&adults=2`)
check('GET /hotels with a stay → hotels with availableRooms', r.status === 200 && r.json.total >= 1 && r.json.items.every((h) => h.availableRooms >= 1), show(r))
r = await call(`/hotels?checkIn=${day(100)}`)
check('only one stay date → 400', isErr(r, 400, /both "checkIn" and "checkOut"/), show(r))
r = await call(`/hotels?checkIn=${day(-2)}&checkOut=${day(1)}`)
check('a stay in the past → 400 naming the cause', isErr(r, 400, /past/), show(r))
r = await call(`/hotels?checkIn=${day(10)}&checkOut=${day(50)}`)
check('a stay over 30 nights → 400', isErr(r, 400, /30 nights/), show(r))
r = await call(`/hotels?${stayQ}&rooms=3&adults=2`)
check('fewer adults than rooms → 400', isErr(r, 400, /at least one adult/), show(r))
r = await call(`/hotels?${stayQ}&rooms=6&adults=6`)
check('6 rooms: only hotels with 6 free rooms that fit', r.status === 200 && r.json.items.every((h) => h.availableRooms >= 6), show(r))
r = await call(`/hotels?${stayQ}&adults=9`)
check('9 adults in one room: no room type sleeps that many', r.status === 200 && r.json.total === 0, show(r))
r = await call('/hotels?amenities=wifi,pool')
const withPool = r.json.items ?? []
check('amenities=wifi,pool → hotels that have both', r.status === 200 && withPool.length >= 1 && withPool.length < 8, show(r))
if (withPool[0]) {
  const d = await call(`/hotels/${withPool[0].slug}`)
  check('a hotel from the amenity filter really has both', ['wifi', 'pool'].every((code) => d.json.amenities.some((a) => a.code === code)), JSON.stringify(d.json.amenities?.map((a) => a.code)))
}
r = await call('/hotels?amenities=Wi%20Fi!')
check('bad amenity codes → 400', isErr(r, 400, /amenity codes/), show(r))
r = await call('/hotels?minStars=5')
check('minStars=5 → five-star hotels only', r.status === 200 && r.json.items.length >= 1 && r.json.items.every((h) => h.starRating === 5), show(r))

r = await call(`/hotels/eko-bay-suites?${stayQ}&adults=2&children=1`)
check('hotel detail with a stay → room types with availableRooms and fitsParty', r.status === 200 && r.json.roomTypes.every((t) => typeof t.availableRooms === 'number' && typeof t.fitsParty === 'boolean') && r.json.stay?.children === 1, show(r))
check('hotel detail carries reviews (list)', Array.isArray(r.json.reviews), show(r))
const ekoType = r.json.roomTypes?.[0]
r = await call(`/room-types/${ekoType.id}?${stayQ}`)
check('room type with a stay → availableRooms and the hotel check-in time', r.status === 200 && r.json.availableRooms === ekoType.availableRooms && /^\d\d:\d\d$/.test(r.json.hotel?.settings?.checkInTime ?? ''), show(r))
r = await call(`/room-types/${ekoType.id}/calendar?from=${day(0)}&to=${day(30)}`)
check('room type calendar → 30 nights with free-room counts', r.status === 200 && r.json.items.length === 30 && r.json.items.every((n) => typeof n.availableRooms === 'number' && n.night), show(r))
r = await call(`/room-types/${ekoType.id}/calendar?from=${day(0)}&to=${day(200)}`)
check('calendar over 120 nights → 400', isErr(r, 400, /120 nights/), show(r))
r = await call(`/room-types/${ekoType.id}/calendar?from=soon&to=${day(3)}`)
check('calendar with a bad date → 400', isErr(r, 400, /"from" must be a date/), show(r))
r = await call('/locations?q=lag')
check('GET /locations?q=lag → Lagos', r.status === 200 && r.json.items.some((l) => l.city === 'Lagos' && l.hotels >= 1), show(r))
r = await call('/locations')
check('GET /locations → active cities only', r.status === 200 && !r.json.items.some((l) => l.city === 'Marrakech'), show(r))

// Wishlist
const ekoHotel = (await call('/hotels/eko-bay-suites')).json
const vallettaHotel = (await call('/hotels/harbour-house-valletta')).json
const marrakechId = (await call('/hotels/medina-riad-marrakech', { token: adminToken })).json.id
r = await call('/me/wishlist', { token: null })
check('GET /me/wishlist signed out → 401', isErr(r, 401), show(r))
r = await call('/me/wishlist', { token: adminToken })
check('GET /me/wishlist as staff → 403 explaining why', isErr(r, 403, /Staff accounts/), show(r))
r = await call(`/me/wishlist/${ekoHotel.id}`, { method: 'PUT', token: guestToken })
check('PUT /me/wishlist/:hotelId → 204', r.status === 204, show(r))
r = await call(`/me/wishlist/${ekoHotel.id}`, { method: 'PUT', token: guestToken })
check('saving the same hotel twice is fine (204)', r.status === 204, show(r))
r = await call(`/me/wishlist/${marrakechId}`, { method: 'PUT', token: guestToken })
check('saving an inactive hotel → 404', isErr(r, 404), show(r))
r = await call('/me/wishlist/merge', { method: 'POST', token: guestToken, json: { hotelIds: [ekoHotel.id, vallettaHotel.id, marrakechId, '00000000-0000-4000-8000-000000000000'] } })
check('merge → adds visible hotels, reports skipped ones', r.status === 200 && r.json.merged === 2 && r.json.skipped.length === 2 && r.json.items.length === 2, show(r))
r = await call('/me/wishlist/merge', { method: 'POST', token: guestToken, json: { hotelIds: ['nope'] } })
check('merge with a bad id → 400', isErr(r, 400, /hotel UUIDs/), show(r))
r = await call('/me/wishlist', { token: guestToken })
check('GET /me/wishlist → saved hotels with details', r.status === 200 && r.json.items.length === 2 && r.json.items.every((h) => h.name && h.savedAt), show(r))
for (const id of [ekoHotel.id, vallettaHotel.id]) await call(`/me/wishlist/${id}`, { method: 'DELETE', token: guestToken })
r = await call('/me/wishlist', { token: guestToken })
check('DELETE /me/wishlist/:hotelId removes them', r.status === 200 && r.json.items.length === 0, show(r))
// --- Stage 7: pricing — the server's quote and the client's priceStay must agree ---------------
const { priceStay } = await import('../../src/lib/pricing.ts')
const harbour = (await call('/hotels/harbour-house-valletta')).json
const before7 = harbour.settings
r = await call(`/admin/hotels/${harbour.id}/settings`, { method: 'PATCH', token: adminToken,
  json: { childFee: 25, teenFee: 40.5, infantFee: 0, taxRate: 18, taxLabel: 'VAT' } })
check('PATCH settings → child fees and tax saved', r.status === 200 && r.json.childFee === 25 && r.json.teenFee === 40.5 && r.json.taxRate === 18 && r.json.taxLabel === 'VAT', show(r))
r = await call(`/admin/hotels/${harbour.id}/settings`, { method: 'PATCH', token: adminToken, json: { taxRate: 60 } })
check('tax over 50% → 400', isErr(r, 400, /taxRate/), show(r))
r = await call(`/admin/hotels/${harbour.id}/settings`, { method: 'PATCH', token: adminToken, json: { childFee: 1.234 } })
check('fees with more than 2 decimals → 400', isErr(r, 400, /2 decimals/), show(r))
r = await call(`/admin/hotels/${harbour.id}/settings`, { method: 'PATCH', token: guestToken, json: { taxRate: 0 } })
check('guests can\'t change pricing rules', r.status === 403, show(r))

const hp = (await call('/hotels/harbour-house-valletta')).json
const rules = { infantMaxAge: hp.settings.infantMaxAge, childMaxAge: hp.settings.childMaxAge, infantFee: hp.settings.infantFee,
  childFee: hp.settings.childFee, teenFee: hp.settings.teenFee, taxRate: hp.settings.taxRate }
const breakfast = hp.services.find((s) => s.pricing === 'per_guest_night')
const pickup = hp.services.find((s) => s.pricing === 'per_booking')
const parties = [
  { label: '2 adults, 2 nights', from: 120, nights: 2, rooms: 1, adults: 2, ages: [], extras: [] },
  { label: 'family with infant, child and teen, 2 rooms, 3 nights', from: 121, nights: 3, rooms: 2, adults: 2, ages: [1, 7, 14], extras: [] },
  { label: '1 adult + child, breakfast and 2 pickups, 5 nights', from: 122, nights: 5, rooms: 1, adults: 1, ages: [5], extras: [[breakfast, 1], [pickup, 2]] },
]
for (const p of parties) {
  const type = hp.roomTypes[0]
  const extras = p.extras.filter(([s]) => s)
  const q = `roomTypeId=${type.id}&checkIn=${day(p.from)}&checkOut=${day(p.from + p.nights)}&rooms=${p.rooms}&adults=${p.adults}` +
    (p.ages.length ? `&children=${p.ages.length}&ages=${p.ages.join(',')}` : '') +
    (extras.length ? `&services=${extras.map(([s, n]) => `${s.id}:${n}`).join(',')}` : '')
  r = await call(`/quote?${q}`)
  const mine = priceStay({ nightlyRate: type.basePrice, nights: p.nights, rooms: p.rooms, adults: p.adults, childAges: p.ages, rules,
    services: extras.map(([s, n]) => ({ id: s.id, name: s.name, price: s.price, pricing: s.pricing, quantity: n })) })
  const same = r.status === 200 && ['roomTotal', 'childFees', 'servicesTotal', 'subtotal', 'taxTotal', 'total'].every((k) => Number(r.json[k]) === mine[k])
  check(`quote = client priceStay: ${p.label}`, same, `${show(r)} vs ${JSON.stringify({ room: mine.roomTotal, child: mine.childFees, services: mine.servicesTotal, tax: mine.taxTotal, total: mine.total })}`)
}
r = await call(`/quote?roomTypeId=${hp.roomTypes[0].id}&checkIn=${day(120)}&checkOut=${day(122)}&children=1&ages=7`)
check('quote shows the child band breakdown', r.status === 200 && r.json.childBands.find((b) => b.band === 'child')?.count === 1 && r.json.taxLabel === 'VAT', show(r))
r = await call(`/quote?roomTypeId=00000000-0000-4000-8000-000000000000&checkIn=${day(120)}&checkOut=${day(122)}`)
check('quote for an unknown room type → 404', isErr(r, 404, /Room type not found/), show(r))
const otherService = (await call('/hotels/eko-bay-suites')).json.services[0]
r = await call(`/quote?roomTypeId=${hp.roomTypes[0].id}&checkIn=${day(120)}&checkOut=${day(122)}&services=${otherService.id}:1`)
check('quote with another hotel\'s extra → 400 naming it', isErr(r, 400, /isn't offered by this hotel/), show(r))
r = await call(`/quote?roomTypeId=${hp.roomTypes[0].id}&checkIn=${day(-1)}&checkOut=${day(2)}`)
check('quote in the past → 400', isErr(r, 400, /past/), show(r))
// Put the hotel's rules back as they were.
await call(`/admin/hotels/${harbour.id}/settings`, { method: 'PATCH', token: adminToken, json: {
  infantFee: before7.infantFee, childFee: before7.childFee, teenFee: before7.teenFee, taxRate: before7.taxRate, taxLabel: before7.taxLabel } })
// --- Stage 8: time-limited holds ----------------------------------------------------------------
const C1 = 'apitest-browser-one', C2 = 'apitest-browser-two', C3 = 'apitest-browser-three'
const harbourDetail = (from, to) => call(`/hotels/harbour-house-valletta?checkIn=${day(from)}&checkOut=${day(to)}`)
const classic = (await harbourDetail(200, 202)).json.roomTypes.reduce((a, b) => (b.roomCount > a.roomCount ? b : a))
const holdBody = (from, to, rooms, clientId, extra = {}) => ({ roomTypeId: classic.id, checkIn: day(from), checkOut: day(to), rooms, adults: rooms, clientId, ...extra })
const freeNow = async (from, to) => (await harbourDetail(from, to)).json.roomTypes.find((t) => t.id === classic.id).availableRooms

const free0 = await freeNow(200, 202)
r = await call('/holds', { method: 'POST', json: holdBody(200, 202, 2, C1, { adults: 2, childAges: [6] }) })
const hold1 = r.json
check('POST /holds → 201 with references, expiry and price', r.status === 201 && hold1.status === 'held' && hold1.references.length === 2
  && hold1.secondsLeft > 0 && hold1.secondsLeft <= hold1.holdMinutes * 60 && Number(hold1.total) > 0 && hold1.released.length === 0, show(r))
check('held rooms leave availability for that stay', await freeNow(200, 202) === free0 - 2, `${free0} → ${await freeNow(200, 202)}`)
r = await call(`/room-types/${classic.id}/calendar?from=${day(200)}&to=${day(201)}`)
check('the calendar reports held rooms per night', r.status === 200 && r.json.items[0].heldRooms === 2, show(r))

r = await call('/holds', { method: 'POST', json: holdBody(210, 211, 1, C1) })
const hold2 = r.json
check('a new hold from the same browser releases the old one and names it',
  r.status === 201 && hold2.released.length === 2 && hold2.released.every((x) => x.hotelName === 'Harbour House Valletta' && hold1.references.includes(x.reference)), show(r))
check('the released rooms are open again', await freeNow(200, 202) === free0)

r = await call(`/holds/${hold2.holdGroup}?clientId=${C2}`)
check('another browser cannot read the hold → 404', isErr(r, 404, /Hold not found/), show(r))
r = await call(`/holds/${hold2.holdGroup}?clientId=${C1}`)
check('GET /holds/:group → the owner\'s live hold', r.status === 200 && r.json.status === 'held' && r.json.hotel.name === 'Harbour House Valletta', show(r))

const units = (await freeNow(210, 211)) + 1
r = await call('/holds', { method: 'POST', json: holdBody(210, 211, units, C2) })
check('asking for more rooms than are free → 409 saying how many are left; nothing held',
  isErr(r, 409, new RegExp(`Only ${units - 1} .* left .*nothing was held`)), show(r))
check('the refused request held nothing', await freeNow(210, 211) === units - 1)

if (SERVICE_KEY) {
  await rest(`bookings?hold_group=eq.${hold2.holdGroup}`, { method: 'PATCH', body: JSON.stringify({ hold_expires_at: new Date(Date.now() - 60_000).toISOString() }) })
  check('an expired hold stops blocking at once', await freeNow(210, 211) === units)
  r = await call(`/holds/${hold2.holdGroup}?clientId=${C1}`)
  check('an expired hold → 410 saying it expired', isErr(r, 410, /expired/), show(r))
} else console.log('- skipped expiry checks (no service key)')

r = await call('/holds', { method: 'POST', json: holdBody(220, 221, 1, C3) })
const hold3 = r.json
r = await call(`/holds/${hold3.holdGroup}?clientId=${C2}`, { method: 'DELETE' })
check('someone else\'s DELETE releases nothing', r.status === 200 && r.json.released.length === 0, show(r))
r = await call(`/holds/${hold3.holdGroup}?clientId=${C3}`, { method: 'DELETE' })
check('DELETE /holds/:group releases it and lists the references', r.status === 200 && r.json.released.length === 1 && r.json.released[0].reference === hold3.references[0], show(r))
r = await call(`/holds/${hold3.holdGroup}?clientId=${C3}`)
check('a released hold → 410', isErr(r, 410, /released/), show(r))

r = await call('/holds', { method: 'POST', token: guestToken, json: holdBody(230, 231, 1, 'apitest-guest-laptop') })
const guestHold = r.json
r = await call(`/holds/${guestHold.holdGroup}?clientId=apitest-guest-phone`, { token: guestToken })
check('a signed-in guest finds their hold from another device', r.status === 200 && r.json.status === 'held', show(r))
r = await listAll('/admin/bookings/search', adminToken)
const deskHold = r.json.items?.find((b) => guestHold.references.includes(b.reference))
check('the desk sees live holds', r.status === 200 && !!deskHold && deskHold.status === 'pending', show(r))
check('the desk does not list released holds', !r.json.items.some((b) => hold3.references.includes(b.reference)))
await call(`/holds/${guestHold.holdGroup}`, { method: 'DELETE', token: guestToken })

// Stage 17: many people reaching for the last room in the same moment. Only real, simultaneous requests can test this.
{
  const villa = (await call('/hotels/caldera-cliffs-oia')).json.roomTypes?.find((t) => t.name === 'Caldera Villa')
  const race = (from, client) => call('/holds', { method: 'POST', json: { roomTypeId: villa.id, checkIn: day(from), checkOut: day(from + 2), rooms: 1, adults: 2, clientId: client } })
  const rounds = []
  for (let n = 0; n < 5; n++) {
    const from = 400 + n * 3
    const first = await race(from, `apitest-race-${n}-first`) // the villa has two rooms: one is left after this
    const rest = await Promise.all(Array.from({ length: 10 }, (_, i) => race(from, `apitest-race-${n}-${i}`)))
    const won = rest.filter((x) => x.status === 201 || x.status === 200)
    const lost = rest.filter((x) => isErr(x, 409, /No Caldera Villa is left/))
    rounds.push({ first: first.status, won: won.length, lost: lost.length, other: rest.filter((x) => !won.includes(x) && !lost.includes(x)).map(show) })
    for (const [h, client] of [[first, `apitest-race-${n}-first`], ...rest.map((x, i) => [x, `apitest-race-${n}-${i}`])]) {
      if (h.json?.holdGroup) await call(`/holds/${h.json.holdGroup}?clientId=${client}`, { method: 'DELETE' })
    }
  }
  check('10 people reach for the last room at once, five times: one gets it each time, nine hear it is gone', rounds.every((x) => x.first < 300 && x.won === 1 && x.lost === 9), JSON.stringify(rounds))
  const back = await race(400, 'apitest-race-after')
  check('… and the rooms are free again afterwards', back.status < 300, show(back))
  if (back.json?.holdGroup) await call(`/holds/${back.json.holdGroup}?clientId=apitest-race-after`, { method: 'DELETE' })
}

r = await call('/holds', { method: 'POST', json: { ...holdBody(240, 241, 1, C1), adults: 9 } })
check('a party too big for the room type → 400 naming its size', isErr(r, 400, /sleeps/), show(r))
r = await call('/config')
check('GET /config → hold duration', r.status === 200 && r.json.holdMinutes === 15, show(r))
r = await call('/admin/config', { method: 'PATCH', token: guestToken, json: { holdMinutes: 5 } })
check('guests cannot change the hold duration → 403', r.status === 403, show(r))
r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { holdMinutes: 61 } })
check('hold duration over 60 → 400', isErr(r, 400, /holdMinutes/), show(r))
r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { holdMinutes: 20 } })
const hold20 = await call('/holds', { method: 'POST', json: holdBody(250, 251, 1, C2) })
check('the main admin sets the hold duration and new holds use it', r.status === 200 && r.json.holdMinutes === 20 && hold20.json.holdMinutes === 20
  && hold20.json.secondsLeft > 19 * 60, `${show(r)} ${show(hold20)}`)
await call('/admin/config', { method: 'PATCH', token: adminToken, json: { holdMinutes: 15 } })

// Leave no test holds behind.
if (SERVICE_KEY) await rest('bookings?client_id=like.apitest-*', { method: 'DELETE' })
// --- Stage 9: checkout and confirmation --------------------------------------------------------
const CK = 'apitest-checkout-1'
const services9 = (await call(`/room-types/${classic.id}`)).json.services ?? []
const perStay = services9.find((x) => x.pricing === 'per_booking')
r = await call('/holds', { method: 'POST', json: holdBody(260, 262, 2, CK, { adults: 2, childAges: [7] }) })
const ck = r.json
const guestBody = { fullName: 'Api Tester', email: 'API.Tester@Example.com', phone: '+356 2100 0000' }
r = await call(`/holds/${ck.holdGroup}/checkout`, { method: 'POST', json: { clientId: 'apitest-someone-else', guest: guestBody } })
check('another browser cannot check out the hold → 404', isErr(r, 404, /Hold not found/), show(r))
r = await call(`/holds/${ck.holdGroup}/checkout`, { method: 'POST', json: { clientId: CK, guest: { ...guestBody, phone: '123' } } })
check('a short phone number → 400 naming the phone', isErr(r, 400, /phone/), show(r))
const extras9 = perStay ? [{ serviceId: perStay.id, quantity: 1 }] : []
r = await call(`/holds/${ck.holdGroup}/checkout`, { method: 'POST', json: { clientId: CK, guest: guestBody, services: extras9, specialRequests: 'Quiet room please' } })
const conf9 = r.json
check('POST /holds/:group/checkout → 201, waiting for the hotel to call', r.status === 201 && conf9.status === 'pending' && conf9.rooms === 2
  && conf9.paymentMethod === 'pay_at_hotel' && !!conf9.confirmBy && conf9.paymentStatus === 'unpaid' && conf9.alreadyConfirmed === false
  && conf9.guest.email === 'api.tester@example.com' && conf9.specialRequests === 'Quiet room please', show(r))
const q9 = await call(`/quote?roomTypeId=${classic.id}&checkIn=${day(260)}&checkOut=${day(262)}&rooms=2&adults=2&children=1&ages=7${perStay ? `&services=${perStay.id}:1` : ''}`)
check('the booked total matches the quote', Math.abs(Number(conf9.total) - Number(q9.json.total)) <= 0.02 && Number(conf9.servicesTotal) === Number(q9.json.servicesTotal),
  `booking ${conf9.total}, quote ${q9.json.total}`)
r = await call(`/holds/${ck.holdGroup}/checkout`, { method: 'POST', json: { clientId: CK, guest: guestBody, services: extras9 } })
check('a repeated submit → 200 with the same booking, flagged', r.status === 200 && r.json.alreadyConfirmed === true && r.json.reference === conf9.reference, show(r))
r = await lookup(conf9.references[1].toLowerCase(), 'API.TESTER@example.com')
check('POST /bookings/lookup reopens the confirmation by reference + email', r.status === 200 && r.json.reference === conf9.reference && r.json.hotel.name === 'Harbour House Valletta', show(r))
r = await lookup(conf9.reference, 'wrong@example.com')
check('lookup with the wrong email → 404 that says so', isErr(r, 404, /No booking matches that reference and email/), show(r))
r = await lookup('RV-12', 'a@b.co')
check('lookup with a malformed reference → 400', isErr(r, 400, /RV-1A2B3C4D/), show(r))
r = await call(`/holds/${ck.holdGroup}?clientId=${CK}`)
check('a confirmed hold is no longer a live hold → 410', r.status === 410, show(r))
r = await listAll('/admin/bookings/search', adminToken)
const desk9 = r.json.items?.filter((b) => conf9.references.includes(b.reference)) ?? []
check('the desk lists them as pending with the guest', desk9.length === 2 && desk9.every((b) => b.status === 'pending' && b.guest.fullName === 'Api Tester'), show(r))

r = await call('/holds', { method: 'POST', token: guestToken, json: holdBody(270, 271, 1, 'apitest-guest-ck') })
const gk = r.json
r = await call(`/holds/${gk.holdGroup}/checkout`, { method: 'POST', token: guestToken, json: { guest: { phone: '+356 7900 1234' } } })
check('a signed-in guest checks out with profile details (no browser id or address needed)', r.status === 201 && r.json.guest.email && r.json.guest.name, show(r))
const gref = r.json.reference
r = await lookup(gref, undefined, guestToken)
check('the guest reopens their booking without the email', r.status === 200 && r.json.reference === gref, show(r))

r = await call('/holds', { method: 'POST', json: holdBody(280, 281, 1, 'apitest-expire-ck') })
const ek = r.json
if (SERVICE_KEY) {
  await rest(`bookings?hold_group=eq.${ek.holdGroup}`, { method: 'PATCH', body: JSON.stringify({ hold_expires_at: new Date(Date.now() - 60_000).toISOString() }) })
  r = await call(`/holds/${ek.holdGroup}/checkout`, { method: 'POST', json: { clientId: 'apitest-expire-ck', guest: guestBody } })
  check('checkout after expiry → 410 saying it expired', isErr(r, 410, /expired/), show(r))
}

// --- Stage 10a: currency and online payment --------------------------------------------------
// Run with PAYSTACK_ALLOW_UNVERIFIED_DEV=true in supabase/functions/.env (simulated payments) or
// with neither key nor flag (Pay now refused). Real Paystack is not called by these tests.
r = await call('/config')
const payMode = r.json.onlinePayment
check('GET /config says how online payment works here', r.status === 200 && [null, 'simulated', 'paystack'].includes(payMode), show(r))
r = await call('/hotels/eko-bay-suites')
const ekoType10 = r.json.roomTypes?.[0]?.id
check('a hotel carries its own currency (Eko Bay Suites → NGN)', r.status === 200 && r.json.currency === 'NGN' && Number(r.json.roomTypes[0].basePrice) >= 100000, show(r))
r = await call(`/room-types/${ekoType10}`)
check('a room type carries its hotel\'s currency', r.status === 200 && r.json.hotel.currency === 'NGN', show(r))
r = await call('/hotels?minPrice=100&pageSize=50')
check('a price filter compares within one currency (USD by default)', r.status === 200 && r.json.items.length > 0 && r.json.items.every((h) => h.currency === 'USD'), show(r))
r = await call('/hotels?minPrice=100&currency=ngn&pageSize=50')
check('… or the currency asked for', r.status === 200 && r.json.items.length >= 1 && r.json.items.every((h) => h.currency === 'NGN'), show(r))
r = await call('/hotels?minPrice=100&currency=naira')
check('a bad currency → 400', isErr(r, 400, /3-letter/), show(r))
r = await call('/quote?roomTypeId=' + ekoType10 + `&checkIn=${day(300)}&checkOut=${day(302)}&rooms=1&adults=1`)
check('quotes are in the hotel\'s currency', r.status === 200 && r.json.currency === 'NGN', show(r))

const PAY = 'apitest-pay-1'
r = await call('/holds', { method: 'POST', json: holdBody(310, 312, 1, PAY) })
const ph = r.json
check('a hold says how the hotel takes payment', r.status === 201 && ph.currency === 'USD' && ph.paymentOptions?.payAtHotel === true && ph.paymentOptions?.online === true, show(r))
const payBody = { clientId: PAY, guest: guestBody }
if (payMode === 'simulated') {
  r = await call(`/holds/${ph.holdGroup}/payments`, { method: 'POST', json: { ...payBody, clientId: 'apitest-someone-else' } })
  check('another browser cannot start a payment for the hold → 404', isErr(r, 404, /Hold not found/), show(r))
  r = await call(`/holds/${ph.holdGroup}/payments`, { method: 'POST', json: payBody })
  const p1 = r.json
  check('POST /holds/:group/payments → 201 with a reference, the hold\'s total and currency', r.status === 201 && /^RVP-[0-9A-F]{20}$/.test(p1.reference)
    && Number(p1.amount) === Number(ph.total) && p1.currency === 'USD' && p1.provider === 'simulated' && p1.email === 'api.tester@example.com', show(r))
  r = await call(`/holds/${ph.holdGroup}/payments`, { method: 'POST', json: payBody })
  check('asking again → 200 with the same payment (never charged twice)', r.status === 200 && r.json.reference === p1.reference && r.json.reused === true, show(r))
  r = await call(`/payments/${p1.reference}/verify`, { method: 'POST', json: { clientId: 'apitest-someone-else', outcome: 'success' } })
  check('another browser cannot verify it → 404', isErr(r, 404, /Payment not found/), show(r))
  r = await call(`/payments/${p1.reference}/verify`, { method: 'POST', json: { clientId: PAY, outcome: 'closed' } })
  check('closing the popup → 202 pending', r.status === 202 && r.json.status === 'pending', show(r))
  r = await call(`/payments/${p1.reference}/verify`, { method: 'POST', json: { clientId: PAY, outcome: 'failed' } })
  check('a declined card → 402 saying nothing was charged', isErr(r, 402, /declined.*Nothing was charged/), show(r))
  r = await call(`/holds/${ph.holdGroup}?clientId=${PAY}`)
  check('… and the rooms are still held', r.status === 200 && r.json.status === 'held', show(r))
  r = await call(`/holds/${ph.holdGroup}/payments`, { method: 'POST', json: payBody })
  const p2 = r.json
  check('trying again starts a new payment', r.status === 201 && p2.reference !== p1.reference, show(r))
  r = await call(`/payments/${p2.reference.toLowerCase()}/verify`, { method: 'POST', json: { clientId: PAY, outcome: 'success' } })
  const paid = r.json
  check('a successful payment → 200 paid, booking confirmed, paid online', r.status === 200 && paid.status === 'paid' && paid.booking.status === 'confirmed'
    && paid.booking.paymentMethod === 'online' && paid.booking.paymentStatus === 'paid' && paid.alreadyConfirmed === false, show(r))
  r = await call(`/payments/${p2.reference}/verify`, { method: 'POST', json: { clientId: PAY, outcome: 'success' } })
  check('verifying again → the same booking, flagged', r.status === 200 && r.json.alreadyConfirmed === true && r.json.booking.reference === paid.booking.reference, show(r))
  r = await call(`/holds/${ph.holdGroup}/payments`, { method: 'POST', json: payBody })
  check('Pay now on a booked hold → 200 with the booking, nothing new to pay', r.status === 200 && r.json.alreadyConfirmed === true && r.json.booking.paymentStatus === 'paid', show(r))
  r = await lookup(paid.booking.reference, 'api.tester@example.com')
  check('the confirmation shows it was paid online', r.status === 200 && r.json.paymentMethod === 'online' && r.json.paymentStatus === 'paid', show(r))
  r = await listAll('/admin/bookings/search', adminToken)
  check('the desk sees the booking as paid', r.json.items?.some((b) => b.reference === paid.booking.reference && b.paymentStatus === 'paid'), show(r))

  r = await call('/holds', { method: 'POST', json: { roomTypeId: ekoType10, checkIn: day(320), checkOut: day(322), rooms: 1, adults: 1, clientId: 'apitest-pay-ngn' } })
  const ngnHold = r.json
  r = await call(`/holds/${ngnHold.holdGroup}/payments`, { method: 'POST', json: { clientId: 'apitest-pay-ngn', guest: guestBody } })
  check('an NGN hotel is paid in NGN', r.status === 201 && r.json.currency === 'NGN' && Number(r.json.amount) === Number(ngnHold.total), show(r))
} else {
  r = await call(`/holds/${ph.holdGroup}/payments`, { method: 'POST', json: payBody })
  check('without Paystack set up, Pay now → 503 naming the missing key', payMode === 'paystack' || isErr(r, 503, /PAYSTACK_SECRET_KEY/), show(r))
}

r = await call(`/admin/hotels/${ph.hotel.id}/settings`, { method: 'PATCH', token: adminToken, json: { acceptOnlinePayment: false } })
check('staff can switch online payment off for a hotel', r.status === 200 && r.json.acceptOnlinePayment === false, show(r))
r = await call('/holds', { method: 'POST', json: holdBody(330, 331, 1, 'apitest-pay-2') })
const ph2 = r.json
check('… then its holds offer pay at the property only', ph2.paymentOptions?.online === false && ph2.paymentOptions?.payAtHotel === true, show(r))
if (payMode) {
  r = await call(`/holds/${ph2.holdGroup}/payments`, { method: 'POST', json: { clientId: 'apitest-pay-2', guest: guestBody } })
  check('… and Pay now → 409 saying to pay at the property', isErr(r, 409, /Pay at the property/), show(r))
}
r = await call(`/admin/hotels/${ph.hotel.id}/settings`, { method: 'PATCH', token: adminToken, json: { acceptOnlinePayment: false, acceptPayAtHotel: false } })
check('a hotel must keep one way to pay → 400', isErr(r, 400, /at least one way to pay/), show(r))
r = await call(`/admin/hotels/${ph.hotel.id}/settings`, { method: 'PATCH', token: adminToken, json: { acceptOnlinePayment: true } })
check('online payment back on', r.status === 200 && r.json.acceptOnlinePayment === true, show(r))
r = await call(`/admin/hotels/${ph.hotel.id}`, { method: 'PATCH', token: adminToken, json: { currency: 'EUR' } })
check('the currency of a hotel with confirmed bookings is locked → 409', isErr(r, 409, /currency can change once none are left/), show(r))
r = await call(`/admin/hotels/${ph.hotel.id}`, { method: 'PATCH', token: adminToken, json: { currency: 'EURO' } })
check('a bad currency code → 400', isErr(r, 400, /currency/), show(r))
r = await call('/webhooks/paystack', { method: 'POST', body: '{}', headers: { 'x-paystack-signature': 'x', 'content-type': 'application/json' } })
check('the webhook refuses unsigned or unverifiable messages', payMode === 'paystack' ? isErr(r, 401) : isErr(r, 503, /PAYSTACK_SECRET_KEY/), show(r))

// --- Stage 10b: cancellations, refunds, emails -------------------------------------------------
r = await call('/config')
check('GET /config says how emails go out (logged without RESEND_API_KEY)', r.status === 200 && ['log', 'resend'].includes(r.json.email), show(r))
r = await call('/bookings/RV-00000000/cancel', { method: 'POST', json: { email: 'api.tester@example.com' } })
check('cancelling an unknown booking → 404', isErr(r, 404, /No booking matches/), show(r))
r = await call(`/admin/hotels/${ph.hotel.id}/settings`, { method: 'PATCH', token: adminToken, json: { freeCancellationHours: 800 } })
check('free cancellation is at most 720 hours → 400', isErr(r, 400, /freeCancellationHours/), show(r))
r = await call(`/admin/hotels/${ph.hotel.id}/settings`, { method: 'PATCH', token: adminToken, json: { freeCancellationHours: 48, lateCancellationRefundPercent: 25 } })
check('staff set the refund policy', r.status === 200 && r.json.freeCancellationHours === 48 && r.json.lateCancellationRefundPercent === 25, show(r))
await call(`/admin/hotels/${ph.hotel.id}/settings`, { method: 'PATCH', token: adminToken, json: { freeCancellationHours: 24, lateCancellationRefundPercent: 0 } })

const lookup10 = (ref) => lookup(ref, 'api.tester@example.com')
if (payMode === 'simulated') {
  const paidStay = async (from, to, client) => {
    const h = (await call('/holds', { method: 'POST', json: holdBody(from, to, 1, client) })).json
    const p = (await call(`/holds/${h.holdGroup}/payments`, { method: 'POST', json: { clientId: client, guest: guestBody } })).json
    return (await call(`/payments/${p.reference}/verify`, { method: 'POST', json: { clientId: client, outcome: 'success' } })).json.booking
  }
  const c1 = await paidStay(340, 342, 'apitest-cancel-1')
  r = await lookup10(c1.reference)
  check('the confirmation says what cancelling would mean (free window: all back)', r.status === 200 && r.json.cancellation?.canCancel === true
    && r.json.cancellation.refundPercentNow === 100 && Number(r.json.cancellation.refundAmountNow) === Number(c1.total) && r.json.refunds?.length === 0, show(r))
  r = await call(`/bookings/${c1.reference}/cancel`, { method: 'POST', json: { email: 'someone@else.com' } })
  check('cancelling needs the booking\'s email → 404', isErr(r, 404, /No booking matches/), show(r))
  r = await call(`/bookings/${c1.reference}/cancel`, { method: 'POST', json: { email: 'api.tester@example.com' } })
  check('POST /bookings/:ref/cancel → cancelled, simulated refund processed in full', r.status === 200 && r.json.status === 'cancelled' && r.json.alreadyCancelled === false
    && r.json.refunds?.length === 1 && r.json.refunds[0].status === 'processed' && Number(r.json.refunds[0].amount) === Number(c1.total)
    && r.json.paymentStatus === 'refunded' && r.json.cancelledBy === 'guest', show(r))
  r = await call(`/bookings/${c1.reference}/cancel`, { method: 'POST', json: { email: 'api.tester@example.com' } })
  check('cancelling again → 200 alreadyCancelled, no second refund', r.status === 200 && r.json.alreadyCancelled === true && r.json.refunds.length === 1, show(r))
  r = await call(`/admin/refunds/${'RVR-0123456789ABCDEF0123'}/retry`, { method: 'POST', token: adminToken, json: {} })
  check('retrying an unknown refund → 404', isErr(r, 404, /Refund not found/), show(r))
  const desk10 = (await listAll('/admin/bookings/search', adminToken)).json.items?.find((b) => b.reference === c1.reference)
  r = await call(`/admin/bookings/${desk10?.id}`, { method: 'PATCH', token: adminToken, json: { status: 'confirmed' } })
  check('a refunded booking can\'t be reopened at the desk → 409', isErr(r, 409, /refunded/), show(r))

  const c2 = await paidStay(350, 351, 'apitest-cancel-2')
  const desk2 = (await listAll('/admin/bookings/search', adminToken)).json.items?.find((b) => b.reference === c2.reference)
  r = await call(`/admin/bookings/${desk2?.id}`, { method: 'PATCH', token: adminToken, json: { status: 'cancelled' } })
  check('the desk cancels a paid booking', r.status === 200 && r.json.status === 'cancelled', show(r))
  r = await lookup10(c2.reference)
  check('… and it is refunded in full, cancelled by the hotel', r.status === 200 && r.json.cancelledBy === 'staff' && r.json.refunds?.[0]?.status === 'processed'
    && Number(r.json.refunds[0].amount) === Number(c2.total) && r.json.paymentStatus === 'refunded', show(r))

  r = await call('/holds', { method: 'POST', json: holdBody(360, 361, 1, 'apitest-cancel-3') })
  r = await call(`/holds/${r.json.holdGroup}/checkout`, { method: 'POST', json: { clientId: 'apitest-cancel-3', guest: guestBody } })
  const c3 = r.json
  r = await call(`/bookings/${c3.reference}/cancel`, { method: 'POST', json: { email: 'api.tester@example.com' } })
  check('cancelling a pay-at-hotel booking refunds nothing', r.status === 200 && r.json.status === 'cancelled' && r.json.refunds.length === 0 && r.json.paymentStatus === 'unpaid', show(r))

  r = await call('/admin/outbox/run', { method: 'POST', token: adminToken, json: {} })
  check('POST /admin/outbox/run (main admin) runs both queues', r.status === 200 && typeof r.json.emails?.logged === 'number', show(r))
  r = await call('/admin/outbox/run', { method: 'POST', token: guestToken, json: {} })
  check('… guests can\'t run it → 403', isErr(r, 403), show(r))
  if (SERVICE_KEY) {
    const mails = await (await rest(`email_outbox?booking_reference=in.(${c1.reference},${c3.reference})&select=kind,status,to_email`)).json()
    const kinds = (mails ?? []).map((m) => m.kind).sort().join(',')
    check('emails were queued and sent (or logged): confirmed, cancelled, refunded', kinds === 'booking_cancelled,booking_cancelled,booking_confirmed,booking_confirmed,refund_processed'
      && mails.every((m) => ['sent', 'logged'].includes(m.status) && m.to_email === 'api.tester@example.com'), JSON.stringify(mails))
  }
}

// --- Stage 18.7: "manage my booking" links ----------------------------------------------------------
if (SERVICE_KEY) {
  r = await call('/holds', { method: 'POST', json: holdBody(370, 372, 1, 'apitest-manage-1') })
  r = await call(`/holds/${r.json.holdGroup}/checkout`, { method: 'POST', json: { clientId: 'apitest-manage-1', guest: guestBody } })
  const m187 = r.json
  check('18.7 fixture: a guest books without an account', r.status === 201 || r.status === 200, show(r))
  const b187 = await (await rest(`bookings?reference=eq.${m187.reference}&select=id`)).json()
  r = await call(`/admin/bookings/${b187[0]?.id}`, { method: 'PATCH', token: adminToken, json: { status: 'confirmed' } })
  check('18.7 fixture: the desk confirms the booking', r.status === 200, show(r))
  await call('/admin/outbox/run', { method: 'POST', token: adminToken, json: {} })
  const sent187 = await (await rest(`booking_links?booking_reference=eq.${m187.reference}&select=token_hash,expires_at`)).json()
  check('18.7 sending the confirmation email issued a manage link (stored as a hash)', Array.isArray(sent187) && sent187.length >= 1
    && /^[0-9a-f]{64}$/.test(sent187[0].token_hash), JSON.stringify(sent187).slice(0, 160))
  // The token itself only exists in the email; issue one the way the server does to test the endpoints.
  const issue = async () => (await rest('rpc/issue_booking_link', { method: 'POST', body: JSON.stringify({ p_reference: m187.reference }) })).json()
  const t187 = await issue()
  r = await fetch(`${API_URL}/rest/v1/rpc/issue_booking_link`, { method: 'POST', headers: { apikey: ANON_KEY, 'content-type': 'application/json' }, body: JSON.stringify({ p_reference: m187.reference }) })
  check('18.7 guests cannot issue links through the REST API', r.status === 401 || r.status === 403 || r.status === 404, String(r.status))
  r = await call('/bookings/manage', { method: 'POST', json: { token: t187 } })
  check('18.7 POST /bookings/manage opens the booking from the link alone', r.status === 200 && r.json.reference === m187.reference
    && r.json.cancellation?.canCancel === true, show(r))
  r = await call('/bookings/manage', { method: 'POST', json: { token: 'f'.repeat(64) } })
  check('18.7 … a link that was never issued → 404', isErr(r, 404, /isn't valid/), show(r))
  r = await call('/bookings/manage', { method: 'POST', json: { token: 'abc' } })
  check('18.7 … a cut-off link → 400', isErr(r, 400, /isn't complete/), show(r))
  const old187 = await issue()
  await rest(`booking_links?token_hash=eq.${createHash('sha256').update(old187).digest('hex')}`, { method: 'PATCH', body: JSON.stringify({ expires_at: new Date(Date.now() - 60_000).toISOString() }) })
  r = await call('/bookings/manage', { method: 'POST', json: { token: old187 } })
  check('18.7 … an expired link → 410 saying so', isErr(r, 410, /expired/), show(r))
  r = await call('/bookings/manage/cancel', { method: 'POST', json: { token: t187 } })
  check('18.7 POST /bookings/manage/cancel cancels from the link', r.status === 200 && r.json.status === 'cancelled' && r.json.alreadyCancelled === false
    && r.json.cancelledBy === 'guest', show(r))
  r = await call('/bookings/manage/cancel', { method: 'POST', json: { token: t187 } })
  check('18.7 … again → alreadyCancelled', r.status === 200 && r.json.alreadyCancelled === true, show(r))
  r = await call('/bookings/manage', { method: 'POST', json: { token: t187 } })
  check('18.7 … and the link still shows the (now cancelled) booking', r.status === 200 && r.json.status === 'cancelled', show(r))
}

// --- Stage 18.8: the super-admin panel ----------------------------------------------------------------
r = await call('/admin/platform')
check('18.8 GET /admin/platform needs a staff session → 401', isErr(r, 401), show(r))
r = await call('/admin/platform', { token: guestToken })
check('18.8 … guests → 403', isErr(r, 403), show(r))
r = await call('/admin/platform', { token: adminToken })
const eko188 = r.json?.organizations?.flatMap((o) => o.properties).find((p) => p.slug === 'eko-bay-suites')
check('18.8 GET /admin/platform (super admin): organizations, owners, properties and counts, in camelCase', r.status === 200
  && Array.isArray(r.json.organizations) && typeof r.json.totals?.awaitingReview === 'number' && typeof r.json.totals?.bookings30d === 'number'
  && eko188?.status === 'active' && typeof eko188.bookings30d === 'number' && 'lastChange' in eko188, show(r))
r = await call('/admin/properties/not-a-uuid/status', { method: 'POST', token: adminToken, json: { status: 'active' } })
check('18.8 POST /admin/properties/:id/status: a bad id → 400', isErr(r, 400, /UUID/), show(r))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: adminToken, json: { status: 'pending' } })
check('18.8 … only active or suspended → 400', isErr(r, 400, /status/), show(r))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: adminToken, json: { status: 'suspended', why: 'x' } })
check('18.8 … unknown fields → 400', isErr(r, 400), show(r))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: guestToken, json: { status: 'suspended', reason: 'x' } })
check('18.8 … guests → 403', isErr(r, 403), show(r))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: adminToken, json: { status: 'active' } })
check('18.8 … approving a live property → 409', isErr(r, 409, /already active/), show(r))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: adminToken, json: { status: 'suspended' } })
check('18.8 … suspending without a reason → 400', isErr(r, 400, /why/i), show(r))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: adminToken, json: { status: 'suspended', reason: 'API test: paused for a check' } })
check('18.8 the super admin suspends a property', r.status === 200 && r.json.status === 'suspended' && r.json.isActive === false && r.json.reason === 'API test: paused for a check', show(r))
r = await call('/site/eko-bay-suites')
check('18.8 … its address now says it is paused', r.status === 200 && r.json.status === 'suspended', show(r))
r = await call('/hotels/eko-bay-suites')
check('18.8 … and guests can no longer open it', r.status === 404, show(r))
r = await call('/admin/platform', { token: adminToken })
const eko188b = r.json?.organizations?.flatMap((o) => o.properties).find((p) => p.slug === 'eko-bay-suites')
check('18.8 … the panel shows why', eko188b?.status === 'suspended' && eko188b.lastChange?.reason === 'API test: paused for a check', JSON.stringify(eko188b?.lastChange))
r = await call(`/admin/properties/${eko188?.id}/status`, { method: 'POST', token: adminToken, json: { status: 'active' } })
check('18.8 the super admin reactivates it', r.status === 200 && r.json.status === 'active' && r.json.isActive === true, show(r))

// Property site: the hotel's own logo and its organization's live properties (Hotels or Rooms link).
r = await call('/site/eko-bay-suites')
check('GET /site/:slug lists the organization\'s live properties (slug, name, logoUrl) and the hotel\'s logo', r.status === 200
  && Array.isArray(r.json.properties) && r.json.properties.some((p) => p.slug === 'eko-bay-suites') && 'logoUrl' in r.json
  && r.json.properties.every((p) => Object.keys(p).sort().join() === 'logoUrl,name,slug'), show(r))
r = await call(`/admin/hotels/${eko188?.id}`, { method: 'PATCH', token: adminToken, json: { logoUrl: 'http://img.example.com/eko.png' } })
check('PATCH /admin/hotels/:id refuses a logo that is not an https link → 400', isErr(r, 400, /https/), show(r))
r = await call(`/admin/hotels/${eko188?.id}`, { method: 'PATCH', token: adminToken, json: { logoUrl: 'https://img.example.com/eko.png' } })
check('PATCH /admin/hotels/:id sets the hotel\'s logo', r.status === 200 && r.json.logoUrl === 'https://img.example.com/eko.png', show(r))
r = await call(`/admin/hotels/${eko188?.id}`, { token: adminToken })
check('… GET /admin/hotels/:id returns it', r.status === 200 && r.json.logoUrl === 'https://img.example.com/eko.png', show(r))
r = await call('/site/eko-bay-suites')
check('… and the property site shows it', r.json?.logoUrl === 'https://img.example.com/eko.png', show(r))
await call(`/admin/hotels/${eko188?.id}`, { method: 'PATCH', token: adminToken, json: { logoUrl: null } })
{
  // An uploaded logo: a file in the hotel's own folder of the room-images bucket, shown at its public address.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const logoForm = (type = 'image/png', bytes = png) => { const f = new FormData(); f.append('file', new Blob([bytes], { type }), 'logo.png'); return f }
  const logoAt = new RegExp(`/storage/v1/object/public/room-images/${eko188?.id}/logo/[0-9a-f-]{36}\\.png$`)
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'POST', token: adminToken, body: logoForm('image/svg+xml', Buffer.from('<svg/>')) })
  check('POST /admin/hotels/:id/logo refuses an SVG → 415', isErr(r, 415, /PNG/), show(r))
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'POST', token: guestToken, body: logoForm() })
  check('… and a guest → 403', r.status === 403, show(r))
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'POST', token: adminToken, body: logoForm() })
  const logo1 = r.json?.logoUrl
  check('POST /admin/hotels/:id/logo uploads the hotel\'s logo (201) to a public address', r.status === 201 && logoAt.test(logo1 ?? '') && r.json.logoUploaded === true, show(r))
  if (logo1) check('… which serves the image', (await fetch(logo1)).status === 200)
  r = await call('/site/eko-bay-suites')
  check('… the property site shows it (never the private path)', r.json?.logoUrl === logo1 && !('logoPath' in r.json)
    && r.json.properties.find((p) => p.slug === 'eko-bay-suites')?.logoUrl === logo1, show(r))
  r = await call(`/admin/hotels/${eko188?.id}`, { token: adminToken })
  check('… GET /admin/hotels/:id says it is an uploaded file', r.json?.logoUrl === logo1 && r.json.logoUploaded === true && !('logoPath' in r.json), show(r))
  r = await call(`/admin/hotels/${eko188?.id}`, { method: 'PATCH', token: adminToken, json: { logoUrl: null, name: r.json?.name } })
  check('… saving the details without a link keeps the uploaded logo', r.status === 200 && r.json.logoUrl === logo1, show(r))
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'POST', token: adminToken, body: logoForm() })
  const logo2 = r.json?.logoUrl
  check('… uploading again replaces it', r.status === 201 && logoAt.test(logo2 ?? '') && logo2 !== logo1, show(r))
  if (logo1) check('… and removes the old file', (await fetch(logo1)).status >= 400)
  r = await call(`/admin/hotels/${eko188?.id}`, { method: 'PATCH', token: adminToken, json: { logoUrl: 'https://img.example.com/eko.png' } })
  check('… a logo link replaces the uploaded file', r.status === 200 && r.json.logoUrl === 'https://img.example.com/eko.png' && r.json.logoUploaded === false, show(r))
  if (logo2) check('… and removes it', (await fetch(logo2)).status >= 400)
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/hotels/:id/logo with no uploaded file → 404', r.status === 404, show(r))
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'POST', token: adminToken, body: logoForm() })
  r = await call(`/admin/hotels/${eko188?.id}/logo`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/hotels/:id/logo removes the uploaded logo (204)', r.status === 204, show(r))
  r = await call('/site/eko-bay-suites')
  check('… and the site shows the hotel\'s name again', r.json?.logoUrl === null, show(r))
}
r = await call('/hotels/eko-bay-suites')
check('18.8 … and guests can book it again', r.status === 200, show(r))
// Suspending un-features a hotel (reactivating doesn't feature it again): put the seed back.
await call(`/admin/hotels/${eko188?.id}`, { method: 'PATCH', token: adminToken, json: { isFeatured: true } })

// --- Stage 11: the guest's own area --------------------------------------------------------------
r = await call('/me/bookings')
check('GET /me/bookings needs a session → 401', isErr(r, 401), show(r))
r = await call('/me/bookings', { token: adminToken })
check('… and a guest account → 403 for staff', isErr(r, 403), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, json: { settings: { theme: 'pink' } } })
check('PATCH /me: an unknown theme → 400', isErr(r, 400, /theme/), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, json: { settings: { isAdmin: true } } })
check('… an unknown setting → 400', isErr(r, 400, /Unknown setting/), show(r))
r = await call('/me', { method: 'PATCH', token: guestToken, json: { defaultPaymentMethodId: '00000000-0000-4000-8000-000000000001' } })
check("… a card that isn't yours as default → 404", isErr(r, 404, /not saved on this account/), show(r))

const email11 = `user11-${Date.now()}@roomsville.test`
const signup11 = await signUpConfirmed(email11, 'user-area-test-1', { full_name: 'Area Tester', phone: '+234 803 000 2222' })
const t11 = signup11.token
const id11 = signup11.id
r = await call('/me', { method: 'PATCH', token: t11, json: { settings: { theme: 'dark', marketingEmails: true } } })
check('PATCH /me saves settings', r.status === 200 && r.json.profile?.settings?.theme === 'dark' && r.json.profile.settings.marketingEmails === true, show(r))
r = await call('/me', { method: 'PATCH', token: t11, json: { settings: { tripReminders: false } } })
check('… a partial change keeps the other settings', r.status === 200 && r.json.profile?.settings?.theme === 'dark' && r.json.profile.settings.tripReminders === false, show(r))
r = await call('/me', { token: t11 })
check('GET /me returns the saved settings (they survive signing in again)', r.json.profile?.settings?.theme === 'dark', show(r))

if (payMode === 'simulated' && t11) {
  const stay11 = async (from, to, client) => {
    const h = (await call('/holds', { method: 'POST', token: t11, json: holdBody(from, to, 1, client) })).json
    const p = (await call(`/holds/${h.holdGroup}/payments`, { method: 'POST', token: t11, json: { clientId: client, guest: {} } })).json
    return (await call(`/payments/${p.reference}/verify`, { method: 'POST', token: t11, json: { clientId: client, outcome: 'success' } })).json.booking
  }
  const b11 = await stay11(370, 372, 'apitest-user11-1')
  r = await call('/me/payment-methods', { token: t11 })
  const card11 = r.json.items?.[0]
  check('paying online while signed in saves the card, and it becomes the default', r.status === 200 && r.json.items.length === 1
    && card11.last4 === '4081' && card11.provider === 'simulated' && r.json.defaultId === card11.id, show(r))
  check('… without the Paystack authorization code', card11 && !('authorizationCode' in card11) && !('signature' in card11), JSON.stringify(card11))
  await stay11(380, 381, 'apitest-user11-2')
  r = await call('/me/payment-methods', { token: t11 })
  check('paying again with the same card does not add another', r.json.items?.length === 1, show(r))
  const direct = await fetch(`${API_URL}/rest/v1/payment_methods?select=authorization_code`, { headers: { apikey: ANON_KEY, Authorization: `Bearer ${t11}` } })
  check('PostgREST refuses the authorization code even to the card owner', direct.status === 401 || direct.status === 403, String(direct.status))
  r = await call('/me/payment-methods', { token: guestToken })
  check("another guest doesn't see the card", r.status === 200 && !r.json.items.some((c) => c.id === card11?.id), show(r))

  r = await call('/me/bookings', { token: t11 })
  check('GET /me/bookings lists the account\'s stays with cancellation terms', r.status === 200 && r.json.items.length === 2
    && r.json.items.some((b) => b.reference === b11.reference && b.cancellation?.canCancel === true), show(r))
  r = await call('/me/transactions', { token: t11 })
  check('GET /me/transactions lists the payments', r.status === 200 && r.json.items.length === 2 && r.json.items.every((t) => t.kind === 'payment' && /^RVP-/.test(t.paymentReference)), show(r))
  await call('/admin/outbox/run', { method: 'POST', token: adminToken, json: {} })
  r = await call('/me/notifications', { token: t11 })
  check('GET /me/notifications lists the emails about those stays', r.status === 200 && r.json.emails.filter((e) => e.kind === 'booking_confirmed').length === 2
    && ['log', 'resend'].includes(r.json.emailMode), show(r))

  r = await call('/me/deletion', { token: t11 })
  check('GET /me/deletion lists the upcoming stays', r.status === 200 && r.json.blockers.length === 2, show(r))
  r = await call('/me', { method: 'DELETE', token: t11, json: { confirmEmail: 'wrong@example.com' } })
  check('DELETE /me with the wrong email → 400, nothing deleted', isErr(r, 400, /isn't this account's email/), show(r))
  r = await call('/me', { method: 'DELETE', token: t11, json: { confirmEmail: email11 } })
  check('DELETE /me with an upcoming stay → 409', isErr(r, 409, /upcoming stays/), show(r))
  for (const b of (await call('/me/bookings', { token: t11 })).json.items) await call(`/bookings/${b.reference}/cancel`, { method: 'POST', token: t11, json: {} })
  r = await call('/me/transactions', { token: t11 })
  check('… cancelling refunds the payments (refunds listed under transactions)', r.json.items?.filter((t) => t.kind === 'refund').length === 2, show(r))
  r = await call(`/me/payment-methods/${card11.id}`, { method: 'DELETE', token: guestToken })
  check("a guest can't remove someone else's card → 404", isErr(r, 404), show(r))
  r = await call(`/me/payment-methods/${card11.id}`, { method: 'DELETE', token: t11 })
  check('DELETE /me/payment-methods/:id removes the card (no default left)', r.status === 200 && r.json.defaultId === null, show(r))
  r = await call('/me', { method: 'DELETE', token: t11, json: { confirmEmail: email11.toUpperCase() } })
  check('DELETE /me deletes the account once nothing is upcoming', r.status === 200 && r.json.deleted === true, show(r))
  r = await call('/me', { token: t11 })
  check('… its session stops working', isErr(r, 401), show(r))
  if (SERVICE_KEY) {
    const kept = await (await rest(`bookings?reference=eq.${b11.reference}&select=user_id,guest_email`)).json()
    check('… and its bookings stay with the hotel, unlinked', kept.length === 1 && kept[0].user_id === null && kept[0].guest_email === email11, JSON.stringify(kept))
  }
} else if (id11 && SERVICE_KEY) {
  await fetch(`${API_URL}/auth/v1/admin/users/${id11}`, { method: 'DELETE', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } })
}

// --- Stage 12: reviews and moderation ------------------------------------------------------------
r = await call('/me/reviews', { method: 'POST', json: { bookingReference: 'RV-00000000', rating: 5 } })
check('POST /me/reviews needs a session → 401', isErr(r, 401), show(r))
r = await call('/me/reviews', { method: 'POST', token: adminToken, json: { bookingReference: 'RV-00000000', rating: 5 } })
check('… and a guest account → 403 for staff', isErr(r, 403), show(r))
r = await call('/me/reviews', { method: 'POST', token: guestToken, json: { bookingReference: 'RV-00000000', rating: 0 } })
check('… a rating outside 1–5 → 400', isErr(r, 400, /1 to 5/), show(r))
r = await call('/me/reviews', { method: 'POST', token: guestToken, json: { bookingReference: 'RV-00000000', rating: 5 } })
check('… a booking not on this account → 404', isErr(r, 404, /not found on this account/), show(r))
r = await call('/admin/reviews', { token: guestToken })
check('GET /admin/reviews is staff only → 403', isErr(r, 403), show(r))
r = await call('/admin/reviews?status=gone', { token: adminToken })
check('… an unknown status → 400', isErr(r, 400, /"status"/), show(r))

if (SERVICE_KEY) {
  const me12 = (await call('/me', { token: guestToken })).json.profile
  const room12 = (await (await rest(`rooms?hotel_id=eq.${harbour.id}&select=id&limit=1`)).json())[0]
  const book12 = async (from, to, status, client) => (await (await rest('bookings', {
    method: 'POST', headers: { Prefer: 'return=representation', 'Content-Type': 'application/json' },
    body: JSON.stringify({ hotel_id: harbour.id, room_id: room12.id, user_id: me12.id, guest_name: me12.fullName, guest_email: GUEST.email,
      check_in: day(from), check_out: day(to), status_id: status, client_id: client }),
  })).json())[0]
  const done12 = await book12(-30, -28, 3, 'apitest-review12-done')
  const next12 = await book12(400, 402, 2, 'apitest-review12-next')
  check('test stays for reviews were created', !!done12?.reference && !!next12?.reference, JSON.stringify(done12))

  r = await call('/me/reviews', { method: 'POST', token: guestToken, json: { bookingReference: next12.reference, rating: 5 } })
  check('reviewing a stay that has not happened → 409', isErr(r, 409, /once you have checked out/), show(r))
  const before12 = (await call('/hotels/harbour-house-valletta')).json
  r = await call('/me/reviews', { method: 'POST', token: guestToken, json: { bookingReference: done12.reference.toLowerCase(), rating: 4, title: '  Harbour views ', body: 'Quiet and clean.' } })
  const rev12 = r.json
  check('POST /me/reviews on a completed stay → 201, pending, trimmed', r.status === 201 && rev12.status === 'pending' && rev12.title === 'Harbour views'
    && rev12.stayReference === done12.reference && rev12.hotel?.slug === 'harbour-house-valletta', show(r))
  r = await call('/me/reviews', { method: 'POST', token: guestToken, json: { bookingReference: done12.reference, rating: 3 } })
  check('… a second review of the same stay → 409', isErr(r, 409, /already reviewed/), show(r))
  r = await call('/hotels/harbour-house-valletta', { token: guestToken })
  check('a pending review is not on the hotel page, even for its author', r.status === 200 && !r.json.reviews.some((v) => v.id === rev12.id), show(r))
  check('hotel detail carries ratingCounts for 1–5 stars', before12.ratingCounts && ['1', '2', '3', '4', '5'].every((k) => typeof before12.ratingCounts[k] === 'number'), JSON.stringify(before12.ratingCounts))
  r = await call('/me/reviews', { token: guestToken })
  check('GET /me/reviews shows it to its author as pending', r.status === 200 && r.json.items.some((v) => v.id === rev12.id && v.status === 'pending'), show(r))

  r = await call('/admin/reviews?status=pending', { token: adminToken })
  check('GET /admin/reviews lists pending reviews with the booking and counts', r.status === 200 && r.json.counts.pending >= 1
    && r.json.items.some((v) => v.id === rev12.id && v.booking?.reference === done12.reference && v.hotel?.name), show(r))
  r = await call(`/admin/reviews/${rev12.id}`, { method: 'PATCH', token: guestToken, json: { status: 'approved' } })
  check("a guest can't approve a review → 403", isErr(r, 403), show(r))
  r = await call(`/admin/reviews/${rev12.id}`, { method: 'PATCH', token: adminToken, json: { status: 'approved', note: 'Thanks for staying!', title: 'x' } })
  check('… staff never send the words → 400', isErr(r, 400, /Unknown field/), show(r))
  r = await call(`/admin/reviews/${rev12.id}`, { method: 'PATCH', token: adminToken, json: { status: 'approved', note: 'Thanks for staying!' } })
  check('PATCH /admin/reviews/:id approves it, stamped', r.status === 200 && r.json.status === 'approved' && !!r.json.moderatedAt && r.json.moderationNote === 'Thanks for staying!', show(r))
  r = await call('/hotels/harbour-house-valletta')
  check('approved: it is on the hotel page with a short author name, and in the summary', r.json.reviews?.some((v) => v.id === rev12.id && /^\S+( \S\.)?$/.test(v.author))
    && r.json.reviewCount === before12.reviewCount + 1 && r.json.ratingCounts['4'] === before12.ratingCounts['4'] + 1, show(r))

  r = await call(`/me/reviews/${rev12.id}`, { method: 'PATCH', token: guestToken, json: { rating: 2, body: 'Changed my mind.' } })
  check('PATCH /me/reviews/:id: an edit goes back to pending and clears the note', r.status === 200 && r.json.status === 'pending' && r.json.rating === 2 && r.json.moderationNote === null, show(r))
  r = await call('/hotels/harbour-house-valletta')
  check('… and leaves the hotel page until approved again', !r.json.reviews?.some((v) => v.id === rev12.id) && r.json.reviewCount === before12.reviewCount, show(r))
  r = await call(`/admin/reviews/${rev12.id}`, { method: 'PATCH', token: adminToken, json: { status: 'hidden', note: 'Please keep reviews about the stay.' } })
  check('staff can hide it', r.status === 200 && r.json.status === 'hidden', show(r))
  r = await call('/me/reviews', { token: guestToken })
  check('… the author sees it hidden, with the note', r.json.items?.some((v) => v.id === rev12.id && v.status === 'hidden' && /keep reviews/.test(v.moderationNote)), show(r))
  r = await call(`/me/reviews/${rev12.id}`, { method: 'DELETE', token: adminToken })
  check("staff can't use the guest's delete → 403", isErr(r, 403), show(r))
  r = await call(`/me/reviews/${rev12.id}`, { method: 'DELETE', token: guestToken })
  check('DELETE /me/reviews/:id removes it', r.status === 200 && r.json.removed === rev12.id, show(r))
  r = await call(`/me/reviews/${rev12.id}`, { method: 'DELETE', token: guestToken })
  check('… a second delete → 404', isErr(r, 404), show(r))
}

// --- Stage 13: notifications --------------------------------------------------------------------
r = await call('/notifications')
check('GET /notifications needs a session → 401', isErr(r, 401), show(r))
r = await call('/notifications/read', { method: 'POST', token: guestToken, json: { ids: ['not-an-id'] } })
check('POST /notifications/read with bad ids → 400', isErr(r, 400, /"ids"/), show(r))
r = await call('/admin/notification-settings', { token: guestToken })
check('GET /admin/notification-settings is staff only → 403', isErr(r, 403), show(r))

if (SERVICE_KEY) {
  const me13 = (await call('/me', { token: guestToken })).json.profile
  const staffMe13 = (await call('/me', { token: adminToken })).json
  const adminId13 = staffMe13.user?.id ?? staffMe13.profile?.id ?? staffMe13.id
  const room13 = (await (await rest(`rooms?hotel_id=eq.${harbour.id}&select=id&limit=1`)).json())[0]
  const b13 = (await (await rest('bookings', {
    method: 'POST', headers: { Prefer: 'return=representation', 'Content-Type': 'application/json' },
    body: JSON.stringify({ hotel_id: harbour.id, room_id: room13.id, user_id: me13.id, guest_name: me13.fullName, guest_email: GUEST.email,
      check_in: day(410), check_out: day(412), status_id: 2, client_id: 'apitest-notify13' }),
  })).json())[0]
  await rest(`bookings?id=eq.${b13.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ confirmed_at: new Date().toISOString() }) })

  r = await call('/notifications', { token: guestToken })
  const n13 = r.json.items?.find((n) => n.bookingReference === b13.reference && n.kind === 'booking_confirmed')
  check('a confirmed booking appears in the guest\'s inbox (camelCase, with source and suppressToast)', r.status === 200 && !!n13
    && n13.source === 'db:bookings.confirmed' && n13.metadata?.suppressToast === true && n13.readAt === null && r.json.unreadCount >= 1, show(r))
  const unread13 = r.json.unreadCount
  r = await call('/notifications?unread=maybe', { token: guestToken })
  check('… ?unread must be true or false → 400', isErr(r, 400), show(r))
  r = await call('/notifications', { token: adminToken })
  check('… and staff get "New booking"', r.json.items?.some((n) => n.bookingReference === b13.reference && n.title === 'New booking' && n.recipient === 'staff'), show(r))
  r = await call('/notifications/read', { method: 'POST', token: adminToken, json: { ids: [n13.id] } })
  check("staff can't mark a guest's notification read", r.status === 200 && r.json.updated === 0, show(r))
  r = await call('/notifications/read', { method: 'POST', token: guestToken, json: { ids: [n13.id] } })
  check('POST /notifications/read marks it read', r.status === 200 && r.json.updated === 1 && r.json.unreadCount === unread13 - 1, show(r))
  r = await call('/notifications?unread=true', { token: guestToken })
  check('… and ?unread=true leaves it out', r.status === 200 && !r.json.items.some((n) => n.id === n13.id), show(r))
  r = await call(`/notifications/${n13.id}`, { method: 'DELETE', token: guestToken })
  check('DELETE /notifications/:id clears it', r.status === 200 && r.json.removed === n13.id, show(r))
  r = await call(`/notifications/${n13.id}`, { method: 'DELETE', token: guestToken })
  check('… a second time → 404', isErr(r, 404), show(r))

  r = await call('/admin/notification-settings', { token: adminToken })
  const self13 = r.json.staff?.find((a) => a.id === adminId13) ?? r.json.staff?.[0]
  check('GET /admin/notification-settings: the main admin sees the staff × event grid (all on by default)', r.status === 200 && r.json.canEdit === true
    && r.json.kinds.length === 10 && r.json.kinds.includes('enquiry_received') && self13 && Object.values(self13.events).every((v) => v === true), show(r))
  r = await call('/admin/notification-settings', { method: 'PUT', token: adminToken, json: { adminId: self13.id, kind: 'review_published', enabled: false } })
  check('… guest-only events cannot be set for staff → 400', isErr(r, 400, /"kind"/), show(r))
  r = await call('/admin/notification-settings', { method: 'PUT', token: adminToken, json: { adminId: self13.id, kind: 'booking_cancelled', enabled: false } })
  check('PUT /admin/notification-settings switches an event off', r.status === 200 && r.json.events?.booking_cancelled === false && r.json.events?.booking_confirmed === true, show(r))
  await rest(`bookings?id=eq.${b13.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ status_id: 4 }) })
  r = await call('/notifications', { token: adminToken })
  check('… and that staff member no longer hears about it', !r.json.items?.some((n) => n.bookingReference === b13.reference && n.kind === 'booking_cancelled'), show(r))
  r = await call('/notifications', { token: guestToken })
  check('… while the guest still does', r.json.items?.some((n) => n.bookingReference === b13.reference && n.kind === 'booking_cancelled'), show(r))
  r = await call('/admin/notification-settings', { method: 'PUT', token: adminToken, json: { adminId: self13.id, kind: 'booking_cancelled', enabled: true } })
  check('… and back on', r.status === 200 && r.json.events?.booking_cancelled === true, show(r))
  await rest(`notifications?booking_reference=eq.${b13.reference}`, { method: 'DELETE' })
  await rest(`staff_notification_settings?admin_id=eq.${self13.id}`, { method: 'DELETE' })
}

// --- Stage 14a: admin operations --------------------------------------------------------------------
const desk14 = [] // references of desk bookings made here, removed at the end
const types14 = [] // room types made here
r = await call('/admin/bookings', { method: 'POST', token: guestToken, json: {} })
check('POST /admin/bookings is staff only → 403', isErr(r, 403), show(r))
r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: { roomId: 'x' } })
check('… names a missing field → 400', isErr(r, 400, /"checkIn" is required/), show(r))
r = await call('/admin/bookings/not-a-uuid', { token: adminToken })
check('GET /admin/bookings/:id needs a UUID → 400', isErr(r, 400), show(r))
r = await call('/admin/rooms/00000000-0000-4000-8000-000000000000/calendar?from=2027-01-02&to=2027-01-01', { token: adminToken })
check('GET /admin/rooms/:id/calendar wants to > from → 400', isErr(r, 400, /after/), show(r))
r = await call('/admin/guests/contact:someone@example.com', { method: 'PATCH', token: adminToken, json: { city: 'Lagos' } })
check('PATCH /admin/guests for a guest without an account → 400 that says why', isErr(r, 400, /without an account/), show(r))

{
  const rooms14 = (await call('/admin/rooms', { token: adminToken })).json.items
  const room14 = rooms14.find((x) => x.hotel.id === harbour.id && x.status === 'available' && x.isActive)
  const me14 = (await call('/me', { token: guestToken })).json.profile
  const body14 = { roomId: room14.id, checkIn: day(500), checkOut: day(502), adults: 1, childAges: [], guestName: 'Desk Guest',
    guestEmail: GUEST.email, guestPhone: '+356 2100 0000', userId: me14.id }
  r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: body14 })
  const b14 = r.json
  if (b14?.reference) desk14.push(b14.reference)
  check('POST /admin/bookings makes a confirmed pay-at-hotel desk booking → 201 with its details', r.status === 201 && b14.status === 'confirmed'
    && b14.paymentMethod === 'pay_at_hotel' && b14.owed === Number(b14.total) && b14.paid === 0 && b14.guest?.registered === true, show(r))
  check('… with its history (made by staff, with a name)', b14.history?.length === 1 && b14.history[0].toStatus === 'confirmed'
    && b14.history[0].actorKind === 'staff' && !!b14.history[0].actorName && b14.nightlyRate > 0, JSON.stringify(b14.history))
  r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: { ...body14, checkIn: day(501), checkOut: day(503) } })
  check('… the same room twice for a night → 409 that names the room', isErr(r, 409, new RegExp(`Room ${room14.roomNumber}`)), show(r))
  r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: { ...body14, childAges: [30] } })
  check('… child ages are checked → 400', isErr(r, 400, /childAges/), show(r))

  r = await call(`/admin/rooms/${room14.id}/calendar?from=${day(499)}&to=${day(503)}`, { token: adminToken })
  check('the room calendar shows the booked nights', r.status === 200 && r.json.nights.length === 4
    && r.json.nights.map((n) => n.state).join() === 'free,booked,booked,free' && r.json.nights[1].reference === b14.reference, show(r))

  r = await call(`/admin/rooms/${room14.id}/blocks`, { method: 'POST', token: adminToken, json: { startsOn: day(501), endsOn: day(505), reason: 'Paint' } })
  check('a block over a booked night → 409 that names the booking', isErr(r, 409, new RegExp(b14.reference)), show(r))
  r = await call(`/admin/rooms/${room14.id}/blocks`, { method: 'POST', token: adminToken, json: { startsOn: day(510), endsOn: day(512), reason: 'Paint' } })
  const block14 = r.json
  check('POST /admin/rooms/:id/blocks blocks free nights → 201', r.status === 201 && block14.reason === 'Paint', show(r))
  r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: { ...body14, checkIn: day(511), checkOut: day(512) } })
  check('… which then can\'t be booked → 409', isErr(r, 409, /not free/), show(r))
  r = await call(`/admin/room-blocks/${block14.id}`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/room-blocks/:id frees them', r.status === 200 && r.json.removed === block14.id, show(r))
  r = await call(`/admin/room-blocks/${block14.id}`, { method: 'DELETE', token: adminToken })
  check('… twice → 404', isErr(r, 404), show(r))

  r = await call(`/admin/bookings/${b14.id}/payments`, { method: 'POST', token: adminToken, json: { amount: 10, method: 'cheque' } })
  check('POST /admin/bookings/:id/payments wants cash, card or transfer → 400', isErr(r, 400, /"method"/), show(r))
  r = await call(`/admin/bookings/${b14.id}/payments`, { method: 'POST', token: adminToken, json: { amount: Number(b14.total) + 1, method: 'cash' } })
  check('… never more than is owed → 400', isErr(r, 400, /still owed/), show(r))
  r = await call(`/admin/bookings/${b14.id}/payments`, { method: 'POST', token: adminToken, json: { amount: Number(b14.total), method: 'card' } })
  check('… the whole bill: the booking is paid, the ledger says how and who', r.status === 201 && r.json.paymentStatus === 'paid' && r.json.owed === 0
    && r.json.payments?.[0]?.provider === 'desk' && r.json.payments[0].method === 'card' && !!r.json.payments[0].recordedByName, show(r))
  r = await call(`/admin/bookings/${b14.id}/payments`, { method: 'POST', token: adminToken, json: { amount: 1, method: 'cash' } })
  check('… nothing more after that → 409', isErr(r, 409, /paid in full/), show(r))
  r = await call(`/admin/bookings/${b14.id}`, { method: 'PATCH', token: adminToken, json: { status: 'checked_in' } })
  r = await call(`/admin/bookings/${b14.id}`, { token: adminToken })
  check('GET /admin/bookings/:id shows the check-in in its history', r.status === 200 && r.json.history.length === 2
    && r.json.history[1].fromStatus === 'confirmed' && r.json.history[1].toStatus === 'checked_in', show(r))

  // room types and units
  r = await call(`/admin/hotels/${harbour.id}/room-types`, { method: 'POST', token: adminToken, json: { name: 'API Test Loft', basePrice: 120, maxAdults: 2, maxChildren: 1, isActive: false } })
  const type14 = r.json
  if (type14?.id) types14.push(type14.id)
  check('POST /admin/hotels/:id/room-types adds a room type → 201', r.status === 201 && type14.name === 'API Test Loft' && Number(type14.basePrice) === 120 && type14.roomCount === 0, show(r))
  r = await call(`/admin/hotels/${harbour.id}/room-types`, { method: 'POST', token: adminToken, json: { name: 'No price' } })
  check('… needs a price → 400', isErr(r, 400, /"basePrice" is required/), show(r))
  r = await call(`/admin/room-types/${type14.id}`, { method: 'PATCH', token: adminToken, json: { basePrice: 135, beds: '1 king' } })
  check('PATCH /admin/room-types/:id changes it', r.status === 200 && Number(r.json.basePrice) === 135 && r.json.beds === '1 king', show(r))
  r = await call(`/admin/room-types/${type14.id}/rooms`, { method: 'POST', token: adminToken, json: { roomNumber: 'T-901', floor: 9 } })
  const unit14 = r.json
  check('POST /admin/room-types/:id/rooms adds a unit → 201', r.status === 201 && unit14.roomNumber === 'T-901' && unit14.floor === 9 && unit14.roomType.id === type14.id, show(r))
  r = await call(`/admin/room-types/${type14.id}/rooms`, { method: 'POST', token: adminToken, json: { roomNumber: 'T-901' } })
  check('… a room number the hotel already has → 409', isErr(r, 409, /already has T-901/), show(r))
  r = await call('/admin/bookings', { method: 'POST', token: adminToken, json: { ...body14, roomId: unit14.id } })
  check("a switched-off room type can't be booked at the desk → 409", isErr(r, 409, /switched off/), show(r))

  // guests
  r = await call(`/admin/guests/${me14.id}`, { method: 'PATCH', token: adminToken, json: { email: 'x@example.com' } })
  check('PATCH /admin/guests/:id never changes the email → 400', isErr(r, 400, /Unknown field: email/), show(r))
  r = await call(`/admin/guests/${me14.id}`, { method: 'PATCH', token: adminToken, json: { city: 'Valletta', country: 'Malta' } })
  check('… staff correct the address', r.status === 200 && r.json.city === 'Valletta' && r.json.country === 'Malta' && r.json.email === GUEST.email, show(r))
  r = await listAll('/admin/guests/search', adminToken)
  check('POST /admin/guests/search includes the address', r.json.items?.find((g) => g.id === me14.id)?.city === 'Valletta', show(r))
  await call(`/admin/guests/${me14.id}`, { method: 'PATCH', token: adminToken, json: { city: me14.city ?? null, country: me14.country ?? null } })
}

// --- Stage 14b: team, earnings, transactions, settings ------------------------------------------
const staff14 = [] // emails of auth users this test creates (removed at the end)
{
  const dbName = (() => { try { return execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' }).split(/\r?\n/).find((n) => n.startsWith('supabase_db')) } catch { return null } })()
  const dbq = (q) => dbName ? execSync(`docker exec -i ${dbName} psql -U postgres -d postgres -tA`, { input: q, encoding: 'utf8' }).trim() : null

  const org14 = (await call('/me', { token: adminToken })).json.organizations?.[0]?.id
  const frontDesk14 = { role: 'front_desk', organizationId: org14, allProperties: false, hotelIds: [harbour.id] }
  let r = await call('/admin/staff', { token: adminToken })
  check('GET /admin/staff lists the team for the main admin (can edit)', r.status === 200 && r.json.canEdit === true
    && r.json.items.some((x) => x.isMe && x.role === 'main_admin'), show(r))
  r = await call('/admin/staff', { token: guestToken })
  check("GET /admin/staff refuses guests (403)", isErr(r, 403), show(r))
  r = await call('/admin/staff', { method: 'POST', token: adminToken, json: { email: 'nope', ...frontDesk14 } })
  check('POST /admin/staff needs an email (400)', isErr(r, 400, /email/), show(r))
  r = await call('/admin/staff', { method: 'POST', token: adminToken, json: { email: GUEST.email, ...frontDesk14 } })
  check("POST /admin/staff won't turn a guest account into staff (409)", isErr(r, 409, /guest account/), show(r))
  r = await call('/admin/staff', { method: 'POST', token: adminToken, json: { email: 'x@example.com', role: 'boss' } })
  check('POST /admin/staff checks the role (400)', isErr(r, 400, /role/), show(r))
  const email14 = `apitest-staff-${Date.now()}@example.com`
  staff14.push(email14)
  r = await call('/admin/staff', { method: 'POST', token: adminToken, json: { email: email14, fullName: 'Api Staff', ...frontDesk14 } })
  const s14 = r.json
  check('POST /admin/staff invites a new email as front desk for one property (201)', r.status === 201 && s14.invited === true && s14.role === 'hotel_admin'
    && s14.memberships?.[0]?.role === 'front_desk' && s14.memberships[0].organizationId === org14
    && s14.hotelIds?.length === 1 && s14.hotelIds[0] === harbour.id && s14.fullName === 'Api Staff', show(r))
  if (dbName) {
    check('… the invited account has no guest profile and is marked staff', dbq(`select count(*) from public.users where id = '${s14.id}'`) === '0'
      && dbq(`select raw_app_meta_data->>'staff' from auth.users where id = '${s14.id}'`) === 'true')
  }
  r = await call('/admin/staff', { method: 'POST', token: adminToken, json: { email: email14, ...frontDesk14 } })
  check('… asking again says they are already on the team (409)', isErr(r, 409, /already on the team/), show(r))
  r = await call('/admin/staff', { token: adminToken })
  check('… and the list shows them as invited, not signed in yet', r.json.items?.find((x) => x.id === s14.id)?.invitePending === true, show(r))
  r = await call(`/admin/staff/${s14.id}/invite`, { method: 'POST', token: adminToken })
  check('POST /admin/staff/:id/invite sends the invite again', r.status === 200 && r.json.sent === true, show(r))
  r = await call(`/admin/staff/${s14.id}`, { method: 'PATCH', token: adminToken, json: { allProperties: false, hotelIds: [] } })
  check('PATCH /admin/staff/:id keeps a limited member on at least one property (400)', isErr(r, 400, /at least one property/), show(r))
  r = await call(`/admin/staff/${s14.id}`, { method: 'PATCH', token: adminToken, json: { role: 'manager' } })
  check('PATCH /admin/staff/:id changes their role, keeping their properties', r.status === 200 && r.json.memberships?.[0]?.role === 'manager'
    && r.json.memberships[0].allProperties === false && r.json.hotelIds.join() === harbour.id, show(r))
  r = await call(`/admin/staff/${s14.id}`, { method: 'PATCH', token: adminToken, json: { role: 'main_admin' } })
  check('PATCH /admin/staff/:id makes them a main admin (hotels cleared)', r.status === 200 && r.json.role === 'main_admin' && r.json.hotelIds.length === 0, show(r))
  const self14 = (await call('/admin/staff', { token: adminToken })).json.items.find((x) => x.isMe)
  r = await call(`/admin/staff/${self14.id}`, { method: 'PATCH', token: adminToken, json: { role: 'manager', organizationId: org14 } })
  check("PATCH /admin/staff/:id won't change your own role (409)", isErr(r, 409, /own role/), show(r))
  r = await call(`/admin/staff/${self14.id}`, { method: 'DELETE', token: adminToken })
  check("DELETE /admin/staff/:id won't remove yourself (409)", isErr(r, 409, /yourself/), show(r))
  r = await call(`/admin/staff/${s14.id}`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/staff/:id removes them (204)', r.status === 204, show(r))
  r = await call('/admin/staff', { method: 'POST', token: adminToken, json: { email: email14, ...frontDesk14 } })
  check('… and adding them back uses their existing account (no new invite)', r.status === 201 && r.json.invited === false && r.json.id === s14.id, show(r))
  await call(`/admin/staff/${s14.id}`, { method: 'DELETE', token: adminToken })

  r = await call('/admin/earnings', { token: adminToken })
  check('GET /admin/earnings (last 30 days) has totals, hotels and a daily series', r.status === 200 && Array.isArray(r.json.totals)
    && Array.isArray(r.json.byHotel) && Array.isArray(r.json.daily) && r.json.totals.every((t) => 'toCollect' in t && 'net' in t), show(r))
  r = await call(`/admin/earnings?from=2027-01-10&to=2027-01-01`, { token: adminToken })
  check('… a backwards range is a 400', isErr(r, 400, /before/), show(r))
  r = await call(`/admin/earnings?hotelId=nope`, { token: adminToken })
  check('… a bad hotel id is a 400', isErr(r, 400, /hotelId/), show(r))
  r = await call('/admin/earnings', { token: guestToken })
  check('… and guests get a 403', isErr(r, 403), show(r))
  r = await call(`/admin/transactions?from=${day(-1)}&to=${day(1)}`, { token: adminToken })
  check('GET /admin/transactions pages the ledger with totals per currency', r.status === 200 && Array.isArray(r.json.items) && Array.isArray(r.json.totals)
    && typeof r.json.total === 'number' && r.json.page === 1, show(r))
  r = await call('/admin/transactions?kind=gift', { token: adminToken })
  check('… an unknown kind is a 400', isErr(r, 400, /kind/), show(r))

  r = await call('/admin/settings', { token: adminToken })
  const cfg14 = r.json
  check('GET /admin/settings has hold minutes, the payment switch, provider, email mode and contact', r.status === 200 && cfg14.canEdit === true
    && ['on', 'off'].includes(cfg14.onlinePayments) && typeof cfg14.contact?.email === 'string' && 'paymentProvider' in cfg14, show(r))
  r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { contactEmail: 'not-an-email' } })
  check('PATCH /admin/config checks the contact email (400)', isErr(r, 400, /contactEmail/), show(r))
  r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { onlinePayments: 'off', contactPhone: '+356 2100 1414' } })
  check('PATCH /admin/config switches online payments off and saves the phone', r.status === 200 && r.json.onlinePayments === 'off' && r.json.contact.phone === '+356 2100 1414', show(r))
  r = await call('/config')
  check('… GET /config then offers no online payment and shows the contact', r.status === 200 && r.json.onlinePayment === null && r.json.contact.phone === '+356 2100 1414', show(r))
  r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { onlinePayments: cfg14.onlinePayments, contactPhone: cfg14.contact.phone } })
  check('… and back again', r.status === 200 && r.json.onlinePayments === cfg14.onlinePayments, show(r))
}

// --- Stage 15: brand and content CMS ------------------------------------------------------------
const enquiry15 = [] // emails used for test enquiries (removed at the end)
{
  const dbName = (() => { try { return execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' }).split(/\r?\n/).find((n) => n.startsWith('supabase_db')) } catch { return null } })()
  const dbq = (q) => dbName ? execSync(`docker exec -i ${dbName} psql -U postgres -d postgres -tA`, { input: q, encoding: 'utf8' }).trim() : null
  // A 1×1 PNG, enough for the storage checks.
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
  const upload = (path, token, type = 'image/png', bytes = png) => {
    const form = new FormData()
    form.append('file', new Blob([bytes], { type }), 'logo.png')
    return fetch(`${BASE}${path}`, { method: 'POST', headers: { apikey: ANON_KEY, Authorization: `Bearer ${token}` }, body: form })
      .then(async (res) => ({ status: res.status, json: await res.json().catch(() => null) }))
  }

  let r = await call('/site')
  const site15 = r.json
  check('GET /site gives the brand, logos, promo, footer, contact and page titles in one call', r.status === 200
    && site15.brand?.light?.primary && site15.logos && typeof site15.promo?.enabled === 'boolean' && Array.isArray(site15.footer?.columns)
    && site15.contact && site15.pages?.some((p) => p.slug === 'account-profile' && p.kind === 'app'), show(r))
  check('… and is revalidated each time, so saved changes show at once', /no-cache/.test(r.headers.get('cache-control') ?? ''))
  r = await call('/admin/site', { token: adminToken })
  const before15 = r.json
  check('GET /admin/site for the main admin', r.status === 200 && before15.siteName, show(r))
  r = await call('/admin/site', { token: guestToken })
  check('GET /admin/site refuses guests (403)', isErr(r, 403), show(r))
  r = await call('/admin/site', { method: 'PATCH', token: adminToken, json: { brand: { ...before15.brand, light: { ...before15.brand.light, text: '#cbd5e1' } } } })
  check('PATCH /admin/site refuses unreadable text, naming the pair (400)', isErr(r, 400, /Light mode: text on the background is [0-9.]+:1/), show(r))
  r = await call('/admin/site', { method: 'PATCH', token: adminToken, json: { brand: { light: before15.brand.light } } })
  check('… needs both modes (400)', isErr(r, 400, /brand\.dark/), show(r))
  r = await call('/admin/site', { method: 'PATCH', token: adminToken, json: { brand: { ...before15.brand, light: { ...before15.brand.light, primary: '#2563EB' } },
    promo: { ...before15.promo, message: 'API test promo', linkLabel: 'See hotels', linkHref: '/hotels' } } })
  check('PATCH /admin/site saves a colour (lower-cased) and a new promo, whose version moves on', r.status === 200 && r.json.brand.light.primary === '#2563eb'
    && r.json.promo.message === 'API test promo' && r.json.promo.version === before15.promo.version + 1, show(r))
  r = await call('/admin/site', { method: 'PATCH', token: adminToken, json: { promo: { ...before15.promo, linkHref: 'javascript:alert(1)' } } })
  check('… refuses a javascript: link (400)', isErr(r, 400, /link/), show(r))
  r = await call('/admin/site', { method: 'PATCH', token: adminToken, json: { footer: { ...before15.footer, columns: [{ title: 'X', links: [{ label: 'Bad', href: 'data:text/html,x' }] }] } } })
  check('… refuses a bad footer link, naming it (400)', isErr(r, 400, /"Bad"/), show(r))
  r = await call('/site')
  check('GET /site shows the new promo straight away', r.json.promo?.message === 'API test promo', show(r))

  r = await upload('/admin/site/logos/light', adminToken)
  const logo15 = r.json?.logos?.light
  check('POST /admin/site/logos/light uploads the light-mode logo (201) to a public URL', r.status === 201 && /\/storage\/v1\/object\/public\/brand-assets\/logos\/[0-9a-f-]{36}\.png$/.test(logo15 ?? ''), JSON.stringify(r.json).slice(0, 200))
  if (logo15) {
    const img = await fetch(logo15)
    check('… which anyone can load', img.status === 200 && (img.headers.get('content-type') ?? '').startsWith('image/png'))
  }
  r = await upload('/admin/site/logos/dark', adminToken, 'image/svg+xml', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'))
  check('… refuses SVG (415)', r.status === 415, JSON.stringify(r.json))
  r = await upload('/admin/site/logos/dark', guestToken)
  check('… refuses anyone but the main admin (403)', r.status === 403, JSON.stringify(r.json))
  r = await call('/admin/site/logos/light', { method: 'DELETE', token: adminToken })
  check('DELETE /admin/site/logos/light goes back to the built-in logo', r.status === 200 && r.json.logos.light === null, show(r))
  if (logo15) check('… and removes the old file', (await fetch(logo15)).status >= 400)
  r = await upload('/admin/assets?folder=pages', adminToken)
  check('POST /admin/assets uploads a page image (201)', r.status === 201 && /^pages\/[0-9a-f-]{36}\.png$/.test(r.json?.path ?? '') && r.json.url, JSON.stringify(r.json))
  const asset15 = r.json?.path

  // pages
  r = await call('/pages/about')
  check('GET /pages/about returns the built-in page with its blocks', r.status === 200 && r.json.isSystem === true && r.json.blocks.length > 0, show(r))
  r = await call('/pages/account-profile')
  check("GET /pages/<app page> is a 404 (app pages are titles only, in /site)", isErr(r, 404), show(r))
  r = await call('/pages/no-such-page')
  check('GET /pages/<unknown> is a 404', isErr(r, 404), show(r))
  const slug15 = `apitest-page-${Date.now()}`
  r = await call('/admin/pages', { method: 'POST', token: adminToken, json: { slug: slug15, title: 'Gift cards', isPublished: false,
    hero: { eyebrow: 'New', image: asset15 }, blocks: [{ type: 'rich_text', html: '<p>Give a stay</p>' }, { type: 'image', image: asset15, alt: 'A gift' },
      { type: 'cta', title: 'Buy one', label: 'Contact us', href: '/contact' }] } })
  const page15 = r.json
  check('POST /admin/pages adds a draft page; images come back with a URL', r.status === 201 && page15.kind === 'page' && page15.isPublished === false
    && /brand-assets\/pages\//.test(page15.hero?.imageUrl ?? '') && /brand-assets\/pages\//.test(page15.blocks?.[1]?.imageUrl ?? ''), show(r))
  r = await call(`/pages/${slug15}`)
  check('… which visitors cannot see yet (404)', isErr(r, 404), show(r))
  r = await call(`/admin/pages/${page15.id}`, { method: 'PATCH', token: adminToken, json: { isPublished: true, blocks: page15.blocks } })
  check('PATCH /admin/pages publishes it, taking back its own blocks (derived URLs are ignored)', r.status === 200 && r.json.isPublished === true, show(r))
  r = await call(`/pages/${slug15}`)
  check('… and now visitors see it', r.status === 200 && r.json.title === 'Gift cards', show(r))
  r = await call(`/admin/pages/${page15.id}`, { method: 'PATCH', token: adminToken, json: { blocks: [{ type: 'rich_text', html: '<p onmouseover="x()">x</p>' }] } })
  check('… refuses rich text with an event handler (400)', isErr(r, 400, /Block 1/), show(r))
  r = await call('/admin/pages', { method: 'POST', token: adminToken, json: { slug: slug15, title: 'Again' } })
  check('… and a second page at the same address (409)', isErr(r, 409, /already uses the address/), show(r))
  const about15 = (await call('/admin/pages', { token: adminToken })).json.items?.find((p) => p.slug === 'about')
  r = await call(`/admin/pages/${about15?.id}`, { method: 'DELETE', token: adminToken })
  check("DELETE /admin/pages won't delete a built-in page (409)", isErr(r, 409, /built-in/), show(r))
  r = await call(`/admin/pages/${page15.id}`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/pages removes a page that was added (204)', r.status === 204, show(r))

  // blog
  r = await call('/blog')
  check('GET /blog lists published posts with categories and their counts', r.status === 200 && r.json.items.length >= 3 && r.json.categories.length >= 2
    && r.json.categories.every((x) => typeof x.posts === 'number') && r.json.items[0].publishedAt >= r.json.items[1].publishedAt, show(r))
  r = await call('/blog?category=travel-guides')
  check('… filtered by category', r.status === 200 && r.json.items.every((p) => p.category?.slug === 'travel-guides'), show(r))
  r = await call('/blog?category=nope')
  check('… an unknown category is a 404', isErr(r, 404), show(r))
  r = await call('/blog/three-days-in-valletta')
  check('GET /blog/:slug returns the post with its body, cover URL and more posts', r.status === 200 && r.json.bodyHtml.includes('<h2>')
    && r.json.coverUrl?.startsWith('https://') && r.json.more.length > 0 && r.json.more.every((p) => p.slug !== 'three-days-in-valletta'), show(r))
  r = await call('/admin/blog/categories', { method: 'POST', token: adminToken, json: { name: 'Apitest Food & Drink' } })
  const cat15 = r.json
  check('POST /admin/blog/categories derives the address from the name', r.status === 201 && cat15.slug === 'apitest-food-drink', show(r))
  const pslug15 = `apitest-post-${Date.now()}`
  r = await call('/admin/blog/posts', { method: 'POST', token: adminToken, json: { slug: pslug15, title: 'Where to eat in Oia', categoryId: cat15.id, bodyHtml: '<p>Start early.</p>' } })
  const post15 = r.json
  check('POST /admin/blog/posts writes a draft', r.status === 201 && post15.status === 'draft' && post15.publishedAt === null, show(r))
  r = await call(`/blog/${pslug15}`)
  check('… which visitors cannot read (404)', isErr(r, 404), show(r))
  r = await call(`/admin/blog/posts/${post15.id}`, { method: 'PATCH', token: adminToken, json: { status: 'published' } })
  check('PATCH /admin/blog/posts publishes it now', r.status === 200 && r.json.status === 'published' && r.json.publishedAt, show(r))
  r = await call(`/blog/${pslug15}`)
  check('… and visitors read it', r.status === 200 && r.json.category?.slug === 'apitest-food-drink', show(r))
  r = await call(`/admin/blog/posts/${post15.id}`, { method: 'PATCH', token: adminToken, json: { bodyHtml: '<p>x</p><iframe src="https://evil.example"></iframe>' } })
  check('… refuses a body with a frame (400)', isErr(r, 400), show(r))
  r = await call('/admin/blog', { token: guestToken })
  check('GET /admin/blog refuses guests (403)', isErr(r, 403), show(r))
  r = await call(`/admin/blog/categories/${cat15.id}`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/blog/categories keeps its posts, uncategorised', r.status === 204 && (await call(`/blog/${pslug15}`)).json.category === null, show(r))
  r = await call(`/admin/blog/posts/${post15.id}`, { method: 'DELETE', token: adminToken })
  check('DELETE /admin/blog/posts (204)', r.status === 204, show(r))

  // contact enquiries
  const email15 = `apitest-enquiry-${Date.now()}@example.com`
  enquiry15.push(email15)
  const client15 = `apitest-enq-${Date.now()}`
  const enquire = (extra = {}) => call('/enquiries', { method: 'POST', json: { name: 'Api Guest', email: email15, topic: 'hotel', hotelId: harbour.id,
    message: 'Is the harbour view room quiet at night?', clientId: client15, ...extra } })
  r = await enquire({ website: 'https://spam.example' })
  check('POST /enquiries pretends to accept a bot (hidden field filled) but stores nothing', r.status === 201
    && (dbName ? dbq(`select count(*) from public.contact_enquiries where email = '${email15}'`) === '0' : true), show(r))
  r = await enquire()
  check('POST /enquiries stores a message (201)', r.status === 201 && r.json.received === true, show(r))
  if (dbName) check('… and notifies the main admin', Number(dbq(`select count(*) from public.notifications n join public.contact_enquiries e on e.id::text = n.metadata->>'enquiry_id' where e.email = '${email15}' and n.kind = 'enquiry_received'`)) >= 1)
  r = await call('/admin/enquiries', { token: adminToken })
  const enq15 = r.json.items?.find((x) => x.email === email15)
  check('GET /admin/enquiries shows it to the main admin, with the hotel name, as new', r.status === 200 && enq15?.status === 'new'
    && enq15.hotelName === harbour.name && r.json.counts.new >= 1 && r.json.scope === 'all', show(r))
  r = await call('/admin/enquiries', { token: guestToken })
  check('GET /admin/enquiries refuses guests (403)', isErr(r, 403), show(r))
  r = await call(`/admin/enquiries/${enq15?.id}`, { method: 'PATCH', token: adminToken, json: { status: 'replied' } })
  check('PATCH /admin/enquiries marks it replied', r.status === 200 && r.json.status === 'replied' && r.json.handledAt, show(r))
  r = await call(`/admin/enquiries/${enq15?.id}`, { method: 'PATCH', token: adminToken, json: { status: 'spam' } })
  check('… refuses an unknown status (400)', isErr(r, 400, /status/), show(r))
  r = await call('/admin/enquiries?status=replied', { token: adminToken })
  check('… and the replied filter finds it', r.json.items?.some((x) => x.id === enq15?.id), show(r))
  await enquire({ clientId: `${client15}-b` })
  await enquire({ clientId: `${client15}-c` })
  r = await enquire({ clientId: `${client15}-d` })
  check('a fourth message from one email in an hour is refused (429)', isErr(r, 429, /last hour/), show(r))

  // put things back
  r = await call('/admin/site', { method: 'PATCH', token: adminToken, json: { brand: before15.brand, promo: { ...before15.promo }, footer: before15.footer } })
  check('… and the site settings go back as they were', r.status === 200 && r.json.brand.light.primary === before15.brand.light.primary
    && r.json.promo.message === before15.promo.message, show(r))
  if (asset15) await fetch(`${API_URL}/storage/v1/object/brand-assets/${asset15}`, { method: 'DELETE', headers: { apikey: ANON_KEY, Authorization: `Bearer ${adminToken}` } })
  if (dbName) {
    dbq(`delete from public.notifications where kind = 'enquiry_received' and metadata->>'enquiry_id' in (select id::text from public.contact_enquiries where email like 'apitest-%');
      delete from public.contact_enquiries where email like 'apitest-%';
      delete from public.blog_posts where slug like 'apitest-%'; delete from public.blog_categories where slug like 'apitest-%';
      delete from public.cms_pages where slug like 'apitest-%';
      begin; set local session_replication_role = replica;
      update public.site_settings set promo = jsonb_set(promo, '{version}', '${Number(before15.promo.version)}'); commit;`)
  }
}

// --- Stage 18.4: owner self-signup --------------------------------------------------------------
if (SERVICE_KEY) {
  const json184 = async (res) => { const t = await res.text(); try { return JSON.parse(t) } catch { return t } }
  const stamp184 = Date.now().toString(36)
  const email184 = `apitest-owner184-${stamp184}@sunrise.test`
  const slug184 = `apitest-sunrise-${stamp184}`
  const pass184 = `pw-${crypto.randomUUID()}`
  const body184 = (extra = {}) => ({ email: email184, password: pass184, fullName: 'Apitest Sunrise', organizationName: 'Apitest Sunrise Hotels',
    propertyName: 'Apitest Sunrise Lekki', slug: slug184, city: 'Lagos', country: 'Nigeria', currency: 'NGN', ...extra })
  let owner184 = null
  let hotel184 = null
  try {
    r = await call(`/signup/slug/${slug184}`)
    check('18.4 GET /signup/slug: a free address', r.status === 200 && r.json.available === true && r.json.reason === null, show(r))
    r = await call('/signup/slug/harbour-house-valletta')
    check('18.4 … a used address is taken', r.status === 200 && r.json.available === false && r.json.reason === 'taken' && /taken/.test(r.json.message), show(r))
    r = await call('/signup/slug/partners')
    check('18.4 … a reserved address', r.status === 200 && r.json.reason === 'reserved', show(r))

    r = await call('/signup/owner', { method: 'POST', json: body184({ password: 'short' }) })
    check('18.4 POST /signup/owner: a short password → 400', isErr(r, 400, /8 to 72/), show(r))
    r = await call('/signup/owner', { method: 'POST', json: body184({ city: '' }) })
    check('18.4 … a missing city → 400', isErr(r, 400), show(r))
    r = await call('/signup/owner', { method: 'POST', json: body184({ role: 'main_admin' }) })
    check('18.4 … unknown fields (a role) → 400', isErr(r, 400), show(r))
    r = await call('/signup/owner', { method: 'POST', json: body184({ slug: 'admin' }) })
    check('18.4 … a reserved address → 409 with its own message', isErr(r, 409, /reserved/), show(r))
    r = await call('/signup/owner', { method: 'POST', json: body184({ slug: 'harbour-house-valletta' }) })
    check('18.4 … a taken address → 409', isErr(r, 409, /taken/), show(r))
    r = await call('/signup/owner', { method: 'POST', json: body184({ email: 'guest@roomsville.test' }) })
    check('18.4 … an email that already has an account → 409', isErr(r, 409, /already exists/), show(r))

    r = await call('/signup/owner', { method: 'POST', json: body184() })
    check('18.4 a valid signup → 201, waiting for email confirmation', r.status === 201 && r.json.needsConfirmation === true && r.json.slug === slug184, show(r))
    owner184 = (await rest(`admins?email=eq.${encodeURIComponent(email184)}&select=id`).then(json184))?.[0]?.id ?? null
    hotel184 = (await rest(`hotels?slug=eq.${slug184}&select=id,status,is_active,organization_id,currency`).then(json184))?.[0] ?? null
    check('18.4 … the property exists, pending and inactive, in its own organization', hotel184?.status === 'pending' && hotel184.is_active === false
      && hotel184.currency === 'NGN' && !!hotel184.organization_id && !!owner184, JSON.stringify(hotel184))
    try {
      const mail = await fetch(`http://127.0.0.1:54324/api/v1/search?query=${encodeURIComponent(`to:${email184}`)}`).then(json184)
      check('18.4 … Supabase Auth sent the confirmation email (Mailpit)', (mail?.messages ?? []).length >= 1, JSON.stringify(mail).slice(0, 160))
    } catch { console.log('! Mailpit not reachable: confirmation email not checked') }

    const early = await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
      method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email: email184, password: pass184 }),
    }).then(json184)
    check("18.4 … they can't sign in before confirming", !early.access_token && /not confirmed/i.test(`${early.msg ?? ''} ${early.error_description ?? ''} ${early.error_code ?? ''}`), JSON.stringify(early).slice(0, 160))
    r = await call('/signup/owner', { method: 'POST', json: body184({ email: `apitest-other184-${stamp184}@sunrise.test` }) })
    check('18.4 … and nobody else can take the same address now (409)', isErr(r, 409, /taken/), show(r))

    await fetch(`${API_URL}/auth/v1/admin/users/${owner184}`, { method: 'PUT', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email_confirm: true }) })
    const t184 = await signIn({ email: email184, password: pass184 })
    r = await call('/me', { token: t184 })
    check('18.4 once confirmed: /me is hotel staff, owner of the new organization and property', r.status === 200 && r.json.role === 'hotel_admin'
      && r.json.organizations?.length === 1 && r.json.organizations[0].role === 'owner' && r.json.organizations[0].name === 'Apitest Sunrise Hotels'
      && r.json.hotelRoles?.some((x) => x.hotelId === hotel184.id && x.role === 'owner'), show(r))
    r = await listAll('/admin/bookings/search', t184)
    check('18.4 … the dashboard works for them', r.status === 200, show(r))
    r = await call(`/admin/hotels/${hotel184.id}`, { method: 'PATCH', token: t184, json: { description: 'Sea views in Lekki.' } })
    check('18.4 … they can edit their pending property', r.status === 200, show(r))
    r = await call(`/admin/hotels/${harbour.id}`, { method: 'PATCH', token: t184, json: { description: 'nope' } })
    check("18.4 … but not another organization's hotel", isErr(r, 403) || isErr(r, 404), show(r))
    // --- Stage 18.9: the owner adds a branch -------------------------------------------------------
    const branch189 = { organizationId: hotel184.organization_id, name: `Apitest Sunrise Ikeja ${stamp184}`, slug: `apitest-ikeja-${stamp184}`, city: 'Lagos', country: 'Nigeria', currency: 'NGN' }
    r = await call('/admin/properties', { method: 'POST', json: branch189 })
    check('18.9 POST /admin/properties needs a staff session → 401', isErr(r, 401), show(r))
    r = await call('/admin/properties', { method: 'POST', token: guestToken, json: branch189 })
    check('18.9 … guests → 403', isErr(r, 403), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: { ...branch189, organizationId: 'nope' } })
    check('18.9 … a bad organization id → 400', isErr(r, 400, /UUID/), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: { ...branch189, isActive: true } })
    check('18.9 … unknown fields (like isActive) → 400', isErr(r, 400), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: { ...branch189, slug: 'Not An Address' } })
    check('18.9 … a badly shaped address → 400', isErr(r, 400), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: { ...branch189, slug: harbour.slug } })
    check('18.9 … a taken address → 409', isErr(r, 409, /taken/), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: { ...branch189, name: harbour.name } })
    check('18.9 … a name already on Roomsville → 409, saying how to tell branches apart', isErr(r, 409, /branch or area/), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: { ...branch189, organizationId: (await rest('hotels?slug=eq.harbour-house-valletta&select=organization_id').then(json184))?.[0]?.organization_id } })
    check("18.9 … another organization → 403", isErr(r, 403), show(r))
    r = await call('/admin/properties', { method: 'POST', token: t184, json: branch189 })
    const added189 = r.json
    check('18.9 the owner adds a branch: pending, in their organization, in camelCase', r.status === 201 && added189.status === 'pending'
      && added189.organizationId === hotel184.organization_id && added189.slug === branch189.slug && !!added189.id, show(r))
    r = await call('/me', { token: t184 })
    check('18.9 … their roles cover it at once (owner)', r.json?.hotelRoles?.some((x) => x.hotelId === added189?.id && x.role === 'owner'), show(r))
    r = await call(`/admin/hotels/${added189?.id}`, { token: t184 })
    check('18.9 … with its own setup wizard at step 1', r.status === 200 && r.json.setup?.step === 1 && r.json.setup?.submittedAt === null, show(r))
    r = await call(`/hotels/${branch189.slug}`)
    check("18.9 … and guests can't open it until it is approved", r.status === 404, show(r))
    r = await call(`/hotels/${slug184}`)
    check('18.4 … guests can’t see the property until it is approved', isErr(r, 404), show(r))
    // --- Stage 18.12: the new property starts with sample data ---
    r = await call(`/admin/hotels/${hotel184.id}`, { token: t184 })
    check('18.12 a new property has sample room types and extras, marked as samples', r.status === 200
      && r.json.roomTypes.length === 2 && r.json.roomTypes.every((t) => t.isSample === true && t.roomCount > 0)
      && r.json.services.length === 2 && r.json.services.every((s) => s.isSample === true), show(r))
    check('18.12 … priced in its currency (NGN)', r.json.roomTypes?.map((t) => Number(t.basePrice)).sort((a, b) => a - b).join() === '35000,55000', show(r))
    check('18.12 … and the setup counts them', JSON.stringify(r.json.setup?.samples) === JSON.stringify({ rooms: 5, policy: true, services: 2, roomTypes: 2 }), show(r))
    r = await call('/admin/rooms', { token: t184 })
    check('18.12 … its rooms are marked too', r.status === 200 && r.json.items.filter((x) => x.hotelId === hotel184.id).length === 5
      && r.json.items.filter((x) => x.hotelId === hotel184.id).every((x) => x.isSample === true), show(r))
    r = await call(`/admin/hotels/${hotel184.id}/samples`, { method: 'POST', json: { action: 'keep' } })
    check('18.12 POST /admin/hotels/:id/samples needs a staff session → 401', isErr(r, 401), show(r))
    r = await call(`/admin/hotels/${hotel184.id}/samples`, { method: 'POST', token: t184, json: { action: 'tidy' } })
    check('18.12 … an unknown action → 400', isErr(r, 400), show(r))
    r = await call(`/admin/hotels/${harbour.id}/samples`, { method: 'POST', token: t184, json: { action: 'remove' } })
    check("18.12 … not another organization's hotel", isErr(r, 403) || isErr(r, 404), show(r))
    r = await call(`/admin/hotels/${hotel184.id}/samples`, { method: 'POST', token: t184, json: { action: 'remove' } })
    check('18.12 the owner removes the samples: rooms, room types, extras and policy', r.status === 200 && r.json.rooms === 5 && r.json.roomTypes === 2
      && r.json.services === 2 && r.json.policy === true && r.json.setup?.samples?.roomTypes === 0, show(r))
    r = await call(`/admin/hotels/${hotel184.id}`, { token: t184 })
    check('18.12 … leaving an empty property to set up', r.status === 200 && r.json.roomTypes.length === 0 && r.json.services.length === 0 && r.json.settings?.cancellationPolicy === '', show(r))
    // --- Stage 18.10: the free trial ---
    const org1810 = hotel184.organization_id
    r = await call('/me', { token: t184 })
    const mine1810 = r.json?.organizations?.find((o) => o.id === org1810)
    check('18.10 /me shows the new organization on a 7-day trial, not locked', mine1810?.subscription === 'trial' && mine1810.locked === false
      && Math.abs(Date.parse(mine1810.trialEndsAt) - Date.now() - 7 * 864e5) < 3600e3, show(r))
    await rest(`organizations?id=eq.${org1810}`, { method: 'PATCH', body: JSON.stringify({ trial_ends_at: new Date(Date.now() - 3600e3).toISOString() }) })
    r = await call('/me', { token: t184 })
    check('18.10 once it ends, /me says the organization is locked', r.json?.organizations?.find((o) => o.id === org1810)?.locked === true, show(r))
    r = await call(`/admin/hotels/${hotel184.id}`, { token: t184 })
    check("18.10 … the owner can't open their property any more", isErr(r, 403) || isErr(r, 404), show(r))
    r = await call(`/site/${slug184}`)
    check('18.10 … and its address reports it locked', r.status === 200 && r.json.locked === true, show(r))
    const sub1810 = `/admin/organizations/${org1810}/subscription`
    r = await call(sub1810, { method: 'POST', json: { action: 'extend', days: 7 } })
    check('18.10 POST /admin/organizations/:id/subscription needs a session → 401', isErr(r, 401), show(r))
    r = await call(sub1810, { method: 'POST', token: t184, json: { action: 'extend', days: 7 } })
    check('18.10 … owners can\'t extend their own trial → 403', isErr(r, 403), show(r))
    r = await call(sub1810, { method: 'POST', token: adminToken, json: { action: 'pause' } })
    check('18.10 … an unknown action → 400', isErr(r, 400), show(r))
    r = await call(sub1810, { method: 'POST', token: adminToken, json: { action: 'activate' } })
    check('18.10 … marking subscribed needs a plan → 400', isErr(r, 400, /plan/), show(r))
    r = await call(sub1810, { method: 'POST', token: adminToken, json: { action: 'extend', days: 7 } })
    check('18.10 the super admin extends the trial: unlocked, 7 days from now', r.status === 200 && r.json.subscription === 'trial' && r.json.locked === false
      && Math.abs(Date.parse(r.json.trialEndsAt) - Date.now() - 7 * 864e5) < 3600e3, show(r))
    r = await call(`/admin/hotels/${hotel184.id}`, { token: t184 })
    check('18.10 … and the owner is back in', r.status === 200, show(r))
    r = await call('/admin/outbox/run', { method: 'POST', token: adminToken })
    check('18.10 the queue runner also runs the trial sweep', r.status === 200 && typeof r.json.trials?.removed === 'number', show(r))
    // --- Stage 18.14: the database's timer calls /jobs/run with a one-time token ---
    const jobToken = createHash('sha256').update(`apitest-${Date.now()}`).digest('hex')
    const jobHash = createHash('sha256').update(jobToken).digest('hex')
    r = await call('/jobs/run', { method: 'POST', json: { token: jobToken } })
    check('18.14 POST /jobs/run with an unknown token → 401', isErr(r, 401), show(r))
    r = await call('/jobs/run', { method: 'POST', token: adminToken, json: {} })
    check('18.14 … without one → 400, even for the main admin', isErr(r, 400), show(r))
    await rest('job_runs', { method: 'POST', body: JSON.stringify({ token_hash: jobHash }) })
    r = await call('/jobs/run', { method: 'POST', json: { token: jobToken } })
    check('18.14 … with its token runs every job, answering counts only', r.status === 200 && r.json.ok === true && typeof r.json.trials?.reminded === 'number'
      && typeof r.json.emails?.failed === 'number' && typeof r.json.refunds?.processed === 'number' && !JSON.stringify(r.json).includes('@'), show(r))
    r = await call('/jobs/run', { method: 'POST', json: { token: jobToken } })
    check('18.14 … and the same token a second time → 401', isErr(r, 401), show(r))
    const jobRows = await rest(`job_runs?token_hash=eq.${jobHash}&select=status,result,finished_at`).then((x) => x.json())
    check('18.14 … the run is recorded as done', jobRows?.[0]?.status === 'done' && !!jobRows[0].finished_at, JSON.stringify(jobRows))
    await rest(`job_runs?token_hash=eq.${jobHash}`, { method: 'DELETE' })
    check('billing: the scheduled jobs also send renewal reminders', typeof jobRows?.[0]?.result?.subscriptions?.ending === 'number', JSON.stringify(jobRows?.[0]?.result?.subscriptions))
    // --- Billing: owners pay for their plan ---
    r = await call('/admin/billing')
    check('billing GET /admin/billing needs a staff session → 401', isErr(r, 401), show(r))
    r = await call('/admin/billing', { token: adminToken })
    check('billing … the super admin owns nothing, so has nothing to pay', r.status === 200 && Array.isArray(r.json.organizations), show(r))
    r = await call(`/admin/billing/${org1810}/payments`, { method: 'POST', token: adminToken, json: { plan: 'starter', months: 1 } })
    check('billing … and cannot pay for an organization it does not own → 403', isErr(r, 403), show(r))
    r = await call(`/admin/billing/${org1810}/payments`, { method: 'POST', token: t184, json: { plan: 'starter', months: 1, amount: 1 } })
    check('billing … the client never sends an amount → 400', isErr(r, 400), show(r))
    r = await call('/admin/billing', { token: t184 })
    const bill184 = r.json?.organizations?.find((o) => o.id === org1810)
    check('billing the owner sees their organization, its currency and plan prices', r.status === 200 && !!bill184 && 'prices' in bill184, show(r))
    r = await call(`/admin/billing/${org1810}/payments`, { method: 'POST', token: t184, json: { plan: 'starter', months: 1 } })
    if (bill184?.currency !== 'NGN' || !bill184?.prices) {
      check('billing … a currency with no online price is told to talk to us → 409', isErr(r, 409, /talk to us/), show(r))
    } else if (!payMode) {
      check('billing … with no payment provider on this server → 503, talk to us', isErr(r, 503, /not set up/), show(r))
    } else if (r.json?.provider === 'simulated') {
      check('billing … starting a payment gives a reference priced by the server', r.status === 201 && /^RVS-/.test(r.json.reference) && Number(r.json.amount) === Number(bill184.prices.starter), show(r))
      const ref = r.json.reference
      r = await call(`/admin/billing/payments/${ref}/verify`, { method: 'POST', token: t184, json: { outcome: 'success' } })
      check('billing … a successful (simulated) payment activates the plan', r.status === 200 && r.json.status === 'paid' && !!r.json.payment?.periodEnd, show(r))
      r = await call('/admin/billing', { token: t184 })
      const after = r.json?.organizations?.find((o) => o.id === org1810)
      check('billing … the organization is active on Starter with a paid-until date and the payment listed',
        after?.subscription === 'active' && after?.plan === 'starter' && !!after?.paidUntil && after?.payments?.some((p) => p.reference === ref && p.status === 'paid'), show(r))
      r = await call('/me', { token: t184 })
      check('billing … /me sends the paid time', r.json?.organizations?.some((o) => o.id === org1810 && o.paidUntil && o.locked === false), show(r))
    } else {
      check('billing … with Paystack, starting a payment gives a checkout code', r.status === 201 && /^RVS-/.test(r.json.reference) && !!r.json.accessCode, show(r))
      r = await call(`/admin/billing/payments/${r.json.reference}/verify`, { method: 'POST', token: t184, json: {} })
      check('billing … unpaid yet → 202 pending', r.status === 202, show(r))
    }
    // --- Calendar sync (iCal) ---
    // The owner also has a second property by now, so the other organization's room is taken from Harbour House by id.
    const icalRoom = (await (await rest(`rooms?hotel_id=eq.${harbour.id}&select=id&order=room_number&limit=1`)).json())[0].id
    const icalOwn = (await call('/admin/rooms', { token: t184 })).json.items?.[0]?.id
    r = await call(`/admin/rooms/${icalOwn}/calendar-sync`, { token: t184 })
    check('ical an owner sees their own room\'s calendars', r.status === 200 && Array.isArray(r.json.feeds), show(r))
    r = await call(`/admin/rooms/${icalRoom}/calendar-sync`, { token: t184 })
    check("ical another organization's owner can't see a room's calendars → 404", isErr(r, 404), show(r))
    const icalHadLink = !!(await call(`/admin/rooms/${icalRoom}/calendar-sync`, { token: adminToken })).json.link
    r = await call(`/admin/rooms/${icalRoom}/calendar-link`, { method: 'POST', token: adminToken, json: {} })
    const icalToken = r.json?.link?.token
    check('ical POST calendar-link makes the room its link', r.status === 201 && /^[0-9a-f]{64}$/.test(icalToken), show(r).slice(0, 40))
    const icalFile = await fetch(`${BASE}/calendar/${icalToken}.ics`)
    const icalText = await icalFile.text()
    check('ical the link opens without a session: a calendar of dates only', icalFile.status === 200 && icalFile.headers.get('content-type')?.startsWith('text/calendar')
      && icalText.startsWith('BEGIN:VCALENDAR') && !/RV-|@(?!roomsville\.com)/.test(icalText), String(icalFile.status))
    check('ical … a made-up one → 404', (await fetch(`${BASE}/calendar/${'0'.repeat(64)}.ics`)).status === 404)
    for (const url of ['http://www.airbnb.com/1.ics', 'https://127.0.0.1/1.ics', 'https://example.com/']) {
      r = await call(`/admin/rooms/${icalRoom}/calendar-feeds`, { method: 'POST', token: adminToken, json: { url } })
      check(`ical ${url} can't be followed → 422`, isErr(r, 422), show(r))
    }
    r = await call(`/admin/rooms/${icalRoom}/calendar-feeds`, { method: 'POST', token: adminToken, json: { url: 'https://www.officeholidays.com/ics/nigeria', name: 'Apitest' } })
    const icalFeed = r.json?.feeds?.find((f) => f.name === 'Apitest')
    check('ical a real calendar is read and its dates close the room', r.status === 201 && !!icalFeed?.lastSyncedAt && r.json.events.some((e) => e.feedId === icalFeed.id), show(r))
    r = await call(`/admin/calendar-feeds/${icalFeed?.id}/sync`, { method: 'POST', token: adminToken })
    check('ical … just read, so not again within a minute → 429', isErr(r, 429), show(r))
    await rest(`calendar_feeds?id=eq.${icalFeed?.id}`, { method: 'PATCH', body: JSON.stringify({ last_tried_at: new Date(Date.now() - 600_000).toISOString() }) })
    r = await call(`/admin/calendar-feeds/${icalFeed?.id}/sync`, { method: 'POST', token: t184 })
    check("ical … another organization's owner can't read it → 404", isErr(r, 404), show(r))
    r = await call(`/admin/calendar-feeds/${icalFeed?.id}/sync`, { method: 'POST', token: adminToken })
    check('ical … later, read by hand', r.status === 200 && r.json.feeds.some((f) => f.id === icalFeed?.id && !f.lastError), show(r))
    r = await call(`/admin/calendar-feeds/${icalFeed?.id}`, { method: 'DELETE', token: adminToken })
    const icalAfter = await call(`/admin/rooms/${icalRoom}/calendar-sync`, { token: adminToken })
    check('ical … and removing it takes its dates away', r.status === 200 && !icalAfter.json.events.some((e) => e.feedId === icalFeed?.id), show(r))
    if (!icalHadLink) await rest(`room_calendar_links?room_id=eq.${icalRoom}`, { method: 'DELETE' })
    // --- Demo calls: the owner asks, the super admin schedules ---
    const demoBody = { organizationId: org1810, name: 'Ada Owner', phone: '+234 803 000 0000', preferredTimes: 'Weekdays after 2pm, Lagos time', notes: 'Payments' }
    // Hotel previews: made and removed here, so nothing is left behind.
    const previewBody = { name: 'Preview Test Hotel', area: 'Ikeja', slug: `preview-test-${Date.now().toString(36)}` }
    r = await call('/admin/previews', { method: 'POST', token: t184, json: previewBody })
    check("previews POST /admin/previews: a hotel owner can't make one → 403", isErr(r, 403), show(r))
    r = await call('/admin/previews', { method: 'POST', token: adminToken, json: previewBody })
    const preview = r.json
    check('previews POST /admin/previews: the super admin makes one → 201', r.status === 201 && /^[0-9a-f]{16}$/.test(preview?.code ?? ''), show(r))
    r = await call('/previews/open', { method: 'POST', json: { code: preview?.code } })
    check('previews POST /previews/open: anyone with the link sees it', r.status === 200 && r.json.name === previewBody.name && r.json.slug === previewBody.slug, show(r))
    r = await call(`/admin/previews/${preview?.id}`, { method: 'DELETE', token: adminToken })
    check('previews DELETE /admin/previews/:id → 200', r.status === 200, show(r))
    r = await call('/previews/open', { method: 'POST', json: { code: preview?.code } })
    check('previews … a removed link → 404', isErr(r, 404), show(r))
    // Register a hotel: made and removed here (the owner account too), so nothing is left behind.
    const regTag = Date.now().toString(36)
    const regBody = { name: `Register Test ${regTag}`, slug: `register-test-${regTag}`, city: 'Ikeja', country: 'Nigeria', phone: '0800 000 0000', currency: 'NGN' }
    r = await call('/admin/registrations', { method: 'POST', token: t184, json: regBody })
    check("register POST /admin/registrations: a hotel owner can't → 403", isErr(r, 403), show(r))
    r = await call('/admin/registrations', { method: 'POST', token: adminToken, json: regBody })
    const reg = r.json
    check('register POST /admin/registrations: the super admin registers one → 201', r.status === 201 && reg?.status === 'pending' && /^[0-9a-f]{16}$/.test(reg?.code ?? ''), show(r))
    r = await call(`/hotels/${regBody.slug}`)
    check('register … hidden from everyone without the link → 404', isErr(r, 404), show(r))
    r = await call(`/site/${regBody.slug}`)
    check('register … its address says pending', r.status === 200 && r.json.status === 'pending', show(r))
    r = await call('/private-site/open', { method: 'POST', json: { code: reg?.code, count: true } })
    check('register POST /private-site/open: the link shows the real site with its sample rooms', r.status === 200 && r.json.awaitingOwner === true
      && r.json.hotel?.name === regBody.name && r.json.hotel.roomTypes.length === 2, show(r))
    const regRoom = r.json?.hotel?.roomTypes?.[0]?.id
    r = await call('/private-site/open', { method: 'POST', json: { slug: regBody.slug } })
    check('register … and so does its plain address, without the code', r.status === 200 && r.json.hotel?.name === regBody.name && !JSON.stringify(r.json).includes(reg?.code), show(r))
    r = await call('/private-site/open', { method: 'POST', json: { slug: 'no-such-hotel-here' } })
    check('register … an address Roomsville registered nothing at → 404', isErr(r, 404), show(r))
    r = await call('/private-site/open', { method: 'POST', json: { slug: regBody.slug, code: reg?.code } })
    check('register … both at once → 400', isErr(r, 400), show(r))
    r = await call(`/room-types/${regRoom}`)
    check("register … its rooms can't be opened to book → 404", isErr(r, 404), show(r))
    r = await call(`/admin/registrations/${reg?.id}/link`, { method: 'POST', token: adminToken })
    const regCode = r.json?.code
    check('register … a new link', r.status === 200 && regCode !== reg?.code, show(r))
    r = await call('/private-site/open', { method: 'POST', json: { code: reg?.code } })
    check('register … and the old one stops → 404', isErr(r, 404), show(r))
    r = await call('/admin/registrations', { token: adminToken })
    check('register GET /admin/registrations lists it', r.status === 200 && r.json.items.some((x) => x.hotelId === reg?.id && x.name === regBody.name && !x.handedOverAt), show(r))
    r = await call(`/admin/registrations/${reg?.id}`, { method: 'DELETE', token: t184 })
    check("register … a hotel owner can't remove it → 403", isErr(r, 403), show(r))
    r = await call(`/admin/registrations/${reg?.id}`, { method: 'DELETE', token: adminToken })
    check('register DELETE /admin/registrations/:id → 200', r.status === 200, show(r))
    r = await call('/private-site/open', { method: 'POST', json: { code: regCode } })
    check('register … then its link → 404', isErr(r, 404), show(r))
    r = await call('/admin/demo-requests', { method: 'POST', json: demoBody })
    check('demo POST /admin/demo-requests needs a staff session → 401', isErr(r, 401), show(r))
    r = await call('/admin/demo-requests', { method: 'POST', token: t184, json: { ...demoBody, phone: '12' } })
    check('demo … a phone number with too few digits → 400', isErr(r, 400, /phone/), show(r))
    r = await call('/admin/demo-requests', { method: 'POST', token: t184, json: { ...demoBody, contactEmail: 'x@y.z' } })
    check('demo … unknown fields (the email comes from the account) → 400', isErr(r, 400), show(r))
    r = await call('/admin/demo-requests', { method: 'POST', token: t184, json: demoBody })
    const demo = r.json
    check('demo the owner asks for a demo call → 201, camelCase, with their account email', r.status === 201 && demo.status === 'requested'
      && demo.organizationId === org1810 && demo.contactEmail === email184.toLowerCase(), show(r))
    r = await call('/admin/demo-requests', { method: 'POST', token: t184, json: demoBody })
    check('demo … a second open request → 409', isErr(r, 409, /already/), show(r))
    r = await call('/admin/demo-requests?status=open', { token: t184 })
    check('demo GET /admin/demo-requests: the owner sees theirs, with the organization name', r.status === 200
      && r.json.items.length === 1 && r.json.items[0].organizationName === 'Apitest Sunrise Hotels', show(r))
    r = await call('/admin/demo-requests?status=open', { token: adminToken })
    check('demo … the super admin sees it too', r.status === 200 && r.json.items.some((x) => x.id === demo?.id), show(r))
    const status = `/admin/demo-requests/${demo?.id}/status`
    const soon = new Date(Date.now() + 2 * 864e5).toISOString()
    r = await call(status, { method: 'POST', token: t184, json: { action: 'confirm', scheduledAt: soon } })
    check("demo … owners can't schedule it → 403", isErr(r, 403), show(r))
    r = await call(status, { method: 'POST', token: adminToken, json: { action: 'confirm', scheduledAt: '2020-01-01T10:00:00Z' } })
    check('demo … a time in the past → 400', isErr(r, 400, /future/), show(r))
    r = await call(status, { method: 'POST', token: adminToken, json: { action: 'confirm', scheduledAt: soon, meetingLink: 'http://meet.example.com' } })
    check('demo … a meeting link that is not https → 400', isErr(r, 400, /https/), show(r))
    r = await call(status, { method: 'POST', token: adminToken, json: { action: 'confirm', scheduledAt: soon, meetingLink: 'https://meet.example.com/abc', message: 'See you then' } })
    check('demo the super admin confirms a time → booked', r.status === 200 && r.json.status === 'confirmed' && Date.parse(r.json.scheduledAt) === Date.parse(soon)
      && r.json.meetingLink === 'https://meet.example.com/abc', show(r))
    const demoMail = await rest(`email_outbox?kind=eq.demo_confirmed&organization_id=eq.${org1810}&select=to_email,booking_reference`).then(json184)
    check('demo … and the owner is emailed', demoMail?.length === 1 && demoMail[0].to_email === email184.toLowerCase() && demoMail[0].booking_reference === null, JSON.stringify(demoMail))
    r = await call(`/admin/demo-requests/${demo?.id}/cancel`, { method: 'POST', token: t184 })
    check('demo the owner cancels it', r.status === 200 && r.json.status === 'cancelled' && r.json.cancelledBy === 'owner', show(r))
    r = await call(`/admin/demo-requests/${demo?.id}/cancel`, { method: 'POST', token: t184 })
    check('demo … cancelling again → 409', isErr(r, 409), show(r))
    // --- Stage 18.5: the setup wizard, as the new owner ---
    r = await call(`/admin/hotels/${hotel184.id}`, { token: t184 })
    const setup185 = r.json.setup
    check('18.5 the new property opens with a setup wizard at step 1, listing what is missing', r.status === 200 && setup185?.step === 1
      && setup185.submittedAt === null && setup185.status === 'pending' && setup185.problems.some((p) => p.step === 2), show(r))
    r = await call('/admin/hotels', { token: t184 })
    check('18.5 … the hotel list carries the setup too', r.status === 200 && r.json.items.find((h) => h.id === hotel184.id)?.setup?.step === 1, show(r))
    r = await call(`/admin/hotels/${harbour.id}`, { token: adminToken })
    check('18.5 … established hotels have no wizard (setup null)', r.status === 200 && r.json.setup === null, show(r))
    r = await call(`/admin/hotels/${hotel184.id}/setup`, { method: 'PATCH', token: t184, json: { step: 2 } })
    check('18.5 PATCH setup remembers the step', r.status === 200 && r.json.step === 2, show(r))
    r = await call(`/admin/hotels/${hotel184.id}/setup`, { method: 'PATCH', token: t184, json: { step: 9 } })
    check('18.5 … steps are 1–6 (400)', isErr(r, 400), show(r))
    r = await call(`/admin/hotels/${harbour.id}/setup`, { method: 'PATCH', token: t184, json: { step: 2 } })
    check("18.5 … not on another organization's hotel", isErr(r, 403), show(r))
    r = await call(`/admin/hotels/${harbour.id}/setup`, { method: 'PATCH', token: adminToken, json: { step: 2 } })
    check('18.5 … nor on a hotel without a wizard (404)', isErr(r, 404, /no setup wizard/), show(r))
    r = await call(`/admin/hotels/${hotel184.id}/setup/submit`, { method: 'POST', token: t184 })
    check('18.5 submitting an unfinished property → 409 naming what is missing', isErr(r, 409, /Not ready yet: .*room type/), show(r))

    r = await call(`/admin/hotels/${hotel184.id}`, { method: 'PATCH', token: t184, json: { description: 'Twelve calm rooms by the lagoon in Lekki, near the beach.', address: '4 Admiralty Way' } })
    check('18.5 step 1: details saved', r.status === 200, show(r))
    r = await call(`/admin/hotels/${hotel184.id}/room-types`, { method: 'POST', token: t184, json: { name: 'Lagoon King', basePrice: 85000, maxAdults: 2, maxChildren: 1 } })
    const type185 = r.json
    check('18.5 step 2: a room type', r.status === 201 || r.status === 200, show(r))
    r = await call(`/admin/room-types/${type185.id}/rooms`, { method: 'POST', token: t184, json: { roomNumber: '101' } })
    check('18.5 step 3: a room', r.status === 201 || r.status === 200, show(r))
    r = await call(`/admin/hotels/${hotel184.id}/settings`, { method: 'PATCH', token: t184, json: { cancellationPolicy: 'Free cancellation up to 2 days before arrival.' } })
    check('18.5 step 5: the cancellation policy', r.status === 200, show(r))
    r = await call(`/admin/hotels/${hotel184.id}`, { token: t184 })
    check('18.5 … nothing is missing now', r.json.setup?.problems?.length === 0, JSON.stringify(r.json.setup))
    r = await call(`/admin/hotels/${hotel184.id}/setup/submit`, { method: 'POST', token: t184 })
    check('18.5 submit for review → submitted, still pending', r.status === 200 && !!r.json.submittedAt && r.json.step === 6 && r.json.status === 'pending', show(r))
    r = await call('/notifications', { token: adminToken })
    check('18.5 … the super admin gets a "ready for review" notification', r.status === 200
      && r.json.items.some((n) => n.kind === 'property_submitted' && n.hotelId === hotel184.id && n.link === `/dashboard/hotels/${hotel184.id}`), show(r))
    r = await call(`/hotels/${slug184}`)
    check('18.5 … and guests still can’t see it (approval is separate)', isErr(r, 404), show(r))

    // --- Stage 18.6: property addresses and single-tenant hosting ---
    r = await call('/site/harbour-house-valletta')
    check('18.6 GET /site: a live property opens its booking site', r.status === 200 && r.json.status === 'active' && r.json.name === 'Harbour House Valletta'
      && Object.keys(r.json).sort().join() === 'brandColor,brandColorDark,locked,logoUrl,name,properties,propertyType,slug,status,website' && r.json.website === true && r.json.locked === false
      && r.json.properties.every((p) => Object.keys(p).sort().join() === 'logoUrl,name,slug'), show(r))
    r = await call(`/site/${slug184}`)
    check('18.6 … the new (submitted, not approved) property is "coming soon"', r.status === 200 && r.json.status === 'pending' && r.json.name === 'Apitest Sunrise Lekki', show(r))
    r = await call(`/site/apitest-nobody-${stamp184}`)
    check('18.6 … an address no property uses → 404', isErr(r, 404, /No property/), show(r))
    r = await call('/config', { headers: { Origin: 'http://apitest-site.localhost:5173' } })
    const acao = r.headers.get('access-control-allow-origin')
    check('18.6 /config says owner sign-up is open', r.status === 200 && r.json.ownerSignup === true, show(r))
    // The local gateway answers CORS itself (no header, or "*"): then the function unit tests cover subdomain origins.
    if (acao === null || acao === '*') console.log('! CORS is answered by the local gateway: subdomain origins are checked by the function unit tests')
    else check('18.6 … and a property subdomain may call the API (CORS, ROOT_DOMAIN)', acao === 'http://apitest-site.localhost:5173', String(acao))
    r = await call('/admin/config', { method: 'PATCH', token: t184, json: { ownerSignup: 'off' } })
    check("18.6 an owner can't close sign-ups (main admin only)", isErr(r, 403), show(r))
    try {
      r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { ownerSignup: 'off' } })
      check('18.6 the main admin closes hotel sign-ups', r.status === 200 && r.json.ownerSignup === 'off', show(r))
      r = await call('/config')
      check('18.6 … /config says so', r.json.ownerSignup === false, show(r))
      r = await call('/signup/owner', { method: 'POST', json: body184({ email: `apitest-closed-${stamp184}@sunrise.test`, slug: `apitest-closed-${stamp184}` }) })
      check('18.6 … POST /signup/owner → 403', isErr(r, 403, /closed/), show(r))
      const direct = await fetch(`${API_URL}/auth/v1/signup`, {
        method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: `apitest-direct-${stamp184}@sunrise.test`, password: pass184, data: { ...body184({ slug: `apitest-direct-${stamp184}` }), signup: 'owner', property_name: 'Direct', full_name: 'Direct' } }),
      }).then(json184)
      const leaked = await rest(`hotels?slug=eq.apitest-direct-${stamp184}&select=id`).then(json184)
      check('18.6 … and calling Supabase Auth directly creates nothing (Postgres refuses, RVO05)', !direct?.id && !direct?.user?.id && Array.isArray(leaked) && leaked.length === 0,
        JSON.stringify(direct).slice(0, 160))
    } finally {
      r = await call('/admin/config', { method: 'PATCH', token: adminToken, json: { ownerSignup: 'on' } })
      check('18.6 … and opens them again', r.status === 200 && r.json.ownerSignup === 'on', show(r))
    }
  } finally {
    if (owner184) await fetch(`${API_URL}/auth/v1/admin/users/${owner184}`, { method: 'DELETE', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } })
    if (hotel184) {
      // Every property of the test organization (the first one and any branch added in 18.9).
      await rest(`hotels?organization_id=eq.${hotel184.organization_id}`, { method: 'DELETE' })
      await rest(`organizations?id=eq.${hotel184.organization_id}`, { method: 'DELETE' })
    }
  }
}

// Leave no test bookings behind. The payment ledger is append-only (even for the service role), so
// test payments are removed through the local database container with triggers skipped.
try {
  const db = execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' }).split(/\r?\n/).find((n) => n.startsWith('supabase_db'))
  if (db) {
    execSync(`docker exec -i ${db} psql -U postgres -d postgres -q -v ON_ERROR_STOP=1`, { input: `begin; set local session_replication_role = replica;
      delete from public.payment_transactions where attempt_id in (select id from public.payment_attempts where client_id like 'apitest-%');
      delete from public.refunds where attempt_id in (select id from public.payment_attempts where client_id like 'apitest-%');
      delete from public.payment_attempts where client_id like 'apitest-%';
      delete from public.email_outbox where booking_reference in (select reference from public.bookings where client_id like 'apitest-%') or booking_reference = '${gref}';
      delete from public.notifications where booking_reference in (select reference from public.bookings where client_id like 'apitest-%') or booking_reference = '${gref}';
      delete from public.payment_transactions where booking_reference = any('{${desk14.join(',')}}');
      delete from public.email_outbox where booking_reference = any('{${desk14.join(',')}}');
      delete from public.notifications where booking_reference = any('{${desk14.join(',')}}');
      commit;
      delete from public.bookings where reference = any('{${desk14.join(',')}}');
      delete from public.room_types where id = any('{${types14.join(',')}}'::uuid[]);`, stdio: ['pipe', 'ignore', 'inherit'] })
  }
} catch (e) {
  console.log(`! could not remove test payments: ${e.message}`)
}
// --- Stage 18.2: tenant isolation through the dashboard API ------------------------------------------
// A second company (organization B) with one hotel and an owner. Its owner must see only that hotel in
// every dashboard endpoint, and the demo organization's data must stay invisible to them.
if (SERVICE_KEY) {
  const json = async (res) => { const t = await res.text(); try { return JSON.parse(t) } catch { return t } }
  const created = (path, row) => rest(path, { method: 'POST', headers: { Prefer: 'return=representation' }, body: JSON.stringify(row) }).then(json).then((j) => j[0])
  const OWNER18 = { email: 'apitest-owner18@bayside.test', password: `Apitest-${crypto.randomUUID()}` }
  let org18, hotel18, owner18, desk18, type18
  const DESK18 = { email: 'apitest-desk18@bayside.test', password: `Apitest-${crypto.randomUUID()}` }
  try {
    org18 = await created('organizations', { name: 'Apitest Bayside Hotels' })
    hotel18 = await created('hotels', { slug: 'apitest-bayside', name: 'Apitest Bayside', city: 'Lagos', country: 'Nigeria', organization_id: org18.id, currency: 'NGN' })
    type18 = await created('room_types', { hotel_id: hotel18.id, name: 'Apitest Double', base_price: 40000, max_adults: 2 })
    await created('rooms', { hotel_id: hotel18.id, room_type_id: type18.id, room_number: 'AB1' })
    const u = await fetch(`${API_URL}/auth/v1/admin/users`, { method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: OWNER18.email, password: OWNER18.password, email_confirm: true, app_metadata: { staff: true } }) }).then(json)
    owner18 = u.id
    await created('admins', { id: owner18, email: OWNER18.email, full_name: 'Apitest Owner', role: 'hotel_admin' })
    await created('memberships', { user_id: owner18, organization_id: org18.id, role: 'owner' })
    const ownerToken = await signIn(OWNER18)
    const aRoom = (await rest(`rooms?hotel_id=eq.${harbour.id}&select=id,room_type_id&limit=1`).then(json))[0]

    r = await call('/me', { token: ownerToken })
    check('18.2 GET /me: an owner’s hotels are their organization’s', r.status === 200 && JSON.stringify(r.json.hotelIds) === JSON.stringify([hotel18.id]), show(r))
    r = await call('/admin/rooms', { token: ownerToken })
    check('18.2 GET /admin/rooms: only their own hotel’s rooms', r.status === 200 && r.json.items.length === 1 && r.json.items.every((x) => x.hotel.id === hotel18.id), show(r))
    r = await call(`/admin/rooms/${aRoom.id}`, { token: ownerToken })
    check('18.2 GET /admin/rooms/:id of another organization → 404', isErr(r, 404), show(r))
    r = await call('/admin/hotels', { token: ownerToken })
    const hotelList = r.json.items ?? r.json
    check('18.2 GET /admin/hotels: only their own hotel', r.status === 200 && hotelList.length === 1 && hotelList[0].id === hotel18.id, show(r))
    r = await call(`/admin/hotels/${harbour.id}`, { token: ownerToken })
    check('18.2 GET /admin/hotels/:id of another organization is refused (403/404)', isErr(r, 403) || isErr(r, 404), show(r))
    r = await call(`/admin/room-types/${aRoom.room_type_id}`, { method: 'PATCH', token: ownerToken, json: { basePrice: 1 } })
    check('18.2 PATCH another organization’s room price → 404', isErr(r, 404), show(r))
    r = await listAll('/admin/bookings/search', ownerToken)
    check('18.2 POST /admin/bookings/search: none of another organization’s', r.status === 200 && (r.json.items ?? r.json).every((b) => (b.hotel?.id ?? b.hotelId) === hotel18.id), show(r))
    r = await listAll('/admin/guests/search', ownerToken)
    check('18.2 POST /admin/guests/search: nobody who only booked elsewhere', r.status === 200 && (r.json.items ?? r.json).length === 0, show(r))
    r = await call('/admin/reviews?status=all', { token: ownerToken })
    check('18.2 GET /admin/reviews: none of another organization’s', r.status === 200 && r.json.items.length === 0, show(r))
    r = await call('/admin/enquiries?status=all', { token: ownerToken })
    check('18.2 GET /admin/enquiries: none of another organization’s', r.status === 200 && r.json.items.every((e) => e.hotelId === hotel18.id), show(r))
    r = await call('/admin/transactions', { token: ownerToken })
    check('18.2 GET /admin/transactions: none of another organization’s', r.status === 200 && r.json.items.length === 0, show(r))
    r = await call('/admin/earnings', { token: ownerToken })
    check('18.2 GET /admin/earnings: no other organization’s hotels', r.status === 200 && (r.json.byHotel ?? []).every((h) => (h.hotelId ?? h.id) === hotel18.id), show(r))
    r = await call('/admin/hotels', { token: adminToken })
    check('18.2 the super admin still sees every organization’s hotels', r.status === 200 && (r.json.items ?? r.json).some((h) => h.id === hotel18.id), show(r))
    r = await call('/hotels/apitest-bayside')
    check('18.2 visitors still see the new hotel’s public page', r.status === 200 && r.json.id === hotel18.id, show(r))

    // --- 18.3 roles: the owner runs their team; front desk works bookings but changes no prices --------
    r = await call('/me', { token: ownerToken })
    check('18.3 GET /me: the owner’s role at their hotel and organization', JSON.stringify(r.json.hotelRoles) === JSON.stringify([{ hotelId: hotel18.id, role: 'owner' }])
      && r.json.organizations?.[0]?.role === 'owner', show(r))
    r = await call('/admin/staff', { token: ownerToken })
    check('18.3 GET /admin/staff: an owner can edit their own organization’s team only', r.status === 200 && r.json.canEdit === true
      && r.json.organizations.length === 1 && r.json.organizations[0].id === org18.id && r.json.canAddMainAdmins === false, show(r))
    r = await call('/admin/staff', { method: 'POST', token: ownerToken, json: { email: 'apitest-nope18@bayside.test', role: 'main_admin' } })
    check('18.3 an owner can’t add main admins (403, before any invite is sent)', isErr(r, 403, /main admin/), show(r))
    r = await call('/admin/staff', { method: 'POST', token: ownerToken, json: { email: 'apitest-nope18@bayside.test', role: 'manager', organizationId: (await rest('organizations?is_default=eq.true&select=id').then(json))[0].id } })
    check('18.3 an owner can’t add people to another organization (403)', isErr(r, 403), show(r))
    const d = await fetch(`${API_URL}/auth/v1/admin/users`, { method: 'POST', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ email: DESK18.email, password: DESK18.password, email_confirm: true, app_metadata: { staff: true } }) }).then(json)
    desk18 = d.id
    r = await call('/admin/staff', { method: 'POST', token: ownerToken, json: { email: DESK18.email, fullName: 'Apitest Desk', role: 'front_desk' } })
    check('18.3 an owner adds an existing account as front desk (201, no invite)', r.status === 201 && r.json.invited === false
      && r.json.memberships?.[0]?.role === 'front_desk' && r.json.memberships[0].organizationId === org18.id, show(r))
    const deskToken = await signIn(DESK18)
    r = await call('/me', { token: deskToken })
    check('18.3 GET /me: front desk at the property', JSON.stringify(r.json.hotelRoles) === JSON.stringify([{ hotelId: hotel18.id, role: 'front_desk' }]), show(r))
    r = await listAll('/admin/bookings/search', deskToken)
    check('18.3 front desk reads bookings', r.status === 200, show(r))
    r = await call(`/admin/hotels/${hotel18.id}`, { token: deskToken })
    check('18.3 front desk reads their hotel', r.status === 200 && r.json.id === hotel18.id, show(r))
    r = await call(`/admin/room-types/${type18.id}`, { method: 'PATCH', token: deskToken, json: { basePrice: 1 } })
    check('18.3 front desk can’t change prices (403, says why)', isErr(r, 403, /Front desk can't change/), show(r))
    r = await call(`/admin/hotels/${hotel18.id}`, { method: 'PATCH', token: deskToken, json: { name: 'Nope' } })
    check('18.3 front desk can’t edit the hotel (403)', isErr(r, 403, /Front desk can't change/), show(r))
    r = await call(`/admin/hotels/${hotel18.id}/settings`, { method: 'PATCH', token: deskToken, json: { taxRate: 0 } })
    check('18.3 front desk can’t change settings (403)', isErr(r, 403, /Front desk can't change/), show(r))
    r = await call('/admin/earnings', { token: deskToken })
    check('18.3 front desk can’t see earnings (403)', isErr(r, 403, /owners and managers/), show(r))
    r = await call('/admin/staff', { token: deskToken })
    check('18.3 front desk sees the team but can’t edit it', r.status === 200 && r.json.canEdit === false && r.json.items.some((x) => x.id === owner18), show(r))
    r = await call(`/admin/staff/${owner18}`, { method: 'DELETE', token: deskToken })
    check('18.3 front desk can’t remove people (403)', isErr(r, 403), show(r))
    r = await call(`/admin/staff/${owner18}`, { method: 'PATCH', token: ownerToken, json: { role: 'manager' } })
    check('18.3 the owner can’t change their own role (409)', isErr(r, 409, /own role/), show(r))
    r = await call(`/admin/staff/${desk18}`, { method: 'PATCH', token: ownerToken, json: { role: 'manager' } })
    check('18.3 the owner makes them a manager', r.status === 200 && r.json.memberships?.[0]?.role === 'manager', show(r))
    r = await call(`/admin/room-types/${type18.id}`, { method: 'PATCH', token: deskToken, json: { basePrice: 41000 } })
    check('18.3 … who then changes prices', r.status === 200 && Number(r.json.basePrice) === 41000, show(r))
    r = await call(`/admin/staff/${desk18}`, { method: 'DELETE', token: ownerToken })
    check('18.3 the owner removes them (204)', r.status === 204, show(r))
    r = await listAll('/admin/bookings/search', deskToken)
    check('18.3 … and their dashboard access ends', isErr(r, 403), show(r))

    // --- Property types, shortlet plans, the marketplace, the unit calendar and own domains --------------
    const h18 = `/admin/hotels/${hotel18.id}`
    r = await call('/hotels?marketplace=true&type=shortlet&pageSize=50')
    check('shortlets GET /hotels?type=shortlet leaves a hotel out', r.status === 200 && !r.json.items.some((h) => h.id === hotel18.id), show(r))
    r = await call('/hotels?type=castle')
    check('shortlets … an unknown type → 400', isErr(r, 400), show(r))
    r = await call(h18, { method: 'PATCH', token: ownerToken, json: { propertyType: 'shortlet' } })
    check("shortlets the owner can't change the type of a live property → 409", isErr(r, 409, /fixed once/), show(r))
    r = await call(h18, { method: 'PATCH', token: adminToken, json: { propertyType: 'shortlet' } })
    check('shortlets … the super admin can', r.status === 200 && r.json.propertyType === 'shortlet', show(r))
    r = await call('/hotels?marketplace=true&type=shortlet&pageSize=50')
    check('shortlets … then it is on the marketplace as a shortlet', r.status === 200 && r.json.items.some((h) => h.id === hotel18.id && h.propertyType === 'shortlet'), show(r))
    r = await call(h18, { method: 'PATCH', token: ownerToken, json: { onMarketplace: false } })
    check("shortlets the owner can't move it on or off the marketplace", isErr(r, 403, /marketplace/), show(r))
    r = await call('/me', { token: ownerToken })
    check('shortlets GET /me says the organization is a shortlet', r.json.organizations?.[0]?.shortlet === true, show(r))
    r = await call(`/admin/room-types/${type18.id}`, { method: 'PATCH', token: ownerToken, json: { bedrooms: 2, bathrooms: 21 } })
    check('units more than 20 bathrooms → 400', isErr(r, 400, /bathrooms/), show(r))
    r = await call(`/admin/room-types/${type18.id}`, { method: 'PATCH', token: ownerToken, json: { bedrooms: 0, bathrooms: 1 } })
    check('units a studio (0 bedrooms) is saved', r.status === 200 && r.json.bedrooms === 0 && r.json.bathrooms === 1, show(r))
    r = await call('/admin/units/board?days=14', { token: ownerToken })
    check('units GET /admin/units/board: only their own unit, with its stays', r.status === 200 && r.json.items.length === 1 && r.json.items[0].name === 'AB1'
      && Array.isArray(r.json.items[0].stays), show(r))
    r = await call('/admin/units/board?days=90', { token: ownerToken })
    check('units … too many days → 400', isErr(r, 400), show(r))
    r = await call('/admin/units/board')
    check('units … needs a staff session → 401', isErr(r, 401), show(r))
    const perf18 = '/admin/units/performance?from=2026-12-01&to=2026-12-30'
    r = await call(perf18, { token: ownerToken })
    check('units GET /admin/units/performance: nights on offer per unit', r.status === 200 && r.json.items.length === 1 && r.json.items[0].days === 30, show(r))
    const sub18 = (plan) => call(`/admin/organizations/${org18.id}/subscription`, { method: 'POST', token: adminToken, json: { action: 'activate', plan } })
    r = await sub18('business')
    check('plans the super admin puts it on Business', r.status === 200, show(r))
    const ask18 = (domain, token = ownerToken) => call(`${h18}/domain`, { method: 'PUT', token, json: { domain } })
    r = await ask18('www.apitest-bayside.com')
    check('domains Business has no own domain → 409, says why', isErr(r, 409, /Scale/), show(r))
    r = await sub18('scale')
    check('plans … then Scale', r.status === 200, show(r))
    r = await ask18('something.vercel.app')
    check("domains a shared address can't be claimed → 400", isErr(r, 400), show(r))
    r = await ask18('https://www.Apitest-Bayside.com/')
    check('domains the owner asks for theirs → waiting', r.status === 200 && r.json.domain === 'apitest-bayside.com' && r.json.status !== 'connected', show(r))
    r = await call('/site-by-domain/www.apitest-bayside.com')
    check('domains … it opens nothing until it is connected → 404', isErr(r, 404), show(r))
    r = await call(`/admin/properties/${hotel18.id}/domain/connect`, { method: 'POST', token: ownerToken })
    check("domains … the owner can't connect it → 403", isErr(r, 403), show(r))
    r = await call(`/admin/properties/${hotel18.id}/domain/connect`, { method: 'POST', token: adminToken })
    check('domains … the super admin does', r.status === 200 && r.json.status === 'connected', show(r))
    r = await call('/site-by-domain/www.apitest-bayside.com')
    check('domains … and it opens the property', r.status === 200 && r.json.slug === 'apitest-bayside', show(r))
    r = await call(`${h18}/domain`, { method: 'DELETE', token: ownerToken })
    check('domains the owner takes it off → 204', r.status === 204, show(r))
    r = await sub18('basic')
    check('plans … and Basic', r.status === 200, show(r))
    r = await call('/site/apitest-bayside')
    check('plans Basic has no website', r.status === 200 && r.json.website === false && r.json.status === 'active', show(r))
    r = await call(perf18, { token: ownerToken })
    check('plans … nor unit figures', r.status === 200 && r.json.items.length === 0, show(r))
    r = await call('/admin/earnings?from=2026-12-01&to=2026-12-30', { token: ownerToken })
    check('plans … nor earnings → 409, says which plan has them', isErr(r, 409, /Business/), show(r))
    r = await call('/admin/units/board?days=14', { token: ownerToken })
    check('plans … but keeps its calendar', r.status === 200, show(r))
  } finally {
    if (desk18) await fetch(`${API_URL}/auth/v1/admin/users/${desk18}`, { method: 'DELETE', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } })
    if (owner18) await fetch(`${API_URL}/auth/v1/admin/users/${owner18}`, { method: 'DELETE', headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` } })
    if (hotel18) await rest(`hotels?id=eq.${hotel18.id}`, { method: 'DELETE' })
    if (org18) await rest(`organizations?id=eq.${org18.id}`, { method: 'DELETE' })
  }
}

// Leave no test bookings behind.
if (SERVICE_KEY) {
  for (const email of staff14) {
    const id = (await rest(`admins?email=eq.${encodeURIComponent(email)}&select=id`)).json?.[0]?.id
    if (id) await rest(`admins?id=eq.${id}`, { method: 'DELETE' })
  }
  try {
    const dbName = execSync('docker ps --format "{{.Names}}"', { encoding: 'utf8' }).split(/\r?\n/).find((n) => n.startsWith('supabase_db'))
    if (dbName && staff14.length) execSync(`docker exec -i ${dbName} psql -U postgres -d postgres -q`, { input: `delete from auth.users where email = any('{${staff14.join(',')}}');` })
  } catch (e) { console.log(`! could not remove test staff: ${e.message}`) }
  await rest('bookings?client_id=like.apitest-*', { method: 'DELETE' })
  await rest(`bookings?reference=eq.${gref}`, { method: 'DELETE' })
}
console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  console.log(failures.map((f) => `  ✗ ${f}`).join('\n'))
  process.exit(1)
}
