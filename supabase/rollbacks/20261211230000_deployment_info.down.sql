-- Rollback for supabase/migrations/20261211230000_deployment_info.sql (Stage 16).
--
--   psql "<connection string>" -f supabase/rollbacks/20261211230000_deployment_info.down.sql
--   supabase migration repair --status reverted 20261211230000
--
-- Nothing is stored: /health then reports the migration as unknown.

begin;
drop function if exists public.deployment_info();
commit;
