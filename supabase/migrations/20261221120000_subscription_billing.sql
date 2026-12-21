-- Subscription billing: owners pay for their plan online.
--
-- An owner picks a plan (Starter or Group) and 1, 3, 6 or 12 months on Billing (/dashboard/billing) and pays through
-- Paystack. Prices live here (plan_prices, monthly, per currency): the client never sends an amount. Only currencies
-- with a price can pay online (naira for now); others talk to us. Enterprise is always agreed by hand.
--
-- start_subscription_payment (an owner) records a pending payment; the Edge Function opens Paystack with it, and
-- confirm_subscription_payment (service role, after Paystack's verify or charge.success webhook) marks it paid and moves
-- organizations.paid_until on. Time adds up: an unused trial or paid period is kept, and switching plans converts what is
-- left at the two prices. paid_until null means "no end" (organizations the super admin activated by hand).
--
-- When paid_until passes, the organization has billing_grace_days (7) more, then it is locked exactly like an ended
-- trial (app.subscription_locked). A paid organization is never removed. sweep_subscriptions (service role, with the
-- scheduled jobs) emails and notifies the owners before the end, after it and when it locks.
--
-- Plan limits: Starter covers 1 property, Group 5 (app.plan_property_limit), checked when a property is added and when
-- paying for a plan (RVG01).
--
-- Rollback: supabase/rollbacks/20261221120000_subscription_billing.down.sql

-- ---------------------------------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------------------------------
alter table public.app_config drop constraint app_config_known_values;
alter table public.app_config add constraint app_config_known_values check (
  (key not in ('online_payments', 'owner_signup') or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
  and (key not in ('trial_days', 'trial_grace_days', 'billing_grace_days')
       or (jsonb_typeof(value) = 'number' and (value)::numeric between 1 and 90 and (value)::numeric = trunc((value)::numeric)))
);
insert into public.app_config (key, value, description) values
  ('billing_grace_days', '7', 'Days a subscription keeps working after its paid time runs out, before the organization is locked (1-90).')
on conflict (key) do nothing;

-- ---------------------------------------------------------------------------------------------------
-- Organizations: paid time
-- ---------------------------------------------------------------------------------------------------
alter table public.organizations
  add column paid_until timestamptz,
  add column billing_swept_at timestamptz;
grant select (paid_until) on public.organizations to authenticated;
create index organizations_paid_until_idx on public.organizations (paid_until) where subscription = 'active' and paid_until is not null;

create or replace function app.protect_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.subscription, new.trial_ends_at, new.plan, new.subscribed_at, new.removal_held_at, new.paid_until)
       is distinct from (old.subscription, old.trial_ends_at, old.plan, old.subscribed_at, old.removal_held_at, old.paid_until)
     and (select auth.uid()) is not null and not app.is_super_admin() then
    raise exception 'Only the super admin changes a subscription or trial' using errcode = '42501';
  end if;
  if new.is_default and new.subscription = 'trial' then
    raise exception 'The default organization can''t be put on a trial' using errcode = '22023';
  end if;
  return new;
end;
$$;

-- The one rule for "locked": an ended trial, or paid time over for longer than the grace period.
create function app.subscription_locked(p_subscription text, p_trial_ends_at timestamptz, p_paid_until timestamptz) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((p_subscription = 'trial' and p_trial_ends_at <= now())
      or (p_subscription = 'active' and p_paid_until is not null
          and p_paid_until + make_interval(days => app.config_int('billing_grace_days', 7)) <= now()), false)
$$;
revoke all on function app.subscription_locked(text, timestamptz, timestamptz) from public, anon, authenticated;

create or replace function app.org_locked(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.organizations o
                 where o.id = p_org and app.subscription_locked(o.subscription, o.trial_ends_at, o.paid_until))
$$;

create or replace function app.hotel_locked(p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hotels h join public.organizations o on o.id = h.organization_id
                 where h.id = p_hotel and app.subscription_locked(o.subscription, o.trial_ends_at, o.paid_until))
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
        and not app.subscription_locked(o.subscription, o.trial_ends_at, o.paid_until)
        and (m.all_properties
             or exists (select 1 from public.membership_hotels mh where mh.user_id = p_user and mh.hotel_id = h.id))
    )
  end
$$;

-- ---------------------------------------------------------------------------------------------------
-- Plans: prices and limits
-- ---------------------------------------------------------------------------------------------------
create table public.plan_prices (
  plan text not null check (plan in ('starter', 'group')),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  monthly_amount numeric(12, 2) not null check (monthly_amount > 0),
  updated_at timestamptz not null default now(),
  primary key (plan, currency)
);
alter table public.plan_prices enable row level security;
create policy "anyone reads plan prices" on public.plan_prices for select to anon, authenticated using (true);
create policy "the super admin sets plan prices" on public.plan_prices for all to authenticated
  using (app.is_super_admin()) with check (app.is_super_admin());
grant select on public.plan_prices to anon, authenticated;
grant insert, update, delete on public.plan_prices to authenticated;
grant all on public.plan_prices to service_role;
insert into public.plan_prices (plan, currency, monthly_amount) values ('starter', 'NGN', 25000), ('group', 'NGN', 50000)
on conflict do nothing;

create function app.plan_property_limit(p_plan text) returns int
language sql immutable set search_path = '' as $$
  select case p_plan when 'starter' then 1 when 'group' then 5 end
$$;
grant execute on function app.plan_property_limit(text) to anon, authenticated, service_role;

-- What an organization is billed in: its properties' currency, when they all share one.
create function app.org_currency(p_org uuid) returns text
language sql stable security definer set search_path = '' as $$
  select case when count(distinct h.currency) = 1 then min(h.currency) end from public.hotels h where h.organization_id = p_org
$$;
revoke all on function app.org_currency(uuid) from public, anon, authenticated;

-- Adding a property: refused while locked (18.10) and beyond the plan's limit.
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
  v_limit := app.plan_property_limit(o.plan);
  if o.subscription = 'active' and v_limit is not null
     and (select count(*) from public.hotels h where h.organization_id = new.organization_id) >= v_limit then
    raise exception '%', case o.plan when 'starter' then 'The Starter plan covers 1 property: move to the Group plan on Billing to add more'
                                     else 'The Group plan covers up to 5 properties: talk to us about Enterprise' end
      using errcode = 'RVG01';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------------
-- Payments
-- ---------------------------------------------------------------------------------------------------
create table public.subscription_payments (
  id uuid primary key default gen_random_uuid(),
  -- Kept if the organization is ever deleted: money records outlive it.
  organization_id uuid references public.organizations (id) on delete set null,
  organization_name text not null,
  reference text not null unique check (reference ~ '^RVS-[0-9A-F]{20}$'),
  plan text not null check (plan in ('starter', 'group')),
  months int not null check (months in (1, 3, 6, 12)),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  monthly_amount numeric(12, 2) not null check (monthly_amount > 0),
  amount numeric(12, 2) not null check (amount > 0),
  amount_subunit bigint not null check (amount_subunit > 0),
  status text not null default 'pending' check (status in ('pending', 'paid', 'failed')),
  provider text not null check (provider in ('paystack', 'simulated')),
  provider_reference text,
  failure_reason text,
  started_by uuid references auth.users (id) on delete set null,
  payer_email text not null,
  period_start timestamptz,
  period_end timestamptz,
  created_at timestamptz not null default now(),
  paid_at timestamptz,
  constraint subscription_payments_paid_has_period check (status <> 'paid' or (paid_at is not null and period_end is not null))
);
create index subscription_payments_org_idx on public.subscription_payments (organization_id, created_at desc);
alter table public.subscription_payments enable row level security;
create policy "owners read their subscription payments" on public.subscription_payments for select to authenticated
  using (app.is_super_admin() or app.is_member(organization_id, array['owner']::public.org_role[]));
revoke all on public.subscription_payments from anon, authenticated;
grant select on public.subscription_payments to authenticated;
grant all on public.subscription_payments to service_role;

-- An owner starts paying. Amounts come from plan_prices; the Edge Function opens Paystack with the reference.
create function public.start_subscription_payment(p_organization uuid, p_plan text, p_months int, p_provider text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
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
$$;
revoke all on function public.start_subscription_payment(uuid, text, int, text) from public, anon;
grant execute on function public.start_subscription_payment(uuid, text, int, text) to authenticated, service_role;

-- A verified payment (service role: the Edge Function, after Paystack says it was paid). Idempotent.
create function public.confirm_subscription_payment(p_reference text, p_amount_subunit bigint, p_currency text, p_provider_reference text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  p public.subscription_payments;
  o public.organizations;
  v_old_price numeric;
  v_start timestamptz;
  v_end timestamptz;
  w record;
begin
  select * into p from public.subscription_payments where reference = upper(p_reference) for update;
  if not found then
    raise exception 'Subscription payment not found' using errcode = 'P0002';
  end if;
  if p.status = 'paid' then
    return jsonb_build_object('outcome', 'already_paid', 'payment', to_jsonb(p) - 'started_by');
  end if;
  if p_amount_subunit is not null and (p_amount_subunit <> p.amount_subunit or upper(coalesce(p_currency, '')) <> p.currency) then
    update public.subscription_payments set status = 'failed',
      failure_reason = format('Paid %s %s, expected %s %s: check it in Paystack', p_amount_subunit, p_currency, p.amount_subunit, p.currency)
    where id = p.id returning * into p;
    return jsonb_build_object('outcome', 'mismatch', 'payment', to_jsonb(p) - 'started_by');
  end if;

  select * into o from public.organizations where id = p.organization_id for update;
  if not found then
    update public.subscription_payments set status = 'paid', paid_at = now(), provider_reference = p_provider_reference,
      period_start = now(), period_end = now() where id = p.id returning * into p;
    return jsonb_build_object('outcome', 'paid', 'payment', to_jsonb(p) - 'started_by');
  end if;

  -- Where the new time starts: nothing already paid for or given is lost.
  if o.subscription = 'active' and o.paid_until > now() then
    if o.plan is distinct from p.plan then
      select monthly_amount into v_old_price from public.plan_prices where plan = o.plan and currency = p.currency;
      -- Time left on the old plan, worth the same at the new plan's price.
      v_start := now() + case when v_old_price is null then interval '0' else (o.paid_until - now()) * (v_old_price / p.monthly_amount) end;
    else
      v_start := o.paid_until;
    end if;
  elsif o.subscription = 'trial' and o.trial_ends_at > now() then
    v_start := o.trial_ends_at;
  else
    v_start := now();
  end if;
  v_end := v_start + make_interval(months => p.months);

  update public.subscription_payments set status = 'paid', paid_at = now(), provider_reference = p_provider_reference,
    failure_reason = null, period_start = v_start, period_end = v_end
  where id = p.id returning * into p;
  update public.organizations set subscription = 'active', plan = p.plan, paid_until = v_end,
    subscribed_at = coalesce(subscribed_at, now()), removal_held_at = null, removal_warned_at = null
  where id = o.id;

  for w in select m.user_id from public.memberships m where m.organization_id = o.id and m.role = 'owner' loop
    perform app.notify(w.user_id, 'staff', 'subscription_active', null, null, 'Payment received: subscription active',
      initcap(p.plan) || ' plan, paid until ' || to_char(v_end at time zone 'UTC', 'DD Mon YYYY'), '/dashboard/billing',
      'db:subscription_payments.paid', 'subscription_paid:' || p.reference, jsonb_build_object('organization_id', o.id));
  end loop;
  perform app.queue_org_email('subscription_paid', 'subscription_paid:' || p.reference, o.id, p.payer_email,
    jsonb_build_object('organization', o.name, 'plan', p.plan, 'months', p.months, 'amount', p.amount, 'currency', p.currency,
      'reference', p.reference, 'paid_until', v_end));
  return jsonb_build_object('outcome', 'paid', 'payment', to_jsonb(p) - 'started_by');
end;
$$;
revoke all on function public.confirm_subscription_payment(text, bigint, text, text) from public, anon, authenticated;
grant execute on function public.confirm_subscription_payment(text, bigint, text, text) to service_role;

create function public.fail_subscription_payment(p_reference text, p_reason text) returns jsonb
language sql volatile security definer set search_path = '' as $$
  update public.subscription_payments set status = 'failed', failure_reason = left(coalesce(p_reason, 'Not paid'), 300)
  where reference = upper(p_reference) and status = 'pending'
  returning to_jsonb(subscription_payments.*) - 'started_by'
$$;
revoke all on function public.fail_subscription_payment(text, text) from public, anon, authenticated;
grant execute on function public.fail_subscription_payment(text, text) to service_role;

-- Billing page: every organization the caller owns, with its prices and recent payments.
create function public.billing_overview() returns jsonb
language sql stable security definer set search_path = '' as $$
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
$$;
revoke all on function public.billing_overview() from public, anon;
grant execute on function public.billing_overview() to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Reminders (service role, with the scheduled jobs)
-- ---------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled',
  'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden',
  'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending',
  'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending',
  'booking_updated', 'stay_completed', 'subscription_ending', 'subscription_ended', 'subscription_locked'));

alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed', 'demo_confirmed', 'demo_cancelled',
    'subscription_paid', 'subscription_ending', 'subscription_ended', 'subscription_locked')),
  drop constraint email_outbox_subject_check,
  add constraint email_outbox_subject_check check (case
    when kind like 'trial\_%' or kind like 'demo\_%' or kind like 'subscription\_%' then booking_reference is null
    else hotel_id is not null and booking_reference is not null end);

create function public.sweep_subscriptions(p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_grace interval := make_interval(days => app.config_int('billing_grace_days', 7));
  o record;
  w record;
  v_kind text;
  v_key text;
  v_title text;
  v_body text;
  v_stamp text;
  v_payload jsonb;
  v_out jsonb := jsonb_build_object('ending', 0, 'ended', 0, 'locked', 0);
begin
  for o in
    select * from public.organizations
    where subscription = 'active' and not is_default and paid_until is not null and paid_until <= now() + interval '3 days'
      and paid_until + v_grace > now() - interval '30 days'
    order by billing_swept_at nulls first, paid_until
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  loop
    update public.organizations set billing_swept_at = now() where id = o.id;
    v_stamp := o.id::text || ':' || extract(epoch from o.paid_until)::bigint::text;
    v_payload := jsonb_build_object('organization', o.name, 'plan', o.plan, 'paid_until', o.paid_until,
      'locks_at', o.paid_until + v_grace);
    if o.paid_until > now() then
      v_kind := 'subscription_ending';
      v_title := 'Your subscription ends soon';
      v_body := 'Paid until ' || to_char(o.paid_until at time zone 'UTC', 'DD Mon YYYY') || '. Renew on Billing to keep your booking site open.';
    elsif o.paid_until + v_grace > now() then
      v_kind := 'subscription_ended';
      v_title := 'Your subscription has run out';
      v_body := 'Renew by ' || to_char((o.paid_until + v_grace) at time zone 'UTC', 'DD Mon YYYY') || ' or your booking site will be paused.';
    else
      v_kind := 'subscription_locked';
      v_title := 'Your booking site is paused';
      v_body := 'Your subscription ran out. Renew on Billing to open it again.';
    end if;
    v_key := replace(v_kind, 'subscription_', '');
    for w in select u.id, u.email from public.memberships m join auth.users u on u.id = m.user_id
             where m.organization_id = o.id and m.role = 'owner' loop
      if app.queue_org_email(v_kind, v_kind || ':' || v_stamp || ':' || w.id, o.id, w.email, v_payload) > 0 then
        v_out := jsonb_set(v_out, array[v_key], to_jsonb((v_out ->> v_key)::int + 1));
      end if;
      perform app.notify(w.id, 'staff', v_kind, null, null, v_title, v_body, '/dashboard/billing', 'job:subscriptions.sweep',
        v_kind || ':' || v_stamp, jsonb_build_object('organization_id', o.id));
    end loop;
  end loop;
  return v_out;
end;
$$;
revoke all on function public.sweep_subscriptions(int) from public, anon, authenticated;
grant execute on function public.sweep_subscriptions(int) to service_role;

-- ---------------------------------------------------------------------------------------------------
-- Platform panel: paid time, and the same lock rule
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
$$;
