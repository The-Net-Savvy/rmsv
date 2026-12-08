-- Stage 15: brand and content CMS.
--
--   • site_settings: one row with the site name, the four brand colours per mode (contrast checked here),
--     logos for light and dark mode, the promo banner and the footer.
--   • cms_pages: About, Contact, Help, Privacy, Terms (and any new page) built from a hero and blocks,
--     plus "app" pages that only hold the title and intro of a page the app draws (My profile…).
--   • blog_categories, blog_posts: the blog; the public reads published posts only.
--   • contact_enquiries: the Contact form; written only through submit_enquiry (rate-limited),
--     read by the main admin (and hotel admins for enquiries about their hotels).
--   • brand-assets bucket: logos, page and blog images (main admin uploads, public read).
-- Only the main admin edits brand and content. Rich text is sanitised in the browser on save and on render;
-- Postgres refuses the obvious script carriers as a second line.

-- ===========================================================================
-- Shared checks
-- ===========================================================================

-- Relative luminance of a #rrggbb colour (WCAG 2).
create function app.hex_luminance(p_hex text) returns numeric
language plpgsql immutable set search_path = '' as $$
declare
  c numeric[] := array[
    ('x' || lpad(substr(p_hex, 2, 2), 8, '0'))::bit(32)::int / 255.0,
    ('x' || lpad(substr(p_hex, 4, 2), 8, '0'))::bit(32)::int / 255.0,
    ('x' || lpad(substr(p_hex, 6, 2), 8, '0'))::bit(32)::int / 255.0];
  l numeric[] := '{}';
  v numeric;
begin
  foreach v in array c loop
    l := l || case when v <= 0.03928 then v / 12.92 else power((v + 0.055) / 1.055, 2.4) end;
  end loop;
  return 0.2126 * l[1] + 0.7152 * l[2] + 0.0722 * l[3];
end;
$$;

-- WCAG contrast ratio between two #rrggbb colours (1–21).
create function app.contrast_ratio(a text, b text) returns numeric
language sql immutable set search_path = '' as $$
  select (greatest(app.hex_luminance(a), app.hex_luminance(b)) + 0.05)
       / (least(app.hex_luminance(a), app.hex_luminance(b)) + 0.05)
$$;

-- A link the CMS may store: an app path, https, mailto or tel. Never javascript:, data: or //host.
create function app.cms_href_ok(p_href text) returns boolean
language sql immutable set search_path = '' as $$
  select p_href is not null and length(p_href) <= 500 and (
    p_href ~ '^/([A-Za-z0-9_~.%-]+(/[A-Za-z0-9_~.%-]*)*)?([?#][A-Za-z0-9/_?=&.%#~-]*)?$'
    or p_href ~ '^https://[A-Za-z0-9.-]+(:[0-9]+)?(/[^\s<>"''`]*)?$'
    or p_href ~ '^mailto:[^\s<>"''`/]+@[^\s<>"''`/]+$'
    or p_href ~ '^tel:\+?[0-9 ()-]{3,30}$')
$$;

-- Rich text that still carries a script after the browser's sanitiser is refused.
create function app.cms_html_ok(p_html text) returns boolean
language sql immutable set search_path = '' as $$
  select p_html is null or p_html !~* '<\s*/?\s*(script|style|iframe|object|embed|svg|math|form|input|textarea|link|meta|base)\y|javascript:|vbscript:|data:text|\son[a-z]+\s*='
$$;

-- An object in the brand-assets bucket: logos/, pages/ or blog/ + uuid + image extension.
create function app.brand_asset_ok(p_path text) returns boolean
language sql immutable set search_path = '' as $$
  select p_path ~ '^(logos|pages|blog)/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(png|jpg|webp|avif)$'
$$;

-- An image reference in a block or hero: a brand-assets path or an https URL.
create function app.cms_image_ok(p_src jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select p_src is null or p_src = 'null'::jsonb
    or (jsonb_typeof(p_src) = 'string' and (app.brand_asset_ok(p_src #>> '{}') or ((p_src #>> '{}') ~ '^https://[^\s<>"''`]{3,}$' and length(p_src #>> '{}') <= 2000)))
$$;

-- Text field of a JSON object: absent/null, or a string no longer than p_max.
create function app.cms_text_ok(p_obj jsonb, p_key text, p_max int) returns boolean
language sql immutable set search_path = '' as $$
  select not (p_obj ? p_key) or p_obj -> p_key = 'null'::jsonb
    or (jsonb_typeof(p_obj -> p_key) = 'string' and length(p_obj ->> p_key) <= p_max)
$$;

revoke all on function app.hex_luminance(text) from public;
revoke all on function app.contrast_ratio(text, text) from public;
revoke all on function app.cms_href_ok(text) from public;
revoke all on function app.cms_html_ok(text) from public;
revoke all on function app.brand_asset_ok(text) from public;
revoke all on function app.cms_image_ok(jsonb) from public;
revoke all on function app.cms_text_ok(jsonb, text, int) from public;
grant execute on function app.hex_luminance(text), app.contrast_ratio(text, text), app.cms_href_ok(text), app.cms_html_ok(text),
  app.brand_asset_ok(text), app.cms_image_ok(jsonb), app.cms_text_ok(jsonb, text, int) to anon, authenticated, service_role;

-- ===========================================================================
-- Site settings (one row)
-- ===========================================================================

create table public.site_settings (
  id boolean primary key default true check (id),
  site_name text not null default 'Roomsville' check (length(btrim(site_name)) between 1 and 40),
  tagline text not null default '' check (length(tagline) <= 160),
  -- {"light": {primary, bg, surface, text}, "dark": {…}}: always all eight colours
  brand jsonb not null,
  logo_light_path text check (logo_light_path is null or app.brand_asset_ok(logo_light_path)),
  logo_dark_path text check (logo_dark_path is null or app.brand_asset_ok(logo_dark_path)),
  -- {"enabled", "message", "link_label", "link_href", "version"}; version moves on when the message changes,
  -- so a guest who dismissed the old one sees the new one
  promo jsonb not null,
  -- {"about", "columns": [{"title", "links": [{"label", "href"}]}], "bottom_text", "bottom_links": [{"label", "href"}]}
  footer jsonb not null,
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null
);

-- Brand, promo and footer rules, with messages that say what is wrong (SQLSTATE RVW01/RVW02).
create function app.check_site_settings() returns trigger
language plpgsql set search_path = '' as $$
declare
  m text; k text; v text; col jsonb; lnk jsonb; r numeric; i int := 0;
  rules constant text[][] := array[
    ['text', 'bg', '4.5', 'text on the background'],
    ['text', 'surface', '4.5', 'text on cards (surface)'],
    ['#ffffff', 'primary', '3', 'white button text on the primary colour'],
    ['primary', 'surface', '3', 'the primary colour on cards (surface)']];
  rule text[];
begin
  -- brand: both modes, exactly the four keys, #rrggbb, readable
  if jsonb_typeof(new.brand) <> 'object' or (select count(*) from jsonb_object_keys(new.brand)) <> 2
     or not (new.brand ? 'light' and new.brand ? 'dark') then
    raise exception 'Brand colours need a light and a dark set' using errcode = 'RVW01';
  end if;
  foreach m in array array['light', 'dark'] loop
    if jsonb_typeof(new.brand -> m) <> 'object' or (select count(*) from jsonb_object_keys(new.brand -> m)) <> 4 then
      raise exception '% mode needs exactly primary, bg, surface and text', initcap(m) using errcode = 'RVW01';
    end if;
    foreach k in array array['primary', 'bg', 'surface', 'text'] loop
      v := new.brand -> m ->> k;
      if v is null or v !~ '^#[0-9a-f]{6}$' then
        raise exception '% mode: "%" must be a colour like #1e293b (lower case)', initcap(m), k using errcode = 'RVW01';
      end if;
    end loop;
    foreach rule slice 1 in array rules loop
      r := app.contrast_ratio(
        case when rule[1] like '#%' then rule[1] else new.brand -> m ->> rule[1] end,
        new.brand -> m ->> rule[2]);
      if r < rule[3]::numeric then
        raise exception '% mode: % is %:1, needs at least %:1', initcap(m), rule[4], round(r, 2), rule[3]
          using errcode = 'RVW01';
      end if;
    end loop;
  end loop;

  -- promo banner
  if jsonb_typeof(new.promo) <> 'object' or exists (select 1 from jsonb_object_keys(new.promo) x
       where x not in ('enabled', 'message', 'link_label', 'link_href', 'version'))
     or jsonb_typeof(new.promo -> 'enabled') <> 'boolean'
     or not app.cms_text_ok(new.promo, 'message', 160) or not app.cms_text_ok(new.promo, 'link_label', 30) then
    raise exception 'Promo banner: enabled (true/false), message (up to 160 characters) and an optional link' using errcode = 'RVW02';
  end if;
  if (new.promo ->> 'enabled')::boolean and btrim(coalesce(new.promo ->> 'message', '')) = '' then
    raise exception 'Promo banner: write a message or switch the banner off' using errcode = 'RVW02';
  end if;
  if coalesce(new.promo ->> 'link_href', '') <> '' and not app.cms_href_ok(new.promo ->> 'link_href') then
    raise exception 'Promo banner: the link must be a page path like /hotels, or an https:// address' using errcode = 'RVW02';
  end if;
  if (coalesce(new.promo ->> 'link_href', '') = '') <> (btrim(coalesce(new.promo ->> 'link_label', '')) = '') then
    raise exception 'Promo banner: a link needs both a label and an address' using errcode = 'RVW02';
  end if;
  if tg_op = 'INSERT' then
    new.promo := new.promo || jsonb_build_object('version', coalesce((new.promo ->> 'version')::int, 1));
  elsif new.promo ->> 'message' is distinct from old.promo ->> 'message'
     or new.promo ->> 'link_href' is distinct from old.promo ->> 'link_href'
     or (new.promo ->> 'enabled' = 'true' and old.promo ->> 'enabled' = 'false') then
    new.promo := new.promo || jsonb_build_object('version', coalesce((old.promo ->> 'version')::int, 1) + 1);
  else
    new.promo := new.promo || jsonb_build_object('version', coalesce((old.promo ->> 'version')::int, 1));
  end if;

  -- footer
  if jsonb_typeof(new.footer) <> 'object' or exists (select 1 from jsonb_object_keys(new.footer) x
       where x not in ('about', 'columns', 'bottom_text', 'bottom_links'))
     or not app.cms_text_ok(new.footer, 'about', 300) or not app.cms_text_ok(new.footer, 'bottom_text', 160)
     or jsonb_typeof(coalesce(new.footer -> 'columns', '[]')) <> 'array'
     or jsonb_typeof(coalesce(new.footer -> 'bottom_links', '[]')) <> 'array' then
    raise exception 'Footer: about text (300), columns, bottom text (160) and bottom links' using errcode = 'RVW02';
  end if;
  if jsonb_array_length(coalesce(new.footer -> 'columns', '[]')) > 4 then
    raise exception 'Footer: at most 4 columns' using errcode = 'RVW02';
  end if;
  if jsonb_array_length(coalesce(new.footer -> 'bottom_links', '[]')) > 6 then
    raise exception 'Footer: at most 6 links in the bottom bar' using errcode = 'RVW02';
  end if;
  for col in select value from jsonb_array_elements(coalesce(new.footer -> 'columns', '[]')) loop
    i := i + 1;
    if jsonb_typeof(col) <> 'object' or btrim(coalesce(col ->> 'title', '')) = '' or length(col ->> 'title') > 40
       or jsonb_typeof(coalesce(col -> 'links', '[]')) <> 'array' or jsonb_array_length(coalesce(col -> 'links', '[]')) > 8 then
      raise exception 'Footer column %: a title (up to 40 characters) and at most 8 links', i using errcode = 'RVW02';
    end if;
  end loop;
  for lnk in
    select l.value from jsonb_array_elements(coalesce(new.footer -> 'columns', '[]')) c,
      jsonb_array_elements(coalesce(c.value -> 'links', '[]')) l
    union all select value from jsonb_array_elements(coalesce(new.footer -> 'bottom_links', '[]'))
  loop
    if jsonb_typeof(lnk) <> 'object' or btrim(coalesce(lnk ->> 'label', '')) = '' or length(lnk ->> 'label') > 40 then
      raise exception 'Footer: every link needs a label (up to 40 characters)' using errcode = 'RVW02';
    end if;
    if not app.cms_href_ok(lnk ->> 'href') then
      raise exception 'Footer link "%": use a page path like /about, or an https://, mailto: or tel: address', lnk ->> 'label'
        using errcode = 'RVW02';
    end if;
  end loop;
  return new;
end;
$$;
revoke all on function app.check_site_settings() from public;

create trigger check_site_settings before insert or update on public.site_settings
  for each row execute function app.check_site_settings();
create trigger set_updated_at before update on public.site_settings
  for each row execute function app.set_updated_at();
create trigger stamp_audit before insert or update on public.site_settings
  for each row execute function app.stamp_audit();

alter table public.site_settings enable row level security;
create policy "everyone reads the site settings" on public.site_settings
  for select to anon, authenticated using (true);
create policy "the main admin edits the site settings" on public.site_settings
  for update to authenticated using (app.is_main_admin()) with check (app.is_main_admin());
revoke all on public.site_settings from anon, authenticated;
grant select on public.site_settings to anon, authenticated;
grant update (site_name, tagline, brand, logo_light_path, logo_dark_path, promo, footer) on public.site_settings to authenticated;
grant all on public.site_settings to service_role;

insert into public.site_settings (id, site_name, tagline, brand, promo, footer) values (true, 'Roomsville',
  'Hand-picked hotels across Europe, Africa and the Indian Ocean.',
  '{"light": {"primary": "#3b82f6", "bg": "#eceef2", "surface": "#ffffff", "text": "#1e293b"},
    "dark": {"primary": "#4f8ff7", "bg": "#0b0f17", "surface": "#141a26", "text": "#e1e6ee"}}',
  '{"enabled": true, "message": "New: compare rooms side by side and save hotels to your wishlist.",
    "link_label": "Start browsing", "link_href": "/hotels", "version": 1}',
  '{"about": "Hand-picked hotels across Europe, Africa and the Indian Ocean.",
    "columns": [
      {"title": "Explore", "links": [{"label": "All hotels", "href": "/hotels"}, {"label": "Compare rooms", "href": "/compare"},
        {"label": "Your wishlist", "href": "/wishlist"}, {"label": "Find a booking", "href": "/booking"}, {"label": "Travel blog", "href": "/blog"}]},
      {"title": "Company", "links": [{"label": "About us", "href": "/about"}, {"label": "Help centre", "href": "/help"},
        {"label": "Contact", "href": "/contact"}]},
      {"title": "Your account", "links": [{"label": "Sign in", "href": "/login"}, {"label": "Create an account", "href": "/register"},
        {"label": "Profile", "href": "/account"}]}],
    "bottom_text": "Roomsville. All rights reserved.",
    "bottom_links": [{"label": "Privacy", "href": "/privacy"}, {"label": "Terms", "href": "/terms"}, {"label": "Staff sign-in", "href": "/admin/login"}]}')
on conflict (id) do nothing;

-- ===========================================================================
-- Pages
-- ===========================================================================

create table public.cms_pages (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 60),
  -- page: drawn entirely from hero + blocks; app: only the title and intro of a page the app draws
  kind text not null default 'page' check (kind in ('page', 'app')),
  -- built-in pages: their slug and kind are fixed and they can't be deleted
  is_system boolean not null default false,
  title text not null check (length(btrim(title)) between 1 and 120),
  subtitle text not null default '' check (length(subtitle) <= 300),
  -- {"eyebrow", "image"} (image: a brand-assets path or an https URL)
  hero jsonb not null default '{}',
  blocks jsonb not null default '[]',
  seo_description text not null default '' check (length(seo_description) <= 300),
  is_published boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null
);

-- Page blocks. Each is {"type": …, …}; every field is checked so the public renderer can trust the shape.
create function app.check_cms_page() returns trigger
language plpgsql set search_path = '' as $$
declare
  b jsonb; it jsonb; n int := 0; t text;
  icons constant text[] := array['sparkles', 'shield', 'heart', 'map', 'clock', 'star', 'users', 'bed', 'card', 'mail',
    'phone', 'globe', 'leaf', 'sun', 'coffee', 'help'];
begin
  if tg_op = 'UPDATE' and old.is_system and (new.slug <> old.slug or new.kind <> old.kind or not new.is_system) then
    raise exception 'Built-in pages keep their address and type' using errcode = 'RVW04';
  end if;
  if tg_op = 'INSERT' and new.is_system and (select auth.uid()) is not null and not app.is_main_admin() then
    raise exception 'Only built-in content can be marked built-in' using errcode = 'RVW04';
  end if;

  if jsonb_typeof(new.hero) <> 'object' or exists (select 1 from jsonb_object_keys(new.hero) x where x not in ('eyebrow', 'image'))
     or not app.cms_text_ok(new.hero, 'eyebrow', 40) or not app.cms_image_ok(new.hero -> 'image') then
    raise exception 'Page hero: an eyebrow (up to 40 characters) and an image (uploaded, or an https:// address)' using errcode = 'RVW03';
  end if;
  if jsonb_typeof(new.blocks) <> 'array' then
    raise exception 'Page blocks must be a list' using errcode = 'RVW03';
  end if;
  if new.kind = 'app' and jsonb_array_length(new.blocks) > 0 then
    raise exception 'App pages hold only a title and intro: the app draws the rest' using errcode = 'RVW03';
  end if;
  if jsonb_array_length(new.blocks) > 30 then
    raise exception 'A page can have at most 30 blocks' using errcode = 'RVW03';
  end if;

  for b in select value from jsonb_array_elements(new.blocks) loop
    n := n + 1;
    t := b ->> 'type';
    if jsonb_typeof(b) <> 'object' or t is null then
      raise exception 'Block %: every block needs a type', n using errcode = 'RVW03';
    end if;
    case t
    when 'rich_text' then
      if exists (select 1 from jsonb_object_keys(b) x where x not in ('type', 'html'))
         or jsonb_typeof(b -> 'html') <> 'string' or length(b ->> 'html') > 20000 then
        raise exception 'Block % (text): up to 20,000 characters of text', n using errcode = 'RVW03';
      end if;
      if not app.cms_html_ok(b ->> 'html') then
        raise exception 'Block % (text) contains HTML that is not allowed (scripts, frames, styles or event handlers)', n
          using errcode = 'RVW03';
      end if;
    when 'features' then
      if exists (select 1 from jsonb_object_keys(b) x where x not in ('type', 'title', 'items'))
         or not app.cms_text_ok(b, 'title', 120) or jsonb_typeof(b -> 'items') <> 'array'
         or jsonb_array_length(b -> 'items') not between 1 and 12 then
        raise exception 'Block % (features): an optional title and 1 to 12 items', n using errcode = 'RVW03';
      end if;
      for it in select value from jsonb_array_elements(b -> 'items') loop
        if jsonb_typeof(it) <> 'object' or exists (select 1 from jsonb_object_keys(it) x where x not in ('icon', 'title', 'text'))
           or btrim(coalesce(it ->> 'title', '')) = '' or not app.cms_text_ok(it, 'title', 80) or not app.cms_text_ok(it, 'text', 300)
           or not (coalesce(it ->> 'icon', 'sparkles') = any (icons)) then
          raise exception 'Block % (features): each item needs a title (80), optional text (300) and a known icon', n
            using errcode = 'RVW03';
        end if;
      end loop;
    when 'faq' then
      if exists (select 1 from jsonb_object_keys(b) x where x not in ('type', 'title', 'items'))
         or not app.cms_text_ok(b, 'title', 120) or jsonb_typeof(b -> 'items') <> 'array'
         or jsonb_array_length(b -> 'items') not between 1 and 30 then
        raise exception 'Block % (questions): an optional title and 1 to 30 questions', n using errcode = 'RVW03';
      end if;
      for it in select value from jsonb_array_elements(b -> 'items') loop
        if jsonb_typeof(it) <> 'object' or exists (select 1 from jsonb_object_keys(it) x where x not in ('question', 'answer'))
           or btrim(coalesce(it ->> 'question', '')) = '' or btrim(coalesce(it ->> 'answer', '')) = ''
           or not app.cms_text_ok(it, 'question', 200) or not app.cms_text_ok(it, 'answer', 2000) then
          raise exception 'Block % (questions): each needs a question (200) and an answer (2,000)', n using errcode = 'RVW03';
        end if;
      end loop;
    when 'cta' then
      if exists (select 1 from jsonb_object_keys(b) x where x not in ('type', 'title', 'text', 'label', 'href'))
         or btrim(coalesce(b ->> 'title', '')) = '' or not app.cms_text_ok(b, 'title', 120) or not app.cms_text_ok(b, 'text', 300)
         or btrim(coalesce(b ->> 'label', '')) = '' or not app.cms_text_ok(b, 'label', 30) then
        raise exception 'Block % (call to action): a title (120), optional text (300) and a button label (30)', n
          using errcode = 'RVW03';
      end if;
      if not app.cms_href_ok(b ->> 'href') then
        raise exception 'Block % (call to action): the button needs a page path like /hotels, or an https:// address', n
          using errcode = 'RVW03';
      end if;
    when 'image' then
      if exists (select 1 from jsonb_object_keys(b) x where x not in ('type', 'image', 'alt', 'caption'))
         or b -> 'image' is null or b -> 'image' = 'null'::jsonb or not app.cms_image_ok(b -> 'image')
         or not app.cms_text_ok(b, 'alt', 200) or not app.cms_text_ok(b, 'caption', 200) then
        raise exception 'Block % (image): an image (uploaded, or an https:// address), alt text and a caption (200 each)', n
          using errcode = 'RVW03';
      end if;
    when 'contact_form' then
      if exists (select 1 from jsonb_object_keys(b) x where x not in ('type', 'title', 'text'))
         or not app.cms_text_ok(b, 'title', 120) or not app.cms_text_ok(b, 'text', 300) then
        raise exception 'Block % (contact form): an optional title (120) and text (300)', n using errcode = 'RVW03';
      end if;
    else
      raise exception 'Block %: "%" is not a block type (text, features, questions, call to action, image, contact form)', n, t
        using errcode = 'RVW03';
    end case;
  end loop;
  return new;
end;
$$;

create function app.keep_system_pages() returns trigger
language plpgsql set search_path = '' as $$
begin
  if old.is_system then
    raise exception '"%" is a built-in page: unpublish it instead of deleting it', old.title using errcode = 'RVW04';
  end if;
  return old;
end;
$$;
revoke all on function app.check_cms_page() from public;
revoke all on function app.keep_system_pages() from public;

create trigger check_cms_page before insert or update on public.cms_pages
  for each row execute function app.check_cms_page();
create trigger keep_system_pages before delete on public.cms_pages
  for each row execute function app.keep_system_pages();
create trigger set_updated_at before update on public.cms_pages
  for each row execute function app.set_updated_at();
create trigger stamp_audit before insert or update on public.cms_pages
  for each row execute function app.stamp_audit();

alter table public.cms_pages enable row level security;
create policy "everyone reads published pages; the main admin reads all" on public.cms_pages
  for select to anon, authenticated using (is_published or app.is_main_admin());
create policy "the main admin adds pages" on public.cms_pages
  for insert to authenticated with check (app.is_main_admin());
create policy "the main admin edits pages" on public.cms_pages
  for update to authenticated using (app.is_main_admin()) with check (app.is_main_admin());
create policy "the main admin deletes pages" on public.cms_pages
  for delete to authenticated using (app.is_main_admin());
revoke all on public.cms_pages from anon, authenticated;
grant select on public.cms_pages to anon, authenticated;
grant insert (slug, kind, title, subtitle, hero, blocks, seo_description, is_published) on public.cms_pages to authenticated;
grant update (slug, kind, title, subtitle, hero, blocks, seo_description, is_published) on public.cms_pages to authenticated;
grant delete on public.cms_pages to authenticated;
grant all on public.cms_pages to service_role;

-- Built-in pages. Their text is the same as the app's fallback (src/lib/site-defaults.ts).
insert into public.cms_pages (slug, kind, is_system, title, subtitle, hero, blocks, seo_description) values
('about', 'page', true, 'Hotels we would stay in ourselves',
  'Roomsville is a small collection of independent hotels, chosen one by one and booked directly.',
  '{"eyebrow": "About us"}',
  '[{"type": "rich_text", "html": "<p>We started Roomsville to make booking a good hotel as easy as finding one. Every hotel on the site is independent, and every one of them is a place we would send a friend.</p><p>Prices come straight from the hotel, you see the full price before you book, and your booking goes to the hotel itself.</p>"},
    {"type": "features", "title": "What you can count on", "items": [
      {"icon": "shield", "title": "The full price up front", "text": "Room, child fees, extras and taxes are shown before you book. Nothing is added later."},
      {"icon": "heart", "title": "Chosen by people", "text": "Each hotel is picked and checked by our team, not by an algorithm."},
      {"icon": "clock", "title": "Your room is held while you book", "text": "Reserve holds the room for you while you fill in your details."}]},
    {"type": "cta", "title": "Find your next stay", "text": "Browse every hotel, compare rooms and save favourites for later.", "label": "Browse hotels", "href": "/hotels"}]',
  'About Roomsville: independent hotels, chosen one by one, with the full price shown before you book.'),
('contact', 'page', true, 'Get in touch',
  'Questions about a booking, a hotel or working with us? Send a message and we will reply by email.',
  '{"eyebrow": "Contact"}',
  '[{"type": "contact_form", "title": "Send us a message", "text": "We usually reply within one working day. For a booking, add its reference so we can find it quickly."},
    {"type": "faq", "title": "Before you write", "items": [
      {"question": "How do I change or cancel my booking?", "answer": "Open your booking with its reference and email under Find a booking. You can cancel there; the refund follows the hotel''s cancellation terms."},
      {"question": "Can I pay at the hotel?", "answer": "Yes, at every hotel that offers it. The booking page shows which payment options the hotel accepts."}]}]',
  'Contact Roomsville about a booking, a hotel or a partnership.'),
('help', 'page', true, 'Help centre',
  'Answers to the questions guests ask us most.',
  '{"eyebrow": "Help"}',
  '[{"type": "faq", "title": "Booking", "items": [
      {"question": "How long is a room held for me?", "answer": "When you press Reserve the room is held for a few minutes (the booking page shows a countdown). Nobody else can book it in that time."},
      {"question": "Do I need an account to book?", "answer": "No. You can book as a guest with your name, phone and email. With an account your bookings, receipts and saved hotels stay in one place."},
      {"question": "Where is my confirmation?", "answer": "It is shown straight after booking and sent to your email. You can open it again any time under Find a booking."}]},
    {"type": "faq", "title": "Payments and refunds", "items": [
      {"question": "When am I charged?", "answer": "With Pay now you pay by card when you book. With Pay at the hotel nothing is charged now; you pay the hotel during your stay."},
      {"question": "How do refunds work?", "answer": "If you cancel within the hotel''s free cancellation period, an online payment is refunded in full to the same card. Later cancellations follow the hotel''s terms."}]},
    {"type": "cta", "title": "Still need help?", "text": "Our team reads every message.", "label": "Contact us", "href": "/contact"}]',
  'Roomsville help: holds, bookings, payments and refunds.'),
('privacy', 'page', true, 'Privacy policy',
  'What we collect, why, and the choices you have.',
  '{"eyebrow": "Legal"}',
  '[{"type": "rich_text", "html": "<h2>What we collect</h2><p>When you book we keep your name, email, phone and the details of your stay, and share them with the hotel you booked. With an account we also keep your profile, saved hotels and settings.</p><h2>Payments</h2><p>Card payments are handled by our payment provider. We never see or store your full card number.</p><h2>Your choices</h2><p>You can update your profile, turn off offers and news, and delete your account at any time from your account settings. Bookings stay with the hotel as their records require.</p><h2>Contact</h2><p>Questions about your data? Write to us through the contact page.</p>"}]',
  'How Roomsville handles your personal data.'),
('terms', 'page', true, 'Terms of use',
  'The rules for booking through Roomsville.',
  '{"eyebrow": "Legal"}',
  '[{"type": "rich_text", "html": "<h2>Bookings</h2><p>Your booking is a contract with the hotel. Roomsville passes it on and keeps a copy so you can manage it.</p><h2>Prices</h2><p>Prices are set by each hotel and shown in the hotel''s currency, with taxes and fees, before you book.</p><h2>Cancellations</h2><p>Each hotel sets its own cancellation terms; they are shown before you book and on your confirmation.</p><h2>Reviews</h2><p>Only guests who stayed can review a hotel. Reviews are checked before they are published.</p>"}]',
  'Terms for booking hotels through Roomsville.'),
('account-profile', 'app', true, 'Profile', 'Used to fill in bookings, receipts and confirmations.', '{}', '[]', ''),
('account-bookings', 'app', true, 'My bookings', 'Stays booked while signed in to this account.', '{}', '[]', ''),
('account-transactions', 'app', true, 'Transactions', 'Online payments and refunds for your bookings. Pay-at-the-hotel stays are settled with the hotel.', '{}', '[]', ''),
('account-payment-methods', 'app', true, 'Payment methods', 'Cards you''ve paid with online. Pick the one you''d like to use by default.', '{}', '[]', ''),
('account-notifications', 'app', true, 'Notifications', 'Updates about your bookings, payments and reviews, newest first.', '{}', '[]', ''),
('account-settings', 'app', true, 'Settings', 'Saved on your account, so they apply wherever you sign in.', '{}', '[]', ''),
('account-delete', 'app', true, 'Delete profile', 'Permanently close your Roomsville account.', '{}', '[]', ''),
('wishlist', 'app', true, 'Your wishlist', 'Hotels you saved for later.', '{}', '[]', ''),
('compare', 'app', true, 'Compare rooms', 'Up to four rooms side by side.', '{}', '[]', ''),
('find-booking', 'app', true, 'Find your booking', 'Enter the reference from your confirmation and the email you booked with.', '{}', '[]', ''),
('blog', 'app', true, 'Travel notes', 'Guides, hotel news and ideas for your next stay.', '{}', '[]', '')
on conflict (slug) do nothing;

-- ===========================================================================
-- Blog
-- ===========================================================================

create table public.blog_categories (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 60),
  name text not null check (length(btrim(name)) between 1 and 60),
  description text not null default '' check (length(description) <= 300),
  sort_order int not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index blog_categories_name_key on public.blog_categories (lower(name));
create trigger set_updated_at before update on public.blog_categories
  for each row execute function app.set_updated_at();

create table public.blog_posts (
  id uuid primary key default gen_random_uuid(),
  slug text not null unique check (slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and length(slug) <= 80),
  title text not null check (length(btrim(title)) between 1 and 160),
  excerpt text not null default '' check (length(excerpt) <= 300),
  body_html text not null default '' check (length(body_html) <= 50000 and app.cms_html_ok(body_html)),
  -- a brand-assets path or an https URL
  cover_image text check (cover_image is null or app.cms_image_ok(to_jsonb(cover_image))),
  cover_alt text not null default '' check (length(cover_alt) <= 200),
  category_id uuid references public.blog_categories (id) on delete set null,
  status text not null default 'draft' check (status in ('draft', 'published')),
  published_at timestamptz,
  author_name text not null default '' check (length(author_name) <= 80),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  created_by uuid references auth.users (id) on delete set null,
  updated_by uuid references auth.users (id) on delete set null,
  check (status = 'draft' or published_at is not null)
);
create index blog_posts_published_idx on public.blog_posts (published_at desc) where status = 'published';
create index blog_posts_category_idx on public.blog_posts (category_id);

-- Publishing without a date publishes now; a draft keeps its date for when it goes out again.
create function app.blog_publish_date() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status = 'published' and new.published_at is null then new.published_at := now(); end if;
  return new;
end;
$$;
revoke all on function app.blog_publish_date() from public;
create trigger blog_publish_date before insert or update on public.blog_posts
  for each row execute function app.blog_publish_date();
create trigger set_updated_at before update on public.blog_posts
  for each row execute function app.set_updated_at();
create trigger stamp_audit before insert or update on public.blog_posts
  for each row execute function app.stamp_audit();

alter table public.blog_categories enable row level security;
create policy "everyone reads blog categories" on public.blog_categories
  for select to anon, authenticated using (true);
create policy "the main admin manages blog categories" on public.blog_categories
  for all to authenticated using (app.is_main_admin()) with check (app.is_main_admin());
revoke all on public.blog_categories from anon, authenticated;
grant select on public.blog_categories to anon, authenticated;
grant insert (slug, name, description, sort_order), update (slug, name, description, sort_order), delete
  on public.blog_categories to authenticated;
grant all on public.blog_categories to service_role;

alter table public.blog_posts enable row level security;
-- A post scheduled for later stays hidden until its date.
create policy "everyone reads published posts; the main admin reads all" on public.blog_posts
  for select to anon, authenticated using ((status = 'published' and published_at <= now()) or app.is_main_admin());
create policy "the main admin writes posts" on public.blog_posts
  for insert to authenticated with check (app.is_main_admin());
create policy "the main admin edits posts" on public.blog_posts
  for update to authenticated using (app.is_main_admin()) with check (app.is_main_admin());
create policy "the main admin deletes posts" on public.blog_posts
  for delete to authenticated using (app.is_main_admin());
revoke all on public.blog_posts from anon, authenticated;
grant select on public.blog_posts to anon, authenticated;
grant insert (slug, title, excerpt, body_html, cover_image, cover_alt, category_id, status, published_at, author_name),
  update (slug, title, excerpt, body_html, cover_image, cover_alt, category_id, status, published_at, author_name), delete
  on public.blog_posts to authenticated;
grant all on public.blog_posts to service_role;

insert into public.blog_categories (slug, name, description, sort_order) values
  ('travel-guides', 'Travel guides', 'Where to go, when, and what to do once you are there.', 1),
  ('hotel-news', 'Hotel news', 'New hotels, new rooms and what changed this season.', 2)
on conflict (slug) do nothing;

insert into public.blog_posts (slug, title, excerpt, body_html, cover_image, cover_alt, category_id, status, published_at, author_name)
select v.slug, v.title, v.excerpt, v.body, v.cover, v.alt, (select id from public.blog_categories where slug = v.cat),
  'published', v.at::timestamptz, 'The Roomsville team'
from (values
  ('three-days-in-valletta', 'Three days in Valletta', 'A small capital with a big harbour: how to spend a long weekend in Malta''s walled city.',
   '<p>Valletta is small enough to cross on foot in fifteen minutes, and full enough to fill a long weekend.</p><h2>Day one: the harbour</h2><p>Start at the Upper Barrakka Gardens for the view over the Grand Harbour, then take the ferry across to the Three Cities.</p><h2>Day two: the old streets</h2><p>Walk Republic Street early, before the day trippers arrive, and stop for pastizzi wherever there is a queue.</p><h2>Day three: the coast</h2><p>Take the bus north for a swim, and be back for sunset on the bastions.</p>',
   'https://images.unsplash.com/photo-1563993297290-609c9406efcd?auto=format&fit=crop&w=1600&q=80', 'Valletta''s harbour at sunset', 'travel-guides', '2026-11-20 09:00:00+00'),
  ('when-to-visit-zanzibar', 'When to visit Zanzibar', 'Dry seasons, long rains and the months when the island is at its best.',
   '<p>Zanzibar is warm all year, but the rains decide when it is at its best.</p><h2>June to October</h2><p>The long dry season: cooler evenings, calm seas and the busiest beaches.</p><h2>December to February</h2><p>Hot and mostly dry. A good time for diving, with clear water on the east coast.</p><h2>The rains</h2><p>March to May brings the long rains; many places close or offer their best prices.</p>',
   'https://images.unsplash.com/photo-1586861635167-e5223aadc9fe?auto=format&fit=crop&w=1600&q=80', 'A beach in Zanzibar', 'travel-guides', '2026-11-28 09:00:00+00'),
  ('compare-rooms-side-by-side', 'Compare rooms side by side', 'Our new compare view puts up to four rooms next to each other, from any hotel.',
   '<p>Choosing between two rooms used to mean switching tabs. Now you can add up to four rooms to Compare and see them side by side: size, beds, who fits, amenities and the price for your dates.</p><p>Your list is kept in this browser, so it is still there when you come back.</p>',
   null, '', 'hotel-news', '2026-12-03 09:00:00+00')
) as v(slug, title, excerpt, body, cover, alt, cat, at)
on conflict (slug) do nothing;

-- ===========================================================================
-- Contact enquiries
-- ===========================================================================

create table public.contact_enquiries (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(btrim(name)) between 1 and 80),
  email text not null check (length(email) <= 254 and email ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$'),
  phone text check (phone is null or length(phone) <= 30),
  topic text not null default 'other' check (topic in ('booking', 'hotel', 'partnership', 'press', 'other')),
  hotel_id uuid references public.hotels (id) on delete set null,
  booking_reference text check (booking_reference is null or booking_reference ~ '^RV-[0-9A-F]{8}$'),
  message text not null check (length(btrim(message)) between 10 and 4000),
  status text not null default 'new' check (status in ('new', 'read', 'replied', 'archived')),
  client_id text check (client_id is null or client_id ~ '^[A-Za-z0-9_-]{8,64}$'),
  user_id uuid references auth.users (id) on delete set null,
  handled_by uuid references auth.users (id) on delete set null,
  handled_at timestamptz,
  created_at timestamptz not null default now()
);
create index contact_enquiries_created_idx on public.contact_enquiries (created_at desc);
create index contact_enquiries_email_idx on public.contact_enquiries (lower(email), created_at desc);
create index contact_enquiries_client_idx on public.contact_enquiries (client_id, created_at desc);
create index contact_enquiries_hotel_idx on public.contact_enquiries (hotel_id);

-- Staff change only the status; who and when is stamped here.
create function app.stamp_enquiry() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.status is distinct from old.status then
    new.handled_by := (select auth.uid());
    new.handled_at := now();
  end if;
  return new;
end;
$$;
revoke all on function app.stamp_enquiry() from public;
create trigger stamp_enquiry before update on public.contact_enquiries
  for each row execute function app.stamp_enquiry();

alter table public.contact_enquiries enable row level security;
create policy "staff read enquiries about hotels they manage (main admin: all)" on public.contact_enquiries
  for select to authenticated using (app.is_main_admin() or (hotel_id is not null and app.manages_hotel(hotel_id)));
create policy "staff mark enquiries they can read" on public.contact_enquiries
  for update to authenticated
  using (app.is_main_admin() or (hotel_id is not null and app.manages_hotel(hotel_id)))
  with check (app.is_main_admin() or (hotel_id is not null and app.manages_hotel(hotel_id)));
-- No insert policy: enquiries come in only through submit_enquiry.
revoke all on public.contact_enquiries from anon, authenticated;
grant select, update (status) on public.contact_enquiries to authenticated;
grant all on public.contact_enquiries to service_role;

-- New enquiries reach staff as a notification.
alter table public.notifications drop constraint notifications_kind_check;
alter table public.notifications add constraint notifications_kind_check check (kind in ('booking_confirmed',
  'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed', 'review_pending',
  'review_published', 'review_hidden', 'enquiry_received'));
alter table public.staff_notification_settings drop constraint staff_notification_settings_kind_check;
alter table public.staff_notification_settings add constraint staff_notification_settings_kind_check check (kind in (
  'booking_confirmed', 'booking_cancelled', 'payment_failed', 'hold_expired', 'refund_processed', 'refund_failed',
  'review_pending', 'enquiry_received'));

/**
 * The Contact form. Anyone may call it; it is the only way in. Limits: 3 per email and 5 per browser
 * an hour (RVE01). An unknown or inactive hotel is dropped from the enquiry rather than refused.
 */
create function public.submit_enquiry(p_name text, p_email text, p_message text, p_topic text default 'other',
  p_phone text default null, p_hotel uuid default null, p_reference text default null, p_client_id text default null)
returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  v_email text := lower(btrim(coalesce(p_email, '')));
  v_hotel uuid := case when p_hotel is not null and app.hotel_is_public(p_hotel) then p_hotel end;
  v_ref text := nullif(upper(btrim(coalesce(p_reference, ''))), '');
  v_row public.contact_enquiries;
  v_hotel_name text;
begin
  if (select count(*) from public.contact_enquiries
      where lower(email) = v_email and created_at > now() - interval '1 hour') >= 3
     or (p_client_id is not null and (select count(*) from public.contact_enquiries
      where client_id = p_client_id and created_at > now() - interval '1 hour') >= 5) then
    raise exception 'You have sent several messages in the last hour. Please wait a little before sending another.'
      using errcode = 'RVE01';
  end if;
  if v_ref is not null and v_ref !~ '^RV-[0-9A-F]{8}$' then
    raise exception 'A booking reference looks like RV-1A2B3C4D' using errcode = '22023';
  end if;

  insert into public.contact_enquiries (name, email, phone, topic, hotel_id, booking_reference, message, client_id, user_id)
  values (btrim(p_name), v_email, nullif(btrim(coalesce(p_phone, '')), ''), coalesce(p_topic, 'other'), v_hotel, v_ref,
    btrim(p_message), p_client_id, (select auth.uid()))
  returning * into v_row;

  select name into v_hotel_name from public.hotels where id = v_hotel;
  perform app.notify_staff('enquiry_received', v_hotel, v_ref,
    'New message from ' || left(v_row.name, 60),
    case v_row.topic when 'booking' then 'About a booking' when 'hotel' then 'About a hotel' when 'partnership' then 'Partnership'
      when 'press' then 'Press' else 'General' end
      || coalesce(' · ' || v_hotel_name, '') || ': ' || left(v_row.message, 200),
    '/dashboard/brand-content?tab=enquiries', 'db:enquiries.new', 'enquiry:' || v_row.id,
    jsonb_build_object('enquiry_id', v_row.id));

  return jsonb_build_object('id', v_row.id, 'created_at', v_row.created_at);
end;
$$;
revoke all on function public.submit_enquiry(text, text, text, text, text, uuid, text, text) from public;
grant execute on function public.submit_enquiry(text, text, text, text, text, uuid, text, text) to anon, authenticated, service_role;

-- ===========================================================================
-- Storage: brand-assets bucket
-- ===========================================================================

-- Public read; 2 MB raster images only (no SVG: a logo file must not be able to run script).
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('brand-assets', 'brand-assets', true, 2097152, array['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
on conflict (id) do update set public = excluded.public, file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;

create policy "brand assets are public" on storage.objects
  for select to anon, authenticated using (bucket_id = 'brand-assets');
create policy "the main admin uploads brand assets" on storage.objects
  for insert to authenticated with check (bucket_id = 'brand-assets' and app.is_main_admin() and app.brand_asset_ok(name));
create policy "the main admin replaces brand assets" on storage.objects
  for update to authenticated
  using (bucket_id = 'brand-assets' and app.is_main_admin())
  with check (bucket_id = 'brand-assets' and app.is_main_admin() and app.brand_asset_ok(name));
create policy "the main admin deletes brand assets" on storage.objects
  for delete to authenticated using (bucket_id = 'brand-assets' and app.is_main_admin());
