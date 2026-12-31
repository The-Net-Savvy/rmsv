-- Property types, and shortlets.
--
-- Roomsville is for hotels, guest houses, hostels and shortlets. What changes for a shortlet:
--   • hotels.property_type: chosen at sign-up or when a property is added. Owners may correct it while the property is
--     pending; after that only the super admin does (it decides which plans fit).
--   • Its own plans: basic, business and scale (prices in plan_prices), for organizations with only shortlets. A plan
--     limits properties, units and team members, and has or lacks features (app.plan_has): a website of its own,
--     calendar sync, analytics, an own domain. A trial has everything but the own domain.
--   • Without a website (Basic) the property is booked on Roomsville's marketplace: site_status says `website: false`
--     and its address forwards there.
--   • One sample apartment instead of a hotel's rooms, and bedrooms and bathrooms on room types.
--   • hotels.on_marketplace: listed on Roomsville's marketplace (live properties only). Off for the platform's own
--     default organization.
--   • custom_domains: a property's own domain. Its team asks, the super admin connects it by hand and marks it so.
--   • admin_unit_board (who is in which unit, day by day) and admin_unit_performance (occupancy and rate per unit).
--
-- Functions that existed before are replaced whole; what is new in each is only what this file describes.
-- Rollback: supabase/rollbacks/20261231090000_property_types_shortlets.down.sql

-- ---------------------------------------------------------------------------------------------------
-- What kind of property
-- ---------------------------------------------------------------------------------------------------
create function app.is_property_type(p text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p in ('hotel', 'shortlet', 'guest_house', 'hostel'), false)
$$;
grant execute on function app.is_property_type(text) to anon, authenticated, service_role;

alter table public.hotels
  add column property_type text not null default 'hotel' constraint hotels_property_type_check check (app.is_property_type(property_type)),
  add column on_marketplace boolean not null default true;
comment on column public.hotels.on_marketplace is 'Listed on Roomsville''s marketplace while it is live.';
update public.hotels h set on_marketplace = false from public.organizations o where o.id = h.organization_id and o.is_default;
create index hotels_marketplace_idx on public.hotels (property_type) where is_active and on_marketplace;

alter table public.room_types
  add column bedrooms smallint check (bedrooms between 0 and 20),
  add column bathrooms smallint check (bathrooms between 0 and 20);

-- The listing view gets the two new columns (its others stay as they were: no logo path or contact columns).
create or replace view public.hotels_full with (security_invoker = true) as
select
  h.id, h.slug, h.name, h.description, h.address, h.city, h.country, h.star_rating, h.cover_image, h.is_active, h.created_at,
  h.updated_at, h.is_featured, h.latitude, h.longitude, h.place_id, h.formatted_address, h.currency,
  r.rating,
  coalesce(r.review_count, 0) as review_count,
  p.min_price,
  p.max_price,
  coalesce(p.room_type_count, 0) as room_type_count,
  coalesce(r.rating_counts, '{"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}'::jsonb) as rating_counts,
  h.property_type,
  h.on_marketplace
from public.hotels h
left join lateral (
  select round(avg(rv.rating)::numeric, 1) as rating, count(*)::int as review_count,
         jsonb_build_object(
           '1', count(*) filter (where rv.rating = 1), '2', count(*) filter (where rv.rating = 2),
           '3', count(*) filter (where rv.rating = 3), '4', count(*) filter (where rv.rating = 4),
           '5', count(*) filter (where rv.rating = 5)) as rating_counts
  from public.reviews rv
  where rv.hotel_id = h.id and rv.status = 'approved'
) r on true
left join lateral (
  select min(rt.base_price) as min_price, max(rt.base_price) as max_price, count(*)::int as room_type_count
  from public.room_types rt
  where rt.hotel_id = h.id and rt.is_active
) p on true;

-- ---------------------------------------------------------------------------------------------------
-- Plans: shortlet plans, limits and features (mirrored by lib/plans.ts)
-- ---------------------------------------------------------------------------------------------------
alter table public.organizations drop constraint organizations_plan_check;
alter table public.organizations add constraint organizations_plan_check
  check (plan is null or plan in ('starter', 'group', 'basic', 'business', 'scale', 'enterprise'));
alter table public.plan_prices drop constraint plan_prices_plan_check;
alter table public.plan_prices add constraint plan_prices_plan_check check (plan in ('starter', 'group', 'basic', 'business', 'scale'));
alter table public.subscription_payments drop constraint subscription_payments_plan_check;
alter table public.subscription_payments add constraint subscription_payments_plan_check
  check (plan in ('starter', 'group', 'basic', 'business', 'scale'));
insert into public.plan_prices (plan, currency, monthly_amount) values
  ('basic', 'NGN', 7000), ('business', 'NGN', 18000), ('scale', 'NGN', 30000)
on conflict do nothing;

create function app.is_shortlet_plan(p_plan text) returns boolean
language sql immutable set search_path = '' as $$
  select coalesce(p_plan in ('basic', 'business', 'scale'), false)
$$;
create or replace function app.plan_property_limit(p_plan text) returns int
language sql immutable set search_path = '' as $$
  select case p_plan when 'starter' then 1 when 'group' then 5 when 'basic' then 1 when 'business' then 5 when 'scale' then 15 end
$$;
-- Units (switched-on rooms) across the organization's properties; null = no limit.
create function app.plan_unit_limit(p_plan text) returns int
language sql immutable set search_path = '' as $$
  select case p_plan when 'basic' then 1 when 'business' then 20 when 'scale' then 75 end
$$;
-- Team members besides the first owner; null = no limit.
create function app.plan_team_limit(p_plan text) returns int
language sql immutable set search_path = '' as $$
  select case p_plan when 'basic' then 0 when 'business' then 3 when 'scale' then 10 end
$$;
-- p_feature: website | calendar_sync | analytics | custom_domain. No plan (the platform's own organization) has them all.
create function app.plan_has(p_plan text, p_feature text) returns boolean
language sql immutable set search_path = '' as $$
  select case when p_plan = 'basic' then false
              when p_feature = 'custom_domain' then p_plan is null or p_plan in ('scale', 'enterprise')
              else true end
$$;
create function app.hotel_has(p_hotel uuid, p_feature text) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select case when o.subscription = 'trial' then p_feature <> 'custom_domain' else app.plan_has(o.plan, p_feature) end
                   from public.hotels h join public.organizations o on o.id = h.organization_id where h.id = p_hotel), false)
$$;
create function app.org_units(p_org uuid) returns int
language sql stable security definer set search_path = '' as $$
  select count(*)::int from public.rooms r join public.hotels h on h.id = r.hotel_id where h.organization_id = p_org and r.is_active
$$;
create function app.org_team(p_org uuid) returns int
language sql stable security definer set search_path = '' as $$
  select greatest(count(*)::int - 1, 0) from public.memberships m where m.organization_id = p_org
$$;
-- Only shortlets (and at least one): the organization is offered the shortlet plans.
create function app.org_is_shortlet(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(bool_and(h.property_type = 'shortlet'), false) from public.hotels h where h.organization_id = p_org
$$;
revoke all on function app.is_shortlet_plan(text), app.plan_unit_limit(text), app.plan_team_limit(text), app.plan_has(text, text),
  app.hotel_has(uuid, text), app.org_units(uuid), app.org_team(uuid), app.org_is_shortlet(uuid) from public, anon, authenticated;
-- admin_earnings runs as the caller and asks this about their own hotels.
grant execute on function app.hotel_has(uuid, text) to authenticated, service_role;

-- Adding a property: refused while locked, beyond the plan's limit, or when it isn't a shortlet on a shortlet plan.
create or replace function app.refuse_locked_property() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o public.organizations;
  v_limit int;
begin
  if app.is_super_admin() then
    return new;
  end if;
  if app.org_locked(new.organization_id) then
    raise exception 'Your subscription has ended: pay on Billing to add properties' using errcode = 'RVO10';
  end if;
  select * into o from public.organizations where id = new.organization_id;
  if o.subscription = 'active' and app.is_shortlet_plan(o.plan) and new.property_type <> 'shortlet' then
    raise exception 'The % plan is for shortlets only: move to Starter or Group on Billing, or talk to us', initcap(o.plan) using errcode = 'RVG05';
  end if;
  v_limit := app.plan_property_limit(o.plan);
  if o.subscription = 'active' and v_limit is not null
     and (select count(*) from public.hotels h where h.organization_id = new.organization_id) >= v_limit then
    raise exception '%', case o.plan when 'starter' then 'The Starter plan covers 1 property: move to the Group plan on Billing to add more'
                                     when 'basic' then 'The Basic plan covers 1 property: move to the Business plan on Billing to add more'
                                     when 'business' then 'The Business plan covers up to 5 properties: move to the Scale plan on Billing to add more'
                                     when 'scale' then 'The Scale plan covers up to 15 properties: talk to us about Enterprise'
                                     else 'The Group plan covers up to 5 properties: talk to us about Enterprise' end
      using errcode = 'RVG01';
  end if;
  return new;
end;
$$;

-- Units and team members beyond the plan. One at a time per organization, so two at once can't both take the last place.
create function app.limit_units() returns trigger
language plpgsql volatile security definer set search_path = '' as $$
declare
  o public.organizations;
  v_limit int;
begin
  if not new.is_active or (tg_op = 'UPDATE' and old.is_active) or app.is_super_admin() then
    return new;
  end if;
  select x.* into o from public.organizations x join public.hotels h on h.organization_id = x.id where h.id = new.hotel_id;
  v_limit := app.plan_unit_limit(o.plan);
  if o.subscription = 'active' and v_limit is not null then
    perform pg_advisory_xact_lock(hashtextextended('plan-units:' || o.id::text, 0));
    if app.org_units(o.id) >= v_limit then
      raise exception 'The % plan covers % unit%: %', initcap(o.plan), v_limit, case when v_limit = 1 then '' else 's' end,
        case o.plan when 'scale' then 'talk to us about Enterprise' when 'basic' then 'move to the Business plan on Billing to add more'
                    else 'move to the Scale plan on Billing to add more' end using errcode = 'RVG01';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.limit_units() from public, anon, authenticated;
create trigger limit_units before insert or update of is_active on public.rooms
  for each row execute function app.limit_units();

create function app.limit_team() returns trigger
language plpgsql volatile security definer set search_path = '' as $$
declare
  o public.organizations;
  v_limit int;
begin
  -- Changing someone's role goes through "insert … on conflict": they are on the team already.
  if app.is_super_admin() or exists (select 1 from public.memberships m where m.organization_id = new.organization_id and m.user_id = new.user_id) then
    return new;
  end if;
  select * into o from public.organizations where id = new.organization_id;
  v_limit := app.plan_team_limit(o.plan);
  if o.subscription = 'active' and v_limit is not null then
    perform pg_advisory_xact_lock(hashtextextended('plan-team:' || o.id::text, 0));
    if (select count(*) from public.memberships m where m.organization_id = o.id) > v_limit then
      raise exception '%', case o.plan when 'basic' then 'The Basic plan is for you alone: move to the Business plan on Billing to add your team'
        when 'business' then 'The Business plan includes 3 team members besides you: move to the Scale plan on Billing to add more'
        else 'The Scale plan includes 10 team members besides you: talk to us about Enterprise' end using errcode = 'RVG01';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function app.limit_team() from public, anon, authenticated;
create trigger limit_team before insert on public.memberships
  for each row execute function app.limit_team();

-- Correcting the type: owners and managers while it is pending, the super admin at any time. A shortlet plan stays shortlets only.
create function app.guard_property_type() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  o public.organizations;
begin
  if (select auth.uid()) is not null and not app.is_super_admin() and old.status <> 'pending' then
    raise exception 'The property type is fixed once a property is live: ask Roomsville to change it' using errcode = 'RVO14';
  end if;
  select * into o from public.organizations where id = new.organization_id;
  if new.property_type <> 'shortlet' and o.subscription = 'active' and app.is_shortlet_plan(o.plan) then
    raise exception 'The % plan is for shortlets only: change the plan first', initcap(o.plan) using errcode = 'RVG05';
  end if;
  return new;
end;
$$;
revoke all on function app.guard_property_type() from public, anon, authenticated;
create trigger guard_property_type before update of property_type on public.hotels
  for each row when (old.property_type is distinct from new.property_type) execute function app.guard_property_type();

-- ---------------------------------------------------------------------------------------------------
-- An own domain
-- ---------------------------------------------------------------------------------------------------
-- Kept without "www." (both spellings open the site).
create table public.custom_domains (
  hotel_id uuid primary key references public.hotels (id) on delete cascade,
  domain text not null unique check (length(domain) <= 253 and domain !~ '^www\.'
    and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]([a-z0-9-]{0,61}[a-z0-9])$'),
  status text not null default 'requested' check (status in ('requested', 'connected')),
  requested_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  connected_at timestamptz
);
create index custom_domains_requested_by_idx on public.custom_domains (requested_by);
alter table public.custom_domains enable row level security;
create policy "staff see their properties' own domain" on public.custom_domains
  for select to authenticated using (app.manages_hotel(hotel_id));
revoke all on public.custom_domains from anon, authenticated;
grant select on public.custom_domains to authenticated;
grant all on public.custom_domains to service_role;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled',
  'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden',
  'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending',
  'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending',
  'booking_updated', 'stay_completed', 'subscription_ending', 'subscription_ended', 'subscription_locked',
  'calendar_clash', 'calendar_failed', 'domain_requested', 'domain_connected'));

create function public.request_custom_domain(p_hotel uuid, p_domain text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_domain text := regexp_replace(regexp_replace(lower(btrim(coalesce(p_domain, ''))), '^https?://', ''), '^www\.|/.*$', '', 'g');
  h public.hotels;
  d public.custom_domains;
begin
  if not app.manages_hotel(p_hotel) then
    raise exception 'Property not found' using errcode = 'P0002';
  end if;
  if not app.edits_hotel(p_hotel) then
    raise exception 'Only an owner or manager sets the property''s own domain' using errcode = '42501';
  end if;
  if not app.hotel_has(p_hotel, 'custom_domain') then
    raise exception 'Your own domain is part of the Scale and Enterprise plans' using errcode = 'RVG05';
  end if;
  select * into h from public.hotels where id = p_hotel;
  if exists (select 1 from public.custom_domains x where x.domain = v_domain and x.hotel_id <> p_hotel) then
    raise exception '% is already used by another property', v_domain using errcode = 'RVO02';
  end if;
  begin
    insert into public.custom_domains as c (hotel_id, domain, requested_by) values (p_hotel, v_domain, (select auth.uid()))
    on conflict (hotel_id) do update set domain = excluded.domain, requested_by = excluded.requested_by,
      status = case when c.domain = excluded.domain then c.status else 'requested' end,
      connected_at = case when c.domain = excluded.domain then c.connected_at end
    returning * into d;
  exception
    when check_violation then
      raise exception 'Write the domain like yourname.com' using errcode = '22023';
    when unique_violation then
      raise exception '% is already used by another property', v_domain using errcode = 'RVO02';
  end;
  if d.status = 'requested' then
    perform app.notify_staff('domain_requested', null, null, 'A property wants its own domain', h.name || ' · ' || d.domain,
      '/dashboard/platform', 'db:custom_domains.requested', 'domain_requested:' || h.id || ':' || d.domain, jsonb_build_object('hotel_id', h.id));
  end if;
  return jsonb_build_object('domain', d.domain, 'status', d.status, 'connected_at', d.connected_at);
end;
$$;

create function public.remove_custom_domain(p_hotel uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if not app.edits_hotel(p_hotel) then
    raise exception 'Only an owner or manager removes the property''s own domain' using errcode = '42501';
  end if;
  delete from public.custom_domains where hotel_id = p_hotel;
end;
$$;

-- The super admin, after adding the domain to the hosting.
create function public.connect_custom_domain(p_hotel uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  d public.custom_domains;
  w record;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin connects domains' using errcode = '42501';
  end if;
  update public.custom_domains set status = 'connected', connected_at = coalesce(connected_at, now()) where hotel_id = p_hotel returning * into d;
  if not found then
    raise exception 'That property has not asked for a domain' using errcode = 'P0002';
  end if;
  for w in select m.user_id, h.name from public.hotels h join public.memberships m on m.organization_id = h.organization_id and m.role = 'owner'
           where h.id = p_hotel loop
    perform app.notify(w.user_id, 'staff', 'domain_connected', p_hotel, null, 'Your own domain is connected',
      'Guests can now open ' || w.name || ' at www.' || d.domain, '/dashboard/hotels/' || p_hotel, 'db:custom_domains.connected',
      'domain_connected:' || p_hotel || ':' || d.domain, '{}');
  end loop;
  return jsonb_build_object('domain', d.domain, 'status', d.status, 'connected_at', d.connected_at);
end;
$$;

-- Which property an own domain opens. Null when it isn't connected, or its plan no longer includes it.
create function public.site_by_domain(p_domain text) returns text
language sql stable security definer set search_path = '' as $$
  select h.slug from public.custom_domains d join public.hotels h on h.id = d.hotel_id
  where d.domain = regexp_replace(lower(btrim(p_domain)), '^www\.', '') and d.status = 'connected' and app.hotel_has(h.id, 'custom_domain')
$$;
revoke all on function public.request_custom_domain(uuid, text), public.remove_custom_domain(uuid), public.connect_custom_domain(uuid),
  public.site_by_domain(text) from public, anon, authenticated;
grant execute on function public.request_custom_domain(uuid, text), public.remove_custom_domain(uuid), public.connect_custom_domain(uuid)
  to authenticated, service_role;
grant execute on function public.site_by_domain(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- The units, day by day, and how each one does
-- ---------------------------------------------------------------------------------------------------
create function public.admin_unit_board(p_from date, p_days int default 14) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_to date;
begin
  if (select auth.uid()) is null or not app.is_admin() then
    raise exception 'Staff only' using errcode = '42501';
  end if;
  if p_from is null or p_days is null or p_days not between 1 and 62 then
    raise exception 'Ask for 1 to 62 days' using errcode = '22023';
  end if;
  v_to := p_from + p_days;
  return (
    with mine as materialized (select h.id, h.name from public.hotels h where app.manages_hotel(h.id)),
    units as materialized (
      select r.id, r.hotel_id, m.name as hotel_name, r.room_number, r.status::text as status, t.id as type_id, t.name as type_name
      from public.rooms r join mine m on m.id = r.hotel_id join public.room_types t on t.id = r.room_type_id
      where r.is_active and t.is_active
      order by m.name, t.name, r.room_number limit 200),
    stays as (
      select b.room_id, b.check_in as starts_on, b.check_out as ends_on, 'booking' as kind, b.id::text as booking_id, b.reference, b.guest_name as label, b.status
      from app.desk_bookings() b where b.status <> 'cancelled' and b.check_in < v_to and b.check_out > p_from
      union all
      select k.room_id, k.starts_on, k.ends_on, 'blocked', null, null, 'Blocked', null
      from public.room_blocks k join units u on u.id = k.room_id where k.starts_on < v_to and k.ends_on > p_from
      union all
      select e.room_id, e.starts_on, e.ends_on, 'outside', null, null, f.name, null
      from public.calendar_events e join units u on u.id = e.room_id join public.calendar_feeds f on f.id = e.feed_id
      where e.starts_on < v_to and e.ends_on > p_from)
    select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', u.id, 'room_type_id', u.type_id, 'hotel_id', u.hotel_id, 'hotel_name', u.hotel_name, 'name', u.room_number, 'type_name', u.type_name, 'status', u.status,
      'stays', coalesce((select jsonb_agg(to_jsonb(s) - 'room_id' order by s.starts_on, s.ends_on) from stays s where s.room_id = u.id), '[]'::jsonb))
      order by u.hotel_name, u.type_name, u.room_number), '[]'::jsonb)
    from units u);
end;
$$;

-- Nights sold in the period, and each stay's price spread evenly over its nights. Owners and managers, with analytics.
create function public.admin_unit_performance(p_from date, p_to date) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_from is null or p_to is null or p_to < p_from or p_to - p_from > 366 then
    raise exception 'Ask for a period of up to a year' using errcode = '22023';
  end if;
  return (
    with mine as materialized (
      select h.id, h.name, h.currency from public.hotels h where app.edits_hotel(h.id) and app.hotel_has(h.id, 'analytics')),
    sold as (
      select b.room_id, count(*)::int as stays,
             sum(least(b.check_out, p_to + 1) - greatest(b.check_in, p_from))::int as nights,
             sum(b.total * (least(b.check_out, p_to + 1) - greatest(b.check_in, p_from)) / (b.check_out - b.check_in)) as amount
      from public.bookings b join mine m on m.id = b.hotel_id
      where b.status_id in (2, 3) and b.check_out > b.check_in and b.check_in <= p_to and b.check_out > p_from
      group by b.room_id)
    select coalesce(jsonb_agg(jsonb_build_object(
      'room_id', r.id, 'hotel_id', m.id, 'hotel_name', m.name, 'name', r.room_number, 'type_name', t.name, 'currency', m.currency,
      'days', p_to - p_from + 1, 'nights', coalesce(s.nights, 0), 'stays', coalesce(s.stays, 0), 'amount', round(coalesce(s.amount, 0), 2))
      order by coalesce(s.nights, 0) desc, m.name, r.room_number), '[]'::jsonb)
    from public.rooms r join mine m on m.id = r.hotel_id join public.room_types t on t.id = r.room_type_id left join sold s on s.room_id = r.id
    where r.is_active);
end;
$$;
revoke all on function public.admin_unit_board(date, int), public.admin_unit_performance(date, date) from public, anon, authenticated;
grant execute on function public.admin_unit_board(date, int), public.admin_unit_performance(date, date) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Existing functions that learn about property types and plans
-- ---------------------------------------------------------------------------------------------------
-- Paying: which plan fits (shortlets only, properties, units, team, connected calendars).
CREATE OR REPLACE FUNCTION public.start_subscription_payment(p_organization uuid, p_plan text, p_months integer, p_provider text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o public.organizations;
  v_currency text;
  v_monthly numeric;
  v_count int;
  v_limit int;
  v_email text;
  p public.subscription_payments;
begin
  -- Owners by membership, so an owner whose organization is locked can still pay.
  if not app.is_member(p_organization, array['owner']::public.org_role[]) then
    raise exception 'Only the organization''s owners pay for its subscription' using errcode = '42501';
  end if;
  select * into o from public.organizations where id = p_organization;
  if o.is_default then
    raise exception 'The platform''s own organization has no subscription' using errcode = 'RVG03';
  end if;
  if p_plan is null or p_plan not in ('starter', 'group', 'basic', 'business', 'scale') then
    raise exception 'Choose one of the plans you can pay for here (Enterprise is agreed with us)' using errcode = '22023';
  end if;
  if app.is_shortlet_plan(p_plan) and exists (select 1 from public.hotels h where h.organization_id = p_organization and h.property_type <> 'shortlet') then
    raise exception 'The % plan is for shortlets only: choose Starter or Group', initcap(p_plan) using errcode = 'RVG05';
  end if;
  if p_months is null or p_months not in (1, 3, 6, 12) then
    raise exception 'Pay for 1, 3, 6 or 12 months' using errcode = '22023';
  end if;
  if p_provider is null or p_provider not in ('paystack', 'simulated') then
    raise exception 'Unknown payment provider' using errcode = '22023';
  end if;
  v_currency := app.org_currency(p_organization);
  select monthly_amount into v_monthly from public.plan_prices where plan = p_plan and currency = v_currency;
  if v_monthly is null then
    raise exception 'Online payment isn''t available in % yet: talk to us to subscribe', coalesce(v_currency, 'your currency')
      using errcode = 'RVG02';
  end if;
  v_limit := app.plan_property_limit(p_plan);
  select count(*) into v_count from public.hotels where organization_id = p_organization;
  if v_count > v_limit then
    raise exception 'The % plan covers % propert%, and you have %: choose a bigger plan', initcap(p_plan), v_limit,
      case when v_limit = 1 then 'y' else 'ies' end, v_count using errcode = 'RVG01';
  end if;
  v_limit := app.plan_unit_limit(p_plan);
  v_count := app.org_units(p_organization);
  if v_count > v_limit then
    raise exception 'The % plan covers % unit%, and you have %: choose a bigger plan, or switch off the units you don''t use', initcap(p_plan), v_limit,
      case when v_limit = 1 then '' else 's' end, v_count using errcode = 'RVG01';
  end if;
  v_limit := app.plan_team_limit(p_plan);
  v_count := app.org_team(p_organization);
  if v_count > v_limit then
    raise exception 'The % plan includes % team member% besides you, and you have %: choose a bigger plan, or remove someone in Team', initcap(p_plan),
      v_limit, case when v_limit = 1 then '' else 's' end, v_count using errcode = 'RVG01';
  end if;
  -- Dates from other sites would silently stop being kept in step, so they are disconnected knowingly first.
  if not app.plan_has(p_plan, 'calendar_sync') and exists (
    select 1 from public.calendar_feeds f join public.hotels h on h.id = f.hotel_id where h.organization_id = p_organization) then
    raise exception 'The % plan has no calendar sync: disconnect your calendars on the unit''s page first, or choose Business', initcap(p_plan) using errcode = 'RVG05';
  end if;
  if (select count(*) from public.subscription_payments s
      where s.organization_id = p_organization and s.created_at > now() - interval '1 hour') >= 20 then
    raise exception 'Too many payment attempts: wait a while and try again' using errcode = 'RVG04';
  end if;
  select email into v_email from auth.users where id = (select auth.uid());

  insert into public.subscription_payments (organization_id, organization_name, reference, plan, months, currency, monthly_amount,
    amount, amount_subunit, provider, started_by, payer_email)
  values (o.id, o.name, 'RVS-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20)), p_plan, p_months, v_currency,
    v_monthly, v_monthly * p_months, round(v_monthly * p_months * 100)::bigint, p_provider, (select auth.uid()), v_email)
  returning * into p;
  return to_jsonb(p) - 'started_by';
end;
$function$
;

-- Billing page: also units, team size and which plans the organization is offered.
CREATE OR REPLACE FUNCTION public.billing_overview()
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', o.id, 'name', o.name, 'subscription', o.subscription, 'plan', o.plan, 'trial_ends_at', o.trial_ends_at,
    'paid_until', o.paid_until, 'subscribed_at', o.subscribed_at,
    'grace_ends_at', case when o.subscription = 'active' and o.paid_until is not null
                          then o.paid_until + make_interval(days => app.config_int('billing_grace_days', 7)) end,
    'locked', app.subscription_locked(o.subscription, o.trial_ends_at, o.paid_until),
    'currency', app.org_currency(o.id),
    'properties', (select count(*) from public.hotels h where h.organization_id = o.id),
    'units', app.org_units(o.id), 'team', app.org_team(o.id),
    'plans', case when app.org_is_shortlet(o.id) then 'shortlet' else 'hotel' end,
    'prices', (select jsonb_object_agg(pp.plan, pp.monthly_amount) from public.plan_prices pp where pp.currency = app.org_currency(o.id)),
    'payments', coalesce((select jsonb_agg(to_jsonb(s) - 'started_by' order by s.created_at desc)
                          from (select * from public.subscription_payments x where x.organization_id = o.id and x.status <> 'pending'
                                order by x.created_at desc limit 24) s), '[]'::jsonb)
  ) order by o.name), '[]'::jsonb)
  from public.organizations o
  where not o.is_default
    and exists (select 1 from public.memberships m where m.organization_id = o.id and m.user_id = (select auth.uid()) and m.role = 'owner')
$function$
;

CREATE OR REPLACE FUNCTION public.admin_set_subscription(p_organization uuid, p_action text, p_plan text DEFAULT NULL::text, p_days integer DEFAULT NULL::integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  o public.organizations;
  w record;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin changes a subscription or trial' using errcode = '42501';
  end if;
  select * into o from public.organizations where id = p_organization for update;
  if not found then
    raise exception 'Organization not found' using errcode = 'P0002';
  end if;

  if p_action = 'activate' then
    if p_plan is null or p_plan not in ('starter', 'group', 'basic', 'business', 'scale', 'enterprise') then
      raise exception 'Pick a plan: starter, group, basic, business, scale or enterprise' using errcode = '22023';
    end if;
    if app.is_shortlet_plan(p_plan) and exists (select 1 from public.hotels h where h.organization_id = o.id and h.property_type <> 'shortlet') then
      raise exception 'The % plan is for shortlets only: % has other properties', initcap(p_plan), o.name using errcode = 'RVG05';
    end if;
    update public.organizations
    set subscription = 'active', plan = p_plan, subscribed_at = coalesce(subscribed_at, now()), removal_held_at = null
    where id = o.id returning * into o;
    for w in select m.user_id from public.memberships m where m.organization_id = o.id and m.role = 'owner' loop
      perform app.notify(w.user_id, 'staff', 'subscription_active', null, null, 'Your subscription is active',
        initcap(p_plan) || ' plan · your booking sites are open', '/dashboard', 'db:organizations.subscribed',
        'subscription_active:' || o.id || ':' || p_plan, jsonb_build_object('organization_id', o.id));
    end loop;
  elsif p_action = 'extend' then
    if o.is_default then
      raise exception 'The default organization can''t be put on a trial' using errcode = '22023';
    end if;
    if p_days is null or p_days not between 1 and 90 then
      raise exception 'Extend a trial by 1 to 90 days' using errcode = '22023';
    end if;
    update public.organizations
    set subscription = 'trial', plan = null, removal_held_at = null,
        trial_ends_at = greatest(coalesce(trial_ends_at, now()), now()) + make_interval(days => p_days)
    where id = o.id returning * into o;
  else
    raise exception 'Unknown action "%": use activate or extend', p_action using errcode = '22023';
  end if;

  return jsonb_build_object('id', o.id, 'subscription', o.subscription, 'plan', o.plan, 'trial_ends_at', o.trial_ends_at,
    'subscribed_at', o.subscribed_at, 'locked', app.org_locked(o.id));
end;
$function$
;

-- Sign-up and new properties: the property type.
CREATE OR REPLACE FUNCTION app.create_owner_signup()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name text := nullif(trim(meta ->> 'full_name'), '');
  v_org_name text := nullif(trim(meta ->> 'organization_name'), '');
  v_property text := nullif(trim(meta ->> 'property_name'), '');
  v_slug text := lower(nullif(trim(meta ->> 'slug'), ''));
  v_city text := nullif(trim(meta ->> 'city'), '');
  v_country text := nullif(trim(meta ->> 'country'), '');
  v_phone text := nullif(trim(meta ->> 'phone'), '');
  v_currency text := upper(coalesce(nullif(trim(meta ->> 'currency'), ''), 'USD'));
  v_type text := coalesce(nullif(trim(meta ->> 'property_type'), ''), 'hotel');
  v_problem text;
  v_org uuid;
begin
  if coalesce(meta ->> 'signup', '') <> 'owner' then
    return null;
  end if;
  if v_name is null or v_property is null or v_city is null or v_country is null then
    raise exception 'Your name, the property name, its city and country are needed' using errcode = '22023';
  end if;
  if length(v_name) > 120 or length(coalesce(v_org_name, '')) > 120 or length(v_property) > 120
     or length(v_city) > 80 or length(v_country) > 80 or length(coalesce(v_phone, '')) > 40 then
    raise exception 'One of the details is too long' using errcode = '22023';
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'The currency must be a 3-letter code like USD' using errcode = '22023';
  end if;
  if not app.is_property_type(v_type) then
    raise exception 'Choose what kind of property it is: hotel, shortlet, guest house or hostel' using errcode = '22023';
  end if;
  v_problem := app.slug_problem(v_slug);
  if v_problem = 'reserved' then
    raise exception 'The address "%" is reserved: choose another', v_slug using errcode = 'RVO01';
  elsif v_problem = 'taken' then
    raise exception 'The address "%" is already taken: choose another', v_slug using errcode = 'RVO02';
  elsif v_problem is not null then
    raise exception 'The address must be 3–63 lowercase letters, numbers and single hyphens' using errcode = '22023';
  end if;

  insert into public.organizations (name, owner_user_id)
  values (coalesce(v_org_name, v_property), new.id)
  returning id into v_org;
  insert into public.admins (id, email, full_name, role)
  values (new.id, coalesce(new.email, ''), v_name, 'hotel_admin');
  insert into public.memberships (user_id, organization_id, role, all_properties)
  values (new.id, v_org, 'owner', true);
  insert into public.hotels (slug, name, city, country, phone, currency, organization_id, status, property_type)
  values (v_slug, v_property, v_city, v_country, v_phone, v_currency, v_org, 'pending', v_type);
  return null;
end;
$function$
;

drop function public.create_property(uuid, text, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.create_property(p_organization uuid, p_name text, p_slug text, p_city text, p_country text, p_phone text DEFAULT NULL::text, p_currency text DEFAULT 'USD'::text, p_property_type text DEFAULT 'hotel'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_name text := nullif(trim(p_name), '');
  v_slug text := lower(nullif(trim(p_slug), ''));
  v_city text := nullif(trim(p_city), '');
  v_country text := nullif(trim(p_country), '');
  v_phone text := nullif(trim(p_phone), '');
  v_currency text := upper(coalesce(nullif(trim(p_currency), ''), 'USD'));
  v_problem text;
  v_id uuid;
  v_constraint text;
begin
  if p_organization is null or not exists (select 1 from public.organizations o where o.id = p_organization) then
    raise exception 'That organization does not exist' using errcode = 'P0002';
  end if;
  if not app.owns_organization(p_organization) then
    raise exception 'Only an owner of this organization can add a property' using errcode = '42501';
  end if;
  if v_name is null or v_city is null or v_country is null then
    raise exception 'The property name, its city and country are needed' using errcode = '22023';
  end if;
  if length(v_name) > 120 or length(v_city) > 80 or length(v_country) > 80 or length(coalesce(v_phone, '')) > 40 then
    raise exception 'One of the details is too long' using errcode = '22023';
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'The currency must be a 3-letter code like USD' using errcode = '22023';
  end if;
  if not app.is_property_type(p_property_type) then
    raise exception 'Choose what kind of property it is: hotel, shortlet, guest house or hostel' using errcode = '22023';
  end if;
  v_problem := app.slug_problem(v_slug);
  if v_problem = 'reserved' then
    raise exception 'The address "%" is reserved: choose another', v_slug using errcode = 'RVO01';
  elsif v_problem = 'taken' then
    raise exception 'The address "%" is already taken: choose another', v_slug using errcode = 'RVO02';
  elsif v_problem is not null then
    raise exception 'The address must be 3–63 lowercase letters, numbers and single hyphens' using errcode = '22023';
  end if;
  -- Hotel names are unique on Roomsville (hotels_name_key, any case): say so, and how to tell branches apart.
  if exists (select 1 from public.hotels h where lower(h.name) = lower(v_name)) then
    raise exception 'There is already a property called "%": add the branch or area to the name, like "% Ikeja"', v_name, v_name
      using errcode = 'RVO09';
  end if;
  -- A brake on half-finished properties: at most 5 that were started and not yet submitted for review.
  if (select count(*) from public.hotels h join public.hotel_setup s on s.hotel_id = h.id
      where h.organization_id = p_organization and h.status = 'pending' and s.submitted_at is null) >= 5 then
    raise exception 'You have 5 properties still being set up: finish and submit one before adding another'
      using errcode = 'RVO08';
  end if;

  begin
    insert into public.hotels (slug, name, city, country, phone, currency, organization_id, status, property_type)
    values (v_slug, v_name, v_city, v_country, v_phone, v_currency, p_organization, 'pending', p_property_type)
    returning id into v_id;
  exception when unique_violation then
    -- Someone took the address (or the name) between the check and the insert.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'hotels_name_key' then
      raise exception 'There is already a property called "%"', v_name using errcode = 'RVO09';
    end if;
    raise exception 'The address "%" is already taken: choose another', v_slug using errcode = 'RVO02';
  end;

  -- Owners always cover every property of their organization (memberships_owner_all_properties), so they see it at once.
  return jsonb_build_object('id', v_id, 'slug', v_slug, 'name', v_name, 'organization_id', p_organization, 'status', 'pending', 'property_type', p_property_type);
end;
$function$
;
revoke all on function public.create_property(uuid, text, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_property(uuid, text, text, text, text, text, text, text) to authenticated, service_role;

drop function public.register_hotel(text, text, text, text, text, text);
CREATE OR REPLACE FUNCTION public.register_hotel(p_name text, p_slug text, p_city text, p_country text, p_phone text DEFAULT NULL::text, p_currency text DEFAULT 'NGN'::text, p_property_type text DEFAULT 'hotel'::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_org uuid;
  v_hotel jsonb;
  r public.hotel_registrations;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin registers hotels' using errcode = '42501';
  end if;
  if length(v_name) not between 2 and 120 then
    raise exception 'Give the hotel''s name (2 to 120 characters)' using errcode = '22023';
  end if;
  insert into public.organizations (name, awaiting_owner) values (v_name, true) returning id into v_org;
  -- Every other check (address, unique name, currency…) and the sample rooms, exactly as for an owner's own property.
  v_hotel := public.create_property(v_org, v_name, p_slug, p_city, p_country, p_phone, p_currency, p_property_type);
  insert into public.hotel_registrations (hotel_id, created_by) values ((v_hotel ->> 'id')::uuid, (select auth.uid())) returning * into r;
  return v_hotel || jsonb_build_object('code', r.code, 'link_expires_at', r.link_expires_at);
end;
$function$
;
revoke all on function public.register_hotel(text, text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.register_hotel(text, text, text, text, text, text, text) to authenticated, service_role;

-- Sample data and the setup checklist, in a shortlet's words.
CREATE OR REPLACE FUNCTION app.seed_sample_property()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- A shortlet starts with one apartment to edit, not a hotel's floors of rooms.
  if new.property_type = 'shortlet' then
    insert into public.room_types (hotel_id, name, description, base_price, max_adults, max_children, beds, bedrooms, bathrooms, size_sqm, is_sample)
    values (new.id, 'Two-bedroom apartment', 'A furnished apartment with a living room, an equipped kitchen, air conditioning and fast wifi. Yours alone for the stay.',
            p.deluxe, 4, 2, '2 queen beds', 2, 2, 85, true)
    returning id into v_standard;
    insert into public.rooms (hotel_id, room_type_id, room_number, floor, is_sample) values (new.id, v_standard, 'Unit 1', null, true);
    insert into public.services (hotel_id, name, description, price, pricing, is_sample) values
      (new.id, 'Extra cleaning', 'A mid-stay clean with fresh towels and bed linen.', p.breakfast * 2, 'per_booking', true),
      (new.id, 'Airport pickup', 'A driver meets you at the airport and brings you to the apartment.', p.pickup, 'per_booking', true);
    update public.hotel_settings
    set cancellation_policy = 'Free cancellation up to 48 hours before check-in. After that, the first night is charged. '
                           || 'If you don''t arrive, the whole stay is charged.'
    where hotel_id = new.id and btrim(cancellation_policy) = '';
    insert into public.hotel_setup (hotel_id, sample_policy) values (new.id, true)
    on conflict (hotel_id) do update set sample_policy = true;
    perform set_config('app.seeding_samples', '', true);
    return null;
  end if;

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
$function$
;

CREATE OR REPLACE FUNCTION app.setup_problems(p_hotel uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with h as (select * from public.hotels where id = p_hotel),
  w as (select case when h.property_type = 'shortlet' then 'unit' else 'room' end as u,
               case when h.property_type = 'shortlet' then 'unit names' else 'room numbers' end as names from h),
  types as (select t.* from public.room_types t where t.hotel_id = p_hotel and t.is_active),
  p as (
    select 1 as step, 1 as ord, 'Describe the property in a sentence or two (at least 30 characters)' as message
      from h where length(btrim(h.description)) < 30
    union all
    select 1, 2, 'Add the street address' from h where btrim(h.address) = ''
    union all
    select 2, 1, 'Add at least one ' || w.u || ' type guests can book' from w where not exists (select 1 from types)
    union all
    select 2, 2, 'Check the sample ' || w.u || ' types: edit them to match your property, keep them, or remove them'
      from w where exists (select 1 from types t where t.is_sample)
    union all
    select 3, row_number() over (order by t.name)::int, 'Add at least one ' || w.u || ' to ' || t.name
      from types t cross join w
      where not exists (select 1 from public.rooms r where r.room_type_id = t.id and r.is_active)
    union all
    select 3, 1000, 'Check the sample ' || w.u || 's: rename them to your ' || w.names || ', keep them, or remove them'
      from w where exists (select 1 from public.rooms r join types t on t.id = r.room_type_id where r.is_sample and r.is_active)
    union all
    select 4, row_number() over (order by t.name)::int, 'Set a nightly price for ' || t.name
      from types t where t.base_price <= 0
    union all
    select 4, 1000, 'Check the sample extras (' || case when w.u = 'unit' then 'extra cleaning' else 'breakfast' end || ', airport pickup): edit their prices, keep them, or remove them'
      from w where exists (select 1 from public.services s where s.hotel_id = p_hotel and s.is_active and s.is_sample)
    union all
    select 5, 1, 'Write the cancellation policy guests will see'
      from public.hotel_settings s where s.hotel_id = p_hotel and btrim(s.cancellation_policy) = ''
    union all
    select 5, 2, 'Check the sample cancellation policy: edit it to match yours, or keep it'
      from public.hotel_setup u join public.hotel_settings s on s.hotel_id = u.hotel_id
      where u.hotel_id = p_hotel and u.sample_policy and btrim(s.cancellation_policy) <> ''
  )
  select coalesce(jsonb_agg(jsonb_build_object('step', step, 'message', message) order by step, ord), '[]'::jsonb) from p
$function$
;

-- A property's address: what it is, and whether its plan includes a website.
CREATE OR REPLACE FUNCTION public.site_status(p_slug text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id),
    'property_type', h.property_type, 'website', app.hotel_has(h.id, 'website'),
    'logo_url', h.logo_url, 'logo_path', h.logo_path,
    'properties', coalesce((
      select jsonb_agg(jsonb_build_object('slug', o.slug, 'name', o.name, 'logo_url', o.logo_url, 'logo_path', o.logo_path) order by o.name)
      from public.hotels o
      where o.organization_id = h.organization_id and app.hotel_is_public(o.id)), '[]'::jsonb))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$function$
;

-- Calendar sync and analytics follow the plan. A link other sites already read keeps working.
CREATE OR REPLACE FUNCTION app.limit_calendar_feeds()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if not app.hotel_has(new.hotel_id, 'calendar_sync') then
    raise exception 'Calendar sync is part of the Business plan: change your plan on Billing to connect other sites' using errcode = 'RVG05';
  end if;
  perform app.lock_room(new.room_id);
  if (select count(*) from public.calendar_feeds f where f.room_id = new.room_id) >= 5 then
    raise exception 'A room can follow at most 5 calendars: remove one first' using errcode = 'RVI01';
  end if;
  return new;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.room_calendar_link(p_room uuid, p_renew boolean DEFAULT false)
 RETURNS text
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_hotel uuid;
  v_token text;
begin
  select r.hotel_id into v_hotel from public.rooms r where r.id = p_room;
  if v_hotel is null or not app.manages_hotel(v_hotel) then
    raise exception 'Room not found (or it belongs to a hotel you do not manage)' using errcode = 'P0002';
  end if;
  if not app.edits_hotel(v_hotel) then
    raise exception 'Only owners and managers share a room''s calendar' using errcode = '42501';
  end if;
  if not app.hotel_has(v_hotel, 'calendar_sync') and not exists (select 1 from public.room_calendar_links x where x.room_id = p_room) then
    raise exception 'Calendar sync is part of the Business plan: change your plan on Billing to connect other sites' using errcode = 'RVG05';
  end if;
  insert into public.room_calendar_links as l (room_id, hotel_id, token)
  values (p_room, v_hotel, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (room_id) do update set
    token = case when p_renew then excluded.token else l.token end,
    created_at = case when p_renew then now() else l.created_at end,
    last_read_at = case when p_renew then null else l.last_read_at end
  returning l.token into v_token;
  return v_token;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.admin_earnings(p_from date, p_to date, p_hotel uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
begin
  if (p_hotel is not null and app.manages_hotel(p_hotel) and not app.edits_hotel(p_hotel))
     or (p_hotel is null and exists (select 1 from public.hotels h where app.manages_hotel(h.id) and not app.edits_hotel(h.id))) then
    raise exception 'Earnings are for owners and managers' using errcode = '42501';
  end if;
  if not app.is_super_admin() and (
       (p_hotel is not null and app.manages_hotel(p_hotel) and not app.hotel_has(p_hotel, 'analytics'))
       or (p_hotel is null and exists (select 1 from public.hotels h where app.manages_hotel(h.id))
           and not exists (select 1 from public.hotels h where app.manages_hotel(h.id) and app.hotel_has(h.id, 'analytics')))) then
    raise exception 'Analytics is part of the Business plan: change your plan on Billing to see it' using errcode = 'RVG05';
  end if;
  return app.earnings_report(p_from, p_to, p_hotel);
end;
$function$
;

-- Platform panel: each property's type and own domain.
CREATE OR REPLACE FUNCTION public.admin_platform_overview()
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
      'staff', (select count(distinct user_id) from public.memberships),
      'on_trial', (select count(*) from public.organizations where subscription = 'trial' and trial_ends_at > now()),
      'trial_ended', (select count(*) from public.organizations where subscription = 'trial' and trial_ends_at <= now()),
      'payment_due', (select count(*) from public.organizations where subscription = 'active' and paid_until <= now())),
    'organizations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'status', o.status, 'is_default', o.is_default, 'created_at', o.created_at,
        'subscription', o.subscription, 'plan', o.plan, 'trial_ends_at', o.trial_ends_at, 'subscribed_at', o.subscribed_at,
        'removal_held_at', o.removal_held_at, 'paid_until', o.paid_until,
        'locked', app.subscription_locked(o.subscription, o.trial_ends_at, o.paid_until),
        'owner', (select jsonb_build_object('id', u.id, 'email', u.email,
                    'name', coalesce(nullif(a.full_name, ''), u.raw_user_meta_data ->> 'full_name'))
                  from auth.users u left join public.admins a on a.id = u.id where u.id = o.owner_user_id),
        'members', (select count(*) from public.memberships m where m.organization_id = o.id),
        'properties', coalesce((
          select jsonb_agg(jsonb_build_object(
            'id', h.id, 'name', h.name, 'slug', h.slug, 'city', h.city, 'country', h.country,
            'status', h.status, 'created_at', h.created_at, 'property_type', h.property_type,
            'custom_domain', (select jsonb_build_object('domain', d.domain, 'status', d.status) from public.custom_domains d where d.hotel_id = h.id),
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
$function$
;
