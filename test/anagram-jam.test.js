// Unit tests for the Daily Jam (migration-071, src/lib/anagram-jam.js): the
// launch token and the signed call Anagram Jam checks, the stand-in id, which
// days can be claimed, what a claim pays, and how a reply from Anagram Jam is
// checked before anything is paid for it. All decide before any query runs.
//
// The money rules are the part to be paranoid about. paymentsFor decides what
// a claim asks award_game_word to pay, and award_game_word only re-checks
// once-only and the day's limit — so a word paid that Anagram Jam never said
// was GOT would be decided here.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  DAILY_GAME_DEFAULTS, FIRST_DAY, TOKEN_SECONDS, keyFor, playerIdFor, boardName, launchToken, launchUrl,
  signedHeaders, dayIsClaimable, isDay, jamNumber, validDailyGameConfig, paymentsFor, fetchDailyResult,
  budgetSpent, utcDay,
} from '../src/lib/anagram-jam.js';
import { validIncentive } from '../src/routes/admin.js';

const SECRET = 'test-shared-secret-that-is-long-enough-0123456789';
const PLAYER_KEY = 'test-player-key-that-is-long-enough-0123456789';
const USER = '5f3c1b9e-2a7d-4c8e-9b1f-0a2b3c4d5e6f';

const fromB64url = (s) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
const decode = (token) => {
  const [h, p, sig] = token.split('.');
  return { header: JSON.parse(fromB64url(h)), claims: JSON.parse(fromB64url(p)), signed: `${h}.${p}`, sig: fromB64url(sig) };
};

/* ---------- the stand-in id ---------- */

describe('playerIdFor', () => {
  test('is "wr_" and 22 url-safe characters', () => {
    assert.match(playerIdFor(USER, PLAYER_KEY), /^wr_[A-Za-z0-9_-]{22}$/);
  });

  test('is the same for the same student, always, and different for another', () => {
    assert.equal(playerIdFor(USER, PLAYER_KEY), playerIdFor(USER, PLAYER_KEY));
    assert.notEqual(playerIdFor(USER, PLAYER_KEY), playerIdFor('11111111-2222-3333-4444-555555555555', PLAYER_KEY));
  });

  test('depends on the key, so Anagram Jam (which never has it) cannot work back to the student', () => {
    assert.notEqual(playerIdFor(USER, PLAYER_KEY), playerIdFor(USER, `${PLAYER_KEY}x`));
    assert.ok(!playerIdFor(USER, PLAYER_KEY).includes(USER.slice(0, 8)));
  });

  test('refuses to make one without a key rather than hash with an empty one', () => {
    assert.throws(() => playerIdFor(USER, ''), /ANAGRAM_JAM_PLAYER_KEY/);
  });
});

/* ---------- the leaderboard name ---------- */

describe('boardName', () => {
  test('is the first name only', () => {
    assert.equal(boardName({ name: 'Krish Chavan', email: 'kc@psu.edu' }), 'Krish');
    assert.equal(boardName({ name: 'Ana', email: 'x@psu.edu' }), 'Ana');
  });

  test('never sends a name that is really the email address', () => {
    // POST /api/me/accept-terms stores the email's local part as the name when
    // the provider gave none (see reviewAuthorName).
    assert.equal(boardName({ name: 'abc1234', email: 'abc1234@psu.edu' }), '');
    assert.equal(boardName({ name: 'krish@gmail.com', email: 'krish@gmail.com' }), '');
    assert.equal(boardName({ name: '', email: 'x@psu.edu' }), '');
    assert.equal(boardName({}), '');
  });
});

/* ---------- the launch token ---------- */

describe('launchToken', () => {
  const now = Date.UTC(2026, 10, 18, 15, 0, 0);
  const token = launchToken({ playerId: 'wr_abcdefghijklmnopqrstuv', name: 'Krish', origin: 'https://we-rewards.com', now, secret: SECRET });
  const t = decode(token);

  test('is an HS256 JWT for Anagram Jam, from WeRewards, naming the stand-in id', () => {
    assert.deepEqual(t.header, { alg: 'HS256', typ: 'JWT' });
    assert.equal(t.claims.iss, 'werewards');
    assert.equal(t.claims.aud, 'anagramjam');
    assert.equal(t.claims.sub, 'wr_abcdefghijklmnopqrstuv');
    assert.equal(t.claims.name, 'Krish');
    assert.equal(t.claims.origin, 'https://we-rewards.com');
  });

  test('lasts ten minutes', () => {
    assert.equal(t.claims.iat, Math.floor(now / 1000));
    assert.equal(t.claims.exp - t.claims.iat, TOKEN_SECONDS);
    assert.equal(TOKEN_SECONDS, 600);
  });

  test('carries no email and no WeRewards id', () => {
    assert.deepEqual(Object.keys(t.claims).sort(), ['aud', 'exp', 'iat', 'iss', 'name', 'origin', 'sub']);
    assert.ok(!token.includes(USER));
  });

  test('is signed with the launch key made from the secret, and with nothing else', () => {
    const mac = (key) => crypto.createHmac('sha256', key).update(t.signed).digest();
    assert.deepEqual(t.sig, mac(keyFor(SECRET, 'launch')));
    // Not the raw secret, and not the key the server-to-server calls use: a
    // signature made for one of them must never pass as the other.
    assert.notDeepEqual(t.sig, mac(SECRET));
    assert.notDeepEqual(t.sig, mac(keyFor(SECRET, 'partner')));
  });

  test('leaves the name out when there is none to send', () => {
    const bare = decode(launchToken({ playerId: 'wr_abcdefghijklmnopqrstuv', name: '', now, secret: SECRET }));
    assert.equal('name' in bare.claims, false);
  });

  test('rides after the # in the frame address, so it reaches no server log', () => {
    assert.equal(launchUrl('a.b.c', 'https://www.anagramjam.com'), 'https://www.anagramjam.com/daily/?embed=werewards#wr=a.b.c');
  });

  test('refuses to sign without a secret', () => {
    assert.throws(() => launchToken({ playerId: 'wr_x', now, secret: '' }), /ANAGRAM_JAM_SECRET/);
  });
});

/* ---------- the signed server-to-server call ---------- */

describe('signedHeaders', () => {
  const now = Date.UTC(2026, 10, 18, 15, 0, 0);
  const h = signedHeaders({ playerId: 'wr_abcdefghijklmnopqrstuv', day: '2026-11-18', now, secret: SECRET });

  test('is the time in seconds, and v1= and a hex HMAC of the time and the question', () => {
    assert.equal(h['X-WR-Timestamp'], String(Math.floor(now / 1000)));
    const expected = crypto.createHmac('sha256', keyFor(SECRET, 'partner'))
      .update(`${h['X-WR-Timestamp']}\ndaily\nwr_abcdefghijklmnopqrstuv\n2026-11-18`).digest('hex');
    assert.equal(h['X-WR-Signature'], `v1=${expected}`);
  });

  test('is good for one player and one day only', () => {
    const other = (o) => signedHeaders({ playerId: 'wr_abcdefghijklmnopqrstuv', day: '2026-11-18', now, secret: SECRET, ...o })['X-WR-Signature'];
    assert.notEqual(other({ day: '2026-11-19' }), h['X-WR-Signature']);
    assert.notEqual(other({ playerId: 'wr_bbcdefghijklmnopqrstuv' }), h['X-WR-Signature']);
    assert.notEqual(other({ now: now + 1000 }), h['X-WR-Signature']);
  });
});

/* ---------- days ---------- */

describe('which days can be claimed', () => {
  const now = Date.UTC(2026, 10, 18, 12, 0, 0);

  test('the server’s date and the one either side, because a Daily Jam goes by the student’s own date', () => {
    for (const day of ['2026-11-17', '2026-11-18', '2026-11-19']) assert.equal(dayIsClaimable(day, now), true, day);
  });

  test('nothing older or newer, so a month of words cannot be saved up for a program starting', () => {
    for (const day of ['2026-11-16', '2026-11-20', '2026-10-01']) assert.equal(dayIsClaimable(day, now), false, day);
  });

  test('nothing before Daily Jam #1, and nothing that is not a real date', () => {
    assert.equal(dayIsClaimable('2026-10-27', Date.UTC(2026, 9, 28, 12)), false);
    for (const bad of ['2026-02-30', '2026-11-18T00:00', '18/11/2026', '', null, undefined, 20261118, '2026-1-18']) {
      assert.equal(dayIsClaimable(bad, now), false, String(bad));
    }
  });

  test('isDay and utcDay agree on what a date is', () => {
    assert.equal(isDay('2026-11-18'), true);
    assert.equal(isDay('2026-02-29'), false);
    assert.equal(utcDay(Date.UTC(2026, 10, 18, 23, 59)), '2026-11-18');
  });

  test('Daily Jam #1 was 2026-10-28, and the number counts up a day at a time', () => {
    assert.equal(FIRST_DAY, '2026-10-28');
    assert.equal(jamNumber('2026-10-28'), 1);
    assert.equal(jamNumber('2026-11-18'), 22);
  });
});

/* ---------- the admin form ---------- */

describe('validDailyGameConfig', () => {
  test('an empty config is the documented defaults: 1 a word, all three words, +5 every 7 days', () => {
    assert.deepEqual(validDailyGameConfig({}).config, DAILY_GAME_DEFAULTS);
    assert.deepEqual(DAILY_GAME_DEFAULTS, { pointsPerWord: 1, wordsPerDay: 3, streakBonus: 5, streakEvery: 7 });
  });

  test('form strings are read as numbers', () => {
    assert.deepEqual(validDailyGameConfig({ pointsPerWord: '2', wordsPerDay: '1', streakBonus: '0', streakEvery: '14' }).config,
      { pointsPerWord: 2, wordsPerDay: 1, streakBonus: 0, streakEvery: 14 });
  });

  test('everything out of range, or not a whole number, is refused with a sentence', () => {
    const bad = [
      { pointsPerWord: 0 }, { pointsPerWord: 11 }, { pointsPerWord: 1.5 }, { pointsPerWord: 'x' },
      { wordsPerDay: 0 }, { wordsPerDay: 4 },
      { streakBonus: -1 }, { streakBonus: 51 },
      { streakEvery: 1 }, { streakEvery: 61 },
    ];
    for (const raw of bad) assert.ok(validDailyGameConfig(raw).error, JSON.stringify(raw));
  });
});

describe('validIncentive, for the Daily Jam', () => {
  const GAME = { kind: 'daily_game', name: 'Daily Jam', budgetPoints: '1500', config: {} };

  test('a program with a budget is accepted', () => {
    const out = validIncentive(GAME);
    assert.equal(out.error, undefined);
    assert.equal(out.row.kind, 'daily_game');
    assert.equal(out.row.budget_points, 1500);
    assert.deepEqual(out.row.config, DAILY_GAME_DEFAULTS);
  });

  test('a program without a budget is refused: it pays every student every day it is on', () => {
    assert.match(validIncentive({ ...GAME, budgetPoints: '' }).error, /needs a budget/);
  });

  test('an edit is checked as the row it is, not the kind the form sent', () => {
    assert.match(validIncentive({ ...GAME, kind: 'referral', budgetPoints: '' }, { existingKind: 'daily_game' }).error, /needs a budget/);
  });
});

/* ---------- what a claim pays ---------- */

const day = '2026-11-18';
const result = (words, streak = { current: 1, best: 1, lastDay: day }) => ({
  status: 'ok', day, number: 22,
  words: ['easy', 'medium', 'hard'].map((level) => ({ level, solved: words[level] ?? null })),
  streak,
});

describe('paymentsFor', () => {
  test('nothing finished, nothing paid', () => {
    assert.deepEqual(paymentsFor({ result: result({}), config: DAILY_GAME_DEFAULTS }), []);
  });

  test('a word pays only when Anagram Jam says it was GOT, not merely finished', () => {
    const out = paymentsFor({ result: result({ easy: true, medium: false, hard: null }), config: DAILY_GAME_DEFAULTS });
    assert.deepEqual(out, [{ level: 'easy', points: 1, reason: 'Daily Jam #22, 5-letter word' }]);
  });

  test('every word got pays, easy to hard, at the program’s points', () => {
    const out = paymentsFor({ result: result({ easy: true, medium: true, hard: true }), config: { ...DAILY_GAME_DEFAULTS, pointsPerWord: 2 } });
    assert.deepEqual(out.map((p) => [p.level, p.points]), [['easy', 2], ['medium', 2], ['hard', 2]]);
    assert.equal(out[2].reason, 'Daily Jam #22, 9-letter word');
  });

  test('a word paid already is not asked for again', () => {
    const out = paymentsFor({ result: result({ easy: true, hard: true }), config: DAILY_GAME_DEFAULTS, paid: ['easy'] });
    assert.deepEqual(out.map((p) => p.level), ['hard']);
  });

  test('one word a day: the first word got, and nothing after it', () => {
    const cfg = { ...DAILY_GAME_DEFAULTS, wordsPerDay: 1 };
    assert.deepEqual(paymentsFor({ result: result({ medium: true, hard: true }), config: cfg }).map((p) => p.level), ['medium']);
    assert.deepEqual(paymentsFor({ result: result({ easy: true, medium: true }), config: cfg, paid: ['easy'] }), []);
  });

  test('the streak bonus pays on the day the streak reaches a multiple of the period, once', () => {
    const at7 = { current: 7, best: 7, lastDay: day };
    const bonus = (r, paid = [], cfg = DAILY_GAME_DEFAULTS) => paymentsFor({ result: r, config: cfg, paid }).filter((p) => p.level === 'streak');
    assert.deepEqual(bonus(result({ easy: false }, at7)), [{ level: 'streak', points: 5, reason: 'Daily Jam 7-day streak' }],
      'a streak counts a day a word was finished, got or not');
    assert.deepEqual(bonus(result({ easy: true }, { current: 14, best: 14, lastDay: day })).length, 1);
    assert.deepEqual(bonus(result({ easy: true }, at7), ['streak']), [], 'once');
    assert.deepEqual(bonus(result({ easy: true }, { current: 8, best: 8, lastDay: day })), [], 'not between');
    assert.deepEqual(bonus(result({ easy: true }, { current: 7, best: 7, lastDay: '2026-11-17' })), [],
      'not when the streak reached 7 on another day');
    assert.deepEqual(bonus(result({ easy: true }, at7), [], { ...DAILY_GAME_DEFAULTS, streakBonus: 0 }), [], 'not when switched off');
    assert.deepEqual(bonus(result({ easy: true }, { current: 6, best: 6, lastDay: day }), [], { ...DAILY_GAME_DEFAULTS, streakEvery: 3 }).length, 1);
  });

  test('the streak bonus is not a word, so a limit of one word still pays it', () => {
    const out = paymentsFor({ result: result({ easy: true, medium: true }, { current: 7, best: 7, lastDay: day }), config: { ...DAILY_GAME_DEFAULTS, wordsPerDay: 1 } });
    assert.deepEqual(out.map((p) => p.level), ['easy', 'streak']);
  });

  test('a malformed reply pays nothing', () => {
    for (const bad of [null, {}, { day, words: 'x' }, { day, words: [{ level: 'easy', solved: 'yes' }] }, { day, words: [{ level: 'bonus', solved: true }] }]) {
      assert.deepEqual(paymentsFor({ result: bad, config: DAILY_GAME_DEFAULTS }), [], JSON.stringify(bad));
    }
  });
});

describe('budgetSpent', () => {
  test('true once the budget cannot pay one more word', () => {
    assert.equal(budgetSpent({ budget_points: 100, spent_points: 99, config: {} }), false);
    assert.equal(budgetSpent({ budget_points: 100, spent_points: 100, config: {} }), true);
    assert.equal(budgetSpent({ budget_points: 100, spent_points: 99, config: { pointsPerWord: 2 } }), true);
    assert.equal(budgetSpent({ budget_points: null, spent_points: 5000, config: {} }), false);
  });
});

/* ---------- asking Anagram Jam ---------- */

describe('fetchDailyResult', () => {
  const ok = { status: 'ok', day, number: 22, words: [{ level: 'easy', solved: true, tries: 1, ms: 9000 }, { level: 'medium', solved: null }, { level: 'hard', solved: null }], streak: { current: 1, best: 1, lastDay: day } };
  const reply = (status, body) => async (url, init) => {
    reply.last = { url, init };
    return { ok: status >= 200 && status < 300, status, json: async () => body };
  };
  const withSecret = async (fn) => {
    const before = process.env.ANAGRAM_JAM_SECRET;
    process.env.ANAGRAM_JAM_SECRET = SECRET;
    try { return await fn(); } finally {
      if (before === undefined) delete process.env.ANAGRAM_JAM_SECRET; else process.env.ANAGRAM_JAM_SECRET = before;
    }
  };

  test('asks for that player’s day, signed', () => withSecret(async () => {
    const body = await fetchDailyResult({ playerId: 'wr_abcdefghijklmnopqrstuv', day, fetchImpl: reply(200, ok), base: 'https://aj.example' });
    assert.deepEqual(body, ok);
    assert.equal(reply.last.url, 'https://aj.example/partners/werewards/v1/daily?player=wr_abcdefghijklmnopqrstuv&day=2026-11-18');
    assert.match(reply.last.init.headers['X-WR-Signature'], /^v1=[0-9a-f]{64}$/);
    assert.match(reply.last.init.headers['X-WR-Timestamp'], /^\d{10}$/);
  }));

  test('a 401 says the two secrets disagree, because every claim fails until that is fixed', () => withSecret(async () => {
    await assert.rejects(
      fetchDailyResult({ playerId: 'wr_abcdefghijklmnopqrstuv', day, fetchImpl: reply(401, { status: 'unauthorized' }), base: 'https://aj.example' }),
      (err) => err.code === 'GAME_UNREACHABLE' && /does not match/.test(err.message),
    );
  }));

  test('no answer, a failure, or a reply that is not this day’s Daily Jam is GAME_UNREACHABLE, never a payment', () => withSecret(async () => {
    const cases = [
      async () => { throw new Error('ECONNREFUSED'); },
      reply(503, { status: 'unavailable' }),
      reply(200, { ...ok, day: '2026-11-17' }),
      reply(200, { ...ok, status: 'bad' }),
      reply(200, { ...ok, words: [{ level: 'easy', solved: 'yes' }] }),
      reply(200, null),
    ];
    for (const fetchImpl of cases) {
      await assert.rejects(
        fetchDailyResult({ playerId: 'wr_abcdefghijklmnopqrstuv', day, fetchImpl, base: 'https://aj.example' }),
        (err) => err.code === 'GAME_UNREACHABLE',
      );
    }
  }));
});

/* ---------- the Content-Security-Policy lets the game's frame in, and nothing else ---------- */

describe('the app’s Content-Security-Policy', () => {
  test('frames anagramjam.com (and only it) and still loads nothing else from there', async () => {
    const { app } = await import('../server.js');
    const listener = app.listen(0);
    await new Promise((resolve) => listener.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${listener.address().port}/legal/student-terms-of-service.html`);
      const csp = res.headers.get('content-security-policy') ?? '';
      const directive = (name) => (csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `)) ?? '');
      assert.equal(directive('frame-src'), "frame-src 'self' https://www.anagramjam.com");
      for (const other of ['script-src', 'connect-src', 'img-src', 'style-src', 'default-src']) {
        assert.ok(!directive(other).includes('anagramjam'), `${other} must not mention Anagram Jam`);
      }
    } finally {
      listener.closeAllConnections();
      await new Promise((resolve) => listener.close(resolve));
    }
  });
});

/* ---------- the sheet's links to Anagram Jam itself ---------- */

describe('the sheet’s Open website / Open the app links', () => {
  const html = readFileSync(new URL('../public/student/index.html', import.meta.url), 'utf8');
  const tag = (id) => html.match(new RegExp(`<a id="${id}"[^>]*>`))?.[0] ?? '';

  test('open a new window: a browser keeps WeRewards in its tab, and the iOS app hands them to iOS', () => {
    for (const id of ['jam-site', 'jam-app']) {
      assert.match(tag(id), /target="_blank"/, id);
      assert.match(tag(id), /rel="noopener noreferrer"/, id);
    }
  });

  test('go to the website, and to the App Store page (the app has no link of its own to open)', () => {
    assert.match(tag('jam-site'), /href="https:\/\/www\.anagramjam\.com\/"/);
    assert.match(tag('jam-app'), /href="https:\/\/apps\.apple\.com\/app\/id6828193475"/);
  });

  test('the app link starts hidden: it is iPhone only, and openJamSheet shows it there', () => {
    assert.match(tag('jam-app'), /\shidden[\s>]/);
    assert.doesNotMatch(tag('jam-site'), /\shidden[\s>]/);
  });
});
