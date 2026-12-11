-- Rollback for 20261211150000_manage_booking_links.sql. Bookings are untouched; links already sent stop working
-- (their hashes are dropped with the table). cancel_booking goes back to its Stage 10b body.
begin;

create or replace function public.cancel_booking(p_reference text, p_email text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_ref text := upper(trim(coalesce(p_reference, '')));
  v_uid uuid := (select auth.uid());
  b public.bookings;
  v_pct smallint;
  v_live int;
  v_started int;
begin
  if v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'Booking references look like RV-1A2B3C4D' using errcode = '22023';
  end if;
  select * into b from public.bookings x
  where x.reference = v_ref and x.confirmed_at is not null
    and ((p_email is not null and lower(x.guest_email) = lower(trim(p_email))) or (v_uid is not null and x.user_id = v_uid));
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

drop function if exists public.cancel_booking_by_link(text);
drop function if exists public.booking_by_link(text);
drop function if exists public.issue_booking_link(text);
drop function if exists app.guest_cancel(text);
drop function if exists app.link_reference(text);
drop function if exists app.link_hash(text);
drop table if exists public.booking_links;

commit;
