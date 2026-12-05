-- Stage 9: checkout. A guest (signed in or not) turns their live hold into a confirmed booking.
-- Until online payment arrives (Stage 10) every booking is "pay at the hotel" and unpaid.
--
--   complete_checkout  the hold's owner adds guest details, extras and requests → confirmed
--   find_booking       a confirmation by reference + email (or the guest's own account)
--
-- Errors carry SQLSTATEs the API maps to a specific message: P0002 hold/booking not found,
-- RVH01 hotel inactive, RVH03 hold expired, RVH04 hold released, 22023 bad guest details.

alter table public.bookings
  add column payment_status text not null default 'unpaid'
    constraint bookings_payment_status check (payment_status in ('unpaid', 'paid', 'refunded')),
  add column payment_method text
    constraint bookings_payment_method check (payment_method in ('pay_at_hotel', 'online')),
  add column special_requests text
    constraint bookings_special_requests check (special_requests is null or length(special_requests) <= 1000),
  add column confirmed_at timestamptz;

-- Bookings made before this stage were taken at the desk: pay at the hotel, confirmed when made.
update public.bookings set payment_method = 'pay_at_hotel', confirmed_at = created_at where status_id in (2, 3);

-- ---------------------------------------------------------------------------
-- The confirmation: one booking, or every room booked together (same hold group).
-- ---------------------------------------------------------------------------
create function app.booking_json(p_reference text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with target as (
    select b.id, b.hold_group from public.bookings b where b.reference = upper(trim(p_reference))
  ), grp as (
    select b.* from public.bookings b, target t
    where b.id = t.id or (t.hold_group is not null and b.hold_group = t.hold_group and b.status_id in (2, 3, 4)
                          and b.confirmed_at is not null)
  )
  select jsonb_build_object(
    'reference', (array_agg(b.reference order by r.room_number))[1],
    'references', jsonb_agg(b.reference order by r.room_number),
    'status', (array_agg(rs.code order by r.room_number))[1],
    'payment_status', (array_agg(b.payment_status order by r.room_number))[1],
    'payment_method', (array_agg(b.payment_method order by r.room_number))[1],
    'confirmed_at', min(b.confirmed_at),
    'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name, 'address', coalesce(nullif(h.formatted_address, ''), h.address),
      'city', h.city, 'country', h.country, 'cover_image', h.cover_image,
      'check_in_time', to_char(hs.check_in_time, 'HH24:MI'), 'check_out_time', to_char(hs.check_out_time, 'HH24:MI'),
      'cancellation_policy', coalesce(hs.cancellation_policy, '')),
    'room_type', jsonb_build_object('id', rt.id, 'name', rt.name),
    'check_in', min(b.check_in), 'check_out', min(b.check_out),
    'rooms', count(*)::int, 'adults', sum(b.adults)::int, 'children', sum(b.children)::int,
    'child_ages', coalesce((select jsonb_agg(a) from grp g2, unnest(g2.child_ages) a), '[]'),
    'guest', jsonb_build_object('name', (array_agg(b.guest_name order by r.room_number))[1],
      'email', (array_agg(b.guest_email order by r.room_number))[1], 'phone', (array_agg(b.guest_phone order by r.room_number))[1]),
    'special_requests', (array_agg(b.special_requests order by r.room_number))[1],
    'services', coalesce((
      select jsonb_agg(x order by x ->> 'name') from (
        select jsonb_build_object('service_id', s.id, 'name', s.name, 'pricing', min(bs.pricing::text),
          'quantity', max(bs.quantity), 'unit_price', max(bs.unit_price), 'total', sum(bs.total)) x
        from public.booking_services bs join public.services s on s.id = bs.service_id
        where bs.booking_id in (select id from grp)
        group by s.id, s.name) l), '[]'),
    'room_total', sum(b.room_total), 'child_fees', sum(b.child_fees), 'services_total', sum(b.services_total),
    'tax_total', sum(b.tax_total), 'total', sum(b.total), 'currency', min(b.currency))
  from grp b
  join public.rooms r on r.id = b.room_id
  join public.room_types rt on rt.id = r.room_type_id
  join public.hotels h on h.id = b.hotel_id
  join public.reservation_statuses rs on rs.id = b.status_id
  left join public.hotel_settings hs on hs.hotel_id = h.id
  group by h.id, rt.id, hs.hotel_id
$$;

-- ---------------------------------------------------------------------------
-- Checkout
-- ---------------------------------------------------------------------------
create function public.complete_checkout(
  p_group uuid,
  p_client_id text default null,
  p_guest_name text default null,
  p_guest_email text default null,
  p_guest_phone text default null,
  p_services jsonb default '[]',
  p_special_requests text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_rows int;
  v_live int;
  v_confirmed int;
  v_expired int;
  v_first public.bookings;
  v_hotel public.hotels;
  v_profile record;
  v_user uuid; -- the guest profile the booking belongs to (null for guest checkout and staff)
  v_name text := nullif(trim(p_guest_name), '');
  v_email text := lower(nullif(trim(p_guest_email), ''));
  v_phone text := nullif(trim(p_guest_phone), '');
  v_requests text := nullif(trim(p_special_requests), '');
  v_line jsonb;
  v_service public.services;
  v_qty int;
  v_seen uuid[] := '{}';
begin
  if p_client_id is null and v_uid is null then
    raise exception 'A browser id or a signed-in account is required' using errcode = '22023';
  end if;
  perform app.expire_holds();

  -- Lock the whole group: a double-click or a second tab waits here, then sees it confirmed.
  select count(*) into v_rows from (
    select b.id from public.bookings b
    where b.hold_group = p_group and app.owns_hold(b.client_id, b.user_id, p_client_id)
    for update) x;
  if v_rows = 0 then raise exception 'Hold not found' using errcode = 'P0002'; end if;

  select count(*) filter (where status_id = 2 and confirmed_at is not null),
         count(*) filter (where status_id = 1 and hold_expires_at > now()),
         count(*) filter (where status_id = 7)
    into v_confirmed, v_live, v_expired
  from public.bookings where hold_group = p_group;
  select * into v_first from public.bookings b
  where b.hold_group = p_group order by b.reference limit 1;

  -- A repeated submit (double click, retry after a lost answer) gets the same booking back.
  if v_confirmed = v_rows then
    return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', true);
  end if;
  if v_live <> v_rows then
    if v_expired > 0 then
      raise exception 'This hold expired before checkout finished: choose your room and dates again' using errcode = 'RVH03';
    end if;
    raise exception 'This hold was released: choose your room and dates again' using errcode = 'RVH04';
  end if;

  select * into v_hotel from public.hotels where id = v_first.hotel_id;
  if not v_hotel.is_active then
    raise exception '% is not taking bookings right now', v_hotel.name using errcode = 'RVH01';
  end if;

  -- Signed-in guests may leave fields empty: their profile fills them. No address is needed.
  if v_uid is not null then
    select id, nullif(trim(full_name), '') as full_name, email, nullif(trim(phone), '') as phone
      into v_profile from public.users where id = v_uid;
    if found then
      v_user := v_profile.id;
      v_name := coalesce(v_name, v_profile.full_name);
      v_email := coalesce(v_email, lower(v_profile.email));
      v_phone := coalesce(v_phone, v_profile.phone);
    end if;
  end if;
  if v_name is null or length(v_name) > 120 then
    raise exception 'Enter the guest''s full name (up to 120 characters)' using errcode = '22023';
  end if;
  if v_email is null or v_email !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' or length(v_email) > 254 then
    raise exception 'Enter a valid email address for the confirmation' using errcode = '22023';
  end if;
  if v_phone is null or length(regexp_replace(v_phone, '\D', '', 'g')) < 7 or length(v_phone) > 40 then
    raise exception 'Enter a phone number with at least 7 digits so the hotel can reach you' using errcode = '22023';
  end if;
  if v_requests is not null and length(v_requests) > 1000 then
    raise exception 'Special requests can be at most 1000 characters' using errcode = '22023';
  end if;

  -- Extras. Prices come from the services table (trigger), never from the caller.
  if p_services is null or jsonb_typeof(p_services) <> 'array' or jsonb_array_length(p_services) > 20 then
    raise exception 'Extras must be a list of at most 20 items' using errcode = '22023';
  end if;
  delete from public.booking_services where booking_id in (select id from public.bookings where hold_group = p_group);
  for v_line in select * from jsonb_array_elements(p_services) loop
    v_service := null;
    begin
      v_qty := (v_line ->> 'quantity')::int;
      select * into v_service from public.services where id = (v_line ->> 'service_id')::uuid;
    exception when invalid_text_representation or numeric_value_out_of_range then
      raise exception 'Each extra needs a service id and a quantity from 1 to 20' using errcode = '22023';
    end;
    if v_service.id is null or v_service.hotel_id <> v_first.hotel_id or not v_service.is_active then
      raise exception 'That extra isn''t offered by this hotel' using errcode = '22023';
    end if;
    if v_qty is null or v_qty not between 1 and 20 then
      raise exception 'Quantity for % must be from 1 to 20', v_service.name using errcode = '22023';
    end if;
    if v_service.id = any(v_seen) then
      raise exception 'Each extra can be added once (change its quantity instead)' using errcode = '22023';
    end if;
    v_seen := v_seen || v_service.id;
    -- Same total as the quote: per-stay and per-night extras once (first room), per-guest extras
    -- on every room (each room's line covers its own guests).
    insert into public.booking_services (booking_id, service_id, quantity, unit_price, total)
    select b.id, v_service.id, v_qty, 0, 0 from public.bookings b
    where b.hold_group = p_group
      and (v_service.pricing in ('per_guest', 'per_guest_night') or b.id = v_first.id);
  end loop;

  update public.bookings b set
    status_id = 2,
    guest_name = v_name, guest_email = v_email, guest_phone = v_phone,
    user_id = coalesce(b.user_id, v_user),
    special_requests = v_requests,
    payment_method = 'pay_at_hotel', payment_status = 'unpaid',
    confirmed_at = now(),
    hold_expires_at = null, -- a confirmed booking never expires (even if the desk sets it back to pending)
    notes = concat_ws(' · ', nullif(b.notes, ''), 'Booked online, pay at the hotel')
  where b.hold_group = p_group;

  return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Reopen a confirmation: reference + the email it was booked with, or the guest's own account.
-- Released holds were never bookings, so they are not found.
-- ---------------------------------------------------------------------------
create function public.find_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.bookings b
    where b.reference = v_ref
      and b.confirmed_at is not null
      and ((p_email is not null and lower(b.guest_email) = lower(trim(p_email)))
           or (v_uid is not null and b.user_id = v_uid)
           or app.manages_hotel(b.hotel_id))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.booking_json(v_ref);
end;
$$;

revoke all on function app.booking_json(text) from public;
revoke all on function public.complete_checkout(uuid, text, text, text, text, jsonb, text) from public;
revoke all on function public.find_booking(text, text) from public;
grant execute on function app.booking_json(text) to service_role;
grant execute on function public.complete_checkout(uuid, text, text, text, text, jsonb, text) to anon, authenticated, service_role;
grant execute on function public.find_booking(text, text) to anon, authenticated, service_role;
