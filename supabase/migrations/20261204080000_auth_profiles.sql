-- Stage 4: customer profiles are created by the database when someone registers.
--
-- Registration sends full_name, phone and address in the auth user's metadata. This trigger
-- copies them into public.users in the same transaction, so a profile exists the moment the
-- account does (no second client round-trip that could fail half-way).
-- Staff accounts (app_metadata.staff = true, set only by the service role) get no customer
-- profile; their row lives in public.admins.
--
-- No new tables, so no new RLS policies or grants are needed here.

-- A phone number, when given, must contain at least 7 digits.
alter table public.users
  add constraint users_phone_digits
  check (phone is null or length(regexp_replace(phone, '[^0-9]', '', 'g')) >= 7);

create function app.handle_new_auth_user() returns trigger
  language plpgsql security definer set search_path = '' as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  clean_phone text := nullif(trim(meta ->> 'phone'), '');
begin
  if coalesce(new.raw_app_meta_data ->> 'staff', 'false') = 'true' then
    return new;
  end if;

  -- An invalid phone in metadata must not block sign-up; it is simply left empty.
  if clean_phone is not null and length(regexp_replace(clean_phone, '[^0-9]', '', 'g')) < 7 then
    clean_phone := null;
  end if;

  insert into public.users (id, email, full_name, phone, address_line, city, state, postal_code, country)
  values (
    new.id,
    coalesce(new.email, ''),
    coalesce(nullif(trim(meta ->> 'full_name'), ''), split_part(coalesce(new.email, ''), '@', 1)),
    clean_phone,
    nullif(trim(meta ->> 'address_line'), ''),
    nullif(trim(meta ->> 'city'), ''),
    nullif(trim(meta ->> 'state'), ''),
    nullif(trim(meta ->> 'postal_code'), ''),
    nullif(trim(meta ->> 'country'), '')
  )
  on conflict (id) do nothing;
  return new;
end;
$$;

revoke all on function app.handle_new_auth_user() from public, anon, authenticated;
grant execute on function app.handle_new_auth_user() to service_role;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function app.handle_new_auth_user();
