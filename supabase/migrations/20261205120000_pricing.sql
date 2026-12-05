-- RV-7 · Pricing: one set of rules, computed in Postgres, mirrored by src/lib/pricing.ts.
--
--   room total     = nightly rate × nights × rooms
--   child fees     = per child per night, by age band (hotel_settings):
--                      infant  age <= infant_max_age            → infant_fee
--                      child   age <= child_max_age             → child_fee
--                      teen    older (still under 18)           → teen_fee
--                    a child whose age isn't recorded (bookings made before this stage) is a "child"
--   services       = unit price × quantity × (1 | nights | guests | guests × nights) by pricing mode
--   tax            = round((room + child fees + services) × tax_rate / 100, 2)
--   total          = room + child fees + services + tax
-- Every line is rounded to cents; guests = adults + children.
--
-- Bookings never trust a total from the client: a trigger prices every insert and every change.
-- When the stay itself changes (room, dates, party) the booking is re-priced at today's rates;
-- any other update keeps the price snapshot and only re-adds services and tax.

-- ---------------------------------------------------------------------------
-- Hotel pricing rules
-- ---------------------------------------------------------------------------

alter table public.hotel_settings
  add column infant_fee numeric(10, 2) not null default 0 check (infant_fee >= 0),
  add column child_fee numeric(10, 2) not null default 0 check (child_fee >= 0),
  add column teen_fee numeric(10, 2) not null default 0 check (teen_fee >= 0),
  add column tax_rate numeric(5, 2) not null default 0 check (tax_rate between 0 and 50),
  add column tax_label text not null default 'Taxes and fees' check (length(trim(tax_label)) between 1 and 60);

comment on column public.hotel_settings.infant_fee is 'Per infant per night (age <= infant_max_age)';
comment on column public.hotel_settings.child_fee is 'Per child per night (infant_max_age < age <= child_max_age)';
comment on column public.hotel_settings.teen_fee is 'Per child per night (child_max_age < age < 18)';
comment on column public.hotel_settings.tax_rate is 'Percent added on room + child fees + services';

-- ---------------------------------------------------------------------------
-- Bookings: guest ages and the price breakdown
-- ---------------------------------------------------------------------------

alter table public.bookings
  add column child_ages smallint[] not null default '{}',
  add column nightly_rate numeric(10, 2) check (nightly_rate >= 0),
  add column room_total numeric(10, 2) not null default 0 check (room_total >= 0),
  add column child_fees numeric(10, 2) not null default 0 check (child_fees >= 0),
  add column services_total numeric(10, 2) not null default 0 check (services_total >= 0),
  add column tax_rate numeric(5, 2) not null default 0 check (tax_rate between 0 and 50),
  add column tax_total numeric(10, 2) not null default 0 check (tax_total >= 0),
  -- One age per child; older bookings may have none recorded.
  add constraint bookings_child_ages_match check (cardinality(child_ages) in (0, children)),
  add constraint bookings_child_ages_range check (0 <= all (child_ages) and 17 >= all (child_ages));

-- The pricing mode is copied with the unit price, so a later change to the service doesn't
-- re-price bookings already made.
alter table public.booking_services add column pricing public.service_pricing;
update public.booking_services bs set pricing = s.pricing from public.services s where s.id = bs.service_id;
alter table public.booking_services alter column pricing set not null;
alter table public.booking_services add constraint booking_services_quantity_max check (quantity <= 20);

-- ---------------------------------------------------------------------------
-- The rules (pure functions: same inputs, same answer)
-- ---------------------------------------------------------------------------

create function app.service_line_total(p_unit_price numeric, p_pricing public.service_pricing,
  p_quantity int, p_nights int, p_guests int) returns numeric
language sql immutable set search_path = '' as $$
  select round(p_unit_price * p_quantity * case p_pricing
    when 'per_booking' then 1
    when 'per_night' then p_nights
    when 'per_guest' then p_guests
    when 'per_guest_night' then p_guests * p_nights
  end, 2)
$$;

create function app.price_parts(
  p_nightly numeric, p_nights int, p_rooms int, p_children int, p_child_ages smallint[],
  p_infant_max int, p_child_max int, p_infant_fee numeric, p_child_fee numeric, p_teen_fee numeric,
  p_services_total numeric, p_tax_rate numeric
) returns table (
  room_total numeric, infants int, kids int, teens int, child_fees numeric,
  services_total numeric, subtotal numeric, tax_total numeric, total numeric
)
language sql immutable set search_path = '' as $$
  with bands as (
    select
      count(*) filter (where a <= p_infant_max)::int as infants,
      (count(*) filter (where a > p_infant_max and a <= p_child_max)
        + greatest(p_children - coalesce(cardinality(p_child_ages), 0), 0))::int as kids,
      count(*) filter (where a > p_child_max)::int as teens
    from unnest(coalesce(p_child_ages, '{}')) a
  ), parts as (
    select b.*,
      round(p_nightly * p_nights * p_rooms, 2) as room_total,
      round((b.infants * p_infant_fee + b.kids * p_child_fee + b.teens * p_teen_fee) * p_nights, 2) as child_fees
    from bands b
  )
  select room_total, infants, kids, teens, child_fees, p_services_total,
         room_total + child_fees + p_services_total,
         round((room_total + child_fees + p_services_total) * p_tax_rate / 100, 2),
         room_total + child_fees + p_services_total
           + round((room_total + child_fees + p_services_total) * p_tax_rate / 100, 2)
  from parts
$$;

-- ---------------------------------------------------------------------------
-- Quote for a stay (search and room pages; the booking flow uses the same rules via the trigger)
-- ---------------------------------------------------------------------------

-- p_services: [{"service_id": uuid, "quantity": int}], optional.
create function public.quote_stay(
  p_room_type uuid, p_check_in date, p_check_out date,
  p_rooms int default 1, p_adults int default 2, p_child_ages int[] default '{}',
  p_services jsonb default '[]'
) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  rt record;
  st public.hotel_settings;
  v_nights int;
  v_children int := coalesce(cardinality(p_child_ages), 0);
  v_guests int;
  v_lines jsonb := '[]';
  v_services numeric := 0;
  p record;
  ln record;
begin
  if p_check_in is null or p_check_out is null then
    raise exception 'Choose both a check-in and a check-out date' using errcode = '22023';
  end if;
  if p_check_out <= p_check_in then raise exception 'Check-out must be after check-in' using errcode = '22023'; end if;
  if p_check_in < current_date then raise exception 'Check-in can''t be in the past' using errcode = '22023'; end if;
  v_nights := p_check_out - p_check_in;
  if v_nights > 30 then raise exception 'Stays can be at most 30 nights' using errcode = '22023'; end if;
  if p_rooms is null or p_rooms not between 1 and 9 then raise exception 'Rooms must be from 1 to 9' using errcode = '22023'; end if;
  if p_adults is null or p_adults < p_rooms then
    raise exception 'Each room needs at least one adult (% rooms, % adults)', p_rooms, coalesce(p_adults, 0) using errcode = '22023';
  end if;
  if p_adults > 36 or v_children > 36 then raise exception 'That party is too large to quote online' using errcode = '22023'; end if;
  if exists (select 1 from unnest(p_child_ages) a where a is null or a not between 0 and 17) then
    raise exception 'Child ages must be from 0 to 17' using errcode = '22023';
  end if;
  if jsonb_typeof(coalesce(p_services, '[]')) <> 'array' then
    raise exception 'Services must be a list' using errcode = '22023';
  end if;

  select t.id, t.name, t.hotel_id, t.base_price into rt
  from public.room_types t
  where t.id = p_room_type and t.is_active
    and (app.hotel_is_public(t.hotel_id) or app.manages_hotel(t.hotel_id));
  if not found then raise exception 'Room type not found' using errcode = 'P0002'; end if;
  select * into st from public.hotel_settings s where s.hotel_id = rt.hotel_id;

  v_guests := p_adults + v_children;
  for p in select * from jsonb_to_recordset(coalesce(p_services, '[]')) as x(service_id uuid, quantity int) loop
    if p.service_id is null then raise exception 'Each service needs a serviceId' using errcode = '22023'; end if;
    if coalesce(p.quantity, 1) not between 1 and 20 then
      raise exception 'Service quantity must be from 1 to 20' using errcode = '22023';
    end if;
    select s.id, s.name, s.price, s.pricing into ln
    from public.services s where s.id = p.service_id and s.hotel_id = rt.hotel_id and s.is_active;
    if not found then raise exception 'That extra isn''t offered by this hotel' using errcode = '22023'; end if;
    if v_lines @> jsonb_build_array(jsonb_build_object('service_id', ln.id)) then
      raise exception 'Each extra can be added once (change its quantity instead)' using errcode = '22023';
    end if;
    v_lines := v_lines || jsonb_build_object(
      'service_id', ln.id, 'name', ln.name, 'pricing', ln.pricing, 'unit_price', ln.price,
      'quantity', coalesce(p.quantity, 1),
      'total', app.service_line_total(ln.price, ln.pricing, coalesce(p.quantity, 1), v_nights, v_guests));
    v_services := v_services + app.service_line_total(ln.price, ln.pricing, coalesce(p.quantity, 1), v_nights, v_guests);
  end loop;

  return (
    select jsonb_build_object(
      'room_type_id', rt.id, 'hotel_id', rt.hotel_id, 'currency', 'USD',
      'nightly_rate', rt.base_price, 'nights', v_nights, 'rooms', p_rooms,
      'adults', p_adults, 'children', v_children, 'child_ages', to_jsonb(coalesce(p_child_ages, '{}')),
      'room_total', pp.room_total,
      'child_bands', jsonb_build_array(
        jsonb_build_object('band', 'infant', 'max_age', st.infant_max_age, 'count', pp.infants, 'fee_per_night', st.infant_fee,
                           'total', round(pp.infants * st.infant_fee * v_nights, 2)),
        jsonb_build_object('band', 'child', 'max_age', st.child_max_age, 'count', pp.kids, 'fee_per_night', st.child_fee,
                           'total', round(pp.kids * st.child_fee * v_nights, 2)),
        jsonb_build_object('band', 'teen', 'max_age', 17, 'count', pp.teens, 'fee_per_night', st.teen_fee,
                           'total', round(pp.teens * st.teen_fee * v_nights, 2))),
      'child_fees', pp.child_fees,
      'services', v_lines, 'services_total', pp.services_total,
      'subtotal', pp.subtotal, 'tax_rate', st.tax_rate, 'tax_label', st.tax_label, 'tax_total', pp.tax_total,
      'total', pp.total)
    from app.price_parts(rt.base_price, v_nights, p_rooms, v_children, p_child_ages::smallint[],
      st.infant_max_age, st.child_max_age, st.infant_fee, st.child_fee, st.teen_fee, v_services, st.tax_rate) pp
  );
end;
$$;

revoke all on function public.quote_stay(uuid, date, date, int, int, int[], jsonb) from public;
grant execute on function public.quote_stay(uuid, date, date, int, int, int[], jsonb) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Server-side recompute for bookings
-- ---------------------------------------------------------------------------

-- Lines: price comes from the service (never the client); total from the booking's stay.
create function app.price_booking_service() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
  s public.services;
begin
  select * into b from public.bookings where id = new.booking_id;
  if not found then raise exception 'Booking not found' using errcode = 'P0002'; end if;
  if tg_op = 'INSERT' or new.service_id is distinct from old.service_id then
    select * into s from public.services where id = new.service_id;
    if not found or s.hotel_id <> b.hotel_id or not s.is_active then
      raise exception 'That extra isn''t offered by this hotel' using errcode = '22023';
    end if;
    new.unit_price := s.price;
    new.pricing := s.pricing;
  else
    new.unit_price := old.unit_price;
    new.pricing := old.pricing;
  end if;
  new.total := app.service_line_total(new.unit_price, new.pricing, new.quantity,
    b.check_out - b.check_in, b.adults + b.children);
  return new;
end;
$$;

create trigger price_booking_service before insert or update on public.booking_services
  for each row execute function app.price_booking_service();

-- After a line changes, re-total its booking. Skipped when the change itself came from the
-- booking trigger below (depth > 1): that booking was already totalled from the same lines.
create function app.retotal_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if pg_trigger_depth() > 1 then return null; end if;
  update public.bookings set updated_at = now()
  where id in (select x from unnest(array[
    case when tg_op <> 'INSERT' then old.booking_id end,
    case when tg_op <> 'DELETE' then new.booking_id end]) x where x is not null);
  return null;
end;
$$;

create trigger retotal_booking after insert or update or delete on public.booking_services
  for each row execute function app.retotal_booking();

-- The booking itself: price on insert, re-price when the stay changes, otherwise keep the
-- snapshot. Any total sent by a client is overwritten.
create function app.price_booking() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  st public.hotel_settings;
  v_nights int := new.check_out - new.check_in;
  v_services numeric;
  pp record;
begin
  if tg_op = 'INSERT' or new.nightly_rate is null
     or (new.room_id, new.check_in, new.check_out, new.adults, new.children, new.child_ages)
        is distinct from (old.room_id, old.check_in, old.check_out, old.adults, old.children, old.child_ages) then
    select rt.base_price into new.nightly_rate
    from public.rooms r join public.room_types rt on rt.id = r.room_type_id where r.id = new.room_id;
    select * into st from public.hotel_settings where hotel_id = new.hotel_id;
    new.tax_rate := coalesce(st.tax_rate, 0);
    select * into pp from app.price_parts(new.nightly_rate, v_nights, 1, new.children, new.child_ages,
      coalesce(st.infant_max_age, 2), coalesce(st.child_max_age, 12),
      coalesce(st.infant_fee, 0), coalesce(st.child_fee, 0), coalesce(st.teen_fee, 0), 0, 0);
    new.room_total := pp.room_total;
    new.child_fees := pp.child_fees;
  else
    new.nightly_rate := old.nightly_rate;
    new.room_total := old.room_total;
    new.child_fees := old.child_fees;
    new.tax_rate := old.tax_rate;
  end if;

  select coalesce(sum(app.service_line_total(bs.unit_price, bs.pricing, bs.quantity, v_nights, new.adults + new.children)), 0)
    into v_services from public.booking_services bs where bs.booking_id = new.id;
  new.services_total := v_services;
  new.tax_total := round((new.room_total + new.child_fees + v_services) * new.tax_rate / 100, 2);
  new.total := new.room_total + new.child_fees + v_services + new.tax_total;
  return new;
end;
$$;

create trigger price_booking before insert or update on public.bookings
  for each row execute function app.price_booking();

-- When the stay changes, refresh the stored line totals (their BEFORE trigger does the maths).
create function app.reprice_booking_services() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (new.check_in, new.check_out, new.adults, new.children)
     is distinct from (old.check_in, old.check_out, old.adults, old.children) then
    update public.booking_services set quantity = quantity where booking_id = new.id;
  end if;
  return null;
end;
$$;

create trigger reprice_booking_services after update on public.bookings
  for each row execute function app.reprice_booking_services();

-- Price every existing booking once (nightly_rate is null, so each is fully priced).
update public.bookings set updated_at = updated_at;
alter table public.bookings alter column nightly_rate set not null;

revoke all on function app.service_line_total(numeric, public.service_pricing, int, int, int) from public;
revoke all on function app.price_parts(numeric, int, int, int, smallint[], int, int, numeric, numeric, numeric, numeric, numeric) from public;
grant execute on function app.service_line_total(numeric, public.service_pricing, int, int, int) to anon, authenticated, service_role;
grant execute on function app.price_parts(numeric, int, int, int, smallint[], int, int, numeric, numeric, numeric, numeric, numeric) to anon, authenticated, service_role;
