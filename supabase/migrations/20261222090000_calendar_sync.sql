-- Calendar sync (iCal): keep a room's dates in step with Airbnb, Booking.com, Vrbo and others.
--
--   In:  calendar_feeds holds the .ics links staff paste for a room; the server reads each one every 15-20 minutes
--        (scheduled jobs) and apply_calendar_import swaps that feed's rows in calendar_events in one transaction.
--        Those nights can't be booked: app.room_is_free, the one availability rule, checks them.
--   Out: room_calendar_links holds one secret link per room; room_calendar_export gives the nights sold or blocked
--        here. Imported dates are never sent back out: two sites echoing each other would keep a cancelled stay
--        blocked for ever.
--
-- calendar_events is not room_blocks on purpose: an outside booking may overlap one of ours (a double booking), and
-- that has to be recorded and told to staff (calendar_clash), not refused. A feed that can't be read keeps its last
-- known dates, and staff are told after 3 hours (calendar_failed).
--
-- Only dates are kept: never the guest names or phone digits some sites put in their calendars.
--
-- Rollback: supabase/rollbacks/20261222090000_calendar_sync.down.sql

create table public.calendar_feeds (
  id uuid primary key default gen_random_uuid(),
  hotel_id uuid not null,
  room_id uuid not null,
  name text not null check (length(trim(name)) between 1 and 40),
  url text not null check (url ~ '^https://[^[:space:]]+$' and length(url) <= 2000),
  created_by uuid default auth.uid() references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  last_tried_at timestamptz,
  last_synced_at timestamptz,
  failing_since timestamptz,
  last_error text check (length(last_error) <= 300),
  foreign key (room_id, hotel_id) references public.rooms (id, hotel_id) on delete cascade
);
create unique index calendar_feeds_room_url_key on public.calendar_feeds (room_id, md5(url));
create index calendar_feeds_hotel_idx on public.calendar_feeds (hotel_id);
create index calendar_feeds_due_idx on public.calendar_feeds (last_tried_at nulls first);

-- Nights taken elsewhere. kind: a reservation, or dates the other site only calls closed. ends_on is exclusive.
create table public.calendar_events (
  id uuid primary key default gen_random_uuid(),
  feed_id uuid not null references public.calendar_feeds (id) on delete cascade,
  hotel_id uuid not null,
  room_id uuid not null,
  starts_on date not null,
  ends_on date not null,
  kind text not null check (kind in ('reserved', 'closed')),
  foreign key (room_id, hotel_id) references public.rooms (id, hotel_id) on delete cascade,
  check (ends_on > starts_on)
);
create index calendar_events_feed_idx on public.calendar_events (feed_id);
create index calendar_events_room_idx on public.calendar_events (room_id, ends_on);
create index calendar_events_hotel_idx on public.calendar_events (hotel_id);

-- The token is in the address because that is how calendar sites work; it opens dates only, and staff can replace it.
create table public.room_calendar_links (
  room_id uuid primary key,
  hotel_id uuid not null,
  token text not null unique check (token ~ '^[0-9a-f]{64}$'),
  created_at timestamptz not null default now(),
  last_read_at timestamptz,
  foreign key (room_id, hotel_id) references public.rooms (id, hotel_id) on delete cascade
);
create index room_calendar_links_hotel_idx on public.room_calendar_links (hotel_id);

alter table public.calendar_feeds enable row level security;
alter table public.calendar_events enable row level security;
alter table public.room_calendar_links enable row level security;

create policy "staff see their hotels' calendar feeds" on public.calendar_feeds
  for select to authenticated using (app.manages_hotel(hotel_id));
create policy "owners and managers add calendar feeds" on public.calendar_feeds
  for insert to authenticated with check (app.edits_hotel(hotel_id));
create policy "owners and managers remove calendar feeds" on public.calendar_feeds
  for delete to authenticated using (app.edits_hotel(hotel_id));
create policy "staff see dates booked elsewhere" on public.calendar_events
  for select to authenticated using (app.manages_hotel(hotel_id));
create policy "owners and managers see their rooms' calendar links" on public.room_calendar_links
  for select to authenticated using (app.edits_hotel(hotel_id));

revoke all on public.calendar_feeds, public.calendar_events, public.room_calendar_links from anon, authenticated;
-- Never the address: it is a key to the other site's calendar.
grant select (id, hotel_id, room_id, name, created_at, last_tried_at, last_synced_at, failing_since, last_error)
  on public.calendar_feeds to authenticated;
grant insert (hotel_id, room_id, name, url), delete on public.calendar_feeds to authenticated;
grant select on public.calendar_events, public.room_calendar_links to authenticated;
grant all on public.calendar_feeds, public.calendar_events, public.room_calendar_links to service_role;

create function app.limit_calendar_feeds() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  perform app.lock_room(new.room_id);
  if (select count(*) from public.calendar_feeds f where f.room_id = new.room_id) >= 5 then
    raise exception 'A room can follow at most 5 calendars: remove one first' using errcode = 'RVI01';
  end if;
  return new;
end;
$$;
revoke all on function app.limit_calendar_feeds() from public, anon, authenticated;
create trigger limit_calendar_feeds before insert on public.calendar_feeds
  for each row execute function app.limit_calendar_feeds();

-- ---------------------------------------------------------------------------
-- Availability: nights taken elsewhere can't be booked here
-- ---------------------------------------------------------------------------

create or replace function app.room_is_free(p_room uuid, p_from date, p_to date) returns boolean
language sql stable security definer set search_path = '' as $$
  select
    not exists (
      select 1 from public.bookings b
      join public.reservation_statuses s on s.id = b.status_id and s.blocks_inventory
      where b.room_id = p_room
        and daterange(b.check_in, b.check_out, '[)') && daterange(p_from, p_to, '[)')
        and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())
    )
    and not exists (
      select 1 from public.room_blocks rb
      where rb.room_id = p_room
        and daterange(rb.starts_on, rb.ends_on, '[)') && daterange(p_from, p_to, '[)')
    )
    and not exists (
      select 1 from public.calendar_events ce
      where ce.room_id = p_room and ce.starts_on < p_to and ce.ends_on > p_from
    )
$$;

-- ---------------------------------------------------------------------------
-- What this room is taken by here: stays (not unpaid holds), blocks and maintenance
-- ---------------------------------------------------------------------------

create function app.room_busy_here(p_room uuid)
returns table (id uuid, kind text, starts_on date, ends_on date, booking_id uuid, reference text)
language sql stable security definer set search_path = '' as $$
  select b.id, 'reserved', b.check_in, b.check_out, b.id, b.reference
  from public.bookings b
  join public.reservation_statuses s on s.id = b.status_id and s.blocks_inventory
  where b.room_id = p_room and b.check_out > current_date and b.check_out > b.check_in
    and not (b.status_id = 1 and b.hold_expires_at is not null)
  union all
  select k.id, 'closed', k.starts_on, k.ends_on, null, null
  from public.room_blocks k where k.room_id = p_room and k.ends_on > current_date
  union all
  select r.id, 'closed', current_date, coalesce(r.reopens_on, current_date + 365), null, null
  from public.rooms r
  where r.id = p_room and r.status = 'maintenance' and coalesce(r.reopens_on, current_date + 365) > current_date
$$;
revoke all on function app.room_busy_here(uuid) from public, anon, authenticated;

-- Dates taken both here and elsewhere. A site that has read our link shows our own stays back to us as "closed", so
-- closed dates we already have in full are an echo, not a double booking. A reservation always counts, and so do
-- closed dates that go past ours.
create function app.calendar_clashes(p_room uuid)
returns table (event_id uuid, booking_id uuid, reference text, check_in date, check_out date)
language sql stable security definer set search_path = '' as $$
  with here as materialized (select * from app.room_busy_here(p_room))
  select e.id, h.booking_id, h.reference, h.starts_on, h.ends_on
  from public.calendar_events e
  join here h on h.booking_id is not null and h.starts_on < e.ends_on and h.ends_on > e.starts_on
  where e.room_id = p_room and e.ends_on > current_date
    and (e.kind = 'reserved' or exists (
      select 1 from generate_series(greatest(e.starts_on, current_date), e.ends_on - 1, interval '1 day') n
      where not exists (select 1 from here x where x.starts_on <= n::date and x.ends_on > n::date)))
$$;
revoke all on function app.calendar_clashes(uuid) from public, anon, authenticated;

-- ---------------------------------------------------------------------------
-- Import (server only)
-- ---------------------------------------------------------------------------

-- Feeds whose turn it is, or one feed asked for by hand (at most once a minute). Marks them tried, so two runs at
-- once never read the same feed.
create function public.claim_calendar_feeds(p_limit int default 40, p_feed uuid default null)
returns table (id uuid, url text)
language sql volatile security definer set search_path = '' as $$
  update public.calendar_feeds f set last_tried_at = now()
  where f.id in (
    select c.id from public.calendar_feeds c
    where case when p_feed is null then c.last_tried_at is null or c.last_tried_at < now() - interval '14 minutes'
      else c.id = p_feed and (c.last_tried_at is null or c.last_tried_at < now() - interval '1 minute') end
    order by c.last_tried_at nulls first
    limit least(greatest(coalesce(p_limit, 40), 1), 200)
    for update skip locked)
  returning f.id, f.url
$$;
revoke all on function public.claim_calendar_feeds(int, uuid) from public, anon, authenticated;
grant execute on function public.claim_calendar_feeds(int, uuid) to service_role;

-- What one read of a feed found: p_events [{starts_on, ends_on, kind}], or p_error. An error never frees a date.
create function public.apply_calendar_import(p_feed uuid, p_events jsonb, p_error text default null) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  f public.calendar_feeds;
  v_room text;
  v_count int;
  v_clashes int := 0;
  c record;
begin
  select * into f from public.calendar_feeds where id = p_feed for update;
  if not found then
    return null; -- removed while it was being read
  end if;
  select r.room_number into v_room from public.rooms r where r.id = f.room_id;

  if p_error is not null then
    update public.calendar_feeds set last_tried_at = now(), last_error = left(p_error, 300),
      failing_since = coalesce(failing_since, now())
    where id = p_feed returning * into f;
    if f.failing_since < now() - interval '3 hours' then
      perform app.notify_staff('calendar_failed', f.hotel_id, null, format('%s calendar isn''t syncing', f.name),
        format('Room %s: %s. New bookings there may not block dates here until it works again.', v_room, rtrim(f.last_error, '.')),
        '/dashboard/rooms/' || f.room_id, 'job:calendar.sync',
        format('calendar_failed:%s:%s', f.id, extract(epoch from f.failing_since)::bigint));
    end if;
    return jsonb_build_object('events', null, 'clashes', 0);
  end if;

  if jsonb_typeof(p_events) is distinct from 'array' then
    raise exception 'p_events must be a list' using errcode = '22023';
  end if;
  perform app.lock_room(f.room_id);
  delete from public.calendar_events where feed_id = p_feed;
  insert into public.calendar_events (feed_id, hotel_id, room_id, starts_on, ends_on, kind)
  select distinct f.id, f.hotel_id, f.room_id, e.starts_on, e.ends_on, e.kind
  from jsonb_to_recordset(p_events) as e(starts_on date, ends_on date, kind text)
  where e.ends_on > current_date;
  get diagnostics v_count = row_count;
  update public.calendar_feeds set last_tried_at = now(), last_synced_at = now(), last_error = null, failing_since = null
  where id = p_feed;

  for c in
    select k.reference, k.check_in, k.check_out, e.starts_on, e.ends_on
    from app.calendar_clashes(f.room_id) k join public.calendar_events e on e.id = k.event_id
    where e.feed_id = p_feed
  loop
    v_clashes := v_clashes + 1;
    perform app.notify_staff('calendar_clash', f.hotel_id, c.reference, format('Possible double booking: room %s', v_room),
      format('%s has %s – %s taken, and booking %s here is %s – %s. Check both and move or cancel one.', f.name,
        to_char(c.starts_on, 'FMDD Mon'), to_char(c.ends_on, 'FMDD Mon YYYY'), c.reference,
        to_char(c.check_in, 'FMDD Mon'), to_char(c.check_out, 'FMDD Mon YYYY')),
      '/dashboard/rooms/' || f.room_id, 'job:calendar.sync',
      format('calendar_clash:%s:%s:%s:%s', f.id, c.reference, c.starts_on, c.ends_on));
  end loop;
  return jsonb_build_object('events', v_count, 'clashes', v_clashes);
end;
$$;
revoke all on function public.apply_calendar_import(uuid, jsonb, text) from public, anon, authenticated;
grant execute on function public.apply_calendar_import(uuid, jsonb, text) to service_role;

-- ---------------------------------------------------------------------------
-- Export
-- ---------------------------------------------------------------------------

-- The room's link, made on first use; p_renew replaces it (the old one stops working at once).
create function public.room_calendar_link(p_room uuid, p_renew boolean default false) returns text
language plpgsql volatile security definer set search_path = '' as $$
declare
  v_hotel uuid;
  v_token text;
begin
  select r.hotel_id into v_hotel from public.rooms r where r.id = p_room;
  if v_hotel is null or not app.manages_hotel(v_hotel) then
    raise exception 'Room not found (or it belongs to a hotel you do not manage)' using errcode = 'P0002';
  end if;
  if not app.edits_hotel(v_hotel) then
    raise exception 'Only owners and managers share a room''s calendar' using errcode = '42501';
  end if;
  insert into public.room_calendar_links as l (room_id, hotel_id, token)
  values (p_room, v_hotel, replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''))
  on conflict (room_id) do update set
    token = case when p_renew then excluded.token else l.token end,
    created_at = case when p_renew then now() else l.created_at end,
    last_read_at = case when p_renew then null else l.last_read_at end
  returning l.token into v_token;
  return v_token;
end;
$$;
revoke all on function public.room_calendar_link(uuid, boolean) from public, anon;
grant execute on function public.room_calendar_link(uuid, boolean) to authenticated, service_role;

-- What the other site reads: dates only, no guest, price or reference. Null when the link is unknown.
create function public.room_calendar_export(p_token text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare v_room uuid;
begin
  select l.room_id into v_room from public.room_calendar_links l where l.token = p_token;
  if v_room is null then
    return null;
  end if;
  update public.room_calendar_links set last_read_at = now()
  where room_id = v_room and (last_read_at is null or last_read_at < now() - interval '1 minute');
  return (
    select jsonb_build_object('hotel', h.name, 'room', r.room_number, 'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', b.id, 'kind', b.kind, 'starts_on', b.starts_on, 'ends_on', b.ends_on) order by b.starts_on, b.id)
      from app.room_busy_here(v_room) b), '[]'::jsonb))
    from public.rooms r join public.hotels h on h.id = r.hotel_id where r.id = v_room);
end;
$$;
revoke all on function public.room_calendar_export(text) from public, anon, authenticated;
grant execute on function public.room_calendar_export(text) to service_role;

-- ---------------------------------------------------------------------------
-- The dashboard's card
-- ---------------------------------------------------------------------------

create function public.room_calendar_sync(p_room uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare v_hotel uuid;
begin
  select r.hotel_id into v_hotel from public.rooms r where r.id = p_room;
  if v_hotel is null or not app.manages_hotel(v_hotel) then
    raise exception 'Room not found (or it belongs to a hotel you do not manage)' using errcode = 'P0002';
  end if;
  return jsonb_build_object(
    'link', case when app.edits_hotel(v_hotel) then (
      select jsonb_build_object('token', l.token, 'created_at', l.created_at, 'last_read_at', l.last_read_at)
      from public.room_calendar_links l where l.room_id = p_room) end,
    'feeds', coalesce((
      select jsonb_agg(jsonb_build_object('id', f.id, 'name', f.name, 'host', substring(f.url from '^https://([^/:?#]+)'),
        'last_synced_at', f.last_synced_at, 'failing_since', f.failing_since, 'last_error', f.last_error) order by f.created_at, f.id)
      from public.calendar_feeds f where f.room_id = p_room), '[]'::jsonb),
    'events', coalesce((
      select jsonb_agg(jsonb_build_object('id', e.id, 'feed_id', e.feed_id, 'starts_on', e.starts_on, 'ends_on', e.ends_on, 'kind', e.kind,
        'clash', (select jsonb_build_object('booking_id', k.booking_id, 'reference', k.reference, 'check_in', k.check_in, 'check_out', k.check_out)
          from app.calendar_clashes(p_room) k where k.event_id = e.id order by k.check_in limit 1)) order by e.starts_on, e.ends_on, e.id)
      from public.calendar_events e where e.room_id = p_room and e.ends_on > current_date), '[]'::jsonb));
end;
$$;
revoke all on function public.room_calendar_sync(uuid) from public, anon;
grant execute on function public.room_calendar_sync(uuid) to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Notifications: both can be switched off per staff member
-- ---------------------------------------------------------------------------

alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed', 'booking_cancelled',
  'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending', 'review_published', 'review_hidden',
  'enquiry_received', 'property_submitted', 'property_approved', 'property_suspended', 'property_reactivated', 'trial_ending',
  'trial_ended', 'trial_removal_held', 'subscription_active', 'demo_requested', 'demo_confirmed', 'demo_cancelled', 'booking_pending',
  'booking_updated', 'stay_completed', 'subscription_ending', 'subscription_ended', 'subscription_locked',
  'calendar_clash', 'calendar_failed'));
alter table public.staff_notification_settings drop constraint staff_notification_settings_kind_check;
alter table public.staff_notification_settings add constraint staff_notification_settings_kind_check
  check (kind in ('booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed',
    'review_pending', 'enquiry_received', 'booking_pending', 'calendar_clash', 'calendar_failed'));
