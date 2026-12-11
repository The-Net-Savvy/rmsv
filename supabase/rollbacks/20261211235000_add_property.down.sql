-- Rollback for supabase/migrations/20261211235000_add_property.sql (Stage 18.9).
--
--   psql "<connection string>" -f supabase/rollbacks/20261211235000_add_property.down.sql
--   supabase migration repair --status reverted 20261211235000
--
-- Only the function goes: properties already added stay, as ordinary pending or approved hotels.

begin;
drop function if exists public.create_property(uuid, text, text, text, text, text, text);
commit;
