-- Rollback of 20261224110000_hotel_previews.sql. Every preview link stops working; no hotel is touched.
drop function public.hotel_preview(text);
drop function public.create_hotel_preview(text, text, text);
drop table public.hotel_previews;
