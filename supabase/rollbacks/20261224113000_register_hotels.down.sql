-- Rollback of 20261224113000_register_hotels.sql. Private links stop working. Registered hotels stay; those still without an
-- owner become ordinary organizations on a trial that starts now (so the trial sweep removes them later unless they get one).
drop trigger refuse_unowned_hotel on public.hotels;
drop trigger start_with_owner on public.memberships;
drop function app.refuse_unowned_hotel();
drop function app.start_with_owner();
drop function public.private_hotel(text, boolean);
drop function public.remove_registered_hotel(uuid);
drop function public.hand_over_hotel(uuid, uuid, text);
drop function public.renew_private_link(uuid);
drop function public.register_hotel(text, text, text, text, text, text);
drop table public.hotel_registrations;
drop function app.view_code();

create or replace function app.start_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_default then
    new.subscription := 'active';
  end if;
  if new.subscription = 'trial' and new.trial_ends_at is null then
    new.trial_ends_at := now() + make_interval(days => app.config_int('trial_days', 7));
  end if;
  return new;
end;
$$;
create or replace function app.protect_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.subscription, new.trial_ends_at, new.plan, new.subscribed_at, new.removal_held_at, new.paid_until)
       is distinct from (old.subscription, old.trial_ends_at, old.plan, old.subscribed_at, old.removal_held_at, old.paid_until)
     and (select auth.uid()) is not null and not app.is_super_admin() then
    raise exception 'Only the super admin changes a subscription or trial' using errcode = '42501';
  end if;
  if new.is_default and new.subscription = 'trial' then
    raise exception 'The default organization can''t be put on a trial' using errcode = '22023';
  end if;
  return new;
end;
$$;

update public.organizations
set awaiting_owner = false, trial_ends_at = now() + make_interval(days => app.config_int('trial_days', 7))
where awaiting_owner;
alter table public.organizations drop constraint organizations_awaiting_owner_no_trial;
alter table public.organizations drop constraint organizations_trial_has_end;
alter table public.organizations add constraint organizations_trial_has_end
  check (subscription <> 'trial' or trial_ends_at is not null);
alter table public.organizations drop column awaiting_owner;
