-- Only the super admin puts a property on the marketplace or takes it off (like is_active and is_featured).
-- Rollback: supabase/rollbacks/.
create function app.guard_marketplace() returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if (select auth.uid()) is not null and not app.is_super_admin() then
    raise exception 'Only Roomsville can put a property on the marketplace or take it off' using errcode = '42501';
  end if;
  return new;
end;
$$;
revoke all on function app.guard_marketplace() from public, anon, authenticated;
create trigger guard_marketplace before update of on_marketplace on public.hotels
  for each row when (old.on_marketplace is distinct from new.on_marketplace) execute function app.guard_marketplace();
