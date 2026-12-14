-- Rollback of 20261213220000_scheduled_jobs.sql (Stage 18.14). Stops the schedule and drops the record of past runs; nothing
-- else is stored there. pg_cron and pg_net stay installed (something else may use them). Trial emails and removal then run
-- only when the API is used, as before.
-- Afterwards: supabase migration repair --status reverted 20261213220000
begin;

select app.configure_jobs(null);

drop function public.job_health();
drop function public.finish_job_run(uuid, jsonb, text);
drop function public.start_job_run(text);
drop function app.configure_jobs(text);
drop function app.request_job_run(text);
drop table public.job_runs;

commit;
