-- RV-6 · Public browsing: availability for a stay, computed from rooms, bookings and room blocks.
--
-- Guests can't read bookings or room_blocks (RLS), so these functions run as their owner and
-- return counts only, never who booked what. A room is free for a stay when it is active, not
-- under maintenance (or reopens on/before check-in), and no booking in a status that blocks
-- inventory (pending hold, confirmed, completed) and no room block overlaps the stay.
-- Nothing here reads a stored counter: every call recomputes from the rows.

create function app.room_is_free(p_room uuid, p_from date, p_to date) returns boolean
language sql stable security definer set search_path = '' as $$
  select
    not exists (
      select 1 from public.bookings b
      join public.reservation_statuses s on s.id = b.status_id and s.blocks_inventory
      where b.room_id = p_room
        and daterange(b.check_in, b.check_out, '[)') && daterange(p_from, p_to, '[)')
    )
    and not exists (
      select 1 from public.room_blocks rb
      where rb.room_id = p_room
        and daterange(rb.starts_on, rb.ends_on, '[)') && daterange(p_from, p_to, '[)')
    )
$$;

-- Free rooms per room type for a stay. p_hotel = null → every hotel the caller may see.
create function public.room_type_availability(p_check_in date, p_check_out date, p_hotel uuid default null)
returns table (hotel_id uuid, room_type_id uuid, total_rooms int, available_rooms int)
language plpgsql stable security definer set search_path = '' as $$
begin
  if p_check_in is null or p_check_out is null then
    raise exception 'Choose both a check-in and a check-out date' using errcode = '22023';
  end if;
  if p_check_out <= p_check_in then
    raise exception 'Check-out must be after check-in' using errcode = '22023';
  end if;
  if p_check_in < current_date then
    raise exception 'Check-in can''t be in the past' using errcode = '22023';
  end if;
  if p_check_out - p_check_in > 30 then
    raise exception 'Stays can be at most 30 nights' using errcode = '22023';
  end if;

  return query
  select rt.hotel_id, rt.id,
    count(r.id)::int,
    count(r.id) filter (
      where (r.status = 'available' or (r.status = 'maintenance' and r.reopens_on is not null and r.reopens_on <= p_check_in))
        and app.room_is_free(r.id, p_check_in, p_check_out)
    )::int
  from public.room_types rt
  left join public.rooms r on r.room_type_id = rt.id and r.is_active
  where rt.is_active
    and (p_hotel is null or rt.hotel_id = p_hotel)
    and (app.hotel_is_public(rt.hotel_id) or app.manages_hotel(rt.hotel_id))
  group by rt.hotel_id, rt.id;
end;
$$;

-- Free rooms of one room type for each night in [p_from, p_to): the date picker greys out nights
-- with none left. At most 120 nights per call.
create function public.room_type_calendar(p_room_type uuid, p_from date, p_to date)
returns table (night date, available_rooms int)
language plpgsql stable security definer set search_path = '' as $$
declare
  v_hotel uuid;
begin
  if p_to <= p_from then
    raise exception 'The end date must be after the start date' using errcode = '22023';
  end if;
  if p_to - p_from > 120 then
    raise exception 'Ask for at most 120 nights at a time' using errcode = '22023';
  end if;
  select rt.hotel_id into v_hotel from public.room_types rt where rt.id = p_room_type and rt.is_active;
  if v_hotel is null or not (app.hotel_is_public(v_hotel) or app.manages_hotel(v_hotel)) then
    raise exception 'Room type not found' using errcode = 'P0002';
  end if;

  return query
  select d::date,
    (select count(*)::int from public.rooms r
     where r.room_type_id = p_room_type and r.is_active
       and (r.status = 'available' or (r.status = 'maintenance' and r.reopens_on is not null and r.reopens_on <= d::date))
       and app.room_is_free(r.id, d::date, d::date + 1))
  from generate_series(p_from, p_to - 1, interval '1 day') as d;
end;
$$;

revoke all on function app.room_is_free(uuid, date, date) from public;
revoke all on function public.room_type_availability(date, date, uuid) from public;
revoke all on function public.room_type_calendar(uuid, date, date) from public;
grant execute on function app.room_is_free(uuid, date, date) to anon, authenticated, service_role;
grant execute on function public.room_type_availability(date, date, uuid) to anon, authenticated, service_role;
grant execute on function public.room_type_calendar(uuid, date, date) to anon, authenticated, service_role;
