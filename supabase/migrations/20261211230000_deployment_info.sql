-- Stage 16: what this database has applied, for GET /server/health and `npm run env:check`.
--
-- deployment_info() → { latest_migration, migrations } from the Supabase CLI's own table
-- (supabase_migrations.schema_migrations). Server only (service role): /health calls it with the admin
-- client and returns just these two values, so a teammate's stale environment shows up before it bites.
-- Databases that weren't set up by the CLI (the in-memory test database) answer nulls.

create function public.deployment_info() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
begin
  if to_regclass('supabase_migrations.schema_migrations') is null then
    return jsonb_build_object('latest_migration', null, 'migrations', null);
  end if;
  execute 'select jsonb_build_object(''latest_migration'', max(version), ''migrations'', count(*)) from supabase_migrations.schema_migrations'
    into v;
  return v;
end;
$$;
revoke all on function public.deployment_info() from public, anon, authenticated;
grant execute on function public.deployment_info() to service_role;
