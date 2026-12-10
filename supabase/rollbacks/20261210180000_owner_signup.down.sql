-- Rollback for supabase/migrations/20261210180000_owner_signup.sql (Stage 18.4).
--
--   psql "<connection string>" -f supabase/rollbacks/20261210180000_owner_signup.down.sql
--   supabase migration repair --status reverted 20261210180000
--
-- Owners who already signed up keep their accounts, organizations, properties and memberships: only the
-- signup triggers, the address rules and slug_available go away.

begin;

drop trigger if exists create_owner_signup on auth.users;
drop function if exists app.create_owner_signup();
drop trigger if exists mark_owner_signup on auth.users;
drop function if exists app.mark_owner_signup();

drop function if exists public.slug_available(text);
drop function if exists app.slug_problem(text);

alter table public.hotels drop constraint if exists hotels_slug_not_reserved;
alter table public.hotels drop constraint if exists hotels_slug_length;
drop function if exists app.reserved_slugs();

commit;
