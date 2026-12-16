-- Guests hear about every desk change, finished stays move on by themselves, rooms get their own ratings,
-- and each hotel edits its own site's words and photos.
--
--   Paid transfer   The desk confirming a bank-transfer booking means the money arrived: the booking becomes paid and
--                   the ledger gets a 'desk' / 'transfer' payment row for it (append-only, never more than the total).
--   Status news     Check-in, check-out and any other desk move (back to pending, reopened) notify the guest
--                   ('booking_updated'); a finished stay asks for a review ('stay_completed').
--   Past stays      complete_past_stays() (service role: the scheduled jobs and the guest's bookings read) checks out
--                   confirmed stays the day after check-out, so they move to Past and can be reviewed.
--   Room ratings    reviews.room_type_id comes from the booking's room (never from the client, kept on edits), so each
--                   room type has its own approved rating.
--   Site content    hotel_site_content holds the words and photos of a hotel's own booking site (hero, story, about,
--                   location). Owners and managers edit it (app.edits_hotel); anyone may read a public hotel's.
--
-- Rollback: supabase/rollbacks/20261217120000_guest_updates_room_reviews_site_content.down.sql

-- ---------------------------------------------------------------------------
-- Notification kinds for the guest
-- ---------------------------------------------------------------------------
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending', 'booking_updated', 'stay_completed'));

-- ---------------------------------------------------------------------------
-- A confirmed bank transfer is paid
-- ---------------------------------------------------------------------------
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

-- After: the ledger row for that transfer (what is still owed on the booking, so never more than its total).
create function app.record_transfer_payment() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_owed numeric;
begin
  if new.payment_method = 'bank_transfer' and new.payment_status = 'paid' and old.payment_status is distinct from 'paid' then
    select new.total - coalesce(sum(t.amount), 0) into v_owed
    from public.payment_transactions t where t.booking_reference = new.reference;
    if v_owed > 0 then
      insert into public.payment_transactions (hotel_id, attempt_id, booking_reference, kind, amount, currency, provider, method, recorded_by)
      values (new.hotel_id, null, new.reference, 'payment', v_owed, new.currency, 'desk', 'transfer', (select auth.uid()));
    end if;
  end if;
  return null;
end;
$$;
revoke all on function app.record_transfer_payment() from public, anon, authenticated;
create trigger record_transfer_payment after update of payment_status, status_id on public.bookings
  for each row execute function app.record_transfer_payment();

-- Bank transfers the desk already confirmed before this change were paid too.
update public.bookings set payment_status = 'paid'
where payment_method = 'bank_transfer' and status_id in (2, 3) and payment_status = 'unpaid';

-- ---------------------------------------------------------------------------
-- The guest hears about every desk change
-- ---------------------------------------------------------------------------
create or replace function app.booking_status_label(p_status smallint, p_checked_in timestamptz) returns text
language sql immutable set search_path = '' as $$
  select case p_status when 1 then 'pending' when 2 then case when p_checked_in is null then 'confirmed' else 'checked in' end
    when 3 then 'checked out' when 4 then 'cancelled' when 5 then 'failed' else 'expired' end
$$;
revoke all on function app.booking_status_label(smallint, timestamptz) from public, anon, authenticated;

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

-- A check-in on its own (only checked_in_at changes) is news for the guest too.
drop trigger notify_booking_change on public.bookings;
create trigger notify_booking_change after update of confirmed_at, status_id, checked_in_at on public.bookings
  for each row execute function app.notify_booking_change();

-- ---------------------------------------------------------------------------
-- Finished stays move on by themselves
-- ---------------------------------------------------------------------------
-- Confirmed stays whose check-out day has passed are checked out (so the guest's Past list, reviews and the desk agree).
-- Safe to run any number of times; returns how many rooms it checked out.
create function public.complete_past_stays() returns int
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_n int;
begin
  update public.bookings b
  set status_id = 3,
      checked_in_at = coalesce(b.checked_in_at, b.check_in::timestamptz),
      checked_out_at = coalesce(b.checked_out_at, now())
  where b.status_id = 2 and b.check_out < current_date;
  get diagnostics v_n = row_count;
  return v_n;
end;
$$;
revoke all on function public.complete_past_stays() from public, anon, authenticated;
grant execute on function public.complete_past_stays() to service_role;

-- ---------------------------------------------------------------------------
-- Reviews belong to a room type
-- ---------------------------------------------------------------------------
alter table public.reviews add column room_type_id uuid references public.room_types (id) on delete set null;
create index reviews_room_type_idx on public.reviews (room_type_id, status);
update public.reviews r set room_type_id = rm.room_type_id
from public.bookings b join public.rooms rm on rm.id = b.room_id
where b.id = r.booking_id and r.room_type_id is null;

-- From the booking's room on insert; never moved on update.
create function app.review_room_type() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    select rm.room_type_id into new.room_type_id
    from public.bookings b join public.rooms rm on rm.id = b.room_id where b.id = new.booking_id;
  else
    new.room_type_id := old.room_type_id;
  end if;
  return new;
end;
$$;
revoke all on function app.review_room_type() from public, anon, authenticated;
create trigger review_room_type before insert or update on public.reviews
  for each row execute function app.review_room_type();

-- ---------------------------------------------------------------------------
-- A hotel's own site: words and photos
-- ---------------------------------------------------------------------------
-- Text keys and photo keys a site may set. Photos are an https link or a file uploaded for this hotel
-- ({hotel}/site/<uuid>.<ext> in the room-images bucket); lists of photos hold at most 3.
create function app.site_content_ok(p_hotel uuid, p_content jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  k text;
  v jsonb;
  photo text := '^(https://[^\s<>"]+|' || p_hotel::text || '/site/[0-9a-f-]{36}\.(png|jpe?g|webp|avif))$';
  texts text[] := array['hero_eyebrow', 'hero_subtitle', 'how_title', 'how_text', 'story_line1', 'story_line2', 'story_line3',
    'story_aside', 'story_text', 'about_title', 'about_lead', 'about_story', 'about_rooms_title', 'about_rooms_text',
    'about_facilities_text', 'support_label'];
  photos text[] := array['hero_images', 'story_images', 'about_image', 'about_rooms_image', 'about_facilities_image', 'location_image'];
begin
  if jsonb_typeof(p_content) <> 'object' then return false; end if;
  for k, v in select * from jsonb_each(p_content) loop
    if k = any(texts) then
      if jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 4000 then return false; end if;
    elsif k = any(photos) then
      if jsonb_typeof(v) = 'string' then
        if (v #>> '{}') !~ photo or length(v #>> '{}') > 500 then return false; end if;
      elsif jsonb_typeof(v) = 'array' then
        if jsonb_array_length(v) > 3 then return false; end if;
        if exists (select 1 from jsonb_array_elements(v) e
                   where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ photo or length(e #>> '{}') > 500) then return false; end if;
      else
        return false;
      end if;
    else
      return false;
    end if;
  end loop;
  return true;
end;
$$;
grant execute on function app.site_content_ok(uuid, jsonb) to anon, authenticated, service_role;

create table public.hotel_site_content (
  hotel_id uuid primary key references public.hotels (id) on delete cascade,
  content jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now(),
  updated_by uuid references auth.users (id) on delete set null,
  constraint hotel_site_content_ok check (app.site_content_ok(hotel_id, content))
);
alter table public.hotel_site_content enable row level security;

create function app.stamp_site_content() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  new.updated_at := now();
  new.updated_by := (select auth.uid());
  return new;
end;
$$;
revoke all on function app.stamp_site_content() from public, anon, authenticated;
create trigger stamp_site_content before insert or update on public.hotel_site_content
  for each row execute function app.stamp_site_content();

create policy "anyone reads a public hotel's site; staff read their hotels'" on public.hotel_site_content
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.manages_hotel(hotel_id));
create policy "owners and managers write their hotel's site" on public.hotel_site_content
  for insert to authenticated with check (app.edits_hotel(hotel_id));
create policy "owners and managers change their hotel's site" on public.hotel_site_content
  for update to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));
create policy "owners and managers clear their hotel's site" on public.hotel_site_content
  for delete to authenticated using (app.edits_hotel(hotel_id));

revoke all on public.hotel_site_content from anon, authenticated;
grant select on public.hotel_site_content to anon;
grant select, insert, update, delete on public.hotel_site_content to authenticated;
grant all on public.hotel_site_content to service_role;
