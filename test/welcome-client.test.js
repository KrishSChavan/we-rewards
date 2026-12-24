// First run in the student app: the iPhone notification question, then the
// tutorial. Sliced out of public/student/app.js and run against fakes, the way
// earn-code-client.test.js does it, because app.js is a browser script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const read = (p) => readFileSync(fileURLToPath(new URL(`../${p}`, import.meta.url)), 'utf8');
const src = read('public/student/app.js');
function block(a, b) {
  const from = src.indexOf(a);
  const to = src.indexOf(b, from + 1);
  assert.ok(from > 0 && to > from, `landmark moved in app.js, re-anchor this test: ${a}`);
  return src.slice(from, to);
}
const welcome = block('const TOUR_SEEN_PREFIX', '/* ---------- add-to-home-screen: account entry point');
const native = block('let nativePerm = null;', '/* ---------- account: the deal-alerts switch');

function app({ inApp = true, perm = 'prompt', answer = 'granted', serverPush = true, seen = false, device = {} } = {}) {
  const log = [];
  const state = { perm, spotOpen: false, uid: 'u1' };
  const push = {
    addListener(name, fn) { (push.on ??= {})[name] = fn; },
    checkPermissions: async () => ({ receive: state.perm }),
    requestPermissions: async () => { log.push('prompt'); state.perm = answer; return { receive: answer }; },
    register: async () => { log.push('register'); push.on.registration({ value: 'ab'.repeat(32) }); },
  };
  const api = new Function('log', 'state', 'push', 'inApp', 'serverPush', 'seen', 'device', `
    // The splash has gone; everything else is closed, except the spot on demand.
    const $ = (id) => id === 'splash' ? null
      : { hidden: id !== 'vendor' || !state.spotOpen, scrollIntoView() {} };
    const document = { hidden: false, querySelector: () => null };
    const localStorage = { getItem: (k) => device[k] ?? null, setItem: (k, v) => { device[k] = v; }, removeItem: (k) => { delete device[k]; } };
    const location = { origin: 'https://we-rewards.com' };
    const TOUR_STEPS = []; const TAB = { home: 0 }; let activeTab = 0, toastShowing = false, pendingTap = null, pendingDealLink = null;
    let dealAlertsOn = true, pushReady = false, pushFailNote = '';
    const setTimeout = (fn, ms) => globalThis.setTimeout(fn, ms > 5000 ? 5000 : 1);
    const nativePlugins = () => inApp ? { PushNotifications: push, WeRewardsNative: { pushEnvironment: async () => ({ sandbox: false }) } } : null;
    const authFetch = async (path) => { log.push(path); return { ok: true, json: async () => ({ ios: serverPush, endpoint: 'E' }) }; };
    const showToast = (t) => log.push('toast: ' + t);
    const setDealsToggle = () => {}, syncDealAlertUi = () => {}, pushErrorNote = String, readSpotParam = () => null, queueSpot = () => {}, openDealsSheet = () => {};
    const sb = { auth: { getUser: async () => ({ data: { user: { user_metadata: { tour_seen: seen } } } }), updateUser: async (u) => { log.push('account: ' + JSON.stringify(u.data)); } } };
    const window = { Tour: { start(steps, done) { log.push('tour'); state.done = done; return true; }, stop() { log.push('tour down'); } } };
    ${welcome}
    ${native}
    wireNativePush();
    return { runWelcome, stopWelcome, initNativePush };
  `)(log, state, push, inApp, serverPush, seen, device);
  return { ...api, log, state, device, open: () => api.runWelcome({ user: { id: 'u1' } }, []) };
}
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

test('in the iPhone app the notification question comes first, then the tutorial', { timeout: 5000 }, async () => {
  const a = app();
  await a.open();
  assert.deepEqual(a.log, ['/api/me/push/public-key', 'prompt', 'register', '/api/me/push/subscribe-ios', 'tour']);
});

test('saying no gets a toast naming the way back, and nothing is registered', { timeout: 5000 }, async () => {
  const a = app({ answer: 'denied' });
  await a.open();
  const toast = a.log.find((l) => l.startsWith('toast'));
  assert.match(toast, /Account → Deal alerts/);
  assert.ok(!a.log.includes('register'));
  assert.equal(a.log.at(-1), 'tour');
});

test('no prompt when the server cannot send, when already answered, or in a browser', { timeout: 5000 }, async () => {
  for (const opts of [{ serverPush: false }, { perm: 'denied' }, { perm: 'granted' }, { inApp: false }]) {
    const a = app(opts);
    await a.open();
    assert.ok(!a.log.includes('prompt'), JSON.stringify(opts));
    assert.ok(!a.log.some((l) => l.startsWith('toast')), JSON.stringify(opts));
    assert.equal(a.log.at(-1), 'tour');
  }
});

test('the tutorial is shown once per account and once per device', { timeout: 5000 }, async () => {
  const a = app({ inApp: false });
  await a.open();
  await a.open();                                    // render() re-runs on every token refresh
  assert.equal(a.log.filter((l) => l === 'tour').length, 1);
  a.state.done();
  assert.ok(a.log.includes('account: {"tour_seen":true}'));
  const sameDevice = app({ inApp: false, device: a.device });
  await sameDevice.open();
  const otherDevice = app({ inApp: false, seen: true });
  await otherDevice.open();
  assert.ok(!sameDevice.log.includes('tour') && !otherDevice.log.includes('tour'));
});

test('it waits for a quiet Home, and signing out cancels it', { timeout: 5000 }, async () => {
  const a = app({ inApp: false });
  a.state.spotOpen = true;
  const p = a.open();
  await wait(20);
  assert.ok(!a.log.includes('tour'));
  a.state.spotOpen = false;
  await p;
  assert.ok(a.log.includes('tour'));

  const b = app({ inApp: false });
  b.state.spotOpen = true;
  const q = b.open();
  await wait(10);
  b.stopWelcome();
  b.state.spotOpen = false;
  await q;
  assert.ok(!b.log.includes('tour'));
});

test('notifications switched off in iOS Settings take the phone off the server', { timeout: 5000 }, async () => {
  const a = app({ perm: 'granted' });
  await a.initNativePush();
  assert.equal(a.device['wr-ios-push-endpoint'], 'E');
  a.state.perm = 'denied';
  await a.initNativePush();
  assert.equal(a.log.at(-1), '/api/me/push/unsubscribe');
  assert.equal('wr-ios-push-endpoint' in a.device, false);
});

test('every tutorial step points at something that exists, in few words', () => {
  const html = read('public/student/index.html');
  const steps = new Function(`${block('const TOUR_STEPS', 'const TOUR_SEEN_PREFIX')}; return TOUR_STEPS;`)();
  assert.ok(steps.length >= 5);
  for (const s of steps) {
    const id = /^#([\w-]+)/.exec(s.target)?.[1];
    if (id) assert.ok(html.includes(`id="${id}"`), s.target);
    else assert.ok(html.includes(`data-tab="${/data-tab="(\d)"/.exec(s.target)[1]}"`), s.target);
    assert.ok(s.text.length <= 90, `${s.title} is too long`);
  }
  assert.ok(html.indexOf('/tour.js') > 0 && html.indexOf('/tour.js') < html.indexOf('src="/app.js"'));
  assert.match(read('public/student/sw.js'), /const SHELL = .*'\/tour\.js'/);
});

test('the native half and the page agree on names', () => {
  const swift = read('ios/App/App/WeRewardsNativePlugin.swift');
  assert.match(swift, /jsName = "WeRewardsNative"/);
  for (const m of ['signInWithApple', 'openSettings', 'pushEnvironment']) {
    assert.ok(swift.includes(`CAPPluginMethod(name: "${m}"`), m);
    assert.ok(src.includes(m), m);
  }
  const ent = read('ios/App/App/App.entitlements');
  assert.match(ent, /com\.apple\.developer\.applesignin/);
  assert.match(ent, /aps-environment/);
});
