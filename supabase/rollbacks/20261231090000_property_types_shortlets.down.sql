-- Rollback of 20261231090000_property_types_shortlets.sql. Every property becomes a hotel again (its type, marketplace switch,
-- bedrooms, bathrooms and own domain are lost). It refuses while an organization is on a shortlet plan or a shortlet payment
-- exists: move those first, so nobody's paid time or money record is changed here.
do $$ begin
  if exists (select 1 from public.organizations where plan in ('basic', 'business', 'scale'))
     or exists (select 1 from public.subscription_payments where plan in ('basic', 'business', 'scale')) then
    raise exception 'Organizations are on shortlet plans (or have paid for one): move them before rolling back';
  end if;
end $$;

drop trigger guard_property_type on public.hotels;
drop trigger limit_units on public.rooms;
drop trigger limit_team on public.memberships;
drop function app.guard_property_type();
drop function app.limit_units();
drop function app.limit_team();
drop function public.admin_unit_board(date, int);
drop function public.admin_unit_performance(date, date);
drop function public.request_custom_domain(uuid, text);
drop function public.remove_custom_domain(uuid);
drop function public.connect_custom_domain(uuid);
drop function public.site_by_domain(text);
drop function public.create_property(uuid, text, text, text, text, text, text, text);
drop function public.register_hotel(text, text, text, text, text, text, text);
drop table public.custom_domains;

delete from public.notifications where kind in ('domain_requested', 'domain_connected');
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled',
  'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden',
  'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending',
  'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending',
  'booking_updated', 'stay_completed', 'subscription_ending', 'subscription_ended', 'subscription_locked',
  'calendar_clash', 'calendar_failed'));

-- The functions as they were.
CREATE OR REPLACE FUNCTION app.refuse_locked_property()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_limit := app.plan_property_limit(o.plan);
  if o.subscription = 'active' and v_limit is not null
     and (select count(*) from public.hotels h where h.organization_id = new.organization_id) >= v_limit then
    raise exception '%', case o.plan when 'starter' then 'The Starter plan covers 1 property: move to the Group plan on Billing to add more'
                                     else 'The Group plan covers up to 5 properties: talk to us about Enterprise' end
      using errcode = 'RVG01';
  end if;
  return new;
end;
$function$
;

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
  if p_plan is null or p_plan not in ('starter', 'group') then
    raise exception 'Choose the Starter or Group plan (Enterprise is agreed with us)' using errcode = '22023';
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
    if p_plan is null or p_plan not in ('starter', 'group', 'enterprise') then
      raise exception 'Pick a plan: starter, group or enterprise' using errcode = '22023';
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
  insert into public.hotels (slug, name, city, country, phone, currency, organization_id, status)
  values (v_slug, v_property, v_city, v_country, v_phone, v_currency, v_org, 'pending');
  return null;
end;
$function$
;

CREATE OR REPLACE FUNCTION public.create_property(p_organization uuid, p_name text, p_slug text, p_city text, p_country text, p_phone text DEFAULT NULL::text, p_currency text DEFAULT 'USD'::text)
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
    insert into public.hotels (slug, name, city, country, phone, currency, organization_id, status)
    values (v_slug, v_name, v_city, v_country, v_phone, v_currency, p_organization, 'pending')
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
  return jsonb_build_object('id', v_id, 'slug', v_slug, 'name', v_name, 'organization_id', p_organization, 'status', 'pending');
end;
$function$
;

CREATE OR REPLACE FUNCTION public.register_hotel(p_name text, p_slug text, p_city text, p_country text, p_phone text DEFAULT NULL::text, p_currency text DEFAULT 'NGN'::text)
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
  v_hotel := public.create_property(v_org, v_name, p_slug, p_city, p_country, p_phone, p_currency);
  insert into public.hotel_registrations (hotel_id, created_by) values ((v_hotel ->> 'id')::uuid, (select auth.uid())) returning * into r;
  return v_hotel || jsonb_build_object('code', r.code, 'link_expires_at', r.link_expires_at);
end;
$function$
;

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
$function$
;

CREATE OR REPLACE FUNCTION public.site_status(p_slug text)
 RETURNS jsonb
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  select jsonb_build_object(
    'slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id),
    'logo_url', h.logo_url, 'logo_path', h.logo_path,
    'properties', coalesce((
      select jsonb_agg(jsonb_build_object('slug', o.slug, 'name', o.name, 'logo_url', o.logo_url, 'logo_path', o.logo_path) order by o.name)
      from public.hotels o
      where o.organization_id = h.organization_id and app.hotel_is_public(o.id)), '[]'::jsonb))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$function$
;

CREATE OR REPLACE FUNCTION app.limit_calendar_feeds()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  perform app.lock_room(new.room_id);
  if (select count(*) from public.calendar_feeds f where f.room_id = new.room_id) >= 5 then
    raise exception 'A room can follow at most 5 calendars: remove one first' using errcode = 'RVI01';
  end if;
  return new;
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
  return app.earnings_report(p_from, p_to, p_hotel);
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
$function$
;

CREATE OR REPLACE FUNCTION app.plan_property_limit(p_plan text)
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  select case p_plan when 'starter' then 1 when 'group' then 5 end
$function$
;

revoke all on function public.create_property(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_property(uuid, text, text, text, text, text, text) to authenticated, service_role;
revoke all on function public.register_hotel(text, text, text, text, text, text) from public, anon, authenticated;
grant execute on function public.register_hotel(text, text, text, text, text, text) to authenticated, service_role;

drop function app.hotel_has(uuid, text);
drop function app.plan_has(text, text);
drop function app.plan_unit_limit(text);
drop function app.plan_team_limit(text);
drop function app.org_units(uuid);
drop function app.org_team(uuid);
drop function app.org_is_shortlet(uuid);
drop function app.is_shortlet_plan(text);

delete from public.plan_prices where plan in ('basic', 'business', 'scale');
alter table public.plan_prices drop constraint plan_prices_plan_check;
alter table public.plan_prices add constraint plan_prices_plan_check check (plan in ('starter', 'group'));
alter table public.subscription_payments drop constraint subscription_payments_plan_check;
alter table public.subscription_payments add constraint subscription_payments_plan_check check (plan in ('starter', 'group'));
alter table public.organizations drop constraint organizations_plan_check;
alter table public.organizations add constraint organizations_plan_check check (plan is null or plan in ('starter', 'group', 'enterprise'));

drop view public.hotels_full;
create view public.hotels_full with (security_invoker = true) as
select
  h.id, h.slug, h.name, h.description, h.address, h.city, h.country, h.star_rating, h.cover_image, h.is_active, h.created_at,
  h.updated_at, h.is_featured, h.latitude, h.longitude, h.place_id, h.formatted_address, h.currency,
  r.rating, coalesce(r.review_count, 0) as review_count, p.min_price, p.max_price, coalesce(p.room_type_count, 0) as room_type_count,
  coalesce(r.rating_counts, '{"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}'::jsonb) as rating_counts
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
revoke all on public.hotels_full from anon, authenticated;
grant select on public.hotels_full to anon, authenticated;
grant all on public.hotels_full to service_role;

alter table public.room_types drop column bedrooms, drop column bathrooms;
alter table public.hotels drop column property_type, drop column on_marketplace;
drop function app.is_property_type(text);
