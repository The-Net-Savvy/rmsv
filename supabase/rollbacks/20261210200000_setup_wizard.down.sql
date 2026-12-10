-- Rollback for supabase/migrations/20261210200000_setup_wizard.sql (Stage 18.5).
--
--   psql "<connection string>" -f supabase/rollbacks/20261210200000_setup_wizard.down.sql
--   supabase migration repair --status reverted 20261210200000
--
-- Properties, rooms, prices and settings entered through the wizard stay: only the progress table, the submit
-- RPC and the notification kind go. Setup progress (step, submitted at) is lost; property_submitted
-- notifications are deleted, because the old kind list doesn't allow them.

begin;

drop function if exists public.submit_hotel_for_review(uuid);
drop function if exists public.hotel_setup_status(uuid);
drop function if exists app.setup_problems(uuid);

drop trigger if exists start_hotel_setup on public.hotels;
drop function if exists app.start_hotel_setup();
drop table if exists public.hotel_setup;

delete from public.notifications where kind = 'property_submitted';
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed',
  'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending',
  'review_published', 'review_hidden', 'enquiry_received'));

commit;
