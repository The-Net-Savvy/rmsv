-- Stage 18.10: the free trial.
--
-- A hotel that signs up starts a free trial (app_config trial_days, 7). Its organization is "trial" until the super
-- admin marks it subscribed. When the trial ends the organization is locked, worked out from the clock (no job needed):
-- its booking sites stop taking bookings and show as paused, it drops out of the public catalogue, and its staff lose
-- access to its properties (app.user_hotel_role answers nothing) until it subscribes. The super admin is never locked.
--
-- sweep_trials (service role, run by the Edge Function's queue runner) emails the owners before the trial ends, when it
-- ends and before removal, and, trial_grace_days (7) after the end, removes the organization: each property with no
-- bookings and no money records is deleted with everything that hangs off it. A property with any booking or payment
-- is kept (still locked) and the super admin is told once (trial_removal_held). An organization left with no properties
-- is deleted; the owners whose only organization it was are returned so the Edge Function can delete their accounts.
--
-- Organizations that existed before this migration, and the default organization, are subscribed ("active") and are
-- never locked or removed. Only the super admin changes a subscription or trial (admin_set_subscription).
--
-- Rollback: supabase/rollbacks/20261211235500_property_trial.down.sql

-- ---------------------------------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------------------------------
alter table public.app_config drop constraint app_config_known_values;
alter table public.app_config add constraint app_config_known_values check (
  (key not in ('online_payments', 'owner_signup') or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
  and (key not in ('trial_days', 'trial_grace_days')
       or (jsonb_typeof(value) = 'number' and (value)::numeric between 1 and 90 and (value)::numeric = trunc((value)::numeric)))
);

insert into public.app_config (key, value, description) values
  ('trial_days', '7', 'Days a new hotel organization may use Roomsville free before it must subscribe (1-90).'),
  ('trial_grace_days', '7', 'Days a locked, unsubscribed organization is kept before its properties are removed (1-90).')
on conflict (key) do nothing;

create function app.config_int(p_key text, p_default int) returns int
language sql stable security definer set search_path = '' as $$
  select coalesce((select (value #>> '{}')::int from public.app_config where key = p_key), p_default)
$$;
revoke all on function app.config_int(text, int) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Organizations: subscription and trial
-- ---------------------------------------------------------------------------------------------------
alter table public.organizations
  add column subscription text not null default 'active' check (subscription in ('trial', 'active')),
  add column trial_ends_at timestamptz,
  add column plan text check (plan is null or plan in ('starter', 'group', 'enterprise')),
  add column subscribed_at timestamptz,
  add column removal_held_at timestamptz,
  add constraint organizations_trial_has_end check (subscription <> 'trial' or trial_ends_at is not null);
-- Existing organizations stay subscribed (above); new ones start on a trial.
alter table public.organizations alter column subscription set default 'trial';
create index organizations_trial_idx on public.organizations (trial_ends_at) where subscription = 'trial';
grant select (subscription, trial_ends_at, plan, subscribed_at, removal_held_at) on public.organizations to authenticated;

create function app.start_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_default then
    new.subscription := 'active';
  end if;
  if new.subscription = 'trial' and new.trial_ends_at is null then
    new.trial_ends_at := now() + make_interval(days => app.config_int('trial_days', 7));
  end if;
  return new;
end;
$$;
revoke all on function app.start_trial() from public, anon, authenticated;
create trigger start_trial before insert on public.organizations
  for each row execute function app.start_trial();

create function app.protect_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.subscription, new.trial_ends_at, new.plan, new.subscribed_at, new.removal_held_at)
       is distinct from (old.subscription, old.trial_ends_at, old.plan, old.subscribed_at, old.removal_held_at)
     and (select auth.uid()) is not null and not app.is_super_admin() then
    raise exception 'Only the super admin changes a subscription or trial' using errcode = '42501';
  end if;
  if new.is_default and new.subscription = 'trial' then
    raise exception 'The default organization can''t be put on a trial' using errcode = '22023';
  end if;
  return new;
end;
$$;
revoke all on function app.protect_subscription() from public, anon, authenticated;
create trigger protect_subscription before update on public.organizations
  for each row execute function app.protect_subscription();

create function app.org_locked(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organizations o
                 where o.id = p_org and o.subscription = 'trial' and o.trial_ends_at <= now())
$$;
revoke all on function app.org_locked(uuid) from public, anon, authenticated;

create function app.hotel_locked(p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hotels h join public.organizations o on o.id = h.organization_id
                 where h.id = p_hotel and o.subscription = 'trial' and o.trial_ends_at <= now())
$$;
revoke all on function app.hotel_locked(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- What a lock does
-- ---------------------------------------------------------------------------------------------------
-- Staff of a locked organization have no role in its properties (so no access through RLS); the super admin keeps hers.
create or replace function app.user_hotel_role(p_user uuid, p_hotel uuid) returns public.org_role
language sql stable security definer set search_path = '' as $$
  select case
    when p_user is null then null
    when exists (select 1 from public.admins a where a.id = p_user and a.role = 'main_admin') then 'owner'::public.org_role
    else (
      select m.role
      from public.hotels h
      join public.organizations o on o.id = h.organization_id
      join public.memberships m on m.organization_id = h.organization_id and m.user_id = p_user
      join public.admins a on a.id = p_user
      where h.id = p_hotel
        and not (o.subscription = 'trial' and o.trial_ends_at <= now())
        and (m.all_properties
             or exists (select 1 from public.membership_hotels mh where mh.user_id = p_user and mh.hotel_id = h.id))
    )
  end
$$;

-- Locked properties leave the public catalogue.
create or replace function app.hotel_is_public(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hotels where id = hotel and is_active) and not app.hotel_locked(hotel)
$$;

-- The booking site says it is paused.
create or replace function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;

-- No new holds or bookings (online or at the desk), and no new properties, while locked.
create function app.refuse_locked_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if app.hotel_locked(new.hotel_id) then
    raise exception 'This property''s free trial has ended, so it isn''t taking bookings' using errcode = 'RVO10';
  end if;
  return new;
end;
$$;
revoke all on function app.refuse_locked_booking() from public, anon, authenticated;
create trigger refuse_locked_booking before insert on public.bookings
  for each row execute function app.refuse_locked_booking();

create function app.refuse_locked_property() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if app.org_locked(new.organization_id) and not app.is_super_admin() then
    raise exception 'Your free trial has ended: subscribe to add properties' using errcode = 'RVO10';
  end if;
  return new;
end;
$$;
revoke all on function app.refuse_locked_property() from public, anon, authenticated;
create trigger refuse_locked_property before insert on public.hotels
  for each row execute function app.refuse_locked_property();

-- ---------------------------------------------------------------------------------------------------
-- Emails and notifications about the trial
-- ---------------------------------------------------------------------------------------------------
alter table public.email_outbox
  add column organization_id uuid references public.organizations (id) on delete set null,
  alter column hotel_id drop not null,
  alter column booking_reference drop not null,
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed')),
  add constraint email_outbox_subject_check check (case
    when kind like 'trial\_%' then booking_reference is null
    else hotel_id is not null and booking_reference is not null end);
create index email_outbox_org_idx on public.email_outbox (organization_id) where organization_id is not null;

-- Returns how many emails were queued (0 when this one was queued before).
create function app.queue_org_email(p_kind text, p_key text, p_org uuid, p_to text, p_payload jsonb) returns int
language sql volatile security definer set search_path = '' as $$
  with ins as (
    insert into public.email_outbox (kind, dedupe_key, organization_id, to_email, payload)
    select p_kind, p_key, p_org, lower(trim(p_to)), coalesce(p_payload, '{}')
    where p_to is not null and trim(p_to) ~ '^[^@\s]+@[^@\s]+$'
    on conflict (dedupe_key) do nothing
    returning 1
  )
  select count(*)::int from ins
$$;
revoke all on function app.queue_org_email(text, text, uuid, text, jsonb) from public, anon, authenticated;

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed',
  'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved',
  'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active'));

-- ---------------------------------------------------------------------------------------------------
-- The sweep (service role only)
-- ---------------------------------------------------------------------------------------------------
create function public.sweep_trials(p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_grace interval := make_interval(days => app.config_int('trial_grace_days', 7));
  o record;
  h record;
  w record;
  v_payload jsonb;
  v_stamp text;
  v_kept boolean;
  v_owners uuid[];
  v_out jsonb := jsonb_build_object('reminded', 0, 'ended', 0, 'warned', 0, 'held', 0, 'removed', 0);
  v_removed_hotels uuid[] := '{}';
  v_removed_owners uuid[] := '{}';
  v_n int;
begin
  for o in
    select * from public.organizations
    where subscription = 'trial' and not is_default and trial_ends_at <= now() + interval '2 days'
    order by trial_ends_at
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  loop
    -- A new trial end (an extension) gets its own reminders.
    v_stamp := o.id::text || ':' || extract(epoch from o.trial_ends_at)::bigint::text;
    v_payload := jsonb_build_object(
      'organization', o.name, 'trial_ends_at', o.trial_ends_at, 'removal_at', o.trial_ends_at + v_grace,
      'properties', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'slug', x.slug) order by x.name)
                              from public.hotels x where x.organization_id = o.id), '[]'::jsonb));
    select coalesce(array_agg(m.user_id), '{}') into v_owners
    from public.memberships m where m.organization_id = o.id and m.role = 'owner';

    if o.trial_ends_at > now() then
      v_n := 0;
      for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
        v_n := v_n + app.queue_org_email('trial_ending', 'trial_ending:' || v_stamp || ':' || w.id, o.id, w.email, v_payload);
        perform app.notify(w.id, 'staff', 'trial_ending', null, null, 'Your free trial ends soon',
          'Subscribe before ' || to_char(o.trial_ends_at at time zone 'UTC', 'DD Mon YYYY HH24:MI') || ' UTC to keep your booking site open.',
          '/dashboard', 'job:trials.sweep', 'trial_ending:' || v_stamp, jsonb_build_object('organization_id', o.id));
      end loop;
      v_out := jsonb_set(v_out, '{reminded}', to_jsonb((v_out ->> 'reminded')::int + v_n));

    elsif now() < o.trial_ends_at + v_grace then
      v_n := 0;
      for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
        v_n := v_n + app.queue_org_email('trial_ended', 'trial_ended:' || v_stamp || ':' || w.id, o.id, w.email, v_payload);
        perform app.notify(w.id, 'staff', 'trial_ended', null, null, 'Your free trial has ended',
          'Your booking site is paused. Subscribe to open it again.',
          '/dashboard', 'job:trials.sweep', 'trial_ended:' || v_stamp, jsonb_build_object('organization_id', o.id));
      end loop;
      v_out := jsonb_set(v_out, '{ended}', to_jsonb((v_out ->> 'ended')::int + v_n));
      if now() >= o.trial_ends_at + v_grace - interval '2 days' then
        v_n := 0;
        for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
          v_n := v_n + app.queue_org_email('trial_removal_soon', 'trial_removal_soon:' || v_stamp || ':' || w.id, o.id, w.email, v_payload);
        end loop;
        v_out := jsonb_set(v_out, '{warned}', to_jsonb((v_out ->> 'warned')::int + v_n));
      end if;

    else
      -- Removal. Anything guests booked or paid is never deleted: such a property is kept for the super admin.
      v_kept := false;
      for h in select x.id from public.hotels x where x.organization_id = o.id loop
        if exists (select 1 from public.bookings b where b.hotel_id = h.id)
           or exists (select 1 from public.payment_attempts p where p.hotel_id = h.id)
           or exists (select 1 from public.payment_transactions t where t.hotel_id = h.id)
           or exists (select 1 from public.refunds r where r.hotel_id = h.id)
           or exists (select 1 from public.email_outbox e where e.hotel_id = h.id) then
          v_kept := true;
        else
          delete from public.hotels where id = h.id;
          v_removed_hotels := v_removed_hotels || h.id;
        end if;
      end loop;

      if v_kept then
        if o.removal_held_at is null then
          update public.organizations set removal_held_at = now() where id = o.id;
          for w in select a.id from public.admins a where a.role = 'main_admin' loop
            perform app.notify(w.id, 'staff', 'trial_removal_held', null, null,
              left(o.name, 80) || ': trial over, not removed',
              'Its trial ended without a subscription, but guests have booked or paid there, so it was kept (locked). Decide what to do with it.',
              '/dashboard/platform', 'job:trials.sweep', 'trial_removal_held:' || o.id, jsonb_build_object('organization_id', o.id));
          end loop;
          v_out := jsonb_set(v_out, '{held}', to_jsonb((v_out ->> 'held')::int + 1));
        end if;
      else
        for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
          perform app.queue_org_email('trial_removed', 'trial_removed:' || o.id || ':' || w.id, o.id, w.email, v_payload);
        end loop;
        delete from public.organizations where id = o.id;
        -- Owners left with no organization, no staff role elsewhere and nothing booked as a guest: their accounts go too.
        v_removed_owners := v_removed_owners || coalesce((
          select array_agg(u.id) from auth.users u
          where u.id = any (v_owners)
            and not exists (select 1 from public.memberships m where m.user_id = u.id)
            and not exists (select 1 from public.admins a where a.id = u.id and a.role = 'main_admin')
            and not exists (select 1 from public.bookings b where b.user_id = u.id)), '{}');
        v_out := jsonb_set(v_out, '{removed}', to_jsonb((v_out ->> 'removed')::int + 1));
      end if;
    end if;
  end loop;

  return v_out || jsonb_build_object('removed_hotels', to_jsonb(v_removed_hotels), 'removed_owners', to_jsonb(v_removed_owners));
end;
$$;
revoke all on function public.sweep_trials(int) from public, anon, authenticated;
grant execute on function public.sweep_trials(int) to service_role;

-- ---------------------------------------------------------------------------------------------------
-- The super admin: subscribe or extend
-- ---------------------------------------------------------------------------------------------------
-- p_action 'activate' (needs p_plan) marks the organization subscribed; 'extend' gives p_days (1-90) more trial,
-- counted from the later of now and the current end.
create function public.admin_set_subscription(p_organization uuid, p_action text, p_plan text default null, p_days int default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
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
$$;
revoke all on function public.admin_set_subscription(uuid, text, text, int) from public, anon;
grant execute on function public.admin_set_subscription(uuid, text, text, int) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Platform overview: each organization's subscription
-- ---------------------------------------------------------------------------------------------------
create or replace function public.admin_platform_overview() returns jsonb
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
      'staff', (select count(distinct user_id) from public.memberships),
      'on_trial', (select count(*) from public.organizations where subscription = 'trial' and trial_ends_at > now()),
      'trial_ended', (select count(*) from public.organizations where subscription = 'trial' and trial_ends_at <= now())),
    'organizations', coalesce((
      select jsonb_agg(jsonb_build_object(
        'id', o.id, 'name', o.name, 'status', o.status, 'is_default', o.is_default, 'created_at', o.created_at,
        'subscription', o.subscription, 'plan', o.plan, 'trial_ends_at', o.trial_ends_at, 'subscribed_at', o.subscribed_at,
        'removal_held_at', o.removal_held_at, 'locked', (o.subscription = 'trial' and o.trial_ends_at <= now()),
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
