-- Rollback of 20261215090000_property_site_brand.sql. Drops every hotel's logo link (data loss: logos set since).
-- Afterwards: supabase migration repair --status reverted 20261215090000
begin;
create or replace function public.site_status(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', h.slug, 'name', h.name, 'status', h.status, 'locked', app.hotel_locked(h.id))
  from public.hotels h
  where h.slug = lower(trim(p_slug))
$$;
alter table public.hotels drop column logo_url;
commit;
