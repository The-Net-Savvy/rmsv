// Unit tests for the parts of the server that need no database: case conversion, CORS,
// routing and the error shape. Run with `npm run functions:test`.
// (Locally, Supabase's gateway answers CORS preflights itself, so CORS is only testable here.)

Deno.env.set('SERVER_NO_LISTEN', '1')
Deno.env.set('SUPABASE_URL', 'http://127.0.0.1:9')
Deno.env.set('SUPABASE_ANON_KEY', 'test-anon-key')
Deno.env.set('SUPABASE_SERVICE_ROLE_KEY', 'test-service-key')
Deno.env.set('ALLOWED_ORIGINS', 'http://localhost:5173,https://app.roomsville.test')
Deno.env.delete('SEED_ENABLED')

const { app, keysToCamel, keysToSnake } = await import('./index.ts')

function assertEquals(actual: unknown, expected: unknown, msg = '') {
  const a = JSON.stringify(actual), e = JSON.stringify(expected)
  if (a !== e) throw new Error(`${msg}\n  expected ${e}\n  actual   ${a}`)
}
const req = (path: string, init?: RequestInit) => app.fetch(new Request(`http://local/server${path}`, init))

Deno.test('keysToCamel converts nested objects and arrays, leaves values alone', () => {
  assertEquals(
    keysToCamel({ hotel_id: 'a_b', room_types: [{ base_price: 1, max_adults: 2 }], cover_image: null, star_rating: 5 }),
    { hotelId: 'a_b', roomTypes: [{ basePrice: 1, maxAdults: 2 }], coverImage: null, starRating: 5 },
  )
})

Deno.test('keysToSnake is the inverse for API input', () => {
  const input = { fullName: 'A', addressLine: 'x', nested: [{ postalCode: '1' }] }
  assertEquals(keysToSnake(input), { full_name: 'A', address_line: 'x', nested: [{ postal_code: '1' }] })
  assertEquals(keysToCamel(keysToSnake(input)), input)
})

Deno.test('keys of numbered fields convert cleanly', () => {
  assertEquals(keysToCamel({ chart_1: 1, address_line_2: 'b' }), { chart1: 1, addressLine2: 'b' })
})

Deno.test('CORS preflight echoes an allowed origin', async () => {
  const res = await req('/hotels', {
    method: 'OPTIONS',
    headers: { Origin: 'https://app.roomsville.test', 'Access-Control-Request-Method': 'GET', 'Access-Control-Request-Headers': 'authorization,apikey' },
  })
  assertEquals(res.status, 204)
  assertEquals(res.headers.get('access-control-allow-origin'), 'https://app.roomsville.test')
  assertEquals(/authorization/.test(res.headers.get('access-control-allow-headers') ?? ''), true, 'allows Authorization')
})

Deno.test('CORS refuses an unknown origin', async () => {
  const res = await req('/hotels', { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'GET' } })
  assertEquals(res.headers.get('access-control-allow-origin'), null)
})

Deno.test('unknown routes return { error } with 404', async () => {
  const res = await req('/does-not-exist')
  assertEquals(res.status, 404)
  assertEquals(await res.json(), { error: 'No such endpoint: GET /server/does-not-exist' })
})

Deno.test('/seed is refused unless SEED_ENABLED=true', async () => {
  const res = await req('/seed', { method: 'POST' })
  assertEquals(res.status, 403)
  assertEquals(Object.keys(await res.json()), ['error'])
})

Deno.test('validation errors are 400 with a message naming the parameter', async () => {
  const res = await req('/hotels?sort=cheapest')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"sort" must be one of: name, price_asc, price_desc, rating' })
})

Deno.test('a malformed hotel id is a 400, not a database error', async () => {
  const res = await req('/hotels/Bad_Slug!')
  assertEquals(res.status, 400)
})

Deno.test('staff endpoints need a signed-in user (401 before anything else)', async () => {
  for (const path of ['/admin/rooms', '/admin/bookings', '/admin/guests']) {
    const res = await req(path)
    assertEquals(res.status, 401, path)
    assertEquals(Object.keys(await res.json()), ['error'])
  }
})

Deno.test('PATCH /me without a token is a 401 asking the user to sign in', async () => {
  const res = await req('/me', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: '{"city":"Abuja"}' })
  assertEquals(res.status, 401)
  assertEquals(await res.json(), { error: 'Sign in to continue' })
})

Deno.test('malformed ids on staff routes are rejected before any database call', async () => {
  const res = await req('/admin/rooms/not-a-uuid')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Room id must be a UUID' })
})

Deno.test('Stage 5 content endpoints need a signed-in staff user', async () => {
  const id = '00000000-0000-4000-8000-000000000000'
  const calls: [string, string][] = [
    ['GET', '/admin/hotels'], ['PATCH', `/admin/hotels/${id}`], ['PATCH', `/admin/hotels/${id}/settings`],
    ['POST', `/admin/hotels/${id}/services`], ['DELETE', `/admin/services/${id}`],
    ['POST', `/admin/room-types/${id}/images`], ['DELETE', `/admin/room-images/${id}`],
    ['POST', '/admin/lookups/room_views/items'], ['POST', '/admin/amenities'],
  ]
  for (const [method, path] of calls) {
    const res = await req(path, { method })
    assertEquals(res.status, 401, `${method} ${path}`)
    assertEquals(Object.keys(await res.json()), ['error'])
  }
})

Deno.test('malformed photo and service ids are rejected before any database call', async () => {
  const photo = await req('/admin/room-types/nope/images', { method: 'POST' })
  assertEquals(photo.status, 400)
  assertEquals(await photo.json(), { error: 'Room type id must be a UUID' })
  const svc = await req('/admin/services/nope', { method: 'DELETE' })
  assertEquals(svc.status, 400)
})

Deno.test('featured filter only accepts true, false or any', async () => {
  const res = await req('/hotels?featured=maybe')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"featured" must be one of: true, false, any' })
})

Deno.test('a stay needs both dates in YYYY-MM-DD form, checked before any database call', async () => {
  let res = await req('/hotels?checkIn=2027-01-10')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Send both "checkIn" and "checkOut", or neither' })
  res = await req('/hotels?checkIn=10/01/2027&checkOut=2027-01-12')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"checkIn" must be a date like 2027-01-31' })
  res = await req('/hotels?checkIn=2027-01-10&checkOut=2027-01-12&rooms=3&adults=2')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Each room needs at least one adult (3 rooms, 2 adults)' })
})

Deno.test('the wishlist needs a signed-in guest', async () => {
  for (const [method, path] of [['GET', '/me/wishlist'], ['PUT', '/me/wishlist/00000000-0000-4000-8000-000000000000'], ['POST', '/me/wishlist/merge']]) {
    const res = await req(path!, { method })
    assertEquals(res.status, 401, `${method} ${path}`)
  }
})

Deno.test('the room calendar validates its range before any database call', async () => {
  const res = await req('/room-types/00000000-0000-4000-8000-000000000000/calendar?from=soon&to=2027-01-01')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"from" must be a date like 2027-01-31' })
})

Deno.test('quotes validate the room type, ages and extras before any database call', async () => {
  const id = '00000000-0000-4000-8000-000000000000'
  const cases: [string, string][] = [
    ['/quote?checkIn=2027-01-01&checkOut=2027-01-03', '"roomTypeId" must be a UUID'],
    [`/quote?roomTypeId=${id}`, 'Choose both a check-in and a check-out date'],
    [`/quote?roomTypeId=${id}&checkIn=2027-01-01&checkOut=2027-01-03&ages=4,eighteen`, '"ages" must be whole numbers from 0 to 17, comma-separated'],
    [`/quote?roomTypeId=${id}&checkIn=2027-01-01&checkOut=2027-01-03&children=2&ages=4`, 'Add the age of each child (2 children, 1 ages)'],
    [`/quote?roomTypeId=${id}&checkIn=2027-01-01&checkOut=2027-01-03&services=breakfast`, '"services" must look like <serviceId>:<quantity>,…'],
    [`/quote?roomTypeId=${id}&checkIn=2027-01-01&checkOut=2027-01-03&services=${id}:99`, 'Service quantity must be from 1 to 20'],
  ]
  for (const [path, error] of cases) {
    const res = await req(path)
    assertEquals(res.status, 400, path)
    assertEquals(await res.json(), { error }, path)
  }
})

Deno.test('holds validate the request before any database call', async () => {
  const id = '00000000-0000-4000-8000-000000000000'
  const post = (body: unknown) => req('/holds', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const good = { roomTypeId: id, checkIn: '2027-01-01', checkOut: '2027-01-03', clientId: 'browser-12345678' }
  const cases: [unknown, string][] = [
    [{ ...good, roomTypeId: 'x' }, '"roomTypeId" must be a UUID'],
    [{ ...good, checkIn: 'soon' }, '"checkIn" must be a date like 2027-01-31'],
    [{ ...good, rooms: 12 }, '"rooms" must be a whole number from 1 to 9'],
    [{ ...good, childAges: [4, 19] }, '"childAges" must be a list of ages from 0 to 17, one per child'],
    [{ ...good, clientId: undefined }, '"clientId" is required (the browser id that owns the hold)'],
    [{ ...good, clientId: 'short' }, '"clientId" must be 8–64 letters, digits, - or _'],
    [{ ...good, total: 1 }, 'Unknown field: total (allowed: roomTypeId, checkIn, checkOut, rooms, adults, childAges, clientId)'],
  ]
  for (const [body, error] of cases) {
    const res = await post(body)
    assertEquals(res.status, 400, JSON.stringify(body))
    assertEquals(await res.json(), { error }, JSON.stringify(body))
  }
  let res = await req('/holds/not-a-uuid?clientId=browser-12345678')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Hold id must be a UUID' })
  res = await req(`/holds/${id}`, { method: 'DELETE' })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"clientId" is required (the browser id that owns the hold)' })
})

Deno.test('checkout and booking lookup validate the request before any database call', async () => {
  const id = '00000000-0000-4000-8000-000000000000'
  const post = (body: unknown) => req(`/holds/${id}/checkout`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const good = { clientId: 'browser-12345678', guest: { fullName: 'Ada L', email: 'ada@example.com', phone: '+356 2123 4567' } }
  const cases: [unknown, string][] = [
    [{ ...good, clientId: undefined }, '"clientId" is required (the browser id that owns the hold)'],
    [{ ...good, guest: 'Ada' }, '"guest" must be an object with fullName, email and phone'],
    [{ ...good, guest: { ...good.guest, address: 'x' } }, 'Unknown field: address (allowed: fullName, email, phone)'],
    [{ ...good, guest: { ...good.guest, fullName: 'x'.repeat(121) } }, '"guest.fullName" can be at most 120 characters'],
    [{ ...good, services: [{ serviceId: 'x', quantity: 1 }] }, 'services[0].serviceId must be a UUID'],
    [{ ...good, services: [{ serviceId: id, quantity: 0 }] }, 'services[0].quantity must be a whole number from 1 to 20'],
    [{ ...good, specialRequests: 42 }, '"specialRequests" must be text'],
    [{ ...good, total: 1 }, 'Unknown field: total (allowed: clientId, guest, services, specialRequests)'],
  ]
  for (const [body, error] of cases) {
    const res = await post(body)
    assertEquals(res.status, 400, JSON.stringify(body))
    assertEquals(await res.json(), { error }, JSON.stringify(body))
  }
  let res = await req('/bookings/lookup?email=a@b.co')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"reference" is required (it looks like RV-1A2B3C4D)' })
  res = await req('/bookings/lookup?reference=RV-1A2B3C4D')
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Enter the email address the booking was made with' })
})
