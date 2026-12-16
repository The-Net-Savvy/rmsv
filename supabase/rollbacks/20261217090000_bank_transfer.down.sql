-- Rollback of 20261217090000_bank_transfer.sql: online checkout without a card goes back to "pay at the hotel"
-- (confirmed at once). Bank-transfer bookings become pay-at-the-hotel ones; pending ones are confirmed.

drop trigger if exists confirm_pending_booking on public.bookings;
drop function if exists app.confirm_pending_booking();
drop trigger queue_confirmation_email on public.bookings;
create trigger queue_confirmation_email after update of confirmed_at on public.bookings
  for each row execute function app.queue_confirmation_email();

update public.bookings set confirmed_at = coalesce(confirmed_at, now()), status_id = 2
where payment_method = 'bank_transfer' and status_id = 1 and hold_expires_at is null;
-- Cancelled before the hotel confirmed them: keep them visible to their guests (find_booking needs confirmed_at).
update public.bookings set confirmed_at = coalesce(confirmed_at, created_at)
where payment_method = 'bank_transfer' and hold_expires_at is null and confirmed_at is null;
update public.bookings set payment_method = 'pay_at_hotel' where payment_method = 'bank_transfer';
alter table public.bookings drop constraint bookings_payment_method;
alter table public.bookings add constraint bookings_payment_method check (payment_method in ('pay_at_hotel', 'online'));

delete from public.notifications where kind = 'booking_pending';
delete from public.staff_notification_settings where kind = 'booking_pending';
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled'));
alter table public.staff_notification_settings drop constraint staff_notification_settings_kind_check;
alter table public.staff_notification_settings add constraint staff_notification_settings_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'enquiry_received'));

alter table public.hotels drop column facebook_url, drop column instagram_url, drop column x_url, drop column tiktok_url, drop column youtube_url;

create or replace function public.complete_checkout(
  p_group uuid,
  p_client_id text default null,
  p_guest_name text default null,
  p_guest_email text default null,
  p_guest_phone text default null,
  p_services jsonb default '[]',
  p_special_requests text default null
) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_first public.bookings;
  v_hotel record;
begin
  if app.lock_checkout_hold(p_group, p_client_id) = 'confirmed' then
    select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;
    return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', true);
  end if;

  select h.name, coalesce(hs.accept_pay_at_hotel, true) as pay_at_hotel into v_hotel
  from public.bookings b join public.hotels h on h.id = b.hotel_id left join public.hotel_settings hs on hs.hotel_id = h.id
  where b.hold_group = p_group limit 1;
  if not v_hotel.pay_at_hotel then
    raise exception '% takes online payment only: choose Pay now', v_hotel.name using errcode = 'RVP01';
  end if;

  v_first := app.save_checkout_details(p_group, p_guest_name, p_guest_email, p_guest_phone, p_services, p_special_requests);

  -- A payment the guest started and left is no longer the way this booking is paid.
  update public.payment_attempts set status = 'abandoned', failure_reason = 'Guest chose to pay at the hotel'
  where hold_group = p_group and status = 'initialized';

  update public.bookings b set
    status_id = 2,
    payment_method = 'pay_at_hotel', payment_status = 'unpaid',
    confirmed_at = now(),
    hold_expires_at = null, -- a confirmed booking never expires (even if the desk sets it back to pending)
    notes = concat_ws(' · ', nullif(b.notes, ''), 'Booked online, pay at the hotel')
  where b.hold_group = p_group;

  return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', false);
end;
$$;

create or replace function app.booking_json(p_reference text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with target as (
    select b.id, b.hold_group from public.bookings b where b.reference = upper(trim(p_reference))
  ), grp as (
    select b.* from public.bookings b, target t
    where b.id = t.id or (t.hold_group is not null and b.hold_group = t.hold_group and b.status_id in (2, 3, 4)
                          and b.confirmed_at is not null)
  )
  select jsonb_build_object(
    'reference', (array_agg(b.reference order by r.room_number))[1],
    'references', jsonb_agg(b.reference order by r.room_number),
    'status', (array_agg(rs.code order by r.room_number))[1],
    'payment_status', (array_agg(b.payment_status order by r.room_number))[1],
    'payment_method', (array_agg(b.payment_method order by r.room_number))[1],
    'confirmed_at', min(b.confirmed_at),
    'cancelled_at', max(b.cancelled_at),
    'cancelled_by', (array_agg(b.cancelled_by order by b.cancelled_at desc nulls last))[1],
    'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name, 'address', coalesce(nullif(h.formatted_address, ''), h.address),
      'city', h.city, 'country', h.country, 'cover_image', h.cover_image,
      'check_in_time', to_char(hs.check_in_time, 'HH24:MI'), 'check_out_time', to_char(hs.check_out_time, 'HH24:MI'),
      'cancellation_policy', coalesce(hs.cancellation_policy, '')),
    'room_type', jsonb_build_object('id', rt.id, 'name', rt.name),
    'check_in', min(b.check_in), 'check_out', min(b.check_out),
    'rooms', count(*)::int, 'adults', sum(b.adults)::int, 'children', sum(b.children)::int,
    'child_ages', coalesce((select jsonb_agg(a) from grp g2, unnest(g2.child_ages) a), '[]'),
    'guest', jsonb_build_object('name', (array_agg(b.guest_name order by r.room_number))[1],
      'email', (array_agg(b.guest_email order by r.room_number))[1], 'phone', (array_agg(b.guest_phone order by r.room_number))[1]),
    'special_requests', (array_agg(b.special_requests order by r.room_number))[1],
    'services', coalesce((
      select jsonb_agg(x order by x ->> 'name') from (
        select jsonb_build_object('service_id', s.id, 'name', s.name, 'pricing', min(bs.pricing::text),
          'quantity', max(bs.quantity), 'unit_price', max(bs.unit_price), 'total', sum(bs.total)) x
        from public.booking_services bs join public.services s on s.id = bs.service_id
        where bs.booking_id in (select id from grp)
        group by s.id, s.name) l), '[]'),
    'room_total', sum(b.room_total), 'child_fees', sum(b.child_fees), 'services_total', sum(b.services_total),
    'tax_total', sum(b.tax_total), 'total', sum(b.total), 'currency', min(b.currency),
    -- What cancelling now would mean. can_cancel: confirmed, not checked in, before check-in time.
    'cancellation', app.cancellation_terms(h.id, min(b.check_in)) || jsonb_build_object(
      'can_cancel', bool_and(b.status_id = 2 and b.checked_in_at is null)
                    and app.refund_percent_now(h.id, min(b.check_in)) is not null,
      'refund_percent_now', app.refund_percent_now(h.id, min(b.check_in)),
      'refund_amount_now', case
        when (array_agg(b.payment_method))[1] = 'online' and bool_and(b.payment_status = 'paid')
        then coalesce(round(sum(b.total) filter (where b.status_id = 2) * coalesce(app.refund_percent_now(h.id, min(b.check_in)), 0) / 100.0, 2), 0)
        else 0 end),
    'refunds', coalesce((
      select jsonb_agg(jsonb_build_object('reference', f.reference, 'booking_reference', f.booking_reference,
        'amount', f.amount, 'currency', f.currency, 'status', f.status, 'processed_at', f.processed_at) order by f.created_at)
      from public.refunds f where f.booking_id in (select id from grp)), '[]'))
  from grp b
  join public.rooms r on r.id = b.room_id
  join public.room_types rt on rt.id = r.room_type_id
  join public.hotels h on h.id = b.hotel_id
  join public.reservation_statuses rs on rs.id = b.status_id
  left join public.hotel_settings hs on hs.hotel_id = h.id
  group by h.id, rt.id, hs.hotel_id
$$;

create or replace function public.find_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.bookings b
    where b.reference = v_ref
      and b.confirmed_at is not null
      and ((p_email is not null and lower(b.guest_email) = lower(trim(p_email)))
           or (v_uid is not null and b.user_id = v_uid)
           or app.manages_hotel(b.hotel_id))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.booking_json(v_ref);
end;
$$;

create or replace function app.notify_booking_change() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_hotel text;
  v_group text := coalesce(new.hold_group::text, new.id::text);
  v_rooms int;
  v_key text;
  v_by text;
begin
  select name into v_hotel from public.hotels where id = new.hotel_id;
  select count(*) into v_rooms from public.bookings
  where (new.hold_group is not null and hold_group = new.hold_group) or id = new.id;

  if new.confirmed_at is not null and old.confirmed_at is null and new.status_id = 2 then
    v_key := 'booking_confirmed:' || v_group;
    perform app.notify(new.user_id, 'guest', 'booking_confirmed', new.hotel_id, new.reference, 'Booking confirmed',
      format('%s, %s (%s).', v_hotel, app.stay_label(new.check_in, new.check_out), new.reference),
      '/booking/' || new.reference, 'db:bookings.confirmed', v_key,
      -- the checkout page already shows the confirmation
      '{"suppress_toast": true}');
    perform app.notify_staff('booking_confirmed', new.hotel_id, new.reference, 'New booking',
      format('%s booked %s room%s at %s, %s (%s, %s).', new.guest_name, v_rooms, case when v_rooms = 1 then '' else 's' end, v_hotel,
        app.stay_label(new.check_in, new.check_out), new.reference,
        case when new.payment_method = 'online' then 'paid online' else 'pay at the hotel' end),
      '/dashboard/bookings', 'db:bookings.confirmed', v_key);
  end if;

  if new.status_id = 4 and old.status_id = 2 then
    v_key := 'booking_cancelled:' || v_group || ':' || extract(epoch from coalesce(new.cancelled_at, now()))::text;
    v_by := case when new.cancelled_by = 'guest' then 'the guest' else 'the hotel' end;
    perform app.notify(new.user_id, 'guest', 'booking_cancelled', new.hotel_id, new.reference, 'Booking cancelled',
      format('%s, %s (%s) was cancelled by %s.%s', v_hotel, app.stay_label(new.check_in, new.check_out), new.reference,
        case when new.cancelled_by = 'guest' then 'you' else 'the hotel' end,
        case when new.payment_method = 'online' and new.payment_status = 'paid' and coalesce(new.refund_percent, 0) > 0
          then format(' A %s%% refund is on its way.', new.refund_percent) else '' end),
      '/booking/' || new.reference, 'db:bookings.cancelled', v_key);
    perform app.notify_staff('booking_cancelled', new.hotel_id, new.reference, 'Booking cancelled',
      format('%s (%s) at %s, %s, cancelled by %s.', new.reference, new.guest_name, v_hotel,
        app.stay_label(new.check_in, new.check_out), v_by),
      '/dashboard/bookings', 'db:bookings.cancelled', v_key);
  end if;
  return null;
end;
$$;

create or replace function app.stamp_cancellation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status_id = 4 and old.status_id = 2 then
    new.cancelled_at := now();
    new.cancelled_by := coalesce(new.cancelled_by, 'staff');
    -- The desk refunds in full; cancel_booking sets the guest's percentage itself.
    if new.payment_method = 'online' and new.payment_status = 'paid' then
      new.refund_percent := coalesce(new.refund_percent, 100);
    end if;
  elsif old.status_id = 4 and new.status_id <> 4 and old.cancelled_at is not null then
    if exists (select 1 from public.refunds where booking_id = new.id) then
      raise exception 'Booking % was refunded when it was cancelled, so it can''t be reopened: make a new booking', new.reference
        using errcode = 'RVB03';
    end if;
    new.cancelled_at := null;
    new.cancelled_by := null;
    new.refund_percent := null;
  end if;
  return new;
end;
$$;

create or replace function app.guest_cancel(v_ref text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.bookings;
  v_pct smallint;
  v_live int;
  v_started int;
begin
  select * into b from public.bookings x where x.reference = v_ref and x.confirmed_at is not null;
  if b.id is null then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;

  -- Lock the group, so two cancels (or a cancel and the desk) don't interleave.
  perform 1 from public.bookings x
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null))
  for update;
  select count(*) filter (where x.status_id = 2), count(*) filter (where x.status_id = 3 or x.checked_in_at is not null)
    into v_live, v_started
  from public.bookings x
  where x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null);

  if v_started > 0 then
    raise exception 'Booking % has already started (checked in), so it can''t be cancelled online: contact the hotel', v_ref
      using errcode = 'RVB01';
  end if;
  if v_live = 0 then
    return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', true);
  end if;

  v_pct := app.refund_percent_now(b.hotel_id, b.check_in);
  if v_pct is null then
    raise exception 'Check-in time for % has passed, so it can''t be cancelled online: contact the hotel', v_ref
      using errcode = 'RVB02';
  end if;

  update public.bookings x set status_id = 4, cancelled_by = 'guest',
    refund_percent = case when x.payment_method = 'online' and x.payment_status = 'paid' then v_pct end
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null))
    and x.status_id = 2;

  return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', false, 'refund_percent', v_pct);
end;
$$;
revoke all on function app.guest_cancel(text) from public, anon, authenticated;

create or replace function public.cancel_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.bookings x
    where x.reference = v_ref and x.confirmed_at is not null
      and ((p_email is not null and lower(x.guest_email) = lower(trim(p_email))) or (v_uid is not null and x.user_id = v_uid))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.guest_cancel(v_ref);
end;
$$;

drop function if exists app.awaiting_transfer(public.bookings);
