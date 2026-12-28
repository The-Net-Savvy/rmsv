-- Register a hotel: the super admin sets up a real property for a hotel before its owner has an account, shows it to them
-- through a private link, and hands it over when they agree.
--
--   • register_hotel(...): a new organization with no owner (organizations.awaiting_owner) and its pending property, with the
--     usual sample rooms. The trial has not started (trial_ends_at null), so the trial sweep never touches it.
--   • The private link ({slug}.<root>/#view=<code>, hotel_registrations) opens the real booking site while the property is
--     still pending, for 30 days (renew_private_link makes a new code). private_hotel(code) is server-only: the Edge Function
--     reads the pending hotel with it. Without the link the address still says "coming soon".
--   • hand_over_hotel(hotel, user): the account becomes the owner. The trial starts then, from a trigger on memberships, so
--     any way of giving the organization its first owner starts it.
--   • A property nobody owns can never go live (RVO12), so no hotel takes bookings without its owner's agreement.
--   • remove_registered_hotel(hotel): only while it has no owner.
-- Dated before the hotel payouts migration (20261224120000, still on its own branch), so either can go live first.
--
-- Rollback: supabase/rollbacks/20261224113000_register_hotels.down.sql

-- ---------------------------------------------------------------------------------------------------
-- Organizations: waiting for an owner, trial not started
-- ---------------------------------------------------------------------------------------------------
alter table public.organizations add column awaiting_owner boolean not null default false;
alter table public.organizations drop constraint organizations_trial_has_end;
alter table public.organizations add constraint organizations_trial_has_end
  check (subscription <> 'trial' or trial_ends_at is not null or awaiting_owner);
alter table public.organizations add constraint organizations_awaiting_owner_no_trial
  check (not awaiting_owner or (subscription = 'trial' and trial_ends_at is null and not is_default));
grant select (awaiting_owner) on public.organizations to authenticated;

create or replace function app.start_trial() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.is_default then
    new.subscription := 'active';
  end if;
  if new.subscription = 'trial' and new.trial_ends_at is null and not new.awaiting_owner then
    new.trial_ends_at := now() + make_interval(days => app.config_int('trial_days', 7));
  end if;
  return new;
end;
$$;

create or replace function app.protect_subscription() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.subscription, new.trial_ends_at, new.plan, new.subscribed_at, new.removal_held_at, new.paid_until, new.awaiting_owner)
       is distinct from (old.subscription, old.trial_ends_at, old.plan, old.subscribed_at, old.removal_held_at, old.paid_until, old.awaiting_owner)
     and (select auth.uid()) is not null and not app.is_super_admin() then
    raise exception 'Only the super admin changes a subscription or trial' using errcode = '42501';
  end if;
  if new.is_default and new.subscription = 'trial' then
    raise exception 'The default organization can''t be put on a trial' using errcode = '22023';
  end if;
  if old.awaiting_owner and new.awaiting_owner
     and (new.subscription, new.trial_ends_at) is distinct from (old.subscription, old.trial_ends_at) then
    raise exception '% has no owner yet: hand it over first, and its trial starts then', old.name using errcode = 'RVO12';
  end if;
  return new;
end;
$$;

-- ---------------------------------------------------------------------------------------------------
-- The registrations and their private links
-- ---------------------------------------------------------------------------------------------------
create function app.view_code() returns text
language sql volatile set search_path = '' as $$
  select left(replace(gen_random_uuid()::text, '-', ''), 8) || right(gen_random_uuid()::text, 8)
$$;
revoke all on function app.view_code() from public, anon, authenticated;

create table public.hotel_registrations (
  hotel_id uuid primary key references public.hotels (id) on delete cascade,
  code text not null unique default app.view_code() check (code ~ '^[0-9a-f]{16}$'),
  link_expires_at timestamptz not null default now() + interval '30 days',
  views int not null default 0,
  first_viewed_at timestamptz,
  last_viewed_at timestamptz,
  owner_email text,
  handed_over_at timestamptz,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now()
);
create index hotel_registrations_created_by_idx on public.hotel_registrations (created_by);
alter table public.hotel_registrations enable row level security;
create policy "the super admin sees registrations" on public.hotel_registrations
  for select to authenticated using (app.is_super_admin());
revoke all on public.hotel_registrations from anon, authenticated;
grant select on public.hotel_registrations to authenticated;
grant all on public.hotel_registrations to service_role;

-- ---------------------------------------------------------------------------------------------------
-- The first owner: the hotel is theirs and the trial starts
-- ---------------------------------------------------------------------------------------------------
create function app.start_with_owner() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.organizations
  set awaiting_owner = false, owner_user_id = new.user_id, updated_at = now(),
      trial_ends_at = now() + make_interval(days => app.config_int('trial_days', 7))
  where id = new.organization_id and awaiting_owner;
  if found then
    update public.hotel_registrations r
    set handed_over_at = now(), owner_email = (select u.email from auth.users u where u.id = new.user_id)
    from public.hotels h
    where h.id = r.hotel_id and h.organization_id = new.organization_id;
  end if;
  return null;
end;
$$;
revoke all on function app.start_with_owner() from public, anon, authenticated;
create trigger start_with_owner after insert or update of role on public.memberships
  for each row when (new.role = 'owner') execute function app.start_with_owner();

-- Nobody has agreed to a hotel without an owner: it never goes live. (Runs after hotel_tenancy, which sets the status.)
create function app.refuse_unowned_hotel() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.organizations o where o.id = new.organization_id and o.awaiting_owner) then
    raise exception '% has no owner yet: hand it over to its owner before it goes live', new.name using errcode = 'RVO12';
  end if;
  return new;
end;
$$;
revoke all on function app.refuse_unowned_hotel() from public, anon, authenticated;
create trigger refuse_unowned_hotel before insert or update on public.hotels
  for each row when (new.is_active or new.status = 'active') execute function app.refuse_unowned_hotel();

-- ---------------------------------------------------------------------------------------------------
-- What the super admin does
-- ---------------------------------------------------------------------------------------------------
create function public.register_hotel(p_name text, p_slug text, p_city text, p_country text, p_phone text default null, p_currency text default 'NGN')
returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_name text := btrim(coalesce(p_name, ''));
  v_org uuid;
  v_hotel jsonb;
  r public.hotel_registrations;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin registers hotels' using errcode = '42501';
  end if;
  if length(v_name) not between 2 and 120 then
    raise exception 'Give the hotel''s name (2 to 120 characters)' using errcode = '22023';
  end if;
  insert into public.organizations (name, awaiting_owner) values (v_name, true) returning id into v_org;
  -- Every other check (address, unique name, currency…) and the sample rooms, exactly as for an owner's own property.
  v_hotel := public.create_property(v_org, v_name, p_slug, p_city, p_country, p_phone, p_currency);
  insert into public.hotel_registrations (hotel_id, created_by) values ((v_hotel ->> 'id')::uuid, (select auth.uid())) returning * into r;
  return v_hotel || jsonb_build_object('code', r.code, 'link_expires_at', r.link_expires_at);
end;
$$;

create function public.renew_private_link(p_hotel uuid) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.hotel_registrations;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin makes private links' using errcode = '42501';
  end if;
  update public.hotel_registrations
  set code = app.view_code(), link_expires_at = now() + interval '30 days', views = 0, first_viewed_at = null, last_viewed_at = null
  where hotel_id = p_hotel returning * into r;
  if not found then
    raise exception 'That hotel was not registered here' using errcode = 'P0002';
  end if;
  return jsonb_build_object('hotel_id', r.hotel_id, 'code', r.code, 'link_expires_at', r.link_expires_at);
end;
$$;

create function public.hand_over_hotel(p_hotel uuid, p_user uuid, p_full_name text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  o public.organizations;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin hands a hotel over' using errcode = '42501';
  end if;
  select x.* into o from public.organizations x join public.hotels h on h.organization_id = x.id
  where h.id = p_hotel for update of x;
  if not found then
    raise exception 'Hotel not found' using errcode = 'P0002';
  end if;
  if not o.awaiting_owner then
    raise exception '% already has an owner', o.name using errcode = 'RVO13';
  end if;
  if exists (select 1 from public.admins a where a.id = p_user and a.role = 'main_admin') then
    raise exception 'That is a Roomsville main admin''s account: use the owner''s own email' using errcode = 'RVS01';
  end if;
  perform public.admin_set_member(p_user, o.id, 'owner', true, '{}', p_full_name); -- start_with_owner does the rest
  select * into o from public.organizations where id = o.id;
  return jsonb_build_object('hotel_id', p_hotel, 'organization_id', o.id, 'trial_ends_at', o.trial_ends_at);
end;
$$;

create function public.remove_registered_hotel(p_hotel uuid) returns void
language plpgsql volatile security definer set search_path = '' as $$
declare
  o public.organizations;
begin
  if not app.is_super_admin() then
    raise exception 'Only the super admin removes a registered hotel' using errcode = '42501';
  end if;
  select x.* into o from public.organizations x join public.hotels h on h.organization_id = x.id
  where h.id = p_hotel for update of x;
  if not found then
    raise exception 'Hotel not found: it may already be removed' using errcode = 'P0002';
  end if;
  if not o.awaiting_owner then
    raise exception '% has an owner now, so it can''t be removed here', o.name using errcode = 'RVO13';
  end if;
  delete from public.hotels where id = p_hotel;
  delete from public.organizations where id = o.id and not exists (select 1 from public.hotels h where h.organization_id = o.id);
end;
$$;

-- What a private link opens. Server only: the Edge Function then reads that one hotel past RLS.
create function public.private_hotel(p_code text, p_count boolean default false) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  r public.hotel_registrations;
  h public.hotels;
  v_waiting boolean;
begin
  select * into r from public.hotel_registrations where code = p_code;
  if r.hotel_id is null then
    raise exception 'This private link doesn''t work. It may have been replaced, or part of the link is missing.' using errcode = 'P0002';
  end if;
  select * into h from public.hotels where id = r.hotel_id;
  select o.awaiting_owner into v_waiting from public.organizations o where o.id = h.organization_id;
  -- Once live (or suspended) the address speaks for itself.
  if h.status = 'pending' and (r.link_expires_at <= now() or app.hotel_locked(h.id)) then
    raise exception 'This private link has expired. Ask Roomsville for a new one.' using errcode = 'RVT01';
  end if;
  if p_count then
    update public.hotel_registrations
    set views = views + 1, first_viewed_at = coalesce(first_viewed_at, now()), last_viewed_at = now()
    where hotel_id = r.hotel_id and (last_viewed_at is null or last_viewed_at < now() - interval '10 minutes');
  end if;
  return jsonb_build_object('hotel_id', h.id, 'slug', h.slug, 'pending', h.status = 'pending', 'awaiting_owner', v_waiting,
    'link_expires_at', r.link_expires_at);
end;
$$;

revoke all on function public.register_hotel(text, text, text, text, text, text), public.renew_private_link(uuid),
  public.hand_over_hotel(uuid, uuid, text), public.remove_registered_hotel(uuid), public.private_hotel(text, boolean) from public, anon, authenticated;
grant execute on function public.register_hotel(text, text, text, text, text, text), public.renew_private_link(uuid),
  public.hand_over_hotel(uuid, uuid, text), public.remove_registered_hotel(uuid) to authenticated, service_role;
grant execute on function public.private_hotel(text, boolean) to service_role;
