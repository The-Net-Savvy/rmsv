-- Rollback of 20261212130000_hardening_indexes.sql (no data involved: only indexes).
begin;
drop index public.booking_status_logs_actor_idx;
drop index public.contact_enquiries_user_idx;
drop index public.payment_attempts_user_idx;
drop index public.notifications_hotel_idx;
commit;