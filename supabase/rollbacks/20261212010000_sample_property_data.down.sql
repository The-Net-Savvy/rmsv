-- Rollback for 20261212010000_sample_property_data.sql. Sample rows stay (as ordinary rows); only the flags go.
-- Pipe through psql (strip carriage returns on Windows), then:
--   npx supabase migration repair --status reverted 20261212010000 --local

begin;

drop function if exists public.resolve_sample_data(uuid, text);
drop trigger if exists seed_sample_property on public.hotels;
drop function if exists app.seed_sample_property();
drop function if exists app.sample_prices(text);
drop trigger if exists policy_no_longer_sample on public.hotel_settings;
drop function if exists app.policy_no_longer_sample();
drop trigger if exists guard_sample_flag on public.room_types;
drop trigger if exists guard_sample_flag on public.rooms;
drop trigger if exists guard_sample_flag on public.services;
drop function if exists app.guard_sample_flag();

-- The 18.5 definition.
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
    select 3, row_number() over (order by t.name)::int, 'Add at least one room to ' || t.name
      from types t
      where not exists (select 1 from public.rooms r where r.room_type_id = t.id and r.is_active)
    union all
    select 4, row_number() over (order by t.name)::int, 'Set a nightly price for ' || t.name
      from types t where t.base_price <= 0
    union all
    select 5, 1, 'Write the cancellation policy guests will see'
      from public.hotel_settings s where s.hotel_id = p_hotel and btrim(s.cancellation_policy) = ''
  )
  select coalesce(jsonb_agg(jsonb_build_object('step', step, 'message', message) order by step, ord), '[]'::jsonb) from p
$$;

-- The 18.5 definition of the setup status.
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
    'status', (select status from public.hotels where id = p_hotel), 'problems', app.setup_problems(p_hotel));
end;
$$;
alter table public.hotel_setup drop column if exists sample_policy;
alter table public.services drop column if exists is_sample;
alter table public.rooms drop column if exists is_sample;
alter table public.room_types drop column if exists is_sample;

commit;
