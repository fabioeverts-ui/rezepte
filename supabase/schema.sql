-- ============================================================
-- Rezepte-App – Datenbank-Einrichtung für Supabase
-- Im Supabase-Dashboard unter "SQL Editor" komplett einfügen
-- und auf "Run" klicken. Kann gefahrlos mehrmals ausgeführt werden.
-- ============================================================

-- Kategorien (frei anlegbar)
create table if not exists public.categories (
  id          uuid primary key default gen_random_uuid(),
  name        text not null unique check (char_length(trim(name)) > 0),
  created_at  timestamptz not null default now()
);

-- Rezepte
create table if not exists public.recipes (
  id            uuid primary key default gen_random_uuid(),
  title         text not null check (char_length(trim(title)) > 0),
  description   text default '',
  ingredients   text default '',      -- eine Zutat pro Zeile
  steps         text default '',      -- ein Schritt pro Zeile/Absatz
  servings      integer check (servings is null or servings > 0),
  total_minutes integer check (total_minutes is null or total_minutes >= 0),
  source_url    text,
  image_path    text,                 -- Pfad im Storage-Bucket "recipe-images"
  tags          text[] not null default '{}',
  favorite      boolean not null default false,
  created_by    uuid default auth.uid() references auth.users(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Zuordnung Rezept <-> Kategorie (ein Rezept kann mehrere Kategorien haben)
create table if not exists public.recipe_categories (
  recipe_id    uuid not null references public.recipes(id) on delete cascade,
  category_id  uuid not null references public.categories(id) on delete cascade,
  primary key (recipe_id, category_id)
);

create index if not exists recipes_updated_idx on public.recipes (updated_at desc);
create index if not exists recipe_categories_cat_idx on public.recipe_categories (category_id);

-- updated_at automatisch setzen
create or replace function public.touch_updated_at() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists recipes_touch on public.recipes;
create trigger recipes_touch before update on public.recipes
for each row execute function public.touch_updated_at();

-- ------------------------------------------------------------
-- Zugriffsrechte: Alle angemeldeten Personen (also ihr zwei)
-- teilen sich dieselbe Sammlung. Nicht angemeldete sehen nichts.
-- Nach der Registrierung von euch beiden werden neue Anmeldungen
-- im Dashboard abgeschaltet (siehe Anleitung).
-- ------------------------------------------------------------
alter table public.categories        enable row level security;
alter table public.recipes           enable row level security;
alter table public.recipe_categories enable row level security;

drop policy if exists "shared access" on public.categories;
create policy "shared access" on public.categories
  for all to authenticated using (true) with check (true);

drop policy if exists "shared access" on public.recipes;
create policy "shared access" on public.recipes
  for all to authenticated using (true) with check (true);

drop policy if exists "shared access" on public.recipe_categories;
create policy "shared access" on public.recipe_categories
  for all to authenticated using (true) with check (true);

-- ------------------------------------------------------------
-- Speicher für Rezeptfotos (privat, nur für Angemeldete)
-- ------------------------------------------------------------
insert into storage.buckets (id, name, public)
values ('recipe-images', 'recipe-images', false)
on conflict (id) do nothing;

drop policy if exists "recipe images read"   on storage.objects;
drop policy if exists "recipe images write"  on storage.objects;
drop policy if exists "recipe images update" on storage.objects;
drop policy if exists "recipe images delete" on storage.objects;

create policy "recipe images read" on storage.objects
  for select to authenticated using (bucket_id = 'recipe-images');
create policy "recipe images write" on storage.objects
  for insert to authenticated with check (bucket_id = 'recipe-images');
create policy "recipe images update" on storage.objects
  for update to authenticated using (bucket_id = 'recipe-images');
create policy "recipe images delete" on storage.objects
  for delete to authenticated using (bucket_id = 'recipe-images');

-- Ein paar Start-Kategorien (können in der App umbenannt/gelöscht werden)
insert into public.categories (name) values
  ('Hauptgang'), ('Dessert'), ('Backen'), ('Vegetarisch'), ('Schnell')
on conflict (name) do nothing;

-- ============================================================
-- Erweiterung (Runde 1): Wochenplan, Autor, «Passt dazu»
-- ============================================================
alter table public.recipes add column if not exists added_by_name text;
alter table public.recipes add column if not exists related_ids uuid[] not null default '{}';

-- Wochenplan: welches Rezept an welchem Tag, für wie viele Portionen
create table if not exists public.meal_plan (
  id          uuid primary key default gen_random_uuid(),
  day         date not null,
  recipe_id   uuid not null references public.recipes(id) on delete cascade,
  servings    integer check (servings is null or servings > 0),
  created_at  timestamptz not null default now()
);
create index if not exists meal_plan_day_idx on public.meal_plan (day);
create index if not exists meal_plan_recipe_idx on public.meal_plan (recipe_id);

alter table public.meal_plan    enable row level security;

drop policy if exists "shared access" on public.meal_plan;
create policy "shared access" on public.meal_plan
  for all to authenticated using (true) with check (true);

-- ============================================================
-- Erweiterung (Runde 2): Kochtagebuch
-- ============================================================
create table if not exists public.cook_log (
  id              uuid primary key default gen_random_uuid(),
  recipe_id       uuid not null references public.recipes(id) on delete cascade,
  cooked_on       date not null default current_date,
  rating          integer check (rating is null or rating between 1 and 5),
  note            text default '',
  cooked_by_name  text,
  created_by      uuid default auth.uid() references auth.users(id) on delete set null,
  created_at      timestamptz not null default now()
);
create index if not exists cook_log_recipe_idx on public.cook_log (recipe_id, cooked_on desc);

alter table public.cook_log enable row level security;
drop policy if exists "shared access" on public.cook_log;
create policy "shared access" on public.cook_log
  for all to authenticated using (true) with check (true);
