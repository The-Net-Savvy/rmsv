-- Stage 18.8: the super-admin panel.
--
--   • admin_set_property_status(hotel, status, reason): the super admin approves a submitted property
--     (pending → active), suspends a live one (active → suspended, with a reason) or reactivates it
--     (suspended → active). Approving refuses an unfinished property (RVO03) or one its team hasn't
--     submitted yet (RVO07); any other move is refused (RVO06). The organization's owners are told
--     (notifications property_approved / property_suspended / property_reactivated).
--   • property_status_events: every status change of a property, whoever made it (the panel, or the
--     main admin's Active switch on the hotels page), with the reason. Written only by a trigger.
--   • admin_platform_overview(): organizations, their owners and properties, and basic counts, for the
--     super admin only.
--
-- Nothing existing changes shape: bookings of a suspended property stay as they are (new ones are
-- already refused while it is inactive, RVH01).

-- ---------------------------------------------------------------------------------------------------
-- Status history
-- ---------------------------------------------------------------------------------------------------
create table public.property_status_events (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null references public.hotels (id) on delete cascade,
  from_status public.property_status,
  to_status public.property_status not null,
  reason text check (reason is null or length(reason) <= 500),
  actor_id uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index property_status_events_hotel_idx on public.property_status_events (hotel_id, created_at desc);

alter table public.property_status_events enable row level security;
-- The super admin sees every change; a property's own staff see why it was suspended or approved.
create policy "staff see their properties' status history" on public.property_status_events
  for select to authenticated using (app.manages_hotel(hotel_id));

revoke all on public.property_status_events from anon, authenticated;
grant select on public.property_status_events to authenticated;
grant all on public.property_status_events to service_role;

-- The reason travels in a transaction-local setting from admin_set_property_status. (No "update of status":
-- the Active switch changes is_active and hotel_tenancy then sets status, which a column list would miss.)
create function app.log_property_status() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' or new.status is distinct from old.status then
    insert into public.property_status_events (hotel_id, from_status, to_status, reason, actor_id, created_at)
    values (new.id, case when tg_op = 'UPDATE' then old.status end, new.status,
      nullif(current_setting('app.status_reason', true), ''), (select auth.uid()), clock_timestamp());
  end if;
  return null;
end;
$$;
revoke all on function app.log_property_status() from public, anon, authenticated;
create trigger log_property_status after insert or update on public.hotels
  for each row execute function app.log_property_status();

-- Where every existing property stands now (no reason, no actor: it was like this before the history).
insert into public.property_status_events (hotel_id, from_status, to_status, created_at)
select id, null, status, created_at from public.hotels;

-- ---------------------------------------------------------------------------------------------------
-- Owners hear about it
-- ---------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed',
  'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending',
  'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved',
  'property_suspended', 'property_reactivated'));

-- ---------------------------------------------------------------------------------------------------
-- Approve, suspend, reactivate
-- ---------------------------------------------------------------------------------------------------
create function public.admin_set_property_status(p_hotel uuid, p_status text, p_reason text default null)
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hotel public.hotels;
  v_setup public.hotel_setup;
  v_problems jsonb;
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_kind text;
  v_title text;
  v_body text;
  v_event uuid;
  v_owner record;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin approves, suspends or reactivates properties' using errcode = '42501';
  end if;
  if p_status is null or p_status not in ('active', 'suspended') then
    raise exception 'Choose active or suspended' using errcode = '22023';
  end if;
  if v_reason is not null and length(v_reason) > 500 then
    raise exception 'Keep the reason under 500 characters' using errcode = '22023';
  end if;
  select * into v_hotel from public.hotels where id = p_hotel for update;
  if not found then
    raise exception 'Property not found' using errcode = 'P0002';
  end if;
  if v_hotel.status::text = p_status then
    raise exception '% is already %', v_hotel.name, p_status using errcode = 'RVO06';
  end if;

  if p_status = 'active' and v_hotel.status = 'pending' then
    select * into v_setup from public.hotel_setup where hotel_id = p_hotel;
    if found and v_setup.submitted_at is null then
      raise exception '% hasn''t been submitted for review yet', v_hotel.name using errcode = 'RVO07';
    end if;
    v_problems := app.setup_problems(p_hotel);
    if jsonb_array_length(v_problems) > 0 then
      raise exception 'Not ready yet: %', (select string_agg(p ->> 'message', '; ') from jsonb_array_elements(v_problems) p)
        using errcode = 'RVO03';
    end if;
    v_kind := 'property_approved';
    v_title := left(v_hotel.name, 80) || ' is approved and live';
    v_body := 'Guests can now find and book it.';
  elsif p_status = 'active' then
    v_kind := 'property_reactivated';
    v_title := left(v_hotel.name, 80) || ' is live again';
    v_body := 'Roomsville reactivated it: guests can book it again.';
  elsif v_hotel.status = 'active' then
    if v_reason is null then
      raise exception 'Say why the property is being suspended: its owners will see it' using errcode = '22023';
    end if;
    v_kind := 'property_suspended';
    v_title := left(v_hotel.name, 80) || ' is suspended';
    v_body := 'Guests can''t book it for now. Reason: ' || v_reason;
  else
    raise exception 'A % property can''t be suspended: only live ones can', v_hotel.status using errcode = 'RVO06';
  end if;

  perform set_config('app.status_reason', coalesce(v_reason, ''), true);
  update public.hotels set status = p_status::public.property_status where id = p_hotel returning * into v_hotel;
  perform set_config('app.status_reason', '', true);
  select id into v_event from public.property_status_events where hotel_id = p_hotel order by created_at desc, id limit 1;

  for v_owner in select m.user_id from public.memberships m
                 where m.organization_id = v_hotel.organization_id and m.role = 'owner' loop
    perform app.notify(v_owner.user_id, 'staff', v_kind, p_hotel, null, v_title, v_body,
      '/dashboard/hotels/' || p_hotel, 'db:hotels.status', v_kind || ':' || v_event,
      jsonb_build_object('hotel_id', p_hotel, 'status', p_status));
  end loop;

  return jsonb_build_object('hotel_id', p_hotel, 'status', v_hotel.status, 'is_active', v_hotel.is_active,
    'reason', v_reason, 'event_id', v_event);
end;
$$;
revoke all on function public.admin_set_property_status(uuid, text, text) from public, anon;
grant execute on function public.admin_set_property_status(uuid, text, text) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- The panel's data
-- ---------------------------------------------------------------------------------------------------
create function public.admin_platform_overview() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_since timestamptz := now() - interval '30 days';
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin sees the whole platform' using errcode = '42501';
  end if;
  return jsonb_build_object(
    'totals', jsonb_build_object(
      'organizations', (select count(*) from public.organizations),
      'new_organizations_30d', (select count(*) from public.organizations where created_at >= v_since),
      'properties', (select count(*) from public.hotels),
      'pending', (select count(*) from public.hotels where status = 'pending'),
      'awaiting_review', (select count(*) from public.hotels h join public.hotel_setup s on s.hotel_id = h.id
                          where h.status = 'pending' and s.submitted_at is not null),
      'active', (select count(*) from public.hotels where status = 'active'),
      'suspended', (select count(*) from public.hotels where status = 'suspended'),
      'bookings_30d', (select count(distinct coalesce(b.hold_group::text, b.reference)) from public.bookings b
                       where b.status_id in (2, 3) and b.created_at >= v_since),
      'staff', (select count(distinct user_id) from public.memberships)),
    'organizations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'status', o.status, 'is_default', o.is_default, 'created_at', o.created_at,
        'owner', (select jsonb_build_object('id', u.id, 'email', u.email,
                    'name', coalesce(nullif(a.full_name, ''), u.raw_user_meta_data ->> 'full_name'))
                  from auth.users u left join public.admins a on a.id = u.id where u.id = o.owner_user_id),
        'members', (select count(*) from public.memberships m where m.organization_id = o.id),
        'properties', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', h.id, 'name', h.name, 'slug', h.slug, 'city', h.city, 'country', h.country,
            'status', h.status, 'created_at', h.created_at,
            'submitted_at', s.submitted_at,
            'problems', case when h.status = 'pending' then jsonb_array_length(app.setup_problems(h.id)) else 0 end,
            'rooms', (select count(*) from public.rooms r where r.hotel_id = h.id),
            'bookings_30d', (select count(distinct coalesce(b.hold_group::text, b.reference)) from public.bookings b
                             where b.hotel_id = h.id and b.status_id in (2, 3) and b.created_at >= v_since),
            'upcoming', (select count(distinct coalesce(b.hold_group::text, b.reference)) from public.bookings b
                         where b.hotel_id = h.id and b.status_id = 2 and b.check_out > current_date),
            'last_change', (select jsonb_build_object('to', e.to_status, 'from', e.from_status, 'reason', e.reason, 'at', e.created_at)
                            from public.property_status_events e where e.hotel_id = h.id
                            order by e.created_at desc, e.id limit 1)
          ) order by (h.status = 'pending' and s.submitted_at is not null) desc, h.name)
          from public.hotels h left join public.hotel_setup s on s.hotel_id = h.id
          where h.organization_id = o.id), '[]'::jsonb)
      ) order by o.is_default desc, o.created_at desc)
      from public.organizations o), '[]'::jsonb));
end;
$$;
revoke all on function public.admin_platform_overview() from public, anon;
grant execute on function public.admin_platform_overview() to authenticated, service_role;
