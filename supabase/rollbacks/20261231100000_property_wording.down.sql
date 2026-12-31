-- Puts back the content wording of before 20261231100000_property_wording.sql (exact sentences only).

create function pg_temp.reword(t text) returns text language plpgsql as $$
declare r record;
begin
  for r in select * from (values
    (1, 'Hotels, shortlets, guest houses and hostels, booked directly with the people who run them.',
        'Hand-picked hotels across Europe, Africa and the Indian Ocean.'),
    (2, 'New: compare rooms side by side and save properties to your wishlist.',
        'New: compare rooms side by side and save hotels to your wishlist.'),
    (3, 'All properties',
        'All hotels'),
    (4, 'Pay-at-the-property stays are settled there.',
        'Pay-at-the-hotel stays are settled with the hotel.'),
    (5, 'Guides, news and ideas for your next stay.',
        'Guides, hotel news and ideas for your next stay.'),
    (6, 'Properties you saved for later.',
        'Hotels you saved for later.'),
    (7, 'Good places to stay, booked directly',
        'Hotels we would stay in ourselves'),
    (8, 'Hotels, shortlets, guest houses and hostels, run by their own people and booked directly.',
        'Roomsville is a small collection of independent hotels, chosen one by one and booked directly.'),
    (9, 'We started Roomsville to make booking a good place to stay as easy as finding one. Every property on the site is run by its own team, from hotels to one-apartment shortlets.',
        'We started Roomsville to make booking a good hotel as easy as finding one. Every hotel on the site is independent, and every one of them is a place we would send a friend.'),
    (10, 'Prices come straight from the property, you see the full price before you book, and your booking goes to the property itself.',
        'Prices come straight from the hotel, you see the full price before you book, and your booking goes to the hotel itself.'),
    (11, 'Our team checks each property before guests can book it.',
        'Each hotel is picked and checked by our team, not by an algorithm.'),
    (12, 'Browse every property, compare rooms and save favourites for later.',
        'Browse every hotel, compare rooms and save favourites for later.'),
    (13, 'Browse properties',
        'Browse hotels'),
    (14, 'About Roomsville: hotels, shortlets, guest houses and hostels, with the full price shown before you book.',
        'About Roomsville: independent hotels, chosen one by one, with the full price shown before you book.'),
    (15, 'Questions about a booking, a property or working with us?',
        'Questions about a booking, a hotel or working with us?'),
    (16, 'the refund follows the property''s cancellation terms.',
        'the refund follows the hotel''s cancellation terms.'),
    (17, 'Yes, at every property that offers it. The booking page shows which payment options it accepts.',
        'Yes, at every hotel that offers it. The booking page shows which payment options the hotel accepts.'),
    (18, 'Contact Roomsville about a booking, a property or a partnership.',
        'Contact Roomsville about a booking, a hotel or a partnership.'),
    (19, 'receipts and saved properties stay in one place.',
        'receipts and saved hotels stay in one place.'),
    (20, 'nothing is charged now; you pay there during your stay.',
        'nothing is charged now; you pay the hotel during your stay.'),
    (21, 'If you cancel within the property''s free cancellation period',
        'If you cancel within the hotel''s free cancellation period'),
    (22, 'Later cancellations follow the property''s terms.',
        'Later cancellations follow the hotel''s terms.'),
    (23, 'share them with the property you booked. With an account we also keep your profile, saved properties and settings.',
        'share them with the hotel you booked. With an account we also keep your profile, saved hotels and settings.'),
    (24, 'Bookings stay with the property as their records require.',
        'Bookings stay with the hotel as their records require.'),
    (25, 'Your booking is a contract with the property.',
        'Your booking is a contract with the hotel.'),
    (26, 'Prices are set by each property and shown in its currency,',
        'Prices are set by each hotel and shown in the hotel''s currency,'),
    (27, 'Each property sets its own cancellation terms;',
        'Each hotel sets its own cancellation terms;'),
    (28, 'Only guests who stayed can review a property.',
        'Only guests who stayed can review a hotel.'),
    (29, 'Terms for booking stays through Roomsville.',
        'Terms for booking hotels through Roomsville.'),
    (30, 'Property news',
        'Hotel news'),
    (31, 'New properties, new rooms and what changed this season.',
        'New hotels, new rooms and what changed this season.'),
    (32, 'next to each other, from any property.',
        'next to each other, from any hotel.'),
    (90, 'Can I pay at the property?',
        'Can I pay at the hotel?'),
    (91, 'With Pay at the property nothing',
        'With Pay at the hotel nothing')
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
