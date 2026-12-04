-- Run this if you already ran schema.sql before beds / check-in times existed.
-- Adds the columns without touching existing data.
alter table public.rooms add column if not exists beds text;
alter table public.rooms add column if not exists check_in_time time not null default '15:00';
alter table public.rooms add column if not exists check_out_time time not null default '11:00';
