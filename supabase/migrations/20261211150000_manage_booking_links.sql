-- Stage 18.7: a secure "manage my booking" link for guests who booked without an account.
--
-- Booking emails carry a link to {property site}/manage#k=<token>. The token is 64 random hex characters
-- (two v4 UUIDs: 244 random bits) created by Postgres when the email is sent. Only its SHA-256 hash is stored,
-- so neither a database reader nor staff can rebuild a link. A link opens one booking (and every room booked
-- with it), lets the guest view and cancel it, and expires 30 days after check-out (at least 7 days after it was
-- sent). The email address is never in the link; the token sits in the URL fragment, which browsers don't send
-- to servers, and the page sends it to the API in a request body.
--   • issue_booking_link(reference): server only (the Edge Function, when it sends an email) → the token, once.
--   • booking_by_link(token): the booking; P0002 for a link that doesn't exist, RVT01 when it has expired.
--   • cancel_booking_by_link(token): the guest cancels, exactly as cancel_booking does.
-- The reference + email lookup and the signed-in guest's own bookings stay as they are.
--
-- Rollback: supabase/rollbacks/20261211150000_manage_booking_links.down.sql

create table public.booking_links (
  id uuid primary key default gen_random_uuid(),
  booking_reference text not null references public.bookings (reference) on delete cascade,
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  last_used_at timestamptz,
  revoked_at timestamptz
);
create index booking_links_reference on public.booking_links (booking_reference);

alter table public.booking_links enable row level security;
-- Staff see that links were sent and used (never the hash: column grants); guests never read the table.
create policy "staff see their hotels' booking links" on public.booking_links
  for select to authenticated using (
    exists (select 1 from public.bookings b where b.reference = booking_reference and app.manages_hotel(b.hotel_id)));
revoke all on public.booking_links from anon, authenticated;
grant select (id, booking_reference, created_at, expires_at, last_used_at, revoked_at) on public.booking_links to authenticated;
grant all on public.booking_links to service_role;

create function app.link_hash(p_token text) returns text
language sql immutable set search_path = '' as $$
  select encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
$$;
revoke all on function app.link_hash(text) from public, anon, authenticated;

-- A new link for a confirmed booking. Returns the token: it is not stored anywhere, so send it now.
create function public.issue_booking_link(p_reference text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_out date;
  v_token text := replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  select max(x.check_out) into v_out from public.bookings b
  join public.bookings x on x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null)
  where b.reference = v_ref and b.confirmed_at is not null;
  if v_out is null then
    raise exception 'No confirmed booking %', v_ref using errcode = 'P0002';
  end if;
  insert into public.booking_links (booking_reference, token_hash, expires_at)
  values (v_ref, app.link_hash(v_token), greatest(v_out + 30, now() + interval '7 days'));
  return v_token;
end;
$$;
revoke all on function public.issue_booking_link(text) from public, anon, authenticated;
grant execute on function public.issue_booking_link(text) to service_role;

-- The booking a link opens (its reference), or an error naming why not. Records when it was last used.
create function app.link_reference(p_token text) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  l public.booking_links;
begin
  if coalesce(p_token, '') !~ '^[0-9a-f]{64}$' then
    raise exception 'This booking link isn''t valid. Check you copied all of it, or find your booking with its reference and email.' using errcode = 'P0002';
  end if;
  select * into l from public.booking_links where token_hash = app.link_hash(p_token);
  if l.id is null or l.revoked_at is not null then
    raise exception 'This booking link isn''t valid. Check you copied all of it, or find your booking with its reference and email.' using errcode = 'P0002';
  end if;
  if l.expires_at <= now() then
    raise exception 'This booking link has expired. Find your booking with its reference and email instead.' using errcode = 'RVT01';
  end if;
  update public.booking_links set last_used_at = now() where id = l.id;
  return l.booking_reference;
end;
$$;
revoke all on function app.link_reference(text) from public, anon, authenticated;

create function public.booking_by_link(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  return app.booking_json(app.link_reference(p_token));
end;
$$;
revoke all on function public.booking_by_link(text) from public;
grant execute on function public.booking_by_link(text) to anon, authenticated, service_role;

-- The guest's cancel, after whoever asked has been checked (cancel_booking: reference + email or the account;
-- cancel_booking_by_link: a valid link). Same rules as before: whole group, policy refund, RVB01/RVB02.
create function app.guest_cancel(v_ref text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  b public.bookings;
  v_pct smallint;
  v_live int;
  v_started int;
begin
  select * into b from public.bookings x where x.reference = v_ref and x.confirmed_at is not null;
  if b.id is null then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;

  -- Lock the group, so two cancels (or a cancel and the desk) don't interleave.
  perform 1 from public.bookings x
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null))
  for update;
  select count(*) filter (where x.status_id = 2), count(*) filter (where x.status_id = 3 or x.checked_in_at is not null)
    into v_live, v_started
  from public.bookings x
  where x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null);

  if v_started > 0 then
    raise exception 'Booking % has already started (checked in), so it can''t be cancelled online: contact the hotel', v_ref
      using errcode = 'RVB01';
  end if;
  if v_live = 0 then
    return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', true);
  end if;

  v_pct := app.refund_percent_now(b.hotel_id, b.check_in);
  if v_pct is null then
    raise exception 'Check-in time for % has passed, so it can''t be cancelled online: contact the hotel', v_ref
      using errcode = 'RVB02';
  end if;

  update public.bookings x set status_id = 4, cancelled_by = 'guest',
    refund_percent = case when x.payment_method = 'online' and x.payment_status = 'paid' then v_pct end
  where (x.id = b.id or (b.hold_group is not null and x.hold_group = b.hold_group and x.confirmed_at is not null))
    and x.status_id = 2;

  return app.booking_json(v_ref) || jsonb_build_object('already_cancelled', false, 'refund_percent', v_pct);
end;
$$;
revoke all on function app.guest_cancel(text) from public, anon, authenticated;

create or replace function public.cancel_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  if not exists (
    select 1 from public.bookings x
    where x.reference = v_ref and x.confirmed_at is not null
      and ((p_email is not null and lower(x.guest_email) = lower(trim(p_email))) or (v_uid is not null and x.user_id = v_uid))
  ) then
    raise exception 'No booking matches that reference and email' using errcode = 'P0002';
  end if;
  return app.guest_cancel(v_ref);
end;
$$;

create function public.cancel_booking_by_link(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
begin
  return app.guest_cancel(app.link_reference(p_token));
end;
$$;
revoke all on function public.cancel_booking_by_link(text) from public;
grant execute on function public.cancel_booking_by_link(text) to anon, authenticated, service_role;
