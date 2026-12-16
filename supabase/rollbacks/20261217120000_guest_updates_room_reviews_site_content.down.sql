-- Rollback of 20261217120000_guest_updates_room_reviews_site_content.sql. Payments already recorded for confirmed
-- bank transfers stay in the ledger (it is append-only) and those bookings stay paid.

drop table if exists public.hotel_site_content;
drop function if exists app.stamp_site_content();
drop function if exists app.site_content_ok(uuid, jsonb);

drop trigger if exists review_room_type on public.reviews;
drop function if exists app.review_room_type();
alter table public.reviews drop column if exists room_type_id;

drop function if exists public.complete_past_stays();

drop trigger if exists record_transfer_payment on public.bookings;
drop function if exists app.record_transfer_payment();

create or replace function app.confirm_pending_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if old.status_id = 1 and new.status_id = 2 and old.hold_expires_at is null and new.confirmed_at is null then
    new.confirmed_at := now();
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
begin
  select name into v_hotel from public.hotels where id = new.hotel_id;
  select count(*) into v_rooms from public.bookings
  where (new.hold_group is not null and hold_group = new.hold_group) or id = new.id;

  if new.confirmed_at is not null and old.confirmed_at is null and new.status_id = 2 then
    v_key := 'booking_confirmed:' || v_group;
    perform app.notify(new.user_id, 'guest', 'booking_confirmed', new.hotel_id, new.reference, 'Booking confirmed',
      format('%s, %s (%s).', v_hotel, app.stay_label(new.check_in, new.check_out), new.reference),
      '/booking/' || new.reference, 'db:bookings.confirmed', v_key,
      -- the checkout page already shows the confirmation; a bank transfer is confirmed later by the hotel, so tell the guest
      case when new.payment_method = 'bank_transfer' then '{}'::jsonb else '{"suppress_toast": true}'::jsonb end);
    perform app.notify_staff('booking_confirmed', new.hotel_id, new.reference, 'New booking',
      format('%s booked %s room%s at %s, %s (%s, %s).', new.guest_name, v_rooms, case when v_rooms = 1 then '' else 's' end, v_hotel,
        app.stay_label(new.check_in, new.check_out), new.reference,
        case new.payment_method when 'online' then 'paid online' when 'bank_transfer' then 'bank transfer' else 'pay at the hotel' end),
      '/dashboard/bookings', 'db:bookings.confirmed', v_key);
  end if;

  if new.status_id = 4 and (old.status_id = 2 or app.awaiting_transfer(old)) then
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

drop trigger notify_booking_change on public.bookings;
create trigger notify_booking_change after update of confirmed_at, status_id on public.bookings
  for each row execute function app.notify_booking_change();

drop function if exists app.booking_status_label(smallint, timestamptz);

delete from public.notifications where kind in ('booking_updated', 'stay_completed');
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending'));
