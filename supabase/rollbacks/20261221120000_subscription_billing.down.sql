-- Rollback of 20261221120000_subscription_billing.sql: online subscription billing.
-- Payments made online are kept nowhere after this: export subscription_payments first if any are real.
-- Organizations keep their subscription and plan; paid_until goes, so a paid organization has no end date again.

delete from public.notifications where kind in ('subscription_ending', 'subscription_ended', 'subscription_locked');
delete from public.email_outbox where kind in ('subscription_paid', 'subscription_ending', 'subscription_ended', 'subscription_locked');

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending', 'booking_updated', 'stay_completed'));

alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed', 'demo_confirmed', 'demo_cancelled')),
  drop constraint email_outbox_subject_check,
  add constraint email_outbox_subject_check check (case
    when kind like 'trial\_%' or kind like 'demo\_%' then booking_reference is null
    else hotel_id is not null and booking_reference is not null end);

drop function if exists public.sweep_subscriptions(int);
drop function if exists public.billing_overview();
drop function if exists public.fail_subscription_payment(text, text);
drop function if exists public.confirm_subscription_payment(text, bigint, text, text);
drop function if exists public.start_subscription_payment(uuid, text, int, text);
drop table if exists public.subscription_payments;

-- Earlier definitions (20261211235500_property_trial.sql)
create or replace function app.protect_subscription() returns trigger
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

create or replace function app.org_locked(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organizations o
                 where o.id = p_org and o.subscription = 'trial' and o.trial_ends_at <= now())
$$;

create or replace function app.hotel_locked(p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hotels h join public.organizations o on o.id = h.organization_id
                 where h.id = p_hotel and o.subscription = 'trial' and o.trial_ends_at <= now())
$$;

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

create or replace function app.refuse_locked_property() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if app.org_locked(new.organization_id) and not app.is_super_admin() then
    raise exception 'Your free trial has ended: subscribe to add properties' using errcode = 'RVO10';
  end if;
  return new;
end;
$$;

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

drop function if exists app.org_currency(uuid);
drop function if exists app.plan_property_limit(text);
drop function if exists app.subscription_locked(text, timestamptz, timestamptz);
drop table if exists public.plan_prices;

drop index if exists public.organizations_paid_until_idx;
alter table public.organizations drop column if exists paid_until, drop column if exists billing_swept_at;

delete from public.app_config where key = 'billing_grace_days';
alter table public.app_config drop constraint app_config_known_values;
alter table public.app_config add constraint app_config_known_values check (
  (key not in ('online_payments', 'owner_signup') or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
  and (key not in ('trial_days', 'trial_grace_days')
       or (jsonb_typeof(value) = 'number' and (value)::numeric between 1 and 90 and (value)::numeric = trunc((value)::numeric)))
);
