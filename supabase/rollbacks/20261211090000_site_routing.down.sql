-- Rollback for 20261211090000_site_routing.sql. Business data is untouched; the owner_signup setting is removed
-- (sign-up is open again, as in 18.4).
begin;

drop trigger if exists check_owner_signup on auth.users;
drop function if exists app.check_owner_signup();
drop function if exists app.owner_signup_on();
drop function if exists public.site_status(text);

delete from public.app_config where key = 'owner_signup';
alter table public.app_config drop constraint app_config_known_values;
alter table public.app_config add constraint app_config_known_values check (
  (key <> 'online_payments' or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

commit;
