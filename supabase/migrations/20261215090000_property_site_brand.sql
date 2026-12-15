-- Stage 18: a property's address is that hotel's own booking site.
--
-- Each hotel may set its own logo (an https image link, like its cover image), which its booking site shows in the
-- header and footer instead of Roomsville's; without one the site shows the hotel's name. site_status (what a
-- property address shows, anyone may ask) now also gives the logo and the organization's live properties, so the
-- site can offer "Hotels" (several) or "Rooms" (one) and keep guests on the group's own sites. Only live properties
-- (active and not locked) are listed: the same ones the public catalogue shows.
--
-- Rollback: supabase/rollbacks/20261215090000_property_site_brand.down.sql

alter table public.hotels add column logo_url text
  constraint hotels_logo_url_https check (logo_url is null or (logo_url ~ '^https://\S+$' and length(logo_url) <= 2000));
comment on column public.hotels.logo_url is 'The hotel''s own logo on its booking site (https link); null = its name.';
-- Grants: hotels already grants select to anon/authenticated and insert/update to authenticated (row access by RLS,
-- edits by app.edits_hotel); the new column is covered by those table grants.

create or replace function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id), 'logo_url', h.logo_url,
    'properties', coalesce((
      select jsonb_agg(jsonb_build_object('slug', o.slug, 'name', o.name, 'logo_url', o.logo_url) order by o.name)
      from public.hotels o
      where o.organization_id = h.organization_id and app.hotel_is_public(o.id)
    ), '[]'::jsonb))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;
revoke all on function public.site_status(text) from public;
grant execute on function public.site_status(text) to anon, authenticated, service_role;
