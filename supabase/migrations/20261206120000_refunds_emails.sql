-- Stage 10b: cancellations, refunds and booking emails.
--
--   Policy     hotel_settings.free_cancellation_hours (full refund until that many hours before
--              check-in) and late_cancellation_refund_percent (refund after that, until check-in).
--              Times are the check-in date + the hotel's check-in time, counted in UTC (hotels have
--              no time zone yet).
--   Cancel     public.cancel_booking: the guest (reference + email, or their own account) cancels
--              every room booked together. The desk cancels through a status change. Either way the
--              bookings trigger records who cancelled and, for a booking paid online, queues a refund:
--              the guest gets the policy's percentage, a desk cancellation refunds in full.
--   Refunds    public.refunds, one per cancelled booking (or one for a payment that could not be
--              booked). Only the Edge Function (service role) moves them on: pending → processing
--              (sent to Paystack) → processed | failed. A processed refund writes a negative row to the
--              append-only ledger and updates the booking's payment_status.
--   Emails     public.email_outbox, filled by triggers (booking confirmed, booking cancelled, refund
--              processed) and sent by the Edge Function (Resend, or logged without a key).
--
-- New SQLSTATEs: RVB01 already checked in, RVB02 too late to cancel online, RVB03 a refunded booking
-- can't be reopened.

-- ---------------------------------------------------------------------------
-- Policy and booking columns
-- ---------------------------------------------------------------------------
alter table public.hotel_settings
  add column free_cancellation_hours smallint not null default 24
    constraint hotel_settings_free_cancellation_hours check (free_cancellation_hours between 0 and 720),
  add column late_cancellation_refund_percent smallint not null default 0
    constraint hotel_settings_late_refund_percent check (late_cancellation_refund_percent between 0 and 100);

alter table public.bookings
  add column cancelled_at timestamptz,
  add column cancelled_by text constraint bookings_cancelled_by check (cancelled_by in ('guest', 'staff')),
  -- the share of the booking's total the guest gets back (set when a paid booking is cancelled)
  add column refund_percent smallint constraint bookings_refund_percent check (refund_percent between 0 and 100);

alter table public.bookings drop constraint bookings_payment_status;
alter table public.bookings add constraint bookings_payment_status
  check (payment_status in ('unpaid', 'paid', 'partially_refunded', 'refunded'));

-- When does the free window close, and when does the stay start? (UTC; see the header.)
create function app.cancellation_terms(p_hotel uuid, p_check_in date) returns jsonb
language sql stable security definer set search_path = '' as $$
  with s as (
    select coalesce(hs.check_in_time, '15:00'::time) as cit, coalesce(hs.free_cancellation_hours, 24)::int as fh,
           coalesce(hs.late_cancellation_refund_percent, 0)::int as lp
    from (select 1) one left join public.hotel_settings hs on hs.hotel_id = p_hotel
  ), t as (
    select (p_check_in + s.cit) at time zone 'UTC' as ci, s.fh, s.lp from s
  )
  select jsonb_build_object('check_in_at', t.ci, 'free_until', t.ci - make_interval(hours => t.fh),
    'free_cancellation_hours', t.fh, 'late_refund_percent', t.lp)
  from t
$$;

-- The percentage a guest would get back if they cancelled now; null once the stay has started.
create function app.refund_percent_now(p_hotel uuid, p_check_in date) returns smallint
language sql stable security definer set search_path = '' as $$
  select case
    when now() < (t ->> 'free_until')::timestamptz then 100
    when now() < (t ->> 'check_in_at')::timestamptz then (t ->> 'late_refund_percent')::smallint
  end::smallint
  from app.cancellation_terms(p_hotel, p_check_in) t
$$;

-- ---------------------------------------------------------------------------
-- Refunds
-- ---------------------------------------------------------------------------
create table public.refunds (
  id uuid primary key default gen_random_uuid(),
  reference text not null unique check (reference ~ '^RVR-[0-9A-F]{20}$'),
  attempt_id uuid not null references public.payment_attempts (id),
  -- the cancelled booking; null for a payment whose rooms could not be booked at all
  booking_id uuid references public.bookings (id) on delete set null,
  hotel_id uuid not null references public.hotels (id),
  booking_reference text not null,
  guest_email text not null,
  amount numeric(14, 2) not null check (amount > 0),
  currency text not null check (currency ~ '^[A-Z]{3}$'),
  provider text not null check (provider in ('paystack', 'simulated')),
  requested_by text not null check (requested_by in ('guest', 'staff', 'system')),
  reason text not null check (length(reason) between 1 and 300),
  status text not null default 'pending' check (status in ('pending', 'processing', 'processed', 'failed')),
  provider_reference text,
  failure_reason text check (failure_reason is null or length(failure_reason) <= 300),
  processed_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (status <> 'processed' or processed_at is not null)
);
create unique index refunds_one_per_booking on public.refunds (booking_id) where booking_id is not null;
create unique index refunds_one_unbooked on public.refunds (attempt_id) where booking_id is null;
create index refunds_hotel_idx on public.refunds (hotel_id, created_at desc);
create index refunds_open_idx on public.refunds (status) where status in ('pending', 'processing');
create trigger set_updated_at before update on public.refunds
  for each row execute function app.set_updated_at();

alter table public.refunds enable row level security;
create policy "staff read their hotels' refunds" on public.refunds
  for select to authenticated using (app.manages_hotel(hotel_id));
-- Guests see their refunds through the confirmation (booking_json); only the Edge Function writes.
revoke all on public.refunds from anon, authenticated;
grant select on public.refunds to authenticated;
grant all on public.refunds to service_role;

-- Never refund more than was paid.
create function app.check_refund_total() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_paid numeric; v_refunded numeric;
begin
  select amount into v_paid from public.payment_attempts where id = new.attempt_id and status = 'success';
  if v_paid is null then
    raise exception 'Only a successful payment can be refunded' using errcode = '23514';
  end if;
  select coalesce(sum(amount), 0) into v_refunded from public.refunds
  where attempt_id = new.attempt_id and status <> 'failed' and id <> new.id;
  if new.status <> 'failed' and v_refunded + new.amount > v_paid then
    raise exception 'Refunds of payment % would exceed the % paid', new.attempt_id, v_paid using errcode = '23514';
  end if;
  return new;
end;
$$;
create trigger check_refund_total before insert or update of amount, status on public.refunds
  for each row execute function app.check_refund_total();

-- The ledger links each refund row to its refund (one row per refund).
alter table public.payment_transactions add column refund_id uuid references public.refunds (id);
create unique index payment_transactions_one_refund on public.payment_transactions (refund_id) where refund_id is not null;
alter table public.payment_transactions add constraint payment_transactions_refund_link
  check ((kind = 'refund') = (refund_id is not null));

-- A new refund reference, like the payment ones.
create function app.new_refund_reference() returns text
language sql volatile set search_path = '' as $$
  select 'RVR-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 20))
$$;

-- ---------------------------------------------------------------------------
-- Email outbox
-- ---------------------------------------------------------------------------
create table public.email_outbox (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed')),
  -- one email per event: a group of rooms confirmed or cancelled together sends one email
  dedupe_key text not null unique,
  hotel_id uuid not null references public.hotels (id),
  booking_reference text not null,
  to_email text not null check (to_email ~ '^[^@\s]+@[^@\s]+$'),
  -- what the template needs beyond the booking (e.g. the refund)
  payload jsonb not null default '{}' check (jsonb_typeof(payload) = 'object'),
  status text not null default 'pending' check (status in ('pending', 'sending', 'sent', 'logged', 'failed')),
  attempts smallint not null default 0,
  provider_id text,
  last_error text check (last_error is null or length(last_error) <= 500),
  sent_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index email_outbox_open_idx on public.email_outbox (created_at) where status in ('pending', 'sending', 'failed');
create index email_outbox_hotel_idx on public.email_outbox (hotel_id, created_at desc);
create trigger set_updated_at before update on public.email_outbox
  for each row execute function app.set_updated_at();

alter table public.email_outbox enable row level security;
create policy "staff read their hotels' emails" on public.email_outbox
  for select to authenticated using (app.manages_hotel(hotel_id));
revoke all on public.email_outbox from anon, authenticated;
grant select on public.email_outbox to authenticated;
grant all on public.email_outbox to service_role;

create function app.queue_email(p_kind text, p_key text, p_hotel uuid, p_reference text, p_to text, p_payload jsonb default '{}')
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.email_outbox (kind, dedupe_key, hotel_id, booking_reference, to_email, payload)
  select p_kind, p_key, p_hotel, p_reference, lower(trim(p_to)), coalesce(p_payload, '{}')
  where p_to is not null and trim(p_to) ~ '^[^@\s]+@[^@\s]+$'
  on conflict (dedupe_key) do nothing
$$;

-- ---------------------------------------------------------------------------
-- Cancelling, whoever does it
-- ---------------------------------------------------------------------------
-- Before: stamp who cancelled and when; a refunded booking can't be reopened.
create function app.stamp_cancellation() returns trigger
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
create trigger stamp_cancellation before update of status_id on public.bookings
  for each row execute function app.stamp_cancellation();

-- After: queue the refund and the email.
create function app.after_cancellation() returns trigger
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
create trigger after_cancellation after update of status_id on public.bookings
  for each row execute function app.after_cancellation();

-- A confirmation email when online checkout or payment confirms a booking.
create function app.queue_confirmation_email() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.confirmed_at is not null and old.confirmed_at is null and new.status_id = 2 then
    perform app.queue_email('booking_confirmed', 'booking_confirmed:' || coalesce(new.hold_group::text, new.id::text),
      new.hotel_id, new.reference, new.guest_email);
  end if;
  return null;
end;
$$;
create trigger queue_confirmation_email after update of confirmed_at on public.bookings
  for each row execute function app.queue_confirmation_email();

-- Paid, but the rooms could not be booked (confirm_paid_hold set needs_refund): refund it all.
create function app.refund_unbooked_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.status = 'success' and new.needs_refund and not (old.status = 'success' and old.needs_refund) then
    insert into public.refunds (reference, attempt_id, hotel_id, booking_reference, guest_email, amount, currency,
      provider, requested_by, reason)
    values (app.new_refund_reference(), new.id, new.hotel_id, new.booking_reference, new.guest_email, new.amount,
      new.currency, new.provider, 'system', left(coalesce(new.failure_reason, 'Paid, but the rooms could not be booked'), 300))
    on conflict do nothing;
  end if;
  return null;
end;
$$;
create trigger refund_unbooked_payment after update of status, needs_refund on public.payment_attempts
  for each row execute function app.refund_unbooked_payment();

-- A processed refund: ledger row, booking payment status, email.
create function app.after_refund_processed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_refunded numeric; v_total numeric;
begin
  if new.status <> 'processed' or old.status = 'processed' then return null; end if;
  insert into public.payment_transactions (hotel_id, attempt_id, refund_id, booking_reference, kind, amount, currency, provider, provider_reference)
  values (new.hotel_id, new.attempt_id, new.id, new.booking_reference, 'refund', -new.amount, new.currency, new.provider, new.provider_reference)
  on conflict do nothing;
  if new.booking_id is not null then
    select b.total into v_total from public.bookings b where b.id = new.booking_id;
    select coalesce(sum(amount), 0) into v_refunded from public.refunds where booking_id = new.booking_id and status = 'processed';
    update public.bookings set payment_status = case when v_refunded >= v_total then 'refunded' else 'partially_refunded' end
    where id = new.booking_id;
  end if;
  perform app.queue_email('refund_processed', 'refund_processed:' || new.id, new.hotel_id, new.booking_reference, new.guest_email,
    jsonb_build_object('refund_reference', new.reference, 'amount', new.amount, 'currency', new.currency, 'reason', new.reason));
  return null;
end;
$$;
create trigger after_refund_processed after update of status on public.refunds
  for each row execute function app.after_refund_processed();

-- ---------------------------------------------------------------------------
-- The confirmation now says what cancelling would cost, and lists refunds
-- ---------------------------------------------------------------------------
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

-- ---------------------------------------------------------------------------
-- The guest cancels
-- ---------------------------------------------------------------------------
-- Every room booked together, by reference + email or by the signed-in guest who booked.
-- Repeat-safe: an already cancelled booking comes back with already_cancelled.
create function public.cancel_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
  b public.bookings;
  v_pct smallint;
  v_live int;
  v_started int;
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  select * into b from public.bookings x
  where x.reference = v_ref and x.confirmed_at is not null
    and ((p_email is not null and lower(x.guest_email) = lower(trim(p_email))) or (v_uid is not null and x.user_id = v_uid));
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

-- ---------------------------------------------------------------------------
-- Service role: refunds and emails, moved on by the Edge Function
-- ---------------------------------------------------------------------------
-- Take up to p_limit open refunds to send (pending, or failed ones a retry put back to pending).
create function public.claim_refunds(p_limit int default 10) returns setof jsonb
language sql volatile security definer set search_path = '' as $$
  with picked as (
    select r.id from public.refunds r where r.status = 'pending' order by r.created_at limit greatest(1, least(p_limit, 50))
    for update skip locked
  ), upd as (
    update public.refunds r set status = 'processing' from picked where r.id = picked.id returning r.*
  )
  select jsonb_build_object('id', u.id, 'reference', u.reference, 'amount', u.amount,
    'amount_subunit', round(u.amount * 100)::bigint, 'currency', u.currency, 'provider', u.provider,
    'payment_reference', a.reference, 'payment_provider_reference', a.provider_reference, 'reason', u.reason)
  from upd u join public.payment_attempts a on a.id = u.attempt_id
$$;

-- Record what the provider said. Allowed: processing → processed | failed (or stays processing with
-- the provider's id), failed → pending (retry). A processed refund never changes again.
create function public.update_refund(p_reference text, p_status text, p_provider_reference text default null, p_reason text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare r public.refunds;
begin
  select * into r from public.refunds where reference = upper(trim(coalesce(p_reference, ''))) for update;
  if r.id is null then raise exception 'Refund not found' using errcode = 'P0002'; end if;
  if r.status = 'processed' or r.status = p_status and p_status <> 'processing' then
    return to_jsonb(r);
  end if;
  if not ((r.status = 'processing' and p_status in ('processing', 'processed', 'failed'))
          or (r.status = 'pending' and p_status in ('processed', 'failed'))
          or (r.status = 'failed' and p_status = 'pending')
          -- sent nowhere yet (the server stopped mid-way): safe to try again
          or (r.status = 'processing' and r.provider_reference is null and p_status = 'pending')) then
    raise exception 'A % refund can''t become %', r.status, p_status using errcode = '22023';
  end if;
  update public.refunds set status = p_status,
    provider_reference = coalesce(p_provider_reference, provider_reference),
    failure_reason = case when p_status = 'failed' then left(coalesce(p_reason, 'Refund failed'), 300) when p_status = 'processed' then null else failure_reason end,
    processed_at = case when p_status = 'processed' then now() end
  where id = r.id returning * into r;
  return to_jsonb(r);
end;
$$;

-- Take up to p_limit emails to send: pending, failed with attempts left, or stuck "sending".
create function public.claim_emails(p_limit int default 10) returns setof public.email_outbox
language sql volatile security definer set search_path = '' as $$
  with picked as (
    select e.id from public.email_outbox e
    where e.status = 'pending'
       or (e.status = 'failed' and e.attempts < 5)
       or (e.status = 'sending' and e.updated_at < now() - interval '10 minutes')
    order by e.created_at limit greatest(1, least(p_limit, 50))
    for update skip locked
  )
  update public.email_outbox e set status = 'sending', attempts = e.attempts + 1
  from picked where e.id = picked.id returning e.*
$$;

create function public.finish_email(p_id uuid, p_status text, p_provider_id text default null, p_error text default null)
returns void language plpgsql volatile security definer set search_path = '' as $$
begin
  if p_status not in ('sent', 'logged', 'failed') then
    raise exception 'An email ends sent, logged or failed' using errcode = '22023';
  end if;
  update public.email_outbox set status = p_status, provider_id = p_provider_id, last_error = left(p_error, 500),
    sent_at = case when p_status in ('sent', 'logged') then now() end
  where id = p_id;
end;
$$;

-- What an email template needs about the booking (the Edge Function renders it).
create function public.booking_for_email(p_reference text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select app.booking_json(p_reference)
$$;

-- ---------------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------------
revoke all on function app.cancellation_terms(uuid, date) from public;
revoke all on function app.refund_percent_now(uuid, date) from public;
revoke all on function app.check_refund_total() from public;
revoke all on function app.new_refund_reference() from public;
revoke all on function app.queue_email(text, text, uuid, text, text, jsonb) from public;
revoke all on function app.stamp_cancellation() from public;
revoke all on function app.after_cancellation() from public;
revoke all on function app.queue_confirmation_email() from public;
revoke all on function app.refund_unbooked_payment() from public;
revoke all on function app.after_refund_processed() from public;
revoke all on function public.cancel_booking(text, text) from public;
revoke all on function public.claim_refunds(int) from public;
revoke all on function public.update_refund(text, text, text, text) from public;
revoke all on function public.claim_emails(int) from public;
revoke all on function public.finish_email(uuid, text, text, text) from public;
revoke all on function public.booking_for_email(text) from public;

grant execute on function app.cancellation_terms(uuid, date) to anon, authenticated, service_role;
grant execute on function app.refund_percent_now(uuid, date) to anon, authenticated, service_role;
grant execute on function public.cancel_booking(text, text) to anon, authenticated, service_role;
-- Only the Edge Function moves refunds and emails on (after talking to Paystack / Resend).
grant execute on function public.claim_refunds(int) to service_role;
grant execute on function public.update_refund(text, text, text, text) to service_role;
grant execute on function public.claim_emails(int) to service_role;
grant execute on function public.finish_email(uuid, text, text, text) to service_role;
grant execute on function public.booking_for_email(text) to service_role;

-- ---------------------------------------------------------------------------
-- Server-only functions really are server-only
-- ---------------------------------------------------------------------------
-- Supabase grants EXECUTE on every new public function to anon and authenticated by default, and
-- "revoke ... from public" does not remove those grants. Stage 10a's payment functions were
-- therefore callable by guests through the REST API (confirm_paid_hold could mark a payment paid).
revoke execute on function public.confirm_paid_hold(text, bigint, text, text) from anon, authenticated;
revoke execute on function public.fail_payment(text, text, text) from anon, authenticated;
revoke execute on function public.set_payment_access_code(text, text) from anon, authenticated;
revoke execute on function public.claim_refunds(int) from anon, authenticated;
revoke execute on function public.update_refund(text, text, text, text) from anon, authenticated;
revoke execute on function public.claim_emails(int) from anon, authenticated;
revoke execute on function public.finish_email(uuid, text, text, text) from anon, authenticated;
revoke execute on function public.booking_for_email(text) from anon, authenticated;

-- From now on a new public function is callable only by those it is granted to explicitly, so a
-- missing grant fails closed instead of exposing a function.
alter default privileges in schema public revoke execute on functions from anon, authenticated;
