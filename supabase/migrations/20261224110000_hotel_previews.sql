-- Hotel previews: a private page the super admin sends to a hotel that hasn't signed up, to show what its booking
-- site could look like.
--
-- A preview is not a property: no hotel, organization, account or trial is created, nothing can be booked, and the page
-- says it was made by Roomsville and isn't the hotel's website. It opens at {root}/preview#<code>. The code is random
-- (64 bits) and kept as it is, not as a hash, so the super admin can copy the link again: all it opens is a hotel's name,
-- area and suggested address. A preview expires after 30 days and stops opening the moment it is removed.
--   • create_hotel_preview(name, area, slug): the super admin.
--   • hotel_preview(code): anyone with the link; P0002 when there is none, RVT01 once expired. Counts openings, at
--     most one every 10 minutes.
-- Dated before the hotel payouts migration (20261224120000, still on its own branch), so either can go live first.
--
-- Rollback: supabase/rollbacks/20261224110000_hotel_previews.down.sql

create table public.hotel_previews (
  id uuid primary key default gen_random_uuid(),
  code text not null unique default left(replace(gen_random_uuid()::text, '-', ''), 8) || right(gen_random_uuid()::text, 8)
    check (code ~ '^[0-9a-f]{16}$'),
  name text not null check (name = btrim(name) and length(name) between 2 and 120),
  area text not null check (area = btrim(area) and length(area) between 2 and 80),
  slug text not null unique,
  views int not null default 0,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null default now() + interval '30 days'
);

alter table public.hotel_previews enable row level security;
create policy "the super admin sees previews" on public.hotel_previews
  for select to authenticated using (app.is_super_admin());
create policy "the super admin removes previews" on public.hotel_previews
  for delete to authenticated using (app.is_super_admin());
revoke all on public.hotel_previews from anon, authenticated;
grant select, delete on public.hotel_previews to authenticated;
grant all on public.hotel_previews to service_role;

create function public.create_hotel_preview(p_name text, p_area text, p_slug text) returns public.hotel_previews
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_area text := btrim(coalesce(p_area, ''));
  v_slug text := lower(btrim(coalesce(p_slug, '')));
  v_problem text;
  r public.hotel_previews;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin makes hotel previews' using errcode = '42501';
  end if;
  if length(v_name) not between 2 and 120 then
    raise exception 'Give the hotel''s name (2 to 120 characters)' using errcode = '22023';
  end if;
  if length(v_area) not between 2 and 80 then
    raise exception 'Give the hotel''s area or city (2 to 80 characters)' using errcode = '22023';
  end if;
  v_problem := app.slug_problem(v_slug);
  if v_problem = 'reserved' then
    raise exception 'The address "%" is reserved: choose another', v_slug using errcode = 'RVO01';
  elsif v_problem = 'taken' then
    raise exception 'The address "%" is already taken: choose another', v_slug using errcode = 'RVO02';
  elsif v_problem is not null then
    raise exception 'The address must be 3–63 lowercase letters, numbers and single hyphens' using errcode = '22023';
  end if;
  insert into public.hotel_previews (name, area, slug, created_by)
  values (v_name, v_area, v_slug, (select auth.uid()))
  on conflict (slug) do nothing
  returning * into r;
  if r.id is null then
    raise exception 'There is already a preview with the address "%": remove it first, or choose another', v_slug using errcode = 'RVO02';
  end if;
  return r;
end;
$$;
revoke all on function public.create_hotel_preview(text, text, text) from public, anon;
grant execute on function public.create_hotel_preview(text, text, text) to authenticated, service_role;

create function public.hotel_preview(p_code text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.hotel_previews;
begin
  select * into r from public.hotel_previews where code = p_code;
  if r.id is null then
    raise exception 'This preview link doesn''t work. It may have been removed, or part of the link is missing.' using errcode = 'P0002';
  end if;
  if r.expires_at <= now() then
    raise exception 'This preview has expired.' using errcode = 'RVT01';
  end if;
  update public.hotel_previews
  set views = views + 1, first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now()
  where id = r.id and (last_viewed_at is null or last_viewed_at < now() - interval '10 minutes');
  -- The suggested address only while it is still free.
  return jsonb_build_object('name', r.name, 'area', r.area, 'expires_at', r.expires_at,
    'slug', case when app.slug_problem(r.slug) is null then r.slug end);
end;
$$;
revoke all on function public.hotel_preview(text) from public;
grant execute on function public.hotel_preview(text) to anon, authenticated, service_role;
