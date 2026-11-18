-- ============================================================
-- Migration 070 — vendors.page_updated_at: when a spot's public page last
-- changed.
--
--   WHY. The sitemap and every /spots/<slug> page now state when the page last
--   changed (<lastmod> and the WebPage node's dateModified). That date has to
--   be the RECORD's: a sitemap where every URL carries the deploy time is the
--   one Google learns to ignore, for the whole sitemap at once. But vendors and
--   rewards only ever had created_at, so an edit in place (a reward repriced, an
--   address corrected, an item switched off) left no date anywhere. The 2026-10-19
--   menu repricing is exactly that kind of change, and nothing recorded it.
--
--   WHAT THIS FILE DOES
--   1. vendors.page_updated_at, backfilled with the newest date the database
--      already knows for each spot: the vendor's created_at, its newest reward's
--      created_at, and its newest review's updated_at. Then NOT NULL DEFAULT
--      now(), so a new vendor starts at its insert time.
--   2. A BEFORE UPDATE trigger on vendors that stamps it when a column the
--      public page SHOWS changes: name, slug, location_label, address,
--      latitude, longitude, cuisine, price_level, active. Billing, PINs, logos,
--      points settings and the rest leave it alone, so the date moves only when
--      the page does.
--   3. An AFTER trigger on rewards that stamps the vendor on an insert, a
--      delete, or an update to a column the page shows (title, cost_in_points,
--      cost_in_visits, emoji, active, vendor_id).
--   4. The same on vendor_reviews (migration-066) for any insert, update or
--      delete: a new review, an edit and a moderator hiding one all change the
--      page. Skipped when vendor_reviews does not exist; re-run this file after
--      066 in that case.
--
--   DEPLOY ORDER: either. The server reads page_updated_at in exactly one place
--   (loadSpotDates in src/lib/spots-page.js), never in the catalogue read
--   behind the student home screen, and on a missing column it falls back to
--   the same dates step 1 backfills from. Until this runs, edits in place are
--   simply not dated.
--
--   HOW TO APPLY: paste into the Supabase SQL Editor and run, after 069. Safe to
--   re-run: the column is IF NOT EXISTS, the backfill only touches rows that
--   have no date yet, and every trigger is dropped and recreated.
-- ============================================================

begin;

-- requireVendor reads vendors on every /api/vendor/* request, so an ALTER that
-- queues behind a forgotten open transaction stalls every till (see 044's
-- header). Fail fast and let the operator retry instead.
set local lock_timeout = '3s';

-- ---------- 1. the column, backfilled ----------

alter table public.vendors add column if not exists page_updated_at timestamptz;

-- `where page_updated_at is null` is what makes a re-run safe: by then every
-- row has a trigger-kept date, and recomputing it from created_at columns
-- would move it BACKWARDS. greatest() ignores NULLs, so a spot with no
-- rewards or reviews gets its own created_at.
do $$
begin
  if to_regclass('public.vendor_reviews') is not null then
    execute $q$
      update public.vendors v
         set page_updated_at = greatest(
               v.created_at,
               (select max(r.created_at) from public.rewards r where r.vendor_id = v.id),
               (select max(rv.updated_at) from public.vendor_reviews rv where rv.vendor_id = v.id))
       where v.page_updated_at is null
    $q$;
  else
    execute $q$
      update public.vendors v
         set page_updated_at = greatest(
               v.created_at,
               (select max(r.created_at) from public.rewards r where r.vendor_id = v.id))
       where v.page_updated_at is null
    $q$;
  end if;
end $$;

alter table public.vendors alter column page_updated_at set default now();
alter table public.vendors alter column page_updated_at set not null;

comment on column public.vendors.page_updated_at is
  'When something shown on this spot''s public page (/spots/<slug>) last changed: '
  'its own name, address, location, cuisine, price level or active flag, any of its '
  'rewards, or any of its reviews. Kept by triggers (migration-070); feeds the '
  'sitemap <lastmod> and the page''s dateModified. Never set it by hand.';

-- ---------- 2. vendors: stamp on a change the page shows ----------

create or replace function public.vendors_touch_page_updated_at()
returns trigger
language plpgsql
as $$
begin
  if (new.name, new.slug, new.location_label, new.address, new.latitude, new.longitude,
      new.cuisine, new.price_level, new.active)
     is distinct from
     (old.name, old.slug, old.location_label, old.address, old.latitude, old.longitude,
      old.cuisine, old.price_level, old.active) then
    new.page_updated_at := now();
  end if;
  -- Otherwise NEW.page_updated_at is left as the statement set it, which is
  -- how the rewards and reviews triggers below get their stamp through.
  return new;
end;
$$;

drop trigger if exists trg_vendors_page_updated_at on public.vendors;
create trigger trg_vendors_page_updated_at
  before update on public.vendors
  for each row execute function public.vendors_touch_page_updated_at();

-- ---------- 3. rewards: stamp the vendor ----------
--
-- SECURITY DEFINER because the write that fires it may come from a role that
-- can change rewards but not vendors; the stamp must land either way. It only
-- ever writes page_updated_at on the reward's own vendor.
--
-- OLD and NEW are each read only inside a branch where they exist, never in
-- one expression that relies on short-circuiting.

create or replace function public.rewards_touch_vendor_page()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'UPDATE' then
    if (new.title, new.cost_in_points, new.cost_in_visits, new.emoji, new.active, new.vendor_id)
       is not distinct from
       (old.title, old.cost_in_points, old.cost_in_visits, old.emoji, old.active, old.vendor_id) then
      return null;   -- nothing the page shows changed
    end if;
    update public.vendors set page_updated_at = now() where id = old.vendor_id;
    if new.vendor_id is distinct from old.vendor_id then
      update public.vendors set page_updated_at = now() where id = new.vendor_id;
    end if;
  elsif tg_op = 'INSERT' then
    update public.vendors set page_updated_at = now() where id = new.vendor_id;
  else   -- DELETE
    update public.vendors set page_updated_at = now() where id = old.vendor_id;
  end if;
  return null;
end;
$$;

drop trigger if exists trg_rewards_vendor_page on public.rewards;
create trigger trg_rewards_vendor_page
  after insert or update or delete on public.rewards
  for each row execute function public.rewards_touch_vendor_page();

-- ---------- 4. vendor_reviews: stamp the vendor ----------

create or replace function public.vendor_reviews_touch_vendor_page()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_op = 'DELETE' then
    update public.vendors set page_updated_at = now() where id = old.vendor_id;
  else
    update public.vendors set page_updated_at = now() where id = new.vendor_id;
  end if;
  return null;
end;
$$;

do $$
begin
  if to_regclass('public.vendor_reviews') is not null then
    execute 'drop trigger if exists trg_vendor_reviews_vendor_page on public.vendor_reviews';
    execute 'create trigger trg_vendor_reviews_vendor_page
               after insert or update or delete on public.vendor_reviews
               for each row execute function public.vendor_reviews_touch_vendor_page()';
  else
    raise notice 'migration-070: vendor_reviews does not exist (066 not applied); review changes are not dated. Re-run this file after 066.';
  end if;
end $$;

-- No grants or revokes: a function that returns `trigger` cannot be called
-- through PostgREST's /rpc or from SQL, only fired by its trigger.

commit;

notify pgrst, 'reload schema';
