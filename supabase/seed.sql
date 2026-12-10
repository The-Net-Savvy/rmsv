-- Roomsville demo data. Pure SQL, safe to re-run: does nothing if any hotel exists.
-- Default auth users (main admin, demo guest) are created by the /seed Edge Function
-- endpoint (Stage 3), not here. Sample guests below book without accounts (guest checkout).
-- Booking dates are relative to the day the seed runs.

do $seed$
declare
  img constant text := 'https://images.unsplash.com/%s?auto=format&fit=crop&w=1200&q=80';
begin
  if exists (select 1 from public.hotels) then
    raise notice 'seed.sql: hotels already present, skipping';
    return;
  end if;

  -- Amenities ---------------------------------------------------------------
  insert into public.amenities (code, name, icon, scope, sort_order) values
    ('wifi',       'Wi-Fi',            'wifi',       'both',  1),
    ('pool',       'Pool',             'waves',      'hotel', 2),
    ('sea-view',   'Sea view',         'mountain',   'room',  3),
    ('breakfast',  'Breakfast',        'utensils',   'both',  4),
    ('spa',        'Spa',              'bath',       'hotel', 5),
    ('ac',         'Air conditioning', 'wind',       'room',  6),
    ('tv',         'Smart TV',         'tv',         'room',  7),
    ('gym',        'Gym',              'dumbbell',   'hotel', 8),
    ('parking',    'Parking',          'car',        'hotel', 9),
    ('kitchenette','Kitchenette',      'cooking-pot','room', 10),
    ('balcony',    'Balcony',          'door-open',  'room', 11),
    ('airport-shuttle', 'Airport shuttle', 'bus',    'hotel',12);

  -- The demo hotels belong to one default organization (Stage 18); hotels inserted without an
  -- organization join it. The /seed endpoint makes the main admin its owner.
  insert into public.organizations (name, is_default) values ('Roomsville Demo', true);

  -- Hotels (fictional) ------------------------------------------------------
  insert into public.hotels (slug, name, description, address, city, country, star_rating, cover_image, is_active) values
    ('harbour-house-valletta', 'Harbour House Valletta',
     'Limestone townhouse hotel above the Grand Harbour, with a rooftop plunge pool and long sunset dinners.',
     '12 Triq il-Merkanti', 'Valletta', 'Malta', 5, format(img, 'photo-1570077188670-e3a8d69ac5ff'), true),
    ('caldera-cliffs-oia', 'Caldera Cliffs Oia',
     'Cave suites carved into the caldera wall, each with its own terrace facing the volcano.',
     'Nomikou Street', 'Oia', 'Greece', 5, format(img, 'photo-1613395877344-13d4a8e0d49e'), true),
    ('lagoon-atoll-resort', 'Lagoon Atoll Resort',
     'Overwater villas on a private atoll, reached by a 30-minute seaplane from Malé.',
     'North Malé Atoll', 'Malé', 'Maldives', 5, format(img, 'photo-1514282401047-d79a71a590e8'), true),
    ('eko-bay-suites', 'Eko Bay Suites',
     'Business-friendly suites on Victoria Island, ten minutes from the Lekki toll gate.',
     '18 Adeola Odeku Street', 'Lagos', 'Nigeria', 4, format(img, 'photo-1542314831-068cd1dbfeeb'), true),
    ('osu-garden-hotel', 'Osu Garden Hotel',
     'A calm courtyard hotel in Osu, steps from Oxford Street''s cafés and galleries.',
     '5 Ring Road East', 'Accra', 'Ghana', 4, format(img, 'photo-1571896349842-33c89424de2d'), true),
    ('table-mountain-lodge', 'Table Mountain Lodge',
     'Restored Cape Dutch lodge on the slopes of Table Mountain with a heated pool and vineyard views.',
     '44 Kloof Nek Road', 'Cape Town', 'South Africa', 5, format(img, 'photo-1551882547-ff40c63fe5fa'), true),
    ('karura-forest-retreat', 'Karura Forest Retreat',
     'Treetop rooms on the edge of Karura Forest, twenty minutes from the city centre.',
     'Limuru Road', 'Nairobi', 'Kenya', 4, format(img, 'photo-1520250497591-112f2f40a3f4'), true),
    ('stone-town-spice-inn', 'Stone Town Spice Inn',
     'Carved doors, rooftop breakfasts and a five-minute walk to Forodhani Gardens.',
     'Gizenga Street', 'Zanzibar', 'Tanzania', 3, format(img, 'photo-1566073771259-6a8506099945'), true),
    -- inactive: hidden from guests, visible to staff (tests the is_active rules)
    ('medina-riad-marrakech', 'Medina Riad Marrakech',
     'Closed for renovation until spring. A twelve-room riad around a tiled courtyard and orange trees.',
     'Derb Sidi Bouloukat', 'Marrakech', 'Morocco', 4, format(img, 'photo-1544124499-58912cbddaad'), false);

  -- Featured hotels, map coordinates and formatted addresses (as Google Places would return them).
  update public.hotels h set is_featured = x.featured, latitude = x.lat, longitude = x.lng,
         formatted_address = h.address || ', ' || h.city || ', ' || h.country
  from (values
    ('harbour-house-valletta', true,  35.898900,  14.514600),
    ('caldera-cliffs-oia',     true,  36.461800,  25.375300),
    ('lagoon-atoll-resort',    true,   4.175500,  73.509300),
    ('eko-bay-suites',         true,   6.428100,   3.421900),
    ('osu-garden-hotel',       false,  5.556000,  -0.182300),
    ('table-mountain-lodge',   false, -33.940600, 18.403900),
    ('karura-forest-retreat',  false, -1.238600,  36.831200),
    ('stone-town-spice-inn',   false, -6.162200,  39.188200),
    ('medina-riad-marrakech',  false, 31.629500,  -7.989300)
  ) as x(slug, featured, lat, lng)
  where h.slug = x.slug;

  -- Hotel config (the hotel trigger already created a settings row for each hotel).
  update public.hotel_settings s set
    check_in_time = x.check_in, check_out_time = x.check_out, child_max_age = x.child_age,
    pets_allowed = x.pets, cancellation_policy = x.policy,
    house_rules = 'Quiet hours 22:00–07:00. No parties or events.',
    child_fee = x.child_fee, teen_fee = x.teen_fee, tax_rate = x.tax, tax_label = x.tax_label
  from (values
    ('harbour-house-valletta', '15:00'::time, '11:00'::time, 12, false, 'Free cancellation up to 7 days before arrival.', 25.00, 40.00, 18.00, 'VAT'),
    ('caldera-cliffs-oia',     '14:00', '11:00', 12, false, 'Non-refundable within 14 days of arrival.', 40, 60, 13, 'VAT and stay tax'),
    ('lagoon-atoll-resort',    '14:00', '12:00', 11, false, 'Free cancellation up to 30 days before arrival.', 75, 120, 17, 'GST and service charge'),
    ('eko-bay-suites',         '14:00', '12:00', 12, false, 'Free cancellation up to 24 hours before arrival.', 15, 25, 7.5, 'VAT'),
    ('osu-garden-hotel',       '14:00', '11:00', 12, true,  'Free cancellation up to 48 hours before arrival.', 10, 20, 15, 'VAT and levies'),
    ('table-mountain-lodge',   '15:00', '10:00', 12, true,  'Free cancellation up to 7 days before arrival.', 20, 35, 15, 'VAT'),
    ('karura-forest-retreat',  '13:00', '11:00', 15, true,  'Free cancellation up to 72 hours before arrival.', 30, 30, 16, 'VAT'),
    ('stone-town-spice-inn',   '13:00', '10:00', 12, false, 'Free cancellation up to 48 hours before arrival.', 10, 15, 12, 'Taxes and fees'),
    ('medina-riad-marrakech',  '15:00', '11:00', 12, false, 'Free cancellation up to 7 days before arrival.', 15, 25, 10, 'VAT and city tax')
  ) as x(slug, check_in, check_out, child_age, pets, policy, child_fee, teen_fee, tax, tax_label)
  join public.hotels h on h.slug = x.slug
  where s.hotel_id = h.id;

  -- Room types --------------------------------------------------------------
  -- Room types and their photos (room_type_images, in order) from one list.
  with src as (
    select * from (values
    ('harbour-house-valletta', 'Harbour Suite',   'Private terrace and plunge pool over the harbour.',          1421, 2, 0, '1 king bed',        48, 'photo-1582719478250-c89cae4dc85b', 'photo-1533105079780-92b9be482077'),
    ('harbour-house-valletta', 'Classic Double',  'Quiet courtyard-facing double with original stone walls.',     380, 2, 1, '1 queen bed',       24, 'photo-1590490360182-c33d57733427', 'photo-1611892440504-42a792e24d32'),
    ('harbour-house-valletta', 'Family Loft',     'Split-level loft with a sofa bed for the kids.',                640, 2, 2, '1 king + 1 sofa bed', 40, 'photo-1631049307264-da0ec9d70304', 'photo-1618773928121-c32242e63f39'),
    ('caldera-cliffs-oia',     'Caldera Villa',   'Two-bedroom cave villa with infinity pool.',                   2150, 4, 2, '2 king beds',       90, 'photo-1613395877344-13d4a8e0d49e', 'photo-1566073771259-6a8506099945'),
    ('caldera-cliffs-oia',     'Cave Suite',      'Vaulted cave suite with a hot tub on the terrace.',             980, 2, 0, '1 king bed',        38, 'photo-1601581875309-fafbf2d3ed3a', 'photo-1570077188670-e3a8d69ac5ff'),
    ('lagoon-atoll-resort',    'Overwater Villa', 'Glass floor panels, a lagoon ladder and sunrise views.',       4521, 2, 2, '1 king bed',       110, 'photo-1514282401047-d79a71a590e8', 'photo-1544124499-58912cbddaad'),
    ('lagoon-atoll-resort',    'Beach Villa',     'Steps from the sand with a private garden shower.',            2890, 2, 2, '1 king + 1 single', 95, 'photo-1520250497591-112f2f40a3f4', 'photo-1566073771259-6a8506099945'),
    ('eko-bay-suites',         'Executive Suite', 'Separate lounge, work desk and lagoon views.',                  420, 2, 1, '1 king bed',        52, 'photo-1631049307264-da0ec9d70304', 'photo-1582719478250-c89cae4dc85b'),
    ('eko-bay-suites',         'Business Room',   'Compact and quiet, with blackout blinds and fast Wi-Fi.',       185, 2, 0, '1 queen bed',       26, 'photo-1611892440504-42a792e24d32', 'photo-1590490360182-c33d57733427'),
    ('osu-garden-hotel',       'Garden Room',     'Opens onto the courtyard garden.',                              160, 2, 1, '1 queen bed',       28, 'photo-1618773928121-c32242e63f39', 'photo-1590490360182-c33d57733427'),
    ('osu-garden-hotel',       'Twin Room',       'Two single beds, ideal for colleagues travelling together.',    140, 2, 0, '2 single beds',     26, 'photo-1611892440504-42a792e24d32', 'photo-1631049307264-da0ec9d70304'),
    ('table-mountain-lodge',   'Mountain Suite',  'Fireplace, deep bath and a balcony facing the mountain.',       760, 2, 1, '1 king bed',        55, 'photo-1551882547-ff40c63fe5fa', 'photo-1582719478250-c89cae4dc85b'),
    ('table-mountain-lodge',   'Vineyard Room',   'Looks out over the lodge''s small vineyard.',                    410, 2, 1, '1 queen bed',       32, 'photo-1590490360182-c33d57733427', 'photo-1618773928121-c32242e63f39'),
    ('karura-forest-retreat',  'Treetop Room',    'Raised on stilts among the trees, with a wraparound deck.',     310, 2, 1, '1 king bed',        34, 'photo-1520250497591-112f2f40a3f4', 'photo-1611892440504-42a792e24d32'),
    ('karura-forest-retreat',  'Forest Cottage',  'Two-bedroom cottage with a kitchenette.',                       540, 4, 2, '2 queen beds',      70, 'photo-1631049307264-da0ec9d70304', 'photo-1618773928121-c32242e63f39'),
    ('stone-town-spice-inn',   'Sultan Room',     'Four-poster bed under carved ceilings.',                        190, 2, 1, '1 king bed',        30, 'photo-1566073771259-6a8506099945', 'photo-1590490360182-c33d57733427'),
    ('stone-town-spice-inn',   'Rooftop Double',  'Top floor, opening onto the breakfast terrace.',                150, 2, 0, '1 queen bed',       22, 'photo-1611892440504-42a792e24d32', 'photo-1582719478250-c89cae4dc85b'),
    ('medina-riad-marrakech',  'Courtyard Room',  'Overlooks the tiled courtyard and orange trees.',                220, 2, 1, '1 queen bed',       27, 'photo-1544124499-58912cbddaad', 'photo-1590490360182-c33d57733427')
    ) as v(slug, name, description, price, adults, children, beds, size, img1, img2)
  ), ins as (
    insert into public.room_types (hotel_id, name, description, base_price, max_adults, max_children, beds, size_sqm)
    select h.id, src.name, src.description, src.price, src.adults, src.children, src.beds, src.size
    from src join public.hotels h on h.slug = src.slug
    returning id, hotel_id, name
  )
  insert into public.room_type_images (room_type_id, hotel_id, url, alt, sort_order)
  select ins.id, ins.hotel_id, format(img, photo.id), ins.name, photo.n
  from ins
  join public.hotels h on h.id = ins.hotel_id
  join src on src.slug = h.slug and src.name = ins.name
  cross join lateral (values (0, src.img1), (1, src.img2)) as photo(n, id);

  -- Rooms: 2–4 units per room type, numbered per hotel (101, 102, … per floor).
  insert into public.rooms (hotel_id, room_type_id, room_number, floor)
  select rt.hotel_id, rt.id,
         (t.type_no * 100 + u.n)::text,
         t.type_no
  from (
    select rt.*, row_number() over (partition by rt.hotel_id order by rt.base_price desc) as type_no
    from public.room_types rt
  ) t
  join public.room_types rt on rt.id = t.id
  cross join lateral generate_series(1, case when rt.base_price > 1500 then 2 when rt.base_price > 500 then 3 else 4 end) as u(n);

  -- One room under maintenance until a reopen date, to show the status.
  update public.rooms set status = 'maintenance', reopens_on = current_date + 5
  where room_number = '104'
    and hotel_id = (select id from public.hotels where slug = 'eko-bay-suites');

  -- Amenity links ------------------------------------------------------------
  insert into public.hotel_amenities (hotel_id, amenity_id)
  select h.id, a.id
  from (values
    ('harbour-house-valletta', array['wifi','pool','spa','breakfast']),
    ('caldera-cliffs-oia',     array['wifi','pool','spa','breakfast','airport-shuttle']),
    ('lagoon-atoll-resort',    array['wifi','pool','spa','breakfast','gym','airport-shuttle']),
    ('eko-bay-suites',         array['wifi','gym','parking','breakfast','airport-shuttle']),
    ('osu-garden-hotel',       array['wifi','parking','breakfast']),
    ('table-mountain-lodge',   array['wifi','pool','spa','parking','breakfast']),
    ('karura-forest-retreat',  array['wifi','parking','breakfast']),
    ('stone-town-spice-inn',   array['wifi','breakfast','airport-shuttle']),
    ('medina-riad-marrakech',  array['wifi','pool','breakfast'])
  ) as x(slug, codes)
  join public.hotels h on h.slug = x.slug
  join public.amenities a on a.code = any (x.codes);

  -- Every room type gets Wi-Fi + air con + TV; sea/balcony/kitchenette by name.
  insert into public.room_type_amenities (room_type_id, amenity_id)
  select rt.id, a.id
  from public.room_types rt
  join public.amenities a on a.code in ('wifi', 'ac', 'tv')
     or (a.code = 'sea-view' and rt.name ~* '(harbour|caldera|overwater|beach|cave)')
     or (a.code = 'balcony' and rt.name ~* '(suite|treetop|mountain|rooftop)')
     or (a.code = 'kitchenette' and rt.name ~* '(cottage|loft|villa)');

  -- Lookup items (the lists themselves ship with the migration) -------------
  insert into public.lookup_items (list_code, code, label, sort_order)
  select x.list_code, x.code, x.label, x.n
  from (values
    ('bed_types', 'king', '1 king bed', 1), ('bed_types', 'queen', '1 queen bed', 2),
    ('bed_types', 'twin', '2 single beds', 3), ('bed_types', 'king-single', '1 king + 1 single', 4),
    ('bed_types', 'two-king', '2 king beds', 5), ('bed_types', 'sofa-bed', 'Sofa bed', 6),
    ('room_views', 'sea', 'Sea view', 1), ('room_views', 'city', 'City view', 2),
    ('room_views', 'garden', 'Garden view', 3), ('room_views', 'mountain', 'Mountain view', 4),
    ('room_views', 'courtyard', 'Courtyard', 5),
    ('cancellation_policies', 'flexible', 'Free cancellation up to 24 hours before arrival', 1),
    ('cancellation_policies', 'moderate', 'Free cancellation up to 7 days before arrival', 2),
    ('cancellation_policies', 'strict', 'Non-refundable within 14 days of arrival', 3),
    ('service_categories', 'food', 'Food and drink', 1), ('service_categories', 'transport', 'Transport', 2),
    ('service_categories', 'wellness', 'Wellness', 3), ('service_categories', 'stay', 'Stay extras', 4)
  ) as x(list_code, code, label, n)
  on conflict do nothing;

  -- Services ----------------------------------------------------------------
  insert into public.services (hotel_id, name, description, price, pricing)
  select h.id, s.name, s.description, s.price, s.pricing::public.service_pricing
  from public.hotels h
  cross join (values
    ('Breakfast',       'Daily breakfast for each guest.', 25, 'per_guest_night'),
    ('Airport pickup',  'One-way private transfer from the airport.', 60, 'per_booking'),
    ('Late check-out',  'Keep your room until 4 pm on departure day.', 45, 'per_booking')
  ) as s(name, description, price, pricing);

  -- Spa access only where there's a spa
  insert into public.services (hotel_id, name, description, price, pricing)
  select ha.hotel_id, 'Spa pass', 'Unlimited spa and sauna access for your stay.', 40, 'per_guest'
  from public.hotel_amenities ha join public.amenities a on a.id = ha.amenity_id and a.code = 'spa';

  -- One hotel prices in naira (₦): rates, fees and extras at about 1,500 NGN to the dollar.
  -- Its bookings below pick up NGN from the hotel.
  update public.hotels set currency = 'NGN' where slug = 'eko-bay-suites';
  update public.room_types set base_price = base_price * 1500
  where hotel_id = (select id from public.hotels where slug = 'eko-bay-suites');
  update public.services set price = price * 1500
  where hotel_id = (select id from public.hotels where slug = 'eko-bay-suites');
  update public.hotel_settings set infant_fee = infant_fee * 1500, child_fee = child_fee * 1500, teen_fee = teen_fee * 1500
  where hotel_id = (select id from public.hotels where slug = 'eko-bay-suites');

  -- Sample guest bookings (guest checkout, no accounts) ----------------------
  -- Each picks the first room of a room type; dates don't overlap per room.
  insert into public.bookings (hotel_id, room_id, guest_name, guest_email, guest_phone, check_in, check_out,
                               adults, children, child_ages, status_id, checked_in_at, checked_out_at, notes)
  select r.hotel_id, r.id, b.name, b.email, b.phone,
         current_date + b.start_offset, current_date + b.end_offset,
         b.adults, b.children, b.ages::smallint[], b.status,
         case when b.in_house or b.status = 3 then (current_date + b.start_offset)::timestamptz + interval '15 hours' end,
         case when b.status = 3 then (current_date + b.end_offset)::timestamptz + interval '11 hours' end,
         b.notes
  from (values
    ('harbour-house-valletta', 'Harbour Suite',   'Luca Bianchi',    'luca.bianchi@example.com',  '+356 7912 3456', -2,  3, 2, 0, '{}', 2, true,  null),
    ('harbour-house-valletta', 'Classic Double',  'Amara Okafor',    'amara.okafor@example.com',  '+234 803 555 0142', 4, 7, 2, 0, '{}', 2, false, 'Arriving on a late flight'),
    ('caldera-cliffs-oia',     'Caldera Villa',   'Elena Petrova',   'elena.petrova@example.com', null,             6, 11, 3, 1, '{9}', 2, false, null),
    ('caldera-cliffs-oia',     'Cave Suite',      'Kenji Watanabe',  'kenji.w@example.com',       '+81 90 5555 0199', -9, -5, 2, 0, '{}', 3, false, null),
    ('lagoon-atoll-resort',    'Overwater Villa', 'Noah Fischer',    'noah.fischer@example.com',  '+49 151 5550 1234', 10, 15, 2, 0, '{}', 2, false, 'Honeymoon'),
    ('eko-bay-suites',         'Executive Suite', 'Chidi Nwosu',     'chidi.nwosu@example.com',   '+234 809 555 0177', 0,  2, 1, 0, '{}', 2, true,  null),
    ('eko-bay-suites',         'Business Room',   'Fatima Bello',    'fatima.bello@example.com',  '+234 802 555 0110', 1,  3, 1, 0, '{}', 1, false, 'Pending payment'),
    ('osu-garden-hotel',       'Garden Room',     'Kwame Mensah',    'kwame.mensah@example.com',  '+233 24 555 0133', -6, -3, 2, 1, '{1}', 3, false, null),
    ('table-mountain-lodge',   'Mountain Suite',  'Priya Raman',     'priya.raman@example.com',   '+27 82 555 0166', 3,  6, 2, 0, '{}', 4, false, 'Cancelled by guest'),
    ('karura-forest-retreat',  'Forest Cottage',  'Wanjiru Kamau',   'wanjiru.kamau@example.com', '+254 712 555 019', 8, 12, 2, 2, '{6,14}', 2, false, null),
    ('stone-town-spice-inn',   'Sultan Room',     'Mateo Rossi',     'mateo.rossi@example.com',   null,             -1,  2, 2, 0, '{}', 2, true,  null)
  ) as b(slug, room_type, name, email, phone, start_offset, end_offset, adults, children, ages, status, in_house, notes)
  join public.hotels h on h.slug = b.slug
  join public.room_types rt on rt.hotel_id = h.id and rt.name = b.room_type
  join lateral (
    select * from public.rooms r where r.room_type_id = rt.id order by r.room_number limit 1
  ) r on true;

  -- An extra on one booking (unit price and line total are set by the pricing trigger).
  insert into public.booking_services (booking_id, service_id, quantity, unit_price, total)
  select b.id, sv.id, 1, 0, 0
  from public.bookings b
  join public.services sv on sv.hotel_id = b.hotel_id and sv.name = 'Airport pickup'
  where b.guest_email = 'noah.fischer@example.com';

  -- A maintenance block on one Valletta room next week.
  insert into public.room_blocks (hotel_id, room_id, starts_on, ends_on, reason)
  select r.hotel_id, r.id, current_date + 7, current_date + 10, 'Repainting'
  from public.rooms r join public.hotels h on h.id = r.hotel_id
  where h.slug = 'harbour-house-valletta' and r.room_number = '303';

  raise notice 'seed.sql: inserted % hotels, % room types, % rooms, % photos, % bookings',
    (select count(*) from public.hotels), (select count(*) from public.room_types),
    (select count(*) from public.rooms), (select count(*) from public.room_type_images),
    (select count(*) from public.bookings);
end
$seed$;
