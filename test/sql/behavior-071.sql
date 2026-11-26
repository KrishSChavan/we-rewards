-- Assertions for migration-071 (the Daily Jam).
--
-- Each block is its own statement, and so its own transaction: app.points_write
-- is transaction-local, and a block that ran after an RPC in the same
-- transaction would be probing a table that RPC had already unlocked.
select set_config('app.points_write', 'server', false);

-- ---------- 1. the kind CHECK ----------
do $$
declare ok boolean;
begin
  begin
    insert into public.incentives (id, kind, name, active, budget_points, config)
    values ('00000000-0000-0000-0000-0000000071b1', 'daily_game', 'Daily Jam 071', true, 5,
            '{"pointsPerWord": 1, "wordsPerDay": 3, "streakBonus": 5, "streakEvery": 7}');
    raise notice 'PASS kind: a daily_game program is accepted';
  exception when others then
    raise notice 'FAIL kind: a daily_game program was refused: %', sqlerrm;
  end;

  ok := false;
  begin
    insert into public.incentives (kind, name) values ('scavenger_hunt', 'Nope');
  exception when check_violation then ok := true;
  end;
  if ok then raise notice 'PASS kind: an unknown kind is still refused';
  else raise notice 'FAIL kind: an unknown kind was accepted'; end if;

  if (select count(*) from public.incentives where id in (
        '00000000-0000-0000-0000-0000000071a1', '00000000-0000-0000-0000-0000000071a2',
        '00000000-0000-0000-0000-0000000071a3')) = 3 then
    raise notice 'PASS kind: the earlier programs survived the CHECK being replaced';
  else raise notice 'FAIL kind: an earlier program is missing'; end if;

  if (select count(*) from pg_constraint c join pg_class t on t.oid = c.conrelid
       where t.relname = 'incentives' and c.contype = 'c'
         and pg_get_constraintdef(c.oid) ilike '%kind%') = 1 then
    raise notice 'PASS kind: exactly one kind CHECK remains';
  else raise notice 'FAIL kind: the kind CHECK was duplicated or lost'; end if;
end $$;

-- ---------- 2. a word is paid once ----------
do $$
declare
  s1  uuid := '00000000-0000-0000-0000-000000000711';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  got integer; bal integer; n integer; v_award uuid; v_kind text; v_ref uuid; v_reason text;
begin
  got := public.award_game_word(s1, '2026-11-18', 'easy', 1, inc, 3, 'Daily Jam #22, 5-letter word');
  select balance into bal from public.community_balances where user_id = s1;
  if got = 1 and bal = 41 then raise notice 'PASS pay: the first claim of a word pays 1 (40 -> 41)';
  else raise notice 'FAIL pay: got %, balance %', got, bal; end if;

  select id into v_award from public.game_awards
   where user_id = s1 and day = '2026-11-18' and level = 'easy';
  select kind, ref_id, reason into v_kind, v_ref, v_reason from public.community_grants
   where user_id = s1 and kind = 'daily_game';
  if v_kind = 'daily_game' and v_ref = v_award and v_reason = 'Daily Jam #22, 5-letter word' then
    raise notice 'PASS pay: the ledger row is kind daily_game, ref_id = the game_awards row';
  else raise notice 'FAIL pay: ledger row kind % ref % (award %) reason %', v_kind, v_ref, v_award, v_reason; end if;

  got := public.award_game_word(s1, '2026-11-18', 'easy', 1, inc, 3, 'again');
  select balance into bal from public.community_balances where user_id = s1;
  select count(*) into n from public.community_grants where user_id = s1 and kind = 'daily_game';
  if got = 0 and bal = 41 and n = 1 then raise notice 'PASS once: the same word again pays 0 and writes nothing';
  else raise notice 'FAIL once: got %, balance %, % grants', got, bal, n; end if;

  -- The same level on another day, and another level the same day, are new words.
  got := public.award_game_word(s1, '2026-11-19', 'easy', 1, inc, 3, null)
       + public.award_game_word(s1, '2026-11-18', 'medium', 1, inc, 3, null);
  select balance into bal from public.community_balances where user_id = s1;
  if got = 2 and bal = 43 then raise notice 'PASS once: another day, or another word, pays again';
  else raise notice 'FAIL once: got %, balance %', got, bal; end if;

  select spent_points into n from public.incentives where id = inc;
  if n = 3 then raise notice 'PASS budget: spent_points counts every paid point (3)';
  else raise notice 'FAIL budget: spent_points is %', n; end if;
end $$;

-- ---------- 3. a student with no community row yet ----------
do $$
declare
  s2  uuid := '00000000-0000-0000-0000-000000000712';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  got integer; bal integer; life integer;
begin
  got := public.award_game_word(s2, '2026-11-18', 'hard', 1, inc, 3, null);
  select balance, lifetime_earned into bal, life from public.community_balances where user_id = s2;
  if got = 1 and bal = 1 and life = 1 then raise notice 'PASS pay: a first-ever community point creates the row';
  else raise notice 'FAIL pay: got %, balance %, lifetime %', got, bal, life; end if;
end $$;

-- ---------- 4. an exhausted budget pays nothing and marks nothing paid ----------
do $$
declare
  s2  uuid := '00000000-0000-0000-0000-000000000712';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  bal integer; n integer; msg text := '';
begin
  -- Budget 5, spent 4 so far: a streak bonus of 5 does not fit.
  begin
    perform public.award_game_word(s2, '2026-11-18', 'streak', 5, inc, 3, null);
  exception when others then msg := sqlerrm;
  end;
  select balance into bal from public.community_balances where user_id = s2;
  select count(*) into n from public.game_awards where user_id = s2 and level = 'streak';
  if msg like '%GRANT_BUDGET_EXHAUSTED%' and bal = 1 and n = 0 then
    raise notice 'PASS budget: over budget raises GRANT_BUDGET_EXHAUSTED and leaves no game_awards row';
  else raise notice 'FAIL budget: error "%", balance %, % streak rows', msg, bal, n; end if;

  -- What still fits is paid: 1 point is exactly the last of the budget. (Two
  -- statements: a subquery in the same statement as the call would read the
  -- budget as it was before the call.)
  n := public.award_game_word(s2, '2026-11-18', 'easy', 1, inc, 3, null);
  if n = 1 and (select spent_points from public.incentives where id = inc) = 5 then
    raise notice 'PASS budget: the last point of the budget still pays';
  else raise notice 'FAIL budget: the last point did not pay (paid %)', n; end if;

  -- Raising the budget lets the refused word be paid on the next claim.
  update public.incentives set budget_points = 100 where id = inc;
  if public.award_game_word(s2, '2026-11-18', 'streak', 5, inc, 3, null) = 5 then
    raise notice 'PASS budget: after a raise, the word the budget refused pays';
  else raise notice 'FAIL budget: the refused word stayed unpaid after a raise'; end if;
end $$;

-- ---------- 5. only a live daily_game program pays ----------
do $$
declare
  s1  uuid := '00000000-0000-0000-0000-000000000711';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  bal integer; after integer; n integer; msg text;
begin
  select balance into bal from public.community_balances where user_id = s1;

  update public.incentives set active = false where id = inc;
  msg := '';
  begin
    perform public.award_game_word(s1, '2026-11-18', 'hard', 1, inc, 3, null);
  exception when others then msg := sqlerrm;
  end;
  select count(*) into n from public.game_awards where user_id = s1 and day = '2026-11-18' and level = 'hard';
  if msg like '%GAME_OFF%' and n = 0 then raise notice 'PASS off: a switched-off program raises GAME_OFF and records nothing';
  else raise notice 'FAIL off: error "%", % rows', msg, n; end if;
  update public.incentives set active = true where id = inc;

  -- Another kind's program, even a live one, cannot be used to pay a word.
  update public.incentives set active = true where id = '00000000-0000-0000-0000-0000000071a1';
  msg := '';
  begin
    perform public.award_game_word(s1, '2026-11-18', 'hard', 1, '00000000-0000-0000-0000-0000000071a1', 3, null);
  exception when others then msg := sqlerrm;
  end;
  update public.incentives set active = false where id = '00000000-0000-0000-0000-0000000071a1';
  if msg like '%GAME_OFF%' then raise notice 'PASS off: a referral program cannot pay a word';
  else raise notice 'FAIL off: another kind''s program paid (error "%")', msg; end if;

  msg := '';
  begin
    perform public.award_game_word(s1, '2026-11-18', 'hard', 1, null, 3, null);
  exception when others then msg := sqlerrm;
  end;
  if msg like '%GAME_OFF%' then raise notice 'PASS off: no program at all raises GAME_OFF';
  else raise notice 'FAIL off: a null program got "%"', msg; end if;

  select balance into after from public.community_balances where user_id = s1;
  if after = bal then raise notice 'PASS off: none of that moved a point';
  else raise notice 'FAIL off: balance moved % -> %', bal, after; end if;
end $$;

-- ---------- 6. what the table refuses ----------
do $$
declare
  s1  uuid := '00000000-0000-0000-0000-000000000711';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  ok boolean;
begin
  ok := false;
  begin
    perform public.award_game_word(s1, '2026-11-20', 'bonus', 1, inc, 3, null);
  exception when check_violation then ok := true;
  end;
  if ok then raise notice 'PASS table: an unknown level is refused';
  else raise notice 'FAIL table: an unknown level was accepted'; end if;

  ok := false;
  begin
    perform public.award_game_word(s1, '2026-11-20', 'easy', 0, inc, 3, null);
  exception when check_violation then ok := true;
  end;
  if ok then raise notice 'PASS table: a 0-point award is refused';
  else raise notice 'FAIL table: a 0-point award was accepted'; end if;

  ok := false;
  begin
    perform public.award_game_word('00000000-0000-0000-0000-0000000000ee', '2026-11-20', 'easy', 1, inc, 3, null);
  exception when foreign_key_violation then ok := true;
  end;
  if ok then raise notice 'PASS table: a student who does not exist is refused';
  else raise notice 'FAIL table: an unknown student was accepted'; end if;
end $$;

-- ---------- 7. who may call it, and see the table ----------
do $$
begin
  if not has_function_privilege('anon', 'public.award_game_word(uuid, date, text, integer, uuid, integer, text)', 'execute')
     and not has_function_privilege('authenticated', 'public.award_game_word(uuid, date, text, integer, uuid, integer, text)', 'execute')
     and has_function_privilege('service_role', 'public.award_game_word(uuid, date, text, integer, uuid, integer, text)', 'execute') then
    raise notice 'PASS grants: only service_role can call award_game_word';
  else raise notice 'FAIL grants: award_game_word is callable by anon or authenticated'; end if;

  if not has_table_privilege('authenticated', 'public.game_awards', 'select')
     and not has_table_privilege('anon', 'public.game_awards', 'select') then
    raise notice 'PASS grants: students cannot read game_awards directly';
  else raise notice 'FAIL grants: game_awards is readable by anon or authenticated'; end if;
end $$;

-- ---------- 8. deleting an account takes its game rows, and the ledger keeps adding up ----------
do $$
declare
  s3  uuid := '00000000-0000-0000-0000-000000000713';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  spent_before integer; spent_after integer; n integer; orphans integer;
begin
  perform public.award_game_word(s3, '2026-11-18', 'easy', 1, inc, 3, null);
  select spent_points into spent_before from public.incentives where id = inc;
  delete from public.profiles where user_id = s3;
  select count(*) into n from public.game_awards where user_id = s3;
  select count(*) into orphans from public.community_grants where user_id is null and kind = 'daily_game';
  select spent_points into spent_after from public.incentives where id = inc;
  if n = 0 and orphans = 1 and spent_after = spent_before then
    raise notice 'PASS delete: the account''s game rows go; its grant stays, unnamed, and the budget still adds up';
  else raise notice 'FAIL delete: % game rows left, % unnamed grants, spent % -> %', n, orphans, spent_before, spent_after; end if;
end $$;

-- ---------- 9. the day's word limit (config.wordsPerDay) ----------
do $$
declare
  s2  uuid := '00000000-0000-0000-0000-000000000712';
  inc uuid := '00000000-0000-0000-0000-0000000071b1';
  a integer; b integer; c integer; n integer;
begin
  -- A limit of one word a day: the first word pays, a second word that day pays
  -- nothing and is not recorded, and the streak bonus is not a word.
  a := public.award_game_word(s2, '2026-11-21', 'easy', 1, inc, 1, null);
  b := public.award_game_word(s2, '2026-11-21', 'medium', 1, inc, 1, null);
  c := public.award_game_word(s2, '2026-11-21', 'streak', 5, inc, 1, null);
  select count(*) into n from public.game_awards where user_id = s2 and day = '2026-11-21';
  if a = 1 and b = 0 and c = 5 and n = 2 then
    raise notice 'PASS limit: one word a day pays the first word, not the second, and still pays the streak bonus';
  else raise notice 'FAIL limit: paid %, %, % with % rows', a, b, c, n; end if;

  -- No limit given: all three words pay.
  a := public.award_game_word(s2, '2026-11-22', 'easy', 1, inc, null, null)
     + public.award_game_word(s2, '2026-11-22', 'medium', 1, inc, null, null)
     + public.award_game_word(s2, '2026-11-22', 'hard', 1, inc, null, null);
  if a = 3 then raise notice 'PASS limit: without a limit all three words pay';
  else raise notice 'FAIL limit: % paid without a limit', a; end if;
end $$;
