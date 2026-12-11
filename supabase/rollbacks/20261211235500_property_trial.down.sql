-- Rollback of 20261211235500_property_trial.sql (Stage 18.10, free trial).
-- Puts back the 18.9 definitions. Trial emails and trial notifications only exist because of the trial, so they go;
-- organizations keep everything else (their subscription columns are dropped). Properties the sweep removed stay removed.
begin;

drop function public.admin_set_subscription(uuid, text, text, int);
drop function public.sweep_trials(int);

delete from public.notifications where kind in ('trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active');
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed',
  'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved',
  'property_suspended', 'property_reactivated'));

drop function app.queue_org_email(text, text, uuid, text, jsonb);
delete from public.email_outbox where kind like 'trial\_%';
drop index public.email_outbox_org_idx;
alter table public.email_outbox
  drop constraint email_outbox_subject_check,
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed')),
  alter column hotel_id set not null,
  alter column booking_reference set not null,
  drop column organization_id;

drop trigger refuse_locked_property on public.hotels;
drop function app.refuse_locked_property();
drop trigger refuse_locked_booking on public.bookings;
drop function app.refuse_locked_booking();

create or replace function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', h.slug, 'name', h.name, 'status', h.status)
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;

create or replace function app.hotel_is_public(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.hotels where id = hotel and is_active)
$$;

create or replace function app.user_hotel_role(p_user uuid, p_hotel uuid) returns public.org_role
language sql stable security definer set search_path = '' as $$
  select case
    when p_user is null then null
    when exists (select 1 from public.admins a where a.id = p_user and a.role = 'main_admin') then 'owner'::public.org_role
    else (
      select m.role
      from public.hotels h
      join public.memberships m on m.organization_id = h.organization_id and m.user_id = p_user
      join public.admins a on a.id = p_user
      where h.id = p_hotel
        and (m.all_properties
             or exists (select 1 from public.membership_hotels mh where mh.user_id = p_user and mh.hotel_id = h.id))
    )
  end
$$;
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
$function$
;

drop function app.hotel_locked(uuid);
drop function app.org_locked(uuid);
drop trigger protect_subscription on public.organizations;
drop function app.protect_subscription();
drop trigger start_trial on public.organizations;
drop function app.start_trial();
drop index public.organizations_trial_idx;
alter table public.organizations
  drop constraint organizations_trial_has_end,
  drop column removal_held_at,
  drop column subscribed_at,
  drop column plan,
  drop column trial_ends_at,
  drop column subscription;

drop function app.config_int(text, int);
delete from public.app_config where key in ('trial_days', 'trial_grace_days');
alter table public.app_config drop constraint app_config_known_values;
alter table public.app_config add constraint app_config_known_values check (
  (key not in ('online_payments', 'owner_signup') or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

commit;