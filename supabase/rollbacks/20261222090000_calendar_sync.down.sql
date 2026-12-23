-- Undo 20261222090000_calendar_sync.sql. Imported dates and calendar links are lost; bookings and blocks are untouched.
-- Nights taken on other sites can be booked here again.

delete from public.notifications where kind in ('calendar_clash', 'calendar_failed');
delete from public.staff_notification_settings where kind in ('calendar_clash', 'calendar_failed');
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled',
  'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden',
  'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending',
  'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending',
  'booking_updated', 'stay_completed', 'subscription_ending', 'subscription_ended', 'subscription_locked'));
alter table public.staff_notification_settings drop constraint staff_notification_settings_kind_check;
alter table public.staff_notification_settings add constraint staff_notification_settings_kind_check
  check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'enquiry_received', 'booking_pending'));

-- The rule as 20261205150000_reservation_holds.sql left it.
create or replace function app.room_is_free(p_room uuid, p_from date, p_to date) returns boolean
language sql stable security definer set search_path = '' as $$
  select
    not exists (
      select 1 from public.bookings b
      join public.reservation_statuses s on s.id = b.status_id and s.blocks_inventory
      where b.room_id = p_room
        and daterange(b.check_in, b.check_out, '[)') && daterange(p_from, p_to, '[)')
        and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())
    )
    and not exists (
      select 1 from public.room_blocks rb
      where rb.room_id = p_room
        and daterange(rb.starts_on, rb.ends_on, '[)') && daterange(p_from, p_to, '[)')
    )
$$;

drop function public.room_calendar_sync(uuid);
drop function public.room_calendar_export(text);
drop function public.room_calendar_link(uuid, boolean);
drop function public.apply_calendar_import(uuid, jsonb, text);
drop function public.claim_calendar_feeds(int, uuid);
drop function app.calendar_clashes(uuid);
drop function app.room_busy_here(uuid);
drop table public.room_calendar_links;
drop table public.calendar_events;
drop table public.calendar_feeds;
drop function app.limit_calendar_feeds();
