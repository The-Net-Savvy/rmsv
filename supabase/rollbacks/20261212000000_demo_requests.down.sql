-- Rollback for 20261212000000_demo_requests.sql: removes demo call requests and puts the 18.10 constraints back.
-- Pipe through psql (strip carriage returns on Windows), then:
--   npx supabase migration repair --status reverted 20261212000000 --local

begin;

drop function if exists public.admin_set_demo_request(uuid, text, timestamptz, text, text);
drop function if exists public.cancel_demo_request(uuid);
drop function if exists public.request_demo(uuid, text, text, text, text);
drop function if exists app.demo_payload(public.demo_requests);
drop function if exists app.demo_request_json(public.demo_requests);

delete from public.email_outbox where kind like 'demo\_%';
alter table public.email_outbox
  drop constraint email_outbox_kind_check,
  add constraint email_outbox_kind_check check (kind in ('booking_confirmed', 'booking_cancelled', 'refund_processed',
    'trial_ending', 'trial_ended', 'trial_removal_soon', 'trial_removed')),
  drop constraint email_outbox_subject_check,
  add constraint email_outbox_subject_check check (case
    when kind like 'trial\_%' then booking_reference is null
    else hotel_id is not null and booking_reference is not null end);

delete from public.notifications where kind in ('demo_requested', 'demo_confirmed', 'demo_cancelled');
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in (
  'booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed',
  'review_pending', 'review_published', 'review_hidden', 'enquiry_received', 'property_submitted', 'property_approved',
  'property_suspended', 'property_reactivated', 'trial_ending', 'trial_ended', 'trial_removal_held', 'subscription_active'));

drop table if exists public.demo_requests;

commit;
