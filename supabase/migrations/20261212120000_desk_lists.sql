-- Stage 17 (hardening): the desk's bookings and guests lists are searched, counted and paged in Postgres.
--
-- The dashboard used to load every booking and every guest and work the rest out in the browser. PostgREST
-- returns at most 1000 rows, so a busy hotel would have seen wrong counts and totals without any warning.
--
-- Who sees what does not change. RLS asks app.manages_hotel for every booking, which takes seconds over thousands
-- of rows, so the two app functions below ask it once per hotel and read only those hotels' rows. They are SECURITY
-- DEFINER for that reason, live in the app schema (PostgREST doesn't expose it) and take no argument that could widen
-- them. The public functions run as the caller, and the Edge Function reads the bookings themselves under RLS.

-- Every booking the caller's desk lists (the hotels they manage; nothing for a guest or visitor), with its desk status and the names people search by.
-- Left out, as before: failed and expired checkouts, released holds that never were stays, expired holds.
create function app.desk_bookings() returns table (
  id uuid, reference text, hotel_id uuid, hotel_name text, room_id uuid, room_name text,
  guest_id text, guest_name text, guest_email text,
  check_in date, check_out date, status text, total numeric, currency text, created_at timestamptz
)
language sql stable security definer set search_path = '' as $$
  with mine as materialized (select h.id, h.name from public.hotels h where app.manages_hotel(h.id))
  select b.id, b.reference, b.hotel_id, h.name, b.room_id, t.name || ' · ' || r.room_number,
         coalesce(u.id::text, 'contact:' || lower(b.guest_email), 'hold:' || b.id),
         coalesce(u.full_name, b.guest_name, ''), coalesce(u.email, b.guest_email, ''),
         b.check_in, b.check_out,
         case b.status_id when 1 then 'pending' when 3 then 'checked_out' when 4 then 'cancelled'
           else case when b.checked_in_at is null then 'confirmed' else 'checked_in' end end,
         b.total, b.currency, b.created_at
  from public.bookings b
  join public.rooms r on r.id = b.room_id
  join public.room_types t on t.id = r.room_type_id
  join mine h on h.id = b.hotel_id
  left join public.users u on u.id = b.user_id
  where b.status_id in (1, 2, 3, 4)
    and (b.hold_group is null or b.status_id = 1 or b.confirmed_at is not null)
    and not (b.status_id = 1 and b.hold_expires_at is not null and b.hold_expires_at <= now())
$$;
revoke all on function app.desk_bookings() from public, anon;
grant execute on function app.desk_bookings() to authenticated, service_role;

-- Everyone in the caller's guest directory: registered users (all of them for the super admin, otherwise those who
-- booked at a hotel the caller manages), plus the contact details of people who booked there without an account (one
-- per email, the first booking's name and phone). An account the caller can't see is not hinted at: the contact stays.
create function app.desk_guests() returns table (
  id text, full_name text, email text, phone text, tier text, created_at timestamptz, registered boolean,
  address_line text, city text, state text, postal_code text, country text
)
language sql stable security definer set search_path = '' as $$
  with mine as materialized (select h.id from public.hotels h where app.manages_hotel(h.id)),
  accounts as materialized (
    select u.* from public.users u
    where (select app.is_super_admin()) or u.id in (select b.user_id from public.bookings b join mine on mine.id = b.hotel_id)
  ),
  contacts as (
    select distinct on (lower(b.guest_email)) 'contact:' || lower(b.guest_email) as id, b.guest_name, b.guest_email, b.guest_phone, b.created_at
    from public.bookings b join mine on mine.id = b.hotel_id
    where b.user_id is null and b.guest_email is not null
      and lower(b.guest_email) not in (select lower(a.email) from accounts a)
    order by lower(b.guest_email), b.created_at, b.id
  )
  select a.id::text, a.full_name, a.email, a.phone, a.tier::text, a.created_at, true,
         a.address_line, a.city, a.state, a.postal_code, a.country
  from accounts a
  union all
  select c.id, c.guest_name, c.guest_email, c.guest_phone, 'member', c.created_at, false, null, null, null, null, null from contacts c
$$;
revoke all on function app.desk_guests() from public, anon;
grant execute on function app.desk_guests() to authenticated, service_role;

-- One page of bookings: which ones (in order), how many match, the count on every tab, what the open ones are
-- worth per currency (never added together), and the hotels to filter by.
-- p_filter: upcoming | in_house | past | cancelled | all | scheduled (a room's stays from today on, not cancelled).
create function public.admin_bookings_page(
  p_filter text default 'all', p_search text default '', p_hotel uuid default null, p_room uuid default null,
  p_from date default null, p_to date default null, p_today date default current_date,
  p_page int default 1, p_page_size int default 20
) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_search text := lower(trim(coalesce(p_search, '')));
  v_size int := least(greatest(p_page_size, 1), 100);
  v_asc boolean := p_filter in ('upcoming', 'scheduled');
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the bookings list' using errcode = '42501';
  end if;
  if p_filter not in ('upcoming', 'in_house', 'past', 'cancelled', 'all', 'scheduled') then
    raise exception 'Unknown bookings filter: %', p_filter using errcode = '22023';
  end if;
  return (
    with desk as materialized (select * from app.desk_bookings()),
    hits as materialized (
      select d.*,
             d.status in ('pending', 'confirmed') and d.check_out >= p_today as upcoming,
             d.status <> 'cancelled' and d.check_out >= p_today as scheduled
      from desk d
      where (p_hotel is null or d.hotel_id = p_hotel)
        and (p_room is null or d.room_id = p_room)
        and (p_from is null or d.check_out > p_from)
        and (p_to is null or d.check_in <= p_to)
        -- position(), not LIKE: a % or _ in the search is just a character.
        and (v_search = '' or position(v_search in lower(d.reference)) > 0 or position(v_search in lower(d.guest_name)) > 0
             or position(v_search in lower(d.guest_email)) > 0 or position(v_search in lower(d.room_name)) > 0)
    ),
    shown as materialized (
      select x.*, row_number() over (
               order by case when v_asc then x.check_in end, case when not v_asc then x.check_in end desc, x.created_at desc, x.id) as n
      from hits x
      where case p_filter when 'upcoming' then x.upcoming when 'scheduled' then x.scheduled when 'in_house' then x.status = 'checked_in'
              when 'past' then x.status = 'checked_out' when 'cancelled' then x.status = 'cancelled' else true end
    ),
    -- A page past the end (the list got shorter) becomes the last page.
    pg as (select count(*)::int as total, least(greatest(p_page, 1), greatest(ceil(count(*) / v_size::numeric)::int, 1)) as page from shown)
    select jsonb_build_object(
      'total', pg.total, 'page', pg.page, 'page_size', v_size,
      'ids', coalesce((select jsonb_agg(s.id order by s.n) from shown s where s.n > (pg.page - 1) * v_size and s.n <= pg.page * v_size), '[]'),
      'counts', (select jsonb_build_object(
        'all', count(*), 'upcoming', count(*) filter (where x.upcoming), 'in_house', count(*) filter (where x.status = 'checked_in'),
        'past', count(*) filter (where x.status = 'checked_out'), 'cancelled', count(*) filter (where x.status = 'cancelled')) from hits x),
      'booked', coalesce((select jsonb_agg(jsonb_build_object('currency', m.currency, 'amount', m.amount) order by m.currency)
                          from (select x.currency, sum(x.total) as amount from hits x where x.upcoming or x.status = 'checked_in' group by x.currency) m), '[]'),
      'hotels', coalesce((select jsonb_agg(jsonb_build_object('id', o.hotel_id, 'name', o.hotel_name) order by o.hotel_name)
                          from (select distinct d.hotel_id, d.hotel_name from desk d) o), '[]'))
    from pg
  );
end;
$$;
revoke all on function public.admin_bookings_page(text, text, uuid, uuid, date, date, date, int, int) from public, anon;
grant execute on function public.admin_bookings_page(text, text, uuid, uuid, date, date, date, int, int) to authenticated, service_role;

-- One page of guests with their stays and spend, and the directory's totals.
create function public.admin_guests_page(p_search text default '', p_page int default 1, p_page_size int default 20) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
declare
  v_search text := lower(trim(coalesce(p_search, '')));
  v_size int := least(greatest(p_page_size, 1), 100);
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the guest list' using errcode = '42501';
  end if;
  return (
    with desk as materialized (select * from app.desk_bookings()),
    people as materialized (select * from app.desk_guests()),
    shown as materialized (
      select p.*, row_number() over (order by lower(p.full_name), p.id) as n
      from people p
      where v_search = '' or position(v_search in lower(coalesce(p.full_name, '') || ' ' || p.email)) > 0
    ),
    pg as (select count(*)::int as total, least(greatest(p_page, 1), greatest(ceil(count(*) / v_size::numeric)::int, 1)) as page from shown),
    page_rows as (
      select s.*,
             (select count(*)::int from desk d where d.guest_id = s.id and d.status <> 'cancelled') as stays,
             (select max(d.check_in) from desk d where d.guest_id = s.id and d.status <> 'cancelled') as last_stay,
             coalesce((select jsonb_agg(jsonb_build_object('currency', m.currency, 'amount', m.amount) order by m.currency)
                       from (select d.currency, sum(d.total) as amount from desk d
                             where d.guest_id = s.id and d.status <> 'cancelled' group by d.currency) m), '[]') as spent
      from shown s, pg
      where s.n > (pg.page - 1) * v_size and s.n <= pg.page * v_size
    )
    select jsonb_build_object(
      'total', pg.total, 'page', pg.page, 'page_size', v_size,
      'items', coalesce((select jsonb_agg(to_jsonb(r) - 'n' order by r.n) from page_rows r), '[]'),
      'summary', jsonb_build_object(
        'guests', (select count(*) from people),
        'superstars', (select count(*) from people p where p.tier = 'superstar'),
        'in_house', (select count(*) from desk d where d.status = 'checked_in'),
        'lifetime', coalesce((select jsonb_agg(jsonb_build_object('currency', m.currency, 'amount', m.amount) order by m.currency)
                              from (select d.currency, sum(d.total) as amount from desk d where d.status <> 'cancelled' group by d.currency) m), '[]')))
    from pg
  );
end;
$$;
revoke all on function public.admin_guests_page(text, int, int) from public, anon;
grant execute on function public.admin_guests_page(text, int, int) to authenticated, service_role;

-- The overview's numbers for one day (the desk's own date), and which bookings it lists.
create function public.admin_desk_overview(p_today date default current_date) returns jsonb
language plpgsql stable security invoker set search_path = '' as $$
begin
  if not app.is_admin() then
    raise exception 'Only staff can see the desk overview' using errcode = '42501';
  end if;
  return (
    with desk as materialized (select * from app.desk_bookings()),
    arriving as (select * from desk d where d.check_in = p_today and d.status in ('pending', 'confirmed')),
    departing as (select * from desk d where d.check_out = p_today and d.status = 'checked_in')
    select jsonb_build_object(
      'in_house', (select count(*) from desk d where d.status = 'checked_in'),
      'arrivals', (select count(*) from arriving),
      'departures', (select count(*) from departing),
      'arrival_ids', coalesce((select jsonb_agg(a.id) from (select x.id from arriving x order by x.created_at, x.id limit 40) a), '[]'),
      'departure_ids', coalesce((select jsonb_agg(a.id) from (select x.id from departing x order by x.created_at, x.id limit 40) a), '[]'),
      'recent_ids', coalesce((select jsonb_agg(a.id) from (select d.id from desk d order by d.created_at desc, d.id limit 5) a), '[]'),
      'month', coalesce((select jsonb_agg(jsonb_build_object('currency', m.currency, 'amount', m.amount) order by m.currency)
                         from (select d.currency, sum(d.total) as amount from desk d
                               where d.status <> 'cancelled' and d.check_in >= date_trunc('month', p_today::timestamp)::date
                                 and d.check_in < (date_trunc('month', p_today::timestamp) + interval '1 month')::date
                               group by d.currency) m), '[]'),
      -- Rooms taken on each of the next 14 nights.
      'occupancy', (select jsonb_agg(jsonb_build_object('date', n.day, 'rooms',
                      (select count(distinct d.room_id) from desk d
                       where d.status in ('pending', 'confirmed', 'checked_in') and d.check_in <= n.day and d.check_out > n.day)) order by n.day)
                    from (select p_today + i as day from generate_series(0, 13) i) n))
  );
end;
$$;
revoke all on function public.admin_desk_overview(date) from public, anon;
grant execute on function public.admin_desk_overview(date) to authenticated, service_role;
