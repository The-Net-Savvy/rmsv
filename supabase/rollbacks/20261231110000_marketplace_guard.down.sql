-- Undoes 20261231110000_marketplace_guard.sql.
drop trigger if exists guard_marketplace on public.hotels;
drop function if exists app.guard_marketplace();
