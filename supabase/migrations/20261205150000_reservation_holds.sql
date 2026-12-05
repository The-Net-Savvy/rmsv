-- RV-8 · Time-limited reservation holds.
--
-- Reserving places a pending (status 1) booking on each requested room, all sharing a hold_group,
-- with hold_expires_at = now() + the hold_minutes server setting. Rules:
--   * one hold per browser: a new hold releases the caller's previous one (same client id, or the
--     same signed-in user), and says which references were released;
--   * expired holds stop blocking at once (app.room_is_free ignores them) and are marked expired
--     (status 7) the next time any hold function runs, which frees them for the overlap constraint;
--   * a hold takes real rooms or nothing: if fewer rooms are free than asked for, nothing is held and
--     the error says how many are left;
--   * a caller's own live hold is what payment checks against (get_payment_hold), so it never
--     blocks their own payment;
--   * the calendar reports held rooms per night.
-- Guests can't touch bookings directly; these SECURITY DEFINER functions check ownership.

-- ---------------------------------------------------------------------------
-- Server settings
-- ---------------------------------------------------------------------------

create table public.app_config (
  key text primary key check (key ~ '^[a-z][a-z0-9_]{1,62}$'),
  value jsonb not null,
  description text not null default '',
  updated_at timestamptz not null default now(),
  check (key <> 'hold_minutes' or (jsonb_typeof(value) = 'number' and (value)::numeric between 1 and 60
                                   and (value)::numeric = trunc((value)::numeric)))
);
comment on table public.app_config is 'Platform-wide settings. Readable by everyone: never store secrets here.';
create trigger set_updated_at before update on public.app_config
  for each row execute function app.set_updated_at();

insert into public.app_config (key, value, description) values
  ('hold_minutes', '15', 'Minutes a room stays held while a guest checks out (1–60).');

alter table public.app_config enable row level security;
create policy "everyone reads platform settings" on public.app_config
  for select to anon, authenticated using (true);
create policy "main admin changes platform settings" on public.app_config
  for update to authenticated using (app.is_main_admin()) with check (app.is_main_admin());

revoke all on public.app_config from anon, authenticated;
grant select on public.app_config to anon, authenticated;
grant update (value, description) on public.app_config to authenticated;
grant all on public.app_config to service_role;

create function app.hold_minutes() returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value)::int from public.app_config where key = 'hold_minutes'), 15)
$$;

-- ---------------------------------------------------------------------------
-- Bookings: hold columns. A hold has no guest details yet; a confirmed stay must.
-- ---------------------------------------------------------------------------

alter table public.bookings
  add column hold_group uuid,
  add column client_id text check (client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  add column hold_expires_at timestamptz,
  alter column guest_name drop not null,
  alter column guest_email drop not null,
  add constraint bookings_guest_details check (status_id not in (2, 3) or (guest_name is not null and guest_email is not null));

create index bookings_hold_group_idx on public.bookings (hold_group) where hold_group is not null;
create index bookings_live_holds_idx on public.bookings (hold_expires_at) where status_id = 1 and hold_expires_at is not null;
create index bookings_client_holds_idx on public.bookings (client_id) where status_id = 1;

-- ---------------------------------------------------------------------------
-- Availability: an expired hold no longer blocks, even before it is marked expired.
-- ---------------------------------------------------------------------------

create or replace function app.room_is_free(p_room uuid, p_from date, p_to date) returns boolean
language sql stable security definer set search_path = '' as $$
  select
    not exists (
      select 1 from public.bookings b
      join public.reservation_statuses s on s.id = b.status_id and s.blocks_inventory
      where b.room_id = p_room
        and daterange(b.check_in, b.check_out, '[)') && daterange(p_from, p_to, '[)')
        and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())
    )
    and not exists (
      select 1 from public.room_blocks rb
      where rb.room_id = p_room
        and daterange(rb.starts_on, rb.ends_on, '[)') && daterange(p_from, p_to, '[)')
    )
$$;

-- Is this room held (live hold, not a confirmed stay) on that night?
create function app.room_is_held(p_room uuid, p_night date) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.bookings b
    where b.room_id = p_room and b.status_id = 1 and b.hold_expires_at > now()
      and p_night >= b.check_in and p_night < b.check_out)
$$;

-- The calendar now also says how many rooms are only held (they may open up again).
drop function public.room_type_calendar(uuid, date, date);
create function public.room_type_calendar(p_room_type uuid, p_from date, p_to date)
returns table (night date, available_rooms int, held_rooms int)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_hotel uuid;
begin
  if p_to <= p_from then
    raise exception 'The end date must be after the start date' using errcode = '22023';
  end if;
  if p_to - p_from > 120 then
    raise exception 'Ask for at most 120 nights at a time' using errcode = '22023';
  end if;
  select rt.hotel_id into v_hotel from public.room_types rt where rt.id = p_room_type and rt.is_active;
  if v_hotel is null or not (app.hotel_is_public(v_hotel) or app.manages_hotel(v_hotel)) then
    raise exception 'Room type not found' using errcode = 'P0002';
  end if;

  return query
  select d::date,
    (select count(*)::int from public.rooms r
     where r.room_type_id = p_room_type and r.is_active
       and (r.status = 'available' or (r.status = 'maintenance' and r.reopens_on is not null and r.reopens_on <= d::date))
       and app.room_is_free(r.id, d::date, d::date + 1)),
    (select count(*)::int from public.rooms r
     where r.room_type_id = p_room_type and r.is_active and app.room_is_held(r.id, d::date))
  from generate_series(p_from, p_to - 1, interval '1 day') as d;
end;
$$;

-- ---------------------------------------------------------------------------
-- Hold functions
-- ---------------------------------------------------------------------------

-- Mark holds whose time is up as expired (status 7). Returns how many.
create function app.expire_holds() returns int
language plpgsql security definer set search_path = '' as $$
declare n int;
begin
  update public.bookings set status_id = 7
  where status_id = 1 and hold_expires_at is not null and hold_expires_at <= now();
  get diagnostics n = row_count;
  return n;
end;
$$;

-- Does the caller own this booking row (same browser, or same signed-in user)?
create function app.owns_hold(p_client text, p_user uuid, p_client_id text) returns boolean
language sql stable set search_path = '' as $$
  select (p_client_id is not null and p_client = p_client_id)
      or (p_user is not null and p_user = (select auth.uid()))
$$;

-- Everything the booking page needs about one hold group (no other guest's data).
create function app.hold_json(p_group uuid) returns jsonb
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
    'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name, 'city', h.city),
    'room_type', jsonb_build_object('id', rt.id, 'name', rt.name, 'base_price', rt.base_price),
    'check_in', min(b.check_in), 'check_out', min(b.check_out),
    'rooms', count(*)::int, 'adults', sum(b.adults)::int, 'children', sum(b.children)::int,
    'child_ages', coalesce((select jsonb_agg(a) from public.bookings b2, unnest(b2.child_ages) a where b2.hold_group = p_group), '[]'),
    'room_total', sum(b.room_total), 'child_fees', sum(b.child_fees), 'services_total', sum(b.services_total),
    'tax_total', sum(b.tax_total), 'total', sum(b.total))
  from public.bookings b
  join public.rooms r on r.id = b.room_id
  join public.room_types rt on rt.id = r.room_type_id
  join public.hotels h on h.id = b.hotel_id
  where b.hold_group = p_group
  group by h.id, rt.id
$$;

-- Release the caller's live holds (all of them, or one group). Returns [{reference, hotel_name, hold_group}].
create function app.release_caller_holds(p_client_id text, p_group uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  with released as (
    update public.bookings b set status_id = 4,
      notes = concat_ws(' · ', nullif(b.notes, ''), 'Hold released ' || to_char(now(), 'YYYY-MM-DD HH24:MI'))
    where b.status_id = 1 and b.hold_group is not null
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

create function public.create_hold(
  p_room_type uuid, p_check_in date, p_check_out date,
  p_rooms int default 1, p_adults int default 2, p_child_ages int[] default '{}',
  p_client_id text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  rt record;
  v_children int := coalesce(cardinality(p_child_ages), 0);
  v_uid uuid := (select auth.uid());
  v_user uuid;
  v_profile record;
  v_group uuid := gen_random_uuid();
  v_expires timestamptz := now() + make_interval(mins => app.hold_minutes());
  v_released jsonb;
  v_got int := 0;
  v_free int;
  v_room record;
  v_adults int;
  v_ages smallint[];
begin
  -- Same checks and wording as availability and quotes.
  if p_check_in is null or p_check_out is null then
    raise exception 'Choose both a check-in and a check-out date' using errcode = '22023';
  end if;
  if p_check_out <= p_check_in then raise exception 'Check-out must be after check-in' using errcode = '22023'; end if;
  if p_check_in < current_date then raise exception 'Check-in can''t be in the past' using errcode = '22023'; end if;
  if p_check_out - p_check_in > 30 then raise exception 'Stays can be at most 30 nights' using errcode = '22023'; end if;
  if p_rooms is null or p_rooms not between 1 and 9 then raise exception 'Rooms must be from 1 to 9' using errcode = '22023'; end if;
  if p_adults is null or p_adults < p_rooms then
    raise exception 'Each room needs at least one adult (% rooms, % adults)', p_rooms, coalesce(p_adults, 0) using errcode = '22023';
  end if;
  if p_adults > 36 or v_children > 36 then raise exception 'That party is too large to hold online' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_child_ages) a where a is null or a not between 0 and 17) then
    raise exception 'Child ages must be from 0 to 17' using errcode = '22023';
  end if;
  if p_client_id is null or p_client_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'A browser id (8–64 letters, digits, - or _) is required to hold rooms' using errcode = '22023';
  end if;

  select t.id, t.name, t.hotel_id, t.max_adults, t.max_children into rt
  from public.room_types t
  where t.id = p_room_type and t.is_active and (app.hotel_is_public(t.hotel_id) or app.manages_hotel(t.hotel_id));
  if not found then raise exception 'Room type not found' using errcode = 'P0002'; end if;
  if ceil(p_adults::numeric / p_rooms) > rt.max_adults
     or ceil(p_adults::numeric / p_rooms) + ceil(v_children::numeric / p_rooms) > rt.max_adults + rt.max_children then
    raise exception '% sleeps % adults% per room: add rooms or pick a bigger room type',
      rt.name, rt.max_adults, case when rt.max_children > 0 then ' + ' || rt.max_children || ' children' else '' end
      using errcode = '22023';
  end if;

  perform app.expire_holds();
  -- One hold per browser (and per signed-in guest): the new hold replaces the old one.
  v_released := app.release_caller_holds(p_client_id);

  -- Holds belong to the guest's profile when there is one (staff accounts have none).
  select id, nullif(trim(full_name), '') as full_name, email, phone into v_profile from public.users where id = v_uid;
  v_user := v_profile.id;

  -- Take free rooms one by one. The overlap constraint is the final word under concurrency:
  -- if another hold wins a room between our check and our insert, try the next room.
  for v_room in
    select r.id, r.hotel_id from public.rooms r
    where r.room_type_id = rt.id and r.is_active
      and (r.status = 'available' or (r.status = 'maintenance' and r.reopens_on is not null and r.reopens_on <= p_check_in))
      and app.room_is_free(r.id, p_check_in, p_check_out)
    order by r.room_number
  loop
    exit when v_got >= p_rooms;
    -- Split the party: adults as evenly as possible, children dealt round-robin.
    v_adults := p_adults / p_rooms + case when v_got < p_adults % p_rooms then 1 else 0 end;
    v_ages := coalesce(array(select p_child_ages[k] from generate_subscripts(p_child_ages, 1) k
                             where (k - 1) % p_rooms = v_got order by k), '{}');
    begin
      insert into public.bookings (hotel_id, room_id, user_id, guest_name, guest_email, guest_phone,
        check_in, check_out, adults, children, child_ages, status_id, hold_group, client_id, hold_expires_at)
      values (v_room.hotel_id, v_room.id, v_user, v_profile.full_name, v_profile.email, v_profile.phone,
        p_check_in, p_check_out, v_adults, cardinality(v_ages), v_ages, 1, v_group, p_client_id, v_expires);
      v_got := v_got + 1;
    exception when exclusion_violation then
      null; -- taken a moment ago: try the next room
    end;
  end loop;

  if v_got < p_rooms then
    -- Nothing is kept: the partial set is rolled back with this error (the old hold stays too).
    v_free := v_got;
    raise exception '%', case
      when v_free = 0 then format('No %s is left for those dates', rt.name)
      else format('Only %s %s %s left for those dates (you asked for %s); nothing was held',
                  v_free, rt.name, case when v_free = 1 then 'is' else 'are' end, p_rooms) end
      using errcode = 'RVH02', detail = v_free::text;
  end if;

  return app.hold_json(v_group) || jsonb_build_object('released', v_released);
end;
$$;

-- The caller's live hold, for checkout and payment. Expired or released holds are an error that
-- says so; someone else's hold is "not found".
create function public.get_payment_hold(p_group uuid, p_client_id text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v jsonb;
begin
  perform app.expire_holds();
  if not exists (select 1 from public.bookings b where b.hold_group = p_group
                 and app.owns_hold(b.client_id, b.user_id, p_client_id)) then
    raise exception 'Hold not found' using errcode = 'P0002';
  end if;
  v := app.hold_json(p_group);
  if v ->> 'status' = 'expired' then
    raise exception 'This hold expired at % UTC: choose your room and dates again', to_char((v ->> 'expires_at')::timestamptz at time zone 'UTC', 'HH24:MI')
      using errcode = 'RVH03';
  elsif v ->> 'status' <> 'held' then
    raise exception 'This hold was released: choose your room and dates again' using errcode = 'RVH04';
  end if;
  return v;
end;
$$;

-- Release one of the caller's holds (or all of them when p_group is null). Safe to repeat.
create function public.release_hold(p_group uuid default null, p_client_id text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_client_id is null and (select auth.uid()) is null then
    raise exception 'A browser id or a signed-in account is required' using errcode = '22023';
  end if;
  perform app.expire_holds();
  return jsonb_build_object('released', app.release_caller_holds(p_client_id, p_group));
end;
$$;

revoke all on function app.hold_minutes() from public;
revoke all on function app.room_is_held(uuid, date) from public;
revoke all on function app.expire_holds() from public;
revoke all on function app.owns_hold(text, uuid, text) from public;
revoke all on function app.hold_json(uuid) from public;
revoke all on function app.release_caller_holds(text, uuid) from public;
revoke all on function public.room_type_calendar(uuid, date, date) from public;
revoke all on function public.create_hold(uuid, date, date, int, int, int[], text) from public;
revoke all on function public.get_payment_hold(uuid, text) from public;
revoke all on function public.release_hold(uuid, text) from public;

grant execute on function app.hold_minutes() to anon, authenticated, service_role;
grant execute on function app.room_is_held(uuid, date) to anon, authenticated, service_role;
grant execute on function app.owns_hold(text, uuid, text) to anon, authenticated, service_role;
grant execute on function app.expire_holds() to service_role;
grant execute on function app.hold_json(uuid) to service_role;
grant execute on function app.release_caller_holds(text, uuid) to service_role;
grant execute on function public.room_type_calendar(uuid, date, date) to anon, authenticated, service_role;
grant execute on function public.create_hold(uuid, date, date, int, int, int[], text) to anon, authenticated, service_role;
grant execute on function public.get_payment_hold(uuid, text) to anon, authenticated, service_role;
grant execute on function public.release_hold(uuid, text) to anon, authenticated, service_role;
