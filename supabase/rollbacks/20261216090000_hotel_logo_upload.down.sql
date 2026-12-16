-- Rollback of 20261216090000_hotel_logo_upload.sql. Forgets every uploaded hotel logo (the files stay in the
-- room-images bucket under <hotel_id>/logo/; those hotels show their logo link, or their name, again).
-- Afterwards: supabase migration repair --status reverted 20261216090000
begin;
create or replace function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id), 'logo_url', h.logo_url,
    'properties', coalesce((
      select jsonb_agg(jsonb_build_object('slug', o.slug, 'name', o.name, 'logo_url', o.logo_url) order by o.name)
      from public.hotels o
      where o.organization_id = h.organization_id and app.hotel_is_public(o.id)), '[]'::jsonb))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;
alter table public.hotels drop column logo_path;
commit;
