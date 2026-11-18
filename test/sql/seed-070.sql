-- Pre-migration world for migration-070 (vendors.page_updated_at).
--
-- Three spots with dates in the past, so the backfill has something to choose
-- between and the triggers' now() is unmistakably newer than any of them:
--
--   DATED_BY_REVIEW   created 2026-08-01, a reward created 2026-09-01, a review
--                     last edited 2026-10-01. Backfill must pick the review.
--   BARE              created 2026-08-15, nothing else. Backfill must fall back
--                     to its own created_at (greatest() ignoring NULLs).
--   DATED_BY_REWARD   created 2026-08-20, a reward created 2026-08-25.

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000070001', 'reviewer-070@example.com');

insert into public.profiles (user_id, email, name, terms_accepted_at, terms_version) values
  ('00000000-0000-0000-0000-000000070001', 'reviewer-070@example.com', 'Reviewer 070', now(), 'v1');

insert into public.vendors (id, name, slug, points_per_dollar, active, address, created_at) values
  ('00000000-0000-0000-0000-0000000700a1', 'Reviewed Spot 070', 'reviewed-spot-070', 1, true, '1 Review St',  '2026-08-01T12:00:00Z'),
  ('00000000-0000-0000-0000-0000000700a2', 'Bare Spot 070',     'bare-spot-070',     1, true, '2 Bare St',    '2026-08-15T12:00:00Z'),
  ('00000000-0000-0000-0000-0000000700a3', 'Reward Spot 070',   'reward-spot-070',   1, true, '3 Reward St',  '2026-08-20T12:00:00Z');

insert into public.rewards (id, vendor_id, title, cost_in_points, cost_in_visits, active, created_at) values
  ('00000000-0000-0000-0000-0000000700c1', '00000000-0000-0000-0000-0000000700a1', 'Free fries 070', 50, null, true, '2026-09-01T12:00:00Z'),
  ('00000000-0000-0000-0000-0000000700c2', '00000000-0000-0000-0000-0000000700a3', 'Free soda 070',  30, null, true, '2026-08-25T12:00:00Z');

insert into public.vendor_reviews (id, user_id, vendor_id, rating, body, source, created_at, updated_at) values
  ('00000000-0000-0000-0000-0000000700d1', '00000000-0000-0000-0000-000000070001',
   '00000000-0000-0000-0000-0000000700a1', 5, 'Great fries', 'visit',
   '2026-09-10T12:00:00Z', '2026-10-01T12:00:00Z');
