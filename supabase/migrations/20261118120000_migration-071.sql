-- ============================================================
-- Migration 071 — Incentive kind #4: the Daily Jam.
--
--   Anagram Jam (anagramjam.com) is a word game whose Daily Jam is three words
--   a day, the same for everyone, three tries at each. WeRewards shows it inside
--   the student app (a card on Home opens it in a sheet) and pays community
--   points for the words a student gets. Everything about WHO qualifies and HOW
--   MUCH lives in src/lib/anagram-jam.js; this file only records what was paid
--   and pays it, through the one function that is allowed to.
--
--   WHAT THIS FILE ADDS
--   1. 'daily_game' in the incentives.kind CHECK, so the game gets the on/off
--      switch, the dates and the budget every program already has, and its
--      knobs (points per word, words paid a day, streak bonus) live in
--      incentives.config — validated in src/routes/admin.js, never here.
--   2. game_awards — one row per student, day and word (or streak bonus) paid.
--      Its id is the community grant's ref_id.
--   3. award_game_word() — pays one of them, all or nothing.
--
--   NO NEW CODE MOVES POINTS. award_game_word pays through
--   grant_community_points (migration-039), so the migration-025 write guard,
--   the community_grants ledger, its (ref_id, kind) once-only index and the
--   program's budget all apply exactly as they do to referrals and the signup
--   bonus. An exhausted budget raises GRANT_BUDGET_EXHAUSTED inside the grant,
--   and that rolls this function's game_awards row back with it, so a word the
--   budget refused is NOT marked paid: if the operator raises the budget, the
--   next claim for that day pays it.
--
--   WHY THE SERVER, NOT THE PAGE, DECIDES WHAT WAS WON. The game runs on
--   anagramjam.com, in a frame. Before anything here is called, WeRewards'
--   server asks Anagram Jam's server how the student did (a signed
--   server-to-server call), and pays only for words Anagram Jam's server says
--   it checked. A message from the page only ever means "go and ask".
--
--   PAID ONCE PER WORD, EVER: unique (user_id, game, day, level). Two claims
--   that land together both try the insert; the second waits on the first's
--   row and then does nothing, and gets 0 back.
--
--   ⚠ PERSONAL DATA. game_awards says which days a student played, which is
--   theirs, so it goes with the account (ON DELETE CASCADE) and is in the
--   GET /api/me/export download. The ledger row in community_grants survives
--   with user_id set null, as every grant's does (039).
--
--   HOW TO APPLY: paste into the Supabase SQL Editor and run, after
--   migration-039 and 063. Safe to re-run.
--
--   ⚠ DEPLOY ORDER: run this BEFORE the server code. The other way round, the
--   Incentives tab refuses to create the program (the CHECK says no) and the
--   game's claim answers 500 on a missing function. Nothing here does anything
--   until the server asks, so the database is safe ahead of the deploy.
-- ============================================================

begin;

-- ---------- 1. the new kind ----------
-- Same shape as 040 and 063: look the CHECK's name up rather than assume it,
-- since it began as an inline constraint and has been replaced twice since.

do $$
declare con record;
begin
  for con in
    select c.conname
      from pg_constraint c
      join pg_class t on t.oid = c.conrelid
      join pg_namespace n on n.oid = t.relnamespace
     where n.nspname = 'public'
       and t.relname = 'incentives'
       and c.contype = 'c'
       and pg_get_constraintdef(c.oid) ilike '%kind%'
  loop
    execute format('alter table public.incentives drop constraint %I', con.conname);
  end loop;
end;
$$;

alter table public.incentives
  add constraint incentives_kind_check
  check (kind in ('referral', 'signup_domain', 'bonus_window', 'daily_game'));

-- ---------- 2. game_awards — what was paid for ----------

create table if not exists public.game_awards (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid not null references public.profiles (user_id) on delete cascade,
  -- One game today. A column rather than an assumption so a second game is a
  -- CHECK value and not a new table.
  game       text not null default 'anagram_jam' check (game in ('anagram_jam')),
  -- The DAILY JAM's date, which is the student's own date where they are (a
  -- Daily Jam changes at the player's midnight), not the server's.
  day        date not null,
  -- The word (5, 7 and 9 letters), or the streak bonus paid that day.
  level      text not null check (level in ('easy', 'medium', 'hard', 'streak')),
  points     integer not null check (points between 1 and 100),
  created_at timestamptz not null default now(),
  constraint game_awards_once unique (user_id, game, day, level)
);

comment on table public.game_awards is
  'One row per Daily Jam word (or streak bonus) a student was paid community '
  'points for. id is the community_grants ref_id. See migration-071.';

alter table public.game_awards enable row level security;
-- RLS on with no policies: server-only, like incentives and community_grants.
grant all privileges on public.game_awards to service_role;
revoke all privileges on public.game_awards from anon, authenticated;

-- ---------- 3. award_game_word — pays one word ----------
-- SECURITY DEFINER and service_role-only, like grant_community_points itself.
-- Returns the points paid: p_points, or 0 when that word was paid already or
-- the day's word limit (p_words_per_day, the program's config) is reached.

create or replace function public.award_game_word(
  p_user_id       uuid,
  p_day           date,
  p_level         text,
  p_points        integer,
  p_incentive_id  uuid,
  p_words_per_day integer default null,   -- null = no limit beyond the three words
  p_reason        text default null
)
returns integer
language plpgsql security definer set search_path = public
as $$
declare
  v_award uuid;
begin
  -- The program has to be this kind's and switched on at the moment of paying,
  -- not just when the server last looked: an operator who turns it off is not
  -- overruled by a claim already in flight.
  if p_incentive_id is null or not exists (
    select 1 from incentives where id = p_incentive_id and kind = 'daily_game' and active
  ) then
    raise exception 'GAME_OFF';
  end if;

  -- One student's awards for one day, one at a time. The once-per-word index
  -- needs no help, but the day's word LIMIT does: two claims landing together
  -- would each count the words already paid before either had written, and
  -- between them pay two different words past a limit of one. Held until this
  -- transaction ends; other students and other days never wait on it.
  perform pg_advisory_xact_lock(hashtextextended(format('game_awards:%s:%s', p_user_id, p_day), 0));

  if p_level <> 'streak' and p_words_per_day is not null and (
    select count(*) from game_awards
     where user_id = p_user_id and game = 'anagram_jam' and day = p_day and level <> 'streak'
  ) >= p_words_per_day then
    return 0;   -- the day's limit is paid already
  end if;

  insert into game_awards (user_id, day, level, points)
  values (p_user_id, p_day, p_level, p_points)
  on conflict on constraint game_awards_once do nothing
  returning id into v_award;

  if v_award is null then
    return 0;   -- paid already
  end if;

  -- Raises on an exhausted budget (or anything else), which rolls the row above
  -- back with it: a word is only ever marked paid when it was.
  perform grant_community_points(
    p_user_id, p_points, 'daily_game', p_reason, p_incentive_id, v_award, 'anagram_jam'
  );
  return p_points;
end;
$$;

comment on function public.award_game_word(uuid, date, text, integer, uuid, integer, text) is
  'Pays one Daily Jam word (or a streak bonus) once, through '
  'grant_community_points. Returns the points paid, 0 if it was paid before. '
  'See migration-071.';

revoke execute on function public.award_game_word(uuid, date, text, integer, uuid, integer, text) from public, anon, authenticated;
grant  execute on function public.award_game_word(uuid, date, text, integer, uuid, integer, text) to service_role;

commit;

notify pgrst, 'reload schema';
