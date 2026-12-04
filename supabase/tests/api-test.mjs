// End-to-end checks for the `server` Edge Function against a running local stack.
//
//   supabase start
//   supabase functions serve --env-file supabase/functions/.env
//   npm run api:test
//
// API_URL and ANON_KEY are read from `supabase status -o env` unless set in the environment.
// Calls POST /seed (idempotent) and signs in as the seeded admin and guest.

import { execSync } from 'node:child_process'

function stackEnv() {
  if (process.env.API_URL && process.env.ANON_KEY) return { API_URL: process.env.API_URL, ANON_KEY: process.env.ANON_KEY }
  const out = execSync('supabase status -o env', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
  const get = (k) => out.match(new RegExp(`^${k}="?([^"\\n]*)"?`, 'm'))?.[1]
  return { API_URL: get('API_URL'), ANON_KEY: get('ANON_KEY') }
}
const { API_URL, ANON_KEY } = stackEnv()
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

async function call(path, { method = 'GET', token = ANON_KEY, headers = {}, body } = {}) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: { apikey: ANON_KEY, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers },
    body,
  })
  const text = await res.text()
  let json
  try { json = JSON.parse(text) } catch { json = text }
  return { status: res.status, json, headers: res.headers }
}
const isErr = (r, status, re) => r.status === status && typeof r.json?.error === 'string' && Object.keys(r.json).length === 1 && (!re || re.test(r.json.error))
const show = (r) => `${r.status} ${JSON.stringify(r.json).slice(0, 160)}`

async function signIn({ email, password }) {
  const res = await fetch(`${API_URL}/auth/v1/token?grant_type=password`, {
    method: 'POST', headers: { apikey: ANON_KEY, 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }),
  })
  const j = await res.json()
  if (!j.access_token) throw new Error(`Sign-in failed for ${email}: ${j.error_description ?? j.msg ?? res.status}`)
  return j.access_token
}

// --- health, routing, CORS ----------------------------------------------------------
let r = await call('/health')
check('GET /health → 200 ok with version', r.status === 200 && r.json.status === 'ok' && /^\d+\.\d+\.\d+$/.test(r.json.version), show(r))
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
check('GET /me as guest → role user + camelCase profile', r.status === 200 && r.json.role === 'user' && r.json.profile?.fullName === 'Demo Guest' && r.json.profile?.addressLine && !('full_name' in r.json.profile), show(r))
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
check('maxPrice=200 keeps hotels whose cheapest room is ≤ 200', r.status === 200 && r.json.items.every((h) => Number(h.minPrice) <= 200) && r.json.total === 3, show(r))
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

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  console.log(failures.map((f) => `  ✗ ${f}`).join('\n'))
  process.exit(1)
}
