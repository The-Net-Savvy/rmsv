-- Roomsville takes shortlets, guest houses and hostels too, so the content the site started with says "properties".
-- Only sentences still exactly as seeded (20261207220000_brand_content_cms.sql) change; anything the main admin rewrote
-- in Brand & content is left alone. src/lib/site-defaults.ts has the same words. Rollback: supabase/rollbacks/.

create function pg_temp.reword(t text) returns text language plpgsql as $$
declare r record;
begin
  for r in select * from (values
    (1, 'Hand-picked hotels across Europe, Africa and the Indian Ocean.',
        'Hotels, shortlets, guest houses and hostels, booked directly with the people who run them.'),
    (2, 'New: compare rooms side by side and save hotels to your wishlist.',
        'New: compare rooms side by side and save properties to your wishlist.'),
    (3, 'All hotels',
        'All properties'),
    (4, 'Pay-at-the-hotel stays are settled with the hotel.',
        'Pay-at-the-property stays are settled there.'),
    (5, 'Guides, hotel news and ideas for your next stay.',
        'Guides, news and ideas for your next stay.'),
    (6, 'Hotels you saved for later.',
        'Properties you saved for later.'),
    (7, 'Hotels we would stay in ourselves',
        'Good places to stay, booked directly'),
    (8, 'Roomsville is a small collection of independent hotels, chosen one by one and booked directly.',
        'Hotels, shortlets, guest houses and hostels, run by their own people and booked directly.'),
    (9, 'We started Roomsville to make booking a good hotel as easy as finding one. Every hotel on the site is independent, and every one of them is a place we would send a friend.',
        'We started Roomsville to make booking a good place to stay as easy as finding one. Every property on the site is run by its own team, from hotels to one-apartment shortlets.'),
    (10, 'Prices come straight from the hotel, you see the full price before you book, and your booking goes to the hotel itself.',
        'Prices come straight from the property, you see the full price before you book, and your booking goes to the property itself.'),
    (11, 'Each hotel is picked and checked by our team, not by an algorithm.',
        'Our team checks each property before guests can book it.'),
    (12, 'Browse every hotel, compare rooms and save favourites for later.',
        'Browse every property, compare rooms and save favourites for later.'),
    (13, 'Browse hotels',
        'Browse properties'),
    (14, 'About Roomsville: independent hotels, chosen one by one, with the full price shown before you book.',
        'About Roomsville: hotels, shortlets, guest houses and hostels, with the full price shown before you book.'),
    (15, 'Questions about a booking, a hotel or working with us?',
        'Questions about a booking, a property or working with us?'),
    (16, 'the refund follows the hotel''s cancellation terms.',
        'the refund follows the property''s cancellation terms.'),
    (17, 'Yes, at every hotel that offers it. The booking page shows which payment options the hotel accepts.',
        'Yes, at every property that offers it. The booking page shows which payment options it accepts.'),
    (18, 'Contact Roomsville about a booking, a hotel or a partnership.',
        'Contact Roomsville about a booking, a property or a partnership.'),
    (19, 'receipts and saved hotels stay in one place.',
        'receipts and saved properties stay in one place.'),
    (20, 'nothing is charged now; you pay the hotel during your stay.',
        'nothing is charged now; you pay there during your stay.'),
    (21, 'If you cancel within the hotel''s free cancellation period',
        'If you cancel within the property''s free cancellation period'),
    (22, 'Later cancellations follow the hotel''s terms.',
        'Later cancellations follow the property''s terms.'),
    (23, 'share them with the hotel you booked. With an account we also keep your profile, saved hotels and settings.',
        'share them with the property you booked. With an account we also keep your profile, saved properties and settings.'),
    (24, 'Bookings stay with the hotel as their records require.',
        'Bookings stay with the property as their records require.'),
    (25, 'Your booking is a contract with the hotel.',
        'Your booking is a contract with the property.'),
    (26, 'Prices are set by each hotel and shown in the hotel''s currency,',
        'Prices are set by each property and shown in its currency,'),
    (27, 'Each hotel sets its own cancellation terms;',
        'Each property sets its own cancellation terms;'),
    (28, 'Only guests who stayed can review a hotel.',
        'Only guests who stayed can review a property.'),
    (29, 'Terms for booking hotels through Roomsville.',
        'Terms for booking stays through Roomsville.'),
    (30, 'Hotel news',
        'Property news'),
    (31, 'New hotels, new rooms and what changed this season.',
        'New properties, new rooms and what changed this season.'),
    (32, 'next to each other, from any hotel.',
        'next to each other, from any property.'),
    (90, 'Can I pay at the hotel?',
        'Can I pay at the property?'),
    (91, 'With Pay at the hotel nothing',
        'With Pay at the property nothing')
  ) as x(n, was, now) order by n loop
    t := replace(t, r.was, r.now);
  end loop;
  return t;
end $$;

update public.site_settings set tagline = pg_temp.reword(tagline), promo = pg_temp.reword(promo::text)::jsonb, footer = pg_temp.reword(footer::text)::jsonb
 where (tagline, promo::text, footer::text) is distinct from (pg_temp.reword(tagline), pg_temp.reword(promo::text), pg_temp.reword(footer::text));
update public.cms_pages set title = pg_temp.reword(title), subtitle = pg_temp.reword(subtitle), blocks = pg_temp.reword(blocks::text)::jsonb,
       seo_description = pg_temp.reword(seo_description)
 where (title, subtitle, blocks::text, seo_description)
   is distinct from (pg_temp.reword(title), pg_temp.reword(subtitle), pg_temp.reword(blocks::text), pg_temp.reword(seo_description));
update public.blog_categories set name = pg_temp.reword(name), description = pg_temp.reword(description)
 where (name, description) is distinct from (pg_temp.reword(name), pg_temp.reword(description));
update public.blog_posts set excerpt = pg_temp.reword(excerpt) where excerpt is distinct from pg_temp.reword(excerpt);

drop function pg_temp.reword(text);
