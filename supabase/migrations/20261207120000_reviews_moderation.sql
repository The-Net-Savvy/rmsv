-- Stage 12: reviews and moderation.
--
--   Who        Only the guest of a completed stay (status 3, checked out) at that hotel, signed in, once
--              per booking: rooms booked together (one hold_group) share a single review.
--   Status     pending → approved | hidden. New reviews and any edit to the rating or text go (back) to
--              pending. Staff who manage the hotel (the main admin, or a hotel admin for their hotels)
--              approve or hide them, with an optional note the guest sees. Staff never change a guest's
--              words; guests never change a status. A trigger enforces both (42501).
--   Public     anon sees approved reviews only; a signed-in guest also sees their own (any status);
--              staff see every review of the hotels they manage.
--   Summary    hotels_full counts approved reviews only and adds rating_counts {"1".."5"}.

alter table public.reviews
  add column status text not null default 'pending'
    constraint reviews_status check (status in ('pending', 'approved', 'hidden')),
  add column moderation_note text constraint reviews_moderation_note check (moderation_note is null or length(moderation_note) <= 300),
  add column moderated_at timestamptz,
  add column moderated_by uuid references public.admins (id) on delete set null,
  add constraint reviews_title_length check (length(title) <= 120),
  add constraint reviews_body_length check (length(body) <= 2000);

-- Reviews written before moderation existed stay visible.
update public.reviews set status = 'approved';

create index reviews_moderation_idx on public.reviews (hotel_id, status, created_at desc);

-- ---------------------------------------------------------------------------
-- Writing a review: the hotel and author come from the booking, the status starts at pending, and
-- rooms booked together get one review between them.
-- ---------------------------------------------------------------------------
create function app.prepare_review() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  b public.bookings;
begin
  select * into b from public.bookings where id = new.booking_id;
  if b.id is null then
    raise exception 'Booking not found' using errcode = 'P0002';
  end if;
  new.hotel_id := b.hotel_id;
  if (select auth.uid()) is not null then
    -- From the API: always a fresh, unmoderated review by the caller.
    new.user_id := (select auth.uid());
    new.status := 'pending';
    new.moderation_note := null;
    new.moderated_at := null;
    new.moderated_by := null;
  end if;
  if b.hold_group is not null and exists (
    select 1 from public.reviews r join public.bookings o on o.id = r.booking_id
    where o.hold_group = b.hold_group and r.id is distinct from new.id
  ) then
    raise exception 'You have already reviewed this stay (%): edit that review instead', b.reference using errcode = '23505';
  end if;
  return new;
end;
$$;
revoke all on function app.prepare_review() from public, anon, authenticated;
create trigger prepare_review before insert on public.reviews
  for each row execute function app.prepare_review();

-- Changing a review: guests change their words (which sends it back to pending), staff change the
-- status. Nobody moves a review to another booking, hotel or author.
create function app.guard_review_update() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := (select auth.uid());
  v_text boolean := (new.rating, new.title, new.body) is distinct from (old.rating, old.title, old.body);
  v_moderation boolean := (new.status, new.moderation_note) is distinct from (old.status, old.moderation_note);
begin
  if (new.booking_id, new.hotel_id, new.user_id, new.created_at) is distinct from (old.booking_id, old.hotel_id, old.user_id, old.created_at) then
    raise exception 'A review stays with its booking, hotel and author' using errcode = '42501';
  end if;
  -- Only this trigger stamps who moderated and when.
  new.moderated_at := old.moderated_at;
  new.moderated_by := old.moderated_by;
  if v_uid is null then
    -- Service role, migrations and seed: trusted, but still stamped.
    if v_moderation then new.moderated_at := now(); end if;
    return new;
  end if;
  if v_text then
    if old.user_id <> v_uid then
      raise exception 'Only the guest who wrote a review can change its rating or text' using errcode = '42501';
    end if;
    new.status := 'pending';
    new.moderation_note := null;
    new.moderated_at := null;
    new.moderated_by := null;
    new.updated_at := now();
  elsif v_moderation then
    if not app.manages_hotel(old.hotel_id) then
      raise exception 'Only staff of this hotel can approve or hide its reviews' using errcode = '42501';
    end if;
    new.moderated_at := now();
    new.moderated_by := v_uid;
  end if;
  return new;
end;
$$;
revoke all on function app.guard_review_update() from public, anon, authenticated;
create trigger guard_review_update before update on public.reviews
  for each row execute function app.guard_review_update();

-- The guest's own reviews with the stay they belong to. stay_reference is the reference My bookings shows
-- for that stay (the first of the rooms booked together), so the page can put each review on its card.
create function public.my_reviews() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', r.id, 'rating', r.rating, 'title', r.title, 'body', r.body, 'status', r.status,
      'moderation_note', r.moderation_note, 'moderated_at', r.moderated_at,
      'booking_reference', b.reference,
      'stay_reference', coalesce((select min(o.reference) from public.bookings o where o.hold_group = b.hold_group), b.reference),
      'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name),
      'check_in', b.check_in, 'check_out', b.check_out,
      'created_at', r.created_at, 'updated_at', r.updated_at)
    order by r.created_at desc), '[]'::jsonb)
  from public.reviews r
  join public.bookings b on b.id = r.booking_id
  join public.hotels h on h.id = r.hotel_id
  where r.user_id = (select auth.uid())
$$;
revoke all on function public.my_reviews() from public, anon, authenticated;
grant execute on function public.my_reviews() to authenticated, service_role;

-- ---------------------------------------------------------------------------
-- Policies
-- ---------------------------------------------------------------------------
drop policy "reviews are public" on public.reviews;
create policy "anyone reads approved reviews" on public.reviews
  for select to anon using (status = 'approved');
create policy "approved reviews, your own, and your hotels' reviews" on public.reviews
  for select to authenticated using (
    status = 'approved' or user_id = (select auth.uid()) or app.manages_hotel(hotel_id));
create policy "staff moderate reviews of their hotels" on public.reviews
  for update to authenticated using (app.manages_hotel(hotel_id)) with check (app.manages_hotel(hotel_id));

-- ---------------------------------------------------------------------------
-- The listing view: approved reviews only, plus how many of each star.
-- (create or replace keeps the existing columns in place and appends rating_counts.)
-- ---------------------------------------------------------------------------
create or replace view public.hotels_full with (security_invoker = true) as
select
  h.*,
  r.rating,
  coalesce(r.review_count, 0) as review_count,
  p.min_price,
  p.max_price,
  coalesce(p.room_type_count, 0) as room_type_count,
  coalesce(r.rating_counts, '{"1": 0, "2": 0, "3": 0, "4": 0, "5": 0}'::jsonb) as rating_counts
from public.hotels h
left join lateral (
  select round(avg(rv.rating)::numeric, 1) as rating, count(*)::int as review_count,
         jsonb_build_object(
           '1', count(*) filter (where rv.rating = 1), '2', count(*) filter (where rv.rating = 2),
           '3', count(*) filter (where rv.rating = 3), '4', count(*) filter (where rv.rating = 4),
           '5', count(*) filter (where rv.rating = 5)) as rating_counts
  from public.reviews rv
  where rv.hotel_id = h.id and rv.status = 'approved'
) r on true
left join lateral (
  select min(rt.base_price) as min_price, max(rt.base_price) as max_price, count(*)::int as room_type_count
  from public.room_types rt
  where rt.hotel_id = h.id and rt.is_active
) p on true;

revoke all on public.hotels_full from anon, authenticated;
grant select on public.hotels_full to anon, authenticated;
grant all on public.hotels_full to service_role;

-- Grants on reviews are unchanged: anon select; authenticated select, insert, update, delete (rows and
-- changes limited by the policies and triggers above); service_role all.
