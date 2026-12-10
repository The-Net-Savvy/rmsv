-- Stage 18.4: hotel owners sign up by themselves.
--
-- An owner signs up through Supabase Auth with user metadata { "signup": "owner", ... } (the Edge Function's
-- POST /signup/owner does this and checks everything first, for clear messages). The insert into auth.users
-- then creates, in the same transaction:
--   the organization (owned by them), the property (status pending, with its slug), the owner membership
--   and their staff profile (admins, hotel_admin).
-- If any part fails (a reserved or taken address, say) nothing is created, not even the account.
-- Email verification is Supabase Auth's "confirm email" (on for hosted projects, and now locally too):
-- the owner can't sign in until they click the link. The property stays pending until the super admin
-- makes it active.
--
-- Property addresses become subdomains in Stage 18.6, so slugs are 3–63 characters and a reserved list is
-- refused by the database itself (RVO01). lib/slugs.ts mirrors both for instant feedback.
--
-- Rollback: supabase/rollbacks/20261210180000_owner_signup.down.sql

-- ---------------------------------------------------------------------------------------------------
-- Property addresses
-- ---------------------------------------------------------------------------------------------------
create function app.reserved_slugs() returns text[]
language sql immutable set search_path = '' as $$
  select array['www', 'app', 'admin', 'api', 'partners', 'help', 'blog', 'mail', 'hotels', 'book', 'for-hotels']
$$;
grant execute on function app.reserved_slugs() to anon, authenticated, service_role;

alter table public.hotels
  add constraint hotels_slug_length check (length(slug) between 3 and 63),
  add constraint hotels_slug_not_reserved check (not (slug = any (app.reserved_slugs())));

-- Why a slug can't be used (null = it can): 'invalid' | 'reserved' | 'taken'.
create function app.slug_problem(p_slug text) returns text
language sql stable security definer set search_path = '' as $$
  select case
    when p_slug is null or length(p_slug) not between 3 and 63 or p_slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' then 'invalid'
    when p_slug = any (app.reserved_slugs()) then 'reserved'
    when exists (select 1 from public.hotels h where h.slug = p_slug) then 'taken'
  end
$$;
revoke all on function app.slug_problem(text) from public, anon, authenticated;

-- For the signup form: is this address free? Anyone may ask (active hotels' addresses are public anyway).
create function public.slug_available(p_slug text) returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object('slug', lower(trim(p_slug)), 'available', app.slug_problem(lower(trim(p_slug))) is null,
                            'reason', app.slug_problem(lower(trim(p_slug))))
$$;
revoke all on function public.slug_available(text) from public;
grant execute on function public.slug_available(text) to anon, authenticated, service_role;

-- ---------------------------------------------------------------------------------------------------
-- Owner signup, in the same transaction as the account
-- ---------------------------------------------------------------------------------------------------
-- Before the insert: an owner signup is a staff account (so it never gets a guest profile, and the guest
-- login refuses it). Only this trigger and the service role ever set app_metadata.staff.
create function app.mark_owner_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if coalesce(new.raw_user_meta_data ->> 'signup', '') = 'owner' then
    new.raw_app_meta_data := coalesce(new.raw_app_meta_data, '{}'::jsonb) || '{"staff": true}'::jsonb;
  end if;
  return new;
end;
$$;
revoke all on function app.mark_owner_signup() from public, anon, authenticated;
create trigger mark_owner_signup before insert on auth.users
  for each row execute function app.mark_owner_signup();

-- After the insert: the organization, the pending property, the owner membership and the staff profile.
create function app.create_owner_signup() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  meta jsonb := coalesce(new.raw_user_meta_data, '{}'::jsonb);
  v_name text := nullif(trim(meta ->> 'full_name'), '');
  v_org_name text := nullif(trim(meta ->> 'organization_name'), '');
  v_property text := nullif(trim(meta ->> 'property_name'), '');
  v_slug text := lower(nullif(trim(meta ->> 'slug'), ''));
  v_city text := nullif(trim(meta ->> 'city'), '');
  v_country text := nullif(trim(meta ->> 'country'), '');
  v_phone text := nullif(trim(meta ->> 'phone'), '');
  v_currency text := upper(coalesce(nullif(trim(meta ->> 'currency'), ''), 'USD'));
  v_problem text;
  v_org uuid;
begin
  if coalesce(meta ->> 'signup', '') <> 'owner' then
    return null;
  end if;
  if v_name is null or v_property is null or v_city is null or v_country is null then
    raise exception 'Your name, the property name, its city and country are needed' using errcode = '22023';
  end if;
  if length(v_name) > 120 or length(coalesce(v_org_name, '')) > 120 or length(v_property) > 120
     or length(v_city) > 80 or length(v_country) > 80 or length(coalesce(v_phone, '')) > 40 then
    raise exception 'One of the details is too long' using errcode = '22023';
  end if;
  if v_currency !~ '^[A-Z]{3}$' then
    raise exception 'The currency must be a 3-letter code like USD' using errcode = '22023';
  end if;
  v_problem := app.slug_problem(v_slug);
  if v_problem = 'reserved' then
    raise exception 'The address "%" is reserved: choose another', v_slug using errcode = 'RVO01';
  elsif v_problem = 'taken' then
    raise exception 'The address "%" is already taken: choose another', v_slug using errcode = 'RVO02';
  elsif v_problem is not null then
    raise exception 'The address must be 3–63 lowercase letters, numbers and single hyphens' using errcode = '22023';
  end if;

  insert into public.organizations (name, owner_user_id)
  values (coalesce(v_org_name, v_property), new.id)
  returning id into v_org;
  insert into public.admins (id, email, full_name, role)
  values (new.id, coalesce(new.email, ''), v_name, 'hotel_admin');
  insert into public.memberships (user_id, organization_id, role, all_properties)
  values (new.id, v_org, 'owner', true);
  insert into public.hotels (slug, name, city, country, phone, currency, organization_id, status)
  values (v_slug, v_property, v_city, v_country, v_phone, v_currency, v_org, 'pending');
  return null;
end;
$$;
revoke all on function app.create_owner_signup() from public, anon, authenticated;
create trigger create_owner_signup after insert on auth.users
  for each row execute function app.create_owner_signup();
