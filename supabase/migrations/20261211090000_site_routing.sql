-- Stage 18.6: one address per property, and single-tenant hosting.
--
-- The browser works out what an address is (marketing site, app, admin, or a property's {slug} subdomain). For a
-- property address it asks site_status(slug): active properties open their booking site, pending ones show
-- "coming soon", suspended ones "not taking bookings", and unknown slugs a 404. Anyone may ask: whether an address
-- is taken was already public (slug_available), and the name is the one the owner chose to show guests.
--
-- Single-tenant hosting (one hotel group on its own Supabase project) must not let strangers create organizations,
-- so owner sign-up becomes a platform setting: app_config owner_signup = "on" | "off" (default "on", as in 18.4).
-- With "off" Postgres refuses the account itself (RVO05), whoever calls Supabase Auth.
--
-- Rollback: supabase/rollbacks/20261211090000_site_routing.down.sql

create function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', h.slug, 'name', h.name, 'status', h.status)
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;
revoke all on function public.site_status(text) from public;
grant execute on function public.site_status(text) to anon, authenticated, service_role;

alter table public.app_config drop constraint app_config_known_values;
alter table public.app_config add constraint app_config_known_values check (
  (key not in ('online_payments', 'owner_signup') or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

insert into public.app_config (key, value, description) values
  ('owner_signup', '"on"', 'Hotel owners may sign up with a new property: "on" or "off" (off for a single hotel group hosting its own site).')
on conflict (key) do nothing;

create function app.owner_signup_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value #>> '{}' from public.app_config where key = 'owner_signup'), 'on') = 'on'
$$;
revoke all on function app.owner_signup_on() from public, anon, authenticated;

create function app.check_owner_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'signup', '') = 'owner' and not app.owner_signup_on() then
    raise exception 'Hotel sign-ups are closed on this site' using errcode = 'RVO05';
  end if;
  return new;
end;
$$;
revoke all on function app.check_owner_signup() from public, anon, authenticated;

create trigger check_owner_signup before insert on auth.users
  for each row execute function app.check_owner_signup();
