-- Roomsville schema — run in the Supabase SQL editor (Database → SQL Editor → New query).
-- Safe to re-run: it drops and recreates the app tables and seed data.

create extension if not exists btree_gist;

drop table if exists public.bookings cascade;
drop table if exists public.guests cascade;
drop table if exists public.rooms cascade;
drop type if exists public.room_category cascade;
drop type if exists public.room_status cascade;
drop type if exists public.booking_status cascade;
drop type if exists public.guest_tier cascade;

create type public.room_category as enum ('suite', 'deluxe', 'standard', 'villa');
create type public.room_status as enum ('available', 'maintenance');
create type public.booking_status as enum ('pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled');
create type public.guest_tier as enum ('member', 'superstar');

create table public.rooms (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  location text not null,
  category public.room_category not null default 'standard',
  price numeric(10,2) not null check (price >= 0),
  rating numeric(2,1) not null default 4.5 check (rating between 0 and 5),
  capacity int not null default 2 check (capacity > 0),
  image text not null,
  gallery text[] not null default '{}',
  description text not null default '',
  facilities text[] not null default '{}',
  status public.room_status not null default 'available',
  beds text,
  check_in_time time not null default '15:00',
  check_out_time time not null default '11:00',
  created_at timestamptz not null default now()
);

create table public.guests (
  id uuid primary key default gen_random_uuid(),
  full_name text not null,
  email text not null unique,
  phone text,
  tier public.guest_tier not null default 'member',
  created_at timestamptz not null default now()
);

create table public.bookings (
  id uuid primary key default gen_random_uuid(),
  room_id uuid not null references public.rooms(id) on delete cascade,
  guest_id uuid not null references public.guests(id) on delete cascade,
  check_in date not null,
  check_out date not null,
  status public.booking_status not null default 'confirmed',
  total numeric(12,2) not null default 0,
  notes text,
  created_at timestamptz not null default now(),
  constraint check_out_after_check_in check (check_out > check_in),
  -- no double-booking a room (cancelled bookings don't count)
  constraint no_overlapping_bookings exclude using gist (
    room_id with =, daterange(check_in, check_out, '[)') with &&
  ) where (status <> 'cancelled')
);

create index bookings_room_idx on public.bookings(room_id);
create index bookings_guest_idx on public.bookings(guest_id);
create index bookings_check_in_idx on public.bookings(check_in);

-- Row level security: any signed-in staff member can manage everything.
alter table public.rooms enable row level security;
alter table public.guests enable row level security;
alter table public.bookings enable row level security;

create policy "staff read rooms"    on public.rooms    for select to authenticated using (true);
create policy "staff write rooms"   on public.rooms    for all    to authenticated using (true) with check (true);
create policy "staff read guests"   on public.guests   for select to authenticated using (true);
create policy "staff write guests"  on public.guests   for all    to authenticated using (true) with check (true);
create policy "staff read bookings" on public.bookings for select to authenticated using (true);
create policy "staff write bookings" on public.bookings for all   to authenticated using (true) with check (true);

-- ------------------------------------------------------------------ seed data
insert into public.rooms (name, location, category, price, rating, capacity, image, gallery, description, facilities, status) values
('The Malta Suite', 'Valletta, Malta', 'suite', 1421, 4.9, 2,
  'https://images.unsplash.com/photo-1570077188670-e3a8d69ac5ff?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1570077188670-e3a8d69ac5ff?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1613395877344-13d4a8e0d49e?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1533105079780-92b9be482077?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1601581875309-fafbf2d3ed3a?auto=format&fit=crop&w=1200&q=80'],
  'A whitewashed suite perched above the harbour with a private terrace, plunge pool and the kind of sunsets guests write home about.',
  array['wifi','pool','sea-view','breakfast','spa'], 'available'),
('Caldera Villa', 'Oia, Greece', 'villa', 2150, 5.0, 4,
  'https://images.unsplash.com/photo-1613395877344-13d4a8e0d49e?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1613395877344-13d4a8e0d49e?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1533105079780-92b9be482077?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1566073771259-6a8506099945?auto=format&fit=crop&w=1200&q=80'],
  'Cave-style villa carved into the cliffside. Two bedrooms, an infinity pool and a dedicated host on call.',
  array['wifi','pool','sea-view','breakfast','ac','spa'], 'available'),
('Azure Deluxe', 'Valletta, Malta', 'deluxe', 1201, 4.8, 2,
  'https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1582719478250-c89cae4dc85b?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1611892440504-42a792e24d32?auto=format&fit=crop&w=1200&q=80'],
  'Bright deluxe room with blue shutters, a reading nook and a balcony that opens onto the old town.',
  array['wifi','ac','tv','breakfast'], 'available'),
('Lagoon Water Villa', 'Malé, Maldives', 'villa', 4521, 4.9, 3,
  'https://images.unsplash.com/photo-1514282401047-d79a71a590e8?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1514282401047-d79a71a590e8?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1544124499-58912cbddaad?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1520250497591-112f2f40a3f4?auto=format&fit=crop&w=1200&q=80'],
  'Overwater villa with a glass floor panel, private deck ladder into the lagoon and a sunrise-facing tub.',
  array['wifi','pool','sea-view','spa','breakfast','ac'], 'available'),
('Garden Standard', 'Valletta, Malta', 'standard', 420, 4.6, 2,
  'https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1590490360182-c33d57733427?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1618773928121-c32242e63f39?auto=format&fit=crop&w=1200&q=80'],
  'A calm, well-priced room looking onto the courtyard garden.', array['wifi','ac','tv'], 'available'),
('Harbour Deluxe', 'Sliema, Malta', 'deluxe', 890, 4.7, 2,
  'https://images.unsplash.com/photo-1611892440504-42a792e24d32?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1611892440504-42a792e24d32?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1542314831-068cd1dbfeeb?auto=format&fit=crop&w=1200&q=80'],
  'Floor-to-ceiling windows over the marina, rain shower and a king bed dressed in Maltese linen.',
  array['wifi','sea-view','ac','tv','gym'], 'available'),
('Sunset Suite', 'Oia, Greece', 'suite', 1680, 4.8, 3,
  'https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1631049307264-da0ec9d70304?auto=format&fit=crop&w=1200&q=80','https://images.unsplash.com/photo-1533105079780-92b9be482077?auto=format&fit=crop&w=1200&q=80'],
  'West-facing suite timed for golden hour, with a lounge, outdoor jacuzzi and in-room breakfast.',
  array['wifi','sea-view','spa','breakfast','ac'], 'available'),
('Courtyard Standard', 'Sliema, Malta', 'standard', 380, 4.5, 2,
  'https://images.unsplash.com/photo-1618773928121-c32242e63f39?auto=format&fit=crop&w=1200&q=80',
  array['https://images.unsplash.com/photo-1618773928121-c32242e63f39?auto=format&fit=crop&w=1200&q=80'],
  'Quiet room off the inner courtyard. Currently being refreshed with new furnishings.',
  array['wifi','tv','parking'], 'maintenance');

-- bed layout and arrival/departure times per room
update public.rooms r set beds = v.beds, check_in_time = v.cin::time, check_out_time = v.cout::time
from (values
  ('The Malta Suite', '1 king bed', '15:00', '12:00'),
  ('Caldera Villa', '2 king beds', '14:00', '11:00'),
  ('Azure Deluxe', '1 queen bed', '15:00', '11:00'),
  ('Lagoon Water Villa', '1 king + 1 single', '14:00', '12:00'),
  ('Garden Standard', '2 single beds', '15:00', '11:00'),
  ('Harbour Deluxe', '1 king bed', '15:00', '11:00'),
  ('Sunset Suite', '1 king + 1 single', '15:00', '12:00'),
  ('Courtyard Standard', '1 queen bed', '15:00', '11:00')
) as v(name, beds, cin, cout)
where r.name = v.name;

insert into public.guests (full_name, email, phone, tier) values
('Amara Okafor', 'amara@example.com', '+356 2123 4501', 'superstar'),
('Luca Bianchi', 'luca@example.com', '+39 06 555 0192', 'member'),
('Sofia Marín', 'sofia@example.com', '+34 91 555 0144', 'superstar'),
('Kenji Watanabe', 'kenji@example.com', '+81 3 5550 1830', 'member'),
('Elena Petrova', 'elena@example.com', null, 'superstar'),
('Noah Fischer', 'noah@example.com', '+49 30 5550 7721', 'member'),
('Priya Raman', 'priya@example.com', '+44 20 5550 3310', 'member'),
('Mateo Rossi', 'mateo@example.com', '+39 02 555 0876', 'superstar');

insert into public.bookings (room_id, guest_id, check_in, check_out, status, total)
select r.id, g.id, current_date + p.s, current_date + p.e, p.status::public.booking_status, r.price * (p.e - p.s)
from (values
  ('The Malta Suite', 'amara@example.com', -2, 3, 'checked_in'),
  ('Caldera Villa', 'luca@example.com', 0, 4, 'confirmed'),
  ('Azure Deluxe', 'sofia@example.com', -5, 0, 'checked_in'),
  ('Lagoon Water Villa', 'kenji@example.com', 6, 11, 'confirmed'),
  ('Garden Standard', 'elena@example.com', 1, 3, 'pending'),
  ('Harbour Deluxe', 'noah@example.com', -10, -6, 'checked_out'),
  ('Sunset Suite', 'priya@example.com', -1, 2, 'checked_in'),
  ('The Malta Suite', 'mateo@example.com', 8, 12, 'confirmed'),
  ('Azure Deluxe', 'luca@example.com', 4, 7, 'pending'),
  ('Caldera Villa', 'sofia@example.com', -14, -9, 'checked_out'),
  ('Harbour Deluxe', 'amara@example.com', 2, 5, 'cancelled'),
  ('Lagoon Water Villa', 'elena@example.com', -20, -15, 'checked_out'),
  ('Garden Standard', 'kenji@example.com', -8, -4, 'checked_out'),
  ('Sunset Suite', 'noah@example.com', 5, 9, 'confirmed'),
  ('Harbour Deluxe', 'priya@example.com', -4, -1, 'checked_out')
) as p(room, email, s, e, status)
join public.rooms r on r.name = p.room
join public.guests g on g.email = p.email;
