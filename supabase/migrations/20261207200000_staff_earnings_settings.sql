-- Stage 14b: staff with hotel-scoped roles, transactions and earnings, platform settings.
--
-- Staff: the main admin invites staff by email (the Edge Function sends the Supabase invite with the
-- service role, the only part that needs it) and sets their role and hotels with admin_set_staff, as
-- themselves. RLS already scopes everything staff read through app.manages_hotel; these functions add
-- the rules that keep the team safe: never change your own role or remove yourself, keep at least one
-- main admin, a hotel admin has at least one hotel, and a guest account is never turned into staff.
--
-- Earnings: admin_earnings sums bookings by the day they were confirmed (booked value), what was
-- collected for them (ledger payments), what was refunded, and what is still to collect, per currency.
-- It runs as the caller, so RLS limits it to the hotels they manage.
--
-- Settings: app_config gains online_payments (on/off, a platform switch over Pay now) and the public
-- contact details. Online payment attempts are refused in Postgres while the switch is off (RVP04).

-- ---------------------------------------------------------------------------------------------------
-- Staff accounts have no guest profile.
-- ---------------------------------------------------------------------------------------------------
-- Supabase Auth inserts a new user first and writes app_metadata afterwards, so the sign-up trigger
-- (Stage 4) never saw `staff: true` and gave seeded and invited staff an empty guest profile too.
-- When an account is marked staff, that profile goes (bookings, if any, outlive it unlinked).
create function app.drop_staff_guest_profile() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.raw_app_meta_data ->> 'staff', 'false') = 'true'
     and coalesce(old.raw_app_meta_data ->> 'staff', 'false') <> 'true' then
    delete from public.users where id = new.id;
  end if;
  return null;
end;
$$;
create trigger on_auth_user_marked_staff
  after update of raw_app_meta_data on auth.users
  for each row execute function app.drop_staff_guest_profile();
revoke all on function app.drop_staff_guest_profile() from public, anon, authenticated;

-- Accounts already on the team lose the profile the old trigger gave them.
delete from public.users p
where exists (select 1 from public.admins a where a.id = p.id)
  and exists (select 1 from auth.users u where u.id = p.id and u.raw_app_meta_data ->> 'staff' = 'true');

-- An account is a guest's when it has a guest profile and was never marked staff.
create function app.is_guest_account(p_user uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (select 1 from public.users where id = p_user)
     and not exists (select 1 from auth.users where id = p_user and raw_app_meta_data ->> 'staff' = 'true')
$$;
revoke all on function app.is_guest_account(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Staff
-- ---------------------------------------------------------------------------------------------------
alter table public.admins add column invited_by uuid references auth.users (id) on delete set null;

-- There is always a main admin left, whatever path the change takes (RPC, REST or SQL as a user).
create function app.keep_a_main_admin() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not exists (select 1 from public.admins where role = 'main_admin') then
    raise exception 'Roomsville needs at least one main admin' using errcode = 'RVS03';
  end if;
  return null;
end;
$$;
create constraint trigger keep_a_main_admin after update of role or delete on public.admins
  deferrable initially immediate
  for each row when (old.role = 'main_admin') execute function app.keep_a_main_admin();

-- Who is on the team, as the caller may see it: the main admin sees everyone; a hotel admin sees the
-- main admins and the staff of their own hotels (hotel lists cut down to the hotels they share).
create function public.admin_staff_list() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_main boolean := app.is_main_admin();
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the team' using errcode = '42501';
  end if;
  return coalesce((
    select jsonb_agg(row_to_json(s) order by s.role, lower(s.full_name), s.email)
    from (
      select a.id, a.email, a.full_name, a.role, a.created_at,
             (a.id = v_me) as is_me,
             u.last_sign_in_at,
             (u.last_sign_in_at is null) as invite_pending,
             u.invited_at,
             coalesce((select array_agg(h.hotel_id order by h.hotel_id) from public.admin_hotels h
                       where h.admin_id = a.id and (v_main or app.manages_hotel(h.hotel_id))), '{}') as hotel_ids
      from public.admins a
      left join auth.users u on u.id = a.id
      where v_main or a.id = v_me or a.role = 'main_admin'
         or exists (select 1 from public.admin_hotels h where h.admin_id = a.id and app.manages_hotel(h.hotel_id))
    ) s
  ), '[]'::jsonb);
end;
$$;

-- Add or change a staff member: role, hotels and name. The account must already exist in auth (the
-- Edge Function invites new emails first). Main admin only.
create function public.admin_set_staff(p_admin uuid, p_role public.admin_role, p_hotels uuid[] default '{}',
                                       p_full_name text default null)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_me uuid := (select auth.uid());
  v_email text;
  v_hotels uuid[] := coalesce((select array_agg(distinct h) from unnest(coalesce(p_hotels, '{}')) h), '{}');
  v_existing public.admins;
  v_name text := nullif(trim(coalesce(p_full_name, '')), '');
begin
  if not app.is_main_admin() then
    raise exception 'Only a main admin manages staff' using errcode = '42501';
  end if;
  if p_admin is null or p_role is null then
    raise exception 'Choose the person and their role' using errcode = '22023';
  end if;
  if v_name is not null and length(v_name) > 120 then
    raise exception 'The name can be at most 120 characters' using errcode = '22023';
  end if;
  select email into v_email from auth.users where id = p_admin;
  if v_email is null then
    raise exception 'There is no account with that id' using errcode = 'P0002';
  end if;
  if app.is_guest_account(p_admin) then
    raise exception '% is a guest account: staff need their own work email', v_email using errcode = 'RVS01';
  end if;

  select * into v_existing from public.admins where id = p_admin;
  if p_admin = v_me and v_existing.role is distinct from p_role then
    raise exception 'You can''t change your own role: ask another main admin' using errcode = 'RVS02';
  end if;

  if p_role = 'hotel_admin' then
    if cardinality(v_hotels) = 0 then
      raise exception 'A hotel admin needs at least one hotel' using errcode = '22023';
    end if;
    if exists (select 1 from unnest(v_hotels) h where not exists (select 1 from public.hotels x where x.id = h)) then
      raise exception 'One of those hotels does not exist' using errcode = 'P0002';
    end if;
  else
    v_hotels := '{}'; -- a main admin manages every hotel
  end if;

  if v_existing.id is null then
    insert into public.admins (id, email, full_name, role, invited_by)
    values (p_admin, v_email, coalesce(v_name, split_part(v_email, '@', 1)), p_role, v_me);
  else
    update public.admins
    set role = p_role, full_name = coalesce(v_name, full_name), email = v_email, updated_at = now()
    where id = p_admin;
  end if;

  delete from public.admin_hotels where admin_id = p_admin and not (hotel_id = any (v_hotels));
  insert into public.admin_hotels (admin_id, hotel_id)
  select p_admin, h from unnest(v_hotels) h
  on conflict do nothing;

  return (select row_to_json(s)::jsonb from (
    select a.id, a.email, a.full_name, a.role, a.created_at, (a.id = v_me) as is_me,
           v_existing.id is null as created,
           coalesce((select array_agg(h.hotel_id order by h.hotel_id) from public.admin_hotels h where h.admin_id = a.id), '{}') as hotel_ids
    from public.admins a where a.id = p_admin) s);
end;
$$;

-- Take someone off the team. Their login stays (no profile, so they can't sign in anywhere) and can
-- be added back later; bookings and logs they touched keep their name through the audit columns.
create function public.admin_remove_staff(p_admin uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if not app.is_main_admin() then
    raise exception 'Only a main admin manages staff' using errcode = '42501';
  end if;
  if p_admin = (select auth.uid()) then
    raise exception 'You can''t remove yourself: ask another main admin' using errcode = 'RVS02';
  end if;
  delete from public.admins where id = p_admin;
  if not found then
    raise exception 'That person is not on the team' using errcode = 'P0002';
  end if;
end;
$$;

-- For the Edge Function's invite step only (service role): is this email already an account, and what kind?
create function public.staff_lookup_email(p_email text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce((
    select jsonb_build_object('id', u.id,
                              'is_guest', app.is_guest_account(u.id),
                              'is_staff', exists (select 1 from public.admins a where a.id = u.id))
    from auth.users u where lower(u.email) = lower(trim(p_email)) limit 1
  ), 'null'::jsonb)
$$;

revoke all on function public.admin_staff_list() from public, anon;
revoke all on function public.admin_set_staff(uuid, public.admin_role, uuid[], text) from public, anon;
revoke all on function public.admin_remove_staff(uuid) from public, anon;
revoke all on function public.staff_lookup_email(text) from public, anon, authenticated;
grant execute on function public.admin_staff_list() to authenticated, service_role;
grant execute on function public.admin_set_staff(uuid, public.admin_role, uuid[], text) to authenticated, service_role;
grant execute on function public.admin_remove_staff(uuid) to authenticated, service_role;
grant execute on function public.staff_lookup_email(text) to service_role;
revoke all on function app.keep_a_main_admin() from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------
-- Earnings: booked value by confirmation date, collected, refunded and still to collect.
-- ---------------------------------------------------------------------------------------------------
-- Runs as the caller: bookings and the ledger are filtered by RLS to the hotels they manage.
-- A stay booked together (one hold_group) is paid in one online payment recorded under the first
-- booking's reference, so money is matched per group.
create function public.admin_earnings(p_from date, p_to date, p_hotel uuid default null) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_result jsonb;
begin
  if not app.is_admin() then
    raise exception 'Only staff can see earnings' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_to < p_from then
    raise exception 'Choose a date range: "to" can''t be before "from"' using errcode = '22023';
  end if;
  if p_to - p_from > 366 then
    raise exception 'Ask for at most a year at a time' using errcode = '22023';
  end if;

  with b as (
    select bk.id, bk.reference, bk.hotel_id, bk.currency, bk.total, bk.status_id,
           coalesce(bk.hold_group, bk.id) as grp,
           (coalesce(bk.confirmed_at, bk.created_at) at time zone 'UTC')::date as day
    from public.bookings bk
    -- confirmed, checked out, or cancelled after confirming; bookings from before Stage 9 have no
    -- confirmed_at and count from when they were made
    where bk.status_id in (2, 3, 4)
      and (coalesce(bk.confirmed_at, bk.created_at) at time zone 'UTC')::date between p_from and p_to
      and (p_hotel is null or bk.hotel_id = p_hotel)
  ),
  money as (
    select b.grp,
           coalesce(sum(t.amount) filter (where t.kind = 'payment'), 0) as collected,
           coalesce(-sum(t.amount) filter (where t.kind = 'refund'), 0) as refunded
    from (select distinct grp, reference from b) b
    join public.payment_transactions t on t.booking_reference = b.reference
    group by b.grp
  ),
  grp as (
    select b.grp, min(b.hotel_id::text)::uuid as hotel_id, min(b.currency) as currency, min(b.day) as day,
           count(*) filter (where b.status_id <> 4) as bookings,
           count(*) filter (where b.status_id = 4) as cancelled,
           coalesce(sum(b.total) filter (where b.status_id <> 4), 0) as booked,
           coalesce(sum(b.total) filter (where b.status_id = 4), 0) as cancelled_value,
           coalesce(m.collected, 0) as collected, coalesce(m.refunded, 0) as refunded
    from b left join money m on m.grp = b.grp
    group by b.grp, m.collected, m.refunded
  ),
  g as (
    select grp.*, greatest(grp.booked - (grp.collected - grp.refunded), 0) as to_collect from grp
  )
  select jsonb_build_object(
    'from', p_from, 'to', p_to,
    'totals', coalesce((
      select jsonb_agg(jsonb_build_object('currency', currency, 'bookings', bookings, 'cancelled', cancelled,
                                          'booked', booked, 'cancelled_value', cancelled_value, 'collected', collected,
                                          'refunded', refunded, 'net', collected - refunded, 'to_collect', to_collect)
                       order by booked desc)
      from (select currency, sum(bookings) bookings, sum(cancelled) cancelled, sum(booked) booked,
                   sum(cancelled_value) cancelled_value, sum(collected) collected, sum(refunded) refunded,
                   sum(to_collect) to_collect
            from g group by currency) t), '[]'::jsonb),
    'by_hotel', coalesce((
      select jsonb_agg(jsonb_build_object('hotel_id', t.hotel_id, 'hotel_name', h.name, 'currency', t.currency,
                                          'bookings', t.bookings, 'booked', t.booked, 'collected', t.collected,
                                          'refunded', t.refunded, 'net', t.collected - t.refunded, 'to_collect', t.to_collect)
                       order by t.booked desc, h.name)
      from (select hotel_id, currency, sum(bookings) bookings, sum(booked) booked, sum(collected) collected,
                   sum(refunded) refunded, sum(to_collect) to_collect
            from g group by hotel_id, currency) t
      join public.hotels h on h.id = t.hotel_id), '[]'::jsonb),
    'daily', coalesce((
      select jsonb_agg(jsonb_build_object('day', day, 'currency', currency, 'bookings', bookings, 'booked', booked,
                                          'collected', collected - refunded)
                       order by day, currency)
      from (select day, currency, sum(bookings) bookings, sum(booked) booked, sum(collected) collected, sum(refunded) refunded
            from g group by day, currency) t), '[]'::jsonb)
  ) into v_result;
  return v_result;
end;
$$;

revoke all on function public.admin_earnings(date, date, uuid) from public, anon;
grant execute on function public.admin_earnings(date, date, uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Platform settings: online payments switch and public contact details.
-- ---------------------------------------------------------------------------------------------------
alter table public.app_config add constraint app_config_known_values check (
  (key <> 'online_payments' or value in ('"on"'::jsonb, '"off"'::jsonb))
  and (key not in ('contact_email', 'contact_phone', 'contact_address')
       or (jsonb_typeof(value) = 'string' and length(value #>> '{}') <= 300))
  and (key <> 'contact_email' or value #>> '{}' = '' or value #>> '{}' ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$')
);

insert into public.app_config (key, value, description) values
  ('online_payments', '"on"', 'Pay now (Paystack) across Roomsville: "on" or "off". Each hotel still chooses its own options.'),
  ('contact_email', '"hello@roomsville.test"', 'Where guests write to Roomsville (shown on the site and in emails).'),
  ('contact_phone', '"+356 2100 0000"', 'Roomsville''s phone number for guests.'),
  ('contact_address', '""', 'Postal address shown on the site (optional).')
on conflict (key) do nothing;

create function app.online_payments_on() returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce((select value #>> '{}' from public.app_config where key = 'online_payments'), 'on') = 'on'
$$;

-- New online payment attempts are refused while the platform switch is off. Attempts already
-- started can still be verified, so nobody who has paid is left without a booking.
create function app.refuse_payments_when_off() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if not app.online_payments_on() then
    raise exception 'Online payment is switched off for now: choose pay at the hotel' using errcode = 'RVP04';
  end if;
  return new;
end;
$$;
create trigger refuse_payments_when_off before insert on public.payment_attempts
  for each row execute function app.refuse_payments_when_off();

revoke all on function app.online_payments_on() from public, anon, authenticated;
revoke all on function app.refuse_payments_when_off() from public, anon, authenticated;
