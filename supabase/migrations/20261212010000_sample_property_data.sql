-- Stage 18.12: new properties start with sample data.
--
-- A property created as pending in a hotel's organization (owner sign-up, an owner adding a branch, the super admin
-- adding one to it; never the platform's default organization) gets sample
-- content so the setup wizard and dashboard aren't empty: two room types priced for its currency, five rooms, two
-- extras (breakfast, airport pickup) and a cancellation policy. Each sample row is marked is_sample (the policy:
-- hotel_setup.sample_policy) and shown as "Sample" in the dashboard.
--
-- Sample data never goes live unchecked: app.setup_problems lists what is still a sample, so the property can't be
-- submitted (RVO03) until the team edits each sample, keeps it as it is, or removes it (resolve_sample_data). Editing
-- a sample row makes it the team's own. Nothing else is touched: existing properties get no samples.
--
-- Rollback: supabase/rollbacks/20261212010000_sample_property_data.down.sql

alter table public.room_types add column is_sample boolean not null default false;
alter table public.rooms add column is_sample boolean not null default false;
alter table public.services add column is_sample boolean not null default false;
alter table public.hotel_setup add column sample_policy boolean not null default false;

-- Sample flags are set only while seeding (transaction-local app.seeding_samples) and only ever go from true to
-- false: any real change to a sample row makes it the team's own.
create function app.guard_sample_flag() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_skip text[] := array['is_sample', 'updated_at', 'updated_by', 'created_by', 'organization_id'];
begin
  if tg_op = 'INSERT' then
    if new.is_sample and coalesce(current_setting('app.seeding_samples', true), '') <> 'on' then
      new.is_sample := false;
    end if;
  elsif old.is_sample then
    if (to_jsonb(new) - v_skip) is distinct from (to_jsonb(old) - v_skip) then
      new.is_sample := false;
    end if;
  else
    new.is_sample := false;
  end if;
  return new;
end;
$$;
revoke all on function app.guard_sample_flag() from public, anon, authenticated;
create trigger guard_sample_flag before insert or update on public.room_types
  for each row execute function app.guard_sample_flag();
create trigger guard_sample_flag before insert or update on public.rooms
  for each row execute function app.guard_sample_flag();
create trigger guard_sample_flag before insert or update on public.services
  for each row execute function app.guard_sample_flag();

-- Editing the cancellation policy makes it the team's own.
create function app.policy_no_longer_sample() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.hotel_setup set sample_policy = false where hotel_id = new.hotel_id and sample_policy;
  return null;
end;
$$;
revoke all on function app.policy_no_longer_sample() from public, anon, authenticated;
create trigger policy_no_longer_sample after update of cancellation_policy on public.hotel_settings
  for each row when (old.cancellation_policy is distinct from new.cancellation_policy)
  execute function app.policy_no_longer_sample();

-- ---------------------------------------------------------------------------------------------------
-- The samples
-- ---------------------------------------------------------------------------------------------------
-- Nightly prices and extras in the property's own currency (standard room, deluxe room, breakfast per guest per
-- night, airport pickup per stay). Unknown currencies get round numbers the team will change anyway.
create function app.sample_prices(p_currency text, out standard numeric, out deluxe numeric, out breakfast numeric, out pickup numeric)
language sql immutable set search_path = '' as $$
  select v[1], v[2], v[3], v[4] from (select case upper(coalesce(p_currency, ''))
    when 'NGN' then array[35000, 55000, 5000, 15000]::numeric[]
    when 'GHS' then array[600, 950, 80, 250]::numeric[]
    when 'KES' then array[6000, 9500, 900, 3000]::numeric[]
    when 'ZAR' then array[1200, 1900, 180, 450]::numeric[]
    when 'GBP' then array[75, 120, 12, 35]::numeric[]
    when 'EUR' then array[85, 130, 14, 38]::numeric[]
    else array[90, 140, 15, 40]::numeric[] end) x(v)
$$;
revoke all on function app.sample_prices(text) from public, anon, authenticated;

create function app.seed_sample_property() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  p record;
  v_standard uuid;
  v_deluxe uuid;
begin
  -- Hotels' own organizations only: the platform's default organization (the seed, the original hotels) gets none.
  if new.status <> 'pending' or exists (select 1 from public.organizations o where o.id = new.organization_id and o.is_default) then
    return null;
  end if;
  select * into p from app.sample_prices(new.currency);
  perform set_config('app.seeding_samples', 'on', true);

  insert into public.room_types (hotel_id, name, description, base_price, max_adults, max_children, beds, size_sqm, is_sample)
  values (new.id, 'Standard Room', 'A comfortable room with a queen bed, air conditioning, a work desk and a private bathroom.',
          p.standard, 2, 1, '1 queen bed', 22, true)
  returning id into v_standard;
  insert into public.room_types (hotel_id, name, description, base_price, max_adults, max_children, beds, size_sqm, is_sample)
  values (new.id, 'Deluxe Room', 'A larger room with a king bed, a seating area and a view. Room for a family of four.',
          p.deluxe, 2, 2, '1 king bed', 32, true)
  returning id into v_deluxe;

  insert into public.rooms (hotel_id, room_type_id, room_number, floor, is_sample) values
    (new.id, v_standard, '101', 1, true), (new.id, v_standard, '102', 1, true), (new.id, v_standard, '103', 1, true),
    (new.id, v_deluxe, '201', 2, true), (new.id, v_deluxe, '202', 2, true);

  insert into public.services (hotel_id, name, description, price, pricing, is_sample) values
    (new.id, 'Breakfast', 'Breakfast in the restaurant, each morning of the stay.', p.breakfast, 'per_guest_night', true),
    (new.id, 'Airport pickup', 'A driver meets you at the airport and brings you to the hotel.', p.pickup, 'per_booking', true);

  update public.hotel_settings
  set cancellation_policy = 'Free cancellation up to 48 hours before check-in. After that, the first night is charged. '
                         || 'If you don''t arrive, the whole stay is charged.'
  where hotel_id = new.id and btrim(cancellation_policy) = '';
  insert into public.hotel_setup (hotel_id, sample_policy) values (new.id, true)
  on conflict (hotel_id) do update set sample_policy = true;

  perform set_config('app.seeding_samples', '', true);
  return null;
end;
$$;
revoke all on function app.seed_sample_property() from public, anon, authenticated;
-- After create_hotel_settings (alphabetical order of AFTER INSERT triggers), so the settings row exists.
create trigger seed_sample_property after insert on public.hotels
  for each row execute function app.seed_sample_property();

-- ---------------------------------------------------------------------------------------------------
-- What still stops a property going live: now also every sample nobody has checked.
-- ---------------------------------------------------------------------------------------------------
create or replace function app.setup_problems(p_hotel uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  with h as (select * from public.hotels where id = p_hotel),
  types as (select t.* from public.room_types t where t.hotel_id = p_hotel and t.is_active),
  p as (
    select 1 as step, 1 as ord, 'Describe the property in a sentence or two (at least 30 characters)' as message
      from h where length(btrim(h.description)) < 30
    union all
    select 1, 2, 'Add the street address' from h where btrim(h.address) = ''
    union all
    select 2, 1, 'Add at least one room type guests can book' where not exists (select 1 from types)
    union all
    select 2, 2, 'Check the sample room types: edit them to match your property, keep them, or remove them'
      where exists (select 1 from types t where t.is_sample)
    union all
    select 3, row_number() over (order by t.name)::int, 'Add at least one room to ' || t.name
      from types t
      where not exists (select 1 from public.rooms r where r.room_type_id = t.id and r.is_active)
    union all
    select 3, 1000, 'Check the sample rooms: rename them to your room numbers, keep them, or remove them'
      where exists (select 1 from public.rooms r join types t on t.id = r.room_type_id where r.is_sample and r.is_active)
    union all
    select 4, row_number() over (order by t.name)::int, 'Set a nightly price for ' || t.name
      from types t where t.base_price <= 0
    union all
    select 4, 1000, 'Check the sample extras (breakfast, airport pickup): edit their prices, keep them, or remove them'
      where exists (select 1 from public.services s where s.hotel_id = p_hotel and s.is_active and s.is_sample)
    union all
    select 5, 1, 'Write the cancellation policy guests will see'
      from public.hotel_settings s where s.hotel_id = p_hotel and btrim(s.cancellation_policy) = ''
    union all
    select 5, 2, 'Check the sample cancellation policy: edit it to match yours, or keep it'
      from public.hotel_setup u join public.hotel_settings s on s.hotel_id = u.hotel_id
      where u.hotel_id = p_hotel and u.sample_policy and btrim(s.cancellation_policy) <> ''
  )
  select coalesce(jsonb_agg(jsonb_build_object('step', step, 'message', message) order by step, ord), '[]'::jsonb) from p
$$;

-- Setup progress now also says what is still a sample (for the wizard's "Sample data" panel).
create or replace function public.hotel_setup_status(p_hotel uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v public.hotel_setup;
begin
  if not app.manages_hotel(p_hotel) then
    raise exception 'Hotel not found' using errcode = 'P0002';
  end if;
  select * into v from public.hotel_setup where hotel_id = p_hotel;
  if not found then
    return null;
  end if;
  return jsonb_build_object('hotel_id', p_hotel, 'step', v.step, 'submitted_at', v.submitted_at,
    'status', (select status from public.hotels where id = p_hotel), 'problems', app.setup_problems(p_hotel),
    'samples', jsonb_build_object(
      'room_types', (select count(*) from public.room_types where hotel_id = p_hotel and is_sample),
      'rooms', (select count(*) from public.rooms where hotel_id = p_hotel and is_sample),
      'services', (select count(*) from public.services where hotel_id = p_hotel and is_sample),
      'policy', v.sample_policy));
end;
$$;

-- ---------------------------------------------------------------------------------------------------
-- Keep the samples as they are, or remove them
-- ---------------------------------------------------------------------------------------------------
-- 'keep' makes every remaining sample the team's own. 'remove' deletes sample rooms, sample room types left with no
-- rooms, sample extras and a sample policy (which becomes empty, to be written). A sample room type the team has
-- added its own rooms to is kept (it becomes theirs). Returns what was done and the setup status.
create function public.resolve_sample_data(p_hotel uuid, p_action text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_rooms int := 0;
  v_types int := 0;
  v_services int := 0;
  v_policy boolean := false;
begin
  if not app.manages_hotel(p_hotel) then
    raise exception 'Hotel not found' using errcode = 'P0002';
  end if;
  if not app.edits_hotel(p_hotel) then
    raise exception 'Only an owner or manager changes the sample data' using errcode = '42501';
  end if;

  if p_action = 'keep' then
    update public.rooms set is_sample = false, updated_at = now() where hotel_id = p_hotel and is_sample;
    get diagnostics v_rooms = row_count;
    update public.room_types set is_sample = false, updated_at = now() where hotel_id = p_hotel and is_sample;
    get diagnostics v_types = row_count;
    update public.services set is_sample = false, updated_at = now() where hotel_id = p_hotel and is_sample;
    get diagnostics v_services = row_count;
    update public.hotel_setup set sample_policy = false where hotel_id = p_hotel and sample_policy;
    v_policy := found;
  elsif p_action = 'remove' then
    if exists (select 1 from public.bookings b join public.rooms r on r.id = b.room_id where r.hotel_id = p_hotel and r.is_sample) then
      raise exception 'Some sample rooms have bookings: keep them instead' using errcode = 'RVO11';
    end if;
    delete from public.rooms where hotel_id = p_hotel and is_sample;
    get diagnostics v_rooms = row_count;
    delete from public.room_types t where t.hotel_id = p_hotel and t.is_sample
      and not exists (select 1 from public.rooms r where r.room_type_id = t.id);
    get diagnostics v_types = row_count;
    update public.room_types set is_sample = false, updated_at = now() where hotel_id = p_hotel and is_sample;
    delete from public.services where hotel_id = p_hotel and is_sample;
    get diagnostics v_services = row_count;
    if exists (select 1 from public.hotel_setup where hotel_id = p_hotel and sample_policy) then
      update public.hotel_settings set cancellation_policy = '' where hotel_id = p_hotel;
      update public.hotel_setup set sample_policy = false where hotel_id = p_hotel;
      v_policy := true;
    end if;
  else
    raise exception 'Unknown action "%": use keep or remove', p_action using errcode = '22023';
  end if;

  return jsonb_build_object('action', p_action, 'rooms', v_rooms, 'room_types', v_types, 'services', v_services,
    'policy', v_policy, 'setup', public.hotel_setup_status(p_hotel));
end;
$$;
revoke all on function public.resolve_sample_data(uuid, text) from public, anon;
grant execute on function public.resolve_sample_data(uuid, text) to authenticated, service_role;
