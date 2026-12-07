-- Stage 14a: admin operations.
--   booking_status_logs   every status change of a booking (who, when, from → to), written by a trigger
--   created_by/updated_by audit columns on the tables staff edit, stamped by a trigger
--   admin_create_booking  a desk booking for one room, confirmed as pay at the hotel
--   admin_record_payment  money taken at the desk (cash, card, transfer), a new ledger row
--   room blocks           can't cover nights a booking or live hold already has
--   admin_update_guest    staff correct a registered guest's name, phone and address

-- ---------------------------------------------------------------------------
-- Audit columns
-- ---------------------------------------------------------------------------

alter table public.hotels add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.hotel_settings add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.room_types add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.rooms add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.room_blocks add column updated_by uuid references auth.users (id) on delete set null;
alter table public.room_type_images add column updated_by uuid references auth.users (id) on delete set null;
alter table public.services add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.amenities add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.lookup_items add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.bookings add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;
alter table public.users add column created_by uuid references auth.users (id) on delete set null,
  add column updated_by uuid references auth.users (id) on delete set null;

-- Who made the row and who changed it last. A signed-in caller can't name someone else; the service
-- role (no auth.uid()) leaves created_by as given and clears updated_by (a system change). Changes
-- made by other triggers and foreign-key actions (depth > 1, e.g. "on delete set null" when an account
-- is deleted) are left as they come, so deleting a person never re-stamps rows with their id.
create function app.stamp_audit() returns trigger
language plpgsql set search_path = '' as $$
declare v_uid uuid := (select auth.uid());
begin
  if tg_op = 'INSERT' then
    if v_uid is not null then new.created_by := v_uid; end if;
    new.updated_by := v_uid;
  elsif pg_trigger_depth() = 1 then
    -- created_by can be cleared (its person deleted) but never changed
    new.created_by := case when new.created_by is null then null else old.created_by end;
    new.updated_by := v_uid;
  end if;
  return new;
end;
$$;

do $$
declare t text;
begin
  foreach t in array array['hotels', 'hotel_settings', 'room_types', 'rooms', 'room_blocks', 'room_type_images',
    'services', 'amenities', 'lookup_items', 'bookings', 'users'] loop
    execute format('create trigger stamp_audit before insert or update on public.%I for each row execute function app.stamp_audit()', t);
  end loop;
end;
$$;

-- ---------------------------------------------------------------------------
-- Booking status log
-- ---------------------------------------------------------------------------

-- The front desk's five states (plus failed and expired), from the stored status and check-in time.
create function app.desk_status(p_status smallint, p_checked_in_at timestamptz) returns text
language sql immutable set search_path = '' as $$
  select case p_status
    when 1 then 'pending'
    when 2 then case when p_checked_in_at is null then 'confirmed' else 'checked_in' end
    when 3 then 'checked_out'
    when 4 then 'cancelled'
    when 5 then 'failed'
    else 'expired' end
$$;

create table public.booking_status_logs (
  id bigint generated always as identity primary key,
  booking_id uuid not null references public.bookings (id) on delete cascade,
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  booking_reference text not null,
  -- null: the booking was made (checkout, payment or the desk)
  from_status text check (from_status in ('pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'failed', 'expired')),
  to_status text not null check (to_status in ('pending', 'confirmed', 'checked_in', 'checked_out', 'cancelled', 'failed', 'expired')),
  actor_id uuid references auth.users (id) on delete set null,
  actor_kind text not null check (actor_kind in ('staff', 'guest', 'system')),
  created_at timestamptz not null default now()
);
create index booking_status_logs_booking_idx on public.booking_status_logs (booking_id, created_at);
create index booking_status_logs_hotel_idx on public.booking_status_logs (hotel_id, created_at desc);

alter table public.booking_status_logs enable row level security;
create policy "staff read their hotels' status logs" on public.booking_status_logs
  for select to authenticated using (app.manages_hotel(hotel_id));

revoke all on public.booking_status_logs from anon, authenticated;
grant select on public.booking_status_logs to authenticated;
grant all on public.booking_status_logs to service_role;

-- Holds that never became bookings (released, expired, failed at payment) are not logged: they were
-- never stays. Everything else is: desk bookings, online bookings from confirmation on, and bookings
-- made before holds existed (no hold_group).
create function app.log_booking_status() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_from text;
  v_to text := app.desk_status(new.status_id, new.checked_in_at);
  v_uid uuid := (select auth.uid());
begin
  if new.hold_group is not null and new.confirmed_at is null then return null; end if;
  if tg_op = 'UPDATE' and (old.confirmed_at is not null or old.hold_group is null) then
    v_from := app.desk_status(old.status_id, old.checked_in_at);
  end if;
  if v_from is not distinct from v_to then return null; end if;
  insert into public.booking_status_logs (booking_id, hotel_id, booking_reference, from_status, to_status, actor_id, actor_kind)
  values (new.id, new.hotel_id, new.reference, v_from, v_to, v_uid,
    case when v_uid is null then 'system' when app.is_admin() then 'staff' else 'guest' end);
  return null;
end;
$$;
create trigger log_booking_status after insert or update of status_id, checked_in_at, confirmed_at on public.bookings
  for each row execute function app.log_booking_status();

-- ---------------------------------------------------------------------------
-- Room blocks can't take nights that are already booked or held
-- ---------------------------------------------------------------------------

-- One lock per room so a block and a desk booking for the same room can't pass each other's checks.
create function app.lock_room(p_room uuid) returns void
language sql volatile set search_path = '' as $$
  select pg_advisory_xact_lock(hashtextextended('room:' || p_room::text, 0))
$$;

create function app.check_room_block() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_ref text;
begin
  perform app.lock_room(new.room_id);
  select b.reference into v_ref from public.bookings b
  where b.room_id = new.room_id and b.status_id in (1, 2, 3)
    and (b.status_id <> 1 or b.hold_expires_at is null or b.hold_expires_at > now())
    and daterange(b.check_in, b.check_out, '[)') && daterange(new.starts_on, new.ends_on, '[)')
  order by b.check_in limit 1;
  if v_ref is not null then
    raise exception 'Booking % already has this room on some of those nights: move or cancel it first', v_ref
      using errcode = 'RVR02';
  end if;
  return new;
end;
$$;
create trigger check_room_block before insert or update of room_id, starts_on, ends_on on public.room_blocks
  for each row execute function app.check_room_block();

-- ---------------------------------------------------------------------------
-- Desk bookings
-- ---------------------------------------------------------------------------

-- A booking for one room, made by staff of its hotel: confirmed straight away, paid at the hotel.
-- It goes through the same steps as an online booking (a short hold, then confirmation), so the
-- price triggers, the confirmation email, notifications and the status log all apply.
create function public.admin_create_booking(
  p_room uuid,
  p_check_in date,
  p_check_out date,
  p_adults int,
  p_child_ages smallint[] default '{}',
  p_guest_name text default null,
  p_guest_email text default null,
  p_guest_phone text default null,
  p_user uuid default null,
  p_special_requests text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_room record;
  v_group uuid := gen_random_uuid();
  v_booking public.bookings;
  v_children int := coalesce(cardinality(p_child_ages), 0);
begin
  select r.id, r.hotel_id, r.room_number, r.status, r.reopens_on, r.is_active, t.max_adults, t.max_children, t.is_active as type_active
  into v_room
  from public.rooms r join public.room_types t on t.id = r.room_type_id where r.id = p_room;
  if v_room.id is null or not app.manages_hotel(v_room.hotel_id) then
    raise exception 'Room not found (or it belongs to a hotel you do not manage)' using errcode = 'P0002';
  end if;
  if p_check_in is null or p_check_out is null or p_check_out <= p_check_in then
    raise exception 'Check-out must be after check-in' using errcode = '22023';
  end if;
  if p_check_in < current_date then
    raise exception 'Check-in can''t be in the past' using errcode = '22023';
  end if;
  if p_check_out - p_check_in > 60 then
    raise exception 'A desk booking can be at most 60 nights' using errcode = '22023';
  end if;
  if not v_room.is_active or not v_room.type_active then
    raise exception 'Room % is switched off: switch it on before booking it', v_room.room_number using errcode = 'RVR01';
  end if;
  if v_room.status = 'maintenance' and (v_room.reopens_on is null or v_room.reopens_on > p_check_in) then
    raise exception 'Room % is under maintenance%', v_room.room_number,
      coalesce(' until ' || to_char(v_room.reopens_on, 'FMDD Mon YYYY'), '') using errcode = 'RVR01';
  end if;
  if p_adults is null or p_adults < 1 or p_adults > v_room.max_adults then
    raise exception 'Room % takes 1 to % adults', v_room.room_number, v_room.max_adults using errcode = '22023';
  end if;
  if v_children > v_room.max_children then
    raise exception 'Room % takes at most % children', v_room.room_number, v_room.max_children using errcode = '22023';
  end if;
  if length(trim(coalesce(p_guest_name, ''))) = 0 then
    raise exception 'The guest''s name is required' using errcode = '22023';
  end if;
  if coalesce(p_guest_email, '') !~* '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'The guest''s email address is not valid' using errcode = '22023';
  end if;
  if p_user is not null and not exists (select 1 from public.users u where u.id = p_user) then
    raise exception 'That guest account no longer exists' using errcode = 'P0002';
  end if;

  perform app.lock_room(p_room);
  if not app.room_is_free(p_room, p_check_in, p_check_out) then
    raise exception 'Room % is not free for every night of that stay', v_room.room_number using errcode = 'RVB01';
  end if;

  insert into public.bookings (hotel_id, room_id, user_id, guest_name, guest_email, guest_phone, check_in, check_out,
    adults, children, child_ages, status_id, hold_group, hold_expires_at, special_requests)
  values (v_room.hotel_id, p_room, p_user, trim(p_guest_name), lower(trim(p_guest_email)), nullif(trim(coalesce(p_guest_phone, '')), ''),
    p_check_in, p_check_out, p_adults, v_children, coalesce(p_child_ages, '{}'), 1, v_group, now() + interval '5 minutes',
    nullif(trim(coalesce(p_special_requests, '')), ''))
  returning * into v_booking;

  update public.bookings b set status_id = 2, payment_method = 'pay_at_hotel', payment_status = 'unpaid',
    confirmed_at = now(), hold_expires_at = null, notes = 'Booked at the desk'
  where b.id = v_booking.id
  returning * into v_booking;

  return jsonb_build_object('id', v_booking.id, 'reference', v_booking.reference, 'total', v_booking.total,
    'currency', v_booking.currency);
end;
$$;

-- ---------------------------------------------------------------------------
-- Money taken at the desk
-- ---------------------------------------------------------------------------

alter table public.payment_transactions
  alter column attempt_id drop not null,
  drop constraint payment_transactions_provider_check,
  add constraint payment_transactions_provider_check check (provider in ('paystack', 'simulated', 'desk')),
  add column method text check (method in ('cash', 'card', 'transfer')),
  add column recorded_by uuid references auth.users (id) on delete set null,
  -- online rows belong to a payment attempt; desk rows say how the money was taken
  add constraint payment_transactions_source check (
    (provider = 'desk' and attempt_id is null and method is not null)
    or (provider <> 'desk' and attempt_id is not null and method is null));

-- Pay-at-hotel bookings only, never more than is still owed. When the balance reaches zero the booking
-- is paid. The ledger stays append-only: a mistake is corrected by the hotel outside this (refund).
create function public.admin_record_payment(p_booking uuid, p_amount numeric, p_method text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_b public.bookings;
  v_paid numeric;
  v_owed numeric;
begin
  select * into v_b from public.bookings b where b.id = p_booking for update;
  if v_b.id is null or not app.manages_hotel(v_b.hotel_id) then
    raise exception 'Booking not found (or it belongs to a hotel you do not manage)' using errcode = 'P0002';
  end if;
  if p_method is null or p_method not in ('cash', 'card', 'transfer') then
    raise exception 'The payment method must be cash, card or transfer' using errcode = '22023';
  end if;
  if v_b.status_id not in (2, 3) then
    raise exception 'Booking % is %, so no payment can be recorded', v_b.reference,
      replace(app.desk_status(v_b.status_id, v_b.checked_in_at), '_', ' ') using errcode = 'RVP03';
  end if;
  if v_b.payment_method is distinct from 'pay_at_hotel' then
    raise exception 'Booking % was paid online', v_b.reference using errcode = 'RVP03';
  end if;
  select coalesce(sum(t.amount), 0) into v_paid from public.payment_transactions t where t.booking_reference = v_b.reference;
  v_owed := v_b.total - v_paid;
  if p_amount is null or p_amount <= 0 or p_amount <> round(p_amount, 2) then
    raise exception 'The amount must be more than 0, with at most 2 decimals' using errcode = '22023';
  end if;
  if v_owed <= 0 then
    raise exception 'Booking % is already paid in full', v_b.reference using errcode = 'RVP03';
  end if;
  if p_amount > v_owed then
    raise exception 'That is more than the % % still owed on booking %', v_owed, v_b.currency, v_b.reference using errcode = '22023';
  end if;

  insert into public.payment_transactions (hotel_id, attempt_id, booking_reference, kind, amount, currency, provider, method, recorded_by)
  values (v_b.hotel_id, null, v_b.reference, 'payment', p_amount, v_b.currency, 'desk', p_method, (select auth.uid()));

  if p_amount = v_owed then
    update public.bookings set payment_status = 'paid' where id = v_b.id;
  end if;
  return jsonb_build_object('reference', v_b.reference, 'paid', v_paid + p_amount, 'owed', v_owed - p_amount,
    'currency', v_b.currency, 'payment_status', case when p_amount = v_owed then 'paid' else v_b.payment_status end);
end;
$$;

-- ---------------------------------------------------------------------------
-- Staff correct a guest's contact details
-- ---------------------------------------------------------------------------

-- The main admin, or staff of a hotel the guest has booked, may change name, phone and address.
-- Anything else in the patch is refused; the email (the login) never changes here.
create function public.admin_update_guest(p_user uuid, p_patch jsonb) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_bad text;
  v_u public.users;
begin
  if not (app.is_main_admin() or (app.is_admin() and exists (
    select 1 from public.bookings b where b.user_id = p_user and app.manages_hotel(b.hotel_id)))) then
    raise exception 'Guest not found (or they have not booked a hotel you manage)' using errcode = 'P0002';
  end if;
  select k into v_bad from jsonb_object_keys(coalesce(p_patch, '{}')) k
  where k not in ('full_name', 'phone', 'address_line', 'city', 'state', 'postal_code', 'country') limit 1;
  if v_bad is not null then
    raise exception '"%" can''t be changed by staff', v_bad using errcode = '22023';
  end if;
  if p_patch ? 'full_name' and length(trim(coalesce(p_patch->>'full_name', ''))) = 0 then
    raise exception 'The guest''s name can''t be empty' using errcode = '22023';
  end if;

  update public.users u set
    full_name = case when p_patch ? 'full_name' then trim(p_patch->>'full_name') else u.full_name end,
    phone = case when p_patch ? 'phone' then nullif(trim(coalesce(p_patch->>'phone', '')), '') else u.phone end,
    address_line = case when p_patch ? 'address_line' then nullif(trim(coalesce(p_patch->>'address_line', '')), '') else u.address_line end,
    city = case when p_patch ? 'city' then nullif(trim(coalesce(p_patch->>'city', '')), '') else u.city end,
    state = case when p_patch ? 'state' then nullif(trim(coalesce(p_patch->>'state', '')), '') else u.state end,
    postal_code = case when p_patch ? 'postal_code' then nullif(trim(coalesce(p_patch->>'postal_code', '')), '') else u.postal_code end,
    country = case when p_patch ? 'country' then nullif(trim(coalesce(p_patch->>'country', '')), '') else u.country end
  where u.id = p_user
  returning * into v_u;
  if v_u.id is null then
    raise exception 'Guest not found' using errcode = 'P0002';
  end if;
  return jsonb_build_object('id', v_u.id, 'email', v_u.email, 'full_name', v_u.full_name, 'phone', v_u.phone,
    'address_line', v_u.address_line, 'city', v_u.city, 'state', v_u.state, 'postal_code', v_u.postal_code,
    'country', v_u.country, 'tier', v_u.tier, 'created_at', v_u.created_at);
end;
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------

revoke all on function app.stamp_audit() from public;
revoke all on function app.desk_status(smallint, timestamptz) from public;
revoke all on function app.log_booking_status() from public;
revoke all on function app.lock_room(uuid) from public;
revoke all on function app.check_room_block() from public;
grant execute on function app.desk_status(smallint, timestamptz) to authenticated, service_role;
grant execute on function app.lock_room(uuid) to authenticated, service_role;

revoke all on function public.admin_create_booking(uuid, date, date, int, smallint[], text, text, text, uuid, text) from public, anon;
revoke all on function public.admin_record_payment(uuid, numeric, text) from public, anon;
revoke all on function public.admin_update_guest(uuid, jsonb) from public, anon;
grant execute on function public.admin_create_booking(uuid, date, date, int, smallint[], text, text, text, uuid, text) to authenticated, service_role;
grant execute on function public.admin_record_payment(uuid, numeric, text) to authenticated, service_role;
grant execute on function public.admin_update_guest(uuid, jsonb) to authenticated, service_role;
