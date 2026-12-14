-- Stage 17 (hardening): deleting a guest account works whatever order its foreign keys fire in.
--
-- A booking points at its guest twice: user_id through public.users (which goes when auth.users does), and
-- created_by / updated_by straight at auth.users. Deleting the account fires those foreign keys in the order
-- they were created. A database built from migrations deletes public.users first; one restored from a logical
-- backup (pg_dump | psql) clears created_by and updated_by first. That changes the booking twice in one
-- transaction, so Postgres checks its user_id again, and does so after the profile has gone but before user_id
-- is cleared: "violates foreign key constraint bookings_user_id_fkey", and the guest could not leave.
--
-- So the guest's own bookings are unlinked just before the profile goes, all three columns in one statement:
-- clearing only user_id would move the same problem to created_by when public.users goes first. created_by and
-- updated_by stay when only the profile goes (an account made staff keeps its history). Runs after
-- block_delete_with_open_stays (triggers fire by name), so an upcoming stay still refuses the deletion (RVU01).
create function app.unlink_bookings() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  -- The account that is going too (null when only the profile goes: nullif then changes nothing).
  v_gone uuid := case when not exists (select 1 from auth.users u where u.id = old.id) then old.id end;
begin
  update public.bookings b set user_id = null,
    created_by = nullif(b.created_by, v_gone), updated_by = nullif(b.updated_by, v_gone)
  where b.user_id = old.id;
  return old;
end;
$$;
revoke all on function app.unlink_bookings() from public, anon, authenticated;
create trigger unlink_bookings before delete on public.users
  for each row execute function app.unlink_bookings();
