-- Rollback of 20261223120000_pay_at_hotel_requests.sql: online checkout without a card is a bank transfer again.
-- Requests still waiting are confirmed (pay at the hotel), so no guest loses a room; released ones stay cancelled.

drop function public.release_unconfirmed_bookings(int);
drop trigger follow_request_group on public.bookings;
drop function app.follow_request_group();

update public.bookings set status_id = 2 where status_id = 1 and confirm_by is not null and hold_expires_at is null;
-- Released before the hotel confirmed them: keep them visible to their guests (find_booking needs confirmed_at).
update public.bookings set confirmed_at = created_at where confirm_by is not null and confirmed_at is null;

create or replace function app.awaiting_transfer(b public.bookings) returns boolean
language sql immutable set search_path = '' as $$
  select b.status_id = 1 and b.hold_expires_at is null and b.payment_method = 'bank_transfer'
$$;
revoke all on function app.awaiting_transfer(public.bookings) from public, anon, authenticated;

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
  v_rooms int;
  v_key text := 'booking_pending:' || p_group::text;
begin
  -- Sent again (double click, second tab): the bank-transfer booking is already waiting for the hotel.
  if exists (select 1 from public.bookings b where b.hold_group = p_group and b.hold_expires_at is null
             and b.payment_method = 'bank_transfer' and app.owns_hold(b.client_id, b.user_id, p_client_id)) then
    select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;
    return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', true);
  end if;
  if app.lock_checkout_hold(p_group, p_client_id) = 'confirmed' then
    select * into v_first from public.bookings b where b.hold_group = p_group order by b.reference limit 1;
    return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', true);
  end if;

  -- hotel_settings.accept_pay_at_hotel is now the "bank transfer" way to pay (not by card).
  select h.name, coalesce(hs.accept_pay_at_hotel, true) as pay_at_hotel into v_hotel
  from public.bookings b join public.hotels h on h.id = b.hotel_id left join public.hotel_settings hs on hs.hotel_id = h.id
  where b.hold_group = p_group limit 1;
  if not v_hotel.pay_at_hotel then
    raise exception '% takes card payment only: choose Pay now', v_hotel.name using errcode = 'RVP01';
  end if;

  v_first := app.save_checkout_details(p_group, p_guest_name, p_guest_email, p_guest_phone, p_services, p_special_requests);

  -- A payment the guest started and left is no longer the way this booking is paid.
  update public.payment_attempts set status = 'abandoned', failure_reason = 'Guest chose bank transfer'
  where hold_group = p_group and status = 'initialized';

  -- Stays pending (and keeps its rooms: no hold expiry) until the hotel sees the transfer and confirms it at the desk.
  update public.bookings b set
    payment_method = 'bank_transfer', payment_status = 'unpaid',
    hold_expires_at = null,
    notes = concat_ws(' · ', nullif(b.notes, ''), 'Booked online, bank transfer: confirm when it arrives')
  where b.hold_group = p_group;

  select count(*) into v_rooms from public.bookings where hold_group = p_group;
  perform app.notify(v_first.user_id, 'guest', 'booking_pending', v_first.hotel_id, v_first.reference, 'Booking received',
    format('%s, %s (%s): the hotel is confirming your bank transfer.', v_hotel.name,
      app.stay_label(v_first.check_in, v_first.check_out), v_first.reference),
    '/booking/' || v_first.reference, 'db:bookings.pending', v_key,
    '{"suppress_toast": true}'); -- the checkout page already says so
  perform app.notify_staff('booking_pending', v_first.hotel_id, v_first.reference, 'Bank transfer to confirm',
    format('%s booked %s room%s at %s, %s (%s). Confirm the booking once the transfer arrives.', v_first.guest_name, v_rooms,
      case when v_rooms = 1 then '' else 's' end, v_hotel.name, app.stay_label(v_first.check_in, v_first.check_out), v_first.reference),
    '/dashboard/bookings', 'db:bookings.pending', v_key);

  return app.booking_json(v_first.reference) || jsonb_build_object('already_confirmed', false);
end;
$$;

create or replace function app.booking_json(p_reference text) returns jsonb
language sql stable security definer set search_path = '' as $$
  with target as (
    select b.id, b.hold_group from public.bookings b where b.reference = upper(trim(p_reference))
  ), grp as (
    select b.* from public.bookings b, target t
    where b.id = t.id or (t.hold_group is not null and b.hold_group = t.hold_group and (
      (b.status_id in (2, 3, 4) and b.confirmed_at is not null)
      -- a checked-out bank-transfer booking, also while it waits for the hotel (pending) or after it was cancelled
      -- unconfirmed: holds always carry an expiry, and only complete_checkout sets bank_transfer (clearing it)
      or (b.status_id in (1, 2, 3, 4) and b.hold_expires_at is null and b.payment_method = 'bank_transfer')))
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
      'city', h.city, 'country', h.country, 'cover_image', h.cover_image, 'phone', h.phone,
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
      and (b.confirmed_at is not null or (b.hold_expires_at is null and b.payment_method = 'bank_transfer'))
      and ((p_email is not null and lower(b.guest_email) = lower(trim(p_email)))
           or (v_uid is not null and b.user_id = v_uid)
           or app.manages_hotel(b.hotel_id))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.booking_json(v_ref);
end;
$$;

create or replace function app.stamp_cancellation() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status_id = 4 and (old.status_id = 2 or app.awaiting_transfer(old)) then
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
  select * into b from public.bookings x
  where x.reference = v_ref and (x.confirmed_at is not null or (x.hold_expires_at is null and x.payment_method = 'bank_transfer'));
  if b.id is null then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;

  -- Lock the group, so two cancels (or a cancel and the desk) don't interleave.
  perform 1 from public.bookings x
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group
         and (x.confirmed_at is not null or app.awaiting_transfer(x))))
  for update;
  select count(*) filter (where x.status_id = 2 or app.awaiting_transfer(x)), count(*) filter (where x.status_id = 3 or x.checked_in_at is not null)
    into v_live, v_started
  from public.bookings x
  where x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group
        and (x.confirmed_at is not null or app.awaiting_transfer(x)));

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
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group))
    and (x.status_id = 2 and x.confirmed_at is not null or app.awaiting_transfer(x));

  return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', false, 'refund_percent', v_pct);
end;
$$;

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
    where x.reference = v_ref and (x.confirmed_at is not null or (x.hold_expires_at is null and x.payment_method = 'bank_transfer'))
      and ((p_email is not null and lower(x.guest_email) = lower(trim(p_email))) or (v_uid is not null and x.user_id = v_uid))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.guest_cancel(v_ref);
end;
$$;

create or replace function app.confirm_pending_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status_id = 1 and new.status_id = 2 and old.hold_expires_at is null and new.confirmed_at is null then
    new.confirmed_at := now();
    -- The hotel confirms a bank transfer once the money is in its account.
    if new.payment_method = 'bank_transfer' then
      new.payment_status := 'paid';
    end if;
  end if;
  return new;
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
  v_stay text;
  v_now text := extract(epoch from now())::text;
begin
  select name into v_hotel from public.hotels where id = new.hotel_id;
  select count(*) into v_rooms from public.bookings
  where (new.hold_group is not null and hold_group = new.hold_group) or id = new.id;
  v_stay := app.stay_label(new.check_in, new.check_out);

  if new.confirmed_at is not null and old.confirmed_at is null and new.status_id = 2 then
    v_key := 'booking_confirmed:' || v_group;
    perform app.notify(new.user_id, 'guest', 'booking_confirmed', new.hotel_id, new.reference, 'Booking confirmed',
      format('%s, %s (%s).%s', v_hotel, v_stay, new.reference,
        case when new.payment_method = 'bank_transfer' and new.payment_status = 'paid' then ' Your transfer was received: your receipt is in your email.' else '' end),
      '/booking/' || new.reference, 'db:bookings.confirmed', v_key,
      -- the checkout page already shows the confirmation; a bank transfer is confirmed later by the hotel, so tell the guest
      case when new.payment_method = 'bank_transfer' then '{}'::jsonb else '{"suppress_toast": true}'::jsonb end);
    perform app.notify_staff('booking_confirmed', new.hotel_id, new.reference, 'New booking',
      format('%s booked %s room%s at %s, %s (%s, %s).', new.guest_name, v_rooms, case when v_rooms = 1 then '' else 's' end, v_hotel,
        v_stay, new.reference,
        case new.payment_method when 'online' then 'paid online' when 'bank_transfer' then 'bank transfer' else 'pay at the hotel' end),
      '/dashboard/bookings', 'db:bookings.confirmed', v_key);

  elsif new.status_id = 4 and (old.status_id = 2 or app.awaiting_transfer(old)) then
    v_key := 'booking_cancelled:' || v_group || ':' || extract(epoch from coalesce(new.cancelled_at, now()))::text;
    v_by := case when new.cancelled_by = 'guest' then 'the guest' else 'the hotel' end;
    perform app.notify(new.user_id, 'guest', 'booking_cancelled', new.hotel_id, new.reference, 'Booking cancelled',
      format('%s, %s (%s) was cancelled by %s.%s', v_hotel, v_stay, new.reference,
        case when new.cancelled_by = 'guest' then 'you' else 'the hotel' end,
        case when new.payment_method = 'online' and new.payment_status = 'paid' and coalesce(new.refund_percent, 0) > 0
          then format(' A %s%% refund is on its way.', new.refund_percent) else '' end),
      '/booking/' || new.reference, 'db:bookings.cancelled', v_key);
    perform app.notify_staff('booking_cancelled', new.hotel_id, new.reference, 'Booking cancelled',
      format('%s (%s) at %s, %s, cancelled by %s.', new.reference, new.guest_name, v_hotel, v_stay, v_by),
      '/dashboard/bookings', 'db:bookings.cancelled', v_key);

  elsif new.status_id = 3 and old.status_id is distinct from 3 then
    -- The stay is over: thank the guest and ask for a review of the room.
    perform app.notify(new.user_id, 'guest', 'stay_completed', new.hotel_id, new.reference, 'Thanks for staying',
      format('Your stay at %s, %s (%s), is complete. How was your room? Leave a review.', v_hotel, v_stay, new.reference),
      '/account/bookings?tab=past', 'db:bookings.completed', 'stay_completed:' || v_group);

  elsif old.status_id is distinct from new.status_id
     or (new.status_id = 2 and (old.checked_in_at is null) <> (new.checked_in_at is null)) then
    -- Any other desk move (checked in, back to pending, reopened): the guest sees the new status.
    -- One notification for rooms booked together: the key is the same for every row of one update.
    if not (old.status_id = 1 and old.hold_expires_at is not null) then
      perform app.notify(new.user_id, 'guest', 'booking_updated', new.hotel_id, new.reference,
        case when new.status_id = 2 and new.checked_in_at is not null then 'You''re checked in'
             else 'Booking ' || app.booking_status_label(new.status_id, new.checked_in_at) end,
        format('%s, %s (%s) is now %s.', v_hotel, v_stay, new.reference, app.booking_status_label(new.status_id, new.checked_in_at)),
        '/booking/' || new.reference, 'db:bookings.updated',
        'booking_updated:' || v_group || ':' || new.status_id || ':' || (new.checked_in_at is not null)::text || ':' || v_now);
    end if;
  end if;
  return null;
end;
$$;

create or replace function app.after_cancellation() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  a public.payment_attempts;
  v_amount numeric;
  v_left numeric;
begin
  if not (new.status_id = 4 and old.status_id = 2) then return null; end if;

  if new.payment_method = 'online' and new.payment_status = 'paid' and coalesce(new.refund_percent, 0) > 0 then
    select * into a from public.payment_attempts
    where hold_group = new.hold_group and status = 'success' and not needs_refund
    order by paid_at limit 1;
    if a.id is not null then
      select a.amount - coalesce(sum(r.amount), 0) into v_left
      from public.refunds r where r.attempt_id = a.id and r.status <> 'failed';
      v_amount := least(round(new.total * new.refund_percent / 100.0, 2), v_left);
      if v_amount > 0 then
        insert into public.refunds (reference, attempt_id, booking_id, hotel_id, booking_reference, guest_email,
          amount, currency, provider, requested_by, reason)
        values (app.new_refund_reference(), a.id, new.id, new.hotel_id, new.reference, a.guest_email,
          v_amount, a.currency, a.provider, new.cancelled_by,
          format('Cancelled by %s: %s%% of %s', case when new.cancelled_by = 'guest' then 'the guest' else 'the hotel' end,
            new.refund_percent, new.reference))
        on conflict do nothing;
      end if;
    end if;
  end if;

  -- One email per cancellation: rooms cancelled together share the same moment.
  perform app.queue_email('booking_cancelled',
    'booking_cancelled:' || coalesce(new.hold_group::text, new.id::text) || ':' || extract(epoch from new.cancelled_at)::text,
    new.hotel_id, new.reference, new.guest_email,
    jsonb_build_object('cancelled_by', new.cancelled_by));
  return null;
end;
$$;

create or replace function app.log_booking_status() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_from text;
  v_to text := app.desk_status(new.status_id, new.checked_in_at);
  v_uid uuid := (select auth.uid());
begin
  if new.hold_group is not null and new.confirmed_at is null then return null; end if;
  if tg_op = 'UPDATE' and (old.confirmed_at is not null or old.hold_group is null) then
    v_from := app.desk_status(old.status_id, old.checked_in_at);
  end if;
  if v_from is not distinct from v_to then return null; end if;
  insert into public.booking_status_logs (booking_id, hotel_id, booking_reference, from_status, to_status, actor_id, actor_kind)
  values (new.id, new.hotel_id, new.reference, v_from, v_to, v_uid,
    case when v_uid is null then 'system' when app.is_admin() then 'staff' else 'guest' end);
  return null;
end;
$$;

create or replace function public.my_bookings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(app.booking_json(g.reference) order by g.check_in desc, g.reference), '[]'::jsonb)
  from (
    select distinct on (coalesce(b.hold_group, b.id)) b.reference, b.check_in
    from public.bookings b
    where b.user_id = (select auth.uid()) and b.confirmed_at is not null
    order by coalesce(b.hold_group, b.id), b.reference
  ) g
$$;

create or replace function public.my_emails() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'kind', e.kind, 'status', e.status, 'booking_reference', e.booking_reference,
      'to_email', e.to_email, 'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name),
      'amount', e.payload -> 'amount', 'currency', e.payload ->> 'currency',
      'created_at', e.created_at, 'sent_at', e.sent_at)
    order by e.created_at desc), '[]'::jsonb)
  from public.email_outbox e
  join public.hotels h on h.id = e.hotel_id
  where (select auth.uid()) is not null
    and exists (select 1 from public.bookings b where b.reference = e.booking_reference and b.user_id = (select auth.uid()))
$$;

create or replace function public.issue_booking_link(p_reference text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_out date;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  select max(x.check_out) into v_out from public.bookings b
  join public.bookings x on x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null)
  where b.reference = v_ref and b.confirmed_at is not null;
  if v_out is null then
    raise exception 'No confirmed booking %', v_ref using errcode = 'P0002';
  end if;
  insert into public.booking_links (booking_reference, token_hash, expires_at)
  values (v_ref, app.link_hash(v_token), greatest(v_out + 30, now() + interval '7 days'));
  return v_token;
end;
$$;

create or replace function app.desk_bookings() returns table (
  id uuid, reference text, hotel_id uuid, hotel_name text, room_id uuid, room_name text,
  guest_id text, guest_name text, guest_email text,
  check_in date, check_out date, status text, total numeric, currency text, created_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  with mine as materialized (select h.id, h.name from public.hotels h where app.manages_hotel(h.id))
  select b.id, b.reference, b.hotel_id, h.name, b.room_id, t.name || ' · ' || r.room_number,
         coalesce(u.id::text, 'contact:' || lower(b.guest_email), 'hold:' || b.id),
         coalesce(u.full_name, b.guest_name, ''), coalesce(u.email, b.guest_email, ''),
         b.check_in, b.check_out,
         case b.status_id when 1 then 'pending' when 3 then 'checked_out' when 4 then 'cancelled'
           else case when b.checked_in_at is null then 'confirmed' else 'checked_in' end end,
         b.total, b.currency, b.created_at
  from public.bookings b
  join public.rooms r on r.id = b.room_id
  join public.room_types t on t.id = r.room_type_id
  join mine h on h.id = b.hotel_id
  left join public.users u on u.id = b.user_id
  where b.status_id in (1, 2, 3, 4)
    and (b.hold_group is null or b.status_id = 1 or b.confirmed_at is not null)
    and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())
$$;

create or replace function public.admin_bookings_page(
  p_filter text default 'all', p_search text default '', p_hotel uuid default null, p_room uuid default null,
  p_from date default null, p_to date default null, p_today date default current_date,
  p_page int default 1, p_page_size int default 20
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_search text := lower(trim(coalesce(p_search, '')));
  v_size int := least(greatest(p_page_size, 1), 100);
  v_asc boolean := p_filter in ('upcoming', 'scheduled');
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the bookings list' using errcode = '42501';
  end if;
  if p_filter not in ('upcoming', 'in_house', 'past', 'cancelled', 'all', 'scheduled') then
    raise exception 'Unknown bookings filter: %', p_filter using errcode = '22023';
  end if;
  return (
    with desk as materialized (select * from app.desk_bookings()),
    hits as materialized (
      select d.*,
             d.status in ('pending', 'confirmed') and d.check_out >= p_today as upcoming,
             d.status <> 'cancelled' and d.check_out >= p_today as scheduled
      from desk d
      where (p_hotel is null or d.hotel_id = p_hotel)
        and (p_room is null or d.room_id = p_room)
        and (p_from is null or d.check_out > p_from)
        and (p_to is null or d.check_in <= p_to)
        -- position(), not LIKE: a % or _ in the search is just a character.
        and (v_search = '' or position(v_search in lower(d.reference)) > 0 or position(v_search in lower(d.guest_name)) > 0
             or position(v_search in lower(d.guest_email)) > 0 or position(v_search in lower(d.room_name)) > 0)
    ),
    shown as materialized (
      select x.*, row_number() over (
               order by case when v_asc then x.check_in end, case when not v_asc then x.check_in end desc, x.created_at desc, x.id) as n
      from hits x
      where case p_filter when 'upcoming' then x.upcoming when 'scheduled' then x.scheduled when 'in_house' then x.status = 'checked_in'
              when 'past' then x.status = 'checked_out' when 'cancelled' then x.status = 'cancelled' else true end
    ),
    -- A page past the end (the list got shorter) becomes the last page.
    pg as (select count(*)::int as total, least(greatest(p_page, 1), greatest(ceil(count(*) / v_size::numeric)::int, 1)) as page from shown)
    select jsonb_build_object(
      'total', pg.total, 'page', pg.page, 'page_size', v_size,
      'ids', coalesce((select jsonb_agg(s.id order by s.n) from shown s where s.n > (pg.page - 1) * v_size and s.n <= pg.page * v_size), '[]'),
      'counts', (select jsonb_build_object(
        'all', count(*), 'upcoming', count(*) filter (where x.upcoming), 'in_house', count(*) filter (where x.status = 'checked_in'),
        'past', count(*) filter (where x.status = 'checked_out'), 'cancelled', count(*) filter (where x.status = 'cancelled')) from hits x),
      'booked', coalesce((select jsonb_agg(jsonb_build_object('currency', m.currency, 'amount', m.amount) order by m.currency)
                          from (select x.currency, sum(x.total) as amount from hits x where x.upcoming or x.status = 'checked_in' group by x.currency) m), '[]'),
      'hotels', coalesce((select jsonb_agg(jsonb_build_object('id', o.hotel_id, 'name', o.hotel_name) order by o.hotel_name)
                          from (select distinct d.hotel_id, d.hotel_name from desk d) o), '[]'))
    from pg
  );
end;
$$;

create or replace function app.release_caller_holds(p_client_id text, p_group uuid default null) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare v jsonb;
begin
  with released as (
    update public.bookings b set status_id = 4,
      notes = concat_ws(' · ', nullif(b.notes, ''), 'Hold released ' || to_char(now(), 'YYYY-MM-DD HH24:MI'))
    where b.status_id = 1 and b.hold_group is not null
      and (p_group is null or b.hold_group = p_group)
      and app.owns_hold(b.client_id, b.user_id, p_client_id)
    returning b.reference, b.hotel_id, b.hold_group
  )
  select coalesce(jsonb_agg(jsonb_build_object('reference', x.reference, 'hotel_name', h.name, 'hold_group', x.hold_group)
                            order by x.reference), '[]')
    into v
  from released x join public.hotels h on h.id = x.hotel_id;
  return v;
end;
$$;

drop function app.is_request(public.bookings);
drop function app.awaiting_hotel(public.bookings);
drop function app.confirm_deadline(date);
drop function app.phone_key(text);

create policy "guests create own pending bookings" on public.bookings
  for insert to authenticated with check (
    user_id = (select auth.uid()) and status_id = 1 and app.hotel_is_public(hotel_id)
    and checked_in_at is null and checked_out_at is null);
create policy "guests add services to own pending bookings" on public.booking_services
  for insert to authenticated with check (exists (
    select 1 from public.bookings b
    where b.id = booking_id and b.user_id = (select auth.uid()) and b.status_id = 1));

delete from public.email_outbox where kind in ('booking_received', 'booking_to_confirm');
alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed', 'demo_confirmed', 'demo_cancelled',
    'subscription_paid', 'subscription_ending', 'subscription_ended', 'subscription_locked'));

update public.bookings set cancelled_by = 'staff' where cancelled_by = 'system';
alter table public.bookings drop constraint bookings_cancelled_by;
alter table public.bookings add constraint bookings_cancelled_by check (cancelled_by in ('guest', 'staff'));
drop index public.bookings_confirm_by_idx;
alter table public.bookings drop column confirm_by;
