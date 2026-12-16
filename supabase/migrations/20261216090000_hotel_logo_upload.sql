-- Property site: a hotel's logo can be an uploaded file as well as an https link.
--
-- The file lives in the public room-images bucket under the hotel's own folder, <hotel_id>/logo/<uuid>.<ext>, so the
-- bucket's existing policies (app.edits_hotel on the first path segment) already decide who may upload or remove it.
-- The Edge Function turns the path into a public address, as it does for room photos. A hotel has one logo at most:
-- a link or a file, never both.

alter table public.hotels add column logo_path text,
  add constraint hotels_logo_path_ok check (
    logo_path is null or logo_path ~ ('^' || id::text || '/logo/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|avif)$')),
  add constraint hotels_one_logo check (logo_url is null or logo_path is null);
comment on column public.hotels.logo_path is
  'The hotel''s uploaded logo in the room-images bucket (<hotel_id>/logo/<uuid>.<ext>); null = logo_url or its name.';

-- site_status also gives the uploaded logo's path (the Edge Function turns it into an address).
create or replace function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id),
    'logo_url', h.logo_url, 'logo_path', h.logo_path,
    'properties', coalesce((
      select jsonb_agg(jsonb_build_object('slug', o.slug, 'name', o.name, 'logo_url', o.logo_url, 'logo_path', o.logo_path) order by o.name)
      from public.hotels o
      where o.organization_id = h.organization_id and app.hotel_is_public(o.id)), '[]'::jsonb))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;
revoke all on function public.site_status(text) from public;
grant execute on function public.site_status(text) to anon, authenticated, service_role;
