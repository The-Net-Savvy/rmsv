-- Stage 18.5: the setup wizard for a new property.
--
-- A property that starts out pending (owner signup, 18.4) gets a hotel_setup row: the wizard step the team got
-- to (1 details · 2 room types · 3 rooms · 4 prices · 5 policies · 6 review) and when it was submitted.
-- The wizard itself only reuses the existing editors; what it adds here is:
--   • app.setup_problems(hotel): what still stops the property going live, step by step;
--   • hotel_setup_status(hotel): progress plus those problems, for the dashboard;
--   • submit_hotel_for_review(hotel): refuses an unfinished property (RVO03), marks it submitted and tells the
--     super admin (notification kind property_submitted). Approval itself (status active) stays with the super
--     admin (18.8); submitting never makes a property bookable.
--
-- Rollback: supabase/rollbacks/20261210200000_setup_wizard.down.sql

create table public.hotel_setup (
  hotel_id uuid primary key references public.hotels (id) on delete cascade,
  step smallint not null default 1 check (step between 1 and 6),
  submitted_at timestamptz,
  submitted_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create trigger set_updated_at before update on public.hotel_setup
  for each row execute function app.set_updated_at();

alter table public.hotel_setup enable row level security;
create policy "staff see their hotels' setup" on public.hotel_setup
  for select to authenticated using (app.manages_hotel(hotel_id));
create policy "owners and managers move through setup" on public.hotel_setup
  for update to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

-- Guests never see setup progress. Staff read it and change only the step; submitting goes through the RPC.
revoke all on public.hotel_setup from anon, authenticated;
grant select, update (step) on public.hotel_setup to authenticated;
grant all on public.hotel_setup to service_role;

-- Every property that starts out pending gets a wizard (signup, or the super admin adding one as pending).
create function app.start_hotel_setup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'pending' then
    insert into public.hotel_setup (hotel_id) values (new.id) on conflict do nothing;
  end if;
  return null;
end;
$$;
revoke all on function app.start_hotel_setup() from public, anon, authenticated;
create trigger start_hotel_setup after insert on public.hotels
  for each row execute function app.start_hotel_setup();

-- Pending properties that already exist get one too (nothing else is touched).
insert into public.hotel_setup (hotel_id) select id from public.hotels where status = 'pending' on conflict do nothing;

-- ---------------------------------------------------------------------------------------------------
-- What still stops a property going live: [{ step, message }], in wizard order. Empty = ready.
-- ---------------------------------------------------------------------------------------------------
create function app.setup_problems(p_hotel uuid) returns jsonb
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
revoke all on function app.setup_problems(uuid) from public, anon, authenticated;
grant execute on function app.setup_problems(uuid) to service_role;

/** Setup progress for staff of the hotel: null when the property has no wizard (it was set up before 18.5). */
create function public.hotel_setup_status(p_hotel uuid) returns jsonb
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
revoke all on function public.hotel_setup_status(uuid) from public, anon;
grant execute on function public.hotel_setup_status(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Submit for review
-- ---------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed',
  'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending',
  'review_published', 'review_hidden', 'enquiry_received', 'property_submitted'));

create function public.submit_hotel_for_review(p_hotel uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v public.hotel_setup;
  v_hotel public.hotels;
  v_problems jsonb;
  v_admin record;
begin
  if not app.manages_hotel(p_hotel) then
    raise exception 'Hotel not found' using errcode = 'P0002';
  end if;
  if not app.edits_hotel(p_hotel) then
    raise exception 'Only an owner or manager submits a property for review' using errcode = '42501';
  end if;
  select * into v from public.hotel_setup where hotel_id = p_hotel for update;
  if not found then
    raise exception 'This property has no setup to submit' using errcode = 'P0002';
  end if;
  select * into v_hotel from public.hotels where id = p_hotel;
  if v_hotel.status <> 'pending' then
    raise exception 'This property is already %', v_hotel.status using errcode = 'RVO04';
  end if;
  v_problems := app.setup_problems(p_hotel);
  if jsonb_array_length(v_problems) > 0 then
    raise exception 'Not ready yet: %', (select string_agg(p ->> 'message', '; ') from jsonb_array_elements(v_problems) p)
      using errcode = 'RVO03';
  end if;

  if v.submitted_at is null then
    update public.hotel_setup set submitted_at = now(), submitted_by = (select auth.uid()), step = 6
    where hotel_id = p_hotel returning * into v;
    -- The super admin (every main admin) reviews new properties.
    for v_admin in select a.id from public.admins a where a.role = 'main_admin' loop
      perform app.notify(v_admin.id, 'staff', 'property_submitted', p_hotel, null,
        left(v_hotel.name, 80) || ' is ready for review',
        v_hotel.city || ', ' || v_hotel.country || ' · submitted by its team',
        '/dashboard/hotels/' || p_hotel, 'db:hotel_setup.submitted', 'property_submitted:' || p_hotel,
        jsonb_build_object('hotel_id', p_hotel));
    end loop;
  end if;

  return jsonb_build_object('hotel_id', p_hotel, 'step', v.step, 'submitted_at', v.submitted_at,
    'status', v_hotel.status, 'problems', '[]'::jsonb);
end;
$$;
revoke all on function public.submit_hotel_for_review(uuid) from public, anon;
grant execute on function public.submit_hotel_for_review(uuid) to authenticated, service_role;
