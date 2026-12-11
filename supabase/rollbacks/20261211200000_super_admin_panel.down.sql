-- Rollback for supabase/migrations/20261211200000_super_admin_panel.sql (Stage 18.8).
--
--   psql "<connection string>" -f supabase/rollbacks/20261211200000_super_admin_panel.down.sql
--   supabase migration repair --status reverted 20261211200000
--
-- Properties keep the status they have now (approved stays live, suspended stays suspended): only the panel's
-- functions, the status history and the three notification kinds go. The history is lost, and
-- property_approved / property_suspended / property_reactivated notifications are deleted, because the old
-- kind list doesn't allow them.

begin;

drop function if exists public.admin_platform_overview();
drop function if exists public.admin_set_property_status(uuid, text, text);

drop trigger if exists log_property_status on public.hotels;
drop function if exists app.log_property_status();
drop table if exists public.property_status_events;

delete from public.notifications where kind in ('property_approved', 'property_suspended', 'property_reactivated');
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed',
  'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending',
  'review_published', 'review_hidden', 'enquiry_received', 'property_submitted'));

commit;
