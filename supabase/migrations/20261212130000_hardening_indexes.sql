-- Stage 17 (hardening): indexes for foreign keys that had none.
--
-- Deleting a guest's account or a hotel makes Postgres look for rows that point at it; without these it reads the
-- whole table each time. Staff screens filter notifications by hotel too. Partial where most rows are null.
create index notifications_hotel_idx on public.notifications (hotel_id) where hotel_id is not null;
create index payment_attempts_user_idx on public.payment_attempts (user_id) where user_id is not null;
create index contact_enquiries_user_idx on public.contact_enquiries (user_id) where user_id is not null;
create index booking_status_logs_actor_idx on public.booking_status_logs (actor_id) where actor_id is not null;