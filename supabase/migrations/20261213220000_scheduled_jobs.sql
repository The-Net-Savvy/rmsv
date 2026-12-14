-- Stage 18.14: scheduled jobs.
--
-- Trial reminders, trial removal, lapsed holds, refunds and emails that need another try used to run only when somebody
-- happened to use the API. Now the database calls the Edge Function (POST /jobs/run) every 10 minutes: pg_cron keeps the
-- time and pg_net makes the request.
--
-- Nothing is scheduled by this migration. The owner switches it on once per project, in the SQL editor (as postgres):
--   select app.configure_jobs('https://<ref>.supabase.co/functions/v1/server');   -- on
--   select app.configure_jobs(null);                                              -- off
-- so a preview branch or a fresh local stack never calls anything by itself.
--
-- There is no shared secret to set or leak. Each call carries a token made for that run: only its hash is stored, it
-- works once, and for 10 minutes. The server trades it in with start_job_run and records the outcome with finish_job_run
-- (both service role only). job_runs keeps 30 days of outcomes for the super admin; job_health() sums them up.
--
-- Rollback: supabase/rollbacks/20261213220000_scheduled_jobs.down.sql

create table public.job_runs (
  id uuid primary key default gen_random_uuid(),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  status text not null default 'requested' check (status in ('requested', 'running', 'done', 'failed')),
  requested_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  result jsonb,
  error text check (length(error) <= 1000)
);
create index job_runs_requested_idx on public.job_runs (requested_at desc);

alter table public.job_runs enable row level security;
create policy "the super admin reads job runs" on public.job_runs
  for select to authenticated using (app.is_super_admin());
revoke all on public.job_runs from anon, authenticated;
-- Never the hash.
grant select (id, status, requested_at, started_at, finished_at, result, error) on public.job_runs to authenticated;
grant all on public.job_runs to service_role;

-- What pg_cron runs. Not callable through the API.
create function app.request_job_run(p_url text) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
  v_id uuid;
begin
  delete from public.job_runs where requested_at < now() - interval '30 days';
  begin
    delete from cron.job_run_details where end_time < now() - interval '7 days';
  exception when insufficient_privilege or undefined_table or invalid_schema_name then null;
  end;
  insert into public.job_runs (token_hash) values (app.link_hash(v_token)) returning id into v_id;
  perform net.http_post(url := p_url || '/jobs/run', body := jsonb_build_object('token', v_token), timeout_milliseconds := 120000);
  return v_id;
end;
$$;
revoke all on function app.request_job_run(text) from public, anon, authenticated, service_role;

-- Switch the schedule on (the function's address) or off (null). Runs as whoever calls it: the SQL editor's postgres role.
create function app.configure_jobs(p_url text) returns text
language plpgsql volatile set search_path = '' as $$
declare
  v_url text := rtrim(trim(coalesce(p_url, '')), '/');
begin
  if v_url = '' then
    -- Nested, not "and": cron.job can't even be named where pg_cron was never installed.
    if to_regclass('cron.job') is not null then
      perform cron.unschedule(jobid) from cron.job where jobname = 'roomsville-jobs';
    end if;
    return 'Scheduled jobs are off';
  end if;
  -- https, or plain http to the local stack only.
  if v_url !~ '^(https://[a-z0-9.-]+|http://(kong|supabase_kong_[a-z0-9_-]+|localhost|127\.0\.0\.1|host\.docker\.internal))(:[0-9]{1,5})?/functions/v1/server$' then
    raise exception 'Give the function''s address, like https://<ref>.supabase.co/functions/v1/server' using errcode = '22023';
  end if;
  create extension if not exists pg_cron;
  create extension if not exists pg_net with schema extensions;
  perform cron.schedule('roomsville-jobs', '*/10 * * * *', format('select app.request_job_run(%L)', v_url));
  return 'Scheduled jobs run every 10 minutes';
end;
$$;
revoke all on function app.configure_jobs(text) from public, anon, authenticated, service_role;

-- The server trades the token in: the run's id, or null when it is unknown, used or too old.
create function public.start_job_run(p_token text) returns uuid
language sql volatile security definer set search_path = '' as $$
  update public.job_runs set status = 'running', started_at = now()
  where token_hash = app.link_hash(coalesce(p_token, '')) and status = 'requested' and requested_at > now() - interval '10 minutes'
  returning id
$$;
revoke all on function public.start_job_run(text) from public, anon, authenticated;
grant execute on function public.start_job_run(text) to service_role;

create function public.finish_job_run(p_id uuid, p_result jsonb, p_error text default null) returns void
language sql volatile security definer set search_path = '' as $$
  update public.job_runs set status = case when p_error is null then 'done' else 'failed' end, finished_at = now(),
    result = p_result, error = left(p_error, 1000)
  where id = p_id and status = 'running'
$$;
revoke all on function public.finish_job_run(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.finish_job_run(uuid, jsonb, text) to service_role;

-- For /health: off (not scheduled), ok, or late (scheduled, but no run has finished well for 45 minutes).
create function public.job_health() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_on boolean := false;
  v_ok timestamptz;
  v_first timestamptz;
begin
  if to_regclass('cron.job') is not null then
    execute 'select exists (select 1 from cron.job where jobname = ''roomsville-jobs'' and active)' into v_on;
  end if;
  select max(finished_at) filter (where status = 'done'), min(requested_at) into v_ok, v_first from public.job_runs;
  return jsonb_build_object('last_ok_at', v_ok, 'state', case
    when not v_on then 'off'
    when coalesce(v_ok, v_first, now()) < now() - interval '45 minutes' then 'late'
    else 'ok' end);
end;
$$;
revoke all on function public.job_health() from public, anon, authenticated;
grant execute on function public.job_health() to service_role;
