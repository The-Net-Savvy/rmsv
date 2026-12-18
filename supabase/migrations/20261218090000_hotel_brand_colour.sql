-- Hotel brand colour (Stage 18): owners and managers pick their hotel site's main colour on the Website card.
-- Two optional keys in hotel_site_content: brand_color (light mode) and brand_color_dark (dark mode; when it is
-- missing the site uses brand_color in dark mode too if it reads well there, else Roomsville's own dark colour).
-- Readable or refused: white button text needs 3:1 on either colour, and the dark one 3:1 on the dark card colour.
-- Mirrored by hotelColourProblem() in src/lib/site-content-api.ts and the server's PUT /admin/hotels/:id/site-content.

create or replace function app.site_content_ok(p_hotel uuid, p_content jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
declare
  k text;
  v jsonb;
  photo text := '^(https://[^\s<>"]+|' || p_hotel::text || '/site/[0-9a-f-]{36}\.(png|jpe?g|webp|avif))$';
  texts text[] := array['hero_eyebrow', 'hero_subtitle', 'how_title', 'how_text', 'story_line1', 'story_line2', 'story_line3',
    'story_aside', 'story_text', 'about_title', 'about_lead', 'about_story', 'about_rooms_title', 'about_rooms_text',
    'about_facilities_text', 'support_label'];
  photos text[] := array['hero_images', 'story_images', 'about_image', 'about_rooms_image', 'about_facilities_image', 'location_image'];
  c text;
begin
  if jsonb_typeof(p_content) <> 'object' then return false; end if;
  for k, v in select * from jsonb_each(p_content) loop
    if k = any(texts) then
      if jsonb_typeof(v) <> 'string' or length(v #>> '{}') > 4000 then return false; end if;
    elsif k in ('brand_color', 'brand_color_dark') then
      -- #rrggbb (lower case). White button text must be readable on it (3:1) in both modes; the dark-mode colour
      -- must also stand out on the default dark card colour (#141a26) for links and highlights.
      if jsonb_typeof(v) <> 'string' then return false; end if;
      c := v #>> '{}';
      if c !~ '^#[0-9a-f]{6}$' or app.contrast_ratio('#ffffff', c) < 3 then return false; end if;
      if k = 'brand_color_dark' and app.contrast_ratio(c, '#141a26') < 3 then return false; end if;
    elsif k = any(photos) then
      if jsonb_typeof(v) = 'string' then
        if (v #>> '{}') !~ photo or length(v #>> '{}') > 500 then return false; end if;
      elsif jsonb_typeof(v) = 'array' then
        if jsonb_array_length(v) > 3 then return false; end if;
        if exists (select 1 from jsonb_array_elements(v) e
                   where jsonb_typeof(e) <> 'string' or (e #>> '{}') !~ photo or length(e #>> '{}') > 500) then return false; end if;
      else
        return false;
      end if;
    else
      return false;
    end if;
  end loop;
  return true;
end;
$$;
