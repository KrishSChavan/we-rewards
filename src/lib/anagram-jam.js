// The Daily Jam (migration-071) — incentive kind #4.
//
// Anagram Jam (anagramjam.com) is a word game. Its Daily Jam is three words a
// day — 5, 7 and 9 letters, the same for everyone, three tries at each — and it
// changes at the player's own midnight. A card on Home opens it inside the app,
// in a sheet, and every word a student gets pays community points.
//
// THE GAME IS NOT OURS TO TRUST, SO NOTHING THE PAGE SAYS IS PAID FOR. The game
// runs on anagramjam.com in a frame. When a word is done, the frame tells the
// app, the app asks this server to claim, and THIS server asks Anagram Jam's
// server how the student did (fetchDailyResult, a signed server-to-server call)
// and pays for what that says. Anagram Jam checks every guess on its own server
// already, so a word it reports as got was got. A frame, a script or a forged
// message can at most make this server ask again.
//
// WHO THE STUDENT IS, OVER THERE. Anagram Jam never learns a WeRewards id or an
// email. The student plays under a stand-in id (playerIdFor): an HMAC of their
// id under ANAGRAM_JAM_PLAYER_KEY, a key only this server holds, so the same
// student is always the same player and nothing at Anagram Jam can work back to
// who it is. Their FIRST NAME goes too, because the owner chose to show it on
// the game's daily leaderboard (Privacy Policy §2.17) — the same guarded first
// name reviews use (reviewAuthorName), so a name that is really an email address
// is never sent.
//
// THE LAUNCH TOKEN (launchToken): a JWT, HS256, 10 minutes, audience
// "anagramjam", in the frame's URL after the '#' so it reaches no server log and
// no Referer header. The frame asks the app for a fresh one when it runs out.
//
// THE TWO SECRETS, and why there are two:
//   ANAGRAM_JAM_SECRET      shared with Anagram Jam (WEREWARDS_SECRET there).
//                           Signs launch tokens and server-to-server calls, each
//                           with a key of its own made from it (keyFor), so a
//                           signature made for one can never pass as the other.
//                           Rotating it is safe: set the new one on both sides.
//   ANAGRAM_JAM_PLAYER_KEY  this server only. ⚠ NEVER CHANGE IT: every
//                           student's stand-in id is derived from it, so a new
//                           key makes every student a new player at Anagram Jam,
//                           and their streaks start again from nothing.
// Without both, the game is off: the card stays hidden and the endpoints say so.
//
// MONEY. Everything is paid through award_game_word (migration-071), which pays
// through grant_community_points (039): once per word ever, inside the
// program's budget, and refused outright when the program is switched off.

import crypto from 'node:crypto';
import { supabaseAdmin } from './supabase.js';
import { reviewAuthorName } from './reviews.js';
import { TERMS_VERSION, DAILY_JAM_TERMS_VERSION } from './terms.js';

/** What the admin form starts from. Only a pre-fill; a saved program keeps its own. */
export const DAILY_GAME_DEFAULTS = {
  pointsPerWord: 1,
  wordsPerDay: 3,     // all three words
  streakBonus: 5,     // paid when a streak reaches every `streakEvery` days; 0 = none
  streakEvery: 7,
};

/** The three words, easy to hard, and their lengths (LEVELS in Anagram Jam's daily.js). */
export const LEVELS = ['easy', 'medium', 'hard'];
const LETTERS = { easy: 5, medium: 7, hard: 9 };

/** Daily Jam #1 (FIRST_DAY in Anagram Jam's daily.js): a day's number counts from it. */
export const FIRST_DAY = '2026-10-28';

const POINTS_PER_WORD_MAX = 10;
const STREAK_BONUS_MAX = 50;
const STREAK_EVERY_MIN = 2;
const STREAK_EVERY_MAX = 60;

export const TOKEN_SECONDS = 600;   // a launch token's life
const CALL_TIMEOUT_MS = 3000;       // Anagram Jam gets this long to answer, then the claim says so
const SECRET_MIN = 32;              // characters, as Anagram Jam requires of its copy
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

const env = (name) => String(process.env[name] ?? '').trim();
const sharedSecret = () => env('ANAGRAM_JAM_SECRET');
const playerKey = () => env('ANAGRAM_JAM_PLAYER_KEY');

/** Where the game lives. ANAGRAM_JAM_URL overrides it (a local copy, for testing). */
export const anagramJamUrl = () => (env('ANAGRAM_JAM_URL') || 'https://www.anagramjam.com').replace(/\/+$/, '');

/**
 * Why this server cannot run the game, in a sentence for /admin, or null when
 * it can. Two things have to be true: the posted Terms and Privacy Policy
 * disclose it (TERMS_VERSION is at least DAILY_JAM_TERMS_VERSION — a first name
 * must never reach Anagram Jam under text that does not say so), and both
 * secrets are set and long enough.
 */
export function gameProblem({ termsVersion = TERMS_VERSION } = {}) {
  if (termsVersion < DAILY_JAM_TERMS_VERSION) {
    return `The posted Terms and Privacy Policy don’t cover the Daily Jam yet (TERMS_VERSION ${termsVersion} is older than ${DAILY_JAM_TERMS_VERSION}).`;
  }
  if (sharedSecret().length < SECRET_MIN || playerKey().length < SECRET_MIN) {
    return 'ANAGRAM_JAM_SECRET or ANAGRAM_JAM_PLAYER_KEY is missing from the server’s config, or shorter than 32 characters.';
  }
  return null;
}

/** Whether this server can run the game at all (see gameProblem). */
export const anagramJamReady = () => gameProblem() === null;

const base64url = (buf) => Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

/** One use's key from the shared secret. Anagram Jam makes the same (keyFor in its werewards.js). */
export const keyFor = (secret, use) => crypto.createHmac('sha256', secret).update(`anagramjam:${use}:v1`).digest();

/**
 * The student's stand-in id at Anagram Jam: "wr_" and 22 characters of an HMAC
 * of their id. Same student, same id, always (see the header on the key).
 */
export function playerIdFor(userId, key = playerKey()) {
  if (!key) throw new Error('ANAGRAM_JAM_PLAYER_KEY is not set');
  return `wr_${base64url(crypto.createHmac('sha256', key).update(`user:${userId}`).digest()).slice(0, 22)}`;
}

/**
 * The name the game's leaderboard shows: the first word of the same guarded
 * name a review is signed with, or '' (the game then shows "Player").
 */
export function boardName({ name, email } = {}) {
  const signed = reviewAuthorName({ name, email });
  return signed ? signed.split(' ')[0] : '';
}

/**
 * The launch token. `origin` is the page the student is on, which is where
 * the frame sends its messages (Anagram Jam only honours its own list of
 * WeRewards origins, so this cannot point them anywhere else).
 */
export function launchToken({ playerId, name = '', origin, now = Date.now(), secret = sharedSecret() }) {
  if (!secret) throw new Error('ANAGRAM_JAM_SECRET is not set');
  const iat = Math.floor(now / 1000);
  const header = base64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const claims = { iss: 'werewards', aud: 'anagramjam', sub: playerId, iat, exp: iat + TOKEN_SECONDS };
  if (name) claims.name = String(name).slice(0, 20);
  if (origin) claims.origin = origin;
  const payload = base64url(JSON.stringify(claims));
  const signature = base64url(crypto.createHmac('sha256', keyFor(secret, 'launch')).update(`${header}.${payload}`).digest());
  return `${header}.${payload}.${signature}`;
}

/**
 * The frame's address, the token after the '#'. /daily/ with the slash: Anagram
 * Jam serves the page there and answers /daily with a 301 to it, which would
 * cost every launch a round trip.
 */
export const launchUrl = (token, base = anagramJamUrl()) => `${base}/daily/?embed=werewards#wr=${token}`;

/**
 * Headers that make a call for one player's day WeRewards' own: the time, and
 * an HMAC of the time and the question. Anagram Jam refuses one that is more
 * than five minutes old, or that was made for another player or day.
 */
export function signedHeaders({ playerId, day, now = Date.now(), secret = sharedSecret() }) {
  const timestamp = String(Math.floor(now / 1000));
  const mac = crypto.createHmac('sha256', keyFor(secret, 'partner'))
    .update(`${timestamp}\ndaily\n${playerId}\n${day}`).digest('hex');
  return { 'X-WR-Timestamp': timestamp, 'X-WR-Signature': `v1=${mac}` };
}

/** "2026-11-18" for a time, in UTC. */
export const utcDay = (ms = Date.now()) => new Date(ms).toISOString().slice(0, 10);

/** Is this a real date in YYYY-MM-DD form? */
export function isDay(day) {
  if (typeof day !== 'string' || !DAY_RE.test(day)) return false;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) && utcDay(ms) === day;
}

/**
 * Can a claim be made for this day? A Daily Jam goes by the student's own date,
 * which runs from a day behind UTC to a day ahead of it around the world, so
 * the server's date and the one either side of it. Nothing older: a student
 * cannot sit on a month of words and cash them in when a program starts.
 */
export function dayIsClaimable(day, now = Date.now()) {
  if (!isDay(day) || day < FIRST_DAY) return false;
  return [now - DAY_MS, now, now + DAY_MS].map(utcDay).includes(day);
}

/** Daily Jam #N for a day. */
export const jamNumber = (day) => Math.round((Date.parse(`${day}T00:00:00Z`) - Date.parse(`${FIRST_DAY}T00:00:00Z`)) / DAY_MS) + 1;

/** Validate the admin form's knobs. Never throws; the caller turns error into a 400. */
export function validDailyGameConfig(raw) {
  const body = raw ?? {};
  const num = (key) => (body[key] === '' || body[key] == null ? DAILY_GAME_DEFAULTS[key] : Number(body[key]));
  const pointsPerWord = num('pointsPerWord');
  const wordsPerDay = num('wordsPerDay');
  const streakBonus = num('streakBonus');
  const streakEvery = num('streakEvery');
  if (!Number.isInteger(pointsPerWord) || pointsPerWord < 1 || pointsPerWord > POINTS_PER_WORD_MAX) {
    return { error: `Points per word must be a whole number from 1 to ${POINTS_PER_WORD_MAX}.` };
  }
  if (!Number.isInteger(wordsPerDay) || wordsPerDay < 1 || wordsPerDay > LEVELS.length) {
    return { error: 'Words paid a day must be 1, 2 or 3.' };
  }
  if (!Number.isInteger(streakBonus) || streakBonus < 0 || streakBonus > STREAK_BONUS_MAX) {
    return { error: `The streak bonus must be a whole number from 0 (none) to ${STREAK_BONUS_MAX}.` };
  }
  if (!Number.isInteger(streakEvery) || streakEvery < STREAK_EVERY_MIN || streakEvery > STREAK_EVERY_MAX) {
    return { error: `Pay the streak bonus every ${STREAK_EVERY_MIN} to ${STREAK_EVERY_MAX} days.` };
  }
  return { config: { pointsPerWord, wordsPerDay, streakBonus, streakEvery } };
}

/** A program's config with the defaults under it. */
export const gameConfig = (program) => ({ ...DAILY_GAME_DEFAULTS, ...(program?.config ?? {}) });

/**
 * What a claim should pay, given Anagram Jam's word on the day (`result`) and
 * the levels already paid that day (`paid`). Pure, so the rules are testable
 * without a database; award_game_word re-checks once-only and the day's limit
 * under a lock, so a stale `paid` can only make this ask for too much, never
 * get it.
 *
 *   · a word pays when Anagram Jam says it was GOT (solved === true) — not
 *     merely finished — at most `wordsPerDay` words a day, easy first;
 *   · the streak bonus pays when the streak Anagram Jam reports reached a
 *     multiple of `streakEvery` ON THIS DAY (its lastDay is this day), once.
 *     A streak there counts days the student finished a word, got or not, and
 *     only days played inside WeRewards, since the stand-in id is only used here.
 */
export function paymentsFor({ result, config, paid = [] }) {
  const cfg = { ...DAILY_GAME_DEFAULTS, ...(config ?? {}) };
  const done = new Set(paid);
  const day = result?.day;
  const number = Number.isInteger(result?.number) ? result.number : (isDay(day) ? jamNumber(day) : null);
  const words = Array.isArray(result?.words) ? result.words : [];
  const got = LEVELS.filter((level) => words.some((w) => w && w.level === level && w.solved === true));
  const room = Math.max(0, cfg.wordsPerDay - LEVELS.filter((l) => done.has(l)).length);
  const out = got
    .filter((level) => !done.has(level))
    .slice(0, room)
    .map((level) => ({
      level,
      points: cfg.pointsPerWord,
      reason: `Daily Jam${number ? ` #${number}` : ''}, ${LETTERS[level]}-letter word`,
    }));

  const streak = result?.streak;
  const current = Number(streak?.current);
  if (cfg.streakBonus > 0 && !done.has('streak') && streak?.lastDay === day
      && Number.isInteger(current) && current > 0 && current % cfg.streakEvery === 0) {
    out.push({ level: 'streak', points: cfg.streakBonus, reason: `Daily Jam ${current}-day streak` });
  }
  return out;
}

/** Shape-check Anagram Jam's reply, so nothing malformed is ever paid for. */
function validResult(body, day) {
  return body && body.status === 'ok' && body.day === day && Array.isArray(body.words)
    && body.words.every((w) => w && LEVELS.includes(w.level) && (w.solved === null || typeof w.solved === 'boolean'));
}

/**
 * Ask Anagram Jam how this player did on `day`. Resolves to its reply
 * ({ day, number, words: [{ level, solved, tries, ms }], streak }), or throws an
 * Error with code GAME_UNREACHABLE: no answer within 3 seconds, an answer that
 * is not a 200, or one that does not look like a Daily Jam.
 */
export async function fetchDailyResult({ playerId, day, fetchImpl = fetch, now = Date.now(), base = anagramJamUrl() }) {
  const url = `${base}/partners/werewards/v1/daily?player=${encodeURIComponent(playerId)}&day=${encodeURIComponent(day)}`;
  const fail = (why) => Object.assign(new Error(`GAME_UNREACHABLE: ${why}`), { code: 'GAME_UNREACHABLE' });
  let res;
  try {
    res = await fetchImpl(url, {
      headers: { Accept: 'application/json', ...signedHeaders({ playerId, day, now }) },
      signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
    });
  } catch (err) {
    throw fail(err?.name === 'TimeoutError' ? 'no answer in 3s' : (err?.message ?? 'fetch failed'));
  }
  // 401 is the one worth shouting about: it means the two servers' secrets
  // disagree, and EVERY claim will fail until someone fixes the config.
  if (res.status === 401) throw fail('401 from Anagram Jam: ANAGRAM_JAM_SECRET does not match its WEREWARDS_SECRET');
  if (!res.ok) throw fail(`HTTP ${res.status}`);
  const body = await res.json().catch(() => null);
  if (!validResult(body, day)) throw fail('a reply that is not a Daily Jam');
  return body;
}

/**
 * The live Daily Jam program, or null. One active row per kind (039's index),
 * and the dates applied here, as activeSignupProgram does, so the admin tab can
 * show a finished program still switched on while it quietly stops paying.
 */
export async function activeGameProgram() {
  const { data, error } = await supabaseAdmin
    .from('incentives')
    .select('id, name, active, starts_at, ends_at, budget_points, spent_points, config')
    .eq('kind', 'daily_game')
    .eq('active', true)
    .limit(1);
  if (error) throw error;
  const row = data?.[0];
  if (!row) return null;
  const now = Date.now();
  if (row.starts_at && new Date(row.starts_at).getTime() > now) return null;
  if (row.ends_at && new Date(row.ends_at).getTime() <= now) return null;
  return row;
}

/** Whether the program's budget can no longer pay even one word. */
export function budgetSpent(program) {
  if (!program || program.budget_points == null) return false;
  return (program.spent_points ?? 0) + gameConfig(program).pointsPerWord > program.budget_points;
}

/** What was paid for one student's day: { paid: [levels], points }. */
export async function paidForDay(userId, day) {
  const { data, error } = await supabaseAdmin
    .from('game_awards')
    .select('level, points')
    .eq('user_id', userId)
    .eq('game', 'anagram_jam')
    .eq('day', day);
  if (error) throw error;
  const rows = data ?? [];
  return { paid: rows.map((r) => r.level), points: rows.reduce((sum, r) => sum + (r.points ?? 0), 0) };
}

/**
 * What Home's card needs, for GET /api/me/tier: null when there is no game to
 * show (no live program, or the secrets are not set), else the program's
 * numbers and what this student has been paid for `day`. From our own rows
 * only, so opening Home never waits on Anagram Jam.
 */
export async function studentDailyGame(userId, day) {
  try {
    if (!anagramJamReady()) return null;
    const program = await activeGameProgram();
    if (!program) return null;
    const cfg = gameConfig(program);
    const today = await paidForDay(userId, day);
    return {
      day,
      number: jamNumber(day),
      pointsPerWord: cfg.pointsPerWord,
      wordsPerDay: cfg.wordsPerDay,
      streakBonus: cfg.streakBonus,
      streakEvery: cfg.streakEvery,
      paid: today.paid,
      points: today.points,
      paused: budgetSpent(program),
    };
  } catch (err) {
    // A missing card is survivable where a 500 on Home is not: this is the
    // same promise studentBonusWindow makes about the banner.
    console.warn(`[anagram-jam] card read failed: ${err?.message ?? err}`);
    return null;
  }
}

/**
 * Claim a day: ask Anagram Jam, pay what is owed, say what happened.
 * Resolves to { awarded, paid, points, words, number, streak, paused }:
 * `awarded` is what THIS claim paid. Throws GAME_UNREACHABLE (see
 * fetchDailyResult); every other refusal is in the result rather than thrown,
 * because a claim that pays nothing is not an error.
 */
export async function claimDailyGame({ userId, day, program, fetchImpl = fetch }) {
  const playerId = playerIdFor(userId);
  const result = await fetchDailyResult({ playerId, day, fetchImpl });
  const cfg = gameConfig(program);
  const before = await paidForDay(userId, day);
  const owed = paymentsFor({ result, config: cfg, paid: before.paid });

  let awarded = 0;
  let paused = false;
  let off = false;
  for (const pay of owed) {
    const { data, error } = await supabaseAdmin.rpc('award_game_word', {
      p_user_id: userId,
      p_day: day,
      p_level: pay.level,
      p_points: pay.points,
      p_incentive_id: program.id,
      p_words_per_day: cfg.wordsPerDay,
      p_reason: pay.reason,
    });
    if (error) {
      const msg = String(error.message ?? '');
      // An empty budget pauses the points, not the game: what fitted is paid,
      // the rest stays unpaid (and unrecorded) for when the budget is raised.
      if (msg.includes('GRANT_BUDGET_EXHAUSTED')) { paused = true; break; }
      if (msg.includes('GAME_OFF')) { off = true; break; }
      throw error;
    }
    awarded += Number(data) || 0;
  }

  const after = awarded ? await paidForDay(userId, day) : before;
  return {
    awarded,
    day,
    number: Number.isInteger(result.number) ? result.number : jamNumber(day),
    paid: after.paid,
    points: after.points,
    words: result.words.map((w) => ({ level: w.level, solved: w.solved })),
    streak: { current: Number(result.streak?.current) || 0, best: Number(result.streak?.best) || 0 },
    // `program` was read before this claim paid anything, so count what it paid
    paused: paused || budgetSpent({ ...program, spent_points: (program.spent_points ?? 0) + awarded }),
    off,
  };
}
