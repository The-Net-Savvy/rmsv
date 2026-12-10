-- Stage 18.1: tenancy schema.
--
-- Roomsville becomes multi-tenant: hotel owners sign up as an organization that owns one or more
-- properties (the existing `hotels` table, shown as "property" on screen). This migration only adds
-- the shape; nothing reads memberships yet (Stage 18.2 rebuilds app.manages_hotel on them).
--
--   • organizations (status active | suspended; one optional is_default org for the platform's own
--     hotels) and memberships (owner | manager | front_desk).
--   • membership_hotels: limits a membership to some properties; no rows = every property of the
--     organization. Existing hotel admins are limited to exactly the hotels they run today, so moving
--     them into memberships never widens what they can see.
--   • hotels: organization_id, status (pending | active | suspended, kept in step with is_active, which
--     existing rules still read), phone.
--   • room_types, rooms, services, bookings: organization_id, filled from the hotel by Postgres and
--     kept equal to it by triggers, so it can never disagree with the hotel. bookings: source.
--   • app.is_member(org, roles) and app.is_super_admin() (= the main admin).
--
-- Existing data: if any hotel exists, one default organization is created (owned by the earliest main
-- admin) and every hotel moves into it. Nothing is deleted. Rollback: supabase/rollbacks/.

create type public.org_role as enum ('owner', 'manager', 'front_desk');
create type public.property_status as enum ('pending', 'active', 'suspended');

-- ---------------------------------------------------------------------------------------------------
-- Organizations and memberships
-- ---------------------------------------------------------------------------------------------------
create table public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 120),
  owner_user_id uuid references auth.users (id) on delete set null,
  status text not null default 'active' check (status in ('active', 'suspended')),
  is_default boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index organizations_one_default on public.organizations (is_default) where is_default;
create index organizations_owner_idx on public.organizations (owner_user_id);

create table public.memberships (
  user_id uuid not null references auth.users (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  role public.org_role not null,
  created_at timestamptz not null default now(),
  primary key (user_id, organization_id)
);
create index memberships_org_idx on public.memberships (organization_id);

-- ---------------------------------------------------------------------------------------------------
-- Hotels (properties): organization, status, phone
-- ---------------------------------------------------------------------------------------------------
alter table public.hotels
  add column organization_id uuid references public.organizations (id) on delete restrict,
  add column status public.property_status,
  add column phone text check (phone is null or length(phone) <= 30);

-- Existing hotels move into one default organization (only when there are any).
do $$
declare
  v_org uuid;
  v_owner uuid;
begin
  if exists (select 1 from public.hotels) then
    select id into v_owner from public.admins where role = 'main_admin' order by created_at, id limit 1;
    insert into public.organizations (name, owner_user_id, is_default)
    values (coalesce((select nullif(btrim(site_name), '') from public.site_settings limit 1), 'Roomsville'), v_owner, true)
    returning id into v_org;
    alter table public.hotels disable trigger user;
    update public.hotels set organization_id = v_org;
    alter table public.hotels enable trigger user;
    if v_owner is not null then
      insert into public.memberships (user_id, organization_id, role) values (v_owner, v_org, 'owner');
    end if;
  end if;
end;
$$;

alter table public.hotels disable trigger user;
update public.hotels set status = case when is_active then 'active' else 'suspended' end::public.property_status;
alter table public.hotels enable trigger user;

alter table public.hotels
  alter column organization_id set not null,
  alter column status set not null,
  add constraint hotels_id_organization_key unique (id, organization_id);
create index hotels_organization_idx on public.hotels (organization_id);

create table public.membership_hotels (
  user_id uuid not null,
  organization_id uuid not null,
  hotel_id uuid not null,
  primary key (user_id, hotel_id),
  foreign key (user_id, organization_id) references public.memberships (user_id, organization_id) on delete cascade,
  foreign key (hotel_id, organization_id) references public.hotels (id, organization_id) on delete cascade
);
create index membership_hotels_membership_idx on public.membership_hotels (user_id, organization_id);

-- Hotel admins become managers of the default organization, limited to the hotels they run today.
-- A hotel admin with no hotels gets no membership (they see nothing today either).
insert into public.memberships (user_id, organization_id, role)
select distinct a.id, h.organization_id, 'manager'::public.org_role
from public.admins a
join public.admin_hotels ah on ah.admin_id = a.id
join public.hotels h on h.id = ah.hotel_id
where a.role = 'hotel_admin'
on conflict do nothing;
insert into public.membership_hotels (user_id, organization_id, hotel_id)
select ah.admin_id, h.organization_id, ah.hotel_id
from public.admin_hotels ah
join public.admins a on a.id = ah.admin_id and a.role = 'hotel_admin'
join public.hotels h on h.id = ah.hotel_id
on conflict do nothing;

-- A new hotel without an organization goes to the default one (the seed and the platform's own
-- hotels); with no default organization the insert is refused. status ⇄ is_active stay in step:
-- existing rules (bookable, public, featured) read is_active, new ones read status. Only the super
-- admin changes status or moves a hotel to another organization.
create function app.hotel_tenancy() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    if new.organization_id is null then
      select id into new.organization_id from public.organizations where is_default;
      if new.organization_id is null then
        raise exception 'Choose the organization this hotel belongs to' using errcode = '23502';
      end if;
    end if;
    new.status := coalesce(new.status, (case when new.is_active then 'active' else 'pending' end)::public.property_status);
  else
    if new.organization_id is distinct from old.organization_id then
      if (select auth.uid()) is not null and not app.is_main_admin() then
        raise exception 'Only the super admin can move a hotel to another organization' using errcode = '42501';
      end if;
      -- Its room types, rooms, services and bookings carry the organization too (see fill_organization_id).
      if exists (select 1 from public.room_types where hotel_id = new.id) or exists (select 1 from public.rooms where hotel_id = new.id)
         or exists (select 1 from public.services where hotel_id = new.id) or exists (select 1 from public.bookings where hotel_id = new.id) then
        raise exception '% has rooms, services or bookings, so it can''t move to another organization', old.name using errcode = '23503';
      end if;
    end if;
    if new.status is distinct from old.status then
      if (select auth.uid()) is not null and not app.is_main_admin() then
        raise exception 'Only the super admin can approve, suspend or reactivate a hotel' using errcode = '42501';
      end if;
    elsif new.is_active is distinct from old.is_active then
      new.status := (case when new.is_active then 'active' when old.status = 'pending' then 'pending'
                          else 'suspended' end)::public.property_status;
    end if;
  end if;
  new.is_active := new.status = 'active';
  -- A hotel that stops being active stops being featured (featuring an inactive one is still refused).
  if tg_op = 'UPDATE' and old.is_active and not new.is_active then
    new.is_featured := false;
  end if;
  return new;
end;
$$;
revoke all on function app.hotel_tenancy() from public, anon, authenticated;
create trigger hotel_tenancy before insert or update on public.hotels
  for each row execute function app.hotel_tenancy();

-- ---------------------------------------------------------------------------------------------------
-- organization_id on room types, rooms, services and bookings
-- ---------------------------------------------------------------------------------------------------
alter table public.room_types add column organization_id uuid;
alter table public.rooms add column organization_id uuid;
alter table public.services add column organization_id uuid;
alter table public.bookings
  add column organization_id uuid,
  add column source text not null default 'direct' check (source in ('direct', 'marketplace'));

-- Backfill with triggers off: bookings re-price themselves on any update, and nothing else changes here.
alter table public.room_types disable trigger user;
alter table public.rooms disable trigger user;
alter table public.services disable trigger user;
alter table public.bookings disable trigger user;
update public.room_types t set organization_id = h.organization_id from public.hotels h where h.id = t.hotel_id;
update public.rooms t set organization_id = h.organization_id from public.hotels h where h.id = t.hotel_id;
update public.services t set organization_id = h.organization_id from public.hotels h where h.id = t.hotel_id;
update public.bookings t set organization_id = h.organization_id from public.hotels h where h.id = t.hotel_id;
alter table public.room_types enable trigger user;
alter table public.rooms enable trigger user;
alter table public.services enable trigger user;
alter table public.bookings enable trigger user;

-- No second foreign key to hotels here: PostgREST would no longer know which one an embed like
-- rooms → hotel follows (PGRST201). The triggers below and hotel_tenancy keep the values right.
alter table public.room_types alter column organization_id set not null;
alter table public.rooms alter column organization_id set not null;
alter table public.services alter column organization_id set not null;
alter table public.bookings alter column organization_id set not null;
create index room_types_organization_idx on public.room_types (organization_id);
create index rooms_organization_idx on public.rooms (organization_id);
create index services_organization_idx on public.services (organization_id);
create index bookings_organization_idx on public.bookings (organization_id);

-- The organization always comes from the hotel: set on insert, refreshed if the hotel changes, and
-- any other change is ignored. (hotel_tenancy stops a hotel moving to another organization while it
-- has rooms, services or bookings, so the copies never go stale.)
create function app.fill_organization_id() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' and new.hotel_id is not distinct from old.hotel_id then
    new.organization_id := old.organization_id;
    return new;
  end if;
  select organization_id into new.organization_id from public.hotels where id = new.hotel_id;
  return new;
end;
$$;
revoke all on function app.fill_organization_id() from public, anon, authenticated;
create trigger fill_organization_id before insert or update of hotel_id, organization_id on public.room_types
  for each row execute function app.fill_organization_id();
create trigger fill_organization_id before insert or update of hotel_id, organization_id on public.rooms
  for each row execute function app.fill_organization_id();
create trigger fill_organization_id before insert or update of hotel_id, organization_id on public.services
  for each row execute function app.fill_organization_id();
create trigger fill_organization_id before insert or update of hotel_id, organization_id on public.bookings
  for each row execute function app.fill_organization_id();

-- ---------------------------------------------------------------------------------------------------
-- Helpers (app schema: not exposed by PostgREST)
-- ---------------------------------------------------------------------------------------------------
create function app.is_super_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select app.is_main_admin()
$$;

-- Is the caller a member of this organization (optionally with one of these roles)?
create function app.is_member(p_org uuid, p_roles public.org_role[] default null) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from public.memberships m
    where m.organization_id = p_org and m.user_id = (select auth.uid())
      and (p_roles is null or m.role = any (p_roles))
  )
$$;
grant execute on function app.is_super_admin(), app.is_member(uuid, public.org_role[]) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- RLS and grants
-- ---------------------------------------------------------------------------------------------------
alter table public.organizations enable row level security;
create policy "members read their organization; the super admin reads all" on public.organizations
  for select to authenticated using (app.is_super_admin() or app.is_member(id));
create policy "the super admin manages organizations" on public.organizations
  for all to authenticated using (app.is_super_admin()) with check (app.is_super_admin());
revoke all on public.organizations from anon, authenticated;
grant select, insert, update, delete on public.organizations to authenticated;
grant all on public.organizations to service_role;

alter table public.memberships enable row level security;
create policy "read own memberships; owners read their org's; super admin all" on public.memberships
  for select to authenticated
  using (user_id = (select auth.uid()) or app.is_super_admin() or app.is_member(organization_id, array['owner']::public.org_role[]));
create policy "the super admin manages memberships" on public.memberships
  for all to authenticated using (app.is_super_admin()) with check (app.is_super_admin());
revoke all on public.memberships from anon, authenticated;
grant select, insert, update, delete on public.memberships to authenticated;
grant all on public.memberships to service_role;

alter table public.membership_hotels enable row level security;
create policy "read own property limits; owners their org's; super admin all" on public.membership_hotels
  for select to authenticated
  using (user_id = (select auth.uid()) or app.is_super_admin() or app.is_member(organization_id, array['owner']::public.org_role[]));
create policy "the super admin manages property limits" on public.membership_hotels
  for all to authenticated using (app.is_super_admin()) with check (app.is_super_admin());
revoke all on public.membership_hotels from anon, authenticated;
grant select, insert, update, delete on public.membership_hotels to authenticated;
grant all on public.membership_hotels to service_role;
