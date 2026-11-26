-- Pre-migration world for migration-071 (the Daily Jam).
--
--   S1  A student who will play. Has a community balance already (40), so the
--       payouts are checked as additions, not as a first row.
--   S2  A student with no community row at all - the first grant creates it.
--   S3  A student whose account is deleted in the behaviour file, to check what
--       goes with the account and what stays in the ledger.
--
--   One existing program of each earlier kind, so rewriting the kind CHECK is
--   checked against rows that already exist under it. No daily_game program is
--   seeded: before 071 the CHECK refuses one. The behaviour file creates them.
begin;
select set_config('app.points_write', 'server', true);

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-000000000711', 's1-071@example.com'),
  ('00000000-0000-0000-0000-000000000712', 's2-071@example.com'),
  ('00000000-0000-0000-0000-000000000713', 's3-071@example.com');

insert into public.profiles (user_id, email, name) values
  ('00000000-0000-0000-0000-000000000711', 's1-071@example.com', 'Sam One'),
  ('00000000-0000-0000-0000-000000000712', 's2-071@example.com', 'Sam Two'),
  ('00000000-0000-0000-0000-000000000713', 's3-071@example.com', 'Sam Three')
on conflict (user_id) do nothing;

insert into public.community_balances (user_id, balance, lifetime_earned) values
  ('00000000-0000-0000-0000-000000000711', 40, 40);

insert into public.incentives (id, kind, name, active, budget_points, config) values
  ('00000000-0000-0000-0000-0000000071a1', 'referral',      'Refer 071',  false, 100, '{}'),
  ('00000000-0000-0000-0000-0000000071a2', 'signup_domain', 'Signup 071', false, 100, '{"points": 10, "domains": ["psu.edu"]}'),
  ('00000000-0000-0000-0000-0000000071a3', 'bonus_window',  'Weekend 071', false, null, '{"multiplier": 2, "maxMultiplier": 3}');
commit;
