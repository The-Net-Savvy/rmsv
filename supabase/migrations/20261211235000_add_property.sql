-- Stage 18.9: an owner adds more properties (branches) to their organization.
--
-- Sign-up (18.4) creates the organization with its first property. A hotel group with branches adds the rest
-- from the dashboard: each new property gets its own address ({slug}.<root>), starts `pending` with its own
-- setup wizard (start_hotel_setup), and goes live only when the super admin approves it (18.8). Adding a
-- property never makes anything bookable and never changes who can see what in another organization.
--
-- Rollback: supabase/rollbacks/20261211235000_add_property.down.sql

-- Owners of the organization (and the super admin) only. Security definer because only the main admin may
-- insert into hotels directly ("Main admin creates hotels"); every check the policy would make is made here.
create function public.create_property(
  p_organization uuid, p_name text, p_slug text, p_city text, p_country text,
  p_phone text default null, p_currency text default 'USD'
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_name text := nullif(trim(p_name), '');
  v_slug text := lower(nullif(trim(p_slug), ''));
  v_city text := nullif(trim(p_city), '');
  v_country text := nullif(trim(p_country), '');
  v_phone text := nullif(trim(p_phone), '');
  v_currency text := upper(coalesce(nullif(trim(p_currency), ''), 'USD'));
  v_problem text;
  v_id uuid;
  v_constraint text;
begin
  if p_organization is null or not exists (select 1 from public.organizations o where o.id = p_organization) then
    raise exception 'That organization does not exist' using errcode = 'P0002';
  end if;
  if not app.owns_organization(p_organization) then
    raise exception 'Only an owner of this organization can add a property' using errcode = '42501';
  end if;
  if v_name is null or v_city is null or v_country is null then
    raise exception 'The property name, its city and country are needed' using errcode = '22023';
  end if;
  if length(v_name) > 120 or length(v_city) > 80 or length(v_country) > 80 or length(coalesce(v_phone, '')) > 40 then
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
  -- Hotel names are unique on Roomsville (hotels_name_key, any case): say so, and how to tell branches apart.
  if exists (select 1 from public.hotels h where lower(h.name) = lower(v_name)) then
    raise exception 'There is already a property called "%": add the branch or area to the name, like "% Ikeja"', v_name, v_name
      using errcode = 'RVO09';
  end if;
  -- A brake on half-finished properties: at most 5 that were started and not yet submitted for review.
  if (select count(*) from public.hotels h join public.hotel_setup s on s.hotel_id = h.id
      where h.organization_id = p_organization and h.status = 'pending' and s.submitted_at is null) >= 5 then
    raise exception 'You have 5 properties still being set up: finish and submit one before adding another'
      using errcode = 'RVO08';
  end if;

  begin
    insert into public.hotels (slug, name, city, country, phone, currency, organization_id, status)
    values (v_slug, v_name, v_city, v_country, v_phone, v_currency, p_organization, 'pending')
    returning id into v_id;
  exception when unique_violation then
    -- Someone took the address (or the name) between the check and the insert.
    get stacked diagnostics v_constraint = constraint_name;
    if v_constraint = 'hotels_name_key' then
      raise exception 'There is already a property called "%"', v_name using errcode = 'RVO09';
    end if;
    raise exception 'The address "%" is already taken: choose another', v_slug using errcode = 'RVO02';
  end;

  -- Owners always cover every property of their organization (memberships_owner_all_properties), so they see it at once.
  return jsonb_build_object('id', v_id, 'slug', v_slug, 'name', v_name, 'organization_id', p_organization, 'status', 'pending');
end;
$$;
revoke all on function public.create_property(uuid, text, text, text, text, text, text) from public, anon;
grant execute on function public.create_property(uuid, text, text, text, text, text, text) to authenticated, service_role;
