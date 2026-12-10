-- Stage 18.3: roles inside an organization.
--
--   super admin  everything, every organization (the main admin)
--   owner        everything in their organization, including the team
--   manager      everything in their properties except the team (and ownership)
--   front desk   bookings, check-in and check-out, desk bookings, taking payments and guest details;
--                reads rooms and prices but changes no prices, rooms, photos, settings or reviews,
--                and sees no earnings
--
-- app.manages_hotel (18.2) still answers "may this person work on this hotel at all?" and gates reads and
-- booking work. app.edits_hotel answers "may they change the hotel itself?" (owners and managers) and now
-- gates every catalogue write. The team moves onto memberships: owners manage their own organization's
-- members through admin_set_member / admin_remove_member; admin_hotels is no longer written (its rows are
-- kept) and admin_set_staff only adds main admins.
--
-- Rollback: supabase/rollbacks/20261210160000_roles.down.sql

-- ---------------------------------------------------------------------------------------------------
-- Role helpers
-- ---------------------------------------------------------------------------------------------------

-- This person's role at this hotel: 'owner' for the super admin, their membership's role when it covers
-- the hotel, otherwise null. (A hotel belongs to one organization and a person has one membership per
-- organization, so there is at most one.)
create function app.user_hotel_role(p_user uuid, p_hotel uuid) returns public.org_role
language sql stable security definer set search_path = '' as $$
  select case
    when p_user is null then null
    when exists (select 1 from public.admins a where a.id = p_user and a.role = 'main_admin') then 'owner'::public.org_role
    else (
      select m.role
      from public.hotels h
      join public.memberships m on m.organization_id = h.organization_id and m.user_id = p_user
      join public.admins a on a.id = p_user
      where h.id = p_hotel
        and (m.all_properties
             or exists (select 1 from public.membership_hotels mh where mh.user_id = p_user and mh.hotel_id = h.id))
    )
  end
$$;
revoke all on function app.user_hotel_role(uuid, uuid) from public, anon, authenticated;
grant execute on function app.user_hotel_role(uuid, uuid) to service_role;

-- Same rule as before, now read from the role helper so the two can never drift apart.
create or replace function app.user_manages_hotel(p_user uuid, p_hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.user_hotel_role(p_user, p_hotel) is not null
$$;

-- May the caller change this hotel's details, rooms, prices, services, photos, settings and reviews?
create function app.edits_hotel(hotel uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(app.user_hotel_role((select auth.uid()), hotel) in ('owner', 'manager'), false)
$$;
grant execute on function app.edits_hotel(uuid) to anon, authenticated, service_role;

-- Is the caller an owner of this organization (or the super admin)?
create function app.owns_organization(p_org uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_super_admin() or app.is_member(p_org, array['owner']::public.org_role[])
$$;
grant execute on function app.owns_organization(uuid) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Catalogue writes: owners and managers only (front desk reads, never changes)
-- ---------------------------------------------------------------------------------------------------
drop policy "staff update their hotels" on public.hotels;
create policy "owners and managers update their hotels" on public.hotels
  for update to authenticated using (app.edits_hotel(id)) with check (app.edits_hotel(id));

drop policy "staff manage room types" on public.room_types;
create policy "owners and managers manage room types" on public.room_types
  for all to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

drop policy "staff manage rooms" on public.rooms;
create policy "owners and managers manage rooms" on public.rooms
  for all to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

drop policy "staff manage services" on public.services;
create policy "owners and managers manage services" on public.services
  for all to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

-- Front desk still sees blocked dates (they book around them); only owners and managers set them.
drop policy "staff manage room blocks" on public.room_blocks;
create policy "staff see their hotels' room blocks" on public.room_blocks
  for select to authenticated using (app.manages_hotel(hotel_id));
create policy "owners and managers manage room blocks" on public.room_blocks
  for all to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

drop policy "staff manage hotel amenities" on public.hotel_amenities;
create policy "owners and managers manage hotel amenities" on public.hotel_amenities
  for all to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

drop policy "staff manage room type amenities" on public.room_type_amenities;
create policy "owners and managers manage room type amenities" on public.room_type_amenities
  for all to authenticated
  using (exists (select 1 from public.room_types rt where rt.id = room_type_id and app.edits_hotel(rt.hotel_id)))
  with check (exists (select 1 from public.room_types rt where rt.id = room_type_id and app.edits_hotel(rt.hotel_id)));

drop policy "staff update their hotels' settings" on public.hotel_settings;
create policy "owners and managers update their hotels' settings" on public.hotel_settings
  for update to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

drop policy "staff manage their hotels' images" on public.room_type_images;
create policy "owners and managers manage their hotels' images" on public.room_type_images
  for all to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));

drop policy "staff upload their hotels' room images" on storage.objects;
create policy "owners and managers upload room images" on storage.objects
  for insert to authenticated with check (bucket_id = 'room-images' and app.edits_hotel(app.hotel_from_path(name)));
drop policy "staff replace their hotels' room images" on storage.objects;
create policy "owners and managers replace room images" on storage.objects
  for update to authenticated
  using (bucket_id = 'room-images' and app.edits_hotel(app.hotel_from_path(name)))
  with check (bucket_id = 'room-images' and app.edits_hotel(app.hotel_from_path(name)));
drop policy "staff delete their hotels' room images" on storage.objects;
create policy "owners and managers delete room images" on storage.objects
  for delete to authenticated using (bucket_id = 'room-images' and app.edits_hotel(app.hotel_from_path(name)));

drop policy "staff moderate reviews of their hotels" on public.reviews;
create policy "owners and managers moderate reviews" on public.reviews
  for update to authenticated using (app.edits_hotel(hotel_id)) with check (app.edits_hotel(hotel_id));
drop policy "guests delete own reviews; staff remove reviews of their hotels" on public.reviews;
create policy "guests delete own reviews; owners and managers remove reviews" on public.reviews
  for delete to authenticated using (user_id = (select auth.uid()) or app.edits_hotel(hotel_id));

-- ---------------------------------------------------------------------------------------------------
-- Earnings: owners and managers only
-- ---------------------------------------------------------------------------------------------------
-- The report itself moves to the app schema unchanged (still runs as the caller, so RLS scopes it); the
-- public function checks the role first. Without a hotel, the caller must be owner or manager of every
-- hotel they work on, so front desk figures never leak through a combined report.
alter function public.admin_earnings(date, date, uuid) set schema app;
alter function app.admin_earnings(date, date, uuid) rename to earnings_report;
revoke all on function app.earnings_report(date, date, uuid) from public, anon;
grant execute on function app.earnings_report(date, date, uuid) to authenticated, service_role;

create function public.admin_earnings(p_from date, p_to date, p_hotel uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if (p_hotel is not null and app.manages_hotel(p_hotel) and not app.edits_hotel(p_hotel))
     or (p_hotel is null and exists (select 1 from public.hotels h where app.manages_hotel(h.id) and not app.edits_hotel(h.id))) then
    raise exception 'Earnings are for owners and managers' using errcode = '42501';
  end if;
  return app.earnings_report(p_from, p_to, p_hotel);
end;
$$;
revoke all on function public.admin_earnings(date, date, uuid) from public, anon;
grant execute on function public.admin_earnings(date, date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Every organization keeps an owner
-- ---------------------------------------------------------------------------------------------------
create function app.keep_an_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  -- The organization or the person's account is being deleted: nothing to keep.
  if not exists (select 1 from public.organizations o where o.id = old.organization_id)
     or not exists (select 1 from auth.users u where u.id = old.user_id) then
    return null;
  end if;
  if not exists (select 1 from public.memberships m where m.organization_id = old.organization_id and m.role = 'owner') then
    raise exception 'Every organization needs at least one owner: make someone else owner first' using errcode = 'RVS04';
  end if;
  return null;
end;
$$;
create constraint trigger keep_an_owner after update of role or delete on public.memberships
  deferrable initially immediate
  for each row when (old.role = 'owner') execute function app.keep_an_owner();

-- Owners always cover every property.
alter table public.memberships add constraint memberships_owner_all_properties check (role <> 'owner' or all_properties);

-- The 18.2 bridge from admin_hotels is no longer needed: the team writes memberships directly.
drop trigger sync_membership on public.admin_hotels;
drop function app.sync_membership_from_admin_hotels();

-- ---------------------------------------------------------------------------------------------------
-- The team
-- ---------------------------------------------------------------------------------------------------
-- One person as the viewer may see them. hotel_ids: the hotels they work on that the viewer also works on
-- (empty for main admins: every hotel). memberships: those in organizations the viewer belongs to (all, for
-- the super admin).
create function app.staff_json(p_admin uuid, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = '' as $$
  select to_jsonb(s) from (
    select a.id, a.email, a.full_name, a.role, a.created_at,
           (a.id = p_viewer) as is_me,
           u.last_sign_in_at,
           (u.last_sign_in_at is null) as invite_pending,
           u.invited_at,
           case when a.role = 'main_admin' then '{}'::uuid[] else coalesce((
             select array_agg(h.id order by h.id) from public.hotels h
             where app.user_manages_hotel(a.id, h.id) and app.user_manages_hotel(p_viewer, h.id)), '{}') end as hotel_ids,
           coalesce((
             select jsonb_agg(jsonb_build_object(
                      'organization_id', m.organization_id, 'organization_name', o.name, 'role', m.role,
                      'all_properties', m.all_properties,
                      'hotel_ids', coalesce((select array_agg(mh.hotel_id order by mh.hotel_id) from public.membership_hotels mh
                                             where mh.user_id = m.user_id and mh.organization_id = m.organization_id), '{}'))
                    order by o.name)
             from public.memberships m join public.organizations o on o.id = m.organization_id
             where m.user_id = a.id
               and (exists (select 1 from public.admins v where v.id = p_viewer and v.role = 'main_admin')
                    or exists (select 1 from public.memberships vm where vm.user_id = p_viewer and vm.organization_id = m.organization_id))
           ), '[]'::jsonb) as memberships
    from public.admins a
    left join auth.users u on u.id = a.id
    where a.id = p_admin
  ) s
$$;
revoke all on function app.staff_json(uuid, uuid) from public, anon, authenticated;

-- Who is on the team, as the caller may see it: the super admin sees every staff account; everyone else
-- sees themselves and the members of their own organizations.
create or replace function public.admin_staff_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_super boolean := app.is_super_admin();
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the team' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(app.staff_json(a.id, v_me) order by a.role, lower(a.full_name), a.email)
    from public.admins a
    where v_super or a.id = v_me
       or exists (select 1 from public.memberships m join public.memberships mine
                    on mine.organization_id = m.organization_id and mine.user_id = v_me
                  where m.user_id = a.id)
  ), '[]'::jsonb);
end;
$$;

-- Add someone to an organization or change their place in it: role, which properties, name. The account
-- must already exist in auth (the Edge Function invites new emails first). Owners of the organization and
-- the super admin only. A main admin can hold memberships too; this never changes their main admin role.
create function public.admin_set_member(p_user uuid, p_org uuid, p_role public.org_role, p_all_properties boolean default true,
  p_hotels uuid[] default '{}', p_full_name text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_email text;
  v_hotels uuid[] := coalesce((select array_agg(distinct h) from unnest(coalesce(p_hotels, '{}')) h), '{}');
  v_all boolean := coalesce(p_all_properties, true) or p_role = 'owner';
  v_admin public.admins;
  v_current public.memberships;
  v_name text := nullif(trim(coalesce(p_full_name, '')), '');
begin
  if p_user is null or p_org is null or p_role is null then
    raise exception 'Choose the person, the organization and their role' using errcode = '22023';
  end if;
  if not exists (select 1 from public.organizations where id = p_org) then
    raise exception 'There is no such organization' using errcode = 'P0002';
  end if;
  if not app.owns_organization(p_org) then
    raise exception 'Only an owner of this organization manages its team' using errcode = '42501';
  end if;
  if v_name is not null and length(v_name) > 120 then
    raise exception 'The name can be at most 120 characters' using errcode = '22023';
  end if;
  select email into v_email from auth.users where id = p_user;
  if v_email is null then
    raise exception 'There is no account with that id' using errcode = 'P0002';
  end if;
  if app.is_guest_account(p_user) then
    raise exception '% is a guest account: staff need their own work email', v_email using errcode = 'RVS01';
  end if;

  select * into v_admin from public.admins where id = p_user;
  select * into v_current from public.memberships where user_id = p_user and organization_id = p_org;
  if p_user = v_me and v_current.user_id is not null and v_current.role is distinct from p_role then
    raise exception 'You can''t change your own role: ask another owner' using errcode = 'RVS02';
  end if;
  if v_admin.role = 'main_admin' and not app.is_super_admin() then
    raise exception '% is a main admin: only the super admin changes their role', v_email using errcode = '42501';
  end if;

  if not v_all then
    if cardinality(v_hotels) = 0 then
      raise exception 'Choose at least one property, or give them every property' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(v_hotels) h where not exists (select 1 from public.hotels x where x.id = h and x.organization_id = p_org)) then
      raise exception 'Those properties are not all in this organization' using errcode = '22023';
    end if;
  else
    v_hotels := '{}';
  end if;

  if v_admin.id is null then
    insert into public.admins (id, email, full_name, role, invited_by)
    values (p_user, v_email, coalesce(v_name, split_part(v_email, '@', 1)), 'hotel_admin', v_me);
  else
    update public.admins set full_name = coalesce(v_name, full_name), email = v_email, updated_at = now() where id = p_user;
  end if;

  insert into public.memberships (user_id, organization_id, role, all_properties)
  values (p_user, p_org, p_role, v_all)
  on conflict (user_id, organization_id) do update set role = excluded.role, all_properties = excluded.all_properties;
  delete from public.membership_hotels where user_id = p_user and organization_id = p_org and not (hotel_id = any (v_hotels));
  insert into public.membership_hotels (user_id, organization_id, hotel_id)
  select p_user, p_org, h from unnest(v_hotels) h
  on conflict do nothing;

  return app.staff_json(p_user, v_me) || jsonb_build_object('created', v_admin.id is null);
end;
$$;

-- Take someone out of an organization. With no organization left they leave the staff side altogether
-- (their login stays, as with admin_remove_staff).
create function public.admin_remove_member(p_user uuid, p_org uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.owns_organization(p_org) then
    raise exception 'Only an owner of this organization manages its team' using errcode = '42501';
  end if;
  if p_user = (select auth.uid()) then
    raise exception 'You can''t remove yourself: ask another owner' using errcode = 'RVS02';
  end if;
  delete from public.memberships where user_id = p_user and organization_id = p_org;
  if not found then
    raise exception 'That person is not in this organization' using errcode = 'P0002';
  end if;
  delete from public.admins a
  where a.id = p_user and a.role = 'hotel_admin'
    and not exists (select 1 from public.memberships m where m.user_id = p_user);
end;
$$;

-- admin_set_staff now only makes someone a main admin, or turns a main admin back into organization staff
-- (they must already belong to an organization). Hotel staff join an organization through admin_set_member.
create or replace function public.admin_set_staff(p_admin uuid, p_role public.admin_role, p_hotels uuid[] default '{}',
                                                  p_full_name text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_email text;
  v_existing public.admins;
  v_name text := nullif(trim(coalesce(p_full_name, '')), '');
begin
  if not app.is_main_admin() then
    raise exception 'Only a main admin manages staff' using errcode = '42501';
  end if;
  if p_admin is null or p_role is null then
    raise exception 'Choose the person and their role' using errcode = '22023';
  end if;
  if v_name is not null and length(v_name) > 120 then
    raise exception 'The name can be at most 120 characters' using errcode = '22023';
  end if;
  select email into v_email from auth.users where id = p_admin;
  if v_email is null then
    raise exception 'There is no account with that id' using errcode = 'P0002';
  end if;
  if app.is_guest_account(p_admin) then
    raise exception '% is a guest account: staff need their own work email', v_email using errcode = 'RVS01';
  end if;
  select * into v_existing from public.admins where id = p_admin;
  if p_admin = v_me and v_existing.role is distinct from p_role then
    raise exception 'You can''t change your own role: ask another main admin' using errcode = 'RVS02';
  end if;
  if p_role <> 'main_admin' then
    if v_existing.role is distinct from 'main_admin' or not exists (select 1 from public.memberships m where m.user_id = p_admin) then
      raise exception 'Hotel staff join an organization as owner, manager or front desk' using errcode = '22023';
    end if;
    update public.admins set role = p_role, full_name = coalesce(v_name, full_name), updated_at = now() where id = p_admin;
    return app.staff_json(p_admin, v_me) || jsonb_build_object('created', false);
  end if;

  if v_existing.id is null then
    insert into public.admins (id, email, full_name, role, invited_by)
    values (p_admin, v_email, coalesce(v_name, split_part(v_email, '@', 1)), 'main_admin', v_me);
  else
    update public.admins set role = 'main_admin', full_name = coalesce(v_name, full_name), email = v_email, updated_at = now()
    where id = p_admin;
  end if;
  return app.staff_json(p_admin, v_me) || jsonb_build_object('created', v_existing.id is null);
end;
$$;

revoke all on function public.admin_set_member(uuid, uuid, public.org_role, boolean, uuid[], text) from public, anon;
grant execute on function public.admin_set_member(uuid, uuid, public.org_role, boolean, uuid[], text) to authenticated, service_role;
revoke all on function public.admin_remove_member(uuid, uuid) from public, anon;
grant execute on function public.admin_remove_member(uuid, uuid) to authenticated, service_role;

-- Taking someone off the team also takes them out of every organization (the last owner still can't go).
create or replace function public.admin_remove_staff(p_admin uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_main_admin() then
    raise exception 'Only a main admin manages staff' using errcode = '42501';
  end if;
  if p_admin = (select auth.uid()) then
    raise exception 'You can''t remove yourself: ask another main admin' using errcode = 'RVS02';
  end if;
  delete from public.memberships where user_id = p_admin;
  delete from public.admins where id = p_admin;
  if not found then
    raise exception 'That person is not on the team' using errcode = 'P0002';
  end if;
end;
$$;
