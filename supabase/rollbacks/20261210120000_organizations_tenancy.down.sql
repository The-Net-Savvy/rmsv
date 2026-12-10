-- Rollback for supabase/migrations/20261210120000_organizations_tenancy.sql (Stage 18.1).
--
-- Supabase migrations only run forwards, so each Stage 18 migration has a script here that undoes it.
-- Run it only if the migration has to be taken out, then remove the migration file (or repair its
-- history entry) so it is not applied again:
--
--   psql "<connection string>" -f supabase/rollbacks/20261210120000_organizations_tenancy.down.sql
--   supabase migration repair --status reverted 20261210120000
--
-- It keeps every hotel, room, booking and account. What is lost: organizations, memberships and
-- property limits, hotel phone numbers, booking sources, and the difference between a pending and a
-- suspended hotel (both become is_active = false, as before).

begin;

drop trigger if exists fill_organization_id on public.room_types;
drop trigger if exists fill_organization_id on public.rooms;
drop trigger if exists fill_organization_id on public.services;
drop trigger if exists fill_organization_id on public.bookings;
drop function if exists app.fill_organization_id();

alter table public.room_types drop column if exists organization_id;
alter table public.rooms drop column if exists organization_id;
alter table public.services drop column if exists organization_id;
alter table public.bookings
  drop column if exists organization_id, drop column if exists source;

drop trigger if exists hotel_tenancy on public.hotels;
drop function if exists app.hotel_tenancy();

drop table if exists public.membership_hotels;

alter table public.hotels drop constraint if exists hotels_id_organization_key,
  drop column if exists organization_id, drop column if exists status, drop column if exists phone;

drop table if exists public.memberships;
drop table if exists public.organizations;

drop function if exists app.is_member(uuid, public.org_role[]);
drop function if exists app.is_super_admin();
drop type if exists public.property_status;
drop type if exists public.org_role;

commit;
