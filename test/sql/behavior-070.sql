-- Assertions for migration-070 (vendors.page_updated_at).
--
-- The date must move when something the public spot page SHOWS changes, and
-- must NOT move for anything else: a date that moves on every PIN change or
-- billing sync is as useless to a crawler as the deploy time. So each trigger
-- is checked both ways.
--
-- Each DO block is one transaction, so now() is fixed inside it, and every
-- "stamped" check is `= now()`. Between checks the date is reset by hand to a
-- known past value; that reset is itself an UPDATE that changes no shown
-- column, so it also proves the vendors trigger leaves an explicit value alone.

-- ============================================================
-- block 1: the backfill picks the newest date the database knew
-- ============================================================
do $$
declare
  a timestamptz; b timestamptz; c timestamptz;
  nulls integer;
  dflt text;
begin
  select page_updated_at into a from public.vendors where id = '00000000-0000-0000-0000-0000000700a1';
  select page_updated_at into b from public.vendors where id = '00000000-0000-0000-0000-0000000700a2';
  select page_updated_at into c from public.vendors where id = '00000000-0000-0000-0000-0000000700a3';

  if a = '2026-10-01T12:00:00Z' then raise notice 'PASS P1: a spot with a review is dated by its last review edit';
  else raise notice 'FAIL P1: reviewed spot dated % (want 2026-10-01 12:00Z)', a; end if;

  if b = '2026-08-15T12:00:00Z' then raise notice 'PASS P2: a spot with nothing else is dated by its own created_at';
  else raise notice 'FAIL P2: bare spot dated % (want 2026-08-15 12:00Z)', b; end if;

  if c = '2026-08-25T12:00:00Z' then raise notice 'PASS P3: a spot with a newer reward is dated by that reward';
  else raise notice 'FAIL P3: reward spot dated % (want 2026-08-25 12:00Z)', c; end if;

  select count(*) into nulls from public.vendors where page_updated_at is null;
  if nulls = 0 then raise notice 'PASS P4: no vendor is left undated';
  else raise notice 'FAIL P4: % vendors have no page_updated_at', nulls; end if;

  select column_default into dflt from information_schema.columns
   where table_schema = 'public' and table_name = 'vendors' and column_name = 'page_updated_at';
  if dflt like '%now()%' then raise notice 'PASS P5: a new vendor starts at its insert time';
  else raise notice 'FAIL P5: page_updated_at default is % (want now())', dflt; end if;
end $$;

-- ============================================================
-- block 2: vendors, a shown column moves it, anything else does not
-- ============================================================
do $$
declare
  v uuid := '00000000-0000-0000-0000-0000000700a2';
  past timestamptz := '2026-01-01T00:00:00Z';
  got timestamptz;
begin
  update public.vendors set page_updated_at = past where id = v;
  select page_updated_at into got from public.vendors where id = v;
  if got = past then raise notice 'PASS P6: an explicit page_updated_at with no shown change is kept';
  else raise notice 'FAIL P6: explicit value became %', got; end if;

  update public.vendors set review_points = 10 where id = v;
  select page_updated_at into got from public.vendors where id = v;
  if got = past then raise notice 'PASS P7: a column the page does not show leaves the date alone';
  else raise notice 'FAIL P7: review_points change moved the date to %', got; end if;

  update public.vendors set address = '22 Bare St' where id = v;
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P8: an address change stamps the page';
  else raise notice 'FAIL P8: address change left the date at %', got; end if;

  update public.vendors set page_updated_at = past where id = v;
  update public.vendors set cuisine = array['pizza'] where id = v;
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P9: a cuisine change (an array column) stamps the page';
  else raise notice 'FAIL P9: cuisine change left the date at %', got; end if;
end $$;

-- ============================================================
-- block 3: rewards stamp their vendor
-- ============================================================
do $$
declare
  v uuid := '00000000-0000-0000-0000-0000000700a3';
  r uuid := '00000000-0000-0000-0000-0000000700c2';
  past timestamptz := '2026-01-01T00:00:00Z';
  got timestamptz;
begin
  update public.vendors set page_updated_at = past where id = v;
  update public.rewards set cost_in_points = 40 where id = r;
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P10: repricing a reward in place stamps its spot';
  else raise notice 'FAIL P10: repricing left the date at %', got; end if;

  update public.vendors set page_updated_at = past where id = v;
  update public.rewards set title = title, cost_in_points = cost_in_points where id = r;
  select page_updated_at into got from public.vendors where id = v;
  if got = past then raise notice 'PASS P11: an update that changes nothing shown leaves the date alone';
  else raise notice 'FAIL P11: a no-op reward update moved the date to %', got; end if;

  update public.vendors set page_updated_at = past where id = v;
  insert into public.rewards (id, vendor_id, title, cost_in_points, active)
  values ('00000000-0000-0000-0000-0000000700c3', v, 'Free cookie 070', 20, true);
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P12: adding a reward stamps its spot';
  else raise notice 'FAIL P12: a new reward left the date at %', got; end if;

  update public.vendors set page_updated_at = past where id = v;
  delete from public.rewards where id = '00000000-0000-0000-0000-0000000700c3';
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P13: removing a reward stamps its spot';
  else raise notice 'FAIL P13: a deleted reward left the date at %', got; end if;
end $$;

-- ============================================================
-- block 4: reviews stamp their vendor
-- ============================================================
do $$
declare
  v uuid := '00000000-0000-0000-0000-0000000700a1';
  rv uuid := '00000000-0000-0000-0000-0000000700d1';
  past timestamptz := '2026-01-01T00:00:00Z';
  got timestamptz;
begin
  update public.vendors set page_updated_at = past where id = v;
  update public.vendor_reviews set hidden_at = now(), hidden_by = 'op', hidden_reason = 'spam' where id = rv;
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P14: hiding a review stamps its spot';
  else raise notice 'FAIL P14: hiding a review left the date at %', got; end if;

  update public.vendors set page_updated_at = past where id = v;
  delete from public.vendor_reviews where id = rv;
  select page_updated_at into got from public.vendors where id = v;
  if got = now() then raise notice 'PASS P15: deleting a review stamps its spot';
  else raise notice 'FAIL P15: a deleted review left the date at %', got; end if;
end $$;
