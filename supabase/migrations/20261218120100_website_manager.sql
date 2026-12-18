-- Stage 18: website managers.
--
--   website   edits the property's own booking site (Website card: words, photos, colours) and nothing else:
--             no bookings, guests, payments, earnings, rooms, prices, settings, reviews or team.
--
-- app.manages_hotel (and app.user_manages_hotel, used for staff notifications) now means owner, manager or
-- front desk, so every rule built on it (bookings, guests, payments, desk lists, notifications) leaves website
-- managers out without touching those policies. Two new helpers cover what they may do:
--   app.works_on_hotel(hotel)  any role at the hotel: read the hotel row itself
--   app.edits_site(hotel)      owner, manager or website: write hotel_site_content and the site's photos
--
-- Rollback: supabase/rollbacks/20261218120100_website_manager.down.sql

create or replace function app.user_manages_hotel(p_user uuid, p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app.user_hotel_role(p_user, p_hotel)::text in ('owner', 'manager', 'front_desk'), false)
$$;

create function app.works_on_hotel(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.user_hotel_role((select auth.uid()), hotel) is not null
$$;
grant execute on function app.works_on_hotel(uuid) to anon, authenticated, service_role;

create function app.edits_site(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app.user_hotel_role((select auth.uid()), hotel)::text in ('owner', 'manager', 'website'), false)
$$;
grant execute on function app.edits_site(uuid) to anon, authenticated, service_role;

-- The hotel row: website managers read the property they work on (its name, address and logo for the site).
drop policy "active hotels are public; staff see their own" on public.hotels;
create policy "active hotels are public; staff see their own" on public.hotels
  for select to anon, authenticated using ((is_active and app.public_reader()) or app.works_on_hotel(id));

-- The site's words, photos and colours.
drop policy "anyone reads a public hotel's site; staff read their hotels'" on public.hotel_site_content;
create policy "anyone reads a public hotel's site; staff read their hotels'" on public.hotel_site_content
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.works_on_hotel(hotel_id));
drop policy "owners and managers write their hotel's site" on public.hotel_site_content;
create policy "site editors write their hotel's site" on public.hotel_site_content
  for insert to authenticated with check (app.edits_site(hotel_id));
drop policy "owners and managers change their hotel's site" on public.hotel_site_content;
create policy "site editors change their hotel's site" on public.hotel_site_content
  for update to authenticated using (app.edits_site(hotel_id)) with check (app.edits_site(hotel_id));
drop policy "owners and managers clear their hotel's site" on public.hotel_site_content;
create policy "site editors clear their hotel's site" on public.hotel_site_content
  for delete to authenticated using (app.edits_site(hotel_id));

-- Website photos ({hotel}/site/<uuid>.<ext> in room-images). Owners and managers already pass the room image
-- policies for every path of their hotel; these add website managers for the site folder only.
create policy "website managers upload site photos" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'room-images' and split_part(name, '/', 2) = 'site' and app.edits_site(app.hotel_from_path(name)));
create policy "website managers delete site photos" on storage.objects
  for delete to authenticated
  using (bucket_id = 'room-images' and split_part(name, '/', 2) = 'site' and app.edits_site(app.hotel_from_path(name)));
