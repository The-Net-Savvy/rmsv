-- Stage 18 (after 18.10): demo call requests.
--
-- After signing up, an owner asks for a demo call: a phone number, when suits them and what they want to see. The
-- super admin is notified (demo_requested), confirms a time (and optionally a meeting link and a message), which tells
-- the owners in the app and emails the person who asked (demo_confirmed); later marks it done, or cancels it. An owner
-- may cancel their own request. One open request (requested or confirmed) per organization at a time (RVD01).
--
-- Rows are written only through the functions below; members of the organization and the super admin read them.
-- Deleting an organization (the trial sweep) deletes its requests.
--
-- Rollback: supabase/rollbacks/20261212000000_demo_requests.down.sql

create table public.demo_requests (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations (id) on delete cascade,
  requested_by uuid references auth.users (id) on delete set null,
  contact_name text not null check (length(contact_name) between 2 and 100),
  contact_email text not null check (contact_email ~ '^[^@\s]+@[^@\s]+$'),
  phone text not null check (length(phone) <= 30 and length(regexp_replace(phone, '\D', '', 'g')) between 7 and 15),
  preferred_times text not null check (length(preferred_times) between 3 and 300),
  notes text not null default '' check (length(notes) <= 1000),
  status text not null default 'requested' check (status in ('requested', 'confirmed', 'completed', 'cancelled')),
  scheduled_at timestamptz,
  meeting_link text check (meeting_link is null or (length(meeting_link) <= 500 and meeting_link ~ '^https://\S+$')),
  message text not null default '' check (length(message) <= 500),
  cancelled_by text check (cancelled_by is null or cancelled_by in ('owner', 'admin')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint demo_requests_confirmed_has_time check (status not in ('confirmed', 'completed') or scheduled_at is not null)
);
create unique index demo_requests_one_open on public.demo_requests (organization_id) where status in ('requested', 'confirmed');
create index demo_requests_status_idx on public.demo_requests (status, created_at desc);
create index demo_requests_requested_by_idx on public.demo_requests (requested_by);

alter table public.demo_requests enable row level security;
create policy "members read their organization's demo requests; the super admin reads all" on public.demo_requests
  for select to authenticated using (app.is_super_admin() or app.is_member(organization_id));
revoke all on public.demo_requests from anon, authenticated;
grant select on public.demo_requests to authenticated;
grant all on public.demo_requests to service_role;

-- ---------------------------------------------------------------------------------------------------
-- Notifications and emails
-- ---------------------------------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed',
  'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved',
  'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active',
  'demo_requested', 'demo_confirmed', 'demo_cancelled'));

alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed', 'demo_confirmed', 'demo_cancelled')),
  drop constraint email_outbox_subject_check,
  add constraint email_outbox_subject_check check (case
    when kind like 'trial\_%' or kind like 'demo\_%' then booking_reference is null
    else hotel_id is not null and booking_reference is not null end);

create function app.demo_request_json(r public.demo_requests) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(r) || jsonb_build_object('organization_name', (select o.name from public.organizations o where o.id = r.organization_id))
$$;
revoke all on function app.demo_request_json(public.demo_requests) from public, anon, authenticated;

create function app.demo_payload(r public.demo_requests) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('organization', (select o.name from public.organizations o where o.id = r.organization_id),
    'name', r.contact_name, 'phone', r.phone, 'scheduled_at', r.scheduled_at, 'meeting_link', r.meeting_link, 'message', r.message)
$$;
revoke all on function app.demo_payload(public.demo_requests) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Owners: ask for a demo, or cancel their request
-- ---------------------------------------------------------------------------------------------------
create function public.request_demo(p_organization uuid, p_name text, p_phone text, p_preferred_times text, p_notes text default '')
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  o public.organizations;
  r public.demo_requests;
  v_email text;
  w record;
begin
  select * into o from public.organizations where id = p_organization;
  if not found or not app.owns_organization(p_organization) then
    raise exception 'Only an owner of the organization can ask for a demo' using errcode = '42501';
  end if;
  if o.is_default then
    raise exception 'The platform''s own organization doesn''t need a demo' using errcode = '22023';
  end if;
  if exists (select 1 from public.demo_requests d where d.organization_id = o.id and d.status in ('requested', 'confirmed')) then
    raise exception 'You already have a demo request open: we''ll be in touch, or cancel it to ask again' using errcode = 'RVD01';
  end if;
  select u.email into v_email from auth.users u where u.id = (select auth.uid());

  begin
    insert into public.demo_requests (organization_id, requested_by, contact_name, contact_email, phone, preferred_times, notes)
    values (o.id, (select auth.uid()), trim(coalesce(p_name, '')), lower(trim(coalesce(v_email, ''))), trim(coalesce(p_phone, '')),
            trim(coalesce(p_preferred_times, '')), trim(coalesce(p_notes, '')))
    returning * into r;
  exception
    when check_violation then
      raise exception 'Check the form: your name (2-100 characters), a phone number (7-15 digits) and when suits you (3-300 characters)'
        using errcode = '22023';
    when unique_violation then
      raise exception 'You already have a demo request open: we''ll be in touch, or cancel it to ask again' using errcode = 'RVD01';
  end;

  for w in select a.id from public.admins a where a.role = 'main_admin' loop
    perform app.notify(w.id, 'staff', 'demo_requested', null, null, left(o.name, 80) || ' asked for a demo',
      r.contact_name || ' · ' || r.phone || ' · ' || r.preferred_times, '/dashboard/platform', 'db:demo_requests.requested',
      'demo_requested:' || r.id, jsonb_build_object('organization_id', o.id, 'demo_request_id', r.id));
  end loop;
  return app.demo_request_json(r);
end;
$$;
revoke all on function public.request_demo(uuid, text, text, text, text) from public, anon;
grant execute on function public.request_demo(uuid, text, text, text, text) to authenticated, service_role;

create function public.cancel_demo_request(p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  r public.demo_requests;
  w record;
begin
  select * into r from public.demo_requests where id = p_id for update;
  if not found or not app.owns_organization(r.organization_id) then
    raise exception 'Demo request not found' using errcode = 'P0002';
  end if;
  if r.status not in ('requested', 'confirmed') then
    raise exception 'This demo request is already %', r.status using errcode = 'RVD02';
  end if;
  update public.demo_requests set status = 'cancelled', cancelled_by = 'owner', updated_at = now() where id = r.id returning * into r;
  for w in select a.id from public.admins a where a.role = 'main_admin' loop
    perform app.notify(w.id, 'staff', 'demo_cancelled', null, null,
      left((select o.name from public.organizations o where o.id = r.organization_id), 80) || ' cancelled their demo',
      r.contact_name || ' no longer needs the call.', '/dashboard/platform', 'db:demo_requests.cancelled',
      'demo_cancelled:' || r.id, jsonb_build_object('organization_id', r.organization_id, 'demo_request_id', r.id));
  end loop;
  return app.demo_request_json(r);
end;
$$;
revoke all on function public.cancel_demo_request(uuid) from public, anon;
grant execute on function public.cancel_demo_request(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- The super admin: confirm a time (again, to reschedule), mark done, or cancel
-- ---------------------------------------------------------------------------------------------------
create function public.admin_set_demo_request(p_id uuid, p_action text, p_scheduled_at timestamptz default null,
  p_meeting_link text default null, p_message text default null)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  r public.demo_requests;
  v_stamp text;
  w record;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin schedules demo calls' using errcode = '42501';
  end if;
  select * into r from public.demo_requests where id = p_id for update;
  if not found then
    raise exception 'Demo request not found' using errcode = 'P0002';
  end if;

  if p_action = 'confirm' then
    if r.status not in ('requested', 'confirmed') then
      raise exception 'This demo request is already %', r.status using errcode = 'RVD02';
    end if;
    if p_scheduled_at is null or p_scheduled_at <= now() then
      raise exception 'Pick a time in the future for the call' using errcode = '22023';
    end if;
    begin
      update public.demo_requests
      set status = 'confirmed', scheduled_at = p_scheduled_at, meeting_link = nullif(trim(coalesce(p_meeting_link, '')), ''),
          message = trim(coalesce(p_message, '')), updated_at = now()
      where id = r.id returning * into r;
    exception when check_violation then
      raise exception 'The meeting link must be an https:// address (up to 500 characters) and the message up to 500 characters'
        using errcode = '22023';
    end;
    -- A new time gets its own email and notification (rescheduling).
    v_stamp := r.id || ':' || extract(epoch from r.scheduled_at)::bigint;
    perform app.queue_org_email('demo_confirmed', 'demo_confirmed:' || v_stamp, r.organization_id, r.contact_email, app.demo_payload(r));
    for w in select m.user_id from public.memberships m where m.organization_id = r.organization_id and m.role = 'owner' loop
      perform app.notify(w.user_id, 'staff', 'demo_confirmed', null, null, 'Your demo call is booked',
        to_char(r.scheduled_at at time zone 'UTC', 'FMDD Mon YYYY, HH24:MI') || ' UTC' ||
          case when r.meeting_link is not null then ' · link in your email' else ' · we''ll call ' || r.phone end,
        '/dashboard/demo', 'db:demo_requests.confirmed', 'demo_confirmed:' || v_stamp,
        jsonb_build_object('organization_id', r.organization_id, 'demo_request_id', r.id));
    end loop;

  elsif p_action = 'complete' then
    if r.status <> 'confirmed' then
      raise exception 'Only a confirmed call can be marked done (this one is %)', r.status using errcode = 'RVD02';
    end if;
    update public.demo_requests set status = 'completed', updated_at = now() where id = r.id returning * into r;

  elsif p_action = 'cancel' then
    if r.status not in ('requested', 'confirmed') then
      raise exception 'This demo request is already %', r.status using errcode = 'RVD02';
    end if;
    update public.demo_requests
    set status = 'cancelled', cancelled_by = 'admin', message = coalesce(nullif(trim(coalesce(p_message, '')), ''), message), updated_at = now()
    where id = r.id returning * into r;
    perform app.queue_org_email('demo_cancelled', 'demo_cancelled:' || r.id, r.organization_id, r.contact_email, app.demo_payload(r));
    for w in select m.user_id from public.memberships m where m.organization_id = r.organization_id and m.role = 'owner' loop
      perform app.notify(w.user_id, 'staff', 'demo_cancelled', null, null, 'Your demo call was cancelled',
        coalesce(nullif(r.message, ''), 'You can ask for another one whenever suits you.'), '/dashboard/demo',
        'db:demo_requests.cancelled', 'demo_cancelled:' || r.id,
        jsonb_build_object('organization_id', r.organization_id, 'demo_request_id', r.id));
    end loop;

  else
    raise exception 'Unknown action "%": use confirm, complete or cancel', p_action using errcode = '22023';
  end if;

  return app.demo_request_json(r);
end;
$$;
revoke all on function public.admin_set_demo_request(uuid, text, timestamptz, text, text) from public, anon;
grant execute on function public.admin_set_demo_request(uuid, text, timestamptz, text, text) to authenticated, service_role;
