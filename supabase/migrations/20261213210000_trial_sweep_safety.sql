-- Stage 18.14: make the trial sweep safe to run on a timer.
--
-- Two changes to sweep_trials (18.10):
--   * Nothing is removed without a warning first. Removal used to depend on the clock alone, so a sweep that had not run
--     for a while (or ran for the first time) deleted long-expired trials before their owners heard about it. Now the
--     "will be removed" email comes first (organizations.removal_warned_at) and removal follows at least two days later;
--     the emails name that date. Run on time, the dates are what they were: ended, warned on day 5, removed on day 7.
--   * Every organization gets its turn. The sweep takes a limited batch, oldest trial first, so expired or kept ones could
--     fill every batch and newer owners would never be reminded. It now takes the longest-unchecked first (trial_swept_at).
--
-- Rollback: supabase/rollbacks/20261213210000_trial_sweep_safety.down.sql

alter table public.organizations
  add column trial_swept_at timestamptz,
  add column removal_warned_at timestamptz;

create or replace function public.sweep_trials(p_limit int default 50) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_grace interval := make_interval(days => app.config_int('trial_grace_days', 7));
  o record;
  h record;
  w record;
  v_payload jsonb;
  v_stamp text;
  v_kept boolean;
  v_owners uuid[];
  v_out jsonb := jsonb_build_object('reminded', 0, 'ended', 0, 'warned', 0, 'held', 0, 'removed', 0);
  v_removed_hotels uuid[] := '{}';
  v_removed_owners uuid[] := '{}';
  v_n int;
  v_warned timestamptz;
  v_removal timestamptz;
begin
  for o in
    select * from public.organizations
    where subscription = 'trial' and not is_default and trial_ends_at <= now() + interval '2 days'
    order by trial_swept_at nulls first, trial_ends_at
    limit greatest(1, least(coalesce(p_limit, 50), 200))
    for update skip locked
  loop
    update public.organizations set trial_swept_at = now() where id = o.id;
    -- A warning counts only for the trial end it was about: one sent before an extension is too old.
    v_warned := case when o.removal_warned_at >= o.trial_ends_at then o.removal_warned_at end;
    -- Never sooner than two days after the warning, however late this sweep runs.
    v_removal := greatest(o.trial_ends_at + v_grace, coalesce(v_warned, case when o.trial_ends_at <= now() then now() end) + interval '2 days');
    -- A new trial end (an extension) gets its own reminders.
    v_stamp := o.id::text || ':' || extract(epoch from o.trial_ends_at)::bigint::text;
    v_payload := jsonb_build_object(
      'organization', o.name, 'trial_ends_at', o.trial_ends_at, 'removal_at', v_removal,
      'properties', coalesce((select jsonb_agg(jsonb_build_object('name', x.name, 'slug', x.slug) order by x.name)
                              from public.hotels x where x.organization_id = o.id), '[]'::jsonb));
    select coalesce(array_agg(m.user_id), '{}') into v_owners
    from public.memberships m where m.organization_id = o.id and m.role = 'owner';

    if o.trial_ends_at > now() then
      v_n := 0;
      for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
        v_n := v_n + app.queue_org_email('trial_ending', 'trial_ending:' || v_stamp || ':' || w.id, o.id, w.email, v_payload);
        perform app.notify(w.id, 'staff', 'trial_ending', null, null, 'Your free trial ends soon',
          'Subscribe before ' || to_char(o.trial_ends_at at time zone 'UTC', 'DD Mon YYYY HH24:MI') || ' UTC to keep your booking site open.',
          '/dashboard', 'job:trials.sweep', 'trial_ending:' || v_stamp, jsonb_build_object('organization_id', o.id));
      end loop;
      v_out := jsonb_set(v_out, '{reminded}', to_jsonb((v_out ->> 'reminded')::int + v_n));

    elsif now() < v_removal then
      v_n := 0;
      for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
        v_n := v_n + app.queue_org_email('trial_ended', 'trial_ended:' || v_stamp || ':' || w.id, o.id, w.email, v_payload);
        perform app.notify(w.id, 'staff', 'trial_ended', null, null, 'Your free trial has ended',
          'Your booking site is paused. Subscribe to open it again.',
          '/dashboard', 'job:trials.sweep', 'trial_ended:' || v_stamp, jsonb_build_object('organization_id', o.id));
      end loop;
      v_out := jsonb_set(v_out, '{ended}', to_jsonb((v_out ->> 'ended')::int + v_n));
      if now() >= o.trial_ends_at + v_grace - interval '2 days' then
        v_n := 0;
        for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
          v_n := v_n + app.queue_org_email('trial_removal_soon', 'trial_removal_soon:' || v_stamp || ':' || w.id, o.id, w.email, v_payload);
        end loop;
        v_out := jsonb_set(v_out, '{warned}', to_jsonb((v_out ->> 'warned')::int + v_n));
        if v_warned is null then
          update public.organizations set removal_warned_at = now() where id = o.id;
        end if;
      end if;

    else
      -- Removal. Anything guests booked or paid is never deleted: such a property is kept for the super admin.
      v_kept := false;
      for h in select x.id from public.hotels x where x.organization_id = o.id loop
        if exists (select 1 from public.bookings b where b.hotel_id = h.id)
           or exists (select 1 from public.payment_attempts p where p.hotel_id = h.id)
           or exists (select 1 from public.payment_transactions t where t.hotel_id = h.id)
           or exists (select 1 from public.refunds r where r.hotel_id = h.id)
           or exists (select 1 from public.email_outbox e where e.hotel_id = h.id) then
          v_kept := true;
        else
          delete from public.hotels where id = h.id;
          v_removed_hotels := v_removed_hotels || h.id;
        end if;
      end loop;

      if v_kept then
        if o.removal_held_at is null then
          update public.organizations set removal_held_at = now() where id = o.id;
          for w in select a.id from public.admins a where a.role = 'main_admin' loop
            perform app.notify(w.id, 'staff', 'trial_removal_held', null, null,
              left(o.name, 80) || ': trial over, not removed',
              'Its trial ended without a subscription, but guests have booked or paid there, so it was kept (locked). Decide what to do with it.',
              '/dashboard/platform', 'job:trials.sweep', 'trial_removal_held:' || o.id, jsonb_build_object('organization_id', o.id));
          end loop;
          v_out := jsonb_set(v_out, '{held}', to_jsonb((v_out ->> 'held')::int + 1));
        end if;
      else
        for w in select u.id, u.email from auth.users u where u.id = any (v_owners) loop
          perform app.queue_org_email('trial_removed', 'trial_removed:' || o.id || ':' || w.id, o.id, w.email, v_payload);
        end loop;
        delete from public.organizations where id = o.id;
        -- Owners left with no organization, no staff role elsewhere and nothing booked as a guest: their accounts go too.
        v_removed_owners := v_removed_owners || coalesce((
          select array_agg(u.id) from auth.users u
          where u.id = any (v_owners)
            and not exists (select 1 from public.memberships m where m.user_id = u.id)
            and not exists (select 1 from public.admins a where a.id = u.id and a.role = 'main_admin')
            and not exists (select 1 from public.bookings b where b.user_id = u.id)), '{}');
        v_out := jsonb_set(v_out, '{removed}', to_jsonb((v_out ->> 'removed')::int + 1));
      end if;
    end if;
  end loop;

  return v_out || jsonb_build_object('removed_hotels', to_jsonb(v_removed_hotels), 'removed_owners', to_jsonb(v_removed_owners));
end;
$$;
