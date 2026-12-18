-- Rollback of 20261218120100_website_manager.sql (and the use of 20261218120000_website_role.sql).
-- Website managers are taken out of their organizations first: with the old rules any role counted as
-- "manages the hotel", so keeping them would widen what they see. Their logins stay. The enum value stays
-- (Postgres can't drop one); nothing uses it afterwards.

delete from public.membership_hotels mh using public.memberships m
  where m.user_id = mh.user_id and m.organization_id = mh.organization_id and m.role::text = 'website';
delete from public.memberships where role::text = 'website';

drop policy "website managers upload site photos" on storage.objects;
drop policy "website managers delete site photos" on storage.objects;

drop policy "site editors write their hotel's site" on public.hotel_site_content;
drop policy "site editors change their hotel's site" on public.hotel_site_content;
drop policy "site editors clear their hotel's site" on public.hotel_site_content;
drop policy "anyone reads a public hotel's site; staff read their hotels'" on public.hotel_site_content;
create policy "anyone reads a public hotel's site; staff read their hotels'" on public.hotel_site_content
  for select to anon, authenticated using (app.hotel_is_public(hotel_id) or app.manages_hotel(hotel_id));
create policy "owners and managers write their hotel's site" on public.hotel_site_content
  for insert to authenticated with check (app.edits_hotel(hotel_id));
create policy "owners and managers change their hotel's site" on public.hotel_site_content
  for update to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));
create policy "owners and managers clear their hotel's site" on public.hotel_site_content
  for delete to authenticated using (app.edits_hotel(hotel_id));

drop policy "active hotels are public; staff see their own" on public.hotels;
create policy "active hotels are public; staff see their own" on public.hotels
  for select to anon, authenticated using ((is_active and app.public_reader()) or app.manages_hotel(id));

drop function app.edits_site(uuid);
drop function app.works_on_hotel(uuid);

create or replace function app.user_manages_hotel(p_user uuid, p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.user_hotel_role(p_user, p_hotel) is not null
$$;
