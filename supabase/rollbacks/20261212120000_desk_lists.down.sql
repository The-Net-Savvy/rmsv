-- Rollback of 20261212120000_desk_lists.sql (no data involved: only functions).
-- Deploy the Edge Function from before Stage 17 first: 0.18.7 and later call these.
begin;
drop function public.admin_desk_overview(date);
drop function public.admin_guests_page(text, int, int);
drop function public.admin_bookings_page(text, text, uuid, uuid, date, date, date, int, int);
drop function app.desk_guests();
drop function app.desk_bookings();
commit;
