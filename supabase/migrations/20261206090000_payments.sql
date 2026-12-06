-- RV-10 (part a) · Hotel currency, payment options and online payment (Paystack).
--
--   hotels.currency            every price at a hotel (rates, fees, extras, bookings) is in its own
--                              ISO currency. Only the main admin changes it, and only while the hotel
--                              has no live hold or confirmed booking (prices already quoted stay true).
--   hotel_settings             accept_pay_at_hotel / accept_online_payment; at least one stays on, and
--                              a hotel whose currency Paystack can't charge must keep pay at the hotel.
--   payment_attempts           one row per Paystack checkout, created BEFORE the popup opens. Its
--                              reference is the idempotency key; amount and currency come only from
--                              the hold's server-side totals. One open attempt per hold.
--   payment_transactions       append-only ledger, written by a trigger when an attempt succeeds.
--   start_payment              the hold's owner saves guest details + extras and gets a reference.
--   confirm_paid_hold          service role only, after the Edge Function verified the payment with
--                              Paystack (verify call or signed webhook). Idempotent. A hold that
--                              expired during payment is re-taken if its rooms are still free;
--                              otherwise the payment is kept and flagged for a full refund.
--
-- SQLSTATEs: RVP01 payment option not offered, RVP02 nothing to pay, RVC01 currency locked.

-- ---------------------------------------------------------------------------
-- Money columns: wide enough for currencies with large unit values (₦, KSh, …).
-- ---------------------------------------------------------------------------
drop view public.hotels_full;

alter table public.room_types alter column base_price type numeric(14, 2);
alter table public.services alter column price type numeric(14, 2);
alter table public.hotel_settings
  alter column infant_fee type numeric(14, 2),
  alter column child_fee type numeric(14, 2),
  alter column teen_fee type numeric(14, 2);
alter table public.bookings
  alter column total type numeric(14, 2),
  alter column nightly_rate type numeric(14, 2),
  alter column room_total type numeric(14, 2),
  alter column child_fees type numeric(14, 2),
  alter column services_total type numeric(14, 2),
  alter column tax_total type numeric(14, 2);
alter table public.booking_services
  alter column unit_price type numeric(14, 2),
  alter column total type numeric(14, 2);

-- ---------------------------------------------------------------------------
-- Hotel currency
-- ---------------------------------------------------------------------------
alter table public.hotels
  add column currency text not null default 'USD' constraint hotels_currency check (currency ~ '^[A-Z]{3}$');
comment on column public.hotels.currency is 'ISO 4217 code. Rates, fees, extras and bookings at this hotel are in it.';

-- Currencies Paystack can charge (cards). Other hotels offer pay at the hotel only.
create function app.paystack_currency(p_currency text) returns boolean
language sql immutable set search_path = '' as $$
  select p_currency in ('NGN', 'GHS', 'ZAR', 'KES', 'USD')
$$;

-- The listing view expands h.*, so it is rebuilt to include the currency.
create view public.hotels_full with (security_invoker = true) as
select
  h.*,
  r.rating,
  coalesce(r.review_count, 0) as review_count,
  p.min_price,
  p.max_price,
  coalesce(p.room_type_count, 0) as room_type_count
from public.hotels h
left join lateral (
  select round(avg(rv.rating)::numeric, 1) as rating, count(*)::int as review_count
  from public.reviews rv
  where rv.hotel_id = h.id
) r on true
left join lateral (
  select min(rt.base_price) as min_price, max(rt.base_price) as max_price, count(*)::int as room_type_count
  from public.room_types rt
  where rt.hotel_id = h.id and rt.is_active
) p on true;

revoke all on public.hotels_full from anon, authenticated;
grant select on public.hotels_full to anon, authenticated;
grant all on public.hotels_full to service_role;

-- A booking is always in its hotel's currency, whatever the caller sends.
create function app.set_booking_currency() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.hotel_id is distinct from old.hotel_id then
    select h.currency into new.currency from public.hotels h where h.id = new.hotel_id;
  else
    new.currency := old.currency;
  end if;
  return new;
end;
$$;
create trigger set_booking_currency before insert or update on public.bookings
  for each row execute function app.set_booking_currency();

-- Only the main admin activates, features or re-prices a hotel. The currency is also locked while
-- any live hold or confirmed booking exists: those were quoted in the old currency.
-- (auth.uid() is null for the service role, migrations and seed; the booking lock still applies.)
create or replace function app.protect_hotel_flags() returns trigger
  language plpgsql security definer set search_path = '' as $$
begin
  if (new.is_active is distinct from old.is_active or new.is_featured is distinct from old.is_featured)
     and (select auth.uid()) is not null and not app.is_main_admin() then
    raise exception 'Only the main admin can activate, deactivate or feature a hotel' using errcode = '42501';
  end if;
  if new.currency is distinct from old.currency then
    if (select auth.uid()) is not null and not app.is_main_admin() then
      raise exception 'Only the main admin can change a hotel''s currency' using errcode = '42501';
    end if;
    if exists (select 1 from public.bookings b where b.hotel_id = new.id
               and (b.status_id = 2 or (b.status_id = 1 and (b.hold_expires_at is null or b.hold_expires_at > now())))) then
      raise exception '% has live holds or confirmed bookings priced in %: its currency can change once none are left',
        new.name, old.currency using errcode = 'RVC01';
    end if;
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------
-- Payment options per hotel
-- ---------------------------------------------------------------------------
alter table public.hotel_settings
  add column accept_pay_at_hotel boolean not null default true,
  add column accept_online_payment boolean not null default true,
  add constraint hotel_settings_payment_option check (accept_pay_at_hotel or accept_online_payment);

-- Can guests pay this hotel online right now? (setting on, and a currency Paystack charges)
create function app.online_payment_ok(p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select hs.accept_online_payment and app.paystack_currency(h.currency)
                   from public.hotels h join public.hotel_settings hs on hs.hotel_id = h.id
                   where h.id = p_hotel), false)
$$;

-- A hotel always keeps a way to book: online payment can't be its only option in a currency
-- Paystack doesn't charge.
create function app.check_payment_options() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_row jsonb := to_jsonb(new);
  v_hotel uuid := coalesce(v_row ->> 'hotel_id', v_row ->> 'id')::uuid;
  v_currency text;
  v_pay_at_hotel boolean;
begin
  select h.currency, hs.accept_pay_at_hotel into v_currency, v_pay_at_hotel
  from public.hotels h join public.hotel_settings hs on hs.hotel_id = h.id where h.id = v_hotel;
  -- the row being changed wins over what is stored
  v_currency := coalesce(v_row ->> 'currency', v_currency);
  v_pay_at_hotel := coalesce((v_row ->> 'accept_pay_at_hotel')::boolean, v_pay_at_hotel);
  if v_currency is not null and v_pay_at_hotel is false and not app.paystack_currency(v_currency) then
    raise exception 'Online payment isn''t available in % (Paystack charges NGN, GHS, ZAR, KES and USD): keep pay at the hotel on',
      v_currency using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger check_payment_options before update of accept_pay_at_hotel on public.hotel_settings
  for each row execute function app.check_payment_options();
create trigger check_payment_options before update of currency on public.hotels
  for each row execute function app.check_payment_options();

-- ---------------------------------------------------------------------------
-- Payment attempts and the ledger
-- ---------------------------------------------------------------------------
create table public.payment_attempts (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique check (reference ~ '^RVP-[0-9A-F]{20}$'),
  hold_group uuid not null,
  hotel_id uuid not null references public.hotels (id),
  -- who may see it: the browser and/or account that owns the hold
  client_id text,
  user_id uuid references public.users (id) on delete set null,
  booking_reference text not null,
  guest_email text not null,
  amount numeric(14, 2) not null check (amount > 0),
  -- what Paystack charges: amount in the currency's subunit (kobo, pesewas, cents)
  amount_subunit bigint not null check (amount_subunit > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider text not null default 'paystack' check (provider in ('paystack', 'simulated')),
  status text not null default 'initialized' check (status in ('initialized', 'success', 'failed', 'abandoned')),
  access_code text,
  provider_reference text,
  failure_reason text check (failure_reason is null or length(failure_reason) <= 300),
  -- paid, but the rooms were gone (or the amount was wrong): the guest is owed a full refund (Stage 10b)
  needs_refund boolean not null default false,
  paid_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'success' or paid_at is not null)
);
create unique index payment_attempts_one_open on public.payment_attempts (hold_group) where status = 'initialized';
create index payment_attempts_hold_idx on public.payment_attempts (hold_group);
create index payment_attempts_hotel_idx on public.payment_attempts (hotel_id, created_at desc);
create trigger set_updated_at before update on public.payment_attempts
  for each row execute function app.set_updated_at();

alter table public.payment_attempts enable row level security;
create policy "staff read their hotels' payment attempts" on public.payment_attempts
  for select to authenticated using (app.manages_hotel(hotel_id));
-- Guests reach their own attempts only through start_payment / get_payment; writes are the
-- Edge Function's (service role) after it has verified the payment with Paystack.

revoke all on public.payment_attempts from anon, authenticated;
grant select on public.payment_attempts to authenticated;
grant all on public.payment_attempts to service_role;

create table public.payment_transactions (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references public.hotels (id),
  attempt_id uuid not null references public.payment_attempts (id),
  booking_reference text not null,
  kind text not null check (kind in ('payment', 'refund')),
  -- payments are positive, refunds negative: sum(amount) is what the hotel holds for the booking
  amount numeric(14, 2) not null check ((kind = 'payment' and amount > 0) or (kind = 'refund' and amount < 0)),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider text not null check (provider in ('paystack', 'simulated')),
  provider_reference text,
  created_at timestamptz not null default now()
);
create unique index payment_transactions_one_payment on public.payment_transactions (attempt_id) where kind = 'payment';
create index payment_transactions_hotel_idx on public.payment_transactions (hotel_id, created_at desc);
create index payment_transactions_booking_idx on public.payment_transactions (booking_reference);

-- Append-only: corrections are new rows (a refund), never edits.
create function app.ledger_is_append_only() returns trigger
language plpgsql set search_path = '' as $$
begin
  raise exception 'The payment ledger is append-only: record a refund instead' using errcode = '42501';
end;
$$;
create trigger ledger_is_append_only before update or delete on public.payment_transactions
  for each row execute function app.ledger_is_append_only();

alter table public.payment_transactions enable row level security;
create policy "staff read their hotels' ledger" on public.payment_transactions
  for select to authenticated using (app.manages_hotel(hotel_id));

revoke all on public.payment_transactions from anon, authenticated;
grant select on public.payment_transactions to authenticated;
grant all on public.payment_transactions to service_role;

-- A successful attempt writes exactly one payment row.
create function app.record_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'success' and old.status is distinct from 'success' then
    insert into public.payment_transactions (hotel_id, attempt_id, booking_reference, kind, amount, currency, provider, provider_reference)
    values (new.hotel_id, new.id, new.booking_reference, 'payment', new.amount, new.currency, new.provider, new.provider_reference)
    on conflict do nothing;
  end if;
  return null;
end;
$$;
create trigger record_payment after update of status on public.payment_attempts
  for each row execute function app.record_payment();

-- ---------------------------------------------------------------------------
-- Quotes and holds carry the hotel's currency and how its guests can pay
-- ---------------------------------------------------------------------------
-- Quotes are in the hotel's currency.
create or replace function public.quote_stay(
  p_room_type uuid, p_check_in date, p_check_out date,
  p_rooms int default 1, p_adults int default 2, p_child_ages int[] default '{}',
  p_services jsonb default '[]'
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  rt record;
  st public.hotel_settings;
  v_nights int;
  v_children int := coalesce(cardinality(p_child_ages), 0);
  v_guests int;
  v_lines jsonb := '[]';
  v_services numeric := 0;
  p record;
  ln record;
begin
  if p_check_in is null or p_check_out is null then
    raise exception 'Choose both a check-in and a check-out date' using errcode = '22023';
  end if;
  if p_check_out <= p_check_in then raise exception 'Check-out must be after check-in' using errcode = '22023'; end if;
  if p_check_in < current_date then raise exception 'Check-in can''t be in the past' using errcode = '22023'; end if;
  v_nights := p_check_out - p_check_in;
  if v_nights > 30 then raise exception 'Stays can be at most 30 nights' using errcode = '22023'; end if;
  if p_rooms is null or p_rooms not between 1 and 9 then raise exception 'Rooms must be from 1 to 9' using errcode = '22023'; end if;
  if p_adults is null or p_adults < p_rooms then
    raise exception 'Each room needs at least one adult (% rooms, % adults)', p_rooms, coalesce(p_adults, 0) using errcode = '22023';
  end if;
  if p_adults > 36 or v_children > 36 then raise exception 'That party is too large to quote online' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_child_ages) a where a is null or a not between 0 and 17) then
    raise exception 'Child ages must be from 0 to 17' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_services, '[]')) <> 'array' then
    raise exception 'Services must be a list' using errcode = '22023';
  end if;

  select t.id, t.name, t.hotel_id, t.base_price, h.currency into rt
  from public.room_types t join public.hotels h on h.id = t.hotel_id
  where t.id = p_room_type and t.is_active
    and (app.hotel_is_public(t.hotel_id) or app.manages_hotel(t.hotel_id));
  if not found then raise exception 'Room type not found' using errcode = 'P0002'; end if;
  select * into st from public.hotel_settings s where s.hotel_id = rt.hotel_id;

  v_guests := p_adults + v_children;
  for p in select * from jsonb_to_recordset(coalesce(p_services, '[]')) as x(service_id uuid, quantity int) loop
    if p.service_id is null then raise exception 'Each service needs a serviceId' using errcode = '22023'; end if;
    if coalesce(p.quantity, 1) not between 1 and 20 then
      raise exception 'Service quantity must be from 1 to 20' using errcode = '22023';
    end if;
    select s.id, s.name, s.price, s.pricing into ln
    from public.services s where s.id = p.service_id and s.hotel_id = rt.hotel_id and s.is_active;
    if not found then raise exception 'That extra isn''t offered by this hotel' using errcode = '22023'; end if;
    if v_lines @> jsonb_build_array(jsonb_build_object('service_id', ln.id)) then
      raise exception 'Each extra can be added once (change its quantity instead)' using errcode = '22023';
    end if;
    v_lines := v_lines || jsonb_build_object(
      'service_id', ln.id, 'name', ln.name, 'pricing', ln.pricing, 'unit_price', ln.price,
      'quantity', coalesce(p.quantity, 1),
      'total', app.service_line_total(ln.price, ln.pricing, coalesce(p.quantity, 1), v_nights, v_guests));
    v_services := v_services + app.service_line_total(ln.price, ln.pricing, coalesce(p.quantity, 1), v_nights, v_guests);
  end loop;

  return (
    select jsonb_build_object(
      'room_type_id', rt.id, 'hotel_id', rt.hotel_id, 'currency', rt.currency,
      'nightly_rate', rt.base_price, 'nights', v_nights, 'rooms', p_rooms,
      'adults', p_adults, 'children', v_children, 'child_ages', to_jsonb(coalesce(p_child_ages, '{}')),
      'room_total', pp.room_total,
      'child_bands', jsonb_build_array(
        jsonb_build_object('band', 'infant', 'max_age', st.infant_max_age, 'count', pp.infants, 'fee_per_night', st.infant_fee,
                           'total', round(pp.infants * st.infant_fee * v_nights, 2)),
        jsonb_build_object('band', 'child', 'max_age', st.child_max_age, 'count', pp.kids, 'fee_per_night', st.child_fee,
                           'total', round(pp.kids * st.child_fee * v_nights, 2)),
        jsonb_build_object('band', 'teen', 'max_age', 17, 'count', pp.teens, 'fee_per_night', st.teen_fee,
                           'total', round(pp.teens * st.teen_fee * v_nights, 2))),
      'child_fees', pp.child_fees,
      'services', v_lines, 'services_total', pp.services_total,
      'subtotal', pp.subtotal, 'tax_rate', st.tax_rate, 'tax_label', st.tax_label, 'tax_total', pp.tax_total,
      'total', pp.total)
    from app.price_parts(rt.base_price, v_nights, p_rooms, v_children, p_child_ages::smallint[],
      st.infant_max_age, st.child_max_age, st.infant_fee, st.child_fee, st.teen_fee, v_services, st.tax_rate) pp
  );
end;
$$;

create or replace function app.hold_json(p_group uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'hold_group', p_group,
    'status', case
      when bool_and(b.status_id = 1 and b.hold_expires_at > now()) then 'held'
      when bool_or(b.status_id = 7 or (b.status_id = 1 and b.hold_expires_at <= now())) then 'expired'
      when bool_and(b.status_id = 4) then 'released'
      else 'changed' end,
    'expires_at', min(b.hold_expires_at),
    'seconds_left', greatest(0, floor(extract(epoch from min(b.hold_expires_at) - now())))::int,
    'hold_minutes', app.hold_minutes(),
    'references', jsonb_agg(b.reference order by r.room_number),
    'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name, 'city', h.city, 'currency', h.currency),
    'room_type', jsonb_build_object('id', rt.id, 'name', rt.name, 'base_price', rt.base_price),
    'check_in', min(b.check_in), 'check_out', min(b.check_out),
    'rooms', count(*)::int, 'adults', sum(b.adults)::int, 'children', sum(b.children)::int,
    'child_ages', coalesce((select jsonb_agg(a) from public.bookings b2, unnest(b2.child_ages) a where b2.hold_group = p_group), '[]'),
    'room_total', sum(b.room_total), 'child_fees', sum(b.child_fees), 'services_total', sum(b.services_total),
    'tax_total', sum(b.tax_total), 'total', sum(b.total), 'currency', h.currency,
    'payment_options', jsonb_build_object(
      'pay_at_hotel', coalesce(hs.accept_pay_at_hotel, true),
      'online', app.online_payment_ok(h.id)))
  from public.bookings b
  join public.rooms r on r.id = b.room_id
  join public.room_types rt on rt.id = r.room_type_id
  join public.hotels h on h.id = b.hotel_id
  left join public.hotel_settings hs on hs.hotel_id = h.id
  where b.hold_group = p_group
  group by h.id, rt.id, hs.hotel_id
$$;

-- ---------------------------------------------------------------------------
-- Checkout, split so pay-at-hotel and pay-online share every check
-- ---------------------------------------------------------------------------

-- Lock the caller's hold group and say where it stands: 'held' (ready to check out) or
-- 'confirmed' (already done: a repeat). Anything else is an error naming the cause.
create function app.lock_checkout_hold(p_group uuid, p_client_id text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_rows int;
  v_live int;
  v_confirmed int;
  v_expired int;
  v_hotel public.hotels;
begin
  if p_client_id is null and (select auth.uid()) is null then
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

  if v_confirmed = v_rows then return 'confirmed'; end if;
  if v_live <> v_rows then
    if v_expired > 0 then
      raise exception 'This hold expired before checkout finished: choose your room and dates again' using errcode = 'RVH03';
    end if;
    raise exception 'This hold was released: choose your room and dates again' using errcode = 'RVH04';
  end if;

  select h.* into v_hotel from public.hotels h
  where h.id = (select hotel_id from public.bookings where hold_group = p_group limit 1);
  if not v_hotel.is_active then
    raise exception '% is not taking bookings right now', v_hotel.name using errcode = 'RVH01';
  end if;
  return 'held';
end;
$$;

-- Guest details, extras and requests onto a locked, live hold. Returns the first booking.
create function app.save_checkout_details(
  p_group uuid, p_guest_name text, p_guest_email text, p_guest_phone text,
  p_services jsonb, p_special_requests text
) returns public.bookings
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_first public.bookings;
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
  select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;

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
    guest_name = v_name, guest_email = v_email, guest_phone = v_phone,
    user_id = coalesce(b.user_id, v_user),
    special_requests = v_requests
  where b.hold_group = p_group;

  select * into v_first from public.bookings b where b.id = v_first.id;
  return v_first;
end;
$$;

-- Pay at the hotel: confirm now, unpaid. Same signature and answers as Stage 9.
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
begin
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

  v_first := app.save_checkout_details(p_group, p_guest_name, p_guest_email, p_guest_phone, p_services, p_special_requests);

  -- A payment the guest started and left is no longer the way this booking is paid.
  update public.payment_attempts set status = 'abandoned', failure_reason = 'Guest chose to pay at the hotel'
  where hold_group = p_group and status = 'initialized';

  update public.bookings b set
    status_id = 2,
    payment_method = 'pay_at_hotel', payment_status = 'unpaid',
    confirmed_at = now(),
    hold_expires_at = null, -- a confirmed booking never expires (even if the desk sets it back to pending)
    notes = concat_ws(' · ', nullif(b.notes, ''), 'Booked online, pay at the hotel')
  where b.hold_group = p_group;

  return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', false);
end;
$$;

-- ---------------------------------------------------------------------------
-- Online payment
-- ---------------------------------------------------------------------------

-- Pay now, step 1: save the guest's details and extras on their live hold, and get the payment to
-- open. The amount is the hold's own total, in the hotel's currency. Asking again with the same
-- total returns the same open attempt (so a retry never charges twice); a changed total (extras)
-- replaces it. The hold is not extended.
create function public.start_payment(
  p_group uuid,
  p_client_id text default null,
  p_guest_name text default null,
  p_guest_email text default null,
  p_guest_phone text default null,
  p_services jsonb default '[]',
  p_special_requests text default null,
  p_provider text default 'paystack'
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_first public.bookings;
  v_hotel public.hotels;
  v_amount numeric;
  v_open public.payment_attempts;
  v_new public.payment_attempts;
begin
  if p_provider is null or p_provider not in ('paystack', 'simulated') then
    raise exception 'Unknown payment provider' using errcode = '22023';
  end if;
  if app.lock_checkout_hold(p_group, p_client_id) = 'confirmed' then
    select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;
    return jsonb_build_object('already_confirmed', true, 'booking', app.booking_json(v_first.reference));
  end if;

  select h.* into v_hotel from public.hotels h
  where h.id = (select hotel_id from public.bookings where hold_group = p_group limit 1);
  if not app.online_payment_ok(v_hotel.id) then
    raise exception '%', case when not app.paystack_currency(v_hotel.currency)
      then format('%s can''t be paid online in %s: choose Pay at the hotel', v_hotel.name, v_hotel.currency)
      else format('%s isn''t taking online payment right now: choose Pay at the hotel', v_hotel.name) end
      using errcode = 'RVP01';
  end if;

  v_first := app.save_checkout_details(p_group, p_guest_name, p_guest_email, p_guest_phone, p_services, p_special_requests);
  select sum(b.total) into v_amount from public.bookings b where b.hold_group = p_group;
  if coalesce(v_amount, 0) <= 0 then
    raise exception 'There is nothing to pay for this hold' using errcode = 'RVP02';
  end if;

  select * into v_open from public.payment_attempts a where a.hold_group = p_group and a.status = 'initialized';
  if v_open.id is not null then
    if v_open.amount = v_amount and v_open.currency = v_hotel.currency
       and v_open.guest_email = v_first.guest_email and v_open.provider = p_provider then
      return jsonb_build_object('already_confirmed', false, 'reused', true,
        'reference', v_open.reference, 'amount', v_open.amount, 'amount_subunit', v_open.amount_subunit,
        'currency', v_open.currency, 'email', v_open.guest_email, 'access_code', v_open.access_code,
        'provider', v_open.provider, 'expires_at', v_first.hold_expires_at);
    end if;
    update public.payment_attempts set status = 'abandoned', failure_reason = 'Replaced: the total or contact email changed'
    where id = v_open.id;
  end if;

  insert into public.payment_attempts (reference, hold_group, hotel_id, client_id, user_id, booking_reference,
    guest_email, amount, amount_subunit, currency, provider)
  values ('RVP-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)), p_group, v_hotel.id,
    p_client_id, (select auth.uid() where exists (select 1 from public.users where id = (select auth.uid()))),
    v_first.reference, v_first.guest_email, v_amount, (v_amount * 100)::bigint, v_hotel.currency, p_provider)
  returning * into v_new;

  return jsonb_build_object('already_confirmed', false, 'reused', false,
    'reference', v_new.reference, 'amount', v_new.amount, 'amount_subunit', v_new.amount_subunit,
    'currency', v_new.currency, 'email', v_new.guest_email, 'access_code', null,
    'provider', v_new.provider, 'expires_at', v_first.hold_expires_at);
end;
$$;

-- The caller's own payment attempt (same browser or account as the hold): its state, and the
-- booking once it is confirmed. Someone else's reference is "not found".
create function public.get_payment(p_reference text, p_client_id text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare a public.payment_attempts;
begin
  select * into a from public.payment_attempts where reference = upper(trim(coalesce(p_reference, '')));
  if a.id is null or not app.owns_hold(a.client_id, a.user_id, p_client_id) then
    raise exception 'Payment not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('reference', a.reference, 'status', a.status, 'amount', a.amount,
    'currency', a.currency, 'hold_group', a.hold_group, 'booking_reference', a.booking_reference,
    'needs_refund', a.needs_refund, 'provider', a.provider, 'failure_reason', a.failure_reason);
end;
$$;

-- Service role: remember Paystack's access code, so a retry reopens the same checkout.
create function public.set_payment_access_code(p_reference text, p_access_code text) returns void
language sql volatile security definer set search_path = '' as $$
  update public.payment_attempts set access_code = p_access_code
  where reference = p_reference and status = 'initialized'
$$;

-- Service role: Paystack says the payment did not go through (declined, abandoned). Only an open
-- attempt changes; a success is never overwritten.
create function public.fail_payment(p_reference text, p_status text, p_reason text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare a public.payment_attempts;
begin
  if p_status not in ('failed', 'abandoned') then
    raise exception 'A failed payment is failed or abandoned' using errcode = '22023';
  end if;
  update public.payment_attempts set status = p_status, failure_reason = left(p_reason, 300)
  where reference = p_reference and status = 'initialized'
  returning * into a;
  if a.id is null then
    select * into a from public.payment_attempts where reference = p_reference;
    if a.id is null then raise exception 'Payment not found' using errcode = 'P0002'; end if;
  end if;
  return jsonb_build_object('reference', a.reference, 'status', a.status, 'failure_reason', a.failure_reason);
end;
$$;

-- Service role, after the Edge Function verified with Paystack that p_amount_subunit p_currency
-- was paid for p_reference. Safe to call twice (verify + webhook): the second call reports the
-- same booking. Returns {outcome: confirmed | already_confirmed | needs_refund, booking?, reason?}.
create function public.confirm_paid_hold(
  p_reference text, p_amount_subunit bigint, p_currency text, p_provider_reference text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  a public.payment_attempts;
  v_rows int;
  v_confirmed int;
  v_blocked int;
  v_reason text;
begin
  select * into a from public.payment_attempts where reference = p_reference for update;
  if a.id is null then raise exception 'Payment not found' using errcode = 'P0002'; end if;

  if a.status = 'success' then
    return jsonb_build_object('outcome', case when a.needs_refund then 'needs_refund' else 'already_confirmed' end,
      'reason', a.failure_reason,
      'booking', case when a.needs_refund then null else app.booking_json(a.booking_reference) end);
  end if;

  -- The money arrived, so the attempt is a success whatever happens to the rooms.
  if p_amount_subunit is distinct from a.amount_subunit or p_currency is distinct from a.currency then
    v_reason := format('Paid %s %s, expected %s %s', round(coalesce(p_amount_subunit, 0) / 100.0, 2),
      coalesce(p_currency, '?'), a.amount, a.currency);
  end if;

  perform app.expire_holds();
  select count(*) into v_rows from (
    select b.id from public.bookings b where b.hold_group = a.hold_group for update) x;
  select count(*) filter (where status_id = 2),
         count(*) filter (where not (status_id = 2 or (status_id = 1 and hold_expires_at > now()))
                            and not app.room_is_free(room_id, check_in, check_out))
    into v_confirmed, v_blocked
  from public.bookings where hold_group = a.hold_group;

  if v_reason is null and v_blocked > 0 then
    v_reason := 'The hold ended during payment and its rooms were booked by someone else';
  end if;

  if v_reason is null then
    begin
      update public.bookings b set
        status_id = 2,
        payment_method = 'online', payment_status = 'paid',
        confirmed_at = coalesce(b.confirmed_at, now()),
        hold_expires_at = null,
        notes = concat_ws(' · ', nullif(b.notes, ''), 'Paid online ' || a.reference)
      where b.hold_group = a.hold_group;
    exception when exclusion_violation or sqlstate 'RVH01' then
      v_reason := case when sqlstate = 'RVH01' then 'The hotel stopped taking bookings during payment'
                       else 'The hold ended during payment and its rooms were booked by someone else' end;
    end;
  end if;

  update public.payment_attempts set
    status = 'success', paid_at = now(), provider_reference = p_provider_reference,
    needs_refund = v_reason is not null, failure_reason = v_reason
  where id = a.id;

  if v_reason is not null then
    update public.bookings b set notes = concat_ws(' · ', nullif(b.notes, ''), 'Paid ' || a.reference || ' but not booked: refund due')
    where b.hold_group = a.hold_group;
    return jsonb_build_object('outcome', 'needs_refund', 'reason', v_reason, 'booking', null);
  end if;
  return jsonb_build_object('outcome', 'confirmed', 'booking', app.booking_json(a.booking_reference));
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function app.paystack_currency(text) from public;
revoke all on function app.set_booking_currency() from public;
revoke all on function app.online_payment_ok(uuid) from public;
revoke all on function app.check_payment_options() from public;
revoke all on function app.ledger_is_append_only() from public;
revoke all on function app.record_payment() from public;
revoke all on function app.lock_checkout_hold(uuid, text) from public;
revoke all on function app.save_checkout_details(uuid, text, text, text, jsonb, text) from public;
revoke all on function public.start_payment(uuid, text, text, text, text, jsonb, text, text) from public;
revoke all on function public.get_payment(text, text) from public;
revoke all on function public.set_payment_access_code(text, text) from public;
revoke all on function public.fail_payment(text, text, text) from public;
revoke all on function public.confirm_paid_hold(text, bigint, text, text) from public;

grant execute on function app.paystack_currency(text) to anon, authenticated, service_role;
grant execute on function app.online_payment_ok(uuid) to anon, authenticated, service_role;
grant execute on function app.lock_checkout_hold(uuid, text) to service_role;
grant execute on function app.save_checkout_details(uuid, text, text, text, jsonb, text) to service_role;
grant execute on function public.start_payment(uuid, text, text, text, text, jsonb, text, text) to anon, authenticated, service_role;
grant execute on function public.get_payment(text, text) to anon, authenticated, service_role;
-- Only the Edge Function, after checking with Paystack, may record a payment's outcome.
grant execute on function public.set_payment_access_code(text, text) to service_role;
grant execute on function public.fail_payment(text, text, text) to service_role;
grant execute on function public.confirm_paid_hold(text, bigint, text, text) to service_role;
