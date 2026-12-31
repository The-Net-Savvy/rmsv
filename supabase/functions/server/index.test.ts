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
  for (const [method, path] of [['GET', '/admin/rooms'], ['POST', '/admin/bookings/search'], ['POST', '/admin/guests/search'], ['GET', '/admin/overview']] as const) {
    const res = await req(path, { method })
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
  const lookup = (body: unknown) => req('/bookings/lookup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  for (const [body, error] of [
    [{ email: 'a@b.co' }, '"reference" is required (it looks like RV-1A2B3C4D)'],
    [{ reference: 'RV-1A2B3C4D' }, 'Enter the email address the booking was made with'],
    [{ reference: 42 }, '"reference" must be text'],
    [{ reference: 'RV-1A2B3C4D', email: ['a@b.co'] }, '"email" must be text'],
    [{ reference: 'RV-1A2B3C4D', token: 'x' }, 'Unknown field: token (allowed: reference, email)'],
  ] as const) {
    const res = await lookup(body)
    assertEquals(res.status, 400, JSON.stringify(body))
    assertEquals(await res.json(), { error }, JSON.stringify(body))
  }
  // The old GET put the guest's email in the URL: it is gone.
  const old = await req('/bookings/lookup?reference=RV-1A2B3C4D&email=a@b.co')
  assertEquals(old.status, 404)
  await old.body?.cancel()
})

Deno.test('payment mode: Paystack with a secret key, simulated only when allowed on a local stack, else off', async () => {
  const { paymentMode } = await import('./index.ts')
  Deno.env.delete('PAYSTACK_SECRET_KEY')
  Deno.env.delete('PAYSTACK_ALLOW_UNVERIFIED_DEV')
  assertEquals(paymentMode(), null)
  Deno.env.set('PAYSTACK_ALLOW_UNVERIFIED_DEV', 'true')
  assertEquals(paymentMode(), 'simulated', 'SUPABASE_URL is 127.0.0.1 in these tests')
  Deno.env.set('PAYSTACK_SECRET_KEY', 'sk_test_unit')
  assertEquals(paymentMode(), 'paystack')
  Deno.env.delete('PAYSTACK_SECRET_KEY')
  Deno.env.delete('PAYSTACK_ALLOW_UNVERIFIED_DEV')
})

Deno.test('pay now validates the request, and says so when Paystack is not set up', async () => {
  const id = '00000000-0000-4000-8000-000000000000'
  const post = (body: unknown) => req(`/holds/${id}/payments`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const good = { clientId: 'browser-12345678', guest: { fullName: 'Ada L', email: 'ada@example.com', phone: '+356 2123 4567' } }
  for (const [body, error] of [
    [{ ...good, amount: 1 }, 'Unknown field: amount (allowed: clientId, guest, services, specialRequests)'],
    [{ ...good, clientId: undefined }, '"clientId" is required (the browser id that owns the hold)'],
    [{ ...good, services: [{ serviceId: id, quantity: 21 }] }, 'services[0].quantity must be a whole number from 1 to 20'],
  ] as [unknown, string][]) {
    const res = await post(body)
    assertEquals(res.status, 400, JSON.stringify(body))
    assertEquals(await res.json(), { error }, JSON.stringify(body))
  }
  Deno.env.delete('PAYSTACK_SECRET_KEY')
  Deno.env.delete('PAYSTACK_ALLOW_UNVERIFIED_DEV')
  const res = await post(good)
  assertEquals(res.status, 503)
  assertEquals(await res.json(), { error: 'Online payment is not set up on this server (PAYSTACK_SECRET_KEY is missing). Choose Pay at the property.' })
})

Deno.test('payment verify validates the reference and the outcome', async () => {
  const post = (ref: string, body: unknown) => req(`/payments/${ref}/verify`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  let res = await post('RV-1A2B3C4D', { clientId: 'browser-12345678' })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Payment references look like RVP- followed by 20 letters and digits' })
  res = await post('RVP-0123456789ABCDEF0123', { clientId: 'browser-12345678', outcome: 'paid' })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: '"outcome" must be success, failed or closed' })
  res = await post('RVP-0123456789ABCDEF0123', { clientId: 'browser-12345678', amount: 5 })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Unknown field: amount (allowed: clientId, outcome)' })
})

Deno.test('the Paystack webhook only accepts messages signed with the secret key', async () => {
  const { paystackSignature } = await import('./index.ts')
  const hook = (body: string, signature?: string) => req('/webhooks/paystack', {
    method: 'POST', headers: { 'content-type': 'application/json', ...(signature ? { 'x-paystack-signature': signature } : {}) }, body,
  })
  Deno.env.delete('PAYSTACK_SECRET_KEY')
  let res = await hook('{}', 'x')
  assertEquals(res.status, 503)
  assertEquals(await res.json(), { error: 'Webhooks need PAYSTACK_SECRET_KEY to check signatures' })

  Deno.env.set('PAYSTACK_SECRET_KEY', 'sk_test_webhook_unit')
  const event = JSON.stringify({ event: 'transfer.success', data: { reference: 'RVP-0123456789ABCDEF0123', amount: 100, currency: 'USD' } })
  res = await hook(event)
  assertEquals(res.status, 401, 'unsigned')
  assertEquals(await res.json(), { error: 'Invalid Paystack signature' })
  res = await hook(event, await paystackSignature('sk_test_some_other_key', event))
  assertEquals(res.status, 401, 'signed with another key')
  const tampered = event.replace('100', '1')
  res = await hook(tampered, await paystackSignature('sk_test_webhook_unit', event))
  assertEquals(res.status, 401, 'body changed after signing')
  res = await hook(event, await paystackSignature('sk_test_webhook_unit', event))
  assertEquals(res.status, 200, 'signed correctly')
  assertEquals(await res.json(), { received: true, handled: false })
  const foreign = JSON.stringify({ event: 'charge.success', data: { reference: 'T123456789', amount: 100, currency: 'NGN' } })
  res = await hook(foreign, (await paystackSignature('sk_test_webhook_unit', foreign)).toUpperCase())
  assertEquals(res.status, 200, 'a charge from another app on the same account is acknowledged, not handled')
  assertEquals(await res.json(), { received: true, handled: false })
  Deno.env.delete('PAYSTACK_SECRET_KEY')
})

Deno.test('emails: Resend with a key, logged without; templates name the booking and never put the email in the link', async () => {
  const { emailMode, renderEmail, emailFromHotel } = await import('./index.ts')
  assertEquals(emailFromHotel('LuxuryHQ', 'Roomsville <bookings@roomsville.com>'), '"LuxuryHQ" <bookings@roomsville.com>')
  assertEquals(emailFromHotel('Bad <name>\r\nBcc: x', 'bookings@roomsville.com'), '"Bad nameBcc: x" <bookings@roomsville.com>')
  assertEquals(emailFromHotel('', 'Roomsville <bookings@roomsville.com>'), 'Roomsville <bookings@roomsville.com>')
  Deno.env.delete('RESEND_API_KEY')
  assertEquals(emailMode(), 'log')
  Deno.env.set('RESEND_API_KEY', 're_test_unit')
  assertEquals(emailMode(), 'resend')
  Deno.env.delete('RESEND_API_KEY')

  const booking = {
    reference: 'RV-1A2B3C4D', references: ['RV-1A2B3C4D', 'RV-5E6F7A8B'], status: 'confirmed', payment_status: 'paid', payment_method: 'online',
    hotel: { name: 'Eko <Bay>', check_in_time: '14:00' }, room_type: { name: 'Business Room' }, check_in: '2027-02-10', check_out: '2027-02-12',
    rooms: 2, total: 555000, currency: 'NGN', guest: { name: '<script>x</script>' }, cancellation: { free_until: '2027-02-09T14:00:00Z' },
  }
  const ok = renderEmail('booking_confirmed', booking, {}, 'https://rooms.test')
  assertEquals(ok.subject, 'Booking confirmed and paid: RV-1A2B3C4D at Eko <Bay> (receipt)')
  if (!ok.text.includes('Receipt from Eko <Bay>') || !ok.text.includes('Total paid: ₦555,000.00 (card, online)')) throw new Error(`receipt: ${ok.text}`)
  const transfer = renderEmail('booking_confirmed', { ...booking, payment_method: 'bank_transfer', room_total: 500000, tax_total: 55000,
    services: [{ name: 'Breakfast', total: 0 }] }, {}, 'https://rooms.test')
  if (!transfer.text.includes('(bank transfer)') || !transfer.text.includes('Taxes: ₦55,000.00') || !transfer.text.includes('2 × Business Room, 2 nights: ₦500,000.00')) {
    throw new Error(`transfer receipt: ${transfer.text}`)
  }
  const unpaid = renderEmail('booking_confirmed', { ...booking, payment_status: 'unpaid', payment_method: 'pay_at_hotel' }, {}, 'https://rooms.test')
  assertEquals(unpaid.subject, 'Booking confirmed: RV-1A2B3C4D at Eko <Bay>')
  if (unpaid.text.includes('Receipt')) throw new Error('no receipt before money is taken')
  if (!ok.text.includes('https://rooms.test/booking/RV-1A2B3C4D') || ok.text.includes('@')) throw new Error(`link: ${ok.text}`)
  if (!ok.text.includes('₦555,000.00') || !ok.text.includes('RV-1A2B3C4D, RV-5E6F7A8B')) throw new Error(`amount/refs: ${ok.text}`)
  if (ok.html.includes('<script>') || !ok.html.includes('&lt;script&gt;')) throw new Error('html is escaped')
  const gone = renderEmail('booking_cancelled', booking, { cancelled_by: 'staff' })
  if (!gone.subject.startsWith('Booking cancelled: RV-1A2B3C4D') || !gone.text.includes('by the property')) throw new Error(gone.text)
  // Reserve now, pay at the property: received, not confirmed in time, and the hotel's own email.
  const waiting = { ...booking, status: 'pending', payment_status: 'unpaid', payment_method: 'pay_at_hotel', hotel: { ...booking.hotel, phone: '+234 1 000 0000' },
    guest: { name: 'Ann', phone: '0803 123 4567' }, confirm_by: new Date(Date.now() + 2 * 3_600_000).toISOString() }
  const got = renderEmail('booking_received', waiting, {}, 'https://rooms.test')
  if (!got.subject.startsWith('Room reserved: RV-1A2B3C4D') || !got.text.includes('will call you on 0803 123 4567') || !got.text.includes('within 2 hours')
    || !got.text.includes('+234 1 000 0000') || /confirmed/.test(got.subject)) throw new Error(got.text)
  const late = renderEmail('booking_cancelled', { ...waiting, status: 'cancelled' }, { cancelled_by: 'system', unconfirmed: true })
  if (!late.subject.startsWith('Booking not confirmed') || !late.text.includes('in time') || !late.text.includes('Nothing was charged')) throw new Error(late.text)
  const { renderCallGuestEmail } = await import('./index.ts')
  const desk = renderCallGuestEmail(waiting, 'https://app.rooms.test')
  if (!desk.text.includes('Call: 0803 123 4567') || !desk.text.includes('https://app.rooms.test/dashboard/bookings') || desk.text.includes('/manage#k=')) throw new Error(desk.text)
  const back = renderEmail('refund_processed', booking, { amount: 277500, currency: 'NGN', refund_reference: 'RVR-0123456789ABCDEF0123' })
  assertEquals(back.subject, 'Refund of ₦277,500.00 for RV-1A2B3C4D')
})

Deno.test('emails are branded: the hotel logo, name and colour with "Powered by Roomsville"; Roomsville own emails carry its name', async () => {
  const { renderEmail, renderTrialEmail, emailLayout } = await import('./index.ts')
  const booking = {
    reference: 'RV-1A2B3C4D', references: [], status: 'confirmed', payment_status: 'paid', payment_method: 'online',
    hotel: { name: 'Lotus "Ikeja"', slug: 'lotusikeja', check_in_time: '14:00' }, room_type: { name: 'Deluxe' }, check_in: '2027-02-10', check_out: '2027-02-12',
    rooms: 1, total: 90000, currency: 'NGN', guest: { name: 'Ada' },
  }
  const branded = renderEmail('booking_confirmed', booking, {}, 'https://lotusikeja.rooms.test', null,
    { logoUrl: 'https://cdn.rooms.test/logo.png', colour: '#0f766e' })
  if (!branded.html.includes('<img src="https://cdn.rooms.test/logo.png"') || !branded.html.includes('>Lotus &quot;Ikeja&quot;</span>')) throw new Error('logo and name in the header')
  if (!branded.html.includes('background:#0f766e') || !branded.html.includes('Powered by <a')) throw new Error('hotel colour and Powered by')
  if (!branded.html.includes('Receipt from Lotus &quot;Ikeja&quot;')) throw new Error('receipt box')
  if (!branded.text.endsWith('Lotus "Ikeja"\nPowered by Roomsville')) throw new Error(`text footer: ${branded.text}`)
  // No logo: the name is the header. A bad colour or a script address falls back safely.
  const plain = renderEmail('booking_cancelled', booking, {}, 'https://x.test', null, { logoUrl: 'javascript:alert(1)', colour: 'red;x' })
  if (plain.html.includes('<img') || plain.html.includes('javascript:') || !plain.html.includes('background:#2563eb')) throw new Error('fallbacks')
  if (!plain.html.includes('>Lotus &quot;Ikeja&quot;</span>')) throw new Error('name header')
  const trial = renderTrialEmail('trial_ending', { organization: 'Lotus', trial_ends_at: '2027-01-01T00:00:00Z' }, 'https://app.rooms.test')
  if (!trial.html.includes('>Roomsville</span>') || trial.html.includes('Powered by')) throw new Error('Roomsville emails')
  if (!emailLayout({ name: '<b>' }, [], null).includes('&lt;b&gt;')) throw new Error('names are escaped')
})

Deno.test('subscription billing: the lock rule, the receipt and input checks', async () => {
  const { subscriptionLocked, renderSubscriptionEmail } = await import('./index.ts')
  const now = Date.parse('2027-02-01T00:00:00Z')
  if (!subscriptionLocked('trial', '2027-01-31T00:00:00Z', null, 7, now)) throw new Error('an ended trial is locked')
  if (subscriptionLocked('active', null, '2027-01-28T00:00:00Z', 7, now)) throw new Error('paid time over, still in grace')
  if (!subscriptionLocked('active', null, '2027-01-20T00:00:00Z', 7, now)) throw new Error('grace over: locked')
  if (subscriptionLocked('active', null, null, 7, now)) throw new Error('no end date: never locked')
  const receipt = renderSubscriptionEmail('subscription_paid', { organization: 'Lotus', plan: 'starter', months: 3, amount: 75000,
    currency: 'NGN', reference: 'RVS-0123456789ABCDEF0123', paid_until: '2027-05-01T00:00:00Z' }, 'https://app.rooms.test')
  if (!receipt.subject.includes('Starter') || !receipt.text.includes('RVS-0123456789ABCDEF0123') || !receipt.text.includes('1 May 2027')) {
    throw new Error(`receipt: ${receipt.text}`)
  }
  if (!receipt.text.includes('https://app.rooms.test/dashboard/billing')) throw new Error('links to billing')
  const paused = renderSubscriptionEmail('subscription_locked', { organization: 'Lotus', plan: 'group' }, 'https://app.rooms.test')
  if (!paused.subject.includes('paused')) throw new Error('paused email')

  const post = (path: string, body: unknown) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  let res = await post('/admin/billing/not-a-uuid/payments', { plan: 'starter', months: 1 })
  assertEquals(res.status, 400)
  res = await post('/admin/billing/00000000-0000-4000-8000-000000000001/payments', { plan: 'enterprise', months: 1 })
  assertEquals(res.status, 400, 'enterprise is agreed by hand')
  res = await post('/admin/billing/00000000-0000-4000-8000-000000000001/payments', { plan: 'starter', months: 2 })
  assertEquals(res.status, 400, 'only 1, 3, 6 or 12 months')
  res = await post('/admin/billing/00000000-0000-4000-8000-000000000001/payments', { plan: 'starter', months: 1, amount: 1 })
  assertEquals(res.status, 400, 'the client never sends an amount')
  res = await post('/admin/billing/payments/RVP-0123/verify', {})
  assertEquals(res.status, 400)
  res = await post('/admin/billing/00000000-0000-4000-8000-000000000001/payments', { plan: 'starter', months: 1 })
  assertEquals(res.status, 401, 'signed-in staff only')
})

Deno.test('cancel, refund retry and the queue runner validate before any database call', async () => {
  const post = (path: string, body: unknown) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  let res = await post('/bookings/RV-123/cancel', { email: 'a@b.co' })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Booking references look like RV-1A2B3C4D' })
  res = await post('/bookings/RV-1A2B3C4D/cancel', {})
  assertEquals(res.status, 400, 'no email and not signed in')
  assertEquals(await res.json(), { error: 'Enter the email address the booking was made with' })
  res = await post('/bookings/RV-1A2B3C4D/cancel', { email: 'a@b.co', refund: 100 })
  assertEquals(res.status, 400, 'unknown fields are refused (a guest cannot choose their refund)')
  res = await post('/admin/refunds/RVR-1/retry', {})
  assertEquals(res.status, 400)
  res = await post('/admin/refunds/RVR-0123456789ABCDEF0123/retry', {})
  assertEquals(res.status, 401, 'staff only')
  res = await post('/admin/outbox/run', {})
  assertEquals(res.status, 401, 'main admin only')
  for (const body of [{}, { token: 'short' }, { token: 'a'.repeat(64), force: true }]) {
    res = await post('/jobs/run', body)
    assertEquals(res.status, 400, 'a scheduled run needs its one-time token, and nothing else')
    await res.body?.cancel()
  }
})

Deno.test('the webhook acknowledges refund events it cannot match', async () => {
  const { paystackSignature } = await import('./index.ts')
  Deno.env.set('PAYSTACK_SECRET_KEY', 'sk_test_webhook_unit')
  const event = JSON.stringify({ event: 'refund.processed', data: { status: 'processed', transaction_reference: 'RVP-0123456789ABCDEF0123' } })
  const res = await req('/webhooks/paystack', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-paystack-signature': await paystackSignature('sk_test_webhook_unit', event) }, body: event,
  })
  assertEquals(res.status, 200)
  assertEquals(await res.json(), { received: true, handled: false })
  Deno.env.delete('PAYSTACK_SECRET_KEY')
})

Deno.test('the guest area needs a signed-in guest and validates first', async () => {
  for (const [method, path] of [['GET', '/me/bookings'], ['GET', '/me/transactions'], ['GET', '/me/notifications'], ['GET', '/me/payment-methods'],
    ['DELETE', '/me/payment-methods/00000000-0000-4000-8000-000000000001'], ['GET', '/me/deletion'], ['DELETE', '/me']] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'DELETE' ? '{}' : undefined })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    assertEquals(await res.json(), { error: 'Sign in to continue' })
  }
  const res = await req('/me/payment-methods/not-a-uuid', { method: 'DELETE' })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Card id must be a UUID' })
})

Deno.test('the simulated card is a reusable test card with no real details', async () => {
  const { SIMULATED_CARD } = await import('./index.ts')
  assertEquals([SIMULATED_CARD.last4, SIMULATED_CARD.reusable, SIMULATED_CARD.channel], ['4081', true, 'card'])
  if (!/simulated/i.test(SIMULATED_CARD.authorization_code ?? '')) throw new Error('the simulated authorization code must say it is simulated')
})

Deno.test('reviews: guest and staff endpoints need a session and check ids first', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['GET', '/me/reviews'], ['POST', '/me/reviews'], ['PATCH', `/me/reviews/${id}`], ['DELETE', `/me/reviews/${id}`],
    ['GET', '/admin/reviews'], ['PATCH', `/admin/reviews/${id}`]] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  for (const path of ['/me/reviews/nope', '/admin/reviews/nope']) {
    const res = await req(path, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{}' })
    assertEquals(res.status, 400)
    assertEquals(await res.json(), { error: 'Review id must be a UUID' })
  }
})

Deno.test('reviews: rating is 1–5 whole stars, text is trimmed and capped', async () => {
  const { reviewFields } = await import('./index.ts')
  assertEquals(reviewFields({ rating: 4, title: '  Great  ', body: 'Clean rooms' }, false), { rating: 4, title: 'Great', body: 'Clean rooms' })
  assertEquals(reviewFields({ body: 'Only words' }, true), { body: 'Only words' })
  for (const [b, partial, msg] of [
    [{}, false, 'whole number of stars'], [{ rating: 4.5 }, false, 'whole number'], [{ rating: 6 }, false, 'from 1 to 5'],
    [{ rating: 3, title: 'x'.repeat(121) }, false, 'at most 120'], [{ body: 'y'.repeat(2001) }, true, 'at most 2000'],
    [{ title: 5 }, true, 'must be text'], [{}, true, 'at least one'],
  ] as const) {
    let message = ''
    try { reviewFields(b as Record<string, unknown>, partial) } catch (e) { message = (e as Error).message }
    if (!message.includes(msg)) throw new Error(`expected "${msg}" for ${JSON.stringify(b)}, got "${message}"`)
  }
})

Deno.test('notifications: every endpoint needs a session; ids are checked first', async () => {
  for (const [method, path] of [['GET', '/notifications'], ['POST', '/notifications/read'], ['DELETE', '/notifications/00000000-0000-4000-8000-000000000001'],
    ['GET', '/admin/notification-settings'], ['PUT', '/admin/notification-settings']] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' ? undefined : '{}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  const res = await req('/notifications/nope', { method: 'DELETE' })
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'Notification id must be a UUID' })
})

Deno.test('notifications: staff settings cover staff events only', async () => {
  const { NOTIFICATION_KINDS, STAFF_NOTIFICATION_KINDS } = await import('./index.ts')
  for (const k of STAFF_NOTIFICATION_KINDS) if (!(NOTIFICATION_KINDS as readonly string[]).includes(k)) throw new Error(`${k} is not a notification kind`)
  for (const k of ['review_published', 'review_hidden']) {
    if ((STAFF_NOTIFICATION_KINDS as readonly string[]).includes(k)) throw new Error(`${k} is for guests only`)
  }
})

Deno.test('admin operations: every endpoint needs a staff session; ids are checked first', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['POST', '/admin/bookings'], ['GET', `/admin/bookings/${id}`], ['POST', `/admin/bookings/${id}/payments`],
    ['POST', `/admin/hotels/${id}/room-types`], ['PATCH', `/admin/room-types/${id}`], ['POST', `/admin/room-types/${id}/rooms`],
    ['GET', `/admin/rooms/${id}/calendar`], ['POST', `/admin/rooms/${id}/blocks`], ['DELETE', `/admin/room-blocks/${id}`],
    ['PATCH', `/admin/guests/${id}`]] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  for (const [method, path, error] of [['GET', '/admin/bookings/nope', 'Booking id must be a UUID'],
    ['DELETE', '/admin/room-blocks/nope', 'Block id must be a UUID'],
    ['PATCH', '/admin/guests/contact:a@example.com', 'This guest booked without an account: their details live on each booking']] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'PATCH' ? '{}' : undefined })
    assertEquals(res.status, 400, `${method} ${path}`)
    assertEquals(await res.json(), { error })
  }
})

Deno.test('team, earnings and settings: every endpoint needs a staff session; ids and dates are checked first', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['GET', '/admin/staff'], ['POST', '/admin/staff'], ['PATCH', `/admin/staff/${id}`], ['DELETE', `/admin/staff/${id}`],
    ['POST', `/admin/staff/${id}/invite`], ['GET', '/admin/earnings'], ['GET', '/admin/transactions'], ['GET', '/admin/settings'],
    ['PATCH', '/admin/config']] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  for (const [method, path, error] of [['PATCH', '/admin/staff/nope', 'Staff id must be a UUID'],
    ['DELETE', '/admin/staff/nope', 'Staff id must be a UUID'],
    ['GET', '/admin/earnings?from=2027-02-01&to=2027-01-01', '"to" can\'t be before "from"'],
    ['GET', '/admin/earnings?from=2027-01-01&to=2028-06-01', 'Ask for at most a year at a time'],
    ['GET', '/admin/transactions?from=yesterday', '"from" must be a date like 2027-01-31'],
    ['GET', '/admin/transactions?hotelId=nope', '"hotelId" must be a UUID']] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'PATCH' ? '{}' : undefined })
    assertEquals(res.status, 400, `${method} ${path}`)
    assertEquals(await res.json(), { error })
  }
})

Deno.test('brand and content: admin endpoints need a session; addresses, ids and the contact form are checked first', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['GET', '/admin/site'], ['PATCH', '/admin/site'], ['POST', '/admin/site/logos/light'],
    ['DELETE', '/admin/site/logos/dark'], ['POST', '/admin/assets?folder=pages'], ['GET', '/admin/pages'], ['POST', '/admin/pages'],
    ['GET', `/admin/pages/${id}`], ['PATCH', `/admin/pages/${id}`], ['DELETE', `/admin/pages/${id}`], ['GET', '/admin/blog'],
    ['POST', '/admin/blog/posts'], ['PATCH', `/admin/blog/posts/${id}`], ['DELETE', `/admin/blog/posts/${id}`],
    ['POST', '/admin/blog/categories'], ['DELETE', `/admin/blog/categories/${id}`], ['GET', '/admin/enquiries'],
    ['PATCH', `/admin/enquiries/${id}`]] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  for (const [method, path, error] of [['GET', '/pages/About_Us', '"slug" must be lower-case words joined by hyphens, like gift-cards'],
    ['GET', '/blog/x..y', '"slug" must be lower-case words joined by hyphens, like gift-cards'],
    ['POST', '/admin/site/logos/sepia', 'The logo mode is light or dark'],
    ['GET', '/admin/pages/nope', 'Page id must be a UUID'],
    ['DELETE', '/admin/blog/posts/nope', 'Post id must be a UUID'],
    ['PATCH', '/admin/enquiries/nope', 'Message id must be a UUID']] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: method === 'GET' || method === 'DELETE' ? undefined : '{}' })
    assertEquals(res.status, 400, `${method} ${path}`)
    assertEquals(await res.json(), { error })
  }
  const send = (body: Record<string, unknown>) => req('/enquiries', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  const good = { name: 'Ola Bello', email: 'ola@example.com', message: 'Do you have family rooms in March?' }
  // A bot that fills the hidden field is told "received" and nothing reaches the database (there is none here).
  let res = await send({ ...good, website: 'http://spam.example' })
  assertEquals(res.status, 201)
  assertEquals(await res.json(), { received: true })
  for (const [body, error] of [[{ ...good, name: ' ' }, 'Add your name'],
    [{ ...good, email: 'nope' }, 'Add an email address we can reply to'],
    [{ ...good, message: 'hi' }, 'Write a message of at least 10 characters'],
    [{ ...good, topic: 'spam' }, '"topic" must be one of: booking, hotel, partnership, press, other'],
    [{ ...good, bookingReference: 'RV-1' }, 'A booking reference looks like RV-1A2B3C4D'],
    [{ ...good, hotelId: 'eko' }, '"hotelId" must be a hotel id'],
    [{ ...good, clientId: 'x' }, '"clientId" must be 8–64 letters, digits, - or _']] as const) {
    res = await send(body)
    assertEquals(res.status, 400, JSON.stringify(body))
    assertEquals(await res.json(), { error })
  }
  res = await send({ ...good, cc: 'someone@example.com' })
  assertEquals(res.status, 400)
  await res.body?.cancel()
})

Deno.test('owner signup: the details are checked before anything is created', async () => {
  const good = { email: 'ada@sunrise.test', password: 'a-long-password', fullName: 'Ada', propertyName: 'Sunrise', slug: 'sunrise-lekki', city: 'Lagos', country: 'Nigeria' }
  const send = (body: Record<string, unknown>) => req('/signup/owner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  for (const [body, error] of [
    [{ ...good, email: 'not-an-email' }, '"email" must be an email address'],
    [{ ...good, password: 'short' }, 'The password must be 8 to 72 characters'],
    [{ ...good, password: 'x'.repeat(73) }, 'The password must be 8 to 72 characters'],
    [{ ...good, currency: 'naira' }, null],
    [{ ...good, currency: '12$' }, '"currency" must be a 3-letter code like USD'],
    [{ ...good, slug: 'x'.repeat(64) }, null],
    [{ ...good, city: undefined }, null],
    [{ ...good, role: 'main_admin' }, null],
  ] as const) {
    const res = await send(body)
    assertEquals(res.status, 400, JSON.stringify(body))
    const j = await res.json()
    if (error) assertEquals(j, { error })
    else assertEquals(typeof j.error, 'string')
  }
  const res = await req(`/signup/slug/${'a'.repeat(101)}`)
  assertEquals(res.status, 400)
  assertEquals(await res.json(), { error: 'That address is too long' })
})

Deno.test('setup wizard: endpoints need a staff session; the hotel id is checked first', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['PATCH', `/admin/hotels/${id}/setup`], ['POST', `/admin/hotels/${id}/setup/submit`]] as const) {
    const res = await req(path, { method, headers: { 'content-type': 'application/json' }, body: '{"step":2}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
})

Deno.test('super-admin panel: the platform endpoints need a staff session', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  // POST /admin/properties (Stage 18.9) too: adding a property needs a staff session before anything is read.
  for (const [method, path] of [['GET', '/admin/platform'], ['POST', `/admin/properties/${id}/status`], ['POST', '/admin/properties'], ['POST', `/admin/organizations/${id}/subscription`]] as const) {
    const res = await req(path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: '{"status":"active"}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
})

Deno.test('hotel previews: managing them needs a staff session; a link needs its whole code', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['GET', '/admin/previews'], ['POST', '/admin/previews'], ['DELETE', `/admin/previews/${id}`]] as const) {
    const res = await req(path, method === 'POST' ? { method, headers: { 'content-type': 'application/json' }, body: '{"name":"A","area":"B","slug":"abc"}' } : { method })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  for (const body of ['{}', '{"code":"abc"}', '{"code":5}', '{"code":"0123456789abcdef","x":1}']) {
    const res = await req('/previews/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    assertEquals(res.status, 400, body)
    await res.body?.cancel()
  }
})

Deno.test('register a hotel: every step needs a staff session; a private link needs its whole code', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const json = { 'content-type': 'application/json' }
  for (const [method, path] of [['GET', '/admin/registrations'], ['POST', '/admin/registrations'], ['POST', `/admin/registrations/${id}/link`],
    ['POST', `/admin/registrations/${id}/owner`], ['DELETE', `/admin/registrations/${id}`]] as const) {
    const res = await req(path, method === 'POST' ? { method, headers: json, body: '{"email":"a@b.test"}' } : { method })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
  for (const body of ['{}', '{"code":"abc"}', '{"code":5}', '{"code":"0123456789abcdef","x":1}']) {
    const res = await req('/private-site/open', { method: 'POST', headers: json, body })
    assertEquals(res.status, 400, body)
    await res.body?.cancel()
  }
})

Deno.test('demo calls: the endpoints need a staff session', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  for (const [method, path] of [['GET', '/admin/demo-requests'], ['POST', '/admin/demo-requests'], ['POST', `/admin/demo-requests/${id}/cancel`], ['POST', `/admin/demo-requests/${id}/status`], ['POST', `/admin/hotels/${id}/samples`]] as const) {
    const res = await req(path, method === 'GET' ? {} : { method, headers: { 'content-type': 'application/json' }, body: '{"action":"cancel"}' })
    assertEquals(res.status, 401, `${method} ${path} needs a session`)
    await res.body?.cancel()
  }
})

Deno.test('demo calls: the confirmation email says when and how, and links to the dashboard', async () => {
  const assert = (ok: boolean, msg: string) => { if (!ok) throw new Error(msg) }
  const { renderDemoEmail } = await import('./index.ts')
  const base = { organization: 'Sunrise Hotels', name: 'Ada', phone: '+234 803 000 0000', scheduled_at: '2027-01-12T13:00:00Z', message: 'Bring your rates' }
  const link = renderDemoEmail('demo_confirmed', { ...base, meeting_link: 'https://meet.example.com/abc' }, 'https://app.rooms.test')
  assert(link.subject.includes('12 Jan 2027'), link.subject)
  assert(link.text.includes('https://meet.example.com/abc') && link.text.includes('Bring your rates'), link.text)
  assert(link.text.includes('https://app.rooms.test/dashboard/demo'), link.text)
  const phone = renderDemoEmail('demo_confirmed', { ...base, meeting_link: null })
  assert(phone.text.includes("We'll call you on +234 803 000 0000"), phone.text)
  const unsafe = renderDemoEmail('demo_confirmed', { ...base, meeting_link: 'javascript:alert(1)' })
  assert(!unsafe.text.includes('javascript:') && !unsafe.html.includes('javascript:'), 'only https links are shown')
  const gone = renderDemoEmail('demo_cancelled', { ...base, message: '<b>Sorry</b>' })
  assert(gone.subject.includes('cancelled') && gone.html.includes('&lt;b&gt;Sorry'), gone.html)
})

Deno.test('site routing: own origins are the root domain and its one-level subdomains, on the right scheme', async () => {
  const { ownOrigin } = await import('./index.ts')
  assertEquals(ownOrigin('https://roomsville.com', 'roomsville.com'), true)
  assertEquals(ownOrigin('https://sunrise-lekki.roomsville.com', 'roomsville.com'), true)
  assertEquals(ownOrigin('https://app.roomsville.com', 'roomsville.com'), true)
  assertEquals(ownOrigin('http://sunrise.roomsville.com', 'roomsville.com'), false, 'http on a real domain')
  assertEquals(ownOrigin('https://a.b.roomsville.com', 'roomsville.com'), false, 'nested subdomain')
  assertEquals(ownOrigin('https://evilroomsville.com', 'roomsville.com'), false, 'look-alike domain')
  assertEquals(ownOrigin('https://roomsville.com.evil.io', 'roomsville.com'), false, 'suffix trick')
  assertEquals(ownOrigin('http://sunrise.localhost:5173', 'localhost:5173'), true, 'local subdomain over http')
  assertEquals(ownOrigin('http://sunrise.localhost:5174', 'localhost:5173'), false, 'other port')
  assertEquals(ownOrigin('https://roomsville.com', null), false, 'single-tenant: no root, no extra origins')
})

Deno.test('site routing: GET /site/:slug turns away malformed addresses without asking the database', async () => {
  for (const slug of ['Not_A_Slug', 'a'.repeat(64), '-bad-']) {
    const res = await req(`/site/${slug}`)
    assertEquals(res.status, 404, slug)
    assertEquals((await res.json()).error, 'No property uses this address')
  }
})

Deno.test('manage links: emails open the booking from a fragment token; malformed tokens never reach the database', async () => {
  const { renderEmail, redactManageToken, maskEmail } = await import('./index.ts')
  const booking = {
    reference: 'RV-1A2B3C4D', references: ['RV-1A2B3C4D'], status: 'confirmed', payment_status: 'unpaid', payment_method: 'pay_at_hotel',
    hotel: { name: 'Eko Bay', slug: 'eko-bay-suites', check_in_time: '14:00' }, room_type: { name: 'Business Room' }, check_in: '2027-02-10',
    check_out: '2027-02-12', rooms: 1, total: 1000, currency: 'NGN', guest: { name: 'Ada' },
  }
  const token = 'ab'.repeat(32)
  const mail = renderEmail('booking_confirmed', booking, {}, 'https://eko-bay-suites.rooms.test', token)
  if (!mail.text.includes(`https://eko-bay-suites.rooms.test/manage#k=${token}`)) throw new Error(mail.text)
  if (!mail.text.includes('View or cancel your booking') || mail.text.includes('@') || mail.text.includes('asked for this email')) throw new Error(mail.text)
  assertEquals(maskEmail('ada.lovelace@example.com'), 'a***@example.com')
  const logged = redactManageToken(mail.text)
  if (logged.includes(token) || !logged.includes('/manage#k=[hidden]') || !logged.includes('RV-1A2B3C4D')) throw new Error(logged)
  const bad = renderEmail('booking_confirmed', booking, {}, 'https://x.test', 'not-a-token')
  if (!bad.text.includes('https://x.test/booking/RV-1A2B3C4D')) throw new Error('a malformed token falls back to the lookup link')
  const post = (path: string, body: unknown) => req(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  for (const [path, body] of [['/bookings/manage', { token: 'short' }], ['/bookings/manage/cancel', {}], ['/bookings/manage', { token, email: 'a@b.co' }]] as const) {
    const res = await post(path, body)
    assertEquals(res.status, 400, `${path} ${JSON.stringify(body)}`)
    // The manage routes answer (not /bookings/:reference/cancel, which would say "Booking references look like…").
    const err = (await res.json()).error as string
    if (!/link|Unknown field|not allowed/i.test(err)) throw new Error(`${path}: ${err}`)
  }
})

Deno.test('hotel website: editing needs a staff session, and photos must be links or this hotel\'s uploads', async () => {
  const id = '11111111-1111-4111-8111-111111111111'
  let res = await req(`/admin/hotels/${id}/site-content`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ content: {} }) })
  assertEquals(res.status, 401)
  res = await req(`/admin/hotels/${id}/site-images`, { method: 'POST' })
  assertEquals(res.status, 401)
  res = await req(`/admin/hotels/${id}/site-content`)
  assertEquals(res.status, 401)
})

Deno.test('hotel brand colours: readable colours only, and the dark one falls back to the light one when it reads well', async () => {
  const { hotelColourProblem, hotelColours } = await import('./index.ts')
  assertEquals(hotelColourProblem('#1d4ed8'), null)
  assertEquals(hotelColourProblem('#1D4ED8') !== null, true, 'upper case is refused (the server lower-cases first)')
  assertEquals(hotelColourProblem('#fde047') !== null, true, 'too light for white button text')
  assertEquals(hotelColourProblem('red') !== null, true)
  assertEquals(hotelColourProblem('#0f172a') === null && hotelColourProblem('#0f172a', true) !== null, true, 'navy: fine in light mode only')
  // Navy in light mode; dark mode keeps Roomsville's colour (null) unless a dark one is chosen.
  assertEquals(hotelColours({ brand_color: '#0f172a' }), { brand_color: '#0f172a', brand_color_dark: null })
  assertEquals(hotelColours({ brand_color: '#2563eb' }), { brand_color: '#2563eb', brand_color_dark: '#2563eb' })
  assertEquals(hotelColours({ brand_color: '#0f172a', brand_color_dark: '#3b82f6' }), { brand_color: '#0f172a', brand_color_dark: '#3b82f6' })
  assertEquals(hotelColours({ brand_color: '#fde047' }), { brand_color: null, brand_color_dark: null }, 'a stored bad colour is ignored')
})

// --- Calendar sync (iCal) ---
const { calendarSiteName, calendarUrl, parseCalendar, renderCalendar } = await import('./index.ts')
const ics = (...events: string[]) => ['BEGIN:VCALENDAR', 'VERSION:2.0', ...events.flatMap((e) => ['BEGIN:VEVENT', ...e.split('|'), 'END:VEVENT']), 'END:VCALENDAR'].join('\r\n')
const dates = (...events: string[]) => parseCalendar(ics(...events), '2027-01-10').map((e) => `${e.starts_on}/${e.ends_on}/${e.kind}`)
const refused = (fn: () => unknown, like: RegExp) => {
  try { fn() } catch (e) {
    if (e instanceof Error && like.test(e.message)) return
    throw e
  }
  throw new Error(`expected an error like ${like}`)
}

Deno.test('calendar sync: reads what Airbnb, Booking.com and others send', () => {
  assertEquals(dates('DTSTART;VALUE=DATE:20270201|DTEND;VALUE=DATE:20270204|SUMMARY:Reserved|DESCRIPTION:Reservation URL: https://x\r\n .y/z'), ['2027-02-01/2027-02-04/reserved'])
  assertEquals(dates('DTSTART;VALUE=DATE:20270201|DTEND;VALUE=DATE:20270204|SUMMARY:Airbnb (Not available)'), ['2027-02-01/2027-02-04/closed'])
  assertEquals(dates('DTSTART;VALUE=DATE:20270201|DTEND;VALUE=DATE:20270204|SUMMARY:CLOSED - Not available'), ['2027-02-01/2027-02-04/closed'])
  assertEquals(dates('DTSTART;TZID="Africa/Lagos:x":20270201T140000|DTEND;TZID=Africa/Lagos:20270203T110000'), ['2027-02-01/2027-02-03/reserved'], 'check-in and check-out times')
  assertEquals(dates('DTSTART:20270131T230000Z|DTEND:20270202T230000Z'), ['2027-01-31/2027-02-03/reserved'], 'midnight in Lagos: never a night short')
  assertEquals(dates('DTSTART;VALUE=DATE:20270201', 'DTSTART;VALUE=DATE:20270301|DURATION:P1W'), ['2027-02-01/2027-02-02/reserved', '2027-03-01/2027-03-08/reserved'])
  assertEquals(dates('DTSTART;VALUE=DATE:20270101|DTEND;VALUE=DATE:20270110', 'DTSTART;VALUE=DATE:20270101|DTEND;VALUE=DATE:20270111'), ['2027-01-01/2027-01-11/reserved'], 'past stays are dropped')
  assertEquals(dates('DTSTART;VALUE=DATE:20270201|STATUS:CANCELLED', 'DTSTART;VALUE=DATE:20270201|TRANSP:TRANSPARENT'), [], 'cancelled and free events')
  assertEquals(dates('DTSTART;VALUE=DATE:20270201|BEGIN:VALARM|DURATION:P9D|STATUS:CANCELLED|END:VALARM|SUMMARY:Reserved'), ['2027-02-01/2027-02-02/reserved'], 'an alarm is not the event')
  assertEquals(parseCalendar(ics(), '2027-01-10'), [], 'an empty calendar')
})

Deno.test('calendar sync: a broken file is an error, never "no bookings"', () => {
  refused(() => parseCalendar('<!doctype html><html></html>'), /isn't a calendar/)
  refused(() => parseCalendar(''), /isn't a calendar/)
  refused(() => parseCalendar(ics('DTSTART;VALUE=DATE:20270201').slice(0, -20)), /incomplete/)
  refused(() => dates('DTSTART;VALUE=DATE:20270231'), /no sense/)
  refused(() => dates('DTSTART;VALUE=DATE:20270201|RRULE:FREQ=WEEKLY'), /repeating/)
  refused(() => dates('SUMMARY:Reserved'), /start date/)
})

Deno.test('calendar sync: only public https addresses are read', () => {
  assertEquals(calendarUrl(' webcal://www.airbnb.com/calendar/ical/1.ics?s=a#x ').href, 'https://www.airbnb.com/calendar/ical/1.ics?s=a')
  for (const bad of ['http://airbnb.com/1.ics', 'https://127.0.0.1/a', 'https://2130706433/a', 'https://[::1]/a', 'https://169.254.169.254/latest', 'https://localhost/a',
    'https://kong/a', 'https://db.internal/a', 'https://a.com:8443/a', 'https://u:p@a.com/a', 'file:///etc/passwd', 'airbnb',
    'https://abc.supabase.co/functions/v1/server/calendar/x.ics']) refused(() => calendarUrl(bad), /./)
  assertEquals(['www.airbnb.com.ng', 'admin.booking.com', 'www.notbooking.com'].map(calendarSiteName), ['Airbnb', 'Booking.com', 'notbooking.com'])
})

Deno.test('calendar sync: our own calendar is valid iCal, has dates only and reads back', () => {
  const text = renderCalendar({ hotel: 'Hôtel, “Ẹ̀kó” Lagos; a very long name that needs folding over lines', room: '101', events: [
    { id: 'a1', kind: 'reserved', starts_on: '2027-02-01', ends_on: '2027-02-04' }, { id: 'b2', kind: 'closed', starts_on: '2027-03-01', ends_on: '2027-03-02' }] },
  new Date('2027-01-10T08:00:00.123Z'))
  if (!text.includes('DTSTAMP:20270110T080000Z\r\n')) throw new Error(text)
  for (const l of text.split('\r\n')) if (new TextEncoder().encode(l).length > 75) throw new Error(`line too long: ${l}`)
  assertEquals(parseCalendar(text, '2027-01-10'), [{ starts_on: '2027-02-01', ends_on: '2027-02-04', kind: 'reserved' }, { starts_on: '2027-03-01', ends_on: '2027-03-02', kind: 'closed' }])
})

Deno.test('calendar sync: endpoints need staff, and a made-up link is a 404', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  assertEquals((await req(`/admin/rooms/${id}/calendar-sync`)).status, 401)
  assertEquals((await req(`/admin/rooms/${id}/calendar-feeds`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).status, 401)
  assertEquals((await req('/calendar/nope.ics')).status, 404)
})

Deno.test('own domains: only a plain https origin is looked up', async () => {
  const { originDomain } = await import('./index.ts')
  assertEquals(originDomain('https://www.lekkistays.com'), 'www.lekkistays.com')
  assertEquals(originDomain('http://lekkistays.com'), null, 'http')
  assertEquals(originDomain('https://lekkistays.com:8443'), null, 'a port')
  assertEquals(originDomain('https://lekkistays.com/x'), null, 'a path')
  assertEquals(originDomain('null'), null)
})

Deno.test('property types and plans are checked before anything is asked of Postgres', async () => {
  const signup = await app.request('/server/signup/owner', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({
    email: 'a@b.test', password: 'long-enough-1', fullName: 'A', propertyName: 'B', slug: 'b-stays', city: 'Lagos', country: 'Nigeria', propertyType: 'castle' }) })
  assertEquals(signup.status, 400)
  const list = await app.request('/server/hotels?type=castle')
  assertEquals(list.status, 400)
  const domain = await app.request('/server/site-by-domain/' + encodeURIComponent('bad domain'))
  assertEquals(domain.status, 404)
})
