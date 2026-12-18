-- Stage 18: a "website manager" role for hotel teams (the rules that use it are in the next migration,
-- because a new enum value can't be used in the transaction that adds it).
--
-- Rollback: supabase/rollbacks/20261218120100_website_manager.down.sql (the value itself stays: Postgres
-- can't drop an enum value, and nothing uses it once that rollback has run).

alter type public.org_role add value if not exists 'website';
