-- Rollback of 20261214051000_account_delete_any_order.sql (no data involved: one trigger and its function).
-- On a database restored from a logical backup, guests with bookings can no longer delete their accounts.
-- Afterwards: supabase migration repair --status reverted 20261214051000
begin;
drop trigger unlink_bookings on public.users;
drop function app.unlink_bookings();
commit;
