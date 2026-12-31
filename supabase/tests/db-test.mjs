// Checks the schema, seed and RLS rules.
//
//   npm run db:test                       in-memory Postgres (PGlite) with a minimal stand-in
//                                         for Supabase's auth schema and roles. No Docker.
//   npm run db:test -- --url <postgres>   against a real database that `supabase db reset`
//                                         already migrated and seeded, e.g. the local stack:
//                                         postgresql://postgres:postgres@127.0.0.1:54322/postgres
//   add --policies                        to also write supabase/POLICIES.md
//
// Everything after setup runs inside one transaction that is rolled back at the end,
// so a real database is left exactly as it was.

import { readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const root = new URL('..', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1')
const urlArg = process.argv.indexOf('--url')
const url = urlArg > -1 ? process.argv[urlArg + 1] : undefined
const seed = readFileSync(join(root, 'seed.sql'), 'utf8')

/** Same tiny interface over PGlite and node-postgres: exec(sql), query(sql, params) → { rows, affected }. */
async function connect() {
  if (url) {
    const { default: pg } = await import('pg')
    const client = new pg.Client({ connectionString: url })
    await client.connect()
    console.log(`• real database: ${new URL(url).host}`)
    return {
      exec: (sql) => client.query(sql),
      query: async (sql, params) => { const r = await client.query(sql, params); return { rows: r.rows, affected: r.rowCount ?? 0 } },
      close: () => client.end(),
    }
  }
  const { PGlite } = await import('@electric-sql/pglite')
  const { btree_gist } = await import('@electric-sql/pglite/contrib/btree_gist')
  const lite = await PGlite.create({ extensions: { btree_gist } })
  console.log('• in-memory PGlite with a Supabase stand-in')
  await lite.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    create schema auth;
    create schema extensions;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}', raw_app_meta_data jsonb default '{}',
      invited_at timestamptz, last_sign_in_at timestamptz);
    create schema storage;
    create table storage.buckets (id text primary key, name text not null, public boolean default false,
      file_size_limit bigint, allowed_mime_types text[]);
    create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text references storage.buckets (id),
      name text not null, owner uuid, created_at timestamptz default now(), unique (bucket_id, name));
    alter table storage.objects enable row level security;
    grant usage on schema storage to anon, authenticated, service_role;
    grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
    grant select on storage.buckets to anon, authenticated, service_role;
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth, extensions, public to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    -- Supabase hands new public tables to these roles by default; the migration must revoke that.
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    -- … and new public functions too (revoking from PUBLIC does not undo it).
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `)
  for (const f of readdirSync(join(root, 'migrations')).filter((f) => f.endsWith('.sql')).sort()) {
    await lite.exec(readFileSync(join(root, 'migrations', f), 'utf8'))
    console.log(`✓ migration ${f}`)
  }
  await lite.exec(seed)
  return {
    exec: (sql) => lite.exec(sql),
    query: async (sql, params) => { const r = await lite.query(sql, params); return { rows: r.rows, affected: r.affectedRows ?? 0 } },
    close: () => lite.close(),
  }
}

const db = await connect()
await db.exec('begin')

const counts = async () => (await db.query(`select (select count(*) from hotels)::int h, (select count(*) from room_types)::int t,
  (select count(*) from rooms)::int r, (select count(*) from bookings)::int b, (select count(*) from services)::int s`)).rows[0]
const first = await counts()
await db.exec(seed) // must be a no-op: hotels already exist
const second = await counts()
console.log(`✓ seed: ${first.h} hotels, ${first.t} room types, ${first.r} rooms, ${first.s} services, ${first.b} bookings`)

// --- Test helpers ---------------------------------------------------------------
let passed = 0
const failures = []
function check(name, ok, detail = '') {
  if (ok) passed++
  else failures.push(`${name}${detail ? ` — ${detail}` : ''}`)
  console.log(`${ok ? '✓' : '✗'} ${name}${!ok && detail ? ` — ${detail}` : ''}`)
}

/** Run fn as a given role/user inside a savepoint that is always rolled back. */
async function as(role, uid, fn) {
  await db.exec('savepoint as_user')
  try {
    await db.exec(`set local role ${role}`)
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? ''])
    return await fn(db)
  } finally {
    await db.exec('rollback to savepoint as_user')
  }
}
/** Like `as`, but returns the error (code + message) instead of throwing. */
async function attempt(role, uid, sql, params = []) {
  try {
    const res = await as(role, uid, (tx) => tx.query(sql, params))
    return { ok: true, rows: res.rows, affected: res.affected }
  } catch (e) {
    return { ok: false, code: e.code, message: e.message }
  }
}
const one = async (sql, params) => (await db.query(sql, params)).rows[0]

check('seed is a no-op when hotels exist', JSON.stringify(first) === JSON.stringify(second), JSON.stringify(second))
check('seed has 9 hotels', first.h === 9)

// --- Users (created the way the /seed endpoint will: auth.users + profile rows) ----
const U = {
  main: '00000000-0000-4000-8000-000000000001',
  ekoAdmin: '00000000-0000-4000-8000-000000000002',
  alice: '00000000-0000-4000-8000-000000000003',
  bob: '00000000-0000-4000-8000-000000000004',
}
await db.exec(`
  insert into auth.users (id, email, raw_app_meta_data) values
    ('${U.main}', 'admin@example.com', '{"staff": true}'), ('${U.ekoAdmin}', 'eko.admin@example.com', '{"staff": true}'),
    ('${U.alice}', 'alice@example.com', '{}'), ('${U.bob}', 'bob@example.com', '{}');
  insert into admins (id, email, full_name, role) values
    ('${U.main}', 'admin@example.com', 'Main Admin', 'main_admin'),
    ('${U.ekoAdmin}', 'eko.admin@example.com', 'Eko Admin', 'hotel_admin');
  -- Since 18.3 hotel staff belong to an organization: the Eko admin is a manager limited to Eko Bay Suites.
  insert into memberships (user_id, organization_id, role, all_properties)
    select '${U.ekoAdmin}', organization_id, 'manager', false from hotels where slug = 'eko-bay-suites';
  insert into membership_hotels (user_id, organization_id, hotel_id)
    select '${U.ekoAdmin}', organization_id, id from hotels where slug = 'eko-bay-suites';
  -- The sign-up trigger already created these profiles; give them proper names.
  update users set full_name = 'Alice Guest' where id = '${U.alice}';
  update users set full_name = 'Bob Guest' where id = '${U.bob}';
`)

// --- sign-up trigger (Stage 4) -------------------------------------------------------
check('sign-up trigger creates a profile for each customer', (await one(`select count(*)::int n from users where id in ('${U.alice}', '${U.bob}')`)).n === 2)
check('sign-up trigger skips staff accounts', (await one(`select count(*)::int n from users where id in ('${U.main}', '${U.ekoAdmin}')`)).n === 0)
const carol = '00000000-0000-4000-8000-000000000005'
await db.exec('savepoint signup')
await db.exec(`insert into auth.users (id, email, raw_user_meta_data) values ('${carol}', 'carol@example.com',
  '{"full_name": "Carol Lee", "phone": "+234 802 111 2233", "address_line": "4 Marina", "city": "Lagos", "state": "Lagos", "postal_code": "101001", "country": "Nigeria"}')`)
const carolRow = await one(`select full_name, phone, address_line, city, country from users where id = '${carol}'`)
check('registration metadata (name, phone, address) lands in the users row',
  carolRow?.full_name === 'Carol Lee' && carolRow.phone === '+234 802 111 2233' && carolRow.address_line === '4 Marina' && carolRow.country === 'Nigeria', JSON.stringify(carolRow))
await db.exec('rollback to savepoint signup')
await db.exec(`insert into auth.users (id, email, raw_user_meta_data) values ('${carol}', 'carol@example.com', '{"phone": "12-34"}')`)
const carolShort = await one(`select full_name, phone from users where id = '${carol}'`)
check('a too-short phone in metadata does not block sign-up (stored as null)', carolShort?.phone === null && carolShort.full_name === 'carol', JSON.stringify(carolShort))
await db.exec('rollback to savepoint signup')
let t = await attempt('authenticated', U.alice, `update users set phone = '123' where id = '${U.alice}'`)
check('profile phone needs at least 7 digits', !t.ok && t.code === '23514', t.code)
t = await attempt('authenticated', U.alice, `update users set phone = '+1 (415) 555-0100', address_line = '1 Market St' where id = '${U.alice}'`)
check('guest can update own phone and address', t.ok && t.affected === 1, t.message)
t = await attempt('authenticated', U.alice, `select app.handle_new_auth_user()`)
check('clients cannot call the sign-up trigger function', !t.ok, t.message)
const eko = await one(`select id from hotels where slug = 'eko-bay-suites'`)
const valletta = await one(`select id from hotels where slug = 'harbour-house-valletta'`)
const marrakech = await one(`select id from hotels where slug = 'medina-riad-marrakech'`)
const ekoRoom = await one(`select id, hotel_id from rooms where hotel_id = $1 and room_number = '202'`, [eko.id])
const ekoBooking = await one(`select id from bookings where hotel_id = $1 limit 1`, [eko.id])
const vallettaBooking = await one(`select id from bookings where hotel_id = $1 limit 1`, [valletta.id])

// --- anon ---------------------------------------------------------------------------
let r = await attempt('anon', null, `select slug from hotels`)
check('anon sees the 8 active hotels only', r.ok && r.rows.length === 8 && !r.rows.some((x) => x.slug === 'medina-riad-marrakech'), JSON.stringify(r))
r = await attempt('anon', null, `select id from room_types where hotel_id = $1`, [marrakech.id])
check('anon cannot see room types of an inactive hotel', r.ok && r.rows.length === 0)
r = await attempt('anon', null, `select name, rating, review_count, min_price, max_price from hotels_full order by name`)
check('anon can read hotels_full with price ranges', r.ok && r.rows.length === 8 && r.rows.every((x) => Number(x.min_price) > 0), r.message)
r = await attempt('anon', null, `select * from bookings`)
check('anon cannot read bookings (no grant)', !r.ok && r.code === '42501', r.code)
r = await attempt('anon', null, `select * from room_blocks`)
check('anon cannot read room blocks', !r.ok && r.code === '42501', r.code)
r = await attempt('anon', null, `insert into hotels (slug, name, city, country) values ('x', 'X', 'Y', 'Z')`)
check('anon cannot create hotels', !r.ok && r.code === '42501', r.code)
r = await attempt('anon', null, `select * from users`)
check('anon cannot read users', !r.ok && r.code === '42501', r.code)

// --- guests ---------------------------------------------------------------------------
const newBooking = (uid, extra = '') => `insert into bookings (hotel_id, room_id, user_id, guest_name, guest_email, check_in, check_out, status_id)
  values ('${ekoRoom.hotel_id}', '${ekoRoom.id}', '${uid}', 'Alice Guest', 'alice@example.com', current_date + 30, current_date + 33, ${extra || 1}) returning reference`
r = await attempt('authenticated', U.alice, newBooking(U.alice))
check('guest cannot write a pending booking directly, only through checkout (42501)', !r.ok && r.code === '42501', r.code ?? 'inserted')
r = await attempt('authenticated', U.alice, newBooking(U.alice, '2'))
check('guest cannot create a confirmed booking directly', !r.ok && r.code === '42501', r.code)
r = await attempt('authenticated', U.alice, newBooking(U.bob))
check('guest cannot book on behalf of another user', !r.ok && r.code === '42501', r.code)
r = await attempt('authenticated', U.alice, `select count(*)::int n from bookings`)
check('guest sees no bookings that are not theirs', r.ok && r.rows[0].n === 0)
r = await attempt('authenticated', U.alice, `update bookings set status_id = 2 where id = '${ekoBooking.id}'`)
check('guest cannot update bookings', r.ok && r.affected === 0)
r = await attempt('authenticated', U.alice, `update users set phone = '+1 555 0100' where id = '${U.alice}'`)
check('guest can update own phone', r.ok && r.affected === 1)
r = await attempt('authenticated', U.alice, `update users set tier = 'superstar' where id = '${U.alice}'`)
check('guest cannot upgrade own tier', !r.ok && r.code === '42501', r.code)
r = await attempt('authenticated', U.alice, `update users set full_name = 'Hacked' where id = '${U.bob}'`)
check("guest cannot edit another guest's profile", r.ok && r.affected === 0)
r = await attempt('authenticated', U.alice, `select id from room_blocks`)
check('guest sees no room blocks', r.ok && r.rows.length === 0)

// Overlapping active bookings on one room are rejected by the exclusion constraint.
r = await attempt('service_role', null, `
  insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, status_id)
  select hotel_id, room_id, 'Overlap Test', 'o@example.com', check_in, check_out, 2 from bookings where id = '${vallettaBooking.id}'`)
check('overlapping active booking on the same room is rejected (23P01)', !r.ok && r.code === '23P01', r.code)
r = await attempt('service_role', null, `
  insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, status_id)
  select hotel_id, room_id, 'Cancelled Overlap', 'o@example.com', check_in, check_out, 4 from bookings where id = '${vallettaBooking.id}'`)
check('a cancelled booking may overlap (does not block inventory)', r.ok, r.message)

// Reviews: only for own completed stays, once per booking.
const aliceBooking = (await db.query(`insert into bookings (hotel_id, room_id, user_id, guest_name, guest_email, check_in, check_out, status_id)
  values ($1, $2, $3, 'Alice Guest', 'alice@example.com', current_date - 20, current_date - 18, 2) returning id`, [ekoRoom.hotel_id, ekoRoom.id, U.alice])).rows[0]
const review = `insert into reviews (booking_id, hotel_id, user_id, rating, title) values ('${aliceBooking.id}', '${eko.id}', '${U.alice}', 5, 'Lovely')`
r = await attempt('authenticated', U.alice, review)
check('guest cannot review a stay that is not completed', !r.ok && r.code === '42501', r.code)
await db.query(`update bookings set status_id = 3 where id = $1`, [aliceBooking.id])
r = await attempt('authenticated', U.bob, review.replace(`'${U.alice}', 5`, `'${U.bob}', 5`))
check("another guest cannot review Alice's stay", !r.ok && r.code === '42501', r.code)
await db.exec(review) // as owner, to test uniqueness and the view below
await db.exec(`update reviews set status = 'approved' where booking_id = '${aliceBooking.id}'`) // new reviews start pending
r = await attempt('authenticated', U.alice, review)
check('only one review per booking', !r.ok && r.code === '23505', r.code)
r = await attempt('anon', null, `select rating, review_count from hotels_full where slug = 'eko-bay-suites'`)
check('hotels_full shows the rating summary', r.ok && Number(r.rows[0].rating) === 5 && r.rows[0].review_count === 1, JSON.stringify(r.rows))

// Wishlists are private.
await db.query(`insert into wishlists (user_id, hotel_id) values ($1, $2)`, [U.bob, valletta.id])
r = await attempt('authenticated', U.alice, `select * from wishlists`)
check("guest cannot see another guest's wishlist", r.ok && r.rows.length === 0)
r = await attempt('authenticated', U.alice, `insert into wishlists (user_id, hotel_id) values ('${U.alice}', '${valletta.id}')`)
check('guest can add to own wishlist', r.ok)

// --- hotel admin (Eko only) ---------------------------------------------------------
r = await attempt('authenticated', U.ekoAdmin, `select distinct hotel_id from bookings`)
check('hotel admin sees only their hotel’s bookings', r.ok && r.rows.length === 1 && r.rows[0].hotel_id === eko.id, JSON.stringify(r.rows))
r = await attempt('authenticated', U.ekoAdmin, `update bookings set checked_in_at = now() where id = '${ekoBooking.id}'`)
check('hotel admin can update their hotel’s booking', r.ok && r.affected === 1, r.message)
r = await attempt('authenticated', U.ekoAdmin, `update bookings set status_id = 4 where id = '${vallettaBooking.id}'`)
check('hotel admin cannot update another hotel’s booking', r.ok && r.affected === 0)
r = await attempt('authenticated', U.ekoAdmin, `update room_types set base_price = 1 where hotel_id = '${valletta.id}'`)
check('hotel admin cannot change another hotel’s prices', r.ok && r.affected === 0)
r = await attempt('authenticated', U.ekoAdmin, `update rooms set status = 'maintenance' where hotel_id = '${eko.id}' and room_number = '201'`)
check('hotel admin can put their own room into maintenance', r.ok && r.affected === 1, r.message)
// (Since 18.2 staff can't even see another hotel's room types, so the id is looked up outside the role.)
const vallettaTypeId = await one(`select id from room_types where hotel_id = $1 limit 1`, [valletta.id])
r = await attempt('authenticated', U.ekoAdmin, `insert into rooms (hotel_id, room_type_id, room_number) values ('${valletta.id}', '${vallettaTypeId.id}', '999')`)
check('hotel admin cannot add rooms to another hotel', !r.ok && r.code === '42501', r.code)
r = await attempt('authenticated', U.ekoAdmin, `insert into hotels (slug, name, city, country) values ('new-hotel', 'New Hotel', 'Abuja', 'Nigeria')`)
check('hotel admin cannot create hotels', !r.ok && r.code === '42501', r.code)
r = await attempt('authenticated', U.ekoAdmin, `update admins set role = 'main_admin' where id = '${U.ekoAdmin}'`)
check('hotel admin cannot promote themselves', r.ok && r.affected === 0)
r = await attempt('authenticated', U.ekoAdmin, `insert into admin_hotels (admin_id, hotel_id) values ('${U.ekoAdmin}', '${valletta.id}')`)
check('hotel admin cannot widen their own hotel scope', !r.ok && r.code === '42501', r.code)
r = await attempt('authenticated', U.ekoAdmin, `select id from hotels where id = '${marrakech.id}'`)
check('hotel admin cannot see an inactive hotel they do not manage', r.ok && r.rows.length === 0)
r = await attempt('authenticated', U.ekoAdmin, `select id from users`)
check('hotel admin sees only guests who booked their hotel', r.ok && r.rows.length === 1 && r.rows[0].id === U.alice, JSON.stringify(r.rows))
r = await attempt('authenticated', U.ekoAdmin, `update users set tier = 'superstar' where id = '${U.alice}'`)
check('hotel admin cannot edit guest profiles yet (main admin only)', r.ok && r.affected === 0)

// --- main admin ---------------------------------------------------------------------
r = await attempt('authenticated', U.main, `select count(*)::int n from hotels`)
check('main admin sees all 9 hotels, including inactive', r.ok && r.rows[0].n === 9)
r = await attempt('authenticated', U.main, `select count(distinct hotel_id)::int n from bookings`)
check('main admin sees bookings across hotels', r.ok && r.rows[0].n > 1)
r = await attempt('authenticated', U.main, `insert into hotels (slug, name, city, country) values ('abuja-central', 'Abuja Central', 'Abuja', 'Nigeria')`)
check('main admin can create hotels', r.ok, r.message)
r = await attempt('authenticated', U.main, `update users set tier = 'superstar' where id = '${U.alice}'`)
check('main admin can change a guest tier', r.ok && r.affected === 1, r.message)
r = await attempt('authenticated', U.main, `insert into hotels (slug, name, city, country) values ('dup', 'harbour house VALLETTA', 'X', 'Y')`)
check('hotel names are unique (case-insensitive)', !r.ok && r.code === '23505', r.code)

// --- Stage 5: hotel content model ------------------------------------------------------
const counts5 = await one(`select
  (select count(*)::int from room_types rt where not exists (select 1 from rooms r where r.room_type_id = rt.id)) as types_without_units,
  (select count(*)::int from room_types rt where not exists (select 1 from room_type_images i where i.room_type_id = rt.id)) as types_without_photos,
  (select count(*)::int from hotels) as hotels, (select count(*)::int from hotel_settings) as settings,
  (select count(*)::int from hotels where is_featured) as featured,
  (select count(*)::int from lookup_items) as lookup_items`)
check('every room type has at least one unit', counts5.types_without_units === 0, JSON.stringify(counts5))
check('every room type has photos (room_type_images)', counts5.types_without_photos === 0, JSON.stringify(counts5))
check('every hotel has a settings row', counts5.settings === counts5.hotels, JSON.stringify(counts5))
check('seed features 4 hotels and fills lookup lists', counts5.featured === 4 && counts5.lookup_items >= 15, JSON.stringify(counts5))

let s5 = await attempt('anon', null, `select hotel_id from hotel_settings where hotel_id in ('${eko.id}', '${marrakech.id}')`)
check('guests see settings of active hotels only', s5.ok && s5.rows.length === 1 && s5.rows[0].hotel_id === eko.id, JSON.stringify(s5.rows))
s5 = await attempt('authenticated', U.ekoAdmin, `update hotel_settings set check_in_time = '13:00' where hotel_id = '${eko.id}'`)
check('hotel admin can change their hotel settings', s5.ok && s5.affected === 1, s5.message)
s5 = await attempt('authenticated', U.ekoAdmin, `update hotel_settings set check_in_time = '13:00' where hotel_id = '${valletta.id}'`)
check('hotel admin cannot change another hotel settings', s5.ok && s5.affected === 0)
s5 = await attempt('authenticated', U.ekoAdmin, `update hotel_settings set infant_max_age = 5, child_max_age = 4 where hotel_id = '${eko.id}'`)
check('infant age must be below child age', !s5.ok && s5.code === '23514', s5.code)
const newHotelSettings = await as('authenticated', U.main, async (tx) => {
  await tx.query(`insert into hotels (slug, name, city, country) values ('abuja-central', 'Abuja Central', 'Abuja', 'Nigeria')`)
  return (await tx.query(`select count(*)::int as n from hotel_settings s join hotels h on h.id = s.hotel_id where h.slug = 'abuja-central'`)).rows[0].n
})
check('a new hotel gets a settings row automatically', newHotelSettings === 1, String(newHotelSettings))

s5 = await attempt('authenticated', U.ekoAdmin, `update hotels set description = 'New text' where id = '${eko.id}'`)
check('hotel admin can edit their hotel details', s5.ok && s5.affected === 1, s5.message)
s5 = await attempt('authenticated', U.ekoAdmin, `update hotels set is_featured = false where id = '${eko.id}'`)
check('hotel admin cannot unfeature their hotel (main admin only)', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.ekoAdmin, `update hotels set is_active = false where id = '${eko.id}'`)
check('hotel admin cannot deactivate their hotel (main admin only)', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.main, `update hotels set is_featured = true where id = '${marrakech.id}'`)
check('an inactive hotel cannot be featured', !s5.ok && s5.code === '23514', s5.code)
s5 = await attempt('authenticated', U.main, `update hotels set is_featured = false, is_active = false where id = '${eko.id}'`)
check('main admin can unfeature and deactivate a hotel', s5.ok && s5.affected === 1, s5.message)

const mkRoom = await one(`select r.id from rooms r where r.hotel_id = $1 limit 1`, [marrakech.id])
s5 = await attempt('authenticated', U.main, `insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out)
  values ('${marrakech.id}', '${mkRoom.id}', 'Walk In', 'walk.in@example.com', current_date + 40, current_date + 42)`)
check('an inactive hotel cannot be booked, even by staff (RVH01)', !s5.ok && s5.code === 'RVH01', `${s5.code} ${s5.message}`)

s5 = await attempt('authenticated', U.ekoAdmin, `update rooms set reopens_on = current_date + 3 where id = '${ekoRoom.id}' and status = 'available'`)
check('a reopen date needs the room to be under maintenance', !s5.ok && s5.code === '23514', s5.code)
s5 = await attempt('authenticated', U.ekoAdmin, `update rooms set status = 'maintenance', reopens_on = current_date + 3 where id = '${ekoRoom.id}'`)
check('staff can set maintenance with a reopen date', s5.ok && s5.affected === 1, s5.message)

const ekoType = await one(`select id from room_types where hotel_id = $1 limit 1`, [eko.id])
const vallettaType = await one(`select id from room_types where hotel_id = $1 limit 1`, [valletta.id])
s5 = await attempt('anon', null, `select count(*)::int as n from room_type_images where room_type_id = '${ekoType.id}'`)
check('guests can see room photos', s5.ok && s5.rows[0].n >= 1)
s5 = await attempt('authenticated', U.ekoAdmin, `insert into room_type_images (room_type_id, hotel_id, storage_path, sort_order)
  values ('${ekoType.id}', '${eko.id}', '${eko.id}/${ekoType.id}/a.jpg', 9)`)
check('hotel admin can add photos to their room types', s5.ok, s5.message)
s5 = await attempt('authenticated', U.ekoAdmin, `insert into room_type_images (room_type_id, hotel_id, url) values ('${vallettaType.id}', '${valletta.id}', 'https://x.test/a.jpg')`)
check('hotel admin cannot add photos to another hotel', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.ekoAdmin, `insert into room_type_images (room_type_id, hotel_id, storage_path) values ('${ekoType.id}', '${eko.id}', '${valletta.id}/${ekoType.id}/a.jpg')`)
check('a stored photo must live under its own hotel/room-type folder', !s5.ok && s5.code === '23514', s5.code)

const bucket = await one(`select public, file_size_limit from storage.buckets where id = 'room-images'`)
check('room-images bucket exists, public, 5 MB limit', bucket?.public === true && Number(bucket.file_size_limit) === 5242880, JSON.stringify(bucket))
s5 = await attempt('authenticated', U.ekoAdmin, `insert into storage.objects (bucket_id, name) values ('room-images', '${eko.id}/${ekoType.id}/p.jpg')`)
check('storage: hotel admin can upload into their hotel folder', s5.ok, s5.message)
s5 = await attempt('authenticated', U.ekoAdmin, `insert into storage.objects (bucket_id, name) values ('room-images', '${valletta.id}/x/p.jpg')`)
check('storage: hotel admin cannot upload into another hotel folder', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.ekoAdmin, `insert into storage.objects (bucket_id, name) values ('room-images', 'not-a-hotel/p.jpg')`)
check('storage: a path that is not a hotel folder is refused', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.alice, `insert into storage.objects (bucket_id, name) values ('room-images', '${eko.id}/x/p.jpg')`)
check('storage: guests cannot upload room images', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.main, `insert into storage.objects (bucket_id, name) values ('room-images', '${valletta.id}/x/p.jpg')`)
check('storage: main admin can upload for any hotel', s5.ok, s5.message)

await db.exec(`insert into lookup_items (list_code, code, label, is_active) values ('room_views', 'parking-lot', 'Car park', false)`)
s5 = await attempt('anon', null, `select code from lookup_items where list_code = 'room_views'`)
check('guests see active lookup items only', s5.ok && s5.rows.length >= 5 && !s5.rows.some((x) => x.code === 'parking-lot'))
s5 = await attempt('authenticated', U.ekoAdmin, `select code from lookup_items where list_code = 'room_views' and code = 'parking-lot'`)
check('staff see inactive lookup items too', s5.ok && s5.rows.length === 1)
s5 = await attempt('authenticated', U.ekoAdmin, `insert into lookup_items (list_code, code, label) values ('room_views', 'lake', 'Lake view')`)
check('hotel admin cannot edit lookup lists', !s5.ok && s5.code === '42501', s5.code)
s5 = await attempt('authenticated', U.main, `insert into lookup_items (list_code, code, label) values ('room_views', 'lake', 'Lake view')`)
check('main admin can add lookup items', s5.ok, s5.message)
s5 = await attempt('authenticated', U.main, `insert into lookup_items (list_code, code, label) values ('room_views', 'sea2', 'SEA VIEW')`)
check('lookup labels are unique per list (case-insensitive)', !s5.ok && s5.code === '23505', s5.code)
s5 = await attempt('authenticated', U.main, `delete from lookup_lists where code = 'bed_types'`)
check('system lookup lists cannot be deleted', !s5.ok && s5.code === '42501', s5.code)
await db.exec(`delete from lookup_items where code = 'parking-lot'`)

// --- Stage 6: availability for a stay (computed, never stored) ----------------------------
const avType = await one(`select rt.id, count(r.id)::int as n from room_types rt join rooms r on r.room_type_id = rt.id
  where rt.hotel_id = $1 and r.status = 'available' group by rt.id having count(r.id) >= 2 order by rt.id limit 1`, [valletta.id])
const avRooms = (await db.query(`select id from rooms where room_type_id = $1 and status = 'available' order by room_number`, [avType.id])).rows
const availFor = async (role, from, to, hotel = valletta.id) => {
  const r = await attempt(role, null, `select room_type_id, total_rooms, available_rooms from room_type_availability(current_date + ${from}, current_date + ${to}, ${hotel ? `'${hotel}'` : 'null'})`)
  return r.ok ? Object.fromEntries(r.rows.map((x) => [x.room_type_id, x])) : r
}
let av = await availFor('anon', 200, 203)
check('guests can ask for availability (all units free far ahead)', av[avType.id]?.available_rooms === avType.n, JSON.stringify(av[avType.id] ?? av))

await db.exec('savepoint avail6')
await db.query(`insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, status_id)
  values ($1, $2, 'Hold Test', 'hold@example.com', current_date + 200, current_date + 203, 1)`, [valletta.id, avRooms[0].id])
await db.query(`insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, status_id)
  values ($1, $2, 'Gone Test', 'gone@example.com', current_date + 200, current_date + 203, 4)`, [valletta.id, avRooms[1].id])
av = await availFor('anon', 201, 202)
check('a pending hold on an overlapping stay takes a room out', av[avType.id]?.available_rooms === avType.n - 1, JSON.stringify(av[avType.id]))
check('a cancelled booking does not block', av[avType.id]?.available_rooms === avType.n - 1)
av = await availFor('anon', 203, 205)
check('a stay starting on the check-out day is not blocked (half-open ranges)', av[avType.id]?.available_rooms === avType.n, JSON.stringify(av[avType.id]))
await db.query(`insert into room_blocks (hotel_id, room_id, starts_on, ends_on) values ($1, $2, current_date + 204, current_date + 206)`, [valletta.id, avRooms[1].id])
av = await availFor('anon', 203, 205)
check('a room block takes a room out', av[avType.id]?.available_rooms === avType.n - 1, JSON.stringify(av[avType.id]))
const cal = await attempt('anon', null, `select night, available_rooms from room_type_calendar('${avType.id}', current_date + 199, current_date + 206) order by night`)
check('calendar: one row per night with free rooms', cal.ok && cal.rows.length === 7 && cal.rows[0].available_rooms === avType.n
  && cal.rows[1].available_rooms === avType.n - 1 && cal.rows[4].available_rooms === avType.n, JSON.stringify(cal.rows?.map((r) => r.available_rooms) ?? cal))
await db.query(`update rooms set status = 'maintenance', reopens_on = current_date + 210 where id = $1`, [avRooms[0].id])
av = await availFor('anon', 207, 209)
check('a room under maintenance is not offered before it reopens', av[avType.id]?.available_rooms === avType.n - 1, JSON.stringify(av[avType.id]))
av = await availFor('anon', 210, 212)
check('a room under maintenance is offered from its reopen date', av[avType.id]?.available_rooms === avType.n, JSON.stringify(av[avType.id]))
await db.exec('rollback to savepoint avail6')

av = await availFor('anon', 200, 203, marrakech.id)
check('guests get no availability for an inactive hotel', !av.ok && Object.keys(av).length === 0 || Object.keys(av).length === 0, JSON.stringify(av))
av = await availFor('authenticated', 200, 203, null)
check('availability without a hotel covers every active hotel', Object.values(av).length >= 10 && !Object.values(av).some((x) => x.hotel_id === marrakech.id), String(Object.values(av).length))
let bad6 = await attempt('anon', null, `select * from room_type_availability(current_date + 5, current_date + 5)`)
check('availability: check-out must be after check-in (22023)', !bad6.ok && bad6.code === '22023' && /after check-in/.test(bad6.message), `${bad6.code} ${bad6.message}`)
bad6 = await attempt('anon', null, `select * from room_type_availability(current_date - 1, current_date + 2)`)
check('availability: no stays in the past', !bad6.ok && bad6.code === '22023', bad6.code)
bad6 = await attempt('anon', null, `select * from room_type_availability(current_date + 1, current_date + 40)`)
check('availability: at most 30 nights', !bad6.ok && bad6.code === '22023', bad6.code)
bad6 = await attempt('anon', null, `select * from room_type_calendar((select id from room_types where hotel_id = '${marrakech.id}' limit 1), current_date, current_date + 7)`)
check('calendar of an inactive hotel is not found for guests (P0002)', !bad6.ok && bad6.code === 'P0002', bad6.code)
bad6 = await attempt('anon', null, `select app.room_is_free('${avRooms[0].id}', current_date, current_date + 1)`)
check('guests can call the room helper but it only answers yes/no', bad6.ok && typeof bad6.rows[0].room_is_free === 'boolean', bad6.message)

// --- Stage 7: pricing (one set of rules in Postgres, mirrored by src/lib/pricing.ts) -------
const examples = JSON.parse(readFileSync(join(root, 'tests', 'pricing-examples.json'), 'utf8'))
const money = (v) => Number(v)
await db.exec('savepoint pricing7')
for (const ex of examples) {
  const r = ex.rules
  await db.query(`update hotel_settings set infant_max_age = $2, child_max_age = $3, infant_fee = $4, child_fee = $5,
    teen_fee = $6, tax_rate = $7 where hotel_id = $1`, [valletta.id, r.infantMaxAge, r.childMaxAge, r.infantFee, r.childFee, r.teenFee, r.taxRate])
  await db.query(`update room_types set base_price = $2 where id = $1`, [avType.id, ex.nightlyRate])
  await db.query(`delete from services where hotel_id = $1 and name like 'Example %'`, [valletta.id])
  const lines = []
  for (const s of ex.services) {
    const row = await one(`insert into services (hotel_id, name, price, pricing) values ($1, $2, $3, $4) returning id`,
      [valletta.id, `Example ${s.name}`, s.price, s.pricing])
    lines.push({ service_id: row.id, quantity: s.quantity })
  }
  const q = await attempt('anon', null, `select quote_stay($1, current_date + 100, current_date + 100 + $2::int, $3, $4, $5::int[], $6::jsonb) as q`,
    [avType.id, ex.nights, ex.rooms, ex.adults, `{${ex.childAges.join(',')}}`, JSON.stringify(lines)])
  const got = q.ok ? q.rows[0].q : null
  const e = ex.expect
  const same = got && money(got.room_total) === e.roomTotal && money(got.child_fees) === e.childFees
    && money(got.services_total) === e.servicesTotal && money(got.subtotal) === e.subtotal
    && money(got.tax_total) === e.taxTotal && money(got.total) === e.total
  check(`pricing example ${ex.name}`, !!same, q.ok ? JSON.stringify({ room: got.room_total, child: got.child_fees, services: got.services_total, tax: got.tax_total, total: got.total }) : q.message)
}
// Stage 17: 200 made-up stays, priced by Postgres and by the client's copy of the rules, to the cent.
// The numbers come from a fixed seed, so a failure can be repeated; PRICING_SEED=<n> tries another set.
const { priceStay } = await import('../../src/lib/pricing.ts')
let seed17 = Number(process.env.PRICING_SEED ?? 17)
const first17 = seed17
/** mulberry32: a whole number from lo to hi. */
const rnd = (lo, hi) => {
  seed17 = (seed17 + 0x6d2b79f5) | 0
  let t = Math.imul(seed17 ^ (seed17 >>> 15), 1 | seed17)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return lo + Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * (hi - lo + 1))
}
const MODES17 = ['per_booking', 'per_night', 'per_guest', 'per_guest_night']
await db.query(`delete from services where hotel_id = $1 and name like 'Example %'`, [valletta.id])
const extras17 = []
for (const pricing of MODES17) {
  extras17.push({ id: (await one(`insert into services (hotel_id, name, price, pricing) values ($1, $2, 1, $3) returning id`, [valletta.id, `Random ${pricing}`, pricing])).id, pricing })
}
const wrong17 = []
let sums17 = 0
for (let i = 0; i < 200; i++) {
  // Prices of every size (naira rates run to hundreds of thousands), with cents, and taxes with two decimals.
  const infantMaxAge = rnd(0, 4)
  const rules = { infantMaxAge, childMaxAge: rnd(infantMaxAge + 1, 16), infantFee: rnd(0, 1) * rnd(0, 2000) / 100, childFee: rnd(0, 900000) / 100,
    teenFee: rnd(0, 900000) / 100, taxRate: rnd(0, 3000) / 100 }
  const rooms = rnd(1, 9)
  const stay = { nightlyRate: rnd(1, i % 2 ? 50000 : 99999999) / 100, nights: rnd(1, 30), rooms, adults: rnd(rooms, 36),
    childAges: Array.from({ length: rnd(0, 8) }, () => rnd(0, 17)), rules }
  const services = extras17.filter(() => rnd(0, 1)).map((s) => ({ ...s, name: s.pricing, price: rnd(0, 3000000) / 100, quantity: rnd(1, 20) }))
  await db.query(`update hotel_settings set infant_max_age = $2, child_max_age = $3, infant_fee = $4, child_fee = $5, teen_fee = $6, tax_rate = $7
    where hotel_id = $1`, [valletta.id, rules.infantMaxAge, rules.childMaxAge, rules.infantFee, rules.childFee, rules.teenFee, rules.taxRate])
  await db.query(`update room_types set base_price = $2 where id = $1`, [avType.id, stay.nightlyRate])
  for (const s of services) await db.query(`update services set price = $2 where id = $1`, [s.id, s.price])
  const q = await attempt('anon', null, `select quote_stay($1, current_date + 100, current_date + 100 + $2::int, $3, $4, $5::int[], $6::jsonb) as q`,
    [avType.id, stay.nights, stay.rooms, stay.adults, `{${stay.childAges.join(',')}}`, JSON.stringify(services.map((s) => ({ service_id: s.id, quantity: s.quantity })))])
  const mine = priceStay({ ...stay, services })
  const server = q.ok ? q.rows[0].q : {}
  const pairs = [['room_total', mine.roomTotal], ['child_fees', mine.childFees], ['services_total', mine.servicesTotal], ['subtotal', mine.subtotal],
    ['tax_total', mine.taxTotal], ['total', mine.total]]
  const off = pairs.filter(([k, v]) => money(server[k]) !== v)
  const bands = (server.child_bands ?? []).every((b, j) => b.count === mine.childBands[j].count && money(b.total) === mine.childBands[j].total)
  if (!q.ok || off.length || !bands) wrong17.push(`#${i} ${q.message ?? off.map(([k, v]) => `${k}: ${server[k]} ≠ ${v}`).join(', ')} ${JSON.stringify({ ...stay, services })}`)
  else sums17 += mine.total > 0 ? 1 : 0
}
check(`200 random stays cost the same in Postgres and in pricing.ts (seed ${first17})`, wrong17.length === 0 && sums17 === 200, `${wrong17.length} differ: ${wrong17.slice(0, 2).join(' | ')}`)
await db.exec('rollback to savepoint pricing7')

let bad7 = await attempt('anon', null, `select quote_stay($1, current_date + 5, current_date + 7, 1, 2, '{19}')`, [avType.id])
check('quote: child ages must be 0–17 (22023)', !bad7.ok && bad7.code === '22023' && /0 to 17/.test(bad7.message), `${bad7.code} ${bad7.message}`)
bad7 = await attempt('anon', null, `select quote_stay($1, current_date + 5, current_date + 7, 1, 2, '{}', $2::jsonb)`,
  [avType.id, JSON.stringify([{ service_id: (await one(`select id from services where hotel_id <> $1 limit 1`, [valletta.id])).id }])])
check('quote: another hotel\'s extra is refused (22023)', !bad7.ok && bad7.code === '22023' && /isn't offered/.test(bad7.message), `${bad7.code} ${bad7.message}`)
bad7 = await attempt('anon', null, `select quote_stay((select id from room_types where hotel_id = '${marrakech.id}' limit 1), current_date + 5, current_date + 7)`)
check('quote: inactive hotel is not found for guests (P0002)', !bad7.ok && bad7.code === 'P0002', bad7.code)
bad7 = await attempt('anon', null, `select quote_stay($1, current_date + 5, current_date + 7, 2, 1)`, [avType.id])
check('quote: each room needs an adult', !bad7.ok && bad7.code === '22023' && /at least one adult/.test(bad7.message), bad7.message)

// Bookings are priced by the server: on insert, when lines change, and when the stay changes.
await db.exec('savepoint booking7')
await db.query(`update hotel_settings set infant_max_age = 2, child_max_age = 12, infant_fee = 0, child_fee = 20, teen_fee = 35, tax_rate = 10
  where hotel_id = $1`, [valletta.id])
await db.query(`update room_types set base_price = 100 where id = $1`, [avType.id])
const svc = await one(`insert into services (hotel_id, name, price, pricing) values ($1, 'Example Breakfast', 10, 'per_guest_night') returning id`, [valletta.id])
let bk = await one(`insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, adults, children, child_ages,
  nightly_rate, total, status_id) values ($1, $2, 'Price Test', 'price@example.com', current_date + 300, current_date + 302, 2, 1, '{7}', 1, 1, 1)
  returning id, nightly_rate, room_total, child_fees, tax_total, total`, [valletta.id, avRooms[0].id])
check('booking insert: rate comes from the room type and a sent total is ignored',
  money(bk.nightly_rate) === 100 && money(bk.room_total) === 200 && money(bk.child_fees) === 40 && money(bk.tax_total) === 24 && money(bk.total) === 264,
  JSON.stringify(bk))
await db.query(`insert into booking_services (booking_id, service_id, quantity, unit_price, total) values ($1, $2, 1, 0, 0)`, [bk.id, svc.id])
let line = await one(`select unit_price, total from booking_services where booking_id = $1`, [bk.id])
bk = await one(`select services_total, tax_total, total from bookings where id = $1`, [bk.id])
check('adding an extra: price from the service, line and booking re-totalled',
  money(line.unit_price) === 10 && money(line.total) === 60 && money(bk.services_total) === 60 && money(bk.total) === 330, JSON.stringify({ line, bk }))
bk = await one(`update bookings set check_out = check_out + 1 where guest_email = 'price@example.com'
  returning id, room_total, child_fees, services_total, tax_total, total`)
line = await one(`select total from booking_services where booking_id = $1`, [bk.id])
check('changing the stay re-prices rooms, child fees and per-night extras (no trigger loop)',
  money(bk.room_total) === 300 && money(bk.child_fees) === 60 && money(line.total) === 90 && money(bk.services_total) === 90 && money(bk.total) === 495,
  JSON.stringify({ bk, line }))
await db.query(`update room_types set base_price = 999 where id = $1`, [avType.id])
await db.query(`update services set price = 99 where id = $1`, [svc.id])
bk = await one(`update bookings set status_id = 2, nightly_rate = 1, total = 1 where id = $1 returning nightly_rate, services_total, total`, [bk.id])
check('other updates keep the price snapshot (later rate changes and tampering are ignored)',
  money(bk.nightly_rate) === 100 && money(bk.services_total) === 90 && money(bk.total) === 495, JSON.stringify(bk))
await db.query(`delete from booking_services where service_id = $1`, [svc.id])
bk = await one(`select services_total, total from bookings where guest_email = 'price@example.com'`)
check('removing an extra re-totals the booking', money(bk.services_total) === 0 && money(bk.total) === 396, JSON.stringify(bk))
bad7 = await attempt('service_role', null, `insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, adults, children, child_ages)
  values ('${valletta.id}', '${avRooms[1].id}', 'Ages', 'ages@example.com', current_date + 310, current_date + 311, 2, 2, '{4}')`)
check('a booking needs one age per child (23514)', !bad7.ok && bad7.code === '23514', bad7.code)
await db.exec('rollback to savepoint booking7')

// These two need a database seeded with this stage's seed.sql (PGlite always is; run `supabase db reset` first with --url).
const seededForPricing = !!(await one(`select 1 as ok from booking_services bs join bookings b on b.id = bs.booking_id where b.guest_email = 'noah.fischer@example.com'`))
if (!seededForPricing) console.log('• skipped 2 seed pricing checks: this database was seeded before Stage 7 (run supabase db reset)')
else {
const noah = await one(`select room_total, child_fees, services_total, tax_rate, tax_total, total from bookings where guest_email = 'noah.fischer@example.com'`)
check('seeded bookings are priced by the same rules (room + extras + tax)',
  money(noah.services_total) === 60 && money(noah.total) === Math.round((money(noah.room_total) + 60) * (1 + money(noah.tax_rate) / 100) * 100) / 100,
  JSON.stringify(noah))
const elena = await one(`select child_ages, child_fees from bookings where guest_email = 'elena.petrova@example.com'`)
check('seeded child ages are stored and charged', JSON.stringify(elena.child_ages) === '[9]' && money(elena.child_fees) > 0, JSON.stringify(elena))
}

// --- Stage 8: time-limited holds -----------------------------------------------------------
// Flows run as the database owner with the caller's identity in request.jwt.claim.sub (the hold
// functions are SECURITY DEFINER and only look at auth.uid()); grants are checked as anon below.
const B1 = 'browser-aaaaaaaa', B2 = 'browser-bbbbbbbb'
async function rpc8(sql, params = [], sub = '') {
  await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [sub])
  await db.exec('savepoint s8')
  try {
    const r = await db.query(sql, params)
    await db.exec('release savepoint s8')
    return { ok: true, v: Object.values(r.rows[0] ?? {})[0], rows: r.rows }
  } catch (e) {
    await db.exec('rollback to savepoint s8')
    return { ok: false, code: e.code, message: e.message }
  }
}
const hold8 = (from, to, rooms, adults, ages, client, sub = '') =>
  rpc8(`select create_hold($1, current_date + $2::int, current_date + $3::int, $4, $5, $6::int[], $7)`,
    [avType.id, from, to, rooms, adults, `{${ages.join(',')}}`, client], sub)
const freeOn = async (from, to) => (await one(`select available_rooms from room_type_availability(current_date + ${from}, current_date + ${to}, '${valletta.id}')
  where room_type_id = '${avType.id}'`)).available_rooms

await db.exec('savepoint holds8')
let h8 = await attempt('anon', null, `select create_hold('${avType.id}', current_date + 400, current_date + 402, 2, 2, '{4,9}', '${B1}') as h`)
check('guests (anon) can hold rooms through the RPC', h8.ok && h8.rows[0].h.status === 'held' && h8.rows[0].h.rooms === 2, h8.message ?? JSON.stringify(h8.rows?.[0]?.h).slice(0, 200))
h8 = await hold8(400, 402, 2, 2, [4, 9], B1)
const g1 = h8.v
check('a hold takes one pending booking per room, splitting the party', h8.ok && g1.rooms === 2 && g1.references.length === 2
  && g1.adults === 2 && g1.children === 2 && Number(g1.total) > 0 && g1.released.length === 0, h8.message ?? JSON.stringify(g1).slice(0, 200))
check('a hold expires after the hold_minutes setting (15)', h8.ok && g1.hold_minutes === 15 && g1.seconds_left > 14 * 60 && g1.seconds_left <= 15 * 60, String(g1?.seconds_left))
check('held rooms leave availability', await freeOn(400, 402) === avType.n - 2, String(await freeOn(400, 402)))
const cal8 = await one(`select held_rooms, available_rooms from room_type_calendar('${avType.id}', current_date + 400, current_date + 401)`)
check('the calendar shows held rooms', cal8.held_rooms === 2 && cal8.available_rooms === avType.n - 2, JSON.stringify(cal8))

h8 = await hold8(410, 411, 1, 2, [], B1)
const g2 = h8.v
check('one hold per browser: a new hold releases the old one and names it',
  h8.ok && g2.released.length === 2 && g2.released.every((r) => r.hotel_name === 'Harbour House Valletta' && g1.references.includes(r.reference)),
  h8.message ?? JSON.stringify(g2?.released))
check('released rooms are open again', await freeOn(400, 402) === avType.n, String(await freeOn(400, 402)))

let p8 = await rpc8(`select get_payment_hold($1, $2)`, [g2.hold_group, B2])
check('another browser cannot see the hold (P0002)', !p8.ok && p8.code === 'P0002', p8.code)
p8 = await rpc8(`select get_payment_hold($1, $2)`, [g2.hold_group, B1])
check('the owner gets the live hold for payment', p8.ok && p8.v.status === 'held' && p8.v.references.length === 1, p8.message)

h8 = await hold8(410, 411, avType.n, avType.n, [], B2)
const left = avType.n - 1
check('availability is capped by real rooms: nothing is held and the error says how many are left (RVH02)',
  !h8.ok && h8.code === 'RVH02' && h8.message.includes(`Only ${left} `) && h8.message.includes('nothing was held'), `${h8.code} ${h8.message}`)
check('a refused hold leaves no partial set behind',
  (await one(`select count(*)::int n from bookings where client_id = $1`, [B2])).n === 0)

await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [g2.hold_group])
check('an expired hold stops blocking at once', await freeOn(410, 411) === avType.n, String(await freeOn(410, 411)))
p8 = await rpc8(`select get_payment_hold($1, $2)`, [g2.hold_group, B1])
check('an expired hold cannot be paid (RVH03 says it expired)', !p8.ok && p8.code === 'RVH03' && /expired/.test(p8.message), `${p8.code} ${p8.message}`)
h8 = await hold8(410, 411, avType.n, avType.n, [], B2)
check('after expiry another browser can hold every room (expired holds are marked, not in the way)', h8.ok && h8.v.rooms === avType.n, h8.message)
check('the expired hold is marked expired (status 7)',
  (await one(`select bool_and(status_id = 7) ok from bookings where hold_group = $1`, [g2.hold_group])).ok === true)
const g3 = h8.v

let r8 = await rpc8(`select release_hold($1, $2)`, [g3.hold_group, B1])
check('someone else cannot release your hold', r8.ok && r8.v.released.length === 0 && await freeOn(410, 411) === 0, JSON.stringify(r8.v))
r8 = await rpc8(`select release_hold($1, $2)`, [g3.hold_group, B2])
check('release_hold frees the rooms and lists the references', r8.ok && r8.v.released.length === avType.n && await freeOn(410, 411) === avType.n, r8.message)
r8 = await rpc8(`select release_hold($1, $2)`, [g3.hold_group, B2])
check('releasing twice is harmless', r8.ok && r8.v.released.length === 0)
p8 = await rpc8(`select get_payment_hold($1, $2)`, [g3.hold_group, B2])
check('a released hold cannot be paid (RVH04)', !p8.ok && p8.code === 'RVH04', p8.code)

h8 = await hold8(420, 422, 1, 2, [], 'alice-browser-1', U.alice)
check('a signed-in guest\'s hold carries their profile', h8.ok && (await one(`select user_id, guest_name, guest_email from bookings where hold_group = $1`, [h8.v.hold_group])).guest_name === 'Alice Guest', h8.message)
p8 = await rpc8(`select get_payment_hold($1, $2)`, [h8.v.hold_group, 'alice-other-device'], U.alice)
check('a guest\'s own hold is found from another device (it never blocks their payment)', p8.ok && p8.v.status === 'held', p8.message)
p8 = await rpc8(`select get_payment_hold($1, $2)`, [h8.v.hold_group, 'bob-browser-123'], U.bob)
check('another guest cannot pay against it', !p8.ok && p8.code === 'P0002', p8.code)
const anonHold = await hold8(430, 431, 1, 1, [], 'anon-browser-9')
const bad8b = await db.exec('savepoint d8b').then(() => db.query(`update bookings set status_id = 2 where hold_group = $1`, [anonHold.v.hold_group]))
  .then(() => ({ ok: true }), (e) => ({ ok: false, code: e.code })).finally(() => db.exec('rollback to savepoint d8b'))
check('confirming a hold with no guest name or email is refused (23514)', !bad8b.ok && bad8b.code === '23514', bad8b.code)

h8 = await hold8(440, 441, 1, 9, [], B1)
check('a party that does not fit the room type is refused, naming its size (22023)', !h8.ok && h8.code === '22023' && /sleeps/.test(h8.message), h8.message)
h8 = await hold8(440, 441, 1, 2, [], 'x')
check('a hold needs a browser id', !h8.ok && h8.code === '22023' && /browser id/.test(h8.message), h8.message)
h8 = await rpc8(`select create_hold((select id from room_types where hotel_id = '${marrakech.id}' limit 1), current_date + 5, current_date + 6, 1, 1, '{}', '${B1}')`)
check('no holds at an inactive hotel (P0002 for guests)', !h8.ok && h8.code === 'P0002', h8.code)

let cfg = await attempt('authenticated', U.main, `update app_config set value = '30' where key = 'hold_minutes' returning value`)
check('the main admin sets the hold duration', cfg.ok && cfg.rows[0]?.value === 30, cfg.message)
cfg = await attempt('authenticated', U.alice, `update app_config set value = '1' where key = 'hold_minutes'`)
check('guests cannot change server settings', cfg.ok && cfg.affected === 0, JSON.stringify(cfg))
cfg = await attempt('authenticated', U.main, `update app_config set value = '90' where key = 'hold_minutes'`)
check('hold duration must be 1–60 minutes (23514)', !cfg.ok && cfg.code === '23514', cfg.code)
cfg = await attempt('anon', null, `select value from app_config where key = 'hold_minutes'`)
check('everyone can read the hold duration', cfg.ok && cfg.rows[0]?.value === 15)
cfg = await attempt('anon', null, `select app.expire_holds()`)
check('guests cannot call internal hold helpers directly', !cfg.ok && cfg.code === '42501', cfg.code)
await db.exec('rollback to savepoint holds8')

// --- Stage 9: checkout ------------------------------------------------------------------------
await db.exec('savepoint checkout9')
const svc9 = Object.fromEntries((await db.query(`select pricing::text p, id from services where hotel_id = $1 and is_active order by price`, [valletta.id])).rows.map((r) => [r.p, r.id]))
const otherSvc = await one(`select id from services where hotel_id <> $1 limit 1`, [valletta.id])
const checkout9 = (group, client, guest, services = [], requests = null, sub = '') =>
  rpc8(`select complete_checkout($1, $2, $3, $4, $5, $6::jsonb, $7)`,
    [group, client, guest.name ?? null, guest.email ?? null, guest.phone ?? null, JSON.stringify(services), requests], sub)
const guest9 = { name: 'Grace Hopper', email: 'Grace@Example.com', phone: '+356 2123 4567' }
const extras9 = [
  ...(svc9.per_guest_night ? [{ service_id: svc9.per_guest_night, quantity: 1 }] : []),
  ...(svc9.per_booking ? [{ service_id: svc9.per_booking, quantity: 2 }] : []),
]

let c9 = await hold8(500, 503, 2, 2, [4, 9], 'checkout-browser-1')
const hold9 = c9.v
const anonCheckout = await attempt('anon', null, `select complete_checkout('${hold9.hold_group}', 'someone-else-1', 'X Y', 'x@y.zz', '1234567') as v`)
check('anon may call complete_checkout, but only for its own hold (P0002)', !anonCheckout.ok && anonCheckout.code === 'P0002', anonCheckout.code)
c9 = await checkout9(hold9.hold_group, 'checkout-browser-1', guest9, extras9, 'Late arrival, around 22:00')
const conf9 = c9.v
check('guest checkout without paying requests every held room: pending, unpaid, to pay at the hotel', c9.ok && conf9.status === 'pending' && conf9.rooms === 2
  && conf9.references.length === 2 && conf9.payment_method === 'pay_at_hotel' && !!conf9.confirm_by && conf9.cancellation.can_cancel === true && conf9.payment_status === 'unpaid' && conf9.already_confirmed === false,
  c9.message ?? JSON.stringify(conf9).slice(0, 200))
const pend9 = (await db.query(`select status_id, hold_expires_at, confirmed_at from bookings where hold_group = $1`, [hold9.hold_group])).rows
check('… it keeps its rooms with no expiry, not yet confirmed', pend9.every((r) => r.status_id === 1 && r.hold_expires_at === null && !r.confirmed_at)
  && await freeOn(500, 503) === avType.n - 2)
await db.query(`select app.expire_holds()`).catch(() => {})
check('… and the hold sweep leaves it alone', (await db.query(`select 1 from bookings where hold_group = $1 and status_id = 1`, [hold9.hold_group])).rows.length === 2)
await db.query(`select release_unconfirmed_bookings()`)
check('… and so does the release job, while its deadline is ahead', (await db.query(`select 1 from bookings where hold_group = $1 and status_id = 1`, [hold9.hold_group])).rows.length === 2)
const note9 = (await db.query(`select recipient, title from notifications where kind = 'booking_pending' and booking_reference = any($1)`, [conf9.references])).rows
check('… staff are told to call the guest (booking_pending)', note9.some((n) => n.recipient === 'staff' && n.title === 'Call to confirm'), JSON.stringify(note9))
check('… and no confirmation email goes out yet', (await db.query(`select 1 from email_outbox where kind = 'booking_confirmed' and booking_reference = any($1)`, [conf9.references])).rows.length === 0)
// An online booking made as a bank transfer, before pay-at-hotel requests: it still works as it did.
await db.query(`update bookings set payment_method = 'bank_transfer', confirm_by = null where hold_group = $1`, [hold9.hold_group])
await db.query(`update bookings set status_id = 2 where hold_group = $1`, [hold9.hold_group])
check('the confirmation carries the guest (email lower-cased) and the request', conf9?.guest.email === 'grace@example.com'
  && conf9.guest.name === 'Grace Hopper' && conf9.special_requests === 'Late arrival, around 22:00')
const q9 = (await one(`select quote_stay($1, current_date + 500, current_date + 503, 2, 2, '{4,9}', $2::jsonb) q`, [avType.id, JSON.stringify(extras9)])).q
check('extras on the booking add up to the quote (per-stay once, per-guest on each room)',
  Number(conf9?.services_total) === Number(q9.services_total) && Math.abs(Number(conf9.total) - Number(q9.total)) <= 0.02,
  `booking ${conf9?.services_total}/${conf9?.total} vs quote ${q9.services_total}/${q9.total}`)
const rows9 = (await db.query(`select status_id, hold_expires_at, confirmed_at from bookings where hold_group = $1`, [hold9.hold_group])).rows
check('the desk confirms it (pending → confirmed): confirmed_at is stamped, rooms kept', rows9.every((r) => r.status_id === 2 && r.hold_expires_at === null && r.confirmed_at)
  && await freeOn(500, 503) === avType.n - 2)
const paid9 = (await db.query(`select payment_status from bookings where hold_group = $1`, [hold9.hold_group])).rows
const ledger9 = (await db.query(`select provider, method, amount::numeric amount, booking_reference from payment_transactions where booking_reference = any($1)`, [conf9.references])).rows
check('… a confirmed bank transfer is paid, with a desk "transfer" ledger row per room for its total', paid9.every((r) => r.payment_status === 'paid')
  && ledger9.length === 2 && ledger9.every((l) => l.provider === 'desk' && l.method === 'transfer' && Number(l.amount) > 0), JSON.stringify(ledger9))
await rpc8(`update bookings set status_id = 1 where hold_group = $1`, [hold9.hold_group])
await rpc8(`update bookings set status_id = 2 where hold_group = $1`, [hold9.hold_group])
check('… confirming again never records the money twice', (await db.query(`select 1 from payment_transactions where booking_reference = any($1)`, [conf9.references])).rows.length === 2)
c9 = await checkout9(hold9.hold_group, 'checkout-browser-1', guest9, extras9)
check('… the confirmation email and guest notification follow', (await db.query(`select 1 from email_outbox where kind = 'booking_confirmed' and booking_reference = any($1)`, [conf9.references])).rows.length > 0
  && (await db.query(`select 1 from notifications where kind = 'booking_confirmed' and recipient = 'staff' and booking_reference = any($1)`, [conf9.references])).rows.length > 0)
check('a repeated submit returns the same booking, flagged, with no extra lines', c9.ok && c9.v.already_confirmed === true
  && c9.v.reference === conf9.reference && Number(c9.v.total) === Number(conf9.total), c9.message)

let f9 = await attempt('anon', null, `select find_booking('${conf9.references[1].toLowerCase()}', ' GRACE@example.com ') as v`)
check('anyone with the reference and email reopens the confirmation (any room, any case)', f9.ok && f9.rows[0].v.reference === conf9.reference && f9.rows[0].v.rooms === 2, f9.message)
f9 = await attempt('anon', null, `select find_booking('${conf9.reference}', 'someone@else.com')`)
check('a wrong email finds nothing (P0002)', !f9.ok && f9.code === 'P0002' && /No booking matches/.test(f9.message), f9.code)
f9 = await attempt('anon', null, `select find_booking('nonsense', 'grace@example.com')`)
check('a malformed reference says what references look like (22023)', !f9.ok && f9.code === '22023' && /RV-/.test(f9.message), f9.message)
f9 = await attempt('anon', null, `select find_booking('${hold9.references[0]}', null)`)
check('without an email or an account nothing is found', !f9.ok && f9.code === 'P0002')
f9 = await attempt('anon', null, `select app.booking_json('${conf9.reference}')`)
check('guests cannot call the internal confirmation builder', !f9.ok && f9.code === '42501', f9.code)

c9 = await hold8(510, 511, 1, 1, [], 'alice-browser-9', U.alice)
const alice9 = c9.v
c9 = await checkout9(alice9.hold_group, 'alice-browser-9', { phone: '+356 7900 0001' }, [], null, U.alice)
check('a signed-in guest checks out with profile details and no address', c9.ok && c9.v.guest.name === 'Alice Guest' && /@/.test(c9.v.guest.email), c9.message)
const aliceNote9 = async (kind) => (await db.query(`select metadata meta from notifications where kind = $1 and recipient = 'guest' and user_id = $2 and booking_reference = $3`, [kind, U.alice, alice9.references[0]])).rows
check('… they get a "booking received" notification (no toast: the page already says so)', (await aliceNote9('booking_pending'))[0]?.meta?.suppress_toast === true)
await rpc8(`update bookings set status_id = 2 where hold_group = $1`, [alice9.hold_group]) // as the desk, not as Alice
const aliceConfirmed9 = await aliceNote9('booking_confirmed')
check('… and once the desk confirms it, a "booking confirmed" one that does pop up', aliceConfirmed9.length === 1 && !aliceConfirmed9[0].meta?.suppress_toast, JSON.stringify(aliceConfirmed9))
await rpc8(`update bookings set checked_in_at = now() where hold_group = $1`, [alice9.hold_group])
check('… checking in tells the guest ("booking_updated")', (await aliceNote9('booking_updated')).length === 1)
await rpc8(`update bookings set status_id = 3, checked_out_at = now() where hold_group = $1`, [alice9.hold_group])
check('… checking out thanks them and asks for a review ("stay_completed")', (await aliceNote9('stay_completed')).length === 1)
const social9 = await rpc8(`update hotels set instagram_url = 'http://instagram.com/x' where id = $1`, [valletta.id])
check('social links must be https (no javascript: or plain http)', !social9.ok && social9.code === '23514', social9.code)
const social9b = await rpc8(`update hotels set instagram_url = 'https://instagram.com/harbourhouse' where id = $1 returning instagram_url`, [valletta.id])
check('… an https link is kept', social9b.ok && social9b.v === 'https://instagram.com/harbourhouse', social9b.message)
f9 = await rpc8(`select find_booking($1)`, [alice9.references[0]], U.alice)
check('a guest reopens their own booking without typing the email', f9.ok && f9.v.reference === alice9.references[0], f9.message)
f9 = await rpc8(`select find_booking($1)`, [alice9.references[0]], U.bob)
check('another guest cannot open it', !f9.ok && f9.code === 'P0002', f9.code)

c9 = await hold8(520, 521, 1, 1, [], 'checkout-browser-2')
let e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', { ...guest9, email: 'not-an-email' })
check('a bad email is named (22023)', !e9.ok && e9.code === '22023' && /email/.test(e9.message), e9.message)
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', { ...guest9, phone: '12' })
check('a short phone number is named (22023)', !e9.ok && e9.code === '22023' && /phone/.test(e9.message), e9.message)
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', { ...guest9, name: '  ' })
check('a missing name is named (22023)', !e9.ok && e9.code === '22023' && /name/.test(e9.message), e9.message)
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', guest9, [{ service_id: otherSvc.id, quantity: 1 }])
check('another hotel\'s extra is refused (22023)', !e9.ok && e9.code === '22023' && /offered/.test(e9.message), e9.message)
if (extras9.length) {
  e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', guest9, [{ ...extras9[0], quantity: 21 }])
  check('an extra quantity over 20 is refused', !e9.ok && e9.code === '22023' && /1 to 20/.test(e9.message), e9.message)
}
check('failed checkouts leave the hold as it was', (await one(`select bool_and(status_id = 1 and hold_expires_at > now()) ok from bookings where hold_group = $1`, [c9.v.hold_group])).ok === true)
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-3', guest9)
check('another browser cannot check out the hold (P0002)', !e9.ok && e9.code === 'P0002', e9.code)

await db.query(`update hotels set is_active = false, is_featured = false where id = $1`, [valletta.id])
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', guest9)
check('checkout at a hotel deactivated during the hold is refused (RVH01)', !e9.ok && e9.code === 'RVH01' && /not taking bookings/.test(e9.message), e9.message)
await db.query(`update hotels set is_active = true where id = $1`, [valletta.id])

await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [c9.v.hold_group])
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', guest9)
check('checkout after the hold expired says so (RVH03)', !e9.ok && e9.code === 'RVH03' && /expired/.test(e9.message), e9.message)
c9 = await hold8(530, 531, 1, 1, [], 'checkout-browser-2')
await rpc8(`select release_hold($1, $2)`, [c9.v.hold_group, 'checkout-browser-2'])
e9 = await checkout9(c9.v.hold_group, 'checkout-browser-2', guest9)
check('checkout of a released hold says so (RVH04)', !e9.ok && e9.code === 'RVH04', e9.code)
f9 = await attempt('anon', null, `select find_booking('${c9.v.references[0]}', null)`)
check('released holds are never found as bookings', !f9.ok && f9.code === 'P0002')

// --- Reserve now, pay at the hotel: the hotel calls to confirm --------------------------------
const req9 = async (from, to, rooms, client, guest, uid) => {
  const h = await hold8(from, to, rooms, rooms, [], client, uid)
  return h.ok ? { ...(await checkout9(h.v.hold_group, client, guest, [], null, uid)), group: h.v.hold_group } : h
}
const rowsOf = async (group) => (await db.query(`select id, reference, status_id, payment_status, confirmed_at, confirm_by, cancelled_by,
  extract(epoch from confirm_by - now()) / 3600 as hours from bookings where hold_group = $1 order by reference`, [group])).rows
const emails9 = async (ref) => (await db.query(`select kind, to_email, payload from email_outbox where booking_reference = $1`, [ref])).rows
const noted9 = async (ref) => (await db.query(`select recipient, kind, title, body from notifications where booking_reference = $1`, [ref])).rows
const ann = { name: 'Ann Caller', email: 'ann@requests.test', phone: '0803 123 4567' }

const rq1 = await req9(600, 602, 2, 'request-browser-1', ann)
let rr = await rowsOf(rq1.group)
check('a request waits 24 hours for the hotel', rq1.ok && rr.length === 2 && rr.every((x) => Math.abs(Number(x.hours) - 24) < 0.01), rq1.message ?? JSON.stringify(rr))
let em9 = [...(await emails9(rr[0].reference)), ...(await emails9(rr[1].reference))]
check('… the guest gets a "received" email, and each of the hotel\'s people one to call them',
  em9.filter((e) => e.kind === 'booking_received' && e.to_email === ann.email).length === 1
  && em9.some((e) => e.kind === 'booking_to_confirm') && !em9.some((e) => e.kind === 'booking_to_confirm' && e.to_email === ann.email), JSON.stringify(em9))
const log9 = async (id) => (await db.query(`select from_status, to_status from booking_status_logs where booking_id = $1 order by created_at, id`, [id])).rows
check('… its history starts at pending', (await log9(rr[0].id)).length === 1 && (await log9(rr[0].id))[0].to_status === 'pending', JSON.stringify(await log9(rr[0].id)))
const lk9 = await rpc8(`select issue_booking_link($1)`, [rq1.v.reference])
const opened9 = await rpc8(`select booking_by_link($1)`, [lk9.v])
check('… the email link opens it while it waits', opened9.ok && opened9.v.status === 'pending' && !!opened9.v.confirm_by, opened9.message ?? lk9.message)
await rpc8(`update bookings set status_id = 2 where id = $1`, [rr[0].id])
rr = await rowsOf(rq1.group)
check('confirming one room confirms every room booked together, still unpaid', rr.every((x) => x.status_id === 2 && x.confirmed_at && x.payment_status === 'unpaid'), JSON.stringify(rr))
em9 = await emails9(rr[0].reference).then(async (x) => [...x, ...(await emails9(rr[1].reference))])
check('… with one confirmation email and no money recorded', em9.filter((e) => e.kind === 'booking_confirmed').length === 1
  && (await db.query(`select 1 from payment_transactions where booking_reference = any($1)`, [rr.map((x) => x.reference)])).rows.length === 0, JSON.stringify(em9.map((e) => e.kind)))
await rpc8(`update bookings set status_id = 1 where hold_group = $1`, [rq1.group])
await db.query(`update bookings set confirm_by = now() - interval '1 hour' where hold_group = $1`, [rq1.group])
await db.query(`select release_unconfirmed_bookings()`)
check('… and one put back to pending after that is never released automatically', (await rowsOf(rq1.group)).every((x) => x.status_id === 1))
await rpc8(`update bookings set status_id = 2 where hold_group = $1`, [rq1.group])

const rq2 = await req9(610, 611, 1, 'request-browser-2', { ...ann, email: 'other@requests.test', phone: '+234 803 123 4567' })
check('the same guest may have a second one', rq2.ok, rq2.message)
let rq3 = await req9(612, 613, 1, 'request-browser-3', { ...ann, email: 'third@requests.test', phone: '+2348031234567' })
check('… not a third: the same phone counts however it is typed (RVQ01)', !rq3.ok && rq3.code === 'RVQ01' && /2 unpaid bookings/.test(rq3.message), rq3.message)
rq3 = await req9(612, 613, 1, 'request-browser-2', { name: 'Someone Else', email: 'else@requests.test', phone: '0909 000 0001' })
check('… someone else on that browser still can (one so far)', rq3.ok, rq3.message)
let rq4 = await req9(614, 615, 1, 'request-browser-2', { name: 'Fourth', email: 'fourth@requests.test', phone: '0909 000 0002' })
check('… until that browser has two (RVQ01)', !rq4.ok && rq4.code === 'RVQ01', rq4.message)
rq4 = await req9(620, 628, 1, 'request-browser-5', { name: 'Long Stay', email: 'long@requests.test', phone: '0909 000 0003' })
check('8 nights without paying are refused, naming the limit (RVQ01)', !rq4.ok && rq4.code === 'RVQ01' && /7 nights/.test(rq4.message), rq4.message)
{ // three rooms in one hold (this room type has only two, so the third joins from another night)
  const two = await hold8(620, 621, 2, 2, [], 'request-browser-6')
  const third = await hold8(630, 631, 1, 1, [], 'request-browser-8')
  await db.query(`update bookings set hold_group = $1, client_id = 'request-browser-6' where hold_group = $2`, [two.v.hold_group, third.v.hold_group])
  rq4 = await checkout9(two.v.hold_group, 'request-browser-6', { name: 'Big Group', email: 'big@requests.test', phone: '0909 000 0004' })
  check('3 rooms without paying are refused, naming the limit (RVQ01)', !rq4.ok && rq4.code === 'RVQ01' && /2 rooms/.test(rq4.message), rq4.message)
}

check('a request survives the same browser holding and requesting other rooms', (await rowsOf(rq2.group))[0].status_id === 1)
const toConfirm9 = (await attempt('authenticated', U.main, `select admin_bookings_page('to_confirm') as v`)).rows?.[0]?.v
check('the desk\'s "To confirm" list has the waiting requests, not the confirmed ones or live holds', !!toConfirm9 && toConfirm9.counts.to_confirm === toConfirm9.total
  && toConfirm9.ids.includes((await rowsOf(rq2.group))[0].id) && !(await rowsOf(rq1.group)).some((x) => toConfirm9.ids.includes(x.id)), JSON.stringify(toConfirm9?.counts))
const free9 = await freeOn(610, 611)
await db.query(`update bookings set confirm_by = now() - interval '1 minute' where hold_group = $1`, [rq2.group])
const swept9 = await rpc8(`select release_unconfirmed_bookings()`)
rr = await rowsOf(rq2.group)
check('a request nobody confirmed in time is released and its room is back on sale', swept9.v === 1 && rr[0].status_id === 4 && rr[0].cancelled_by === 'system'
  && await freeOn(610, 611) === free9 + 1, JSON.stringify(rr))
let nt9 = await noted9(rq2.v.reference)
em9 = (await emails9(rq2.v.reference)).filter((e) => e.kind === 'booking_cancelled')
check('… the hotel and the guest are told', nt9.some((n) => n.recipient === 'staff' && n.title === 'Room released') && em9.length === 1
  && em9[0].payload.cancelled_by === 'system' && em9[0].payload.unconfirmed === true, JSON.stringify([nt9, em9]))
check('… and running the job again does nothing', (await rpc8(`select release_unconfirmed_bookings()`)).v === 0)
f9 = await attempt('anon', null, `select find_booking('${rq2.v.reference}', 'other@requests.test') as v`)
check('… the guest still finds it, as cancelled', f9.ok && f9.rows[0].v.status === 'cancelled' && f9.rows[0].v.confirm_by === null, f9.message)
const desk9 = await attempt('authenticated', U.main, `select admin_bookings_page('cancelled', '${rq2.v.reference}') as v`)
check('… and it stays in the desk\'s Cancelled list', desk9.ok && desk9.rows[0].v.total === 1, desk9.message)
await rpc8(`update bookings set status_id = 1 where hold_group = $1`, [rq2.group])
rr = await rowsOf(rq2.group)
check('put back to pending by the desk, it gets a new deadline', rr[0].status_id === 1 && Number(rr[0].hours) > 23 && rr[0].cancelled_by === null, JSON.stringify(rr))
await rpc8(`update bookings set status_id = 4 where hold_group = $1`, [rq2.group])
await rpc8(`update bookings set status_id = 2 where hold_group = $1`, [rq2.group])
rr = await rowsOf(rq2.group)
check('released by the desk then reopened as confirmed, it is a confirmed booking', rr[0].status_id === 2 && !!rr[0].confirmed_at, JSON.stringify(rr))

const today9 = await req9(0, 1, 1, 'request-browser-7', { name: 'Today Guest', email: 'today@requests.test', phone: '0909 000 0005' })
rr = await rowsOf(today9.group)
check('a guest arriving today gets 2 hours', today9.ok && Math.abs(Number(rr[0].hours) - 2) < 0.01, today9.message ?? JSON.stringify(rr))
f9 = await attempt('authenticated', U.main, `select release_unconfirmed_bookings()`)
check('only the server runs the release job (42501)', !f9.ok && f9.code === '42501', f9.code)
c9 = await rpc8(`select create_hold($1, current_date + 640, current_date + 641, 1, 1, '{}', 'alice-browser-9')`, [avType.id], U.alice)
c9 = await checkout9(c9.v.hold_group, 'alice-browser-9', { phone: '+356 7900 0001' }, [], null, U.alice)
const mine9 = await rpc8(`select my_bookings()`, [], U.alice)
check('a waiting request is in the guest\'s own bookings', mine9.ok && mine9.v.some((x) => x.reference === c9.v.reference && x.status === 'pending'), mine9.message ?? c9.message)
const sent9 = await rpc8(`select my_emails()`, [], U.alice)
check('… and their email list never shows the hotel\'s own email', sent9.ok && sent9.v.some((x) => x.kind === 'booking_received') && !sent9.v.some((x) => x.kind === 'booking_to_confirm'), sent9.message)
await db.exec('rollback to savepoint checkout9')

// --- Stage 10a: hotel currency, payment options, payments and the ledger ---------------------
await db.exec('savepoint pay10')
const ekoNow = await one(`select currency from hotels where id = $1`, [eko.id])
check('the seed prices Eko Bay Suites in NGN', ekoNow.currency === 'NGN')
const ekoType10 = await one(`select rt.id, rt.base_price, count(r.id)::int n from room_types rt join rooms r on r.room_type_id = rt.id
  where rt.hotel_id = $1 and r.status = 'available' and r.is_active and rt.is_active group by rt.id order by rt.base_price limit 1`, [eko.id])
check('NGN rates are in naira (hundreds of thousands a night)', Number(ekoType10.base_price) >= 100000, ekoType10.base_price)
check('seeded Eko bookings are in NGN', (await one(`select bool_and(currency = 'NGN') ok from bookings where hotel_id = $1`, [eko.id])).ok === true)
let r10 = await attempt('anon', null, `select slug, currency from hotels_full where slug in ('eko-bay-suites', 'harbour-house-valletta') order by slug`)
check('hotels_full carries each hotel\'s currency', r10.ok && r10.rows[0].currency === 'NGN' && r10.rows[1].currency === 'USD', JSON.stringify(r10.rows))
r10 = await attempt('anon', null, `select quote_stay('${ekoType10.id}', current_date + 600, current_date + 602, 1, 1) q`)
check('quotes are in the hotel\'s currency', r10.ok && r10.rows[0].q.currency === 'NGN' && Number(r10.rows[0].q.room_total) === Number(ekoType10.base_price) * 2, r10.message)
const forced = await one(`insert into bookings (hotel_id, room_id, guest_name, guest_email, check_in, check_out, status_id, currency)
  values ($1, $2, 'C Test', 'c@test.dev', current_date + 700, current_date + 701, 4, 'EUR') returning currency`, [valletta.id, avRooms[0].id])
check('a booking always takes its hotel\'s currency, whatever is sent', forced.currency === 'USD', forced.currency)

r10 = await attempt('authenticated', U.ekoAdmin, `update hotels set currency = 'USD' where id = '${eko.id}'`)
check('a hotel admin cannot change their hotel\'s currency (42501)', !r10.ok && r10.code === '42501', r10.code)
r10 = await attempt('authenticated', U.main, `update hotels set currency = 'USD' where id = '${eko.id}'`)
check('the currency is locked while confirmed bookings exist (RVC01)', !r10.ok && r10.code === 'RVC01' && /NGN/.test(r10.message), r10.message)
const osu10 = await one(`select id from hotels where slug = 'osu-garden-hotel'`)
r10 = await attempt('authenticated', U.main, `update hotels set currency = 'GHS' where id = '${osu10.id}'`)
check('the main admin changes the currency of a hotel with no live bookings', r10.ok && r10.affected === 1, r10.message)
r10 = await attempt('authenticated', U.main, `update hotel_settings set accept_pay_at_hotel = false, accept_online_payment = false where hotel_id = '${osu10.id}'`)
check('a hotel keeps at least one way to pay (23514)', !r10.ok && r10.code === '23514', r10.code)
await db.exec('savepoint eur10')
await db.query(`update hotels set currency = 'EUR' where id = $1`, [osu10.id])
r10 = await attempt('authenticated', U.main, `update hotel_settings set accept_pay_at_hotel = false where hotel_id = '${osu10.id}'`)
check('online-only is refused in a currency Paystack can\'t charge (23514)', !r10.ok && r10.code === '23514' && /EUR/.test(r10.message), r10.message)
await db.exec('rollback to savepoint eur10')

const pay10 = (group, client, guest, services = [], sub = '', provider = 'paystack') =>
  rpc8(`select start_payment($1, $2, $3, $4, $5, $6::jsonb, null, $7)`,
    [group, client, guest.name ?? null, guest.email ?? null, guest.phone ?? null, JSON.stringify(services), provider], sub)
const confirm10 = (ref, subunit, currency = 'USD') => rpc8(`select confirm_paid_hold($1, $2, $3, 'trx_test')`, [ref, subunit, currency])
const ledger10 = async (ref) => (await db.query(`select t.kind, t.amount, t.currency from payment_transactions t
  join payment_attempts a on a.id = t.attempt_id where a.reference = $1`, [ref])).rows
const guest10 = { name: 'Ada Lovelace', email: 'ada@example.com', phone: '+44 20 7946 0000' }

let h10 = (await hold8(800, 802, 2, 2, [], 'pay-browser-1')).v
check('a hold says how its hotel takes payment', h10.payment_options?.online === true && h10.payment_options?.pay_at_hotel === true && h10.currency === 'USD', JSON.stringify(h10.payment_options))
r10 = await attempt('anon', null, `select start_payment('${h10.hold_group}', 'someone-else-1', 'X Y', 'x@y.zz', '1234567')`)
check('anon may start a payment, but only for its own hold (P0002)', !r10.ok && r10.code === 'P0002', r10.code)
let p10 = await pay10(h10.hold_group, 'pay-browser-1', guest10, extras9.slice(0, 1))
const first10 = p10.v
const held10 = await one(`select sum(total) t from bookings where hold_group = $1`, [h10.hold_group])
check('a payment is created for the hold\'s own total (with extras), in subunits', p10.ok && /^RVP-[0-9A-F]{20}$/.test(first10.reference)
  && Number(first10.amount) === Number(held10.t) && first10.amount_subunit === Math.round(Number(held10.t) * 100) && first10.currency === 'USD'
  && first10.reused === false, p10.message ?? JSON.stringify(first10))
check('starting a payment leaves the hold pending (not booked, not extended)', (await one(`select bool_and(status_id = 1) ok, min(guest_email) e from bookings where hold_group = $1`, [h10.hold_group])).ok === true)
p10 = await pay10(h10.hold_group, 'pay-browser-1', guest10, extras9.slice(0, 1))
check('asking again returns the same open payment (no double charge)', p10.ok && p10.v.reference === first10.reference && p10.v.reused === true)
p10 = await pay10(h10.hold_group, 'pay-browser-1', guest10, [])
check('a changed total replaces the open payment', p10.ok && p10.v.reference !== first10.reference && Number(p10.v.amount) < Number(first10.amount))
const open10 = (await db.query(`select reference, status from payment_attempts where hold_group = $1 order by created_at`, [h10.hold_group])).rows
check('only one payment per hold is open at a time', open10.filter((x) => x.status === 'initialized').length === 1 && open10[0].status === 'abandoned', JSON.stringify(open10))
const ref10 = p10.v.reference, sub10 = p10.v.amount_subunit

r10 = await attempt('anon', null, `select confirm_paid_hold('${ref10}', ${sub10}, 'USD')`)
check('clients cannot confirm a payment themselves (42501)', !r10.ok && r10.code === '42501', r10.code)
r10 = await attempt('authenticated', U.alice, `select fail_payment('${ref10}', 'failed')`)
check('clients cannot fail a payment either (42501)', !r10.ok && r10.code === '42501', r10.code)
r10 = await attempt('anon', null, `select * from payment_attempts`)
check('anon cannot read payment attempts (no grant)', !r10.ok && r10.code === '42501', r10.code)
r10 = await attempt('authenticated', U.alice, `insert into payment_transactions (hotel_id, attempt_id, booking_reference, kind, amount, currency, provider)
  select hotel_id, id, booking_reference, 'payment', 1, 'USD', 'paystack' from payment_attempts limit 1`)
check('guests cannot write to the ledger (42501)', !r10.ok && r10.code === '42501', r10.code)
r10 = await rpc8(`select get_payment($1, $2)`, [ref10.toLowerCase(), 'pay-browser-1'])
check('the hold\'s browser can read its payment', r10.ok && r10.v.status === 'initialized' && r10.v.hold_group === h10.hold_group, r10.message)
r10 = await rpc8(`select get_payment($1, $2)`, [ref10, 'pay-browser-2'])
check('another browser cannot (P0002)', !r10.ok && r10.code === 'P0002', r10.code)

// Stage 17: the right number in the wrong currency is not the right money (5,000 naira is not 5,000 dollars).
for (const currency of ['NGN', 'usd', null]) {
  await db.exec('savepoint currency17')
  const c17 = await confirm10(ref10, sub10, currency)
  const rows17 = (await db.query(`select status_id, payment_status, confirmed_at from bookings where hold_group = $1`, [h10.hold_group])).rows
  check(`a payment in ${currency ?? 'no currency'} instead of USD books nothing`, c17.ok && c17.v.outcome === 'needs_refund' && c17.v.booking === null && /expected .* USD/.test(c17.v.reason)
    && rows17.length === 2 && rows17.every((b) => b.status_id !== 2 && b.payment_status !== 'paid' && b.confirmed_at === null), c17.message ?? JSON.stringify([c17.v, rows17]))
  const owed17 = (await db.query(`select f.amount, f.status, f.requested_by from refunds f join payment_attempts a on a.id = f.attempt_id where a.reference = $1`, [ref10])).rows
  check('… and is refunded in full', owed17.length === 1 && Number(owed17[0].amount) === Number(p10.v.amount) && owed17[0].requested_by === 'system', JSON.stringify(owed17))
  const again17 = await confirm10(ref10, sub10, 'USD')
  check('… and can\'t be confirmed by sending the right currency afterwards', again17.ok && again17.v.outcome === 'needs_refund', JSON.stringify(again17.v))
  await db.exec('rollback to savepoint currency17')
}

let c10 = await confirm10(ref10, sub10)
check('a verified payment confirms every room: paid, online', c10.ok && c10.v.outcome === 'confirmed' && c10.v.booking.payment_method === 'online'
  && c10.v.booking.payment_status === 'paid' && c10.v.booking.rooms === 2 && c10.v.booking.status === 'confirmed', c10.message ?? JSON.stringify(c10.v).slice(0, 200))
let l10 = await ledger10(ref10)
check('the ledger records the payment once, in the hotel\'s currency', l10.length === 1 && l10[0].kind === 'payment' && Number(l10[0].amount) === sub10 / 100 && l10[0].currency === 'USD', JSON.stringify(l10))
c10 = await confirm10(ref10, sub10)
check('a second confirmation (verify + webhook) returns the same booking', c10.ok && c10.v.outcome === 'already_confirmed' && (await ledger10(ref10)).length === 1)
r10 = await rpc8(`select complete_checkout($1, $2, $3, $4, $5)`, [h10.hold_group, 'pay-browser-1', guest10.name, guest10.email, guest10.phone])
check('pay-at-hotel after paying online returns the paid booking', r10.ok && r10.v.already_confirmed === true && r10.v.payment_method === 'online', r10.message)
r10 = await rpc8(`update payment_transactions set amount = 1`)
check('the ledger cannot be edited', !r10.ok && /append-only/.test(r10.message), r10.message)
r10 = await rpc8(`delete from payment_transactions`)
check('the ledger cannot be deleted from', !r10.ok && /append-only/.test(r10.message), r10.message)
r10 = await attempt('authenticated', U.ekoAdmin, `select count(*)::int n from payment_attempts where hold_group = '${h10.hold_group}'`)
check('a hotel admin cannot see another hotel\'s payments', r10.ok && r10.rows[0].n === 0)
r10 = await attempt('authenticated', U.main, `select count(*)::int n from payment_transactions t join payment_attempts a on a.id = t.attempt_id where a.hold_group = '${h10.hold_group}'`)
check('the main admin sees the ledger', r10.ok && r10.rows[0].n === 1)

// paid while the hold ran out
h10 = (await hold8(810, 811, 1, 1, [], 'pay-browser-1')).v
p10 = (await pay10(h10.hold_group, 'pay-browser-1', guest10)).v
await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [h10.hold_group])
c10 = await confirm10(p10.reference, p10.amount_subunit)
check('a hold that expired during payment is re-taken when its room is still free', c10.ok && c10.v.outcome === 'confirmed' && c10.v.booking.payment_status === 'paid', c10.message ?? JSON.stringify(c10.v))

h10 = (await hold8(820, 821, 1, 1, [], 'pay-browser-1')).v
p10 = (await pay10(h10.hold_group, 'pay-browser-1', guest10)).v
await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [h10.hold_group])
r10 = await hold8(820, 821, avType.n, avType.n, [], 'pay-browser-2')
check('(setup) another guest takes every room once the hold has expired', r10.ok, r10.message)
c10 = await confirm10(p10.reference, p10.amount_subunit)
check('paid but the rooms are gone: the payment is kept and flagged for a refund', c10.ok && c10.v.outcome === 'needs_refund' && /booked by someone else/.test(c10.v.reason), JSON.stringify(c10.v ?? c10.message))
check('… the money is in the ledger and the guest has no booking', (await ledger10(p10.reference)).length === 1
  && (await one(`select bool_and(status_id = 7) ok from bookings where hold_group = $1`, [h10.hold_group])).ok === true
  && (await one(`select needs_refund from payment_attempts where reference = $1`, [p10.reference])).needs_refund === true)
await rpc8(`select release_hold(null, 'pay-browser-2')`)

h10 = (await hold8(830, 831, 1, 1, [], 'pay-browser-1')).v
p10 = (await pay10(h10.hold_group, 'pay-browser-1', guest10)).v
c10 = await confirm10(p10.reference, p10.amount_subunit - 100)
check('a wrong amount is never booked: flagged for a refund, with the reason', c10.ok && c10.v.outcome === 'needs_refund' && /expected/.test(c10.v.reason)
  && (await one(`select bool_and(status_id = 1) ok from bookings where hold_group = $1`, [h10.hold_group])).ok === true, JSON.stringify(c10.v ?? c10.message))

h10 = (await hold8(840, 841, 1, 1, [], 'pay-browser-1')).v
p10 = (await pay10(h10.hold_group, 'pay-browser-1', guest10)).v
r10 = await rpc8(`select fail_payment($1, 'failed', 'Declined by the bank')`, [p10.reference])
check('a declined payment is recorded and the hold stays', r10.ok && r10.v.status === 'failed'
  && (await one(`select bool_and(status_id = 1) ok from bookings where hold_group = $1`, [h10.hold_group])).ok === true, r10.message)
r10 = await pay10(h10.hold_group, 'pay-browser-1', guest10)
check('the guest can try again with a new payment', r10.ok && r10.v.reference !== p10.reference && r10.v.reused === false)
r10 = await rpc8(`select fail_payment($1, 'failed')`, [ref10])
check('a successful payment is never marked failed', r10.ok && r10.v.status === 'success')

await db.query(`update hotel_settings set accept_online_payment = false where hotel_id = $1`, [valletta.id])
r10 = await pay10(h10.hold_group, 'pay-browser-1', guest10)
check('a hotel without online payment refuses Pay now (RVP01)', !r10.ok && r10.code === 'RVP01' && /Pay at the hotel/.test(r10.message), r10.message)
await db.query(`update hotel_settings set accept_online_payment = true, accept_pay_at_hotel = false where hotel_id = $1`, [valletta.id])
r10 = await rpc8(`select complete_checkout($1, $2, $3, $4, $5)`, [h10.hold_group, 'pay-browser-1', guest10.name, guest10.email, guest10.phone])
check('a hotel that takes online payment only refuses pay at the hotel (RVP01)', !r10.ok && r10.code === 'RVP01' && /Pay now/.test(r10.message), r10.message)
await db.query(`update hotel_settings set accept_pay_at_hotel = true where hotel_id = $1`, [valletta.id])

const ekoHold = await rpc8(`select create_hold($1, current_date + 850, current_date + 852, 1, 1, '{}', 'pay-browser-ngn')`, [ekoType10.id])
p10 = await pay10(ekoHold.v?.hold_group, 'pay-browser-ngn', guest10)
check('an NGN hotel is paid in kobo', ekoHold.ok && p10.ok && p10.v.currency === 'NGN' && p10.v.amount_subunit === Math.round(Number(p10.v.amount) * 100)
  && Number(p10.v.amount) >= Number(ekoType10.base_price) * 2, p10.message ?? ekoHold.message)
await db.query(`update hotels set currency = 'EUR' where id = $1`, [osu10.id])
const osuType = await one(`select rt.id from room_types rt join rooms r on r.room_type_id = rt.id where rt.hotel_id = $1 and r.status = 'available' limit 1`, [osu10.id])
const osuHold = await rpc8(`select create_hold($1, current_date + 860, current_date + 861, 1, 1, '{}', 'pay-browser-eur')`, [osuType.id])
r10 = await pay10(osuHold.v?.hold_group, 'pay-browser-eur', guest10)
check('a currency Paystack can\'t charge offers pay at the hotel only (RVP01)', osuHold.ok && osuHold.v.payment_options.online === false
  && !r10.ok && r10.code === 'RVP01' && /EUR/.test(r10.message), r10.message ?? osuHold.message)
await db.exec('rollback to savepoint pay10')

// --- Stage 10b: cancellations, refunds, emails ------------------------------------------------
await db.exec('savepoint can10')
const g10b = { name: 'Grace Hopper', email: 'grace@example.com', phone: '+1 555 0100' }
const paid10b = async (from, to, rooms, client) => {
  const h = (await hold8(from, to, rooms, rooms, [], client)).v
  const p = (await pay10(h.hold_group, client, g10b)).v
  const c = (await confirm10(p.reference, p.amount_subunit)).v
  return { group: h.hold_group, ref: c.booking.reference, total: Number(c.booking.total), payment: p.reference }
}
const cancel10 = async (ref, email) => { const r = await rpc8(`select cancel_booking($1, $2)`, [ref, email]); return { ...r, rows: [{ b: r.v }] } }
const refunds10 = async (group) => (await db.query(`select f.* from refunds f join bookings b on b.id = f.booking_id where b.hold_group = $1 order by f.created_at`, [group])).rows
const mails10 = async (ref) => (await db.query(`select kind, to_email from email_outbox where booking_reference = $1 order by created_at`, [ref])).rows

let b10 = await paid10b(900, 902, 2, 'cancel-browser-1')
let j10 = (await one(`select app.booking_json($1) j`, [b10.ref])).j
check('a confirmation says what cancelling now would mean (free window: everything back)', j10.cancellation.can_cancel === true
  && j10.cancellation.refund_percent_now === 100 && Number(j10.cancellation.refund_amount_now) === b10.total && j10.refunds.length === 0, JSON.stringify(j10.cancellation))
check('confirming queues one confirmation email for the rooms booked together', (await mails10(b10.ref)).filter((m) => m.kind === 'booking_confirmed').length === 1)
let x10 = await cancel10(b10.ref, 'someone@else.com')
check('cancelling needs the booking\'s email (P0002)', !x10.ok && x10.code === 'P0002', x10.code)
x10 = await attempt('anon', null, `select cancel_booking($1, $2) b`, [b10.ref, g10b.email])
check('anon may cancel with the booking email (rolled back here)', x10.ok && x10.rows[0].b.status === 'cancelled', x10.message)
x10 = await cancel10(b10.ref, g10b.email.toUpperCase())
check('the guest cancels every room booked together', x10.ok && x10.rows[0].b.status === 'cancelled' && x10.rows[0].b.already_cancelled === false
  && x10.rows[0].b.refund_percent === 100, x10.message ?? JSON.stringify(x10.rows?.[0]?.b).slice(0, 200))
let f10 = await refunds10(b10.group)
check('… and a full refund is queued for each room, in the payment\'s currency', f10.length === 2 && f10.every((f) => f.status === 'pending' && f.requested_by === 'guest' && f.currency === 'USD')
  && Math.abs(f10.reduce((s, f) => s + Number(f.amount), 0) - b10.total) < 0.01, JSON.stringify(f10.map((f) => [f.amount, f.status])))
check('… the bookings say who cancelled and when', (await one(`select bool_and(status_id = 4 and cancelled_by = 'guest' and cancelled_at is not null and refund_percent = 100) ok from bookings where hold_group = $1`, [b10.group])).ok === true)
check('… one cancellation email', (await mails10(b10.ref)).filter((m) => m.kind === 'booking_cancelled').length === 1)
x10 = await cancel10(b10.ref, g10b.email)
check('cancelling again changes nothing (already_cancelled)', x10.ok && x10.rows[0].b.already_cancelled === true && (await refunds10(b10.group)).length === 2)

x10 = await attempt('anon', null, `select * from refunds`)
check('anon cannot read refunds (no grant)', !x10.ok && x10.code === '42501', x10.code)
x10 = await attempt('authenticated', U.alice, `select claim_refunds(5)`)
check('guests cannot move refunds on (42501)', !x10.ok && x10.code === '42501', x10.code)
x10 = await attempt('authenticated', U.main, `select update_refund('${f10[0].reference}', 'processed')`)
check('not even the main admin can mark a refund processed (42501)', !x10.ok && x10.code === '42501', x10.code)
x10 = await attempt('authenticated', U.ekoAdmin, `select count(*)::int n from refunds where id = '${f10[0].id}'`)
check('a hotel admin cannot see another hotel\'s refunds', x10.ok && x10.rows[0].n === 0)
x10 = await attempt('authenticated', U.main, `select count(*)::int n from refunds where id = '${f10[0].id}'`)
check('the main admin sees refunds', x10.ok && x10.rows[0].n === 1)

const claimed10 = (await rpc8(`select coalesce(jsonb_agg(c), '[]') from claim_refunds(10) c`)).v
check('the server claims queued refunds (pending → processing), with the payment to refund', claimed10.length >= 2
  && claimed10.some((c) => c.reference === f10[0].reference && c.payment_reference === b10.payment && c.amount_subunit === Math.round(Number(f10[0].amount) * 100)), JSON.stringify(claimed10).slice(0, 200))
check('… and nothing is claimed twice', (await rpc8(`select count(*)::int from claim_refunds(10)`)).v === 0)
for (const f of f10) await rpc8(`select update_refund($1, 'processed', 'rf_test')`, [f.reference])
const led10b = (await db.query(`select t.kind, t.amount from payment_transactions t join payment_attempts a on a.id = t.attempt_id where a.reference = $1`, [b10.payment])).rows
check('processed refunds are negative ledger rows; the booking nets to zero', led10b.length === 3 && led10b.filter((t) => t.kind === 'refund').length === 2
  && Math.abs(led10b.reduce((s, t) => s + Number(t.amount), 0)) < 0.001, JSON.stringify(led10b))
check('… the bookings are marked refunded', (await one(`select bool_and(payment_status = 'refunded') ok from bookings where hold_group = $1`, [b10.group])).ok === true)
check('… with a refund email each', (await mails10(b10.ref)).filter((m) => m.kind === 'refund_processed').length + (await db.query(`select 1 from email_outbox where kind = 'refund_processed' and booking_reference = $1`, [f10[1].booking_reference])).rows.length >= 2)
x10 = await rpc8(`select update_refund($1, 'failed', null, 'late')`, [f10[0].reference])
check('a processed refund never changes again', x10.ok && x10.v.status === 'processed')
x10 = await rpc8(`insert into refunds (reference, attempt_id, hotel_id, booking_reference, guest_email, amount, currency, provider, requested_by, reason)
  select 'RVR-00000000000000000001', id, hotel_id, booking_reference, guest_email, 1, currency, provider, 'staff', 'extra' from payment_attempts where reference = $1`, [b10.payment])
check('refunds can never add up to more than was paid (23514)', !x10.ok && x10.code === '23514', x10.code)
const firstRoom10 = await one(`select id from bookings where hold_group = $1 limit 1`, [b10.group])
x10 = await attempt('authenticated', U.main, `update bookings set status_id = 2 where id = '${firstRoom10.id}'`)
check('a refunded booking cannot be reopened at the desk (RVB03)', !x10.ok && x10.code === 'RVB03', x10.code)

// after the free window: the late percentage
await db.query(`update hotel_settings set free_cancellation_hours = 720, late_cancellation_refund_percent = 40 where hotel_id = $1`, [valletta.id])
b10 = await paid10b(10, 11, 1, 'cancel-browser-2')
j10 = (await one(`select app.booking_json($1) j`, [b10.ref])).j
check('inside the late window the confirmation shows the late percentage', j10.cancellation.refund_percent_now === 40
  && Number(j10.cancellation.refund_amount_now) === Math.round(b10.total * 40) / 100, JSON.stringify(j10.cancellation))
x10 = await cancel10(b10.ref, g10b.email)
f10 = await refunds10(b10.group)
check('a late cancellation refunds the late percentage', x10.ok && f10.length === 1 && Number(f10[0].amount) === Math.round(b10.total * 40) / 100, JSON.stringify(f10.map((f) => f.amount)))
await db.query(`update hotel_settings set late_cancellation_refund_percent = 0 where hotel_id = $1`, [valletta.id])
b10 = await paid10b(12, 13, 1, 'cancel-browser-3')
x10 = await cancel10(b10.ref, g10b.email)
check('a 0% late refund cancels without queuing a refund', x10.ok && x10.rows[0].b.status === 'cancelled' && (await refunds10(b10.group)).length === 0)
await db.query(`update hotel_settings set free_cancellation_hours = 24 where hotel_id = $1`, [valletta.id])

// the desk cancels a paid booking: full refund
b10 = await paid10b(920, 921, 1, 'cancel-browser-4')
const room10 = await one(`select id from bookings where hold_group = $1`, [b10.group])
x10 = await rpc8(`update bookings set status_id = 4 where id = $1`, [room10.id])
f10 = await refunds10(b10.group)
check('a desk cancellation of a paid booking refunds it in full', x10.ok && f10.length === 1 && f10[0].requested_by === 'staff' && Number(f10[0].amount) === b10.total, x10.message ?? JSON.stringify(f10))

// pay at the hotel: nothing to refund
let h10b = (await hold8(930, 931, 1, 1, [], 'cancel-browser-5')).v
let cc10 = await rpc8(`select complete_checkout($1, $2, $3, $4, $5)`, [h10b.hold_group, 'cancel-browser-5', g10b.name, g10b.email, g10b.phone])
x10 = await cancel10(cc10.v.reference, g10b.email)
check('the guest cancels a request still waiting for the hotel: nothing to refund, staff told', x10.ok && x10.rows[0].b.status === 'cancelled' && (await refunds10(h10b.hold_group)).length === 0
  && (await db.query(`select 1 from notifications where kind = 'booking_cancelled' and recipient = 'staff' and booking_reference = $1`, [cc10.v.reference])).rows.length > 0
  && !!(await one(`select cancelled_at from bookings where reference = $1`, [cc10.v.reference]))?.cancelled_at, x10.message)
const again10 = await attempt('anon', null, `select find_booking('${cc10.v.reference}', '${g10b.email}') as v`)
check('… and it still opens, as cancelled', again10.ok && again10.rows[0].v.status === 'cancelled', again10.message)

// check-in time has passed / checked in
await db.query(`update hotel_settings set check_in_time = '00:00' where hotel_id = $1`, [valletta.id])
h10b = (await hold8(0, 1, 1, 1, [], 'cancel-browser-6')).v
cc10 = await rpc8(`select complete_checkout($1, $2, $3, $4, $5)`, [h10b?.hold_group, 'cancel-browser-6', g10b.name, g10b.email, g10b.phone])
x10 = await cancel10(cc10.v?.reference, g10b.email)
check('after check-in time it can\'t be cancelled online (RVB02)', cc10.ok && !x10.ok && x10.code === 'RVB02' && /contact the hotel/.test(x10.message), x10.message ?? cc10.message)
await db.query(`update hotel_settings set check_in_time = '15:00' where hotel_id = $1`, [valletta.id])
await db.query(`update bookings set checked_in_at = now() where hold_group = $1`, [h10b.hold_group])
x10 = await cancel10(cc10.v.reference, g10b.email)
check('a checked-in stay can\'t be cancelled online (RVB01)', !x10.ok && x10.code === 'RVB01', x10.code)

// paid but never booked: refunded in full automatically
h10b = (await hold8(940, 941, 1, 1, [], 'cancel-browser-7')).v
const p10b = (await pay10(h10b.hold_group, 'cancel-browser-7', g10b)).v
await confirm10(p10b.reference, p10b.amount_subunit - 100)
const sys10 = (await db.query(`select f.* from refunds f join payment_attempts a on a.id = f.attempt_id where a.reference = $1`, [p10b.reference])).rows
check('a payment that could not be booked is refunded in full (requested by the system)', sys10.length === 1 && sys10[0].requested_by === 'system'
  && sys10[0].booking_id === null && Number(sys10[0].amount) === Number(p10b.amount), JSON.stringify(sys10))

// the email outbox
x10 = await attempt('authenticated', U.alice, `select * from claim_emails(5)`)
check('guests cannot send queued emails (42501)', !x10.ok && x10.code === '42501', x10.code)
const em10 = (await rpc8(`select coalesce(jsonb_agg(e), '[]') from claim_emails(50) e`)).v
check('the server claims queued emails (pending → sending)', em10.length > 0 && em10.every((e) => e.status === 'sending' && e.attempts === 1))
// A real database may have other mail waiting (demo calls have no booking): use one of this test's own.
const mail10 = em10.find((e) => e.booking_reference)
x10 = await rpc8(`select finish_email($1, 'logged')`, [mail10.id])
check('an email is finished as sent, logged or failed', x10.ok && (await one(`select status, sent_at from email_outbox where id = $1`, [mail10.id])).status === 'logged')
x10 = await rpc8(`select booking_for_email($1)`, [mail10.booking_reference])
check('the server reads the booking for the template', x10.ok && x10.v.reference !== undefined)
x10 = await attempt('anon', null, `select booking_for_email('${mail10.booking_reference}')`)
check('anon cannot read bookings through the email function (42501)', !x10.ok && x10.code === '42501', x10.code)
x10 = await attempt('authenticated', U.main, `update hotel_settings set late_cancellation_refund_percent = 101 where hotel_id = '${valletta.id}'`)
check('the late refund is a percentage (23514)', !x10.ok && x10.code === '23514', x10.code)
await db.exec('rollback to savepoint can10')

// --- Stage 11: the guest's own area ---------------------------------------------------------
await db.exec('savepoint user11')
const g11 = { name: 'Alice Guest', email: 'alice@example.com', phone: '+1 415 555 0100' }
const card11 = (sig, last4 = '4081', extra = {}) => JSON.stringify({ authorization_code: `AUTH_${sig}`, signature: `SIG_${sig}`, brand: 'Visa', last4,
  exp_month: '12', exp_year: '2030', bank: 'Test Bank', reusable: true, channel: 'card', ...extra })
const paid11 = async (from, to, client, sub) => {
  const h = (await hold8(from, to, 1, 1, [], client, sub)).v
  const p = (await pay10(h.hold_group, client, g11, [], sub)).v
  const c = (await confirm10(p.reference, p.amount_subunit)).v
  return { group: h.hold_group, ref: c.booking.reference, payment: p.reference }
}
const as11 = (sql, params = [], uid = U.alice) => attempt('authenticated', uid, sql, params)

const a11 = await paid11(960, 962, 'user-browser-1', U.alice)
let s11 = await rpc8(`select save_payment_method($1, $2::jsonb)`, [a11.payment, card11('one')])
check('a verified payment by a signed-in guest saves the card', s11.ok && !!s11.v, s11.message)
const card1 = s11.v
check('… and the first card becomes the default', (await one(`select default_payment_method_id d from users where id = $1`, [U.alice])).d === card1)
s11 = await rpc8(`select save_payment_method($1, $2::jsonb)`, [a11.payment, card11('one', '4081', { exp_year: '2031' })])
check('paying again with the same card refreshes it instead of adding another', s11.v === card1
  && (await one(`select count(*)::int n, max(exp_year)::int y from payment_methods where user_id = $1`, [U.alice])).n === 1)
s11 = await rpc8(`select save_payment_method($1, $2::jsonb)`, [a11.payment, card11('bank', '0000', { channel: 'bank' })])
check('non-card or single-use payments are not saved', s11.ok && s11.v === null)
s11 = await rpc8(`select save_payment_method($1, $2::jsonb)`, [a11.payment, card11('two', '1111', { reusable: false })])
check('… nor cards Paystack marks as not reusable', s11.ok && s11.v === null)
const anon11 = (await hold8(964, 965, 1, 1, [], 'user-browser-2')).v
const anonPay11 = (await pay10(anon11.hold_group, 'user-browser-2', g11)).v
await confirm10(anonPay11.reference, anonPay11.amount_subunit)
s11 = await rpc8(`select save_payment_method($1, $2::jsonb)`, [anonPay11.reference, card11('guest')])
check('a payment made without signing in saves no card', s11.ok && s11.v === null)
const card2 = (await rpc8(`select save_payment_method($1, $2::jsonb)`, [a11.payment, card11('two', '1111')])).v

let x11 = await as11(`select save_payment_method('${a11.payment}', '${card11('x')}'::jsonb)`)
check('guests cannot save cards themselves (42501)', !x11.ok && x11.code === '42501', x11.code)
x11 = await as11(`select id, brand, last4, exp_month, exp_year from payment_methods order by last4`)
check('guests list their own cards', x11.ok && x11.rows.length === 2 && x11.rows[0].last4 === '1111', JSON.stringify(x11.rows))
x11 = await as11(`select authorization_code from payment_methods`)
check('… but never the Paystack authorization code (42501)', !x11.ok && x11.code === '42501', x11.code)
x11 = await as11(`select count(*)::int n from payment_methods`, [], U.bob)
check('another guest sees none of them', x11.ok && x11.rows[0].n === 0)
x11 = await attempt('anon', null, `select count(*) from payment_methods`)
check('anon cannot read cards (42501)', !x11.ok && x11.code === '42501', x11.code)
x11 = await as11(`update users set default_payment_method_id = $1 where id = $2 returning default_payment_method_id d`, [card2, U.alice])
check('a guest sets another of their cards as default', x11.ok && x11.rows[0].d === card2, x11.message)
await db.query(`update users set default_payment_method_id = $1 where id = $2`, [card2, U.alice])
x11 = await as11(`update users set default_payment_method_id = $1 where id = $2`, [card1, U.bob], U.bob)
check("… but can't point their default at someone else's card (P0002)", !x11.ok && x11.code === 'P0002', x11.code)
x11 = await as11(`update payment_methods set last4 = '9999' where id = $1`, [card1])
check('cards cannot be edited by guests (42501)', !x11.ok && x11.code === '42501', x11.code)
x11 = await as11(`delete from payment_methods where id = $1`, [card1], U.bob)
check("a guest can't remove someone else's card", x11.ok && x11.affected === 0)
await db.query(`set local role authenticated`); await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [U.alice])
await db.query(`delete from payment_methods where id = $1`, [card2])
await db.query(`reset role`)
check('removing the default card makes the remaining card the default', (await one(`select default_payment_method_id d from users where id = $1`, [U.alice])).d === card1)

// settings
x11 = await as11(`update users set settings = '{"theme": "dark", "marketing_emails": false, "trip_reminders": true}' where id = $1 returning settings`, [U.alice])
check('guests save their settings', x11.ok && x11.rows[0].settings.theme === 'dark', x11.message)
x11 = await as11(`update users set settings = '{"theme": "pink"}' where id = $1`, [U.alice])
check('an unknown theme is refused (23514)', !x11.ok && x11.code === '23514', x11.code)
x11 = await as11(`update users set settings = '{"is_admin": true}' where id = $1`, [U.alice])
check('unknown settings are refused (23514)', !x11.ok && x11.code === '23514', x11.code)
x11 = await as11(`update users set settings = '{"marketing_emails": "yes"}' where id = $1`, [U.alice])
check('settings keep their types (23514)', !x11.ok && x11.code === '23514', x11.code)

// lists
x11 = await as11(`select my_bookings() b`)
check('my_bookings lists the account\'s bookings with their cancellation terms', x11.ok && x11.rows[0].b.length >= 1
  && x11.rows[0].b.some((b) => b.reference === a11.ref && b.cancellation?.can_cancel === true), x11.message ?? JSON.stringify(x11.rows?.[0]?.b).slice(0, 200))
check('… but not bookings made without signing in, even with the same email', !x11.rows[0].b.some((b) => b.references.includes(
  (anonPay11.booking_reference))), anonPay11.booking_reference)
x11 = await as11(`select my_bookings() b`, [], U.bob)
check("another guest doesn't see them", x11.ok && !x11.rows[0].b.some((b) => b.reference === a11.ref))
x11 = await attempt('anon', null, `select my_bookings()`)
check('anon cannot call my_bookings (42501)', !x11.ok && x11.code === '42501', x11.code)
x11 = await as11(`select my_transactions() t`)
check('my_transactions lists the account\'s payments', x11.ok && x11.rows[0].t.some((t) => t.payment_reference === a11.payment && t.kind === 'payment' && t.hotel.name)
  && !x11.rows[0].t.some((t) => t.payment_reference === anonPay11.reference), x11.message ?? JSON.stringify(x11.rows?.[0]?.t).slice(0, 200))
x11 = await as11(`select my_transactions() t`, [], U.bob)
check("… and nobody else's", x11.ok && x11.rows[0].t.length === 0)
await rpc8(`select cancel_booking($1, null)`, [a11.ref], U.alice)
for (const f of (await db.query(`select f.reference from refunds f join bookings b on b.id = f.booking_id where b.hold_group = $1`, [a11.group])).rows) {
  await rpc8(`select claim_refunds(10)`); await rpc8(`select update_refund($1, 'processed', 'rf_11')`, [f.reference])
}
x11 = await as11(`select my_transactions() t`)
check('… including refunds, with their refund reference', x11.ok && x11.rows[0].t.some((t) => t.kind === 'refund' && Number(t.amount) < 0 && /^RVR-/.test(t.refund_reference)), JSON.stringify(x11.rows?.[0]?.t).slice(0, 300))
x11 = await as11(`select my_emails() e`)
check('my_emails lists what was sent about the account\'s bookings', x11.ok && ['booking_confirmed', 'booking_cancelled', 'refund_processed']
  .every((k) => x11.rows[0].e.some((e) => e.kind === k)), JSON.stringify(x11.rows?.[0]?.e?.map((e) => e.kind)))
x11 = await as11(`select my_emails() e`, [], U.bob)
check("… and nobody else's", x11.ok && x11.rows[0].e.length === 0)

// deleting the account
const live11 = await paid11(970, 972, 'user-browser-3', U.alice)
x11 = await as11(`select account_deletion_blockers() b`)
check('an upcoming stay is listed as blocking deletion', x11.ok && x11.rows[0].b.length === 1 && x11.rows[0].b[0].reference === live11.ref, JSON.stringify(x11.rows?.[0]?.b))
x11 = await rpc8(`delete from auth.users where id = $1`, [U.alice])
check('an account with an upcoming stay cannot be deleted (RVU01)', !x11.ok && x11.code === 'RVU01' && /upcoming stay/.test(x11.message), x11.code)
await rpc8(`select cancel_booking($1, null)`, [live11.ref], U.alice)
x11 = await as11(`select account_deletion_blockers() b`)
check('… a cancelled stay no longer blocks it', x11.ok && x11.rows[0].b.length === 0)
x11 = await rpc8(`delete from auth.users where id = $1`, [U.alice])
check('deleting the account removes the profile and saved cards', x11.ok && (await one(`select count(*)::int n from users where id = $1`, [U.alice])).n === 0
  && (await one(`select count(*)::int n from payment_methods where user_id = $1`, [U.alice])).n === 0, x11.message)
check('… and keeps the bookings for the hotel, unlinked from the account', (await one(`select count(*)::int n, count(user_id)::int linked from bookings where hold_group = $1`, [a11.group])).n === 1
  && (await one(`select count(user_id)::int linked from bookings where hold_group = $1`, [a11.group])).linked === 0)
await db.exec('rollback to savepoint user11')

// Deleting an account must not depend on the order its foreign keys fire in (the order they were created, which a
// pg_dump restore changes), so both orders are forced here by re-creating them.
{
  const keys = {
    profile: ['users', 'users_id_fkey', 'foreign key (id) references auth.users (id) on delete cascade'],
    created: ['bookings', 'bookings_created_by_fkey', 'foreign key (created_by) references auth.users (id) on delete set null'],
    updated: ['bookings', 'bookings_updated_by_fkey', 'foreign key (updated_by) references auth.users (id) on delete set null'],
  }
  /** The order auth.users fires them in: by trigger name, which ends in the trigger's oid. */
  const firing = async () => (await db.query(`select c.conname from pg_trigger t join pg_constraint c on c.oid = t.tgconstraint
    where t.tgrelid = 'auth.users'::regclass and t.tgtype & 8 = 8 and c.conname = any ($1) order by t.tgname collate "C"`,
    [Object.values(keys).map((k) => k[1])])).rows.map((r) => r.conname).join()
  const guest = '00000000-0000-4000-8000-00000000d011'
  for (const [label, order] of [['as migrated', ['profile', 'created', 'updated']], ['as restored', ['created', 'updated', 'profile']]]) {
    await db.exec('savepoint order11')
    const wanted = order.map((k) => keys[k][1]).join()
    // Names compare as text, so the order can come out wrong once when oids gain a digit: try again.
    for (let i = 0; i < 2 && (i === 0 || await firing() !== wanted); i++) {
      for (const k of order) {
        const [table, name, def] = keys[k]
        await db.exec(`alter table public.${table} drop constraint ${name}; alter table public.${table} add constraint ${name} ${def}`)
      }
    }
    check(`foreign keys fire in the order under test (${label})`, await firing() === wanted, await firing())
    await db.query(`insert into auth.users (id, email) values ($1, 'leaver@example.com')`, [guest])
    // As if the guest booked while signed in: user_id, created_by and updated_by are all theirs.
    const stay = await rpc8(`insert into bookings (hotel_id, room_id, user_id, guest_name, guest_email, check_in, check_out, status_id)
      values ($1, $2, $3, 'Leaver', 'leaver@example.com', current_date - 900, current_date - 898, 3) returning id, created_by, updated_by`,
      [ekoRoom.hotel_id, ekoRoom.id, guest], guest)
    check(`a guest's own booking is stamped with their id (${label})`, stay.ok && stay.rows[0].created_by === guest && stay.rows[0].updated_by === guest, stay.message)
    await db.exec('savepoint profile11')
    await db.query(`delete from public.users where id = $1`, [guest])
    const staffed = await one(`select user_id, created_by from bookings where id = $1`, [stay.rows?.[0]?.id])
    check(`losing only the profile unlinks the booking but keeps who made it (${label})`, !staffed.user_id && staffed.created_by === guest, JSON.stringify(staffed))
    await db.exec('rollback to savepoint profile11')
    const gone = await rpc8(`delete from auth.users where id = $1`, [guest])
    check(`an account with a past stay can be deleted (${label})`, gone.ok, gone.message)
    const kept = await one(`select user_id, created_by, updated_by, guest_name from bookings where id = $1`, [stay.rows?.[0]?.id])
    check(`… and its booking stays, unlinked (${label})`, kept?.guest_name === 'Leaver' && !kept.user_id && !kept.created_by && !kept.updated_by, JSON.stringify(kept))
    await db.exec('rollback to savepoint order11')
  }
}

// --- Stage 12: reviews and moderation -------------------------------------------------------
await db.exec('savepoint reviews12')
/** Like attempt, but keeps what succeeded (still as that role and user, so RLS and triggers apply). */
async function keep12(role, uid, sql, params = []) {
  await db.exec('savepoint k12')
  try {
    await db.exec(`set local role ${role}`)
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? ''])
    const r = await db.query(sql, params)
    await db.exec('reset role')
    await db.query(`select set_config('request.jwt.claim.sub', '', true)`)
    await db.exec('release savepoint k12')
    return { ok: true, rows: r.rows, affected: r.affected }
  } catch (e) {
    await db.exec('rollback to savepoint k12')
    return { ok: false, code: e.code, message: e.message }
  }
}
const group12 = '00000000-0000-4000-8000-00000000a012'
const stay12 = async (from, to, status = 3, group = group12) => (await db.query(
  `insert into bookings (hotel_id, room_id, user_id, guest_name, guest_email, check_in, check_out, status_id, hold_group)
   values ($1, $2, $3, 'Alice Guest', 'alice@example.com', current_date - $4::int, current_date - $5::int, $6, $7) returning id, reference`,
  [ekoRoom.hotel_id, ekoRoom.id, U.alice, from, to, status, group])).rows[0]
const r12a = await stay12(40, 38)
const r12b = await stay12(36, 34) // a second room of the same stay (same hold_group)
const write12 = (booking, rating = 4, title = 'Good stay', hotel = eko.id) => keep12('authenticated', U.alice,
  `insert into reviews (booking_id, hotel_id, user_id, rating, title, body, status) values ($1, $2, $3, $4, $5, 'Nice rooms', 'approved')
   returning id, status, hotel_id`, [booking, hotel, U.alice, rating, title])
let x12 = await write12(r12a.id, 4, 'Good stay', valletta.id)
check('a new review is pending, whatever status the guest sends', x12.ok && x12.rows[0].status === 'pending', x12.message)
check('… and takes its hotel from the booking', x12.ok && x12.rows[0].hotel_id === eko.id)
const rev12 = x12.rows[0].id
x12 = await write12(r12b.id)
check('rooms booked together get one review (23505)', !x12.ok && x12.code === '23505' && /already reviewed/.test(x12.message), x12.code)
x12 = await attempt('anon', null, `select id from reviews where id = $1`, [rev12])
check('anon does not see a pending review', x12.ok && x12.rows.length === 0)
x12 = await attempt('authenticated', U.bob, `select id from reviews where id = $1`, [rev12])
check('another guest does not see it either', x12.ok && x12.rows.length === 0)
x12 = await attempt('authenticated', U.alice, `select status from reviews where id = $1`, [rev12])
check('the author sees their own pending review', x12.ok && x12.rows[0]?.status === 'pending')
x12 = await attempt('authenticated', U.ekoAdmin, `select id from reviews where id = $1`, [rev12])
check("the hotel's admin sees it", x12.ok && x12.rows.length === 1)
x12 = await attempt('anon', null, `select review_count, rating_counts from hotels_full where id = $1`, [eko.id])
const before12 = x12.rows[0]
x12 = await keep12('authenticated', U.alice, `update reviews set status = 'approved' where id = $1`, [rev12])
check('a guest cannot approve their own review (42501)', !x12.ok && x12.code === '42501', x12.code)
x12 = await keep12('authenticated', U.bob, `update reviews set status = 'approved' where id = $1`, [rev12])
check('another guest cannot touch it', x12.ok && x12.affected === 0)
const vReview12 = await one(`insert into reviews (booking_id, hotel_id, user_id, rating, status) values ($1, $2, $3, 3, 'pending') returning id`,
  [vallettaBooking.id, valletta.id, U.bob])
{
  x12 = await keep12('authenticated', U.ekoAdmin, `update reviews set status = 'hidden' where id = $1`, [vReview12.id])
  check("a hotel admin cannot moderate another hotel's reviews", x12.ok && x12.affected === 0)
}
x12 = await keep12('authenticated', U.ekoAdmin, `update reviews set title = 'Edited by staff' where id = $1`, [rev12])
check("staff cannot change a guest's words (42501)", !x12.ok && x12.code === '42501', x12.code)
x12 = await keep12('authenticated', U.ekoAdmin, `update reviews set status = 'approved', moderation_note = 'Thanks!' where id = $1 returning moderated_by, moderated_at`, [rev12])
check("the hotel's admin approves it, stamped with who and when", x12.ok && x12.rows[0]?.moderated_by === U.ekoAdmin && !!x12.rows[0]?.moderated_at, x12.message)
x12 = await attempt('anon', null, `select id from reviews where id = $1`, [rev12])
check('approved: anon now sees it', x12.ok && x12.rows.length === 1)
x12 = await attempt('anon', null, `select review_count, rating_counts from hotels_full where id = $1`, [eko.id])
check('hotels_full counts it, with its star in rating_counts', x12.ok && x12.rows[0].review_count === before12.review_count + 1
  && Number(x12.rows[0].rating_counts['4']) === Number(before12.rating_counts['4']) + 1, JSON.stringify(x12.rows?.[0]))
x12 = await keep12('authenticated', U.alice, `update reviews set moderated_by = null, moderated_at = null where id = $1 returning moderated_by`, [rev12])
check('nobody rewrites the moderation stamp', x12.ok && x12.rows[0]?.moderated_by === U.ekoAdmin, JSON.stringify(x12.rows))
x12 = await keep12('authenticated', U.alice, `update reviews set booking_id = $2 where id = $1`, [rev12, r12b.id])
check('a review cannot move to another booking (42501)', !x12.ok && x12.code === '42501', x12.code)
x12 = await keep12('authenticated', U.alice, `update reviews set rating = 2, body = 'Changed my mind' where id = $1 returning status, moderation_note`, [rev12])
check('an edit by the author sends it back to pending and clears the note', x12.ok && x12.rows[0]?.status === 'pending' && x12.rows[0]?.moderation_note === null, x12.message)
x12 = await attempt('anon', null, `select review_count from hotels_full where id = $1`, [eko.id])
check('… and it leaves the public summary until approved again', x12.ok && x12.rows[0].review_count === before12.review_count)
x12 = await keep12('authenticated', U.main, `update reviews set status = 'hidden', moderation_note = 'Off-topic' where id = $1 returning status`, [rev12])
check('the main admin can hide any review', x12.ok && x12.rows[0]?.status === 'hidden', x12.message)
x12 = await attempt('authenticated', U.alice, `select status, moderation_note from reviews where id = $1`, [rev12])
check('the author still sees a hidden review, with the note', x12.ok && x12.rows[0]?.status === 'hidden' && x12.rows[0]?.moderation_note === 'Off-topic')
x12 = await keep12('authenticated', U.alice, `update reviews set status = 'pending' where id = $1`, [rev12])
check('… but cannot un-hide it by changing the status (42501)', !x12.ok && x12.code === '42501', x12.code)
x12 = await attempt('anon', null, `insert into reviews (booking_id, hotel_id, rating) values ($1, $2, 5)`, [r12a.id, eko.id])
check('anon cannot write reviews', !x12.ok && x12.code === '42501', x12.code)
x12 = await attempt('authenticated', U.alice, `insert into reviews (booking_id, hotel_id, user_id, rating, title) values ($1, $2, $3, 5, $4)`,
  [r12a.id, eko.id, U.alice, 'x'.repeat(121)])
check('titles are capped at 120 characters', !x12.ok && ['23514', '23505'].includes(x12.code), x12.code)
const up12 = await stay12(-5, -7, 2, null) // an upcoming stay
x12 = await write12(up12.id)
check('an upcoming stay cannot be reviewed', !x12.ok && x12.code === '42501', x12.code)
x12 = await attempt('authenticated', U.alice, `select my_reviews() r`)
check("my_reviews lists the guest's reviews with the stay they belong to", x12.ok && x12.rows[0].r.every((v) => v.hotel.id === eko.id)
  && x12.rows[0].r.some((v) => v.id === rev12 && v.stay_reference === [r12a.reference, r12b.reference].sort()[0] && v.status === 'hidden'), JSON.stringify(x12.rows?.[0]?.r))
x12 = await attempt('authenticated', U.bob, `select my_reviews() r`)
check("… and nobody else's", x12.ok && x12.rows[0].r.length === 1 && x12.rows[0].r[0].hotel.id === valletta.id)
x12 = await attempt('anon', null, `select my_reviews()`)
check('anon cannot call my_reviews', !x12.ok && x12.code === '42501', x12.code)
x12 = await keep12('authenticated', U.alice, `delete from reviews where id = $1`, [rev12])
check('the author can delete their review', x12.ok && x12.affected === 1)
await db.exec('rollback to savepoint reviews12')

// --- Guest updates: past stays, room reviews, site content ------------------------------------------
let past = await attempt('anon', null, `select complete_past_stays() n`)
check('guests cannot run the past-stays sweep (server only)', !past.ok && past.code === '42501', past.code)
await db.query(`update bookings set check_in = current_date - 3, check_out = current_date - 1 where id = (select id from bookings where status_id = 2 and checked_in_at is null and check_out >= current_date order by created_at limit 1)`).catch(() => {})
const pastBefore = (await one(`select count(*)::int n from bookings where status_id = 2 and check_out < current_date`)).n
check('… the server (service role) may', (await attempt('service_role', null, `select complete_past_stays() n`)).ok)
// For real, as the server's job does (attempt() rolls back what it did):
past = await one(`select complete_past_stays() n`)
check('the sweep checks out every confirmed stay whose check-out day has passed', past.n === pastBefore && pastBefore > 0
  && (await one(`select count(*)::int n from bookings where status_id = 2 and check_out < current_date`)).n === 0, JSON.stringify({ past, pastBefore }))
check('… and running it again changes nothing', (await one(`select complete_past_stays() n`)).n === 0)

check('every review carries the room type of its stay', (await one(`select count(*)::int n from reviews r join bookings b on b.id = r.booking_id where r.room_type_id is null and b.room_id is not null`)).n === 0)
const rv = await one(`select id, room_type_id from reviews where room_type_id is not null limit 1`)
if (rv) {
  await db.query(`update reviews set room_type_id = null where id = $1`, [rv.id])
  check('… and keeps it when the review changes', (await one(`select room_type_id from reviews where id = $1`, [rv.id])).room_type_id === rv.room_type_id)
}

let sc = await attempt('authenticated', U.main, `insert into hotel_site_content (hotel_id, content) values ($1, '{"hero_subtitle": "Two lines", "hero_images": ["https://img.example.com/a.jpg"]}') returning hotel_id`, [valletta.id])
check('owners and managers save their hotel site\'s words and photos', sc.ok, sc.message)
await db.query(`insert into hotel_site_content (hotel_id, content) values ($1, '{"hero_subtitle": "Two lines"}') on conflict (hotel_id) do update set content = excluded.content`, [valletta.id])
sc = await attempt('anon', null, `select content->>'hero_subtitle' s from hotel_site_content where hotel_id = $1`, [valletta.id])
check('… anyone reads a public hotel\'s site content', sc.ok && sc.rows[0]?.s === 'Two lines', JSON.stringify(sc))
sc = await attempt('authenticated', U.alice, `update hotel_site_content set content = '{}' where hotel_id = $1 returning hotel_id`, [valletta.id])
check('… a guest cannot change it', !sc.ok || sc.rows.length === 0)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"unknown_key": "x"}' where hotel_id = $1`, [valletta.id])
check('… unknown fields are refused (23514)', !sc.ok && sc.code === '23514', sc.code)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"about_image": "javascript:alert(1)"}' where hotel_id = $1`, [valletta.id])
check('… photos must be https or a file uploaded for this hotel', !sc.ok && sc.code === '23514', sc.code)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = jsonb_build_object('about_image', $1::text || '/site/0f8fad5b-d9cb-469f-a165-70867728950e.webp') where hotel_id = $1 returning hotel_id`, [valletta.id])
check('… an uploaded photo path of this hotel is fine', sc.ok && sc.rows.length === 1, sc.message)
// Hotel brand colours (20261218090000): readable #rrggbb only.
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"brand_color": "#1d4ed8", "brand_color_dark": "#3b82f6"}' where hotel_id = $1 returning hotel_id`, [valletta.id])
check('… a readable brand colour (and a dark-mode one) is saved', sc.ok && sc.rows.length === 1, sc.message)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"brand_color": "#fde047"}' where hotel_id = $1`, [valletta.id])
check('… a colour too light for white button text is refused (23514)', !sc.ok && sc.code === '23514', sc.code)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"brand_color_dark": "#0f172a"}' where hotel_id = $1`, [valletta.id])
check('… a dark-mode colour that vanishes on dark cards is refused', !sc.ok && sc.code === '23514', sc.code)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"brand_color": "#1D4ED8"}' where hotel_id = $1`, [valletta.id])
check('… colours are lower-case #rrggbb only', !sc.ok && sc.code === '23514', sc.code)
sc = await attempt('authenticated', U.main, `update hotel_site_content set content = '{"brand_color": "red; background:url(x)"}' where hotel_id = $1`, [valletta.id])
check('… anything that is not a colour is refused', !sc.ok && sc.code === '23514', sc.code)


// --- Stage 13: notifications ----------------------------------------------------------------------
await db.exec('savepoint notify13')
await db.exec('delete from notifications') // earlier sections raised some; start from an empty inbox
const inbox13 = async (uid, kind) => (await db.query(`select * from notifications where user_id = $1 and ($2::text is null or kind = $2) order by created_at`,
  [uid, kind ?? null])).rows
const g13 = { name: 'Alice Guest', email: 'alice@example.com', phone: '+1 415 555 0100' }
const paid13 = async (from, to, rooms, client, sub = U.alice) => {
  const h = (await hold8(from, to, rooms, rooms, [], client, sub)).v
  const p = (await pay10(h.hold_group, client, g13, [], sub)).v
  return { h, p }
}

// confirmed
let n13 = await paid13(1000, 1002, 2, 'notify-browser-1')
await confirm10(n13.p.reference, n13.p.amount_subunit)
const ref13 = n13.h.references[0]
let mine13 = await inbox13(U.alice, 'booking_confirmed')
check('a confirmed booking notifies the guest once for all its rooms', mine13.length === 1 && mine13[0].recipient === 'guest'
  && mine13[0].link === `/booking/${mine13[0].booking_reference}` && n13.h.references.includes(mine13[0].booking_reference), JSON.stringify(mine13.map((x) => x.booking_reference)))
check('… tagged with its source, and no toast (the checkout page already says so)', mine13[0]?.source === 'db:bookings.confirmed' && mine13[0]?.metadata?.suppress_toast === true)
let staff13 = await inbox13(U.main, 'booking_confirmed')
check('… and the main admin', staff13.length === 1 && staff13[0].recipient === 'staff' && /Alice Guest booked 2 rooms/.test(staff13[0].body) && !staff13[0].metadata.suppress_toast, staff13[0]?.body)
check("… but not a hotel admin of another hotel", (await inbox13(U.ekoAdmin)).length === 0)

// reading and marking read
let x13 = await attempt('authenticated', U.alice, `select id, kind from notifications`)
check('a guest reads their own notifications', x13.ok && x13.rows.length === 1)
x13 = await attempt('authenticated', U.bob, `select id from notifications`)
check("… nobody else's", x13.ok && x13.rows.length === 0)
x13 = await attempt('anon', null, `select id from notifications`)
check('anon cannot read notifications', !x13.ok && x13.code === '42501', x13.code)
x13 = await keep12('authenticated', U.alice, `update notifications set read_at = now() where id = $1`, [mine13[0].id])
check('a guest marks their notification read', x13.ok && x13.affected === 1)
x13 = await attempt('authenticated', U.alice, `update notifications set title = 'Hacked' where id = $1`, [mine13[0].id])
check('… but cannot change what it says (42501)', !x13.ok && x13.code === '42501', x13.code)
x13 = await attempt('authenticated', U.bob, `update notifications set read_at = now() where id = $1`, [mine13[0].id])
check("… or mark someone else's", x13.ok && x13.affected === 0)
x13 = await attempt('authenticated', U.alice, `insert into notifications (user_id, recipient, kind, title, source, dedupe_key) values ($1, 'guest', 'booking_confirmed', 'Fake', 'db:x.y', 'fake')`, [U.alice])
check('nobody writes notifications from the browser (42501)', !x13.ok && x13.code === '42501', x13.code)

// cancelled by the guest: they get it without a toast (they did it), staff get it with one
await rpc8(`select cancel_booking($1, null)`, [ref13], U.alice)
mine13 = await inbox13(U.alice, 'booking_cancelled')
check('a cancellation notifies the guest, without a toast when they cancelled it themselves', mine13.length === 1 && mine13[0].metadata.suppress_toast === true
  && mine13[0].actor_id === U.alice && /cancelled by you/.test(mine13[0].body), JSON.stringify(mine13[0]?.metadata))
staff13 = await inbox13(U.main, 'booking_cancelled')
check('… and staff, with a toast', staff13.length === 1 && !staff13[0].metadata.suppress_toast && /cancelled by the guest/.test(staff13[0].body), staff13[0]?.body)

// refund processed
const f13 = (await rpc8(`select coalesce(jsonb_agg(c), '[]') from claim_refunds(10) c`)).v
for (const f of f13) await rpc8(`select update_refund($1, 'processed', 'rf_13')`, [f.reference])
const refunds13 = (await db.query(`select count(*)::int n from refunds where booking_reference = any($1)`, [n13.h.references])).rows[0].n
check('each processed refund notifies the guest and staff', refunds13 > 0 && (await inbox13(U.alice, 'refund_processed')).length === refunds13
  && (await inbox13(U.main, 'refund_processed')).length === refunds13, `${refunds13} ${f13.length}`)

// payment failed, and abandoned (no notice)
n13 = await paid13(1010, 1011, 1, 'notify-browser-2')
await rpc8(`select fail_payment($1, 'failed', 'Declined by the bank')`, [n13.p.reference])
mine13 = await inbox13(U.alice, 'payment_failed')
check('a declined payment notifies the guest (no toast: the page shows it) and staff', mine13.length === 1 && mine13[0].metadata.suppress_toast === true
  && /Declined by the bank/.test(mine13[0].body) && (await inbox13(U.main, 'payment_failed')).length === 1, mine13[0]?.body)
const ab13 = (await pay10(n13.h.hold_group, 'notify-browser-2', g13, [], U.alice)).v
await rpc8(`select fail_payment($1, 'abandoned')`, [ab13.reference])
check('… closing the payment window is not a failure', (await inbox13(U.alice, 'payment_failed')).length === 1)

// holds that run out after the guest started paying
x13 = await attempt('authenticated', U.alice, `select sweep_expired_holds()`)
check('only the server runs the hold sweep', !x13.ok && x13.code === '42501', x13.code)
await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [n13.h.hold_group])
const quiet13 = (await hold8(1020, 1021, 1, 1, [], 'notify-browser-3', U.alice)).v // never paid
await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [quiet13.hold_group])
const rel13 = await paid13(1030, 1031, 1, 'notify-browser-4')
await rpc8(`select release_hold($1, $2)`, [rel13.h.hold_group, 'notify-browser-4'], U.alice)
await db.query(`update bookings set hold_expires_at = now() - interval '1 minute' where hold_group = $1`, [rel13.h.hold_group])
x13 = await rpc8(`select sweep_expired_holds()`)
mine13 = await inbox13(U.alice, 'hold_expired')
check('an expired hold the guest had started paying for is notified once', x13.ok && x13.v === 1 && mine13.length === 1
  && mine13[0].booking_reference === n13.h.references[0] && mine13[0].source === 'job:holds.sweep', `${x13.v} ${x13.message ?? ''} ${JSON.stringify(mine13.map((m) => m.booking_reference))}`)
check('… holds never paid for, or released by the guest, stay silent', !mine13.some((m) => [quiet13.references[0], rel13.h.references[0]].includes(m.booking_reference)))
check('… staff hear about it too', (await inbox13(U.main, 'hold_expired')).length === 1)
check('… and a second sweep adds nothing', (await rpc8(`select sweep_expired_holds()`)).v === 0)

// staff settings: the main admin decides; a hotel admin only reads their own row
x13 = await keep12('authenticated', U.ekoAdmin, `insert into staff_notification_settings (admin_id, kind, enabled) values ($1, 'review_pending', false)`, [U.ekoAdmin])
check('a hotel admin cannot change notification settings (42501)', !x13.ok && x13.code === '42501', x13.code)
x13 = await keep12('authenticated', U.main, `insert into staff_notification_settings (admin_id, kind, enabled, updated_by) values ($1, 'review_pending', false, $2)`, [U.ekoAdmin, U.main])
check('the main admin switches an event off for a hotel admin', x13.ok && x13.affected === 1, x13.message)
x13 = await attempt('authenticated', U.ekoAdmin, `select kind, enabled from staff_notification_settings`)
check('… who sees their own settings', x13.ok && x13.rows.length === 1 && x13.rows[0].enabled === false)
x13 = await keep12('authenticated', U.main, `insert into staff_notification_settings (admin_id, kind, enabled) values ($1, 'review_published', true)`, [U.ekoAdmin])
check('guest-only events are not staff settings (23514)', !x13.ok && x13.code === '23514', x13.code)

// reviews: waiting → staff (as their settings say); published → the guest
const stay13 = (await db.query(`insert into bookings (hotel_id, room_id, user_id, guest_name, guest_email, check_in, check_out, status_id, hold_group)
  values ($1, $2, $3, 'Alice Guest', 'alice@example.com', current_date - 30, current_date - 28, 3, gen_random_uuid()) returning id`, [ekoRoom.hotel_id, ekoRoom.id, U.alice])).rows[0]
x13 = await keep12('authenticated', U.alice, `insert into reviews (booking_id, hotel_id, user_id, rating, title) values ($1, $2, $3, 4, 'Nice') returning id`, [stay13.id, eko.id, U.alice])
const rev13 = x13.rows?.[0]?.id
check('a new review notifies staff who have it switched on', (await inbox13(U.main, 'review_pending')).length === 1
  && (await inbox13(U.ekoAdmin, 'review_pending')).length === 0, x13.message)
await keep12('authenticated', U.main, `update staff_notification_settings set enabled = true where admin_id = $1 and kind = 'review_pending'`, [U.ekoAdmin])
await keep12('authenticated', U.alice, `update reviews set body = 'Better than I said' where id = $1`, [rev13])
staff13 = await inbox13(U.ekoAdmin, 'review_pending')
check('… switched back on, an edit reaches the hotel admin', staff13.length === 1 && staff13[0].title === 'Edited review to check', JSON.stringify(staff13.map((x) => x.title)))
await keep12('authenticated', U.ekoAdmin, `update reviews set status = 'approved', moderation_note = 'Thank you!' where id = $1`, [rev13])
mine13 = await inbox13(U.alice, 'review_published')
check('publishing a review tells its author, with the note and a link to the hotel', mine13.length === 1 && /Thank you!/.test(mine13[0].body)
  && mine13[0].link === '/hotels/eko-bay-suites' && mine13[0].actor_id === U.ekoAdmin, JSON.stringify(mine13[0]))

// bookings without an account notify no guest
const before13 = (await db.query(`select count(*)::int n from notifications where recipient = 'guest'`)).rows[0].n
const anon13 = (await hold8(1040, 1041, 1, 1, [], 'notify-browser-5')).v
const anonPay13 = (await pay10(anon13.hold_group, 'notify-browser-5', { name: 'Walk In', email: 'walkin@example.com', phone: '+1 415 555 0199' })).v
await confirm10(anonPay13.reference, anonPay13.amount_subunit)
check('a booking made without signing in notifies staff only', (await db.query(`select count(*)::int n from notifications where recipient = 'guest'`)).rows[0].n === before13
  && (await db.query(`select count(*)::int n from notifications where user_id = $2 and booking_reference = $1`, [anon13.references[0], U.main])).rows[0].n === 1)

const pub13 = await one(`select exists (select 1 from pg_publication where pubname = 'supabase_realtime') p,
  exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'notifications') t`)
check('notifications are published to Realtime (when Realtime exists)', !pub13.p || pub13.t)
await db.exec('rollback to savepoint notify13')

// --- Stage 14a: admin operations -------------------------------------------------------------------
await db.exec('savepoint admin14')
const room14 = await one(`select r.id, r.room_number, t.max_adults from rooms r join room_types t on t.id = r.room_type_id
  where r.hotel_id = $1 and r.status = 'available' and r.is_active and t.is_active order by r.room_number limit 1`, [valletta.id])
const desk14 = (uid, from, to, extra = {}) => keep12('authenticated', uid,
  `select admin_create_booking($1, current_date + $2::int, current_date + $3::int, $4, $5::smallint[], $6, $7, $8, $9) as b`,
  [room14.id, from, to, extra.adults ?? 1, extra.ages ?? '{}', extra.name ?? 'Walk In', extra.email ?? 'walkin@example.com', '+356 2100 0000', extra.user ?? null])

let d14 = await desk14(U.ekoAdmin, 1200, 1202)
check("a hotel admin can't book another hotel's room at the desk (P0002)", !d14.ok && d14.code === 'P0002', d14.code)
d14 = await attempt('anon', null, `select admin_create_booking($1, current_date + 1200, current_date + 1202, 1)`, [room14.id])
check('anon cannot call the desk booking function (42501)', !d14.ok && d14.code === '42501', d14.code)
d14 = await desk14(U.main, 1200, 1202, { user: U.alice, name: 'Alice Guest', email: 'Alice@Example.com' })
const b14 = d14.rows?.[0]?.b
check('staff book a room at the desk', d14.ok && /^RV-/.test(b14?.reference) && Number(b14.total) > 0, d14.message)
const row14 = await one(`select * from bookings where id = $1`, [b14?.id])
check('… confirmed, pay at the hotel, unpaid, linked to the guest, made by that staff member', row14?.status_id === 2 && row14.payment_method === 'pay_at_hotel'
  && row14.payment_status === 'unpaid' && !!row14.confirmed_at && row14.user_id === U.alice && row14.created_by === U.main
  && row14.guest_email === 'alice@example.com' && row14.hold_expires_at === null, JSON.stringify(row14).slice(0, 300))
const mail14 = await one(`select count(*)::int n from email_outbox where booking_reference = $1 and kind = 'booking_confirmed'`, [b14?.reference])
check('… the confirmation email is queued', mail14.n === 1, String(mail14.n))
let log14 = (await db.query(`select * from booking_status_logs where booking_id = $1 order by id`, [b14?.id])).rows
check('… and the status log says it was made by staff', log14.length === 1 && log14[0].from_status === null && log14[0].to_status === 'confirmed'
  && log14[0].actor_kind === 'staff' && log14[0].actor_id === U.main, JSON.stringify(log14))

d14 = await desk14(U.main, 1201, 1203)
check("the same room can't be booked twice for a night (RVB01)", !d14.ok && d14.code === 'RVB01', d14.code)
d14 = await desk14(U.main, -1, 1)
check('… or from a past date (22023)', !d14.ok && d14.code === '22023', d14.code)
d14 = await desk14(U.main, 1210, 1211, { adults: room14.max_adults + 1 })
check('… or for more adults than the room takes (22023)', !d14.ok && d14.code === '22023' && /adults/.test(d14.message), d14.message)
d14 = await desk14(U.main, 1210, 1211, { email: 'not-an-email' })
check('… or without a valid email (22023)', !d14.ok && d14.code === '22023' && /email/.test(d14.message), d14.message)

// room blocks
let k14 = await keep12('authenticated', U.main, `insert into room_blocks (hotel_id, room_id, starts_on, ends_on, reason)
  values ($1, $2, current_date + 1201, current_date + 1205, 'Painting')`, [valletta.id, room14.id])
check("a block can't cover nights a booking has (RVR02)", !k14.ok && k14.code === 'RVR02' && k14.message.includes(b14?.reference), k14.message)
k14 = await keep12('authenticated', U.main, `insert into room_blocks (hotel_id, room_id, starts_on, ends_on, reason, created_by)
  values ($1, $2, current_date + 1220, current_date + 1225, 'Painting', $3) returning created_by`, [valletta.id, room14.id, U.ekoAdmin])
check('staff block free nights (stamped with who made it, whatever the caller sends)', k14.ok && k14.rows[0].created_by === U.main, k14.message ?? JSON.stringify(k14.rows))
d14 = await desk14(U.main, 1222, 1223)
check("… which then can't be booked at the desk (RVB01)", !d14.ok && d14.code === 'RVB01', d14.code)
k14 = await attempt('authenticated', U.ekoAdmin, `insert into room_blocks (hotel_id, room_id, starts_on, ends_on) values ($1, $2, current_date + 1230, current_date + 1231)`,
  [valletta.id, room14.id])
check("… and a hotel admin can't block another hotel's room (42501)", !k14.ok && k14.code === '42501', k14.code)

// --- Calendar sync (iCal): dates taken on Airbnb, Booking.com… ---------------------------------------------
await db.exec('savepoint ical')
{
  const svc = async (sql, params = []) => { const r = await keep12('service_role', null, sql, params); if (!r.ok) throw new Error(r.message); return r.rows }
  const iso = async (n) => (await one(`select (current_date + $1::int)::text d`, [n])).d
  const ev = async (from, to, kind = 'reserved') => ({ starts_on: await iso(from), ends_on: await iso(to), kind })
  const pull = async (feed, events, error = null) => (await svc(`select apply_calendar_import($1, $2::jsonb, $3) r`, [feed, events && JSON.stringify(events), error]))[0].r
  const free = async (from, to) => (await one(`select app.room_is_free($1, current_date + $2::int, current_date + $3::int) f`, [room14.id, from, to])).f
  const addFeed = (uid, url, name = 'Airbnb') => keep12('authenticated', uid, `insert into calendar_feeds (hotel_id, room_id, name, url) values ($1, $2, $3, $4) returning id`, [valletta.id, room14.id, name, url])
  const notes = async (kind) => (await one(`select count(*)::int n from notifications where kind = $1 and user_id = $2`, [kind, U.main])).n

  let f = await addFeed(U.ekoAdmin, 'https://www.airbnb.com/calendar/ical/1.ics?s=a')
  check("ical: another hotel's staff can't add a calendar to the room (42501)", !f.ok && f.code === '42501', f.code)
  f = await addFeed(U.main, 'http://www.airbnb.com/calendar/ical/1.ics')
  check('ical: a calendar link must be https (23514)', !f.ok && f.code === '23514', f.code)
  f = await addFeed(U.main, 'https://www.airbnb.com/calendar/ical/1.ics?s=a')
  check('ical: staff who edit the hotel add one', f.ok, f.message)
  const feed = f.rows[0].id
  f = await addFeed(U.main, 'https://www.airbnb.com/calendar/ical/1.ics?s=a')
  check('ical: … not the same link twice for a room (23505)', !f.ok && f.code === '23505', f.code)
  f = await attempt('authenticated', U.main, `select url from calendar_feeds`)
  check("ical: nobody reads the link back: it opens the other site's calendar (42501)", !f.ok && f.code === '42501', f.code)
  f = await attempt('authenticated', U.main, `select apply_calendar_import($1, '[]'::jsonb)`, [feed])
  check('ical: only the server imports (42501)', !f.ok && f.code === '42501', f.code)
  f = await attempt('authenticated', U.main, `insert into calendar_events (feed_id, hotel_id, room_id, starts_on, ends_on, kind) values ($1, $2, $3, current_date, current_date + 1, 'reserved')`, [feed, valletta.id, room14.id])
  check('ical: … and nobody writes dates by hand (42501)', !f.ok && f.code === '42501', f.code)

  check('ical: the nights are free before the import', await free(1500, 1505))
  let r = await pull(feed, [await ev(1500, 1503), await ev(-9, -5)])
  check('ical: an import keeps upcoming dates only', r.events === 1 && r.clashes === 0, JSON.stringify(r))
  check("ical: … which can't be booked here; the check-out day still can", !(await free(1502, 1504)) && await free(1503, 1505) && await free(1498, 1500))
  let d = await desk14(U.main, 1501, 1502)
  check('ical: … nor at the desk (RVB01)', !d.ok && d.code === 'RVB01', d.code)
  await pull(feed, null, 'The calendar site took too long to answer')
  check("ical: a feed that can't be read keeps its dates", !(await free(1500, 1503)))
  check('ical: … and says nothing for the first 3 hours', await notes('calendar_failed') === 0)
  await db.query(`update calendar_feeds set failing_since = now() - interval '4 hours' where id = $1`, [feed])
  await pull(feed, null, 'The calendar site took too long to answer'); await pull(feed, null, 'Still down')
  check('ical: … then tells staff once', await notes('calendar_failed') === 1)
  await pull(feed, [await ev(1510, 1512)])
  check('ical: the next good read replaces the dates and clears the error', await free(1500, 1503) && !(await free(1510, 1512))
    && (await one(`select last_error e from calendar_feeds where id = $1`, [feed])).e === null)
  await pull(feed, [])
  check('ical: an empty calendar frees everything', await free(1510, 1512))

  d = await desk14(U.main, 1520, 1523)
  check('ical: a booking is made here', d.ok, d.message)
  const booked = d.rows[0].b
  r = await pull(feed, [await ev(1520, 1523, 'closed')])
  check('ical: our own stay read back as closed dates is no double booking', r.clashes === 0 && await notes('calendar_clash') === 0, JSON.stringify(r))
  r = await pull(feed, [await ev(1522, 1525, 'closed')])
  check('ical: closed dates that go past our stay are', r.clashes === 1 && await notes('calendar_clash') === 1, JSON.stringify(r))
  r = await pull(feed, [await ev(1520, 1523)])
  await pull(feed, [await ev(1520, 1523)])
  check('ical: a reservation over our booking is, and staff hear once', r.clashes === 1 && await notes('calendar_clash') === 2, `${JSON.stringify(r)} ${await notes('calendar_clash')}`)
  let s = (await keep12('authenticated', U.main, `select room_calendar_sync($1) s`, [room14.id])).rows[0].s
  check('ical: the card shows the clash with its booking, and the site but not the link', s.events.length === 1 && s.events[0].clash?.reference === booked.reference
    && s.feeds[0].host === 'www.airbnb.com' && !JSON.stringify(s).includes('1.ics') && s.link === null, JSON.stringify(s))
  f = await attempt('authenticated', U.ekoAdmin, `select room_calendar_sync($1)`, [room14.id])
  check("ical: another hotel's staff can't see it (P0002)", !f.ok && f.code === 'P0002', f.code)
  f = await attempt('authenticated', U.alice, `select id from calendar_events`)
  check('ical: guests see no imported dates', f.ok && f.rows.length === 0, f.message)

  // front desk sees the card but not the link, and changes nothing
  await db.exec('savepoint ical_desk')
  const org = (await one(`select organization_id o from hotels where id = $1`, [valletta.id])).o
  await db.query(`delete from memberships where user_id = $1`, [U.ekoAdmin])
  await db.query(`insert into memberships (user_id, organization_id, role, all_properties) values ($1, $2, 'front_desk', true)`, [U.ekoAdmin, org])
  f = await attempt('authenticated', U.ekoAdmin, `select room_calendar_sync($1) s`, [room14.id])
  check('ical: front desk sees the dates, without the link', f.ok && f.rows[0].s.events.length === 1 && f.rows[0].s.link === null, f.message)
  f = await attempt('authenticated', U.ekoAdmin, `select room_calendar_link($1)`, [room14.id])
  check("ical: … and can't share the calendar (42501)", !f.ok && f.code === '42501', f.code)
  f = await attempt('authenticated', U.ekoAdmin, `delete from calendar_feeds where id = $1 returning id`, [feed])
  check('ical: … nor remove a feed', f.ok && f.rows.length === 0, f.message)
  await db.exec('rollback to savepoint ical_desk')

  // export
  const link = async (renew = false) => (await keep12('authenticated', U.main, `select room_calendar_link($1, $2) t`, [room14.id, renew])).rows[0].t
  const token = await link()
  check('ical: a room has one link, kept until it is replaced', /^[0-9a-f]{64}$/.test(token) && await link() === token)
  const out = async (t) => (await svc(`select room_calendar_export($1) x`, [t]))[0].x
  await keep12('authenticated', U.main, `insert into room_blocks (hotel_id, room_id, starts_on, ends_on, reason) values ($1, $2, current_date + 1540, current_date + 1542, 'Painting')`, [valletta.id, room14.id])
  await pull(feed, [await ev(1550, 1552)])
  const held = (await hold8(1560, 1561, 1, 1, [], 'ical-browser')).v
  let x = await out(token)
  const has = async (n) => { const day = await iso(n); return x.events.some((e) => e.starts_on === day) }
  check('ical: the export has our stays and blocks', await has(1520) && await has(1540), JSON.stringify(x))
  check('ical: … never dates imported from another site, nor unpaid holds', !(await has(1550)) && !(await has(1560)), `${!!held}`)
  check('ical: … and no guest, reference or reason', !/walk|RV-|Painting|@/i.test(JSON.stringify(x.events)))
  const next = await link(true)
  check('ical: a new link stops the old one', next !== token && await out(token) === null && (await out(next))?.events.length === x.events.length)
  f = await attempt('authenticated', U.main, `select room_calendar_export($1)`, [next])
  check('ical: only the server reads the export (42501)', !f.ok && f.code === '42501', f.code)

  // whose turn it is
  await db.query(`update calendar_feeds set last_tried_at = now() - interval '20 minutes'`)
  const claimed = await svc(`select * from claim_calendar_feeds()`)
  check('ical: a due feed is claimed once', claimed.length === 1 && claimed[0].id === feed && (await svc(`select * from claim_calendar_feeds()`)).length === 0
    && (await svc(`select * from claim_calendar_feeds(1, $1)`, [feed])).length === 0)
  for (const n of [2, 3, 4, 5]) await addFeed(U.main, `https://example.com/${n}.ics`, `Site ${n}`)
  f = await addFeed(U.main, 'https://example.com/6.ics')
  check('ical: a room follows at most 5 calendars (RVI01)', !f.ok && f.code === 'RVI01', f.code)
  await keep12('authenticated', U.main, `delete from calendar_feeds where id = $1`, [feed])
  check('ical: removing a feed frees its dates', await free(1550, 1552))
}
await db.exec('rollback to savepoint ical')

// status changes are logged
k14 = await keep12('authenticated', U.main, `update bookings set checked_in_at = now() where id = $1 returning updated_by`, [b14?.id])
log14 = (await db.query(`select * from booking_status_logs where booking_id = $1 order by id`, [b14?.id])).rows
check('checking in is logged (confirmed → checked in) and stamps updated_by', k14.ok && k14.rows[0].updated_by === U.main && log14.length === 2
  && log14[1].from_status === 'confirmed' && log14[1].to_status === 'checked_in', k14.message ?? JSON.stringify(log14.map((l) => [l.from_status, l.to_status])))
k14 = await attempt('authenticated', U.main, `select count(*)::int n from booking_status_logs where booking_id = $1`, [b14?.id])
check("staff read their hotels' status log", k14.ok && k14.rows[0].n === 2)
k14 = await attempt('authenticated', U.ekoAdmin, `select count(*)::int n from booking_status_logs where booking_id = $1`, [b14?.id])
check("… other hotels' staff don't", k14.ok && k14.rows[0].n === 0)
k14 = await attempt('authenticated', U.alice, `select count(*)::int n from booking_status_logs`)
check('… nor guests', k14.ok && k14.rows[0].n === 0)
k14 = await attempt('authenticated', U.main, `insert into booking_status_logs (booking_id, hotel_id, booking_reference, to_status, actor_kind)
  values ($1, $2, 'RV-FAKE', 'cancelled', 'staff')`, [b14?.id, valletta.id])
check('nobody writes the status log directly (42501)', !k14.ok && k14.code === '42501', k14.code)
const hold14 = (await hold8(1300, 1301, 1, 1, [], 'admin14-browser')).v
await rpc8(`select release_hold($1, $2)`, [hold14.hold_group, 'admin14-browser'])
check('released online holds are not logged (they never were stays)',
  (await one(`select count(*)::int n from booking_status_logs where booking_reference = any($1)`, [hold14.references])).n === 0)

// money taken at the desk
const pay14 = (uid, amount, method = 'cash') => keep12('authenticated', uid, `select admin_record_payment($1, $2, $3) as p`, [b14?.id, amount, method])
k14 = await pay14(U.main, 10, 'cheque')
check('a desk payment needs cash, card or transfer (22023)', !k14.ok && k14.code === '22023', k14.code)
k14 = await pay14(U.main, Number(row14.total) + 1)
check("… and can't be more than is owed (22023)", !k14.ok && k14.code === '22023' && /still owed/.test(k14.message), k14.message)
k14 = await pay14(U.ekoAdmin, 10)
check("… nor be recorded by another hotel's staff (P0002)", !k14.ok && k14.code === 'P0002', k14.code)
k14 = await pay14(U.main, 10)
check('staff record part of the bill', k14.ok && Number(k14.rows[0].p.paid) === 10 && k14.rows[0].p.payment_status === 'unpaid', k14.message ?? JSON.stringify(k14.rows))
k14 = await pay14(U.main, Number(row14.total) - 10, 'card')
check('… then the rest, and the booking is paid', k14.ok && Number(k14.rows[0].p.owed) === 0
  && (await one(`select payment_status from bookings where id = $1`, [b14?.id])).payment_status === 'paid', k14.message ?? JSON.stringify(k14.rows))
k14 = await pay14(U.main, 1)
check('… after which nothing more can be taken (RVP03)', !k14.ok && k14.code === 'RVP03', k14.code)
const led14 = (await db.query(`select provider, method, recorded_by, attempt_id from payment_transactions where booking_reference = $1 order by created_at, method desc`, [b14?.reference])).rows
check('desk payments are ledger rows that say how and who', led14.length === 2 && led14.every((l) => l.provider === 'desk' && l.attempt_id === null && l.recorded_by === U.main)
  && led14.some((l) => l.method === 'cash') && led14.some((l) => l.method === 'card'), JSON.stringify(led14))
k14 = await rpc8(`insert into payment_transactions (hotel_id, booking_reference, kind, amount, currency, provider) values ($1, 'RV-X', 'payment', 5, 'EUR', 'paystack')`, [valletta.id])
check('an online ledger row still needs its payment attempt (23514)', !k14.ok && k14.code === '23514', k14.code)

// staff correct a guest's details
const guest14 = (uid, patch, who = U.alice) => keep12('authenticated', uid, `select admin_update_guest($1, $2::jsonb) as g`, [who, JSON.stringify(patch)])
await db.query(`update bookings set user_id = null where user_id = $1 and hotel_id = $2`, [U.bob, eko.id])
k14 = await guest14(U.ekoAdmin, { city: 'Lagos' }, U.bob)
check("a hotel admin can't edit a guest who never booked their hotel (P0002)", !k14.ok && k14.code === 'P0002', k14.code)
k14 = await guest14(U.main, { city: 'Lagos' }, U.bob)
check('… the main admin can edit any guest', k14.ok && k14.rows[0].g.city === 'Lagos', k14.message)
k14 = await guest14(U.main, { email: 'new@example.com' })
check('staff never change the email (22023)', !k14.ok && k14.code === '22023' && /email/.test(k14.message), k14.message)
k14 = await guest14(U.main, { full_name: '  ' })
check('… or empty the name (22023)', !k14.ok && k14.code === '22023', k14.code)
k14 = await guest14(U.main, { phone: '+356 7900 0000', address_line: '1 Republic Street', city: 'Valletta', country: 'Malta' })
const alice14 = await one(`select phone, city, country, updated_by, full_name from users where id = $1`, [U.alice])
check('staff correct phone and address, and it says who did', k14.ok && alice14.phone === '+356 7900 0000' && alice14.city === 'Valletta'
  && alice14.updated_by === U.main && alice14.full_name === 'Alice Guest', k14.message ?? JSON.stringify(alice14))

// audit columns can't be forged
k14 = await keep12('authenticated', U.main, `update room_types set description = description, created_by = $2, updated_by = $2 where id = $1
  returning created_by, updated_by`, [avType.id, U.ekoAdmin])
check('created_by never changes and updated_by is the caller', k14.ok && k14.rows[0].updated_by === U.main && k14.rows[0].created_by !== U.ekoAdmin, k14.message ?? JSON.stringify(k14.rows))
await rpc8(`select 1`) // clear the jwt sub set by the helpers
await db.exec('rollback to savepoint admin14')

// --- Stage 14b: staff, earnings, platform settings ---------------------------------------
await db.exec('savepoint staff14b')
const S2 = '00000000-0000-4000-8000-0000000014b2'
// Supabase Auth inserts the user, then writes app_metadata: the sign-up trigger makes a guest profile first.
await db.exec(`insert into auth.users (id, email, invited_at) values ('${S2}', 'new.staff@example.com', now())`)
const before14s = (await one(`select count(*)::int n from users where id = $1`, [S2])).n
await db.exec(`update auth.users set raw_app_meta_data = '{"staff": true}' where id = '${S2}'`)
check('marking an account staff removes the guest profile it was given', before14s === 1 && (await one(`select count(*)::int n from users where id = $1`, [S2])).n === 0, String(before14s))
// Since 18.3 the team lives in organizations: owners (and the super admin) add people as owner, manager or
// front desk, for every property or some of them. admin_set_staff only makes main admins.
const org14 = (await one(`select id from organizations where is_default`)).id
const S3 = '00000000-0000-4000-8000-0000000014b3'
await db.exec(`insert into auth.users (id, email, raw_app_meta_data) values ('${S3}', 'third.staff@example.com', '{"staff": true}')`)
const setMember = (uid, who, role, all = true, hotels = [], name = null, org = org14) =>
  keep12('authenticated', uid, `select admin_set_member($1, $2, $3::org_role, $4, $5::uuid[], $6) as s`, [who, org, role, all, `{${hotels.join(',')}}`, name])
const membership = (who, org = org14) => one(`select m.role, m.all_properties, coalesce((select array_agg(hotel_id) from membership_hotels mh
  where mh.user_id = m.user_id and mh.organization_id = m.organization_id), '{}') as hotels from memberships m where m.user_id = $1 and m.organization_id = $2`, [who, org])
let s14 = await setMember(U.ekoAdmin, S2, 'front_desk', false, [eko.id])
check("a manager can't add staff (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await setMember(U.main, S2, 'front_desk', false, [])
check('a member limited to some properties needs at least one (22023)', !s14.ok && s14.code === '22023', s14.code)
s14 = await setMember(U.main, U.alice, 'front_desk')
check("a guest account can't be made staff (RVS01)", !s14.ok && s14.code === 'RVS01' && /guest account/.test(s14.message), s14.code)
s14 = await setMember(U.main, S2, 'front_desk', false, [eko.id, eko.id], 'New Staff')
check('the super admin adds front desk staff for one property', s14.ok && s14.rows[0].s.created === true && s14.rows[0].s.role === 'hotel_admin'
  && s14.rows[0].s.memberships?.[0]?.role === 'front_desk' && JSON.stringify(s14.rows[0].s.hotel_ids) === JSON.stringify([eko.id]), s14.message ?? JSON.stringify(s14.rows?.[0]))
const r14b = await one(`select a.role, a.invited_by, a.full_name from admins a where a.id = $1`, [S2])
check('… recorded with who added them', r14b?.invited_by === U.main && r14b.full_name === 'New Staff', JSON.stringify(r14b))
s14 = await keep12('authenticated', S2, `select count(*)::int n from bookings where hotel_id = $1`, [valletta.id])
check("… who then sees nothing of other hotels", s14.ok && s14.rows[0].n === 0)
s14 = await setMember(U.main, S2, 'front_desk', false, [valletta.id])
check('changing their properties replaces the old ones', s14.ok && (await membership(S2)).hotels.join() === valletta.id, JSON.stringify(await membership(S2)))
s14 = await setMember(U.main, S2, 'front_desk', false, [eko.id])

// What front desk can and can't do (Eko Bay Suites).
s14 = await keep12('authenticated', S2, `select count(*)::int n from bookings where hotel_id = $1`, [eko.id])
check('front desk sees their hotel’s bookings', s14.ok && s14.rows[0].n === (await one(`select count(*)::int n from bookings where hotel_id = $1`, [eko.id])).n, JSON.stringify(s14.rows))
s14 = await keep12('authenticated', S2, `select admin_create_booking($1, current_date + 300, current_date + 302, 1, '{}', 'Desk Guest', 'desk.guest@example.com') as b`, [ekoRoom.id])
const fd14 = s14.rows?.[0]?.b
check('front desk books at the desk', s14.ok && !!fd14, s14.message)
s14 = await keep12('authenticated', S2, `select admin_record_payment($1, 1, 'cash')`, [fd14?.id ?? fd14?.booking?.id])
check('front desk takes a payment', s14.ok, s14.message)
s14 = await keep12('authenticated', S2, `update room_types set base_price = base_price + 1 where hotel_id = $1`, [eko.id])
check("front desk can't change prices", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S2, `update hotel_settings set tax_rate = tax_rate where hotel_id = $1`, [eko.id])
check("front desk can't change hotel settings", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S2, `update hotels set name = name where id = $1`, [eko.id])
check("front desk can't edit the hotel", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S2, `update rooms set status = 'maintenance' where id = $1`, [ekoRoom.id])
check("front desk can't take rooms out of service", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S2, `insert into room_blocks (hotel_id, room_id, starts_on, ends_on) values ($1, $2, current_date + 400, current_date + 401)`, [eko.id, ekoRoom.id])
check("front desk can't block rooms (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', S2, `select count(*)::int n from room_blocks where hotel_id = $1`, [eko.id])
check('front desk still sees blocked dates', s14.ok, s14.message)
s14 = await keep12('authenticated', S2, `update reviews set status = 'hidden' where hotel_id = $1`, [eko.id])
check("front desk can't moderate reviews", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S2, `select admin_earnings(current_date - 30, current_date) as e`)
check("front desk can't see earnings (42501)", !s14.ok && s14.code === '42501' && /owners and managers/.test(s14.message), s14.code)
s14 = await keep12('authenticated', S2, `select admin_earnings(current_date - 30, current_date, $1) as e`, [eko.id])
check("… not even for their own hotel (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', U.ekoAdmin, `update room_types set base_price = base_price where hotel_id = $1`, [eko.id])
check('a manager changes prices', s14.ok && s14.affected > 0, s14.message)
s14 = await keep12('authenticated', U.ekoAdmin, `select admin_earnings(current_date - 30, current_date) as e`)
check('a manager sees earnings', s14.ok, s14.message)
s14 = await keep12('authenticated', U.ekoAdmin, `insert into membership_hotels (user_id, organization_id, hotel_id) values ($1, $2, $3)`, [U.ekoAdmin, org14, valletta.id])
check("a manager can't widen their own properties (42501)", !s14.ok && s14.code === '42501', s14.code)

// Website managers (20261218120100): the property's own site and nothing else.
const S4 = '00000000-0000-4000-8000-0000000014b4'
await db.exec(`insert into auth.users (id, email, raw_app_meta_data) values ('${S4}', 'web.staff@example.com', '{"staff": true}')`)
s14 = await setMember(U.main, S4, 'website', false, [eko.id], 'Web Staff')
check('the super admin adds a website manager for one property', s14.ok && (await membership(S4))?.role === 'website', s14.message)
s14 = await keep12('authenticated', S4, `select count(*)::int n from hotels where id = $1`, [eko.id])
check('a website manager sees their hotel', s14.ok && s14.rows[0].n === 1, JSON.stringify(s14.rows ?? s14.message))
s14 = await keep12('authenticated', S4, `select count(*)::int n from bookings where hotel_id = $1`, [eko.id])
check('… but none of its bookings', s14.ok && s14.rows[0].n === 0, JSON.stringify(s14.rows))
s14 = await keep12('authenticated', S4, `select count(*)::int n from users`)
const guests14 = s14
s14 = await keep12('authenticated', S4, `select count(*)::int n from payment_transactions`)
check('… no payments (and no guests)', s14.ok && s14.rows[0].n === 0 && (!guests14.ok || guests14.rows[0].n === 0), JSON.stringify([s14.rows, guests14.rows ?? guests14.message]))
s14 = await keep12('authenticated', S4, `select admin_create_booking($1, current_date + 320, current_date + 322, 1, '{}', 'Desk Guest', 'desk.guest@example.com') as b`, [ekoRoom.id])
check("… can't book at the desk", !s14.ok, s14.message)
s14 = await keep12('authenticated', S4, `update room_types set base_price = base_price + 1 where hotel_id = $1`, [eko.id])
check("… can't change prices", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S4, `update hotels set name = name where id = $1`, [eko.id])
check("… can't edit the hotel's details", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S4, `update reviews set status = 'hidden' where hotel_id = $1`, [eko.id])
check("… can't moderate reviews", s14.ok && s14.affected === 0, s14.message)
s14 = await keep12('authenticated', S4, `select admin_earnings(current_date - 30, current_date, $1) as e`, [eko.id])
// Not their hotel as far as money goes: refused, or an empty report.
check('… sees no earnings', !s14.ok || (s14.rows[0].e.totals.length === 0 && s14.rows[0].e.by_hotel.length === 0 && s14.rows[0].e.daily.length === 0), JSON.stringify(s14.rows ?? s14.code))
s14 = await keep12('authenticated', S4, `insert into hotel_site_content (hotel_id, content) values ($1, '{"hero_subtitle": "By the web team", "brand_color": "#0f766e"}')
  on conflict (hotel_id) do update set content = excluded.content returning hotel_id`, [eko.id])
check('… saves the website (words and colours)', s14.ok && s14.rows.length === 1, s14.message)
s14 = await keep12('authenticated', S4, `insert into hotel_site_content (hotel_id, content) values ($1, '{"hero_subtitle": "Not mine"}')
  on conflict (hotel_id) do update set content = excluded.content returning hotel_id`, [valletta.id])
check("… but not another property's website", !s14.ok, s14.message)
s14 = await keep12('authenticated', S4, `insert into storage.objects (bucket_id, name) values ('room-images', '${eko.id}/site/w.webp')`)
check('… uploads website photos', s14.ok, s14.message)
s14 = await keep12('authenticated', S4, `insert into storage.objects (bucket_id, name) values ('room-images', '${eko.id}/x/p.jpg')`)
check("… but not room photos", !s14.ok, s14.message)
s14 = await keep12('authenticated', S4, `select app.manages_hotel($1) m, app.edits_hotel($1) e, app.edits_site($1) s`, [eko.id])
check('… manages_hotel and edits_hotel stay false; edits_site is true', s14.ok && !s14.rows[0].m && !s14.rows[0].e && s14.rows[0].s, JSON.stringify(s14.rows))
check('… and booking notifications never reach them', (await one(`select app.user_manages_hotel($1, $2) m`, [S4, eko.id])).m === false)
s14 = await keep12('authenticated', U.ekoAdmin, `select app.edits_site($1) s, app.manages_hotel($1) m`, [eko.id])
check('managers still edit the website and manage the hotel', s14.ok && s14.rows[0].s && s14.rows[0].m, JSON.stringify(s14.rows))

// Owners run their organization's team; nobody changes their own role; an organization keeps an owner.
s14 = await setMember(U.main, S2, 'owner', false, [eko.id])
check('owners always cover every property', s14.ok && (await membership(S2)).all_properties === true && (await membership(S2)).hotels.length === 0, JSON.stringify(await membership(S2)))
s14 = await setMember(S2, S3, 'manager', true, [], 'Third Staff')
check('an owner adds a manager to their organization', s14.ok && (await membership(S3))?.role === 'manager', s14.message)
s14 = await setMember(S2, S2, 'manager')
check('nobody changes their own role (RVS02)', !s14.ok && s14.code === 'RVS02', s14.code)
s14 = await setMember(S2, U.main, 'manager')
check("an owner can't change a main admin (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await setMember(S3, S2, 'front_desk')
check("a manager can't change the team (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', U.main, `update memberships set role = 'manager' where organization_id = $1 and role = 'owner'`, [org14])
check('an organization always keeps an owner (RVS04)', !s14.ok && s14.code === 'RVS04', s14.code)
s14 = await keep12('authenticated', U.ekoAdmin, `select admin_staff_list() as l`)
const eko14 = s14.rows?.[0]?.l ?? []
check('staff see themselves and the members of their own organization', s14.ok && [U.ekoAdmin, S2, S3].every((id) => eko14.some((x) => x.id === id))
  && eko14.every((x) => x.id === U.ekoAdmin || x.memberships.length > 0), JSON.stringify(eko14.map((x) => x.email)))
s14 = await keep12('authenticated', U.main, `select admin_staff_list() as l`)
const list14 = s14.rows?.[0]?.l ?? []
check('the super admin sees the whole team, with who is themselves and who has not signed in yet', s14.ok && [U.main, U.ekoAdmin, S2, S3].every((id) => list14.some((x) => x.id === id))
  && list14.find((x) => x.id === U.main)?.is_me === true && list14.find((x) => x.id === S3)?.invite_pending === true, JSON.stringify(list14).slice(0, 300))
s14 = await keep12('authenticated', U.alice, `select admin_staff_list()`)
check("guests can't see the team (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', S3, `select admin_remove_member($1, $2)`, [S2, org14])
check("a manager can't remove people (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', S2, `select admin_remove_member($1, $2)`, [S2, org14])
check('nobody removes themselves (RVS02)', !s14.ok && s14.code === 'RVS02', s14.code)
s14 = await keep12('authenticated', S2, `select admin_remove_member($1, $2)`, [S3, org14])
check('an owner removes someone; with no organization left they leave the staff side', s14.ok && !(await membership(S3))
  && (await one(`select count(*)::int n from admins where id = $1`, [S3])).n === 0, s14.message)

// Main admins: the super admin's own team (admin_set_staff).
s14 = await keep12('authenticated', U.main, `select admin_set_staff($1, 'hotel_admin') as s`, [S3])
check('admin_set_staff no longer adds hotel staff (22023)', !s14.ok && s14.code === '22023', s14.code)
s14 = await keep12('authenticated', U.ekoAdmin, `select admin_set_staff($1, 'main_admin') as s`, [S3])
check("a manager can't make main admins (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', U.main, `select admin_set_staff($1, 'main_admin') as s`, [S2])
check('the super admin makes an owner a main admin', s14.ok && (await one(`select role from admins where id = $1`, [S2])).role === 'main_admin', s14.message)
s14 = await keep12('authenticated', U.main, `select admin_set_staff($1, 'hotel_admin') as s`, [S2])
check('… and back to organization staff (they keep their membership)', s14.ok && (await one(`select role from admins where id = $1`, [S2])).role === 'hotel_admin'
  && (await membership(S2))?.role === 'owner', s14.message)
s14 = await keep12('authenticated', U.main, `select admin_set_staff($1, 'hotel_admin')`, [U.main])
check("nobody changes their own role (RVS02)", !s14.ok && s14.code === 'RVS02', s14.code)
s14 = await keep12('authenticated', U.main, `update admins set role = 'hotel_admin' where role = 'main_admin'`)
check('the last main admin can never be demoted, whatever the path (RVS03)', !s14.ok && s14.code === 'RVS03', s14.code)
s14 = await keep12('authenticated', U.ekoAdmin, `update admins set role = 'main_admin' where id = $1`, [U.ekoAdmin])
check("a hotel admin can't promote themselves (no rows)", s14.ok && s14.affected === 0 && (await one(`select role from admins where id = $1`, [U.ekoAdmin])).role === 'hotel_admin', s14.code)
s14 = await keep12('authenticated', U.main, `select admin_remove_staff($1)`, [U.main])
check("nobody removes themselves (RVS02)", !s14.ok && s14.code === 'RVS02', s14.code)
s14 = await keep12('authenticated', U.ekoAdmin, `select admin_remove_staff($1)`, [S2])
check("a hotel admin can't remove staff (42501)", !s14.ok && s14.code === '42501', s14.code)
// The last-owner rule, in an organization where S2 really is the only owner (the demo one may have others).
const solo14 = (await one(`insert into organizations (name) values ('Solo Owner Ltd') returning id`)).id
await db.query(`insert into memberships (user_id, organization_id, role) values ($1, $2, 'owner')`, [S2, solo14])
s14 = await keep12('authenticated', U.main, `select admin_remove_member($1, $2)`, [S2, solo14])
check("an organization's last owner can't be removed (RVS04)", !s14.ok && s14.code === 'RVS04', s14.code)
await setMember(U.main, U.main, 'owner')
s14 = await keep12('authenticated', U.main, `select admin_remove_member($1, $2)`, [S2, org14])
check('the super admin removes a member from one organization (they stay staff of the other)', s14.ok && !(await membership(S2))
  && (await one(`select count(*)::int n from admins where id = $1`, [S2])).n === 1, s14.message)
s14 = await attempt('service_role', null, `select staff_lookup_email('ALICE@example.com') as l`)
check('the invite lookup knows a guest account (service role only)', s14.ok && s14.rows[0].l.is_guest === true && s14.rows[0].l.is_staff === false, JSON.stringify(s14.rows?.[0]))

// earnings by confirmation date
const earn14 = (uid, hotel = valletta.id) => keep12('authenticated', uid, `select admin_earnings(current_date - 1, current_date + 1, $1) as e`, [hotel])
const usd = (e) => e.totals.find((t) => t.currency === 'USD') ?? { booked: 0, collected: 0, to_collect: 0, bookings: 0 }
const before14 = usd((await earn14(U.main)).rows[0].e)
const room14b = await one(`select r.id from rooms r join room_types t on t.id = r.room_type_id
  where r.hotel_id = $1 and r.status = 'available' and r.is_active and t.is_active order by r.room_number desc limit 1`, [valletta.id])
const desk14b = (await keep12('authenticated', U.main, `select admin_create_booking($1, current_date + 1400, current_date + 1402, 1, '{}', 'Earn Test', 'earn@example.com') as b`,
  [room14b.id])).rows[0].b
await keep12('authenticated', U.main, `select admin_record_payment($1, 40, 'cash')`, [desk14b.id])
const after14 = usd((await earn14(U.main)).rows[0].e)
check('a desk booking counts as booked today, its payment as collected, the rest as to collect',
  Math.abs(Number(after14.booked) - Number(before14.booked) - Number(desk14b.total)) < 0.01
  && Math.abs(Number(after14.collected) - Number(before14.collected) - 40) < 0.01
  && Math.abs(Number(after14.to_collect) - Number(before14.to_collect) - (Number(desk14b.total) - 40)) < 0.01, JSON.stringify({ before14, after14, total: desk14b.total }))
const daily14 = (await earn14(U.main)).rows[0].e.daily
check('… and shows in the daily series', daily14.some((d) => Number(d.booked) >= Number(desk14b.total)), JSON.stringify(daily14))
s14 = await earn14(U.ekoAdmin)
check("other hotels' staff see none of it", s14.ok && s14.rows[0].e.totals.length === 0, JSON.stringify(s14.rows?.[0]?.e?.totals))
s14 = await keep12('authenticated', U.alice, `select admin_earnings(current_date, current_date)`)
check("guests can't read earnings (42501)", !s14.ok && s14.code === '42501', s14.code)
s14 = await keep12('authenticated', U.main, `select admin_earnings(current_date, current_date - 1)`)
check('a backwards range is refused (22023)', !s14.ok && s14.code === '22023', s14.code)

// platform settings
s14 = await keep12('authenticated', U.ekoAdmin, `update app_config set value = '"off"' where key = 'online_payments'`)
check("a hotel admin can't switch online payments off (no rows)", s14.ok && s14.affected === 0)
s14 = await keep12('authenticated', U.main, `update app_config set value = '"maybe"' where key = 'online_payments'`)
check('online_payments is on or off only (23514)', !s14.ok && s14.code === '23514', s14.code)
s14 = await keep12('authenticated', U.main, `update app_config set value = '"not an email"' where key = 'contact_email'`)
check('the contact email must look like an email (23514)', !s14.ok && s14.code === '23514', s14.code)
s14 = await keep12('authenticated', U.main, `update app_config set value = '"off"' where key = 'online_payments'`)
check('the main admin switches online payments off', s14.ok && s14.affected === 1)
const h14b = (await hold8(1500, 1501, 1, 1, [], 'off14-browser')).v
s14 = await pay10(h14b.hold_group, 'off14-browser', guest10)
check('… after which Pay now is refused in Postgres (RVP04)', !s14.ok && s14.code === 'RVP04', s14.code ?? JSON.stringify(s14))
await rpc8(`select 1`)
await db.exec('rollback to savepoint staff14b')

// --- Stage 15: brand and content CMS ------------------------------------------------------
await db.exec('savepoint cms15')
const site15 = await one(`select * from site_settings`)
check('one site settings row exists with the default brand and a promo version', !!site15 && site15.brand.light.primary === '#3b82f6'
  && site15.promo.version >= 1, JSON.stringify(site15?.promo))
let c15 = await attempt('anon', null, `select site_name, brand, footer from site_settings`)
check('visitors read the site settings', c15.ok && c15.rows.length === 1)
const setBrand = (uid, mode, key, v) => keep12('authenticated', uid,
  `update site_settings set brand = jsonb_set(brand, $1::text[], to_jsonb($2::text)) returning brand`, [`{${mode},${key}}`, v])
c15 = await setBrand(U.ekoAdmin, 'light', 'primary', '#2563eb')
check("a hotel admin can't change the brand (no rows)", c15.ok && c15.affected === 0, c15.code)
c15 = await setBrand(U.main, 'light', 'primary', '#2563eb')
check('the main admin changes a brand colour', c15.ok && c15.rows[0]?.brand.light.primary === '#2563eb', c15.message)
c15 = await setBrand(U.main, 'light', 'text', '#9ca3af')
check('text that is too light on the background is refused, naming the pair (RVW01)', !c15.ok && c15.code === 'RVW01'
  && /Light mode: text on the background is [0-9.]+:1, needs at least 4.5:1/.test(c15.message), c15.message)
c15 = await setBrand(U.main, 'dark', 'primary', '#fde047')
check('a primary colour white text cannot be read on is refused (RVW01)', !c15.ok && c15.code === 'RVW01' && /white button text/.test(c15.message), c15.message)
c15 = await setBrand(U.main, 'dark', 'bg', 'red')
check('a colour that is not #rrggbb is refused (RVW01)', !c15.ok && c15.code === 'RVW01', c15.code)
c15 = await keep12('authenticated', U.main, `update site_settings set brand = brand - 'dark'`)
check('both modes are required (RVW01)', !c15.ok && c15.code === 'RVW01', c15.code)
check('… and who changed it is stamped', (await one(`select updated_by from site_settings`)).updated_by === U.main)
const setPromo = (patch) => keep12('authenticated', U.main, `update site_settings set promo = promo || $1::jsonb returning promo`, [JSON.stringify(patch)])
c15 = await setPromo({ message: 'Winter sale: 20% off in Zanzibar' })
check('changing the promo message moves its version on (dismissals reset)', c15.ok && c15.rows[0].promo.version === site15.promo.version + 1, JSON.stringify(c15.rows?.[0]))
c15 = await setPromo({ link_label: 'Go' })
check('… while other changes keep it', c15.ok && c15.rows[0].promo.version === site15.promo.version + 1)
c15 = await setPromo({ link_href: 'javascript:alert(1)' })
check('a javascript: link in the promo is refused (RVW02)', !c15.ok && c15.code === 'RVW02', c15.code)
c15 = await setPromo({ link_href: '//evil.example' })
check('a protocol-relative link is refused (RVW02)', !c15.ok && c15.code === 'RVW02', c15.code)
c15 = await setPromo({ enabled: true, message: '' })
check('an empty promo can only be switched off (RVW02)', !c15.ok && c15.code === 'RVW02', c15.code)
c15 = await setPromo({ secret: 1 })
check('unknown promo fields are refused (RVW02)', !c15.ok && c15.code === 'RVW02', c15.code)
const setFooter = (f) => keep12('authenticated', U.main, `update site_settings set footer = $1::jsonb`, [JSON.stringify(f)])
c15 = await setFooter({ columns: [{ title: 'More', links: [{ label: 'Mail', href: 'mailto:hello@roomsville.test' }, { label: 'Call', href: 'tel:+356 2100 0000' }, { label: 'Partner', href: 'https://example.com/a?b=1' }] }], bottom_links: [] })
check('footer links may be paths, https, mailto and tel', c15.ok, c15.message)
c15 = await setFooter({ columns: [{ title: 'X', links: [{ label: 'Bad', href: 'data:text/html,hi' }] }] })
check('a data: link in the footer is refused, naming the link (RVW02)', !c15.ok && c15.code === 'RVW02' && /"Bad"/.test(c15.message), c15.message)
c15 = await setFooter({ columns: Array.from({ length: 5 }, (_, i) => ({ title: `C${i}`, links: [] })) })
check('at most 4 footer columns (RVW02)', !c15.ok && c15.code === 'RVW02', c15.code)
c15 = await keep12('authenticated', U.main, `update site_settings set logo_light_path = 'logos/../../x.png'`)
check('a logo must be a brand-assets path (23514)', !c15.ok && c15.code === '23514', c15.code)
c15 = await keep12('authenticated', U.main, `update site_settings set logo_light_path = 'logos/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png'`)
check('… a real one is stored', c15.ok && c15.affected === 1, c15.message)

// pages
c15 = await attempt('anon', null, `select slug, kind from cms_pages order by slug`)
const slugs15 = c15.rows?.map((r) => r.slug) ?? []
check('visitors read the built-in pages (about, contact, help, privacy, terms and app pages)', c15.ok
  && ['about', 'contact', 'help', 'privacy', 'terms', 'account-profile', 'blog'].every((x) => slugs15.includes(x)), slugs15.join())
const newPage = (uid, blocks, extra = {}) => keep12('authenticated', uid,
  `insert into cms_pages (slug, title, blocks, hero, is_published) values ($1, $2, $3::jsonb, $4::jsonb, $5) returning id, slug`,
  [extra.slug ?? 'gift-cards', extra.title ?? 'Gift cards', JSON.stringify(blocks), JSON.stringify(extra.hero ?? {}), extra.published ?? true])
c15 = await newPage(U.ekoAdmin, [])
check("a hotel admin can't add pages (42501)", !c15.ok && c15.code === '42501', c15.code)
c15 = await newPage(U.main, [{ type: 'rich_text', html: '<p>Give a stay.</p>' }, { type: 'cta', title: 'Buy one', label: 'Contact us', href: '/contact' },
  { type: 'features', items: [{ icon: 'heart', title: 'Any hotel' }] }, { type: 'faq', items: [{ question: 'Valid for?', answer: 'A year.' }] },
  { type: 'image', image: 'https://images.example.com/x.jpg', alt: 'A gift' }, { type: 'contact_form' }], { hero: { eyebrow: 'New', image: 'pages/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.webp' } })
check('the main admin adds a page with every block type', c15.ok, c15.message)
const page15 = c15.rows?.[0]
c15 = await newPage(U.main, [{ type: 'rich_text', html: '<p onclick="x()">hi</p>' }], { slug: 'bad-1' })
check('rich text with an event handler is refused (RVW03)', !c15.ok && c15.code === 'RVW03' && /Block 1/.test(c15.message), c15.message)
c15 = await newPage(U.main, [{ type: 'rich_text', html: '<p>ok</p><script>alert(1)</script>' }], { slug: 'bad-2' })
check('rich text with a script is refused (RVW03)', !c15.ok && c15.code === 'RVW03', c15.code)
c15 = await newPage(U.main, [{ type: 'cta', title: 'Go', label: 'Go', href: 'javascript:alert(1)' }], { slug: 'bad-3' })
check('a call to action with a javascript: link is refused (RVW03)', !c15.ok && c15.code === 'RVW03', c15.code)
c15 = await newPage(U.main, [{ type: 'marquee' }], { slug: 'bad-4' })
check('an unknown block type is refused (RVW03)', !c15.ok && c15.code === 'RVW03' && /"marquee"/.test(c15.message), c15.message)
c15 = await newPage(U.main, [{ type: 'features', items: [{ icon: 'skull', title: 'x' }] }], { slug: 'bad-5' })
check('a features item with an unknown icon is refused (RVW03)', !c15.ok && c15.code === 'RVW03', c15.code)
c15 = await newPage(U.main, [{ type: 'image', image: 'http://insecure.example/x.jpg' }], { slug: 'bad-6' })
check('an image must be uploaded or https (RVW03)', !c15.ok && c15.code === 'RVW03', c15.code)
c15 = await newPage(U.main, [], { slug: 'Bad Slug' })
check('a page address must be a slug (23514)', !c15.ok && c15.code === '23514', c15.code)
c15 = await newPage(U.main, [], { slug: 'draft-page', published: false })
c15 = await attempt('anon', null, `select count(*)::int n from cms_pages where slug = 'draft-page'`)
check('visitors never see unpublished pages', c15.ok && c15.rows[0].n === 0)
c15 = await keep12('authenticated', U.main, `update cms_pages set slug = 'about-us' where slug = 'about'`)
check('built-in pages keep their address (RVW04)', !c15.ok && c15.code === 'RVW04', c15.code)
c15 = await keep12('authenticated', U.main, `delete from cms_pages where slug = 'privacy'`)
check("built-in pages can't be deleted (RVW04)", !c15.ok && c15.code === 'RVW04', c15.code)
c15 = await keep12('authenticated', U.main, `update cms_pages set blocks = '[{"type":"rich_text","html":"<p>x</p>"}]' where slug = 'account-profile'`)
check('app pages hold only a title and intro (RVW03)', !c15.ok && c15.code === 'RVW03', c15.code)
c15 = await keep12('authenticated', U.main, `update cms_pages set title = 'Your profile', subtitle = 'Kept up to date' where slug = 'account-profile'`)
check("the main admin changes an app page's title", c15.ok && c15.affected === 1)
c15 = await keep12('authenticated', U.main, `update cms_pages set is_system = false where slug = 'terms'`)
check("… but can't make a built-in page deletable (no column grant, 42501)", !c15.ok && c15.code === '42501', c15.code)
c15 = await keep12('authenticated', U.main, `delete from cms_pages where id = $1`, [page15?.id])
check('the main admin deletes a page they added', c15.ok && c15.affected === 1)

// blog
const cat15 = await one(`select id from blog_categories where slug = 'travel-guides'`)
c15 = await attempt('anon', null, `select slug from blog_posts order by published_at desc`)
check('visitors read the published posts', c15.ok && c15.rows.length === 3, String(c15.rows?.length))
const post15 = (uid, extra = {}) => keep12('authenticated', uid,
  `insert into blog_posts (slug, title, body_html, category_id, status, published_at) values ($1, $2, $3, $4, $5, $6) returning id, status, published_at`,
  [extra.slug ?? 'new-post', 'A new post', extra.body ?? '<p>Hello</p>', cat15.id, extra.status ?? 'draft', extra.at ?? null])
c15 = await post15(U.ekoAdmin)
check("a hotel admin can't write posts (42501)", !c15.ok && c15.code === '42501', c15.code)
c15 = await post15(U.main)
const draft15 = c15.rows?.[0]
check('the main admin writes a draft (no date yet)', c15.ok && draft15.status === 'draft' && draft15.published_at === null, c15.message)
c15 = await attempt('anon', null, `select count(*)::int n from blog_posts where slug = 'new-post'`)
check('visitors never see drafts', c15.ok && c15.rows[0].n === 0)
c15 = await keep12('authenticated', U.main, `update blog_posts set status = 'published' where id = $1 returning published_at`, [draft15?.id])
check('publishing without a date publishes now', c15.ok && c15.rows[0]?.published_at !== null, c15.message)
c15 = await post15(U.main, { slug: 'later-post', status: 'published', at: '2099-01-01T00:00:00Z' })
c15 = await attempt('anon', null, `select count(*)::int n from blog_posts where slug = 'later-post'`)
check('a post scheduled for later stays hidden until then', c15.ok && c15.rows[0].n === 0)
c15 = await post15(U.main, { slug: 'xss-post', body: '<img src=x onerror=alert(1)>' })
check('a post body with an event handler is refused (23514)', !c15.ok && c15.code === '23514', c15.code)
c15 = await keep12('authenticated', U.main, `delete from blog_categories where id = $1`, [cat15.id])
check('deleting a category keeps its posts, uncategorised', c15.ok && (await one(`select count(*)::int n from blog_posts where category_id is null and slug in ('three-days-in-valletta', 'new-post')`)).n === 2)

// enquiries
const enq15 = (role, uid, email, extra = {}) => keep12(role, uid,
  `select submit_enquiry($1, $2, $3, $4, null, $5, $6, $7) as e`,
  [extra.name ?? 'Ola Bello', email, extra.message ?? 'Do you have rooms for a family of five in March?', extra.topic ?? 'hotel', extra.hotel ?? null, extra.ref ?? null, extra.client ?? 'enquiry-browser-1'])
const inbox15 = async (uid) => (await db.query(`select count(*)::int n from notifications where user_id = $1 and kind = 'enquiry_received'`, [uid])).rows[0].n
c15 = await attempt('anon', null, `insert into contact_enquiries (name, email, message) values ('x', 'x@example.com', 'hello there friend')`)
check("visitors can't write enquiries directly (42501)", !c15.ok && c15.code === '42501', c15.code)
const [m0, e0] = [await inbox15(U.main), await inbox15(U.ekoAdmin)]
c15 = await enq15('anon', null, 'Ola@Example.com', { hotel: eko.id })
check('a visitor sends an enquiry about a hotel', c15.ok && !!c15.rows[0].e.id, c15.message)
check("… which reaches the main admin and that hotel's staff", (await inbox15(U.main)) === m0 + 1 && (await inbox15(U.ekoAdmin)) === e0 + 1)
check('… stored with the email in lower case', (await one(`select email from contact_enquiries where id = $1`, [c15.rows?.[0]?.e.id]))?.email === 'ola@example.com')
c15 = await enq15('anon', null, 'general@example.com', { client: 'enquiry-browser-2' })
check('a general enquiry reaches only the main admin', c15.ok && (await inbox15(U.main)) === m0 + 2 && (await inbox15(U.ekoAdmin)) === e0 + 1)
c15 = await attempt('anon', null, `select count(*)::int n from contact_enquiries`)
check("visitors can't read enquiries", !c15.ok || c15.rows[0].n === 0, c15.code)
c15 = await attempt('authenticated', U.alice, `select count(*)::int n from contact_enquiries`)
check("guests can't read enquiries", c15.ok && c15.rows[0].n === 0)
c15 = await attempt('authenticated', U.ekoAdmin, `select email from contact_enquiries`)
check('a hotel admin reads only enquiries about their hotels', c15.ok && c15.rows.length === 1 && c15.rows[0].email === 'ola@example.com', JSON.stringify(c15.rows))
c15 = await keep12('authenticated', U.ekoAdmin, `update contact_enquiries set status = 'replied' where email = 'ola@example.com' returning handled_by`)
check('… and marks them, stamped with who did it', c15.ok && c15.rows[0]?.handled_by === U.ekoAdmin, c15.message)
c15 = await keep12('authenticated', U.ekoAdmin, `update contact_enquiries set message = 'changed' where email = 'ola@example.com'`)
check("… but can't change what was written (42501)", !c15.ok && c15.code === '42501', c15.code)
await enq15('anon', null, 'ola@example.com', { client: 'enquiry-browser-3' })
await enq15('anon', null, 'ola@example.com', { client: 'enquiry-browser-4' })
c15 = await enq15('anon', null, 'OLA@example.com', { client: 'enquiry-browser-5' })
check('a fourth message from one email within an hour is refused (RVE01)', !c15.ok && c15.code === 'RVE01', c15.code)
for (const n of [1, 2, 3, 4, 5]) await enq15('anon', null, `burst${n}@example.com`, { client: 'enquiry-burst' })
c15 = await enq15('anon', null, 'burst6@example.com', { client: 'enquiry-burst' })
check('a sixth message from one browser within an hour is refused (RVE01)', !c15.ok && c15.code === 'RVE01', c15.code)
c15 = await enq15('anon', null, 'short@example.com', { message: 'hi', client: 'enquiry-browser-6' })
check('a message shorter than 10 characters is refused (23514)', !c15.ok && c15.code === '23514', c15.code)
c15 = await enq15('anon', null, 'not-an-email', { client: 'enquiry-browser-7' })
check('an email that does not look like one is refused (23514)', !c15.ok && c15.code === '23514', c15.code)
c15 = await enq15('anon', null, 'ref@example.com', { ref: 'nope', client: 'enquiry-browser-8' })
check('a malformed booking reference is refused (22023)', !c15.ok && c15.code === '22023', c15.code)
await db.query(`update hotels set is_featured = false, is_active = false where id = $1`, [valletta.id])
c15 = await enq15('anon', null, 'inactive@example.com', { hotel: valletta.id, client: 'enquiry-browser-9' })
check('an enquiry naming an inactive hotel is kept, without the hotel', c15.ok && (await one(`select hotel_id from contact_enquiries where email = 'inactive@example.com'`))?.hotel_id === null, c15.message)

// brand-assets storage
c15 = await attempt('authenticated', U.main, `insert into storage.objects (bucket_id, name) values ('brand-assets', 'logos/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png')`)
check('the main admin uploads a logo', c15.ok, c15.message)
c15 = await attempt('authenticated', U.ekoAdmin, `insert into storage.objects (bucket_id, name) values ('brand-assets', 'logos/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png')`)
check("a hotel admin can't upload brand assets", !c15.ok && c15.code === '42501', c15.code)
c15 = await attempt('authenticated', U.main, `insert into storage.objects (bucket_id, name) values ('brand-assets', 'logos/evil.svg')`)
check('brand assets must be uuid-named images in logos/, pages/ or blog/', !c15.ok && c15.code === '42501', c15.code)
const bucket15 = await one(`select public, file_size_limit, allowed_mime_types from storage.buckets where id = 'brand-assets'`)
check('the brand-assets bucket is public, 2 MB, raster images only (no SVG)', bucket15?.public === true && Number(bucket15.file_size_limit) === 2097152
  && !bucket15.allowed_mime_types.includes('image/svg+xml'), JSON.stringify(bucket15))
await db.exec('rollback to savepoint cms15')

// --- Stage 18.1: tenancy schema (organizations, memberships, hotel status, organization_id) ------------
await db.exec('savepoint tenancy18')
const org18 = await one(`select id, name, is_default from organizations where is_default`)
// (Seeded after the migration: "Roomsville Demo"; migrated with hotels already there: the site name.)
check('there is one organization, the default one', org18?.is_default === true
  && (await one(`select count(*)::int n from organizations`)).n === 1, JSON.stringify(org18))
const orgMismatch = await one(`select
  (select count(*)::int from hotels where organization_id is distinct from $1) as hotels,
  (select count(*)::int from room_types t join hotels h on h.id = t.hotel_id where t.organization_id <> h.organization_id) as room_types,
  (select count(*)::int from rooms t join hotels h on h.id = t.hotel_id where t.organization_id <> h.organization_id) as rooms,
  (select count(*)::int from services t join hotels h on h.id = t.hotel_id where t.organization_id <> h.organization_id) as services,
  (select count(*)::int from bookings t join hotels h on h.id = t.hotel_id where t.organization_id <> h.organization_id) as bookings`, [org18.id])
check('every hotel is in the default organization, and its room types, rooms, services and bookings carry the same one',
  Object.values(orgMismatch).every((n) => n === 0), JSON.stringify(orgMismatch))
const status18 = await one(`select count(*) filter (where status = 'active')::int active, count(*) filter (where status = 'suspended')::int suspended,
  count(*) filter (where (status = 'active') <> is_active)::int out_of_step from hotels`)
// The inactive hotel is pending when seeded after the migration (never approved) and suspended when it
// existed before it (it had been switched off).
check('hotel status follows is_active (8 active; the inactive one pending or suspended)',
  status18.active === 8 && ['pending', 'suspended'].includes((await one(`select status from hotels where id = $1`, [marrakech.id])).status)
  && status18.out_of_step === 0, JSON.stringify(status18))
check('existing bookings are direct bookings', (await one(`select count(*) filter (where source <> 'direct')::int n from bookings`)).n === 0)

// New hotels: default organization, status from is_active or as given, status ⇄ is_active in step.
let h18 = await attempt('authenticated', U.main, `insert into hotels (slug, name, city, country) values ('lekki-lofts', 'Lekki Lofts', 'Lagos', 'Nigeria')
  returning organization_id, status, is_active`)
check('a hotel added without an organization joins the default one, active', h18.ok && h18.rows[0].organization_id === org18.id
  && h18.rows[0].status === 'active' && h18.rows[0].is_active === true, h18.message ?? JSON.stringify(h18.rows))
await db.exec(`insert into hotels (slug, name, city, country, status) values ('ikoyi-pending', 'Ikoyi Pending', 'Lagos', 'Nigeria', 'pending')`)
const pending18 = await one(`select id, is_active from hotels where slug = 'ikoyi-pending'`)
check('a pending hotel is not active (not bookable or public)', pending18.is_active === false)
h18 = await attempt('authenticated', U.ekoAdmin, `update hotels set status = 'suspended' where id = '${eko.id}'`)
check('a hotel admin cannot change a hotel status (42501)', !h18.ok && h18.code === '42501', h18.code)
h18 = await attempt('authenticated', U.ekoAdmin, `update hotels set is_active = true where id = '${pending18.id}'`)
check('a hotel admin cannot approve a hotel through is_active either', h18.ok ? h18.affected === 0 : h18.code === '42501', h18.code ?? h18.affected)
h18 = await attempt('authenticated', U.main, `update hotels set is_active = true where id = '${pending18.id}' returning status`)
check('the super admin activating a pending hotel makes it active', h18.ok && h18.rows[0]?.status === 'active', h18.message ?? JSON.stringify(h18.rows))
// A sequence of changes (kept, unlike attempt(), which rolls back): suspend, reactivate, deactivate.
await db.exec(`insert into hotels (slug, name, city, country) values ('lekki-lofts', 'Lekki Lofts', 'Lagos', 'Nigeria') on conflict do nothing;
  update hotels set is_featured = true where slug = 'lekki-lofts'`)
let lekki18 = await one(`update hotels set status = 'suspended' where slug = 'lekki-lofts' returning is_active, is_featured`)
check('suspending a hotel deactivates and unfeatures it', lekki18?.is_active === false && lekki18.is_featured === false, JSON.stringify(lekki18))
lekki18 = await one(`update hotels set is_active = true where slug = 'lekki-lofts' returning status`)
check('reactivating a suspended hotel through is_active makes it active', lekki18?.status === 'active', JSON.stringify(lekki18))
lekki18 = await one(`update hotels set is_active = false where slug = 'lekki-lofts' returning status`)
check('deactivating an active hotel suspends it', lekki18?.status === 'suspended', JSON.stringify(lekki18))
lekki18 = await one(`update hotels set is_active = false where id = $1 returning status`, [pending18.id])
check('deactivating a pending hotel leaves it pending', lekki18?.status === 'pending', JSON.stringify(lekki18))

// Organization ids come from the hotel and can't be pointed elsewhere.
const otherOrg = (await one(`insert into organizations (name) values ('Other Hotels Ltd') returning id`)).id
const room18 = await one(`insert into rooms (hotel_id, room_type_id, room_number, organization_id)
  select hotel_id, id, '18-1', '${otherOrg}' from room_types where hotel_id = $1 limit 1 returning organization_id`, [eko.id])
check('a room gets its hotel’s organization, whatever the insert says', room18.organization_id === org18.id, JSON.stringify(room18))
await db.query(`update bookings set organization_id = $1 where id = $2`, [otherOrg, ekoBooking.id])
check('a booking’s organization cannot be changed', (await one(`select organization_id from bookings where id = $1`, [ekoBooking.id])).organization_id === org18.id)
h18 = await attempt('authenticated', U.ekoAdmin, `update hotels set organization_id = '${otherOrg}' where id = '${eko.id}'`)
check('a hotel admin cannot move a hotel to another organization (42501)', !h18.ok && h18.code === '42501', h18.code)
h18 = await attempt('authenticated', U.main, `update hotels set organization_id = '${otherOrg}' where id = '${eko.id}'`)
check('a hotel with rooms and bookings cannot move to another organization (23503)', !h18.ok && h18.code === '23503', h18.code)
h18 = await attempt('authenticated', U.main, `update hotels set organization_id = '${otherOrg}' where id = '${pending18.id}' returning organization_id`)
check('the super admin can move an empty hotel to another organization', h18.ok && h18.rows[0]?.organization_id === otherOrg, h18.message)
await db.query(`update hotels set organization_id = $1 where id = $2`, [otherOrg, pending18.id])
await db.exec('savepoint no_default')
await db.exec(`update organizations set is_default = false`)
h18 = await attempt('authenticated', U.main, `insert into hotels (slug, name, city, country) values ('orphan', 'Orphan', 'X', 'Y')`)
check('with no default organization a hotel must name one (23502)', !h18.ok && h18.code === '23502', h18.code)
await db.exec('rollback to savepoint no_default')

// Memberships and who can read them.
const owner18 = '00000000-0000-4000-8000-000000001801'
const desk18 = '00000000-0000-4000-8000-000000001802'
await db.exec(`insert into auth.users (id, email, raw_app_meta_data) values
  ('${owner18}', 'owner@other-hotels.example', '{"staff": true}'), ('${desk18}', 'desk@other-hotels.example', '{"staff": true}');
  insert into memberships (user_id, organization_id, role) values ('${owner18}', '${otherOrg}', 'owner'), ('${desk18}', '${otherOrg}', 'front_desk')`)
h18 = await attempt('anon', null, `select id from organizations`)
check('anon cannot read organizations (42501)', !h18.ok && h18.code === '42501', h18.code)
h18 = await attempt('anon', null, `select user_id from memberships`)
check('anon cannot read memberships (42501)', !h18.ok && h18.code === '42501', h18.code)
h18 = await attempt('authenticated', U.alice, `select id from organizations`)
check('a guest sees no organizations', h18.ok && h18.rows.length === 0, JSON.stringify(h18.rows))
h18 = await attempt('authenticated', owner18, `select id from organizations`)
check('an owner sees only their own organization', h18.ok && h18.rows.length === 1 && h18.rows[0].id === otherOrg, JSON.stringify(h18.rows))
h18 = await attempt('authenticated', owner18, `select user_id from memberships order by role`)
check('an owner sees their organization’s memberships only', h18.ok && h18.rows.length === 2 && h18.rows.every((m) => [owner18, desk18].includes(m.user_id)), JSON.stringify(h18.rows))
h18 = await attempt('authenticated', desk18, `select user_id from memberships`)
check('front desk sees only their own membership', h18.ok && h18.rows.length === 1 && h18.rows[0].user_id === desk18, JSON.stringify(h18.rows))
h18 = await attempt('authenticated', U.main, `select count(*)::int n from organizations`)
check('the super admin sees every organization', h18.ok && h18.rows[0].n === 2, JSON.stringify(h18.rows))
h18 = await attempt('authenticated', owner18, `insert into memberships (user_id, organization_id, role) values ('${U.alice}', '${otherOrg}', 'manager')`)
check('an owner cannot add memberships directly yet (42501)', !h18.ok && h18.code === '42501', h18.code)
h18 = await attempt('authenticated', owner18, `update memberships set role = 'owner' where user_id = '${desk18}'`)
check('an owner cannot change roles directly yet', h18.ok && h18.affected === 0, h18.message)
h18 = await attempt('authenticated', desk18, `update organizations set name = 'Mine now' where id = '${otherOrg}'`)
check('a member cannot rename or change the organization directly', h18.ok && h18.affected === 0, h18.message)
h18 = await attempt('authenticated', U.main, `insert into membership_hotels (user_id, organization_id, hotel_id) values ('${desk18}', '${otherOrg}', '${eko.id}')`)
check('a property limit must be a hotel of the same organization (23503)', !h18.ok && h18.code === '23503', h18.code)
h18 = await attempt('authenticated', U.main, `insert into membership_hotels (user_id, organization_id, hotel_id) values ('${desk18}', '${otherOrg}', '${pending18.id}')`)
check('the super admin limits a membership to one property', h18.ok, h18.message)
const helpers18 = await as('authenticated', owner18, async (tx) => (await tx.query(`select app.is_member($1) as member, app.is_member($1, array['manager']::org_role[]) as manager,
  app.is_member($2) as other, app.is_super_admin() as superadmin`, [otherOrg, org18.id])).rows[0])
check('app.is_member checks the organization and role; app.is_super_admin is the main admin only',
  helpers18.member && !helpers18.manager && !helpers18.other && !helpers18.superadmin, JSON.stringify(helpers18))
check('app.is_super_admin() is true for the main admin', (await as('authenticated', U.main, async (tx) => (await tx.query(`select app.is_super_admin() as s`)).rows[0])).s === true)
await db.exec('rollback to savepoint tenancy18')

// --- Stage 18.2: tenant isolation (hotel A's staff never see hotel B's data, and back) --------------
// Organization A = the demo organization (Eko Bay Suites' admin works there, limited to Eko).
// Organization B = a second company with one hotel, whose owner runs it through the dashboard RPCs.
await db.exec('savepoint isolation18')
const orgA = (await one(`select id from organizations where is_default`)).id
const orgB = (await one(`insert into organizations (name) values ('Bayside Hotels Ltd') returning id`)).id
const hotelB = (await one(`insert into hotels (slug, name, city, country, organization_id, currency)
  values ('bayside-ikeja', 'Bayside Ikeja', 'Lagos', 'Nigeria', $1, 'NGN') returning id`, [orgB])).id
const typeB = (await one(`insert into room_types (hotel_id, name, base_price, max_adults) values ($1, 'Bayside Double', 50000, 2) returning id`, [hotelB])).id
const roomB = (await one(`insert into rooms (hotel_id, room_type_id, room_number) values ($1, $2, 'B1') returning id`, [hotelB, typeB])).id
await db.query(`insert into services (hotel_id, name, price) values ($1, 'Bayside breakfast', 5000)`, [hotelB])
const ownerB = '00000000-0000-4000-8000-000000001821'
await db.exec(`insert into auth.users (id, email, raw_app_meta_data) values ('${ownerB}', 'owner@bayside.example', '{"staff": true}');
  insert into admins (id, email, full_name, role) values ('${ownerB}', 'owner@bayside.example', 'Bayside Owner', 'hotel_admin');
  insert into memberships (user_id, organization_id, role) values ('${ownerB}', '${orgB}', 'owner')`)

check('the Eko admin is a manager limited to Eko Bay Suites',
  (await one(`select m.role, m.all_properties, array_agg(mh.hotel_id) as hotels from memberships m
    join membership_hotels mh on mh.user_id = m.user_id and mh.organization_id = m.organization_id
    where m.user_id = $1 group by m.role, m.all_properties`, [U.ekoAdmin]))?.hotels?.join() === eko.id)

// B's owner works their own hotel through the same RPCs staff use (kept until the rollback at the end).
await db.exec(`set local role authenticated`)
await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [ownerB])
const kept = (await db.query(`select admin_create_booking($1, current_date + 30, current_date + 32, 2, '{}', 'Bob Guest', 'bob@example.com', null, $2) as b`,
  [roomB, U.bob])).rows[0].b
const keptId = kept?.id ?? kept?.booking?.id
await db.query(`select admin_record_payment($1, 5000, 'cash')`, [keptId])
await db.exec(`reset role`)
await db.query(`select set_config('request.jwt.claim.sub', '', true)`)
check('an owner books their own hotel at the desk and takes a payment (membership gives access)', !!keptId, JSON.stringify(kept)?.slice(0, 200))
await db.exec(`set local role anon`)
await db.query(`select submit_enquiry('Dana', 'dana@example.com', 'Do you have parking at Bayside?', 'hotel', null, $1, null, 'isolation-18')`, [hotelB])
await db.exec(`reset role`)

/** How many rows of `table` the user sees that belong to hotels outside `hotels` (and how many inside). */
async function seen(uid, table, hotels, col = 'hotel_id') {
  const r = await attempt('authenticated', uid, `select count(*) filter (where not (${col} = any ($1::uuid[])))::int as foreign_rows,
    count(*) filter (where ${col} = any ($1::uuid[]))::int as own_rows from ${table}`, [hotels])
  return r.ok ? r.rows[0] : { error: r.code }
}
const aHotels = (await db.query(`select array_agg(id) as ids from hotels where organization_id = $1`, [orgA])).rows[0].ids
const tenantTables = ['hotels:id', 'room_types', 'rooms', 'services', 'hotel_settings', 'hotel_amenities', 'room_blocks', 'bookings',
  'booking_status_logs', 'payment_transactions', 'refunds', 'reviews', 'contact_enquiries', 'notifications']
for (const spec of tenantTables) {
  const [table, col = 'hotel_id'] = spec.split(':')
  const b = await seen(ownerB, table, [hotelB], col)
  check(`organization B's owner sees no ${table} of organization A`, b.foreign_rows === 0, JSON.stringify(b))
  const a = await seen(U.ekoAdmin, table, [eko.id], col)
  check(`organization A's hotel admin sees no ${table} outside Eko Bay Suites (so none of B's)`, a.foreign_rows === 0, JSON.stringify(a))
}
const ownB = await one(`select (select count(*)::int from bookings where hotel_id = $1) as bookings, (select count(*)::int from payment_transactions where hotel_id = $1) as payments,
  (select count(*)::int from contact_enquiries where hotel_id = $1) as enquiries`, [hotelB])
const bSees = await as('authenticated', ownerB, async (tx) => (await tx.query(`select (select count(*)::int from bookings) as bookings,
  (select count(*)::int from payment_transactions) as payments, (select count(*)::int from contact_enquiries) as enquiries,
  (select count(*)::int from rooms) as rooms, (select count(*)::int from room_types) as room_types, (select count(*)::int from services) as services`)).rows[0])
check('organization B’s owner sees all of their own bookings, payments, enquiries, rooms, room types and services',
  bSees.bookings === ownB.bookings && ownB.bookings === 1 && bSees.payments === ownB.payments && ownB.payments >= 1 && bSees.enquiries === 1
  && bSees.rooms === 1 && bSees.room_types === 1 && bSees.services === 1, JSON.stringify({ bSees, ownB }))
let g18 = await attempt('authenticated', ownerB, `select id from users`)
check('organization B’s owner sees only guests who booked with them (Bob, not Alice)', g18.ok && g18.rows.length === 1 && g18.rows[0].id === U.bob, JSON.stringify(g18.rows))
g18 = await attempt('authenticated', U.ekoAdmin, `select id from users where id = '${U.bob}'`)
check('organization A’s hotel admin cannot see a guest who only booked with B', g18.ok && g18.rows.length === 0, JSON.stringify(g18.rows))
const notesB = await one(`select (select count(*)::int from notifications where user_id = $1 and hotel_id = $2) as owner_b,
  (select count(*)::int from notifications where user_id = $3 and hotel_id = $2) as eko_admin,
  (select count(*)::int from notifications where user_id = $4 and hotel_id = $2) as main_admin`, [ownerB, hotelB, U.ekoAdmin, U.main])
check('staff notifications about hotel B reach B’s owner and the super admin, never A’s staff',
  notesB.owner_b >= 1 && notesB.eko_admin === 0 && notesB.main_admin >= 1, JSON.stringify(notesB))
const earnB = await as('authenticated', ownerB, async (tx) => (await tx.query(`select admin_earnings(current_date - 1, current_date + 1) as e`)).rows[0].e)
const earnA = await as('authenticated', U.ekoAdmin, async (tx) => (await tx.query(`select admin_earnings(current_date - 1, current_date + 1) as e`)).rows[0].e)
const hotelsIn = (e) => (e?.byHotel ?? e?.by_hotel ?? []).map((h) => h.hotel_id ?? h.hotelId ?? h.id)
check('earnings: B’s owner gets only hotel B, A’s admin never gets hotel B',
  hotelsIn(earnB).every((id) => id === hotelB) && hotelsIn(earnB).includes(hotelB) && !hotelsIn(earnA).includes(hotelB),
  JSON.stringify({ b: hotelsIn(earnB), a: hotelsIn(earnA) }))

// Stage 17: the desk's paged lists run as the caller, so the same walls hold.
const page17 = async (uid, args = '') => (await as('authenticated', uid, (tx) => tx.query(`select admin_bookings_page(${args}) as p`))).rows[0].p
let p17 = await page17(ownerB)
check('paged bookings: B’s owner gets only their own booking and hotel', p17.total === 1 && p17.ids[0] === keptId && p17.hotels.length === 1 && p17.hotels[0].id === hotelB, JSON.stringify(p17))
check('… and the booked value in that hotel’s currency only', p17.booked.length === 1 && p17.booked[0].currency === 'NGN', JSON.stringify(p17.booked))
p17 = await page17(U.ekoAdmin, `p_hotel => '${hotelB}'`)
check('asking for another organization’s hotel finds nothing', p17.total === 0 && p17.ids.length === 0, JSON.stringify(p17))
p17 = await page17(U.main, 'p_page_size => 100')
const all17 = (await one(`select count(*)::int n from bookings b where b.status_id in (1, 2, 3, 4) and (b.hold_group is null or b.status_id = 1 or b.confirmed_at is not null)
  and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())`)).n
check('the super admin’s page counts every desk booking', p17.total === all17 && p17.counts.all === all17 && p17.ids.length === Math.min(100, all17), JSON.stringify([p17.total, all17]))
const g17 = await as('authenticated', ownerB, (tx) => tx.query(`select admin_guests_page() as p`))
check('paged guests: B’s owner sees Bob with one stay', g17.rows[0].p.total === 1 && g17.rows[0].p.items[0].id === U.bob && g17.rows[0].p.items[0].stays === 1, JSON.stringify(g17.rows[0].p))
const o17 = await as('authenticated', ownerB, (tx) => tx.query(`select admin_desk_overview(current_date + 30) as p`))
check('overview on the check-in day: one arrival, one room taken for two nights', o17.rows[0].p.arrivals === 1 && o17.rows[0].p.arrival_ids[0] === keptId
  && o17.rows[0].p.occupancy.map((n) => n.rooms).join('') === '11' + '0'.repeat(12), JSON.stringify(o17.rows[0].p))
// The app functions behind them skip RLS for speed, so they must pick exactly the rows RLS would.
const rls17 = `select (select coalesce(array_agg(b.id order by b.id), '{}') from bookings b where b.status_id in (1, 2, 3, 4)
    and (b.hold_group is null or b.status_id = 1 or b.confirmed_at is not null)
    and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())) as by_rls,
  (select coalesce(array_agg(d.id order by d.id), '{}') from app.desk_bookings() d) as by_desk,
  (select coalesce(array_agg(u.id::text order by u.id::text), '{}') from users u) as guests_rls,
  (select coalesce(array_agg(g.id order by g.id), '{}') from app.desk_guests() g where g.registered) as guests_desk`
for (const [who, uid] of [['the super admin', U.main], ['B’s owner', ownerB], ['A’s hotel admin', U.ekoAdmin]]) {
  const r17 = (await as('authenticated', uid, (tx) => tx.query(rls17))).rows[0]
  check(`the desk lists hold exactly what RLS shows ${who}`, String(r17.by_rls) === String(r17.by_desk) && String(r17.guests_rls) === String(r17.guests_desk), JSON.stringify(r17).slice(0, 300))
}
for (const [role, uid] of [['authenticated', U.alice], ['authenticated', U.bob]]) {
  const r17 = (await as(role, uid, (tx) => tx.query(`select (select count(*)::int from app.desk_bookings()) b, (select count(*)::int from app.desk_guests()) g`))).rows[0]
  check('a guest gets nothing from the desk functions, not even their own booking', r17.b === 0 && r17.g === 0, JSON.stringify(r17))
}
for (const call17 of ['admin_bookings_page()', 'admin_guests_page()', 'admin_desk_overview()']) {
  g18 = await attempt('authenticated', U.alice, `select ${call17}`)
  check(`a guest can't call ${call17} (42501)`, !g18.ok && g18.code === '42501', g18.code)
  g18 = await attempt('anon', null, `select ${call17}`)
  check(`a visitor can't call ${call17} (42501)`, !g18.ok && g18.code === '42501', g18.code)
}

// Writes across organizations are refused or change nothing.
g18 = await attempt('authenticated', ownerB, `update room_types set base_price = 1 where hotel_id = '${eko.id}'`)
check('B’s owner cannot change A’s prices', g18.ok && g18.affected === 0, g18.message)
g18 = await attempt('authenticated', U.ekoAdmin, `update room_types set base_price = 1 where hotel_id = '${hotelB}'`)
check('A’s hotel admin cannot change B’s prices', g18.ok && g18.affected === 0, g18.message)
g18 = await attempt('authenticated', ownerB, `update bookings set notes = 'x' where hotel_id = '${eko.id}'`)
check('B’s owner cannot touch A’s bookings', g18.ok && g18.affected === 0, g18.message)
g18 = await attempt('authenticated', ownerB, `select admin_create_booking('${ekoRoom.id}', current_date + 40, current_date + 41, 1)`)
check('B’s owner cannot book A’s rooms at the desk', !g18.ok, g18.code)
g18 = await attempt('authenticated', U.ekoAdmin, `select admin_record_payment('${keptId}', 1, 'cash')`)
check('A’s hotel admin cannot record a payment on B’s booking', !g18.ok, g18.code)
g18 = await attempt('authenticated', ownerB, `insert into room_blocks (hotel_id, room_id, starts_on, ends_on) values ('${eko.id}', '${ekoRoom.id}', current_date + 50, current_date + 51)`)
check('B’s owner cannot block A’s rooms (42501)', !g18.ok && g18.code === '42501', g18.code)

// The super admin sees both; guests still see the public catalogue of both.
const mainSees = await as('authenticated', U.main, async (tx) => (await tx.query(`select count(distinct organization_id)::int as orgs from bookings`)).rows[0])
check('the super admin sees bookings of both organizations', mainSees.orgs === 2, JSON.stringify(mainSees))
g18 = await attempt('anon', null, `select hotel_id from room_types where hotel_id in ('${eko.id}', '${hotelB}')`)
check('visitors still see both hotels’ public room types', g18.ok && new Set(g18.rows.map((r) => r.hotel_id)).size === 2, JSON.stringify(g18.rows))
g18 = await attempt('authenticated', U.alice, `select id from hotels where id in ('${eko.id}', '${hotelB}')`)
check('signed-in guests still see both active hotels', g18.ok && g18.rows.length === 2, JSON.stringify(g18.rows))

// A membership limited to some properties stays limited, even if its last property goes away.
await db.exec(`delete from membership_hotels where user_id = '${U.ekoAdmin}'`)
check('a limited membership with no property left covers nothing (no widening to the whole organization)',
  (await one(`select all_properties from memberships where user_id = $1`, [U.ekoAdmin])).all_properties === false)
g18 = await attempt('authenticated', U.ekoAdmin, `select count(*)::int n from bookings`)
check('…and they then see no bookings at all', g18.ok && g18.rows[0].n === 0, JSON.stringify(g18.rows))
await db.exec('rollback to savepoint isolation18')

// --- Stage 18.4: owner self-signup -------------------------------------------------------------
const slugOf = async (role, s) => (await attempt(role, null, `select slug_available($1) v`, [s])).rows?.[0]?.v
let v184 = await slugOf('anon', 'harbour-house-valletta')
check('slug_available: anyone may ask; a used address is taken', v184?.available === false && v184.reason === 'taken', JSON.stringify(v184))
v184 = await slugOf('anon', 'for-hotels')
check('slug_available: reserved addresses are refused', v184?.available === false && v184.reason === 'reserved', JSON.stringify(v184))
v184 = await slugOf('authenticated', 'ab')
check('slug_available: too short or badly shaped is invalid', v184?.available === false && v184.reason === 'invalid', JSON.stringify(v184))
v184 = await slugOf('anon', '  Sunrise-Lekki ')
check('slug_available: a free address is available (trimmed, lowercased)', v184?.available === true && v184.slug === 'sunrise-lekki', JSON.stringify(v184))

const owner184 = '00000000-0000-4000-8000-000000018401'
const meta184 = (extra = {}) => JSON.stringify({ signup: 'owner', full_name: 'Ada Sunrise', organization_name: 'Sunrise Hotels', property_name: 'Sunrise Lekki',
  slug: 'sunrise-lekki', city: 'Lagos', country: 'Nigeria', currency: 'ngn', ...extra })
const signup184 = async (id, email, meta) => {
  await db.exec('savepoint s184')
  try {
    await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, $3::jsonb)`, [id, email, meta])
    await db.exec('release savepoint s184')
    return { ok: true }
  } catch (e) {
    await db.exec('rollback to savepoint s184')
    return { ok: false, code: e.code, message: e.message }
  }
}
let r184 = await signup184(owner184, 'ada@sunrise.test', meta184())
check('owner signup succeeds', r184.ok, r184.message)
const made184 = await one(`select o.name org, o.owner_user_id = $1 owns, h.slug, h.status, h.is_active, h.currency, h.organization_id = o.id in_org,
  m.role, m.all_properties, a.role admin_role, a.full_name,
  (select raw_app_meta_data ->> 'staff' from auth.users where id = $1) staff,
  (select count(*)::int from users where id = $1) guest_rows
  from hotels h join organizations o on o.id = h.organization_id
  join memberships m on m.organization_id = o.id and m.user_id = $1 join admins a on a.id = $1 where h.slug = 'sunrise-lekki'`, [owner184])
check('… creates the organization, a pending property (inactive, its currency), the owner membership and a staff profile',
  made184?.org === 'Sunrise Hotels' && made184.owns && made184.status === 'pending' && made184.is_active === false && made184.currency === 'NGN' &&
  made184.role === 'owner' && made184.all_properties && made184.admin_role === 'hotel_admin' && made184.full_name === 'Ada Sunrise', JSON.stringify(made184))
check('… the account is staff (app_metadata) and gets no guest profile', made184?.staff === 'true' && made184.guest_rows === 0, JSON.stringify(made184))
const hotel184 = (await one(`select id from hotels where slug = 'sunrise-lekki'`)).id
check("… the new owner manages and edits their property, and can't see other organizations' hotels",
  (await as('authenticated', owner184, (tx) => tx.query(`select app.edits_hotel($1) e, app.manages_hotel($2) m`, [hotel184, valletta.id]))).rows[0].e === true &&
  (await as('authenticated', owner184, (tx) => tx.query(`select app.manages_hotel($1) m`, [valletta.id]))).rows[0].m === false)
const pub184 = await attempt('anon', null, `select count(*)::int n from hotels where slug = 'sunrise-lekki'`)
check('… guests do not see a pending property', pub184.ok && pub184.rows[0].n === 0, JSON.stringify(pub184))
r184 = await attempt('authenticated', owner184, `update hotels set status = 'active' where id = $1`, [hotel184])
const still184 = await one(`select status from hotels where id = $1`, [hotel184])
check("… the owner can't approve their own property", (!r184.ok || r184.affected === 0 || still184.status === 'pending') && still184.status === 'pending', JSON.stringify(r184))

const counts184 = async () => (await one(`select (select count(*) from auth.users)::int u, (select count(*) from organizations)::int o, (select count(*) from hotels)::int h,
  (select count(*) from memberships)::int m, (select count(*) from admins)::int a`))
const before184 = await counts184()
r184 = await signup184('00000000-0000-4000-8000-000000018402', 'b@sunrise.test', meta184({ slug: 'sunrise-lekki' }))
check('a taken address refuses the whole signup (RVO02)', !r184.ok && r184.code === 'RVO02', r184.code + ' ' + r184.message)
r184 = await signup184('00000000-0000-4000-8000-000000018403', 'c@sunrise.test', meta184({ slug: 'admin' }))
check('a reserved address refuses the whole signup (RVO01)', !r184.ok && r184.code === 'RVO01', r184.code)
r184 = await signup184('00000000-0000-4000-8000-000000018404', 'd@sunrise.test', meta184({ slug: 'Bad Slug' }))
check('a badly shaped address is refused', !r184.ok && r184.code === '22023', r184.code)
r184 = await signup184('00000000-0000-4000-8000-000000018405', 'e@sunrise.test', meta184({ city: '' }))
check('missing details are refused', !r184.ok && r184.code === '22023', r184.code)
r184 = await signup184('00000000-0000-4000-8000-000000018406', 'f@sunrise.test', meta184({ slug: 'sunrise-two', currency: 'naira' }))
check('a bad currency is refused', !r184.ok && r184.code === '22023', r184.code)
check('… and a refused signup leaves nothing behind (no account, organization, property, membership or staff row)',
  JSON.stringify(await counts184()) === JSON.stringify(before184), JSON.stringify([before184, await counts184()]))
r184 = await signup184('00000000-0000-4000-8000-000000018407', 'guest184@example.com', JSON.stringify({ full_name: 'Plain Guest', slug: 'whatever' }))
const g184 = await one(`select (select count(*)::int from users where id = $1) guest, (select count(*)::int from admins where id = $1) staff,
  (select raw_app_meta_data ->> 'staff' from auth.users where id = $1) flag`, ['00000000-0000-4000-8000-000000018407'])
check('a guest signup is unchanged: guest profile, not staff', r184.ok && g184.guest === 1 && g184.staff === 0 && g184.flag == null, JSON.stringify(g184))

r184 = await attempt('postgres', null, `update hotels set slug = 'api' where id = $1`, [hotel184])
check('no hotel may take a reserved address, even by update', !r184.ok && r184.code === '23514', r184.code)
r184 = await attempt('postgres', null, `update hotels set slug = 'ab' where id = $1`, [hotel184])
check('addresses are at least 3 characters', !r184.ok && r184.code === '23514', r184.code)
r184 = await attempt('anon', null, `select app.slug_problem('x')`)
check('app.slug_problem is not callable by guests', !r184.ok, r184.code)

// --- Stage 18.12: a new property starts with sample data ------------------------------------------
const samples1812 = async (tx = db) => (await tx.query(`select
    (select jsonb_agg(jsonb_build_object('name', name, 'price', base_price, 'sample', is_sample) order by base_price) from room_types where hotel_id = $1) types,
    (select jsonb_agg(jsonb_build_object('number', room_number, 'sample', is_sample) order by room_number) from rooms where hotel_id = $1) rooms,
    (select jsonb_agg(jsonb_build_object('name', name, 'price', price, 'pricing', pricing, 'sample', is_sample) order by name) from services where hotel_id = $1) services,
    (select cancellation_policy from hotel_settings where hotel_id = $1) policy,
    (select sample_policy from hotel_setup where hotel_id = $1) sample_policy`, [hotel184])).rows[0]
let w1812 = await samples1812()
check('18.12 a new property starts with two sample room types priced in its currency (NGN)',
  w1812.types?.length === 2 && w1812.types.every((t) => t.sample) && Number(w1812.types[0].price) === 35000 && Number(w1812.types[1].price) === 55000, JSON.stringify(w1812.types))
check('18.12 … five sample rooms, two sample extras and a sample cancellation policy',
  w1812.rooms?.length === 5 && w1812.rooms.every((r) => r.sample) && w1812.services?.length === 2 && w1812.services.every((s) => s.sample)
  && w1812.policy.length > 30 && w1812.sample_policy === true, JSON.stringify(w1812))
check('18.12 established hotels get none', (await one(`select count(*)::int n from room_types where is_sample`)).n === 2)
w1812 = await attempt('authenticated', owner184, `select hotel_setup_status($1) s`, [hotel184])
const msgs1812 = (w1812.rows?.[0]?.s?.problems ?? []).map((p) => `${p.step}:${p.message}`)
check('18.12 the setup status counts the samples', JSON.stringify(w1812.rows?.[0]?.s?.samples) === JSON.stringify({ rooms: 5, policy: true, services: 2, room_types: 2 }),
  JSON.stringify(w1812.rows?.[0]?.s?.samples))
check('18.12 … and until someone checks them, the wizard lists each kind of sample as unfinished',
  ['2:Check the sample room types', '3:Check the sample rooms', '4:Check the sample extras', '5:Check the sample cancellation policy'].every((m) => msgs1812.some((x) => x.startsWith(m))), JSON.stringify(msgs1812))
w1812 = await as('authenticated', owner184, async (tx) => {
  await tx.query(`update room_types set base_price = 40000 where hotel_id = $1 and name = 'Standard Room'`, [hotel184])
  await tx.query(`update hotel_settings set cancellation_policy = 'Free cancellation until the day before arrival.' where hotel_id = $1`, [hotel184])
  await tx.query(`update rooms set is_sample = true where hotel_id = $1`, [hotel184])
  await tx.query(`insert into services (hotel_id, name, price, pricing, is_sample) values ($1, 'Late checkout', 5000, 'per_booking', true)`, [hotel184])
  return samples1812(tx)
})
check('18.12 editing a sample makes it the team\'s own (only that one)',
  w1812.types.find((t) => t.name === 'Standard Room')?.sample === false && w1812.types.find((t) => t.name === 'Deluxe Room')?.sample === true, JSON.stringify(w1812.types))
check('18.12 … the same for the policy', w1812.sample_policy === false, String(w1812.sample_policy))
check('18.12 … and nobody marks their own rows as samples', w1812.services.find((s) => s.name === 'Late checkout')?.sample === false, JSON.stringify(w1812.services))
w1812 = await as('authenticated', owner184, async (tx) => {
  const r = (await tx.query(`select resolve_sample_data($1, 'keep') r`, [hotel184])).rows[0].r
  return { r, s: await samples1812(tx) }
})
check('18.12 "keep" makes every sample the team\'s own, as it is',
  w1812.r.room_types === 2 && w1812.r.rooms === 5 && w1812.r.services === 2 && w1812.r.policy === true
  && [...w1812.s.types, ...w1812.s.rooms, ...w1812.s.services].every((x) => !x.sample) && w1812.s.policy.length > 30
  && !w1812.r.setup.problems.some((p) => /sample/.test(p.message)) && w1812.r.setup.samples.room_types === 0 && w1812.r.setup.samples.policy === false, JSON.stringify(w1812.r))
for (const [who, uid, code] of [['staff of another organization', U.ekoAdmin, 'P0002'], ['guests', null, '42501']]) {
  w1812 = await attempt(who === 'guests' ? 'anon' : 'authenticated', uid, `select resolve_sample_data('${hotel184}', 'remove')`)
  check(`18.12 … ${who} can't change them (${code})`, !w1812.ok && w1812.code === code, w1812.code)
}
w1812 = await attempt('authenticated', owner184, `select resolve_sample_data('${hotel184}', 'tidy')`)
check('18.12 … an unknown action → 22023', !w1812.ok && w1812.code === '22023', w1812.code)
// "remove", for real: the 18.5 checks below start from an empty property.
await db.exec('savepoint s1812'); await db.exec('set local role authenticated')
await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [owner184])
const removed1812 = (await db.query(`select resolve_sample_data($1, 'remove') r`, [hotel184])).rows[0].r
await db.exec('reset role'); await db.exec('release savepoint s1812')
w1812 = await samples1812()
check('18.12 "remove" deletes the sample rooms, room types and extras, and empties the sample policy',
  removed1812.rooms === 5 && removed1812.room_types === 2 && removed1812.services === 2 && removed1812.policy === true
  && w1812.types === null && w1812.rooms === null && w1812.services === null && w1812.policy === '' && w1812.sample_policy === false, JSON.stringify([removed1812, w1812]))
w1812 = await as('postgres', null, async (tx) => {
  const h = (await tx.query(`insert into hotels (slug, name, city, country, currency, organization_id, status, is_active)
    select 'live-from-start', 'Live From Start', 'Lagos', 'Nigeria', 'NGN', organization_id, 'active', true from hotels where id = $1 returning id`, [hotel184])).rows[0].id
  return (await tx.query(`select count(*)::int n from room_types where hotel_id = $1`, [h])).rows[0].n
})
check('18.12 a property created live (not pending) gets no samples', w1812 === 0, String(w1812))

// --- Stage 18.5: the setup wizard ----------------------------------------------------------------
const setupRow = async () => one(`select step, submitted_at, submitted_by from hotel_setup where hotel_id = $1`, [hotel184])
check('a property that starts pending (owner signup) gets a setup wizard at step 1', (await setupRow())?.step === 1)
check('… established hotels have none', (await one(`select count(*)::int n from hotel_setup where hotel_id = $1`, [valletta.id])).n === 0)
let w185 = await attempt('authenticated', owner184, `select step from hotel_setup where hotel_id = $1`, [hotel184])
check('… the owner sees their setup', w185.ok && w185.rows.length === 1, JSON.stringify(w185))
w185 = await attempt('authenticated', U.ekoAdmin, `select step from hotel_setup where hotel_id = $1`, [hotel184])
check("… staff of another organization don't", w185.ok && w185.rows.length === 0, JSON.stringify(w185))
w185 = await attempt('anon', null, `select step from hotel_setup`)
check('… guests never see setup progress', !w185.ok, w185.code)
w185 = await attempt('authenticated', owner184, `update hotel_setup set step = 3 where hotel_id = $1 returning step`, [hotel184])
check('the owner moves the wizard on (the step is remembered)', w185.ok && w185.rows[0]?.step === 3, JSON.stringify(w185))
await db.query(`update hotel_setup set step = 3 where hotel_id = $1`, [hotel184])
w185 = await attempt('authenticated', owner184, `update hotel_setup set step = 9 where hotel_id = $1`, [hotel184])
check('… only steps 1–6 exist', !w185.ok && w185.code === '23514', w185.code)
w185 = await attempt('authenticated', owner184, `update hotel_setup set submitted_at = now() where hotel_id = $1`, [hotel184])
check("… and nobody marks it submitted by hand (only the submit RPC does)", !w185.ok && w185.code === '42501', w185.code)

const status185 = async (uid) => attempt('authenticated', uid, `select hotel_setup_status($1) s`, [hotel184])
w185 = await status185(owner184)
const probs185 = w185.rows?.[0]?.s?.problems ?? []
check('hotel_setup_status lists what is missing, step by step', w185.ok && w185.rows[0].s.step === 3 && w185.rows[0].s.status === 'pending'
  && [1, 2, 5].every((s) => probs185.some((p) => p.step === s)), JSON.stringify(w185.rows?.[0]?.s))
w185 = await status185(U.ekoAdmin)
check("… staff of another organization can't read it (not found)", !w185.ok && w185.code === 'P0002', w185.code)
w185 = await attempt('anon', null, `select hotel_setup_status($1)`, [hotel184])
check('… nor can guests', !w185.ok && w185.code === '42501', w185.code)
w185 = await attempt('authenticated', U.main, `select hotel_setup_status($1) s`, [valletta.id])
check('… a hotel without a wizard has no setup (null)', w185.ok && w185.rows[0].s === null, JSON.stringify(w185))

const submit185 = async (uid) => keep12('authenticated', uid, `select submit_hotel_for_review($1) s`, [hotel184])
w185 = await submit185(owner184)
check('an unfinished property is refused, naming what is missing (RVO03)', !w185.ok && w185.code === 'RVO03' && /room type/.test(w185.message), w185.message)
w185 = await submit185(U.ekoAdmin)
check("staff of another organization can't submit it", !w185.ok && w185.code === 'P0002', w185.code)

// The team finishes each step (as the owner: RLS lets them).
const fill185 = [
  [`update hotels set description = 'Ten calm rooms by the lagoon in Lekki, ten minutes from the beach.', address = '4 Admiralty Way' where id = $1`, [hotel184]],
  [`insert into room_types (hotel_id, name, description, base_price, max_adults, max_children) values ($1, 'Lagoon King', '', 0, 2, 0)`, [hotel184]],
]
for (const [sql, params] of fill185) {
  await db.exec('savepoint f185'); await db.exec('set local role authenticated')
  await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [owner184])
  await db.query(sql, params)
  await db.exec('reset role'); await db.exec('release savepoint f185')
}
const type185 = (await one(`select id from room_types where hotel_id = $1`, [hotel184])).id
let p185 = (await status185(owner184)).rows[0].s.problems
check('… problems clear as steps are done: now rooms, a price and the policy', p185.map((p) => p.step).join(',') === '3,4,5', JSON.stringify(p185))
await db.query(`insert into rooms (hotel_id, room_type_id, room_number) values ($1, $2, '101')`, [hotel184, type185])
await db.query(`update room_types set base_price = 85000 where id = $1`, [type185])
await db.query(`update hotel_settings set cancellation_policy = 'Free cancellation up to 2 days before arrival.' where hotel_id = $1`, [hotel184])
p185 = (await status185(owner184)).rows[0].s.problems
check('… and nothing is left once every step is done', p185.length === 0, JSON.stringify(p185))

const inbox185 = async () => (await one(`select count(*)::int n from notifications where user_id = $1 and kind = 'property_submitted' and hotel_id = $2`, [U.main, hotel184])).n
w185 = await submit185(owner184)
const after185 = await setupRow()
check('the owner submits it for review: submitted, at the review step, still pending', w185.ok && !!after185.submitted_at && after185.submitted_by === owner184
  && after185.step === 6 && (await one(`select status, is_active from hotels where id = $1`, [hotel184])).status === 'pending', JSON.stringify([w185, after185]))
check('… and the super admin is told', (await inbox185()) === 1)
check('… while the owner is not (only main admins review)', (await one(`select count(*)::int n from notifications where user_id = $1 and kind = 'property_submitted'`, [owner184])).n === 0)
w185 = await submit185(owner184)
check('submitting again is harmless (no second notification)', w185.ok && (await inbox185()) === 1, JSON.stringify(w185))
await db.query(`update hotels set status = 'active' where id = $1`, [hotel184])
w185 = await submit185(owner184)
check('a live property is not submitted again (RVO04)', !w185.ok && w185.code === 'RVO04', w185.code)
await db.query(`update hotels set status = 'pending' where id = $1`, [hotel184])

// --- Stage 18.6: property addresses and single-tenant hosting -------------------------------------
const site186 = async (role, slug) => attempt(role, null, `select site_status($1) s`, [slug])
let w186 = await site186('anon', 'harbour-house-valletta')
check('site_status: a live property opens its booking site (anyone may ask)', w186.ok && w186.rows[0].s?.status === 'active'
  && w186.rows[0].s?.name === 'Harbour House Valletta', JSON.stringify(w186))
w186 = await site186('anon', 'sunrise-lekki')
check('… a property still being set up is "coming soon" (pending, with the name it chose)', w186.ok && w186.rows[0].s?.status === 'pending'
  && w186.rows[0].s?.name === 'Sunrise Lekki', JSON.stringify(w186))
await db.query(`update hotels set status = 'suspended' where id = $1`, [valletta.id])
w186 = await site186('authenticated', 'harbour-house-valletta')
check('… a suspended one says so', w186.ok && w186.rows[0].s?.status === 'suspended', JSON.stringify(w186))
await db.query(`update hotels set status = 'active' where id = $1`, [valletta.id])
w186 = await site186('anon', 'no-such-hotel')
check('… an address no property uses is null (a 404)', w186.ok && w186.rows[0].s === null, JSON.stringify(w186))
w186 = await site186('anon', '  Harbour-House-Valletta ')
check('… case and spaces are ignored', w186.ok && w186.rows[0].s?.slug === 'harbour-house-valletta', JSON.stringify(w186))
w186 = await site186('anon', 'sunrise-lekki')
check('… and it reveals nothing else (slug, name, status, since 18.10 whether its trial locked it, its logo and live sister properties, what kind of property it is and whether it has a website)',
  w186.ok && Object.keys(w186.rows[0].s).sort().join() === 'locked,logo_path,logo_url,name,properties,property_type,slug,status,website', JSON.stringify(w186))
check('… a property still being set up lists no sister properties (only live ones are listed)', w186.ok && w186.rows[0].s.properties.length === 0, JSON.stringify(w186))

// The property site: the hotel's own logo, and the organization's live properties for its Hotels/Rooms link.
const live186 = (await one(`select count(*)::int n from hotels h where organization_id = (select organization_id from hotels where id = $1)
  and app.hotel_is_public(h.id)`, [valletta.id])).n
w186 = await site186('anon', 'harbour-house-valletta')
const props186 = w186.rows[0].s.properties
check('site_status lists the live properties of the same organization, by name, with slug, name and logo', props186.length === live186 && live186 > 1
  && props186.some((p) => p.slug === 'harbour-house-valletta') && props186.every((p) => Object.keys(p).sort().join() === 'logo_path,logo_url,name,slug')
  && props186.map((p) => p.name).join('|') === [...props186.map((p) => p.name)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join('|'), JSON.stringify(props186))
check('… never an inactive one or another organization\'s', !props186.some((p) => p.slug === 'sunrise-lekki')
  && (await one(`select count(*)::int n from hotels where slug = any($1) and not is_active`, [props186.map((p) => p.slug)])).n === 0)
check('a hotel has no logo until it sets one (its site shows its name)', w186.rows[0].s.logo_url === null)
let logo186 = await attempt('authenticated', owner184, `update hotels set logo_url = 'https://img.example.com/sunrise.png' where id = $1 returning logo_url`, [hotel184])
check('the owner sets their hotel\'s logo (an https link)', logo186.ok && logo186.rows[0]?.logo_url === 'https://img.example.com/sunrise.png', JSON.stringify(logo186))
logo186 = await attempt('authenticated', owner184, `update hotels set logo_url = 'http://img.example.com/x.png' where id = $1`, [hotel184])
check('… only https links (no http, javascript: or data:)', !logo186.ok && logo186.code === '23514', JSON.stringify(logo186))
logo186 = await attempt('authenticated', owner184, `update hotels set logo_url = 'https://evil.example.com/x.png' where id = $1 returning id`, [valletta.id])
check('… and never another organization\'s hotel', !logo186.ok || logo186.rows.length === 0, JSON.stringify(logo186))
await db.query(`update hotels set logo_url = 'https://img.example.com/valletta.png' where id = $1`, [valletta.id])
w186 = await site186('anon', 'harbour-house-valletta')
check('… and its site shows it', w186.rows[0].s.logo_url === 'https://img.example.com/valletta.png'
  && w186.rows[0].s.properties.find((p) => p.slug === 'harbour-house-valletta')?.logo_url === 'https://img.example.com/valletta.png', JSON.stringify(w186))
await db.query(`update hotels set logo_url = null where id = $1`, [valletta.id])

// An uploaded logo: a file in the hotel's own folder of the room-images bucket (<hotel>/logo/<uuid>.<ext>).
const file186 = `${hotel184}/logo/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png`
logo186 = await attempt('authenticated', owner184, `insert into storage.objects (bucket_id, name) values ('room-images', $1)`, [file186])
check('the owner uploads a logo file into their hotel\'s folder', logo186.ok, logo186.message)
logo186 = await attempt('authenticated', owner184, `insert into storage.objects (bucket_id, name) values ('room-images', $1)`,
  [`${valletta.id}/logo/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png`])
check('… never into another organization\'s hotel folder', !logo186.ok, JSON.stringify(logo186))
logo186 = await attempt('authenticated', owner184, `update hotels set logo_url = 'https://img.example.com/x.png', logo_path = $2 where id = $1`, [hotel184, file186])
check('… and a hotel has one logo: a link or a file, never both', !logo186.ok && logo186.code === '23514', JSON.stringify(logo186))
logo186 = await attempt('authenticated', owner184, `update hotels set logo_url = null, logo_path = $2 where id = $1 returning logo_path`, [hotel184, file186])
check('the owner sets the uploaded file as the logo', logo186.ok && logo186.rows[0]?.logo_path === file186, JSON.stringify(logo186))
for (const [why, path] of [
  ['another hotel\'s folder', `${valletta.id}/logo/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png`],
  ['a room photo folder', `${hotel184}/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.png`],
  ['an SVG', `${hotel184}/logo/0b5c3f3e-9a6b-4f1c-8d2e-1a2b3c4d5e6f.svg`],
  ['a climb out of the folder', `${hotel184}/logo/../../x.png`],
]) {
  logo186 = await attempt('postgres', null, `update hotels set logo_path = $2 where id = $1`, [hotel184, path])
  check(`… the path must be <hotel>/logo/<uuid>.<png|jpg|webp|avif>: not ${why}`, !logo186.ok && logo186.code === '23514', JSON.stringify(logo186))
}
await db.query(`update hotels set logo_url = null, logo_path = $2 where id = $1`, [hotel184, file186])
w186 = await site186('anon', 'sunrise-lekki')
check('… site_status gives the file\'s path for the server to turn into an address', w186.rows[0].s?.logo_path === file186
  && w186.rows[0].s.logo_url === null, JSON.stringify(w186))
await db.query(`update hotels set logo_path = null where id = $1`, [hotel184])

check('owner sign-up is open by default (owner_signup = "on")', (await one(`select value #>> '{}' v from app_config where key = 'owner_signup'`))?.v === 'on')
w186 = await attempt('postgres', null, `update app_config set value = '"maybe"' where key = 'owner_signup'`)
check('… only "on" or "off" is allowed', !w186.ok && w186.code === '23514', w186.code)
w186 = await attempt('authenticated', U.ekoAdmin, `update app_config set value = '"off"' where key = 'owner_signup' returning key`)
check("… staff other than the main admin can't change it", !w186.ok || w186.rows.length === 0, JSON.stringify(w186))
await db.query(`update app_config set value = '"off"' where key = 'owner_signup'`)
const closed186 = await signup184('00000000-0000-4000-8000-000000018601', 'closed@sunrise.test', meta184({ slug: 'closed-signup', property_name: 'Closed' }))
check('with sign-up "off" Postgres refuses the owner account itself (RVO05)', !closed186.ok && closed186.code === 'RVO05', JSON.stringify(closed186))
check('… and nothing was created', (await one(`select count(*)::int n from hotels where slug = 'closed-signup'`)).n === 0
  && (await one(`select count(*)::int n from auth.users where email = 'closed@sunrise.test'`)).n === 0)
const guest186 = await signup184('00000000-0000-4000-8000-000000018602', 'guest186@example.com', JSON.stringify({ full_name: 'Guest' }))
check('… guests still register as usual', guest186.ok, JSON.stringify(guest186))
await db.query(`update app_config set value = '"on"' where key = 'owner_signup'`)
const open186 = await signup184('00000000-0000-4000-8000-000000018603', 'open@sunrise.test', meta184({ slug: 'open-signup', property_name: 'Open' }))
check('… and with "on" owners sign up again', open186.ok && (await one(`select status from hotels where slug = 'open-signup'`))?.status === 'pending', JSON.stringify(open186))

// --- Stage 18.7: "manage my booking" links ---------------------------------------------------------
const hold187 = (await hold8(700, 703, 1, 2, [], 'manage-link-187')).v
const done187 = await checkout9(hold187.hold_group, 'manage-link-187', { name: 'Lin Guest', email: 'lin187@example.com', phone: '+356 2100 1870' })
await db.query(`update bookings set status_id = 2 where hold_group = $1`, [hold187.hold_group])
const b187 = await one(`select reference, hotel_id, guest_email, check_out::text check_out from bookings where hold_group = $1 and confirmed_at is not null`, [hold187.hold_group])
check('18.7 fixture: an upcoming confirmed booking (booked as a guest, no account)', done187.ok && !!b187?.reference, done187.message)
let w187 = await attempt('anon', null, `select issue_booking_link($1) t`, [b187.reference])
check('only the server issues links (anon refused)', !w187.ok && w187.code === '42501', w187.code)
w187 = await attempt('authenticated', U.main, `select issue_booking_link($1) t`, [b187.reference])
check('… staff too (it is the Edge Function, when it sends an email)', !w187.ok && w187.code === '42501', w187.code)
const token187 = (await one(`select issue_booking_link($1) t`, [b187.reference])).t
check('a link token is 64 random hex characters', /^[0-9a-f]{64}$/.test(token187), token187)
const row187 = await one(`select * from booking_links where booking_reference = $1 order by created_at desc limit 1`, [b187.reference])
check('… only its SHA-256 hash is stored, never the token', row187.token_hash !== token187 && !JSON.stringify(row187).includes(token187)
  && row187.token_hash === (await one(`select encode(sha256(convert_to($1, 'UTF8')), 'hex') h`, [token187])).h)
check('… it expires 30 days after check-out', Math.abs(new Date(row187.expires_at) - (new Date(`${b187.check_out}T00:00:00Z`).getTime() + 30 * 86_400_000)) < 86_400_000 * 1.01, String(row187.expires_at))
const second187 = (await one(`select issue_booking_link($1) t`, [b187.reference])).t
check('… and each email gets its own link', second187 !== token187)
w187 = await attempt('service_role', null, `select issue_booking_link('RV-00000000') t`)
check('… only for a confirmed booking (P0002)', !w187.ok && w187.code === 'P0002', w187.code)

w187 = await attempt('anon', null, `select booking_by_link($1) b`, [token187])
check('the link opens the booking for anyone holding it (no email, no account)', w187.ok && w187.rows[0].b.reference === b187.reference
  && w187.rows[0].b.guest.email === b187.guest_email, JSON.stringify(w187).slice(0, 200))
await db.query(`select booking_by_link($1)`, [token187])
check('… and records when it was last used', !!(await one(`select last_used_at from booking_links where id = $1`, [row187.id])).last_used_at)
w187 = await attempt('anon', null, `select booking_by_link($1) b`, ['f'.repeat(64)])
check('a link that was never issued opens nothing (P0002)', !w187.ok && w187.code === 'P0002' && /isn't valid/.test(w187.message), w187.message)
w187 = await attempt('anon', null, `select booking_by_link($1) b`, [b187.reference])
check('… nor does a reference (or anything not shaped like a token)', !w187.ok && w187.code === 'P0002', w187.code)
await db.query(`update booking_links set expires_at = now() - interval '1 minute' where id = $1`, [row187.id])
w187 = await attempt('anon', null, `select booking_by_link($1) b`, [token187])
check('an expired link says so (RVT01)', !w187.ok && w187.code === 'RVT01' && /expired/.test(w187.message), w187.message)
await db.query(`update booking_links set expires_at = now() + interval '1 day', revoked_at = now() where id = $1`, [row187.id])
w187 = await attempt('anon', null, `select booking_by_link($1) b`, [token187])
check('a revoked link opens nothing', !w187.ok && w187.code === 'P0002', w187.code)
await db.query(`update booking_links set revoked_at = null where id = $1`, [row187.id])

w187 = await attempt('anon', null, `select id from booking_links`)
check('guests never read the links table', !w187.ok && w187.code === '42501', w187.code)
w187 = await attempt('authenticated', U.main, `select id, last_used_at from booking_links where booking_reference = $1`, [b187.reference])
check('staff of the hotel see that links were sent and used', w187.ok && w187.rows.length >= 2, JSON.stringify(w187).slice(0, 160))
w187 = await attempt('authenticated', U.main, `select token_hash from booking_links`)
check('… but never the hashes', !w187.ok && w187.code === '42501', w187.code)
w187 = await attempt('authenticated', owner184, `select id from booking_links where booking_reference = $1`, [b187.reference])
check("… and other organizations' staff see nothing", w187.ok && w187.rows.length === 0, JSON.stringify(w187))

w187 = await attempt('anon', null, `select cancel_booking_by_link($1) b`, [token187])
check('the guest cancels from the link, as with reference + email (rolled back here)', w187.ok && w187.rows[0].b.status === 'cancelled'
  && w187.rows[0].b.already_cancelled === false, w187.message ?? JSON.stringify(w187.rows?.[0]?.b).slice(0, 160))
w187 = await attempt('anon', null, `select cancel_booking_by_link($1) b`, ['e'.repeat(64)])
check('… a made-up link cancels nothing', !w187.ok && w187.code === 'P0002', w187.code)
w187 = await attempt('anon', null, `select cancel_booking($1, $2) b`, [b187.reference, 'someone@else.com'])
check('cancel_booking still needs the booking email', !w187.ok && w187.code === 'P0002', w187.code)
w187 = await attempt('anon', null, `select cancel_booking($1, $2) b`, [b187.reference, b187.guest_email])
check('… and still cancels with it (rolled back here)', w187.ok && w187.rows[0].b.status === 'cancelled', w187.message)
check('the booking itself is unchanged after those rolled-back cancels', (await one(`select status_id from bookings where reference = $1`, [b187.reference])).status_id === 2)

// --- Stage 18.8: the super-admin panel ---------------------------------------------------------------
const hist188 = async (id) => (await db.query(`select from_status, to_status, reason, actor_id from property_status_events where hotel_id = $1 order by created_at desc`, [id])).rows
check('18.8 every property has a status history (where it stood when the history began)',
  (await one(`select count(*)::int n from hotels h where not exists (select 1 from property_status_events e where e.hotel_id = h.id)`)).n === 0)
let w188 = await attempt('authenticated', owner184, `select hotel_id from property_status_events`)
check("18.8 … owners read their own property's history, nobody else's", w188.ok && w188.rows.length > 0 && w188.rows.every((r) => r.hotel_id === hotel184), JSON.stringify(w188).slice(0, 200))
w188 = await attempt('authenticated', U.ekoAdmin, `select count(*)::int n from property_status_events where hotel_id = $1`, [hotel184])
check('18.8 … staff of another organization see none of it', w188.ok && w188.rows[0].n === 0, JSON.stringify(w188))
w188 = await attempt('anon', null, `select count(*) from property_status_events`)
check('18.8 … guests see none of it', !w188.ok && w188.code === '42501', w188.code)
w188 = await attempt('authenticated', U.main, `insert into property_status_events (hotel_id, to_status) values ($1, 'active')`, [hotel184])
check('18.8 … and nobody writes it by hand (only the trigger)', !w188.ok && w188.code === '42501', w188.code)

const overview188 = async (uid, role = 'authenticated') => attempt(role, uid, `select admin_platform_overview() o`)
w188 = await overview188(U.main)
const ov188 = w188.rows?.[0]?.o
const orgOf188 = ov188?.organizations?.find((o) => o.properties.some((p) => p.id === hotel184))
const p188 = orgOf188?.properties.find((p) => p.id === hotel184)
check('18.8 admin_platform_overview: every organization with its owner and properties', w188.ok && ov188.organizations.length === (await one(`select count(*)::int n from organizations`)).n
  && orgOf188?.owner?.id === owner184 && !!orgOf188.owner.email && orgOf188.members >= 1, JSON.stringify(orgOf188)?.slice(0, 300))
check('18.8 … with counts: properties by status and those awaiting review', ov188?.totals.properties === (await one(`select count(*)::int n from hotels`)).n && ov188.totals.awaiting_review >= 1
  && ov188.totals.active + ov188.totals.pending + ov188.totals.suspended === ov188.totals.properties && typeof ov188.totals.bookings_30d === 'number', JSON.stringify(ov188?.totals))
check('18.8 … a submitted, finished property shows as ready (submitted, nothing missing, a room)', p188?.status === 'pending' && !!p188.submitted_at && p188.problems === 0 && p188.rooms === 1, JSON.stringify(p188))
w188 = await overview188(owner184)
check("18.8 … owners can't see the whole platform", !w188.ok && w188.code === '42501', w188.code)
w188 = await overview188(null, 'anon')
check('18.8 … nor can guests', !w188.ok && w188.code === '42501', w188.code)

const set188 = async (uid, hotel, status, reason = null) => keep12('authenticated', uid, `select admin_set_property_status($1, $2, $3) r`, [hotel, status, reason])
const inbox188 = async (kind) => (await one(`select count(*)::int n from notifications where user_id = $1 and kind = $2 and hotel_id = $3`, [owner184, kind, hotel184])).n
w188 = await set188(owner184, hotel184, 'active')
check('18.8 owners cannot approve their own property', !w188.ok && w188.code === '42501', w188.code)
w188 = await set188(U.ekoAdmin, hotel184, 'active')
check('18.8 … nor can other staff', !w188.ok && w188.code === '42501', w188.code)
w188 = await attempt('anon', null, `select admin_set_property_status($1, 'active')`, [hotel184])
check('18.8 … nor guests', !w188.ok && w188.code === '42501', w188.code)
w188 = await set188(U.main, '00000000-0000-4000-8000-00000000dead', 'active')
check('18.8 an unknown property → not found', !w188.ok && w188.code === 'P0002', w188.code)
w188 = await set188(U.main, hotel184, 'pending')
check('18.8 … and only active or suspended can be chosen', !w188.ok && w188.code === '22023', w188.code)

const org184 = (await one(`select organization_id o from hotels where id = $1`, [hotel184])).o
const fresh188 = (await one(`insert into hotels (name, slug, city, country, organization_id, is_active) values ('Draft Inn', 'draft-inn-188', 'Lagos', 'Nigeria', $1, false) returning id`, [org184])).id
w188 = await set188(U.main, fresh188, 'active')
check("18.8 approving a property its team hasn't submitted → RVO07", !w188.ok && w188.code === 'RVO07', w188.message)
await db.query(`update hotel_setup set submitted_at = now() where hotel_id = $1`, [fresh188])
w188 = await set188(U.main, fresh188, 'active')
check('18.8 … nor one that is unfinished (RVO03, naming what is missing)', !w188.ok && w188.code === 'RVO03' && /room type/.test(w188.message), w188.message)
w188 = await set188(U.main, fresh188, 'suspended', 'Spam')
check("18.8 … and a pending property can't be suspended (only live ones) → RVO06", !w188.ok && w188.code === 'RVO06', w188.code)
await db.query(`delete from hotels where id = $1`, [fresh188])

w188 = await set188(U.main, hotel184, 'active')
let h188 = await one(`select status, is_active from hotels where id = $1`, [hotel184])
check('18.8 the super admin approves a submitted, finished property: live and bookable', w188.ok && w188.rows[0].r.status === 'active' && h188.status === 'active' && h188.is_active === true, JSON.stringify([w188, h188]))
check('18.8 … the change is in its history, with who made it', (await hist188(hotel184))[0]?.to_status === 'active' && (await hist188(hotel184))[0]?.from_status === 'pending'
  && (await hist188(hotel184))[0]?.actor_id === U.main, JSON.stringify((await hist188(hotel184))[0]))
check('18.8 … and the owner is told it is approved', (await inbox188('property_approved')) === 1)
w188 = await set188(U.main, hotel184, 'active')
check('18.8 approving again → RVO06 (already active)', !w188.ok && w188.code === 'RVO06', w188.code)

w188 = await set188(U.main, hotel184, 'suspended')
check('18.8 suspending needs a reason (the owners see it)', !w188.ok && w188.code === '22023', w188.code)
w188 = await set188(U.main, hotel184, 'suspended', 'x'.repeat(501))
check('18.8 … of at most 500 characters', !w188.ok && w188.code === '22023', w188.code)
await db.query(`update hotels set is_featured = true where id = $1`, [hotel184])
w188 = await set188(U.main, hotel184, 'suspended', '  Guests reported the wrong address.  ')
h188 = await one(`select status, is_active, is_featured from hotels where id = $1`, [hotel184])
check('18.8 the super admin suspends a live property: hidden, unbookable, no longer featured', w188.ok && h188.status === 'suspended' && !h188.is_active && !h188.is_featured, JSON.stringify(h188))
check('18.8 … the reason is kept (trimmed) in its history', (await hist188(hotel184))[0]?.reason === 'Guests reported the wrong address.', JSON.stringify((await hist188(hotel184))[0]))
const sus188 = await one(`select body from notifications where user_id = $1 and kind = 'property_suspended' and hotel_id = $2`, [owner184, hotel184])
check('18.8 … and the owner is told why', /wrong address/.test(sus188?.body ?? ''), JSON.stringify(sus188))
w188 = await set188(U.main, hotel184, 'active')
check('18.8 the super admin reactivates it', w188.ok && (await one(`select status from hotels where id = $1`, [hotel184])).status === 'active'
  && (await hist188(hotel184))[0]?.reason === null && (await inbox188('property_reactivated')) === 1, JSON.stringify(w188))
await set188(U.main, hotel184, 'suspended', 'Second time')
check('18.8 … a second suspension tells the owner again (each change is its own notification)', (await inbox188('property_suspended')) === 2)
await set188(U.main, hotel184, 'active')
await keep12('authenticated', U.main, `update hotels set is_active = false where id = $1`, [hotel184])
check("18.8 the main admin's Active switch is logged too (no reason)", (await hist188(hotel184))[0]?.to_status === 'suspended' && (await hist188(hotel184))[0]?.reason === null,
  JSON.stringify((await hist188(hotel184))[0]))
await db.query(`update hotels set status = 'active' where id = $1`, [hotel184])

// --- Stage 18.9: owners add more properties (branches) ----------------------------------------------
const org189 = (await one(`select organization_id o from hotels where id = $1`, [hotel184])).o
const add189 = (uid, slug, org = org189, role = 'authenticated', name = 'Sunrise Ikeja') =>
  `select create_property('${org}', '${name}', '${slug}', 'Lagos', 'Nigeria', null, 'ngn') p`
let w189 = await as('authenticated', owner184, async (tx) => {
  const p = (await tx.query(add189(owner184, 'sunrise-ikeja'))).rows[0].p
  const h = (await tx.query(`select h.organization_id, h.status, h.is_active, h.currency, h.created_by, s.step, s.submitted_at
    from hotels h left join hotel_setup s on s.hotel_id = h.id where h.id = $1`, [p.id])).rows[0]
  return { p, h }
})
check('18.9 an owner adds a branch to their organization: pending, with its own address',
  w189.p.slug === 'sunrise-ikeja' && w189.p.status === 'pending' && w189.h?.organization_id === org189 && w189.h.status === 'pending' && w189.h.is_active === false,
  JSON.stringify(w189))
check('18.9 … with its own setup wizard from step 1, in the currency chosen, stamped with who added it',
  w189.h.step === 1 && w189.h.submitted_at === null && w189.h.currency === 'NGN' && w189.h.created_by === owner184, JSON.stringify(w189.h))
w189 = await as('authenticated', owner184, async (tx) => {
  const p = (await tx.query(add189(owner184, 'sunrise-ikeja'))).rows[0].p
  await tx.exec(`select set_config('request.jwt.claim.sub', '${U.ekoAdmin}', true)`)
  const other = (await tx.query(`select count(*)::int n from hotels where id = $1`, [p.id])).rows[0].n
  await tx.exec('reset role'); await tx.exec('set local role anon')
  const anon = (await tx.query(`select count(*)::int n from hotels where id = $1`, [p.id])).rows[0].n
  return { other, anon }
})
check("18.9 … other organizations' staff and guests can't see it", w189.other === 0 && w189.anon === 0, JSON.stringify(w189))
w189 = await attempt('authenticated', U.ekoAdmin, add189(U.ekoAdmin, 'sunrise-ikeja'))
check("18.9 staff of another organization can't add to it (42501)", !w189.ok && w189.code === '42501', w189.code)
w189 = await attempt('authenticated', U.alice, add189(U.alice, 'sunrise-ikeja'))
check("18.9 … nor can a guest account (42501)", !w189.ok && w189.code === '42501', w189.code)
w189 = await attempt('anon', null, add189(null, 'sunrise-ikeja'))
check('18.9 … and anon may not call it at all', !w189.ok && w189.code === '42501', w189.code)
w189 = await attempt('authenticated', owner184, add189(owner184, 'harbour-house-valletta'))
check('18.9 a taken address → RVO02', !w189.ok && w189.code === 'RVO02', w189.code)
w189 = await attempt('authenticated', owner184, add189(owner184, 'admin'))
check('18.9 a reserved address → RVO01', !w189.ok && w189.code === 'RVO01', w189.code)
w189 = await attempt('authenticated', owner184, add189(owner184, 'Not An Address'))
check('18.9 a badly shaped address → 22023', !w189.ok && w189.code === '22023', w189.code)
w189 = await attempt('authenticated', owner184, add189(owner184, 'sunrise-yaba', org189, 'authenticated', 'HARBOUR house valletta'))
check('18.9 a name already used on Roomsville → RVO09, saying how to tell branches apart', !w189.ok && w189.code === 'RVO09' && /branch or area/.test(w189.message), w189.message)
w189 = await attempt('authenticated', owner184, add189(owner184, 'sunrise-yaba', org189, 'authenticated', ' '))
check('18.9 a property needs a name → 22023', !w189.ok && w189.code === '22023', w189.code)
w189 = await attempt('authenticated', owner184, add189(owner184, 'sunrise-yaba', '00000000-0000-4000-8000-0000000189ff'))
check('18.9 an unknown organization → P0002', !w189.ok && w189.code === 'P0002', w189.code)
w189 = await as('authenticated', owner184, async (tx) => {
  for (const s of ['sunrise-a1', 'sunrise-a2', 'sunrise-a3', 'sunrise-a4', 'sunrise-a5']) await tx.query(add189(owner184, s, org189, 'authenticated', s))
  try { await tx.query(add189(owner184, 'sunrise-a6', org189, 'authenticated', 'sunrise-a6')); return 'added' } catch (e) { return e.code }
})
check('18.9 at most 5 properties being set up at once → RVO08', w189 === 'RVO08', w189)
w189 = await attempt('authenticated', U.main, add189(U.main, 'sunrise-by-admin'))
check('18.9 the super admin may add a property to any organization', w189.ok && w189.rows[0].p.organization_id === org189, JSON.stringify(w189))

// --- Stage 18.10: the free trial ---------------------------------------------------------------------
const org1810 = org189
/** Each scenario runs in a savepoint that is rolled back; the clock is moved by rewriting trial_ends_at. */
async function trial1810(fn) {
  await db.exec('savepoint t1810')
  try { return await fn() } finally { await db.exec('rollback to savepoint t1810') }
}
const endTrial1810 = (org, sqlInterval) => db.query(`update organizations set subscription = 'trial', trial_ends_at = now() + interval '${sqlInterval}' where id = $1`, [org])
/** Stage 18.14: the owners were warned two days ago, as a sweep that runs on time would have done. */
const warned1810 = (org) => db.query(`update organizations set removal_warned_at = now() - interval '2 days' where id = $1`, [org])
const sweep1810 = async () => {
  await db.exec('set local role service_role')
  try { return (await db.query('select sweep_trials(50) s')).rows[0].s } finally { await db.exec('reset role') }
}
let w1810 = await one(`select subscription, trial_ends_at from organizations where id = $1`, [org1810])
check('18.10 an owner who signs up starts a 7-day free trial',
  w1810.subscription === 'trial' && Math.abs(Date.parse(w1810.trial_ends_at) - Date.now() - 7 * 864e5) < 3600e3, JSON.stringify(w1810))
w1810 = await one(`select count(*)::int n from organizations where is_default and subscription <> 'active'`)
check('18.10 the default organization is never on a trial', w1810.n === 0, JSON.stringify(w1810))
w1810 = await attempt('authenticated', owner184, `update organizations set trial_ends_at = now() + interval '1 year' where id = '${org1810}'`)
check("18.10 an owner can't extend their own trial (refused, or filtered out by RLS)", !w1810.ok ? w1810.code === '42501' : w1810.affected === 0, JSON.stringify(w1810))
w1810 = await trial1810(async () => {
  await db.query(`create policy t1810 on organizations for update to authenticated using (true)`)
  await db.exec(`grant update on organizations to authenticated`)
  return as('authenticated', owner184, (tx) => tx.query(`update organizations set trial_ends_at = now() + interval '1 year' where id = $1`, [org1810])).then(() => 'updated', (e) => e.code)
})
check("18.10 … and the trigger refuses it even past RLS (42501)", w1810 === '42501', w1810)
w1810 = await attempt('authenticated', owner184, `select admin_set_subscription('${org1810}', 'activate', 'starter')`)
check("18.10 … nor mark themselves subscribed (42501)", !w1810.ok && w1810.code === '42501', w1810.code)
for (const role of ['anon', 'authenticated']) {
  w1810 = await attempt(role, role === 'anon' ? null : owner184, `select sweep_trials(5)`)
  check(`18.10 only the server runs the trial sweep (${role} → 42501)`, !w1810.ok && w1810.code === '42501', w1810.code)
}

w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '-1 hour')
  const site = (await db.query(`select site_status('sunrise-lekki') s`)).rows[0].s
  const owner = await as('authenticated', owner184, async (tx) => ({
    manages: (await tx.query(`select app.manages_hotel($1) m`, [hotel184])).rows[0].m,
    hotels: (await tx.query(`select count(*)::int n from hotels where organization_id = $1`, [org1810])).rows[0].n,
    branch: await tx.query(add189(owner184, 'sunrise-after-trial')).then(() => 'added', (e) => e.code),
  }))
  const admin = await as('authenticated', U.main, async (tx) => (await tx.query(`select app.manages_hotel($1) m`, [hotel184])).rows[0].m)
  return { site, owner, admin }
})
check('18.10 once the trial ends the booking site says it is paused (site_status.locked)', w1810.site?.locked === true, JSON.stringify(w1810.site))
check("18.10 … its staff lose access to its properties", w1810.owner.manages === false && w1810.owner.hotels === 0, JSON.stringify(w1810.owner))
check('18.10 … and can\'t add properties (RVO10)', w1810.owner.branch === 'RVO10', w1810.owner.branch)
check('18.10 … while the super admin still sees them', w1810.admin === true, String(w1810.admin))

// A hotel that guests have booked: its organization is put on an ended trial.
const booked1810 = await one(`select b.hotel_id, h.organization_id o from bookings b join hotels h on h.id = b.hotel_id order by b.created_at limit 1`)
w1810 = await trial1810(async () => {
  await db.query(`update organizations set is_default = false where id = $1`, [booked1810.o])
  await endTrial1810(booked1810.o, '-1 hour')
  await db.exec(`create temp table b1810 on commit drop as select * from bookings where hotel_id = '${booked1810.hotel_id}' limit 1`)
  await db.exec(`update b1810 set id = gen_random_uuid(), reference = 'RV-TRIAL810', hold_group = gen_random_uuid()`)
  return db.query(`insert into bookings select * from b1810`).then(() => 'inserted', (e) => e.code)
})
check('18.10 … and takes no new bookings (RVO10)', w1810 === 'RVO10', w1810)

w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '1 day')
  const first = await sweep1810()
  const again = await sweep1810()
  const mail = (await db.query(`select kind, to_email, hotel_id, booking_reference, payload from email_outbox where organization_id = $1`, [org1810])).rows
  const note = (await db.query(`select count(*)::int n from notifications where user_id = $1 and kind = 'trial_ending'`, [owner184])).rows[0].n
  return { first, again, mail, note }
})
check('18.10 the sweep emails the owners two days before the trial ends, once',
  w1810.first.reminded === 1 && w1810.again.reminded === 0 && w1810.mail.length === 1 && w1810.mail[0].kind === 'trial_ending'
  && w1810.mail[0].hotel_id === null && w1810.mail[0].booking_reference === null && w1810.mail[0].payload.properties?.length >= 1,
  JSON.stringify(w1810))
check('18.10 … and tells them in the app', w1810.note === 1, String(w1810.note))

w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '-1 day')
  const ended = await sweep1810()
  await endTrial1810(org1810, '-6 days')
  const warned = await sweep1810()
  const kinds = (await db.query(`select kind from email_outbox where organization_id = $1 order by kind`, [org1810])).rows.map((r) => r.kind)
  return { ended, warned, kinds }
})
check('18.10 … when it has ended, and two days before removal',
  w1810.ended.ended === 1 && w1810.warned.warned === 1 && w1810.kinds.includes('trial_ended') && w1810.kinds.includes('trial_removal_soon'), JSON.stringify(w1810))

w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '-8 days')
  await warned1810(org1810)
  const r = await sweep1810()
  const hotel = (await db.query(`select count(*)::int n from hotels where id = $1`, [hotel184])).rows[0].n
  const org = (await db.query(`select count(*)::int n from organizations where id = $1`, [org1810])).rows[0].n
  const mail = (await db.query(`select organization_id, kind from email_outbox where kind = 'trial_removed'`)).rows
  return { r, hotel, org, mail }
})
check('18.10 seven days after the trial ends, a property nobody booked is removed with its organization',
  w1810.r.removed === 1 && w1810.r.removed_hotels.includes(hotel184) && w1810.hotel === 0 && w1810.org === 0, JSON.stringify(w1810))
check('18.10 … the owners are told, and their now-empty accounts are handed to the server to delete',
  w1810.mail.length >= 1 && w1810.mail[0].organization_id === null && w1810.r.removed_owners.includes(owner184), JSON.stringify(w1810))

w1810 = await trial1810(async () => {
  await db.query(`update organizations set is_default = false where id = $1`, [booked1810.o])
  await endTrial1810(booked1810.o, '-8 days')
  await warned1810(booked1810.o)
  const r = await sweep1810()
  const again = await sweep1810()
  const hotel = (await db.query(`select count(*)::int n from hotels where id = $1`, [booked1810.hotel_id])).rows[0].n
  const held = (await db.query(`select removal_held_at from organizations where id = $1`, [booked1810.o])).rows[0]
  const note = (await db.query(`select count(*)::int n from notifications where user_id = $1 and kind = 'trial_removal_held'`, [U.main])).rows[0].n
  return { r, again, hotel, held, note }
})
check('18.10 a property guests booked or paid at is never removed: kept, and the super admin is told once',
  w1810.r.held === 1 && w1810.again.held === 0 && w1810.hotel === 1 && w1810.held?.removal_held_at && w1810.note === 1, JSON.stringify(w1810))

// Stage 18.14: a sweep that was off for weeks (or runs for the first time) warns before it removes anything.
const left1810 = async () => (await db.query(`select count(*)::int n from hotels where id = $1`, [hotel184])).rows[0].n
w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '-30 days')
  const first = await sweep1810()
  const mail = (await db.query(`select payload from email_outbox where organization_id = $1 and kind = 'trial_removal_soon'`, [org1810])).rows
  const again = await sweep1810()
  const kept = await left1810()
  await warned1810(org1810)
  const later = await sweep1810()
  return { first, mail, again, kept, later, after: await left1810() }
})
check('18.14 a long-expired trial nobody warned is warned first, not removed',
  w1810.first.removed === 0 && w1810.first.warned === 1 && w1810.again.removed === 0 && w1810.again.warned === 0 && w1810.kept === 1, JSON.stringify(w1810))
check('18.14 … the email names a removal date two days away, not one in the past',
  Math.abs(Date.parse(w1810.mail[0]?.payload.removal_at) - Date.now() - 2 * 864e5) < 3600e3, JSON.stringify(w1810.mail))
check('18.14 … and it is removed two days after the warning', w1810.later.removed === 1 && w1810.after === 0, JSON.stringify(w1810))
w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '-8 days')
  await db.query(`update organizations set removal_warned_at = trial_ends_at - interval '1 day' where id = $1`, [org1810])
  return { r: await sweep1810(), left: await left1810() }
})
check('18.14 … a warning from before the trial was extended does not count', w1810.r.removed === 0 && w1810.left === 1, JSON.stringify(w1810))
w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '1 day')
  await db.query(`insert into organizations (name, subscription, trial_ends_at, removal_held_at, removal_warned_at, trial_swept_at)
    select 'Kept ' || n, 'trial', now() - interval '40 days', now() - interval '30 days', now() - interval '35 days', now() - interval '1 minute'
    from generate_series(1, 60) n`)
  return sweep1810()
})
check('18.14 many old trials can\'t crowd out a reminder: the longest-unchecked go first', w1810.reminded === 1, JSON.stringify(w1810))

w1810 = await trial1810(async () => {
  await endTrial1810(org1810, '-1 day')
  const act = await as('authenticated', U.main, async (tx) => (await tx.query(`select admin_set_subscription($1, 'activate', 'group') r`, [org1810])).rows[0].r)
  await db.query(`update organizations set subscription = 'active', plan = 'group' where id = $1`, [org1810])
  const site = (await db.query(`select site_status('sunrise-lekki') s`)).rows[0].s
  const owner = await as('authenticated', owner184, async (tx) => (await tx.query(`select app.manages_hotel($1) m`, [hotel184])).rows[0].m)
  return { act, site, owner }
})
check('18.10 the super admin marks it subscribed: unlocked, plan recorded',
  w1810.act.subscription === 'active' && w1810.act.plan === 'group' && w1810.act.locked === false && w1810.site.locked === false && w1810.owner === true, JSON.stringify(w1810))
w1810 = await as('authenticated', U.main, async (tx) => (await tx.query(`select admin_set_subscription($1, 'extend', null, 7) r`, [org1810])).rows[0].r)
check('18.10 … or extends the trial (from its current end)',
  w1810.subscription === 'trial' && Date.parse(w1810.trial_ends_at) - Date.now() > 13 * 864e5, JSON.stringify(w1810))
w1810 = await attempt('authenticated', U.main, `select admin_set_subscription('${org1810}', 'activate', 'gold')`)
check('18.10 … an unknown plan → 22023', !w1810.ok && w1810.code === '22023', w1810.code)
w1810 = await attempt('authenticated', U.main, `select admin_set_subscription('${org1810}', 'extend', null, 365)`)
check('18.10 … more than 90 days → 22023', !w1810.ok && w1810.code === '22023', w1810.code)
w1810 = await attempt('authenticated', U.main, `select admin_platform_overview() o`)
check('18.10 the platform overview shows each organization\'s trial',
  w1810.ok && w1810.rows[0].o.organizations.some((o) => o.id === org1810 && o.subscription === 'trial' && o.trial_ends_at) && 'on_trial' in w1810.rows[0].o.totals,
  JSON.stringify(w1810.rows?.[0]?.o?.totals))

// --- Subscription billing: owners pay for their plan ---------------------------------------------------------
/** One org, one naira property, on a trial with 3 days left: the usual state of a new owner about to pay. */
const billingSetup = async () => {
  await db.query(`delete from hotels where organization_id = $1 and id <> $2`, [org1810, hotel184])
  await db.query(`update hotels set currency = 'NGN' where id = $1`, [hotel184])
  await db.query(`update organizations set subscription = 'trial', plan = null, paid_until = null, trial_ends_at = now() + interval '3 days' where id = $1`, [org1810])
}
/** Like `as`, but keeps what it wrote (the scenario's own savepoint still rolls it back afterwards). */
async function asKeep(role, uid, fn) {
  await db.exec('savepoint as_keep')
  try {
    await db.exec(`set local role ${role}`)
    await db.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? ''])
    const r = await fn(db)
    await db.exec('reset role')
    await db.query(`select set_config('request.jwt.claim.sub', '', true)`)
    await db.exec('release savepoint as_keep')
    return r
  } catch (e) {
    await db.exec('rollback to savepoint as_keep')
    throw e
  }
}
const payStart = (uid, plan = 'starter', months = 3, org = org1810) =>
  asKeep('authenticated', uid, async (tx) => (await tx.query(`select start_subscription_payment($1, $2, $3, 'paystack') p`, [org, plan, months])).rows[0].p)
const payConfirm = async (ref, subunit = null, currency = null) => {
  await db.exec('set local role service_role')
  try { return (await db.query(`select confirm_subscription_payment($1, $2, $3, 'trx_1') r`, [ref, subunit, currency])).rows[0].r } finally { await db.exec('reset role') }
}
let wBill = await trial1810(async () => {
  await billingSetup()
  const overview = await as('authenticated', owner184, async (tx) => (await tx.query(`select billing_overview() b`)).rows[0].b)
  const started = await payStart(owner184)
  return { overview, started }
})
check('billing: an owner sees their organization with its naira prices',
  wBill.overview.some((o) => o.id === org1810 && o.currency === 'NGN' && Number(o.prices.starter) === 25000 && Number(o.prices.group) === 50000),
  JSON.stringify(wBill.overview))
check('billing: paying starts a pending payment priced by Postgres (3 months of Starter = ₦75,000)',
  /^RVS-[0-9A-F]{20}$/.test(wBill.started.reference) && wBill.started.status === 'pending' && Number(wBill.started.amount) === 75000
    && Number(wBill.started.amount_subunit) === 7500000 && !('started_by' in wBill.started), JSON.stringify(wBill.started))
wBill = await trial1810(async () => { await billingSetup(); return payStart(U.main).then(() => 'started', (e) => e.code) })
check("billing: only the organization's owners pay, not even the super admin (42501)", wBill === '42501', wBill)
wBill = await attempt('authenticated', owner184, `insert into subscription_payments (organization_name, reference, plan, months, currency, monthly_amount, amount, amount_subunit, provider, payer_email)
  values ('x', 'RVS-00000000000000000000', 'starter', 1, 'NGN', 1, 1, 100, 'paystack', 'a@b.co')`)
check("billing: nobody writes a payment directly (42501)", !wBill.ok && wBill.code === '42501', wBill.code)
for (const [label, args, code] of [['Enterprise', ['enterprise', 1], '22023'], ['2 months', ['starter', 2], '22023']]) {
  wBill = await trial1810(async () => { await billingSetup(); return payStart(owner184, ...args).then(() => 'started', (e) => e.code) })
  check(`billing: ${label} can't be paid online (${code})`, wBill === code, wBill)
}
wBill = await trial1810(async () => {
  await billingSetup()
  await db.query(`update hotels set currency = 'GHS' where id = $1`, [hotel184])
  return payStart(owner184).then(() => 'started', (e) => e.code)
})
check('billing: a currency with no price is told to talk to us (RVG02)', wBill === 'RVG02', wBill)
for (const role of ['authenticated']) {
  wBill = await attempt(role, owner184, `select confirm_subscription_payment('RVS-00000000000000000000', null, null, null)`)
  check(`billing: only the server confirms a payment (${role} → 42501)`, !wBill.ok && wBill.code === '42501', wBill.code)
  wBill = await attempt(role, owner184, `select sweep_subscriptions(5)`)
  check(`billing: only the server runs the renewal sweep (${role} → 42501)`, !wBill.ok && wBill.code === '42501', wBill.code)
}

wBill = await trial1810(async () => {
  await billingSetup()
  const trialEnd = (await one(`select trial_ends_at t from organizations where id = $1`, [org1810])).t
  const p = await payStart(owner184)
  const first = await payConfirm(p.reference, 7500000, 'NGN')
  const again = await payConfirm(p.reference, 7500000, 'NGN')
  const org = await one(`select subscription, plan, paid_until from organizations where id = $1`, [org1810])
  const note = (await db.query(`select count(*)::int n from notifications where user_id = $1 and kind = 'subscription_active'`, [owner184])).rows[0].n
  const mail = (await db.query(`select count(*)::int n from email_outbox where kind = 'subscription_paid' and organization_id = $1`, [org1810])).rows[0].n
  const branch = await as('authenticated', owner184, (tx) => tx.query(add189(owner184, 'sunrise-second-billing'))).then(() => 'added', (e) => e.code)
  return { trialEnd, first, again, org, note, mail, branch }
})
const months3 = (d) => { const x = new Date(d); x.setUTCMonth(x.getUTCMonth() + 3); return x.getTime() }
check('billing: a verified payment activates the plan, keeping the unused trial days (paid until trial end + 3 months)',
  wBill.first.outcome === 'paid' && wBill.org.subscription === 'active' && wBill.org.plan === 'starter'
    && Math.abs(Date.parse(wBill.org.paid_until) - months3(wBill.trialEnd)) < 2 * 3600e3, JSON.stringify(wBill.org))
check('billing: … confirming twice changes nothing', wBill.again.outcome === 'already_paid', wBill.again.outcome)
check('billing: … the owners are told and the payer gets a receipt', wBill.note === 1 && wBill.mail === 1, JSON.stringify({ note: wBill.note, mail: wBill.mail }))
check('billing: Starter covers 1 property: adding a second is refused (RVG01)', wBill.branch === 'RVG01', wBill.branch)

wBill = await trial1810(async () => {
  await billingSetup()
  const p = await payStart(owner184)
  const r = await payConfirm(p.reference, 100, 'NGN')
  const org = await one(`select subscription from organizations where id = $1`, [org1810])
  return { outcome: r.outcome, status: r.payment.status, sub: org.subscription }
})
check('billing: a payment for the wrong amount activates nothing and is marked failed',
  wBill.outcome === 'mismatch' && wBill.status === 'failed' && wBill.sub === 'trial', JSON.stringify(wBill))

wBill = await trial1810(async () => {
  await billingSetup()
  await db.query(`update organizations set subscription = 'active', plan = 'starter', paid_until = now() + interval '30 days' where id = $1`, [org1810])
  const p = await payStart(owner184, 'group', 1)
  await payConfirm(p.reference, Number(p.amount_subunit), 'NGN')
  return one(`select plan, paid_until from organizations where id = $1`, [org1810])
})
const expectSwitch = (() => { const x = new Date(Date.now() + 15 * 864e5); x.setUTCMonth(x.getUTCMonth() + 1); return x.getTime() })()
check('billing: switching Starter → Group converts the time left at the two prices (30 days → 15) and adds the month',
  wBill.plan === 'group' && Math.abs(Date.parse(wBill.paid_until) - expectSwitch) < 2 * 3600e3, JSON.stringify(wBill))

wBill = await trial1810(async () => {
  await billingSetup()
  await asKeep('authenticated', owner184, (tx) => tx.query(add189(owner184, 'sunrise-two-billing')))
  return payStart(owner184, 'starter', 1).then(() => 'started', (e) => e.code)
})
check('billing: paying for Starter with 2 properties is refused (RVG01)', wBill === 'RVG01', wBill)

wBill = await trial1810(async () => {
  await billingSetup()
  const state = async () => ({
    site: (await db.query(`select site_status('sunrise-lekki') s`)).rows[0].s.locked,
    manages: await as('authenticated', owner184, async (tx) => (await tx.query(`select app.manages_hotel($1) m`, [hotel184])).rows[0].m),
  })
  await db.query(`update organizations set subscription = 'active', plan = 'starter', paid_until = now() - interval '2 days' where id = $1`, [org1810])
  const grace = await state()
  await db.query(`update organizations set paid_until = now() - interval '8 days' where id = $1`, [org1810])
  const after = await state()
  const overview = await as('authenticated', owner184, async (tx) => (await tx.query(`select billing_overview() b`)).rows[0].b)
  const canPay = await payStart(owner184, 'starter', 1).then(() => 'started', (e) => e.code)
  return { grace, after, locked: overview.find((o) => o.id === org1810)?.locked, canPay }
})
check('billing: paid time over → 7 days of grace, still open', wBill.grace.site === false && wBill.grace.manages === true, JSON.stringify(wBill.grace))
check('billing: … then locked like an ended trial', wBill.after.site === true && wBill.after.manages === false && wBill.locked === true, JSON.stringify(wBill))
check('billing: … and a locked owner can still pay to reopen it', wBill.canPay === 'started', wBill.canPay)

wBill = await trial1810(async () => {
  await billingSetup()
  await db.query(`update organizations set subscription = 'active', plan = 'starter', paid_until = now() + interval '1 day' where id = $1`, [org1810])
  await db.exec('set local role service_role')
  try {
    const first = (await db.query('select sweep_subscriptions(50) s')).rows[0].s
    const again = (await db.query('select sweep_subscriptions(50) s')).rows[0].s
    return { first, again }
  } finally { await db.exec('reset role') }
})
check('billing: the renewal sweep emails the owners before the paid time ends, once',
  wBill.first.ending >= 1 && wBill.again.ending === 0, JSON.stringify(wBill))

// --- Demo calls (after 18.10): owners ask, the super admin schedules -------------------------------------
const askDemo = (org = org1810, phone = '+234 803 000 0000') =>
  `select request_demo('${org}', 'Ada Owner', '${phone}', 'Weekdays after 2pm, Lagos time', 'Payments and the widget') r`
/** Run steps as different users inside one rolled-back transaction: sub(uid) switches who is calling. */
const demoFlow = (fn) => as('authenticated', owner184, (tx) => fn(tx, (uid) => tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid])))
let wDemo = await demoFlow(async (tx, sub) => {
  const r = (await tx.query(askDemo())).rows[0].r
  const again = await tx.query('savepoint d1').then(() => tx.query(askDemo())).then(() => 'asked', (e) => e.code)
  await tx.query('rollback to savepoint d1')
  const mine = (await tx.query(`select count(*)::int n from demo_requests where organization_id = $1`, [org1810])).rows[0].n
  await sub(U.ekoAdmin)
  const other = (await tx.query(`select count(*)::int n from demo_requests`)).rows[0].n
  await tx.exec('reset role')
  const email = (await tx.query(`select email from auth.users where id = $1`, [owner184])).rows[0].email
  const note = (await tx.query(`select title, link from notifications where user_id = $1 and kind = 'demo_requested'`, [U.main])).rows
  return { r, again, mine, other, email, note }
})
check('demo an owner asks for a demo call: requested, with the email of their account',
  wDemo.r.status === 'requested' && wDemo.r.organization_id === org1810 && wDemo.r.contact_email === wDemo.email && wDemo.r.organization_name, JSON.stringify(wDemo.r))
check('demo … the super admin is notified, with a link to Platform', wDemo.note.length === 1 && wDemo.note[0].link === '/dashboard/platform', JSON.stringify(wDemo.note))
check('demo … one open request per organization (RVD01)', wDemo.again === 'RVD01', wDemo.again)
check("demo … the organization's members read it; other hotels' staff don't", wDemo.mine === 1 && wDemo.other === 0, JSON.stringify(wDemo))
wDemo = await attempt('authenticated', U.ekoAdmin, askDemo())
check("demo someone who doesn't own the organization can't ask for it (42501)", !wDemo.ok && wDemo.code === '42501', wDemo.code)
wDemo = await attempt('authenticated', owner184, askDemo(org1810, '12'))
check('demo … a phone number needs 7 to 15 digits (22023)', !wDemo.ok && wDemo.code === '22023', wDemo.code)
const defaultOrg = (await one(`select id from organizations where is_default`)).id
wDemo = await attempt('authenticated', U.main, askDemo(defaultOrg))
check("demo … the platform's own organization doesn't book demos (22023)", !wDemo.ok && wDemo.code === '22023', wDemo.code)
wDemo = await attempt('anon', null, askDemo())
check("demo … anon can't call it (42501)", !wDemo.ok && wDemo.code === '42501', wDemo.code)
wDemo = await attempt('authenticated', owner184, `insert into demo_requests (organization_id, contact_name, contact_email, phone, preferred_times)
  values ('${org1810}', 'Ada', 'a@b.c', '08030000000', 'any time')`)
check('demo … nobody writes the table directly (42501)', !wDemo.ok && wDemo.code === '42501', wDemo.code)

wDemo = await demoFlow(async (tx, sub) => {
  const r = (await tx.query(askDemo())).rows[0].r
  const set = (action, at = null, link = null, msg = null) => tx.query(`select admin_set_demo_request($1, $2, $3, $4, $5) r`, [r.id, action, at, link, msg])
    .then((x) => x.rows[0].r, (e) => e.code)
  const save = async (fn) => { await tx.query('savepoint d2'); const v = await fn(); await tx.query(v?.length === 5 ? 'rollback to savepoint d2' : 'release savepoint d2'); return v }
  const byOwner = await save(() => set('confirm', new Date(Date.now() + 864e5).toISOString()))
  await sub(U.main)
  const past = await save(() => set('confirm', new Date(Date.now() - 3600e3).toISOString()))
  const badLink = await save(() => set('confirm', new Date(Date.now() + 864e5).toISOString(), 'http://meet.example.com'))
  const early = await save(() => set('complete'))
  const confirmed = await save(() => set('confirm', new Date(Date.now() + 864e5).toISOString(), 'https://meet.example.com/abc', 'See you then'))
  const moved = await save(() => set('confirm', new Date(Date.now() + 2 * 864e5).toISOString(), 'https://meet.example.com/abc'))
  const done = await save(() => set('complete'))
  const cancelDone = await save(() => set('cancel'))
  await tx.exec('reset role')
  const mail = (await tx.query(`select kind, to_email, organization_id, hotel_id, booking_reference, payload from email_outbox where kind like 'demo%' and organization_id = $1 order by created_at`, [org1810])).rows
  const note = (await tx.query(`select count(*)::int n from notifications where user_id = $1 and kind = 'demo_confirmed'`, [owner184])).rows[0].n
  return { byOwner, past, badLink, early, confirmed, moved, done, cancelDone, mail, note }
})
check("demo only the super admin confirms a time (42501)", wDemo.byOwner === '42501', wDemo.byOwner)
check('demo … in the future (22023), with an https meeting link (22023)', wDemo.past === '22023' && wDemo.badLink === '22023', JSON.stringify([wDemo.past, wDemo.badLink]))
check("demo … a call that isn't booked can't be marked done (RVD02)", wDemo.early === 'RVD02', wDemo.early)
check('demo the super admin confirms a time: booked, with the link and message',
  wDemo.confirmed.status === 'confirmed' && wDemo.confirmed.meeting_link === 'https://meet.example.com/abc' && wDemo.confirmed.message === 'See you then', JSON.stringify(wDemo.confirmed))
check('demo … the owner is emailed (no booking reference) and told in the app; a new time sends a new email',
  wDemo.mail.length === 2 && wDemo.mail.every((m) => m.kind === 'demo_confirmed' && m.organization_id === org1810 && m.hotel_id === null && m.booking_reference === null)
  && wDemo.mail[0].payload.meeting_link === 'https://meet.example.com/abc' && wDemo.note === 2, JSON.stringify(wDemo.mail))
check('demo … then marked done, after which it can no longer be cancelled (RVD02)', wDemo.done.status === 'completed' && wDemo.cancelDone === 'RVD02', JSON.stringify([wDemo.done?.status, wDemo.cancelDone]))

wDemo = await demoFlow(async (tx, sub) => {
  const r = (await tx.query(askDemo())).rows[0].r
  await sub(U.ekoAdmin)
  const stranger = await tx.query('savepoint d3').then(() => tx.query(`select cancel_demo_request($1)`, [r.id])).then(() => 'cancelled', (e) => e.code)
  await tx.query('rollback to savepoint d3')
  await sub(owner184)
  const mine = (await tx.query(`select cancel_demo_request($1) r`, [r.id])).rows[0].r
  const twice = await tx.query('savepoint d4').then(() => tx.query(`select cancel_demo_request($1)`, [r.id])).then(() => 'cancelled', (e) => e.code)
  await tx.query('rollback to savepoint d4')
  const askAgain = (await tx.query(askDemo())).rows[0].r
  await sub(U.main)
  const byAdmin = (await tx.query(`select admin_set_demo_request($1, 'cancel', null, null, 'We are fully booked this week') r`, [askAgain.id])).rows[0].r
  await tx.exec('reset role')
  const note = (await tx.query(`select count(*)::int n from notifications where user_id = $1 and kind = 'demo_cancelled'`, [U.main])).rows[0].n
  const mail = (await tx.query(`select kind, payload from email_outbox where kind = 'demo_cancelled' and organization_id = $1`, [org1810])).rows
  return { stranger, mine, twice, askAgain, byAdmin, note, mail }
})
check("demo an owner cancels their request (others can't: P0002), the super admin is told",
  wDemo.stranger === 'P0002' && wDemo.mine.status === 'cancelled' && wDemo.mine.cancelled_by === 'owner' && wDemo.note === 1, JSON.stringify(wDemo))
check('demo … cancelling twice → RVD02, and they may then ask again', wDemo.twice === 'RVD02' && wDemo.askAgain.status === 'requested', JSON.stringify([wDemo.twice, wDemo.askAgain?.status]))
check('demo the super admin cancels with a message: the owner is emailed it',
  wDemo.byAdmin.status === 'cancelled' && wDemo.byAdmin.cancelled_by === 'admin' && wDemo.mail.length === 1 && wDemo.mail[0].payload.message === 'We are fully booked this week', JSON.stringify(wDemo.mail))

// --- Stage 16: what the database has applied (for /health) ------------------------------------------
let w16 = await attempt('service_role', null, `select deployment_info() d`)
check('Stage 16 deployment_info answers for the server (nulls where the CLI never ran)', w16.ok && 'latest_migration' in w16.rows[0].d && 'migrations' in w16.rows[0].d, JSON.stringify(w16))
for (const role of ['anon', 'authenticated']) {
  w16 = await attempt(role, null, `select deployment_info()`)
  check(`Stage 16 … ${role} can't call it`, !w16.ok && w16.code === '42501', w16.code)
}

// --- Stage 18.14: scheduled jobs ----------------------------------------------------------------------
{
  const JOBS = 'http://kong:8000/functions/v1/server'
  await db.exec('savepoint jobs')
  // The in-memory database has no pg_net: stand in for it, to see what would be sent.
  if (!(await one(`select to_regnamespace('net') is not null y`)).y) {
    await db.exec(`create schema net; create table net.sent (url text, body jsonb);
      create function net.http_post(url text, body jsonb, timeout_milliseconds int) returns bigint language sql as
        $$ insert into net.sent values (url, body); select 1::bigint $$`)
    const id = (await one(`select app.request_job_run($1) id`, [JOBS])).id
    const sent = (await db.query('select * from net.sent')).rows
    const row = await one('select * from job_runs where id = $1', [id])
    check('18.14 a scheduled run calls the function with a one-time token', sent.length === 1 && sent[0].url === `${JOBS}/jobs/run` && /^[0-9a-f]{64}$/.test(sent[0].body.token), JSON.stringify(sent))
    check('18.14 … and only its hash is stored', row.status === 'requested' && row.token_hash !== sent[0].body.token, JSON.stringify(row))
    await db.exec('set local role service_role')
    const started = (await one('select start_job_run($1) id', [sent[0].body.token])).id
    await db.exec('reset role')
    check('18.14 … which the server trades in for the run', started === id, String(started))
  }
  const t = (c) => c.repeat(64)
  await db.query(`insert into job_runs (token_hash, requested_at) values (app.link_hash($1), now()), (app.link_hash($2), now() - interval '11 minutes')`, [t('a'), t('b')])
  await db.exec('set local role service_role')
  const start = async (token) => (await one('select start_job_run($1) id', [token])).id
  const run = await start(t('a'))
  const again = await start(t('a'))
  const old = await start(t('b'))
  const unknown = await start(t('c'))
  await db.query(`select finish_job_run($1, '{"emails":null}', 'emails: no answer')`, [run])
  const ended = await one('select status, error, finished_at from job_runs where id = $1', [run])
  await db.query(`select finish_job_run($1, '{}')`, [run])
  const still = await one('select status from job_runs where id = $1', [run])
  await db.exec('reset role')
  check('18.14 a job token works once, and not after 10 minutes or when unknown', !!run && again === null && old === null && unknown === null, JSON.stringify({ run, again, old, unknown }))
  check('18.14 a run that had a problem is recorded as failed, once', ended.status === 'failed' && ended.error === 'emails: no answer' && !!ended.finished_at && still.status === 'failed', JSON.stringify(ended))
  for (const bad of ['http://example.com/functions/v1/server', 'https://example.com/elsewhere', "https://x.co/functions/v1/server'); drop table hotels; --"]) {
    await db.exec('savepoint bad')
    const code = await db.query('select app.configure_jobs($1)', [bad]).then(() => 'accepted', (e) => e.code)
    await db.exec('rollback to savepoint bad')
    check(`18.14 the schedule only accepts a function's address (${bad.slice(0, 32)}… → 22023)`, code === '22023', code)
  }
  await db.query('select app.configure_jobs(null)')
  check('18.14 with no schedule, job_health says off', (await one('select job_health() h')).h.state === 'off')
  await db.exec('rollback to savepoint jobs')
  for (const [role, uid] of [['anon', null], ['authenticated', U.main]]) {
    for (const fn of [`start_job_run('${t('a')}')`, `finish_job_run(gen_random_uuid(), '{}')`, 'job_health()', `app.request_job_run('${JOBS}')`, 'app.configure_jobs(null)']) {
      const r = await attempt(role, uid, `select ${fn}`)
      check(`18.14 ${role} can't call ${fn.split('(')[0]} (42501)`, !r.ok && r.code === '42501', r.code)
    }
  }
  const mine = await attempt('authenticated', U.main, 'select id, status, result, error from job_runs')
  const hash = await attempt('authenticated', U.main, 'select token_hash from job_runs')
  check('18.14 the super admin may read past runs, never a token hash', mine.ok && !hash.ok && hash.code === '42501', JSON.stringify([mine.code, hash.code]))
}

// --- Stage 17: foreign keys that are looked up have an index ---------------------------------------
for (const [table, column] of [['notifications', 'hotel_id'], ['payment_attempts', 'user_id'], ['contact_enquiries', 'user_id'], ['booking_status_logs', 'actor_id']]) {
  const ix = await one(`select count(*)::int n from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
    where i.indrelid = $1::regclass and a.attname = $2`, [`public.${table}`, column])
  check(`${table}.${column} is indexed`, ix.n >= 1)
}

// --- every public table has RLS and at least one policy ---------------------------------
const tables = (await db.query(`
  select c.relname, c.relrowsecurity, (select count(*)::int from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname) as policies
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' order by 1`)).rows
const bad = tables.filter((t) => !t.relrowsecurity || t.policies === 0)
check(`all ${tables.length} public tables have RLS enabled and a policy`, bad.length === 0, bad.map((t) => t.relname).join(', '))
// Guests reach the database through PostgREST, so every public function they can execute is an API.
const GUEST_FUNCTIONS = ['cancel_booking', 'my_reviews', 'complete_checkout', 'create_hold', 'find_booking', 'get_payment', 'get_payment_hold',
  'quote_stay', 'release_hold', 'room_type_availability', 'room_type_calendar', 'start_payment',
  'my_bookings', 'my_transactions', 'my_emails', 'account_deletion_blockers',
  // staff RPCs (Stage 14a): each checks app.manages_hotel / is_main_admin itself
  'admin_create_booking', 'admin_record_payment', 'admin_update_guest',
  // Stage 14b: the team (main admin manages, staff read) and earnings (runs as the caller, RLS-scoped)
  'admin_staff_list', 'admin_set_staff', 'admin_remove_staff', 'admin_earnings',
  // Stage 18.3: owners manage their organization's team (each checks app.owns_organization itself)
  'admin_set_member', 'admin_remove_member',
  // Stage 18.9: owners add properties to their organization (checks app.owns_organization itself)
  'create_property',
  // Stage 18.10: the super admin marks an organization subscribed or extends its trial (checks app.is_super_admin itself)
  'admin_set_subscription',
  // Billing: owners see and start paying for their subscription (each checks owner membership itself)
  'billing_overview', 'start_subscription_payment',
  // Demo calls: owners ask or cancel (each checks app.owns_organization), the super admin schedules (checks app.is_super_admin)
  'request_demo', 'cancel_demo_request', 'admin_set_demo_request',
  // Hotel previews: the super admin makes them (checks app.is_super_admin itself), the link's random code opens one
  'create_hotel_preview', 'hotel_preview',
  // Register a hotel: the super admin only (each checks); private_hotel stays server-only
  'register_hotel', 'renew_private_link', 'hand_over_hotel', 'remove_registered_hotel',
  // Property types and shortlets: the unit board and performance (scoped by app.manages_hotel / app.edits_hotel), own domains (each checks
  // app.edits_hotel or app.is_super_admin), and which property a domain opens (nothing private in the answer)
  'admin_unit_board', 'admin_unit_performance', 'request_custom_domain', 'remove_custom_domain', 'connect_custom_domain', 'site_by_domain',
  // Stage 18.12: keep or remove a new property's sample data (checks app.edits_hotel itself)
  'resolve_sample_data',
  // Calendar sync: a room's link and card (each checks app.manages_hotel / app.edits_hotel itself)
  'room_calendar_link', 'room_calendar_sync',
  // Stage 18.4: the signup form asks whether a property address is free (nothing private in the answer)
  'slug_available',
  // Stage 18.5: the setup wizard (each checks app.manages_hotel / app.edits_hotel itself)
  'hotel_setup_status', 'submit_hotel_for_review',
  // Stage 18.6: what a property address shows (slug, name, status: nothing private)
  'site_status',
  // Stage 18.7: the manage-booking link (the token is the key; 244 random bits, stored only as a hash)
  'booking_by_link', 'cancel_booking_by_link',
  // Stage 18.8: the super-admin panel (each checks app.is_super_admin itself)
  'admin_platform_overview', 'admin_set_property_status',
  // Stage 17: the desk's lists (staff only, and they run as the caller: RLS picks the rows)
  'admin_bookings_page', 'admin_guests_page', 'admin_desk_overview',
  // Stage 15: the Contact form (rate-limited, the only way an enquiry gets in)
  'submit_enquiry']
const callable = (await db.query(`select distinct p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and p.prokind = 'f'
    and (has_function_privilege('anon', p.oid, 'execute') or has_function_privilege('authenticated', p.oid, 'execute')) order by 1`)).rows.map((x) => x.proname)
const exposed = callable.filter((f) => !GUEST_FUNCTIONS.includes(f))
check('only guest-facing functions are executable by anon/authenticated (server-only ones are revoked)', exposed.length === 0, exposed.join(', '))
const view = await one(`select reloptions from pg_class where relname = 'hotels_full'`)
check('hotels_full is security_invoker', (view.reloptions ?? []).includes('security_invoker=true'), JSON.stringify(view))

// --- hotel previews ------------------------------------------------------------------------------
const makePreview = (slug = 'preview-palace', name = ' Preview Palace ') => `select * from create_hotel_preview('${name}', 'Ikeja', '${slug}')`
for (const [who, role, uid] of [['anon', 'anon', null], ['hotel staff', 'authenticated', U.ekoAdmin]]) {
  const r = await attempt(role, uid, makePreview())
  check(`previews: ${who} can't make one (42501)`, !r.ok && r.code === '42501', r.code)
}
const pv = await as('authenticated', U.main, async (tx) => {
  const before = (await tx.query('select (select count(*)::int from hotels) h, (select count(*)::int from organizations) o')).rows[0]
  const row = (await tx.query(makePreview())).rows[0]
  const after = (await tx.query('select (select count(*)::int from hotels) h, (select count(*)::int from organizations) o')).rows[0]
  const listed = (await tx.query('select count(*)::int n from hotel_previews')).rows[0].n
  const on = async (role, uid) => { await tx.exec(`reset role; set local role ${role}`); await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? '']) }
  await on('authenticated', U.ekoAdmin)
  const staffSee = (await tx.query('select count(*)::int n from hotel_previews')).rows[0].n
  const staffDelete = (await tx.query('delete from hotel_previews returning id')).rows.length
  await on('anon', null)
  const open = async (code) => { await tx.exec('savepoint p'); try { return (await tx.query('select hotel_preview($1) p', [code])).rows[0].p } catch (e) { await tx.exec('rollback to savepoint p'); return e.code } }
  const seen = await open(row.code)
  await open(row.code)
  const wrong = [await open('0'.repeat(16)), await open(null)]
  await tx.exec('reset role')
  const views = (await tx.query('select views from hotel_previews')).rows[0].views
  await tx.exec("update hotel_previews set last_viewed_at = now() - interval '11 minutes'")
  await open(row.code)
  const later = (await tx.query('select views from hotel_previews')).rows[0].views
  await tx.exec("update hotel_previews set slug = (select slug from hotels limit 1)")
  const taken = await open(row.code)
  await tx.exec("update hotel_previews set expires_at = now() - interval '1 second'")
  const expired = await open(row.code)
  await on('authenticated', U.main)
  const removed = (await tx.query('delete from hotel_previews returning id')).rows.length
  await on('anon', null)
  return { before, after, row, listed, staffSee, staffDelete, seen, wrong, views, later, taken, expired, removed, gone: await open(row.code) }
})
check('previews: the super admin makes one (trimmed, 16-character code, 30 days)', pv.row.name === 'Preview Palace' && /^[0-9a-f]{16}$/.test(pv.row.code)
  && Math.round((new Date(pv.row.expires_at) - new Date(pv.row.created_at)) / 86_400_000) === 30 && pv.listed === 1, JSON.stringify(pv.row))
check('previews: no hotel or organization is created', JSON.stringify(pv.before) === JSON.stringify(pv.after), JSON.stringify([pv.before, pv.after]))
check("previews: hotel staff can't see or remove them", pv.staffSee === 0 && pv.staffDelete === 0, JSON.stringify([pv.staffSee, pv.staffDelete]))
check('previews: the link opens name, area and address, and nothing else', JSON.stringify(Object.keys(pv.seen).sort()) === '["area","expires_at","name","slug"]' && pv.seen.slug === 'preview-palace', JSON.stringify(pv.seen))
check('previews: a wrong or missing code is P0002', pv.wrong.every((x) => x === 'P0002'), JSON.stringify(pv.wrong))
check('previews: openings count once every 10 minutes', pv.views === 1 && pv.later === 2, JSON.stringify([pv.views, pv.later]))
check('previews: an address a hotel has since taken is no longer offered', pv.taken.slug === null, JSON.stringify(pv.taken))
check('previews: an expired link is RVT01, a removed one P0002', pv.expired === 'RVT01' && pv.removed === 1 && pv.gone === 'P0002', JSON.stringify([pv.expired, pv.removed, pv.gone]))
const takenSlug = (await one('select slug from hotels limit 1')).slug
for (const [what, sql, code] of [
  ['a taken address', makePreview(takenSlug), 'RVO02'], ['a reserved address', makePreview('admin'), 'RVO01'],
  ['a bad address', makePreview('Not ok!'), '22023'], ['a blank name', makePreview('blank-name', ' '), '22023'],
  ['the same address twice', `select create_hotel_preview('One', 'Ikeja', 'twice-over'), create_hotel_preview('Two', 'Ikeja', 'twice-over')`, 'RVO02'],
]) {
  const r = await attempt('authenticated', U.main, sql)
  check(`previews: ${what} is refused (${code})`, !r.ok && r.code === code, r.code)
}
const anonTable = await attempt('anon', null, 'select 1 from hotel_previews')
check("previews: anon can't read the table (42501)", !anonTable.ok && anonTable.code === '42501', anonTable.code)

// --- register a hotel ----------------------------------------------------------------------------
const register = (slug = 'lagoon-lodge', name = 'Lagoon Lodge') => `select register_hotel('${name}', '${slug}', 'Ikeja', 'Nigeria', '0800 000 0000', 'NGN') r`
for (const [who, role, uid] of [['anon', 'anon', null], ['hotel staff', 'authenticated', U.ekoAdmin]]) {
  const r = await attempt(role, uid, register())
  check(`register: ${who} can't register a hotel (42501)`, !r.ok && r.code === '42501', r.code)
}
const rg = await as('authenticated', U.main, async (tx) => {
  const on = async (role, uid) => { await tx.exec(`reset role; set local role ${role}`); await tx.query(`select set_config('request.jwt.claim.sub', $1, true)`, [uid ?? '']) }
  const n = async (sql, p = []) => (await tx.query(sql, p)).rows[0]
  const tryIt = async (sql, p = []) => { await tx.exec('savepoint s'); try { const x = (await tx.query(sql, p)).rows; return x[0] ?? {} } catch (e) { await tx.exec('rollback to savepoint s'); return e.code } }
  const o = {}
  const h = o.h = (await n(register())).r
  await tx.exec('reset role')
  o.org = await n('select * from organizations where id = $1', [h.organization_id])
  o.samples = (await n('select count(*)::int n from rooms where hotel_id = $1', [h.id])).n
  await on('service_role', null)
  await tx.query('select sweep_trials(50)')
  o.open = (await n('select private_hotel($1, true) p', [h.code])).p
  await n('select private_hotel($1, true) p', [h.code])
  o.wrong = await tryIt("select private_hotel('0000000000000000')")
  await on('anon', null)
  o.anonOpen = await tryIt('select private_hotel($1)', [h.code])
  o.anonHotel = (await n('select count(*)::int n from hotels where id = $1', [h.id])).n
  o.status = (await n("select site_status('lagoon-lodge') s")).s.status
  await on('authenticated', U.ekoAdmin)
  o.staffRows = (await n('select count(*)::int n from hotel_registrations')).n
  o.staffHotel = (await n('select count(*)::int n from hotels where id = $1', [h.id])).n
  o.staffHand = await tryIt('select hand_over_hotel($1, $2)', [h.id, U.ekoAdmin])
  o.staffRemove = await tryIt('select remove_registered_hotel($1)', [h.id])
  await on('authenticated', U.main)
  o.views = (await n('select views from hotel_registrations')).views
  o.renewed = (await n('select renew_private_link($1) r', [h.id])).r
  await tx.exec('reset role')
  o.oldCode = await tryIt('select private_hotel($1)', [h.code])
  await on('authenticated', U.main)
  o.live = [await tryIt('update hotels set is_active = true where id = $1', [h.id]), await tryIt("update hotels set status = 'active' where id = $1", [h.id])]
  o.activate = await tryIt("select admin_set_subscription($1, 'activate', 'starter')", [h.organization_id])
  o.toMain = await tryIt('select hand_over_hotel($1, $2)', [h.id, U.main])
  // Removing: an unowned one goes, organization and all.
  const second = (await n(register('second-lodge', 'Second Lodge'))).r
  await tx.query('select remove_registered_hotel($1)', [second.id])
  o.left = [(await n('select count(*)::int n from hotels where id = $1', [second.id])).n, (await n('select count(*)::int n from organizations where id = $1', [second.organization_id])).n]
  o.hand = (await n("select hand_over_hotel($1, $2, 'Olu Owner') r", [h.id, U.ekoAdmin])).r
  o.again = await tryIt('select hand_over_hotel($1, $2)', [h.id, U.ekoAdmin])
  o.removeOwned = await tryIt('select remove_registered_hotel($1)', [h.id])
  await tx.exec('reset role')
  o.after = await n(`select o.awaiting_owner, o.owner_user_id, round(extract(epoch from o.trial_ends_at - now()) / 86400)::int days, r.handed_over_at is not null handed, r.owner_email
    from organizations o join hotels h on h.organization_id = o.id join hotel_registrations r on r.hotel_id = h.id where o.id = $1`, [h.organization_id])
  o.liveNow = await tryIt("update hotels set status = 'active' where id = $1", [h.id])
  o.openLive = (await n('select private_hotel($1) p', [o.renewed.code])).p
  await tx.exec("update hotels set status = 'pending'  where id = '" + h.id + "'; update hotel_registrations set link_expires_at = now()")
  o.expired = await tryIt('select private_hotel($1)', [o.renewed.code])
  await on('authenticated', U.ekoAdmin)
  o.ownerSees = (await n('select count(*)::int n from hotels where id = $1', [h.id])).n
  o.ownerOwns = (await n('select app.owns_organization($1) x', [h.organization_id])).x
  return o
})
const js = JSON.stringify
check('register: a pending hotel with sample rooms, in an organization with no owner and no trial running', rg.h.status === 'pending' && rg.samples === 5
  && rg.org.awaiting_owner && rg.org.owner_user_id === null && rg.org.subscription === 'trial' && rg.org.trial_ends_at === null, js([rg.h, rg.samples, rg.org]))
check('register: the private link opens it for the server only', rg.open.hotel_id === rg.h.id && rg.open.pending && rg.open.awaiting_owner && rg.anonOpen === '42501' && rg.wrong === 'P0002', js([rg.open, rg.anonOpen, rg.wrong]))
check('register: everyone else sees "coming soon", not the hotel', rg.anonHotel === 0 && rg.status === 'pending' && rg.staffHotel === 0, js([rg.anonHotel, rg.status, rg.staffHotel]))
check('register: openings count once every 10 minutes', rg.views === 1, rg.views)
check("register: hotel staff can't see registrations, hand over or remove", rg.staffRows === 0 && rg.staffHand === '42501' && rg.staffRemove === '42501', js([rg.staffRows, rg.staffHand, rg.staffRemove]))
check('register: a new link replaces the old one', rg.renewed.code !== rg.h.code && rg.oldCode === 'P0002', js([rg.renewed, rg.oldCode]))
check("register: without an owner it can't go live or be subscribed (RVO12)", rg.live.every((x) => x === 'RVO12') && rg.activate === 'RVO12', js([rg.live, rg.activate]))
check("register: it can't be handed to a main admin (RVS01)", rg.toMain === 'RVS01', js(rg.toMain))
check('register: removing an unowned one takes its organization too', js(rg.left) === '[0,0]', js(rg.left))
check('register: handing over makes them the owner and starts the 7-day trial', !rg.after.awaiting_owner && rg.after.owner_user_id === U.ekoAdmin && rg.after.days === 7
  && rg.after.handed && !!rg.after.owner_email && rg.ownerSees === 1 && rg.ownerOwns, js([rg.after, rg.ownerSees, rg.ownerOwns]))
check('register: only once, and an owned hotel is never removed here (RVO13)', rg.again === 'RVO13' && rg.removeOwned === 'RVO13', js([rg.again, rg.removeOwned]))
check('register: with an owner it can go live; the link then just points at the site', typeof rg.liveNow === 'object' && rg.openLive.pending === false, js([rg.liveNow, rg.openLive]))
check('register: an expired link is RVT01', rg.expired === 'RVT01', js(rg.expired))
for (const [what, sql, code] of [['a taken address', register(takenSlug), 'RVO02'], ['a reserved address', register('admin'), 'RVO01'], ['a blank name', register('blank-name', ' '), '22023'],
  ['the same name twice', `select register_hotel('Twin', 'twin-a', 'Ikeja', 'Nigeria'), register_hotel('Twin', 'twin-b', 'Ikeja', 'Nigeria')`, 'RVO09']]) {
  const r = await attempt('authenticated', U.main, sql)
  check(`register: ${what} is refused (${code})`, !r.ok && r.code === code, r.code)
}

// --- property types and shortlets ----------------------------------------------------------------
const SL = '00000000-0000-4000-8000-00000000c001'
await db.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'host@lekkistays.test', $2)`, [SL, JSON.stringify({ signup: 'owner',
  full_name: 'Host One', property_name: 'Lekki Stays', slug: 'lekki-stays', city: 'Lagos', country: 'Nigeria', currency: 'NGN', property_type: 'shortlet' })])
const sl = await one(`select h.id, h.organization_id org, h.property_type, h.on_marketplace from hotels h where slug = 'lekki-stays'`)
const slUnit = await one(`select r.id, r.room_number, t.name, t.bedrooms, t.bathrooms, r.is_sample from rooms r join room_types t on t.id = r.room_type_id where r.hotel_id = $1`, [sl.id])
check('shortlet: signing up as a shortlet makes a shortlet, open to the marketplace', sl.property_type === 'shortlet' && sl.on_marketplace, js(sl))
check('shortlet: it starts with one sample apartment (bedrooms and bathrooms), not a hotel\'s rooms',
  (await one('select count(*)::int n from rooms where hotel_id = $1', [sl.id])).n === 1 && slUnit.is_sample && slUnit.bedrooms === 2 && slUnit.bathrooms === 2, js(slUnit))
const slTodo = (await one('select app.setup_problems($1) p', [sl.id])).p.map((p) => p.message)
check('shortlet: the checklist speaks of units', slTodo.some((m) => /sample unit types/.test(m)) && !slTodo.some((m) => /\broom/.test(m)), js(slTodo))
check('hotels keep theirs: an owner who names no type gets a hotel', (await one('select property_type t from hotels where id = $1', [hotel184])).t === 'hotel')
let wSl = await db.query('savepoint slbad').then(() => db.query(`insert into auth.users (id, email, raw_user_meta_data) values (gen_random_uuid(), 'x@castle.test', $1)`,
  [JSON.stringify({ signup: 'owner', full_name: 'X', property_name: 'Castle', slug: 'a-castle', city: 'Lagos', country: 'Nigeria', property_type: 'castle' })])).then(() => 'made', (e) => e.code)
await db.exec('rollback to savepoint slbad')
check('an unknown property type is refused at sign-up (22023)', wSl === '22023', wSl)

/** Put the shortlet's organization on a plan, then act as its owner (the scenario is rolled back). */
const onPlan = (plan, fn) => trial1810(async () => {
  await db.query(`update organizations set subscription = $2, plan = $3, paid_until = now() + interval '30 days' where id = $1`, [sl.org, plan ? 'active' : 'trial', plan])
  return fn()
})
const codeAs = (uid, sql, params = []) => asKeep('authenticated', uid, (tx) => tx.query(sql, params)).then((r) => r.rows, (e) => e.code)
const addSl = (slug, type = 'shortlet') => [`select create_property($1, $2, $2, 'Lagos', 'Nigeria', null, 'NGN', $3) p`, [sl.org, slug, type]]
const addUnit = (n) => [`insert into rooms (hotel_id, room_type_id, room_number) select hotel_id, room_type_id, $2 from rooms where id = $1 returning id`, [slUnit.id, n]]
const fill = async (n) => { for (let i = 0; i < n; i++) await db.query(...addUnit(`fill-${i}`)) }
const addMember = async (n) => { for (let i = 0; i < n; i++) {
  const id = (await one(`insert into auth.users (id, email, raw_app_meta_data) values (gen_random_uuid(), $1, '{"staff": true}') returning id`, [`helper${i}-${Math.random()}@lekkistays.test`])).id
  const r = await codeAs(SL, `select admin_set_member($1, $2, 'front_desk', true)`, [id, sl.org])
  if (typeof r === 'string') return r
} return 'added' }

wSl = await as('authenticated', SL, async (tx) => (await tx.query('select billing_overview() b')).rows[0].b)
check('shortlet: Billing offers the shortlet plans at ₦7,000, ₦18,000 and ₦30,000, with its units and team', wSl[0].plans === 'shortlet' && wSl[0].units === 1 && wSl[0].team === 0
  && Number(wSl[0].prices.basic) === 7000 && Number(wSl[0].prices.business) === 18000 && Number(wSl[0].prices.scale) === 30000, js(wSl))
check('hotel: Billing still offers the hotel plans', (await as('authenticated', owner184, async (tx) => (await tx.query('select billing_overview() b')).rows[0].b))[0].plans === 'hotel')

const has = async () => (await one(`select app.hotel_has($1,'website') w, app.hotel_has($1,'calendar_sync') c, app.hotel_has($1,'analytics') a, app.hotel_has($1,'custom_domain') d`, [sl.id]))
const flags = {}
for (const p of [null, 'basic', 'business', 'scale', 'enterprise']) flags[p ?? 'trial'] = Object.values(await onPlan(p, has)).map(Number).join('')
check('plans: features are website, calendar sync, analytics, own domain: trial 1110, Basic 0000, Business 1110, Scale and Enterprise 1111',
  js(flags) === js({ trial: '1110', basic: '0000', business: '1110', scale: '1111', enterprise: '1111' }), js(flags))
wSl = await onPlan('basic', async () => (await one(`select site_status('lekki-stays') s`)).s)
check('Basic has no website: site_status says so', wSl.website === false && wSl.property_type === 'shortlet', js(wSl))

wSl = await onPlan('basic', async () => [await codeAs(SL, ...addSl('lekki-two')), await codeAs(SL, ...addUnit('Unit 2')), await addMember(1),
  await codeAs(SL, `insert into calendar_feeds (hotel_id, room_id, name, url) values ($1, $2, 'Airbnb', 'https://www.airbnb.com/x.ics')`, [sl.id, slUnit.id]),
  await codeAs(SL, 'select room_calendar_link($1)', [slUnit.id]), await codeAs(SL, `select admin_earnings(current_date - 7, current_date)`)])
check('Basic: one property, one unit, nobody else, no calendar sync, no analytics', js(wSl) === js(['RVG01', 'RVG01', 'RVG01', 'RVG05', 'RVG05', 'RVG05']), js(wSl))
wSl = await onPlan('business', async () => { await fill(18); const a = await codeAs(SL, ...addUnit('u20')); const b = await codeAs(SL, ...addUnit('u21')); return [Array.isArray(a), b, await addMember(3), await addMember(1)] })
check('Business: 20 units and 3 team members, not one more (RVG01)', js(wSl) === js([true, 'RVG01', 'added', 'RVG01']), js(wSl))
wSl = await onPlan('business', async () => { const out = []; for (const i of [2, 3, 4, 5, 6]) out.push(Array.isArray(await codeAs(SL, ...addSl(`lekki-${i}x`)))); return out })
check('Business: 5 properties, not 6', js(wSl) === js([true, true, true, true, false]), js(wSl))
wSl = await onPlan('scale', async () => { await fill(74); const b = await codeAs(SL, ...addUnit('u76')); return [b, await addMember(10), await addMember(1)] })
check('Scale: 75 units and 10 team members, not one more (RVG01)', js(wSl) === js(['RVG01', 'added', 'RVG01']), js(wSl))
wSl = await onPlan('business', async () => { await fill(19); await db.query('update rooms set is_active = false where id = $1', [slUnit.id])
  const swap = Array.isArray(await codeAs(SL, ...addUnit('swap'))); return [swap, await codeAs(SL, 'update rooms set is_active = true where id = $1', [slUnit.id])] })
check('a switched-off unit frees its place, and switching it back on is counted', js(wSl) === js([true, 'RVG01']), js(wSl))
wSl = await onPlan('business', async () => [await codeAs(SL, ...addSl('lekki-hotel', 'hotel')), await codeAs(SL, `update hotels set property_type = 'hotel' where id = $1`, [sl.id])])
check('a shortlet plan takes shortlets only (RVG05)', js(wSl) === js(['RVG05', 'RVG05']), js(wSl))
wSl = await onPlan(null, async () => { const a = Array.isArray(await codeAs(SL, `update hotels set property_type = 'guest_house' where id = $1`, [sl.id]))
  await db.query(`update hotels set status = 'active' where id = $1`, [sl.id]); return [a, await codeAs(SL, `update hotels set property_type = 'hotel' where id = $1`, [sl.id])] })
check('the type can be corrected while pending, and is fixed once live (RVO14)', js(wSl) === js([true, 'RVO14']), js(wSl))
wSl = await onPlan(null, async () => [await codeAs(SL, `update hotels set on_marketplace = false where id = $1`, [sl.id]),
  Array.isArray(await codeAs(U.main, `update hotels set on_marketplace = false where id = $1`, [sl.id]))])
check('only the super admin takes a property off the marketplace', js(wSl) === js(['42501', true]), js(wSl))

const paySl = (plan, months = 1) => payStart(SL, plan, months, sl.org).then((p) => Number(p.amount), (e) => e.code)
wSl = await onPlan(null, async () => [await paySl('basic'), await paySl('business', 3), await paySl('scale'), await payStart(owner184, 'basic', 1).then(() => 'started', (e) => e.code)])
check('paying: Basic ₦7,000, Business 3 × ₦18,000, Scale ₦30,000; a hotel can\'t take a shortlet plan (RVG05)', js(wSl) === js([7000, 54000, 30000, 'RVG05']), js(wSl))
wSl = await onPlan(null, async () => { await fill(1); const units = await paySl('basic'); await db.query(`delete from rooms where room_number = 'fill-0'`)
  await addMember(1); const team = await paySl('basic'); await db.query(`delete from memberships where organization_id = $1 and role <> 'owner'`, [sl.org])
  await db.query(`insert into calendar_feeds (hotel_id, room_id, name, url) values ($1, $2, 'Airbnb', 'https://www.airbnb.com/x.ics')`, [sl.id, slUnit.id]); return [units, team, await paySl('basic'), await paySl('business')] })
check('paying for Basic is refused with 2 units, a team member (RVG01) or connected calendars (RVG05); Business takes them', js(wSl) === js(['RVG01', 'RVG01', 'RVG05', 18000]), js(wSl))
wSl = await onPlan(null, async () => { const p = await payStart(SL, 'basic', 1, sl.org); await payConfirm(p.reference, 700000, 'NGN'); return one('select plan, subscription from organizations where id = $1', [sl.org]) })
check('a verified Basic payment activates it', js(wSl) === js({ plan: 'basic', subscription: 'active' }), js(wSl))
wSl = [await attempt('authenticated', U.main, `select admin_set_subscription('${org1810}', 'activate', 'scale')`), await attempt('authenticated', U.main, `select admin_set_subscription('${sl.org}', 'activate', 'scale')`)]
check('the super admin can\'t put a hotel on a shortlet plan by mistake (RVG05)', wSl[0].code === 'RVG05' && wSl[1].ok, js(wSl.map((x) => x.code ?? 'ok')))

// Own domains
const ask = (d) => codeAs(SL, 'select request_custom_domain($1, $2) d', [sl.id, d])
wSl = await onPlan('scale', async () => {
  const first = (await ask('https://WWW.LekkiStays.com/rooms'))[0].d
  const before = (await one(`select site_by_domain('www.lekkistays.com') s`)).s
  const told = (await one(`select count(*)::int n from notifications where kind = 'domain_requested' and user_id = $1`, [U.main])).n
  const own = await codeAs(SL, 'select connect_custom_domain($1)', [sl.id])
  await asKeep('authenticated', U.main, (tx) => tx.query('select connect_custom_domain($1)', [sl.id]))
  const after = [(await one(`select site_by_domain('www.lekkistays.com') s`)).s, (await one(`select site_by_domain('lekkistays.com') s`)).s]
  const note = (await one(`select count(*)::int n from notifications where kind = 'domain_connected' and user_id = $1`, [SL])).n
  const bad = await ask('not a domain')
  await db.query(`update organizations set plan = 'business' where id = $1`, [sl.org])
  const lost = (await one(`select site_by_domain('lekkistays.com') s`)).s
  return [first.domain, first.status, before, told, own, after, note, bad, lost]
})
check('own domain: asked for (any spelling), connected only by the super admin, both told, and it follows the plan',
  js(wSl) === js(['lekkistays.com', 'requested', null, 1, '42501', ['lekki-stays', 'lekki-stays'], 1, '22023', null]), js(wSl))
wSl = [await onPlan('business', () => ask('lekkistays.com')), await attempt('authenticated', U.ekoAdmin, `select request_custom_domain('${sl.id}', 'x.com')`), await attempt('anon', null, `select * from custom_domains`)]
check('own domain: not on Business (RVG05), not for another team (P0002), not readable by visitors (42501)', wSl[0] === 'RVG05' && wSl[1].code === 'P0002' && wSl[2].code === '42501', js(wSl))

// The board and performance
wSl = await trial1810(async () => {
  await db.query(`insert into room_blocks (hotel_id, room_id, starts_on, ends_on) values ($1, $2, current_date + 1, current_date + 3)`, [sl.id, slUnit.id])
  const get = (uid) => as('authenticated', uid, async (tx) => [(await tx.query('select admin_unit_board(current_date, 14) b')).rows[0].b, (await tx.query('select admin_unit_performance(current_date - 29, current_date) b')).rows[0].b])
  return { mine: await get(SL), other: await get(U.ekoAdmin), guest: await attempt('authenticated', U.alice, 'select admin_unit_board(current_date, 14)') }
})
check('unit board: the owner sees their unit and its blocked nights', wSl.mine[0].length === 1 && wSl.mine[0][0].stays.length === 1 && wSl.mine[0][0].stays[0].kind === 'blocked', js(wSl.mine[0]))
check('unit board and performance: only the caller\'s own properties; guests are refused', wSl.other.every((l) => l.length > 0 && l.every((u) => u.hotel_id !== sl.id)) && wSl.guest.code === '42501' && wSl.mine[1].length === 1, js(wSl.guest))
{
  const rows = await as('authenticated', U.ekoAdmin, async (tx) => ({ board: (await tx.query(`select admin_unit_board(current_date - 10, 62) b`)).rows[0].b, desk: (await tx.query(`select id::text, room_id from app.desk_bookings() where status <> 'cancelled' and check_in < current_date + 52 and check_out > current_date - 10`)).rows }))
  const onBoard = rows.board.flatMap((u) => u.stays.filter((s) => s.kind === 'booking').map((s) => s.booking_id)).sort()
  const roomsShown = new Set(rows.board.map((u) => u.room_id))
  check('unit board: exactly the desk\'s bookings for those nights', js(onBoard) === js(rows.desk.filter((d) => roomsShown.has(d.room_id)).map((d) => d.id).sort()) && onBoard.length > 0, `${onBoard.length} vs ${rows.desk.length}`)
}

// --- optional: write the policy table --------------------------------------------------
if (process.argv.includes('--policies')) {
  const rows = (await db.query(`
    select tablename, policyname, cmd, array_to_string(roles, ', ') as roles
    from pg_policies where schemaname = 'public' order by tablename, cmd, policyname`)).rows
  const grants = (await db.query(`
    select table_name, grantee, string_agg(privilege_type, ', ' order by privilege_type) as privs
    from information_schema.role_table_grants
    where table_schema = 'public' and grantee in ('anon', 'authenticated')
    group by table_name, grantee order by table_name, grantee`)).rows
  const byTable = Object.groupBy(rows, (r) => r.tablename)
  let md = '# RLS policies and grants\n\nGenerated by `npm run db:test -- --policies` from the migrations. Do not edit by hand.\n'
  for (const [t, ps] of Object.entries(byTable)) {
    md += `\n## ${t}\n\n| Policy | Command | Roles |\n| --- | --- | --- |\n`
    for (const p of ps) md += `| ${p.policyname} | ${p.cmd} | ${p.roles} |\n`
    const g = grants.filter((x) => x.table_name === t)
    md += `\nGrants: ${g.length ? g.map((x) => `**${x.grantee}**: ${x.privs}`).join(' · ') : 'none for anon/authenticated'}\n`
  }
  const vg = grants.filter((x) => x.table_name === 'hotels_full')
  md += `\n## hotels_full (view, security_invoker)\n\nGrants: ${vg.map((x) => `**${x.grantee}**: ${x.privs}`).join(' · ')}\n`
  writeFileSync(join(root, 'POLICIES.md'), md)
  console.log('✓ wrote supabase/POLICIES.md')
}

await db.exec('rollback') // leave the database exactly as it was
await db.close()

console.log(`\n${passed} passed, ${failures.length} failed`)
if (failures.length) {
  console.log(failures.map((f) => `  ✗ ${f}`).join('\n'))
  process.exit(1)
}
