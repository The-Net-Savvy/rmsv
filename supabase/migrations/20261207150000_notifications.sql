-- Stage 13: in-app notifications, delivered live through Supabase Realtime.
--
--   What       One row per person per event: booking confirmed, cancelled, payment failed, hold expired
--              (only when the guest had started paying), refund processed / failed, review waiting,
--              review published / hidden.
--   Who        Guests: only about bookings linked to their account (user_id), never matched by email.
--              Staff: the main admin and hotel admins, for hotels they manage, for the events the main
--              admin has switched on for them (staff_notification_settings; no row = on).
--   Written    Only by triggers here (app.notify*, security definer). Nobody inserts from the browser.
--   Traced     `source` names the trigger or job that raised it; `actor_id` is who was signed in.
--   Toasts     metadata.suppress_toast = true when the recipient caused the event (or is on the page
--              that already says so): the inbox keeps it, the live toast is skipped.

create table public.notifications (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users (id) on delete cascade,
  recipient text not null check (recipient in ('guest', 'staff')),
  kind text not null check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired',
    'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden')),
  hotel_id uuid references public.hotels (id) on delete cascade,
  booking_reference text,
  title text not null check (length(title) between 1 and 120),
  body text not null default '' check (length(body) <= 500),
  -- an app path to open (never carries an email address)
  link text check (link is null or link ~ '^/[A-Za-z0-9/_?=&.%-]*$'),
  source text not null check (source ~ '^[a-z_]+:[a-z_.]+$'),
  actor_id uuid,
  dedupe_key text not null,
  metadata jsonb not null default '{}' check (jsonb_typeof(metadata) = 'object'),
  read_at timestamptz,
  created_at timestamptz not null default now(),
  unique (user_id, dedupe_key)
);
create index notifications_inbox_idx on public.notifications (user_id, created_at desc);
create index notifications_unread_idx on public.notifications (user_id) where read_at is null;

alter table public.notifications enable row level security;
create policy "people read their own notifications" on public.notifications
  for select to authenticated using (user_id = (select auth.uid()));
create policy "people mark their own notifications read" on public.notifications
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "people clear their own notifications" on public.notifications
  for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.notifications from anon, authenticated;
grant select, delete on public.notifications to authenticated;
grant update (read_at) on public.notifications to authenticated;
grant all on public.notifications to service_role;

-- Live delivery: Realtime sends inserts to subscribers who pass the select policy above.
do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    alter publication supabase_realtime add table public.notifications;
  end if;
end;
$$;

-- ---------------------------------------------------------------------------
-- Which events notify which staff. The main admin sets it; everyone sees their own row.
-- ---------------------------------------------------------------------------
create table public.staff_notification_settings (
  admin_id uuid not null references public.admins (id) on delete cascade,
  kind text not null check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired',
    'refund_processed', 'refund_failed', 'review_pending')),
  enabled boolean not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references public.admins (id) on delete set null,
  primary key (admin_id, kind)
);
create trigger set_updated_at before update on public.staff_notification_settings
  for each row execute function app.set_updated_at();

alter table public.staff_notification_settings enable row level security;
create policy "staff read their own settings; the main admin reads all" on public.staff_notification_settings
  for select to authenticated using (admin_id = (select auth.uid()) or app.is_main_admin());
create policy "the main admin sets staff notifications" on public.staff_notification_settings
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());
revoke all on public.staff_notification_settings from anon, authenticated;
grant select, insert, update, delete on public.staff_notification_settings to authenticated;
grant all on public.staff_notification_settings to service_role;

-- ---------------------------------------------------------------------------
-- The helper every event goes through
-- ---------------------------------------------------------------------------
create function app.notify(p_user uuid, p_recipient text, p_kind text, p_hotel uuid, p_reference text,
  p_title text, p_body text, p_link text, p_source text, p_key text, p_meta jsonb default '{}')
returns void language sql volatile security definer set search_path = '' as $$
  insert into public.notifications (user_id, recipient, kind, hotel_id, booking_reference, title, body, link, source,
    actor_id, dedupe_key, metadata)
  select p_user, p_recipient, p_kind, p_hotel, p_reference, left(p_title, 120), left(coalesce(p_body, ''), 500), p_link, p_source,
    (select auth.uid()), p_key,
    coalesce(p_meta, '{}') || case when p_user = (select auth.uid()) then '{"suppress_toast": true}'::jsonb else '{}'::jsonb end
  where p_user is not null and exists (select 1 from auth.users u where u.id = p_user)
  on conflict (user_id, dedupe_key) do nothing
$$;

-- Everyone who manages the hotel and has this event switched on (no settings row = on).
create function app.notify_staff(p_kind text, p_hotel uuid, p_reference text, p_title text, p_body text, p_link text,
  p_source text, p_key text, p_meta jsonb default '{}')
returns void language plpgsql volatile security definer set search_path = '' as $$
declare a record;
begin
  for a in
    select ad.id from public.admins ad
    where (ad.role = 'main_admin' or exists (select 1 from public.admin_hotels ah where ah.admin_id = ad.id and ah.hotel_id = p_hotel))
      and coalesce((select s.enabled from public.staff_notification_settings s where s.admin_id = ad.id and s.kind = p_kind), true)
  loop
    perform app.notify(a.id, 'staff', p_kind, p_hotel, p_reference, p_title, p_body, p_link, p_source, p_key, p_meta);
  end loop;
end;
$$;

revoke all on function app.notify(uuid, text, text, uuid, text, text, text, text, text, text, jsonb) from public, anon, authenticated;
revoke all on function app.notify_staff(text, uuid, text, text, text, text, text, text, jsonb) from public, anon, authenticated;

create function app.stay_label(p_check_in date, p_check_out date) returns text
language sql immutable set search_path = '' as $$
  select to_char(p_check_in, 'FMDD Mon') || ' – ' || to_char(p_check_out, 'FMDD Mon YYYY')
$$;

create function app.money_label(p_amount numeric, p_currency text) returns text
language sql immutable set search_path = '' as $$
  select p_currency || ' ' || to_char(p_amount, 'FM999G999G990D00')
$$;

-- ---------------------------------------------------------------------------
-- Bookings: confirmed (online checkout or payment) and cancelled (guest or desk)
-- ---------------------------------------------------------------------------
create function app.notify_booking_change() returns trigger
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
revoke all on function app.notify_booking_change() from public, anon, authenticated;
create trigger notify_booking_change after update of confirmed_at, status_id on public.bookings
  for each row execute function app.notify_booking_change();

-- ---------------------------------------------------------------------------
-- Payments: declined (not abandoned: closing the popup is not a failure)
-- ---------------------------------------------------------------------------
create function app.notify_payment_failed() returns trigger
language plpgsql security definer set search_path = '' as $$
declare v_hotel text;
begin
  if new.status <> 'failed' or old.status = 'failed' then return null; end if;
  select name into v_hotel from public.hotels where id = new.hotel_id;
  perform app.notify(new.user_id, 'guest', 'payment_failed', new.hotel_id, new.booking_reference, 'Payment failed',
    format('Your payment of %s for %s did not go through%s. Your rooms stay held until the hold runs out.',
      app.money_label(new.amount, new.currency), v_hotel, coalesce(': ' || new.failure_reason, '')),
    null, 'db:payment_attempts.failed', 'payment_failed:' || new.id,
    -- the payment page shows the failure itself
    '{"suppress_toast": true}');
  perform app.notify_staff('payment_failed', new.hotel_id, new.booking_reference, 'Payment failed',
    format('%s for %s at %s (%s)%s.', app.money_label(new.amount, new.currency), new.booking_reference, v_hotel, new.reference,
      coalesce(': ' || new.failure_reason, '')),
    '/dashboard/bookings', 'db:payment_attempts.failed', 'payment_failed:' || new.id);
  return null;
end;
$$;
revoke all on function app.notify_payment_failed() from public, anon, authenticated;
create trigger notify_payment_failed after update of status on public.payment_attempts
  for each row execute function app.notify_payment_failed();

-- ---------------------------------------------------------------------------
-- Refunds: processed (guest and staff), failed (staff: they retry it)
-- ---------------------------------------------------------------------------
create function app.notify_refund() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_hotel text;
  v_user uuid;
begin
  if new.status not in ('processed', 'failed') or new.status = old.status then return null; end if;
  select name into v_hotel from public.hotels where id = new.hotel_id;
  select coalesce(b.user_id, a.user_id) into v_user
  from public.payment_attempts a left join public.bookings b on b.id = new.booking_id
  where a.id = new.attempt_id;
  if new.status = 'processed' then
    perform app.notify(v_user, 'guest', 'refund_processed', new.hotel_id, new.booking_reference, 'Refund sent',
      format('%s for %s at %s is on its way back to your card (%s).', app.money_label(new.amount, new.currency),
        new.booking_reference, v_hotel, new.reference),
      '/account/transactions', 'db:refunds.processed', 'refund_processed:' || new.id);
    perform app.notify_staff('refund_processed', new.hotel_id, new.booking_reference, 'Refund sent',
      format('%s refunded for %s at %s (%s).', app.money_label(new.amount, new.currency), new.booking_reference, v_hotel, new.reference),
      '/dashboard/bookings', 'db:refunds.processed', 'refund_processed:' || new.id);
  else
    perform app.notify_staff('refund_failed', new.hotel_id, new.booking_reference, 'Refund failed',
      format('%s for %s at %s (%s)%s. Retry it once the cause is fixed.', app.money_label(new.amount, new.currency),
        new.booking_reference, v_hotel, new.reference, coalesce(': ' || new.failure_reason, '')),
      '/dashboard/bookings', 'db:refunds.failed', 'refund_failed:' || new.id || ':' || extract(epoch from new.updated_at)::text);
  end if;
  return null;
end;
$$;
revoke all on function app.notify_refund() from public, anon, authenticated;
create trigger notify_refund after update of status on public.refunds
  for each row execute function app.notify_refund();

-- ---------------------------------------------------------------------------
-- Reviews: waiting (new or edited) for staff; published / hidden for the guest
-- ---------------------------------------------------------------------------
create function app.notify_review() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_hotel text;
  v_ref text;
begin
  select name into v_hotel from public.hotels where id = new.hotel_id;
  select reference into v_ref from public.bookings where id = new.booking_id;
  if new.status = 'pending' and (tg_op = 'INSERT' or old.status <> 'pending'
      or (new.rating, new.title, new.body) is distinct from (old.rating, old.title, old.body)) then
    perform app.notify_staff('review_pending', new.hotel_id, v_ref,
      case when tg_op = 'INSERT' then 'New review to check' else 'Edited review to check' end,
      format('%s star%s for %s%s.', new.rating, case when new.rating = 1 then '' else 's' end, v_hotel,
        case when new.title <> '' then ': "' || left(new.title, 80) || '"' else '' end),
      '/dashboard/reviews', 'db:reviews.pending', 'review_pending:' || new.id || ':' || extract(epoch from new.updated_at)::text);
  elsif tg_op = 'UPDATE' and new.status in ('approved', 'hidden') and new.status <> old.status then
    perform app.notify(new.user_id, 'guest', case when new.status = 'approved' then 'review_published' else 'review_hidden' end,
      new.hotel_id, v_ref,
      case when new.status = 'approved' then 'Your review is live' else 'Your review was hidden' end,
      format('%s %s.%s', case when new.status = 'approved' then 'Your review of' else 'The hotel hid your review of' end,
        v_hotel || case when new.status = 'approved' then ' is on its page' else '' end,
        coalesce(' Note from the hotel: ' || new.moderation_note, '')),
      case when new.status = 'approved' then '/hotels/' || (select slug from public.hotels where id = new.hotel_id) else '/account/bookings' end,
      'db:reviews.moderated', 'review_' || new.status || ':' || new.id || ':' || extract(epoch from coalesce(new.moderated_at, now()))::text);
  end if;
  return null;
end;
$$;
revoke all on function app.notify_review() from public, anon, authenticated;
create trigger notify_review after insert or update on public.reviews
  for each row execute function app.notify_review();

-- ---------------------------------------------------------------------------
-- Holds that ran out after the guest started paying. Nothing fires when a hold lapses, so the
-- Edge Function's queue runner calls this sweep (service role). Plain holds that lapse stay silent.
-- ---------------------------------------------------------------------------
create function public.sweep_expired_holds(p_limit int default 100) returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  g record;
  v_count int := 0;
begin
  -- Lapsed holds become status 7 (expired); holds the guest released themselves are 4 and stay silent.
  perform app.expire_holds();
  for g in
    select a.hold_group, a.hotel_id, a.user_id, a.booking_reference, h.name as hotel,
           min(b.check_in) as check_in, max(b.check_out) as check_out, max(b.hold_expires_at) as expired_at
    from public.payment_attempts a
    join public.bookings b on b.hold_group = a.hold_group
    join public.hotels h on h.id = a.hotel_id
    where not exists (select 1 from public.payment_attempts s where s.hold_group = a.hold_group and s.status = 'success')
    group by a.hold_group, a.hotel_id, a.user_id, a.booking_reference, h.name
    having bool_and(b.status_id = 7 and b.confirmed_at is null)
       and max(b.hold_expires_at) > now() - interval '7 days'
       and not exists (select 1 from public.notifications n where n.dedupe_key = 'hold_expired:' || a.hold_group)
    limit p_limit
  loop
    perform app.notify(g.user_id, 'guest', 'hold_expired', g.hotel_id, g.booking_reference, 'Hold expired',
      format('Your hold at %s for %s ran out before payment finished. Nothing was charged; book again to choose rooms.',
        g.hotel, app.stay_label(g.check_in, g.check_out)),
      '/hotels', 'job:holds.sweep', 'hold_expired:' || g.hold_group);
    perform app.notify_staff('hold_expired', g.hotel_id, g.booking_reference, 'Hold expired before payment',
      format('%s at %s, %s: the guest started paying but the hold ran out.', g.booking_reference, g.hotel,
        app.stay_label(g.check_in, g.check_out)),
      '/dashboard/bookings', 'job:holds.sweep', 'hold_expired:' || g.hold_group);
    v_count := v_count + 1;
  end loop;
  return v_count;
end;
$$;
revoke all on function public.sweep_expired_holds(int) from public, anon, authenticated;
grant execute on function public.sweep_expired_holds(int) to service_role;
