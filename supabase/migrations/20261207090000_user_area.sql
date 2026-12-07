-- Stage 11: the guest's own area.
--
--   Cards      public.payment_methods: a card is saved when a signed-in guest pays online with a reusable
--              card (save_payment_method, service role only, called after the payment is verified).
--              Only brand, last 4, expiry and bank are readable by the guest; Paystack's
--              authorization code and signature never leave the server (column grants).
--              users.default_payment_method_id is the guest's default card; it can only point at one of
--              their own cards, and when the default is removed the newest remaining card takes over.
--   Settings   users.settings (jsonb): theme (system | light | dark), marketing_emails, trip_reminders.
--              Unknown keys or wrong types are refused (22023).
--   Lists      my_bookings, my_transactions, my_emails: what the signed-in guest booked, paid and was sent.
--              Only bookings linked to the account count (made while signed in), never a match on email.
--   Deleting   The Edge Function deletes the auth user (cascades to public.users). A guest with an
--              upcoming or current stay can't be deleted (SQLSTATE RVU01); bookings stay with the hotel,
--              unlinked from the account (bookings.user_id is set null).

-- ---------------------------------------------------------------------------
-- Settings
-- ---------------------------------------------------------------------------
create function app.valid_user_settings(s jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(s) = 'object'
     and not exists (select 1 from jsonb_object_keys(s) k where k not in ('theme', 'marketing_emails', 'trip_reminders'))
     and (not s ? 'theme' or s ->> 'theme' in ('system', 'light', 'dark'))
     and (not s ? 'marketing_emails' or jsonb_typeof(s -> 'marketing_emails') = 'boolean')
     and (not s ? 'trip_reminders' or jsonb_typeof(s -> 'trip_reminders') = 'boolean')
$$;

alter table public.users
  add column settings jsonb not null default '{}'::jsonb
    constraint users_settings_valid check (app.valid_user_settings(settings));

-- ---------------------------------------------------------------------------
-- Saved cards
-- ---------------------------------------------------------------------------
create table public.payment_methods (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.users (id) on delete cascade,
  provider text not null check (provider in ('paystack', 'simulated')),
  -- server-only: what Paystack needs to charge the card again, and its fingerprint for de-duplication
  authorization_code text not null check (length(authorization_code) between 1 and 100),
  signature text not null check (length(signature) between 1 and 100),
  brand text not null default 'card' check (length(brand) between 1 and 30),
  last4 text not null check (last4 ~ '^[0-9]{4}$'),
  exp_month smallint not null check (exp_month between 1 and 12),
  exp_year smallint not null check (exp_year between 2000 and 2100),
  bank text check (bank is null or length(bank) <= 80),
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  unique (user_id, signature)
);
create index payment_methods_user_idx on public.payment_methods (user_id, last_used_at desc);

alter table public.payment_methods enable row level security;
create policy "guests read own cards" on public.payment_methods
  for select to authenticated using (user_id = (select auth.uid()));
create policy "guests remove own cards" on public.payment_methods
  for delete to authenticated using (user_id = (select auth.uid()));
revoke all on public.payment_methods from anon, authenticated;
-- No authorization_code or signature for the browser.
grant select (id, user_id, provider, brand, last4, exp_month, exp_year, bank, created_at, last_used_at)
  on public.payment_methods to authenticated;
grant delete on public.payment_methods to authenticated;
grant all on public.payment_methods to service_role;

alter table public.users
  add column default_payment_method_id uuid references public.payment_methods (id) on delete set null;

-- The default card must be one of the guest's own.
create function app.check_default_payment_method() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if new.default_payment_method_id is not null
     and new.default_payment_method_id is distinct from old.default_payment_method_id
     and not exists (select 1 from public.payment_methods m where m.id = new.default_payment_method_id and m.user_id = new.id) then
    raise exception 'That card is not saved on this account' using errcode = 'P0002';
  end if;
  return new;
end;
$$;
revoke all on function app.check_default_payment_method() from public, anon, authenticated;
create trigger check_default_payment_method before update of default_payment_method_id on public.users
  for each row execute function app.check_default_payment_method();

-- Removing the default card makes the most recently used remaining card the default.
create function app.replace_default_payment_method() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  update public.users u
     set default_payment_method_id = (
       select m.id from public.payment_methods m
       where m.user_id = old.user_id and m.id <> old.id
       order by m.last_used_at desc, m.created_at desc limit 1)
   where u.id = old.user_id and u.default_payment_method_id = old.id;
  return old;
end;
$$;
revoke all on function app.replace_default_payment_method() from public, anon, authenticated;
create trigger replace_default_payment_method before delete on public.payment_methods
  for each row execute function app.replace_default_payment_method();

-- After a verified payment: keep the card on the payer's account (if they were signed in and the card
-- can be reused). Repeat payments with the same card refresh it instead of adding another.
-- p_card: { authorization_code, signature, brand, last4, exp_month, exp_year, bank, reusable, channel }
create function public.save_payment_method(p_payment_reference text, p_card jsonb) returns uuid
language plpgsql volatile security definer set search_path = '' as $$
declare
  a public.payment_attempts;
  v_id uuid;
  v_month int;
  v_year int;
begin
  select * into a from public.payment_attempts where reference = upper(trim(p_payment_reference));
  if a.id is null or a.status <> 'success' or a.user_id is null then return null; end if;
  if coalesce(p_card ->> 'channel', 'card') <> 'card' or coalesce((p_card ->> 'reusable')::boolean, false) is not true then return null; end if;
  if coalesce(p_card ->> 'last4', '') !~ '^[0-9]{4}$'
     or coalesce(p_card ->> 'exp_month', '') !~ '^[0-9]{1,2}$'
     or coalesce(p_card ->> 'exp_year', '') !~ '^[0-9]{4}$'
     or coalesce(p_card ->> 'authorization_code', '') = '' or coalesce(p_card ->> 'signature', '') = '' then
    return null; -- not a card we can show or reuse
  end if;
  v_month := (p_card ->> 'exp_month')::int;
  v_year := (p_card ->> 'exp_year')::int;
  if v_month not between 1 and 12 then return null; end if;

  insert into public.payment_methods as m (user_id, provider, authorization_code, signature, brand, last4, exp_month, exp_year, bank)
  values (a.user_id, a.provider, left(p_card ->> 'authorization_code', 100), left(p_card ->> 'signature', 100),
          coalesce(nullif(left(lower(trim(p_card ->> 'brand')), 30), ''), 'card'), p_card ->> 'last4', v_month, v_year,
          nullif(left(trim(p_card ->> 'bank'), 80), ''))
  on conflict (user_id, signature) do update
    set authorization_code = excluded.authorization_code, exp_month = excluded.exp_month, exp_year = excluded.exp_year,
        brand = excluded.brand, bank = excluded.bank, last_used_at = now()
  returning m.id into v_id;

  update public.users set default_payment_method_id = v_id
   where id = a.user_id and default_payment_method_id is null;
  return v_id;
end;
$$;

-- ---------------------------------------------------------------------------
-- The guest's lists
-- ---------------------------------------------------------------------------

-- Every booking made on this account, one entry per group of rooms booked together, newest stay first.
create function public.my_bookings() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(app.booking_json(g.reference) order by g.check_in desc, g.reference), '[]'::jsonb)
  from (
    select distinct on (coalesce(b.hold_group, b.id)) b.reference, b.check_in
    from public.bookings b
    where b.user_id = (select auth.uid()) and b.confirmed_at is not null
    order by coalesce(b.hold_group, b.id), b.reference
  ) g
$$;

-- Payments and refunds for this account's bookings (from the append-only ledger), newest first.
create function public.my_transactions() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', t.id, 'kind', t.kind, 'amount', t.amount, 'currency', t.currency, 'provider', t.provider,
      'booking_reference', t.booking_reference, 'payment_reference', a.reference, 'refund_reference', r.reference,
      'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name), 'created_at', t.created_at)
    order by t.created_at desc, t.kind), '[]'::jsonb)
  from public.payment_transactions t
  join public.payment_attempts a on a.id = t.attempt_id
  join public.hotels h on h.id = t.hotel_id
  left join public.refunds r on r.id = t.refund_id
  where (select auth.uid()) is not null
    and (a.user_id = (select auth.uid())
         or exists (select 1 from public.bookings b where b.reference = t.booking_reference and b.user_id = (select auth.uid())))
$$;

-- Emails sent (or queued) about this account's bookings, newest first.
create function public.my_emails() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object(
      'id', e.id, 'kind', e.kind, 'status', e.status, 'booking_reference', e.booking_reference,
      'to_email', e.to_email, 'hotel', jsonb_build_object('id', h.id, 'slug', h.slug, 'name', h.name),
      'amount', e.payload -> 'amount', 'currency', e.payload ->> 'currency',
      'created_at', e.created_at, 'sent_at', e.sent_at)
    order by e.created_at desc), '[]'::jsonb)
  from public.email_outbox e
  join public.hotels h on h.id = e.hotel_id
  where (select auth.uid()) is not null
    and exists (select 1 from public.bookings b where b.reference = e.booking_reference and b.user_id = (select auth.uid()))
$$;

-- ---------------------------------------------------------------------------
-- Deleting an account
-- ---------------------------------------------------------------------------

-- Confirmed stays that haven't ended yet (or are under way).
create function app.open_stays(p_user uuid) returns table (reference text, hotel_name text, check_in date, check_out date)
language sql stable security definer set search_path = '' as $$
  select b.reference, h.name, b.check_in, b.check_out
  from public.bookings b join public.hotels h on h.id = b.hotel_id
  where b.user_id = p_user and b.status_id = 2
    and (b.checked_in_at is not null or b.check_out > (now() at time zone 'utc')::date)
  order by b.check_in, b.reference
$$;
revoke all on function app.open_stays(uuid) from public, anon, authenticated;

-- What stops the signed-in guest deleting their account (empty = nothing).
create function public.account_deletion_blockers() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(to_jsonb(s)), '[]'::jsonb) from app.open_stays((select auth.uid())) s
$$;

create function app.block_delete_with_open_stays() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  s record;
begin
  select * into s from app.open_stays(old.id) limit 1;
  if found then
    raise exception 'This account has an upcoming stay (% at %): cancel it or wait until it ends before deleting the account',
      s.reference, s.hotel_name using errcode = 'RVU01';
  end if;
  return old;
end;
$$;
revoke all on function app.block_delete_with_open_stays() from public, anon, authenticated;
create trigger block_delete_with_open_stays before delete on public.users
  for each row execute function app.block_delete_with_open_stays();

-- ---------------------------------------------------------------------------
-- Grants (Stage 10b: new public functions are not executable by anon/authenticated unless granted)
-- ---------------------------------------------------------------------------
revoke all on function public.save_payment_method(text, jsonb) from public, anon, authenticated;
grant execute on function public.save_payment_method(text, jsonb) to service_role;
revoke all on function public.my_bookings() from public, anon;
revoke all on function public.my_transactions() from public, anon;
revoke all on function public.my_emails() from public, anon;
revoke all on function public.account_deletion_blockers() from public, anon;
grant execute on function public.my_bookings() to authenticated, service_role;
grant execute on function public.my_transactions() to authenticated, service_role;
grant execute on function public.my_emails() to authenticated, service_role;
grant execute on function public.account_deletion_blockers() to authenticated, service_role;
revoke all on function app.valid_user_settings(jsonb) from public;
grant execute on function app.valid_user_settings(jsonb) to anon, authenticated, service_role;
