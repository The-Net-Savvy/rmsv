-- Reserve now, pay at the hotel: the hotel calls the guest to confirm.
--
-- Online checkout without a card is no longer a bank transfer. It makes a booking request: PENDING (status 1, no hold
-- expiry, so it keeps its rooms), payment_method = 'pay_at_hotel' and confirm_by set. The hotel is told at once
-- (notification and email), calls the guest, and confirms it at the desk or releases it. A request nobody confirms by
-- confirm_by (24 hours, or 2 hours for a guest arriving that day) is released by release_unconfirmed_bookings() (service
-- role, scheduled jobs) and both sides are told. Confirming doesn't make it paid: the guest pays at the hotel.
--
--   Limits     Nothing is paid, so a request is at most 2 rooms and 7 nights, and one guest (same email, phone, browser or
--              account) has at most 2 unpaid upcoming ones per hotel (RVQ01).
--   Groups     Rooms booked together are confirmed or released together (one call, one answer).
--   Old ones   Bank-transfer bookings made before this keep working: no deadline, confirming one records it as paid.
--
-- app.is_request(b) = made at online checkout without paying (a request or an old bank transfer), whatever became of it;
-- app.awaiting_hotel(b) = one still pending. They replace app.awaiting_transfer.
--
-- Rollback: supabase/rollbacks/20261223120000_pay_at_hotel_requests.down.sql

alter table public.bookings add column confirm_by timestamptz;
comment on column public.bookings.confirm_by is 'Pay-at-hotel request made online: the hotel confirms it by then, or its rooms are released. Set only by complete_checkout.';
create index bookings_confirm_by_idx on public.bookings (confirm_by) where status_id = 1 and confirm_by is not null;

alter table public.bookings drop constraint bookings_cancelled_by;
alter table public.bookings add constraint bookings_cancelled_by check (cancelled_by in ('guest', 'staff', 'system'));

alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'booking_received', 'booking_to_confirm',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed', 'demo_confirmed', 'demo_cancelled',
    'subscription_paid', 'subscription_ending', 'subscription_ended', 'subscription_locked'));

-- A signed-in guest could insert a pending booking of their own through the REST API: no expiry, no limits, no price
-- check with the hotel. Nothing uses it (holds and checkout are functions), and it would walk around the limits below.
drop policy "guests create own pending bookings" on public.bookings;
drop policy "guests add services to own pending bookings" on public.booking_services;

-- ---------------------------------------------------------------------------
-- Helpers
-- ---------------------------------------------------------------------------
create function app.is_request(b public.bookings) returns boolean
language sql immutable set search_path = '' as $$
  select b.hold_expires_at is null and (b.confirm_by is not null or b.payment_method = 'bank_transfer')
$$;
create function app.awaiting_hotel(b public.bookings) returns boolean
language sql immutable set search_path = '' as $$
  select b.status_id = 1 and b.hold_expires_at is null and (b.confirm_by is not null or b.payment_method = 'bank_transfer')
$$;
-- 24 hours to reach the guest; 2 when they arrive today (dates are UTC, as everywhere).
create function app.confirm_deadline(p_check_in date) returns timestamptz
language sql stable set search_path = '' as $$
  select now() + case when p_check_in <= (now() at time zone 'UTC')::date then interval '2 hours' else interval '24 hours' end
$$;
-- The same phone however it is typed: 0803 123 4567 and +234 803 123 4567 share their last 10 digits.
create function app.phone_key(p_phone text) returns text
language sql immutable set search_path = '' as $$
  select nullif(right(regexp_replace(coalesce(p_phone, ''), '\D', '', 'g'), 10), '')
$$;
revoke all on function app.is_request(public.bookings) from public, anon, authenticated;
revoke all on function app.awaiting_hotel(public.bookings) from public, anon, authenticated;
revoke all on function app.confirm_deadline(date) from public, anon, authenticated;
revoke all on function app.phone_key(text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Checkout makes a request
-- ---------------------------------------------------------------------------
create or replace function public.complete_checkout(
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
  v_first public.bookings;
  v_hotel record;
  v_rooms int;
  v_key text := 'booking_pending:' || p_group::text;
  v_nights int;
  v_by timestamptz;
  v_open int;
  a record;
begin
  -- Sent again (double click, second tab): the request is already waiting for the hotel.
  if exists (select 1 from public.bookings b where b.hold_group = p_group and app.is_request(b) and app.owns_hold(b.client_id, b.user_id, p_client_id)) then
    select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;
    return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', true);
  end if;
  if app.lock_checkout_hold(p_group, p_client_id) = 'confirmed' then
    select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;
    return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', true);
  end if;

  select h.name, coalesce(hs.accept_pay_at_hotel, true) as pay_at_hotel into v_hotel
  from public.bookings b join public.hotels h on h.id = b.hotel_id left join public.hotel_settings hs on hs.hotel_id = h.id
  where b.hold_group = p_group limit 1;
  if not v_hotel.pay_at_hotel then
    raise exception '% takes online payment only: choose Pay now', v_hotel.name using errcode = 'RVP01';
  end if;

  -- Nothing is paid, so a request stays small. The guest can pay online for more, or call the hotel.
  select count(*), max(b.check_out - b.check_in) into v_rooms, v_nights from public.bookings b where b.hold_group = p_group;
  if v_rooms > 2 then
    raise exception 'You can reserve up to 2 rooms without paying now. Choose fewer rooms, pay online, or call %.', v_hotel.name using errcode = 'RVQ01';
  end if;
  if v_nights > 7 then
    raise exception 'You can reserve up to 7 nights without paying now. Choose a shorter stay, pay online, or call %.', v_hotel.name using errcode = 'RVQ01';
  end if;

  v_first := app.save_checkout_details(p_group, p_guest_name, p_guest_email, p_guest_phone, p_services, p_special_requests);

  -- One at a time per hotel, so two checkouts can't both be the guest's second.
  perform pg_advisory_xact_lock(hashtextextended('requests:' || v_first.hotel_id::text, 0));
  select count(distinct b.hold_group) into v_open from public.bookings b
  where b.hotel_id = v_first.hotel_id and b.hold_group <> p_group
    and b.confirm_by is not null and b.status_id in (1, 2) and b.payment_status = 'unpaid'
    and b.checked_in_at is null and b.check_out > current_date
    and (lower(b.guest_email) = v_first.guest_email or app.phone_key(b.guest_phone) = app.phone_key(v_first.guest_phone)
         or b.client_id = v_first.client_id or b.user_id = v_first.user_id);
  if v_open >= 2 then
    raise exception 'You already have 2 unpaid bookings at %. Pay online for this one, or call the hotel.', v_hotel.name using errcode = 'RVQ01';
  end if;

  -- A payment the guest started and left is no longer the way this booking is paid.
  update public.payment_attempts set status = 'abandoned', failure_reason = 'Guest chose to pay at the hotel'
  where hold_group = p_group and status = 'initialized';

  -- Stays pending (and keeps its rooms: no hold expiry) until the hotel has called the guest and confirms it at the
  -- desk, or until confirm_by passes. Naming status_id lets the status history start here.
  v_by := app.confirm_deadline(v_first.check_in);
  update public.bookings b set
    status_id = 1, payment_method = 'pay_at_hotel', payment_status = 'unpaid',
    hold_expires_at = null, confirm_by = v_by,
    notes = concat_ws(' · ', nullif(b.notes, ''), 'Booked online, pay at the hotel')
  where b.hold_group = p_group;

  perform app.notify(v_first.user_id, 'guest', 'booking_pending', v_first.hotel_id, v_first.reference, 'Booking received',
    format('%s, %s (%s): your room is reserved. The hotel will call you to confirm.', v_hotel.name,
      app.stay_label(v_first.check_in, v_first.check_out), v_first.reference),
    '/booking/' || v_first.reference, 'db:bookings.pending', v_key,
    '{"suppress_toast": true}'); -- the checkout page already says so
  perform app.notify_staff('booking_pending', v_first.hotel_id, v_first.reference, 'Call to confirm',
    format('%s reserved %s room%s at %s, %s (%s), to pay at the hotel. Call %s, then confirm or release the room.', v_first.guest_name, v_rooms,
      case when v_rooms = 1 then '' else 's' end, v_hotel.name, app.stay_label(v_first.check_in, v_first.check_out), v_first.reference, v_first.guest_phone),
    '/dashboard/bookings?show=to_confirm', 'db:bookings.pending', v_key);

  perform app.queue_email('booking_received', 'booking_received:' || p_group, v_first.hotel_id, v_first.reference, v_first.guest_email);
  -- The hotel has hours, not days, and may not have the dashboard open: email its people too. The super admin only
  -- when the hotel has nobody else; whoever switched this notification off gets no email either.
  for a in
    select ad.id, ad.email, ad.role = 'main_admin' as super from public.admins ad
    where app.user_manages_hotel(ad.id, v_first.hotel_id)
      and coalesce((select s.enabled from public.staff_notification_settings s where s.admin_id = ad.id and s.kind = 'booking_pending'), true)
  loop
    if a.super and exists (select 1 from public.admins o where o.role <> 'main_admin' and app.user_manages_hotel(o.id, v_first.hotel_id)) then
      continue;
    end if;
    perform app.queue_email('booking_to_confirm', 'booking_to_confirm:' || p_group || ':' || a.id, v_first.hotel_id, v_first.reference, a.email);
  end loop;

  return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', false);
end;
$$;

-- Starting another hold releases the browser's other HOLDS, never a booking waiting for the hotel: until now a guest
-- with a pending bank transfer who picked a second room silently lost the first.
create or replace function app.release_caller_holds(p_client_id text, p_group uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  with released as (
    update public.bookings b set status_id = 4,
      notes = concat_ws(' · ', nullif(b.notes, ''), 'Hold released ' || to_char(now(), 'YYYY-MM-DD HH24:MI'))
    where b.status_id = 1 and b.hold_group is not null and b.hold_expires_at is not null
      and (p_group is null or b.hold_group = p_group)
      and app.owns_hold(b.client_id, b.user_id, p_client_id)
    returning b.reference, b.hotel_id, b.hold_group
  )
  select coalesce(jsonb_agg(jsonb_build_object('reference', x.reference, 'hotel_name', h.name, 'hold_group', x.hold_group)
                            order by x.reference), '[]')
    into v
  from released x join public.hotels h on h.id = x.hotel_id;
  return v;
end;
$$;

-- ---------------------------------------------------------------------------
-- Reading it: the guest (reference, account, email link) and the desk
-- ---------------------------------------------------------------------------
create or replace function app.booking_json(p_reference text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with target as (
    select b.id, b.hold_group from public.bookings b where b.reference = upper(trim(p_reference))
  ), grp as (
    select b.* from public.bookings b, target t
    where b.id = t.id or (t.hold_group is not null and b.hold_group = t.hold_group and (
      (b.status_id in (2, 3, 4) and b.confirmed_at is not null)
      -- a booking request, also while it waits for the hotel (pending) or after it was released unconfirmed
      or (b.status_id in (1, 2, 3, 4) and app.is_request(b))))
  )
  select jsonb_build_object(
    'reference', (array_agg(b.reference order by r.room_number))[1],
    'references', jsonb_agg(b.reference order by r.room_number),
    'status', (array_agg(rs.code order by r.room_number))[1],
    'payment_status', (array_agg(b.payment_status order by r.room_number))[1],
    'payment_method', (array_agg(b.payment_method order by r.room_number))[1],
    'confirmed_at', min(b.confirmed_at),
    -- when a request that nobody confirms gives its room back (only while it waits)
    'confirm_by', min(b.confirm_by) filter (where app.awaiting_hotel(b) and b.confirmed_at is null),
    'cancelled_at', max(b.cancelled_at),
    'cancelled_by', (array_agg(b.cancelled_by order by b.cancelled_at desc nulls last))[1],
    'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name, 'address', coalesce(nullif(h.formatted_address, ''), h.address),
      'city', h.city, 'country', h.country, 'cover_image', h.cover_image, 'phone', h.phone,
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
    'tax_total', sum(b.tax_total), 'total', sum(b.total), 'currency', min(b.currency),
    -- What cancelling now would mean. can_cancel: confirmed or waiting for the hotel, not checked in, before check-in time.
    'cancellation', app.cancellation_terms(h.id, min(b.check_in)) || jsonb_build_object(
      'can_cancel', bool_and((b.status_id = 2 or app.awaiting_hotel(b)) and b.checked_in_at is null)
                    and app.refund_percent_now(h.id, min(b.check_in)) is not null,
      'refund_percent_now', app.refund_percent_now(h.id, min(b.check_in)),
      'refund_amount_now', case
        when (array_agg(b.payment_method))[1] = 'online' and bool_and(b.payment_status = 'paid')
        then coalesce(round(sum(b.total) filter (where b.status_id = 2) * coalesce(app.refund_percent_now(h.id, min(b.check_in)), 0) / 100.0, 2), 0)
        else 0 end),
    'refunds', coalesce((
      select jsonb_agg(jsonb_build_object('reference', f.reference, 'booking_reference', f.booking_reference,
        'amount', f.amount, 'currency', f.currency, 'status', f.status, 'processed_at', f.processed_at) order by f.created_at)
      from public.refunds f where f.booking_id in (select id from grp)), '[]'))
  from grp b
  join public.rooms r on r.id = b.room_id
  join public.room_types rt on rt.id = r.room_type_id
  join public.hotels h on h.id = b.hotel_id
  join public.reservation_statuses rs on rs.id = b.status_id
  left join public.hotel_settings hs on hs.hotel_id = h.id
  group by h.id, rt.id, hs.hotel_id
$$;

create or replace function public.find_booking(p_reference text, p_email text default null) returns jsonb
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
      and (b.confirmed_at is not null or app.is_request(b))
      and ((p_email is not null and lower(b.guest_email) = lower(trim(p_email)))
           or (v_uid is not null and b.user_id = v_uid)
           or app.manages_hotel(b.hotel_id))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.booking_json(v_ref);
end;
$$;

create or replace function public.my_bookings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(app.booking_json(g.reference) order by g.check_in desc, g.reference), '[]'::jsonb)
  from (
    select distinct on (coalesce(b.hold_group, b.id)) b.reference, b.check_in
    from public.bookings b
    where b.user_id = (select auth.uid()) and (b.confirmed_at is not null or app.is_request(b))
    order by coalesce(b.hold_group, b.id), b.reference
  ) g
$$;

create or replace function public.my_emails() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'kind', e.kind, 'status', e.status, 'booking_reference', e.booking_reference,
      'to_email', e.to_email, 'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name),
      'amount', e.payload -> 'amount', 'currency', e.payload ->> 'currency',
      'created_at', e.created_at, 'sent_at', e.sent_at)
    order by e.created_at desc), '[]'::jsonb)
  from public.email_outbox e
  join public.hotels h on h.id = e.hotel_id
  where (select auth.uid()) is not null
    and e.kind <> 'booking_to_confirm' -- sent to the hotel's staff, not to the guest
    and exists (select 1 from public.bookings b where b.reference = e.booking_reference and b.user_id = (select auth.uid()))
$$;

-- Request emails carry the manage link too.
create or replace function public.issue_booking_link(p_reference text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_out date;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  select max(x.check_out) into v_out from public.bookings b
  join public.bookings x on x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and (x.confirmed_at is not null or app.is_request(x)))
  where b.reference = v_ref and (b.confirmed_at is not null or app.is_request(b));
  if v_out is null then
    raise exception 'No booking %', v_ref using errcode = 'P0002';
  end if;
  insert into public.booking_links (booking_reference, token_hash, expires_at)
  values (v_ref, app.link_hash(v_token), greatest(v_out + 30, now() + interval '7 days'));
  return v_token;
end;
$$;

-- Released requests stay in the desk's Cancelled list.
create or replace function app.desk_bookings() returns table (
  id uuid, reference text, hotel_id uuid, hotel_name text, room_id uuid, room_name text,
  guest_id text, guest_name text, guest_email text,
  check_in date, check_out date, status text, total numeric, currency text, created_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  with mine as materialized (select h.id, h.name from public.hotels h where app.manages_hotel(h.id))
  select b.id, b.reference, b.hotel_id, h.name, b.room_id, t.name || ' · ' || r.room_number,
         coalesce(u.id::text, 'contact:' || lower(b.guest_email), 'hold:' || b.id),
         coalesce(u.full_name, b.guest_name, ''), coalesce(u.email, b.guest_email, ''),
         b.check_in, b.check_out,
         case b.status_id when 1 then 'pending' when 3 then 'checked_out' when 4 then 'cancelled'
           else case when b.checked_in_at is null then 'confirmed' else 'checked_in' end end,
         b.total, b.currency, b.created_at
  from public.bookings b
  join public.rooms r on r.id = b.room_id
  join public.room_types t on t.id = r.room_type_id
  join mine h on h.id = b.hotel_id
  left join public.users u on u.id = b.user_id
  where b.status_id in (1, 2, 3, 4)
    and (b.hold_group is null or b.status_id = 1 or b.confirmed_at is not null or app.is_request(b))
    and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())
$$;

-- A "To confirm" list, so the desk finds who to call.
create or replace function public.admin_bookings_page(
  p_filter text default 'all', p_search text default '', p_hotel uuid default null, p_room uuid default null,
  p_from date default null, p_to date default null, p_today date default current_date,
  p_page int default 1, p_page_size int default 20
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_search text := lower(trim(coalesce(p_search, '')));
  v_size int := least(greatest(p_page_size, 1), 100);
  v_asc boolean := p_filter in ('upcoming', 'scheduled', 'to_confirm');
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the bookings list' using errcode = '42501';
  end if;
  if p_filter not in ('upcoming', 'in_house', 'past', 'cancelled', 'all', 'scheduled', 'to_confirm') then
    raise exception 'Unknown bookings filter: %', p_filter using errcode = '22023';
  end if;
  return (
    with desk as materialized (select * from app.desk_bookings()),
    hits as materialized (
      select d.*,
             d.status in ('pending', 'confirmed') and d.check_out >= p_today as upcoming,
             d.status <> 'cancelled' and d.check_out >= p_today as scheduled,
             -- waiting for the desk; a guest still at checkout (a hold) is pending too, but has nothing to confirm yet
             d.status = 'pending' and d.check_out >= p_today
               and exists (select 1 from public.bookings b where b.id = d.id and b.hold_expires_at is null) as to_confirm
      from desk d
      where (p_hotel is null or d.hotel_id = p_hotel)
        and (p_room is null or d.room_id = p_room)
        and (p_from is null or d.check_out > p_from)
        and (p_to is null or d.check_in <= p_to)
        -- position(), not LIKE: a % or _ in the search is just a character.
        and (v_search = '' or position(v_search in lower(d.reference)) > 0 or position(v_search in lower(d.guest_name)) > 0
             or position(v_search in lower(d.guest_email)) > 0 or position(v_search in lower(d.room_name)) > 0)
    ),
    shown as materialized (
      select x.*, row_number() over (
               order by case when v_asc then x.check_in end, case when not v_asc then x.check_in end desc, x.created_at desc, x.id) as n
      from hits x
      where case p_filter when 'upcoming' then x.upcoming when 'scheduled' then x.scheduled when 'to_confirm' then x.to_confirm when 'in_house' then x.status = 'checked_in'
              when 'past' then x.status = 'checked_out' when 'cancelled' then x.status = 'cancelled' else true end
    ),
    -- A page past the end (the list got shorter) becomes the last page.
    pg as (select count(*)::int as total, least(greatest(p_page, 1), greatest(ceil(count(*) / v_size::numeric)::int, 1)) as page from shown)
    select jsonb_build_object(
      'total', pg.total, 'page', pg.page, 'page_size', v_size,
      'ids', coalesce((select jsonb_agg(s.id order by s.n) from shown s where s.n > (pg.page - 1) * v_size and s.n <= pg.page * v_size), '[]'),
      'counts', (select jsonb_build_object(
        'all', count(*), 'upcoming', count(*) filter (where x.upcoming), 'in_house', count(*) filter (where x.status = 'checked_in'),
        'to_confirm', count(*) filter (where x.to_confirm), 'past', count(*) filter (where x.status = 'checked_out'), 'cancelled', count(*) filter (where x.status = 'cancelled')) from hits x),
      'booked', coalesce((select jsonb_agg(jsonb_build_object('currency', m.currency, 'amount', m.amount) order by m.currency)
                          from (select x.currency, sum(x.total) as amount from hits x where x.upcoming or x.status = 'checked_in' group by x.currency) m), '[]'),
      'hotels', coalesce((select jsonb_agg(jsonb_build_object('id', o.hotel_id, 'name', o.hotel_name) order by o.hotel_name)
                          from (select distinct d.hotel_id, d.hotel_name from desk d) o), '[]'))
    from pg
  );
end;
$$;

-- ---------------------------------------------------------------------------
-- Confirming, cancelling and releasing
-- ---------------------------------------------------------------------------
create or replace function app.confirm_pending_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- waiting, or released and now reopened as confirmed
  if new.status_id = 2 and new.confirmed_at is null and old.hold_expires_at is null
     and (old.status_id = 1 or (old.status_id = 4 and app.is_request(old))) then
    new.confirmed_at := now();
    -- The hotel confirms a bank transfer once the money is in its account.
    if new.payment_method = 'bank_transfer' then
      new.payment_status := 'paid';
    end if;
  end if;
  return new;
end;
$$;

create or replace function app.stamp_cancellation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status_id = 4 and (old.status_id = 2 or app.awaiting_hotel(old)) then
    new.cancelled_at := now();
    new.cancelled_by := coalesce(new.cancelled_by, 'staff');
    -- The desk refunds in full; cancel_booking sets the guest's percentage itself.
    if new.payment_method = 'online' and new.payment_status = 'paid' then
      new.refund_percent := coalesce(new.refund_percent, 100);
    end if;
  elsif old.status_id = 4 and new.status_id <> 4 and old.cancelled_at is not null then
    if exists (select 1 from public.refunds where booking_id = new.id) then
      raise exception 'Booking % was refunded when it was cancelled, so it can''t be reopened: make a new booking', new.reference
        using errcode = 'RVB03';
    end if;
    new.cancelled_at := null;
    new.cancelled_by := null;
    new.refund_percent := null;
    -- A released request put back to pending waits again: it gets a new deadline, or the next sweep would release it.
    if new.status_id = 1 and new.confirm_by is not null and new.confirmed_at is null then
      new.confirm_by := app.confirm_deadline(new.check_in);
    end if;
  end if;
  return new;
end;
$$;

create or replace function app.after_cancellation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a public.payment_attempts;
  v_amount numeric;
  v_left numeric;
begin
  if not (new.status_id = 4 and (old.status_id = 2 or app.awaiting_hotel(old))) then return null; end if;

  if new.payment_method = 'online' and new.payment_status = 'paid' and coalesce(new.refund_percent, 0) > 0 then
    select * into a from public.payment_attempts
    where hold_group = new.hold_group and status = 'success' and not needs_refund
    order by paid_at limit 1;
    if a.id is not null then
      select a.amount - coalesce(sum(r.amount), 0) into v_left
      from public.refunds r where r.attempt_id = a.id and r.status <> 'failed';
      v_amount := least(round(new.total * new.refund_percent / 100.0, 2), v_left);
      if v_amount > 0 then
        insert into public.refunds (reference, attempt_id, booking_id, hotel_id, booking_reference, guest_email,
          amount, currency, provider, requested_by, reason)
        values (app.new_refund_reference(), a.id, new.id, new.hotel_id, new.reference, a.guest_email,
          v_amount, a.currency, a.provider, new.cancelled_by,
          format('Cancelled by %s: %s%% of %s', case when new.cancelled_by = 'guest' then 'the guest' else 'the hotel' end,
            new.refund_percent, new.reference))
        on conflict do nothing;
      end if;
    end if;
  end if;

  -- One email per cancellation: rooms cancelled together share the same moment.
  perform app.queue_email('booking_cancelled',
    'booking_cancelled:' || coalesce(new.hold_group::text, new.id::text) || ':' || extract(epoch from new.cancelled_at)::text,
    new.hotel_id, new.reference, new.guest_email,
    jsonb_build_object('cancelled_by', new.cancelled_by, 'unconfirmed', new.confirmed_at is null and app.is_request(new)));
  return null;
end;
$$;

create or replace function app.guest_cancel(v_ref text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.bookings;
  v_pct smallint;
  v_live int;
  v_started int;
begin
  select * into b from public.bookings x
  where x.reference = v_ref and (x.confirmed_at is not null or app.is_request(x));
  if b.id is null then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;

  -- Lock the group, so two cancels (or a cancel and the desk) don't interleave.
  perform 1 from public.bookings x
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group
         and (x.confirmed_at is not null or app.awaiting_hotel(x))))
  for update;
  select count(*) filter (where x.status_id = 2 or app.awaiting_hotel(x)), count(*) filter (where x.status_id = 3 or x.checked_in_at is not null)
    into v_live, v_started
  from public.bookings x
  where x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group
        and (x.confirmed_at is not null or app.awaiting_hotel(x)));

  if v_started > 0 then
    raise exception 'Booking % has already started (checked in), so it can''t be cancelled online: contact the hotel', v_ref
      using errcode = 'RVB01';
  end if;
  if v_live = 0 then
    return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', true);
  end if;

  v_pct := app.refund_percent_now(b.hotel_id, b.check_in);
  if v_pct is null then
    raise exception 'Check-in time for % has passed, so it can''t be cancelled online: contact the hotel', v_ref
      using errcode = 'RVB02';
  end if;

  update public.bookings x set status_id = 4, cancelled_by = 'guest',
    refund_percent = case when x.payment_method = 'online' and x.payment_status = 'paid' then v_pct end
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group))
    and (x.status_id = 2 and x.confirmed_at is not null or app.awaiting_hotel(x));

  return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', false, 'refund_percent', v_pct);
end;
$$;

create or replace function public.cancel_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.bookings x
    where x.reference = v_ref and (x.confirmed_at is not null or app.is_request(x))
      and ((p_email is not null and lower(x.guest_email) = lower(trim(p_email))) or (v_uid is not null and x.user_id = v_uid))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.guest_cancel(v_ref);
end;
$$;

create or replace function app.notify_booking_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_hotel text;
  v_group text := coalesce(new.hold_group::text, new.id::text);
  v_rooms int;
  v_key text;
  v_by text;
  v_stay text;
  v_now text := extract(epoch from now())::text;
begin
  select name into v_hotel from public.hotels where id = new.hotel_id;
  select count(*) into v_rooms from public.bookings
  where (new.hold_group is not null and hold_group = new.hold_group) or id = new.id;
  v_stay := app.stay_label(new.check_in, new.check_out);

  if new.confirmed_at is not null and old.confirmed_at is null and new.status_id = 2 then
    v_key := 'booking_confirmed:' || v_group;
    perform app.notify(new.user_id, 'guest', 'booking_confirmed', new.hotel_id, new.reference, 'Booking confirmed',
      format('%s, %s (%s).%s', v_hotel, v_stay, new.reference,
        case when new.payment_method = 'bank_transfer' and new.payment_status = 'paid' then ' Your transfer was received: your receipt is in your email.'
          when old.confirm_by is not null then ' You pay at the hotel.' else '' end),
      '/booking/' || new.reference, 'db:bookings.confirmed', v_key,
      -- the checkout page already shows the confirmation; a request is confirmed later by the hotel, so tell the guest
      case when app.is_request(new) then '{}'::jsonb else '{"suppress_toast": true}'::jsonb end);
    perform app.notify_staff('booking_confirmed', new.hotel_id, new.reference, case when app.is_request(new) then 'Booking confirmed' else 'New booking' end,
      format('%s booked %s room%s at %s, %s (%s, %s).', new.guest_name, v_rooms, case when v_rooms = 1 then '' else 's' end, v_hotel,
        v_stay, new.reference,
        case new.payment_method when 'online' then 'paid online' when 'bank_transfer' then 'bank transfer' else 'pay at the hotel' end),
      '/dashboard/bookings', 'db:bookings.confirmed', v_key);

  elsif new.status_id = 4 and (old.status_id = 2 or app.awaiting_hotel(old)) then
    v_key := 'booking_cancelled:' || v_group || ':' || extract(epoch from coalesce(new.cancelled_at, now()))::text;
    v_by := case when new.cancelled_by = 'guest' then 'the guest' else 'the hotel' end;
    if new.cancelled_by = 'system' then
      -- Nobody confirmed the request in time (release_unconfirmed_bookings).
      perform app.notify(new.user_id, 'guest', 'booking_cancelled', new.hotel_id, new.reference, 'Booking not confirmed',
        format('%s, %s (%s) wasn''t confirmed in time, so the room was released. Nothing was charged.', v_hotel, v_stay, new.reference),
        '/booking/' || new.reference, 'job:requests.released', v_key);
      perform app.notify_staff('booking_cancelled', new.hotel_id, new.reference, 'Room released',
        format('%s (%s) at %s, %s, wasn''t confirmed in time: the room is back on sale.', new.reference, new.guest_name, v_hotel, v_stay),
        '/dashboard/bookings', 'job:requests.released', v_key);
      return null;
    end if;
    perform app.notify(new.user_id, 'guest', 'booking_cancelled', new.hotel_id, new.reference, 'Booking cancelled',
      format('%s, %s (%s) was cancelled by %s.%s', v_hotel, v_stay, new.reference,
        case when new.cancelled_by = 'guest' then 'you' else 'the hotel' end,
        case when new.payment_method = 'online' and new.payment_status = 'paid' and coalesce(new.refund_percent, 0) > 0
          then format(' A %s%% refund is on its way.', new.refund_percent) else '' end),
      '/booking/' || new.reference, 'db:bookings.cancelled', v_key);
    perform app.notify_staff('booking_cancelled', new.hotel_id, new.reference, 'Booking cancelled',
      format('%s (%s) at %s, %s, cancelled by %s.', new.reference, new.guest_name, v_hotel, v_stay, v_by),
      '/dashboard/bookings', 'db:bookings.cancelled', v_key);

  elsif new.status_id = 3 and old.status_id is distinct from 3 then
    -- The stay is over: thank the guest and ask for a review of the room.
    perform app.notify(new.user_id, 'guest', 'stay_completed', new.hotel_id, new.reference, 'Thanks for staying',
      format('Your stay at %s, %s (%s), is complete. How was your room? Leave a review.', v_hotel, v_stay, new.reference),
      '/account/bookings?tab=past', 'db:bookings.completed', 'stay_completed:' || v_group);

  elsif old.status_id is distinct from new.status_id
     or (new.status_id = 2 and (old.checked_in_at is null) <> (new.checked_in_at is null)) then
    -- Any other desk move (checked in, back to pending, reopened): the guest sees the new status.
    -- One notification for rooms booked together: the key is the same for every row of one update.
    if not (old.status_id = 1 and old.hold_expires_at is not null) then
      perform app.notify(new.user_id, 'guest', 'booking_updated', new.hotel_id, new.reference,
        case when new.status_id = 2 and new.checked_in_at is not null then 'You''re checked in'
             else 'Booking ' || app.booking_status_label(new.status_id, new.checked_in_at) end,
        format('%s, %s (%s) is now %s.', v_hotel, v_stay, new.reference, app.booking_status_label(new.status_id, new.checked_in_at)),
        '/booking/' || new.reference, 'db:bookings.updated',
        'booking_updated:' || v_group || ':' || new.status_id || ':' || (new.checked_in_at is not null)::text || ':' || v_now);
    end if;
  end if;
  return null;
end;
$$;

-- The history starts when the guest asks, and shows a release.
create or replace function app.log_booking_status() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_from text;
  v_to text := app.desk_status(new.status_id, new.checked_in_at);
  v_uid uuid := (select auth.uid());
begin
  if new.hold_group is not null and new.confirmed_at is null and new.confirm_by is null then return null; end if;
  if tg_op = 'UPDATE' and (old.confirmed_at is not null or old.hold_group is null or old.confirm_by is not null) then
    v_from := app.desk_status(old.status_id, old.checked_in_at);
  end if;
  if v_from is not distinct from v_to then return null; end if;
  insert into public.booking_status_logs (booking_id, hotel_id, booking_reference, from_status, to_status, actor_id, actor_kind)
  values (new.id, new.hotel_id, new.reference, v_from, v_to, v_uid,
    case when v_uid is null then 'system' when app.is_admin() then 'staff' else 'guest' end);
  return null;
end;
$$;

drop function app.awaiting_transfer(public.bookings);

-- One call settles every room booked together. The other rooms are no longer waiting when this runs for them, so it stops.
create function app.follow_request_group() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status_id = 1 and new.status_id in (2, 4) and new.hold_group is not null
     and old.confirm_by is not null and old.confirmed_at is null then
    update public.bookings b set status_id = new.status_id, cancelled_by = new.cancelled_by
    where b.hold_group = new.hold_group and b.id <> new.id
      and b.status_id = 1 and b.confirm_by is not null and b.confirmed_at is null;
  end if;
  return null;
end;
$$;
revoke all on function app.follow_request_group() from public, anon, authenticated;
create trigger follow_request_group after update of status_id on public.bookings
  for each row execute function app.follow_request_group();

-- Requests past their deadline give their rooms back; the triggers above tell the guest and the hotel. Safe to run any
-- number of times; returns how many rooms it released. A booking the desk confirmed once is never touched.
create function public.release_unconfirmed_bookings(p_limit int default 100) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_n int;
begin
  update public.bookings b set status_id = 4, cancelled_by = 'system'
  where b.hold_group in (
    select x.hold_group from public.bookings x
    where x.status_id = 1 and x.confirm_by <= now() and x.confirmed_at is null and x.hold_expires_at is null
    order by x.confirm_by limit greatest(1, least(p_limit, 500)))
    and b.status_id = 1 and b.confirm_by <= now() and b.confirmed_at is null and b.hold_expires_at is null;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.release_unconfirmed_bookings(int) from public, anon, authenticated;
grant execute on function public.release_unconfirmed_bookings(int) to service_role;
