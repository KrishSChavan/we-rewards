/* WeRewards — student app
   Home (vendor carousel) → tap a card → vendor screen (points bar with back
   button → your earn code → rewards → item detail modal → redemption code). */

// Tells the boot guard this file parsed and is executing. Keep it the first
// statement: if the browser can't read the syntax below, nothing here runs, the
// guard's timer finds this uncalled and replaces the stuck splash with an
// explanation instead of leaving it spinning. See public/shared/boot-guard.js.
if (window.__wrBooted) window.__wrBooted();

let sb = null;
let allVendors = [];  // every active vendor + this student's balance at each
// Has /api/me/balances landed for this session? allVendors alone can't say: it
// is [] while loading, after a failure, and for a deployment with no spots.
// Only the nav's Map reads it, to say which of those it is (onNavMapTap).
let vendorsLoaded = false;
// What the carousel is actually showing: allVendors when the search box is
// empty, otherwise the matches in rank order. Everything that pages the row —
// the dots, the snap offsets, the "single" class — counts THIS list, never
// allVendors; the lookups-by-id keep using allVendors, because a spot you have
// filtered out of view is still a spot you have points at.
let shownVendors = [];
// Which list the home carousel is showing, when the student has said. null is
// the normal state and means "whatever the data says" — recent spots if there
// are any, recommendations if there are not. Deliberately in memory only, and
// deliberately NOT persisted: it is a way of looking at the row, not a setting,
// the same call spotsFilter makes and for the same reason.
let homeLens = null;        // null | 'recent' | 'recommended'
// Card elements survive filtering, keyed by vendor id. Re-rendering the row
// from HTML on every keystroke would rebuild every card's 4-tile map mosaic —
// 120 <img> for 30 spots — so cards are built once and MOVED instead.
const vendorCards = new Map();
let vendor = null;    // the vendor whose screen is currently open (null on home)
let balance = 0;
let myCodeTimer = null;     // home-screen earn-code refresh loop
let redeemCountdown = null; // redemption-code modal countdown
let selectedItem = null;
// Currency of the code currently on screen, so "Get a new code" mints the same
// kind the student originally chose instead of silently falling back to points.
let redeemPaidWith = null;
// When the live code was painted, for the redeem_code_shown -> _expired/_confirmed
// funnel. Wall-clock is fine here: it only ever feeds an analytics prop.
let redeemShownAt = 0;
let socket = null;          // socket.io connection for live balance pushes
let currentToken = null;    // latest Supabase access token (socket auth)
// The signed-in student's uuid. NOT for identifying them to the server — every
// request carries the token and the server reads the id off that. This is a
// SEED: the Recommended row rolls a per-student, per-day dice for the newer
// spots (see spotRoll), and seeding it on the account is what stops every
// student in town being shown the same newcomer on the same morning.
let currentUserId = null;
let balanceReady = false;   // first balance shown yet? (skip the ticker on load)
let communityPoints = 0;    // cross-vendor wallet (see community-points.md)
let communityReady = false; // first community count shown yet? (same reason)
const tickRaf = new WeakMap(); // per-element requestAnimationFrame id for the counting ticker
let toastTimer = null;
// Is each vendor's `visited` flag all-time truth, or the server's narrower
// stand-in? Mirrored from the balances payload (`visitedKnown`, one value
// repeated on every row). Only the unlock toast reads it — see unlockToast for
// why that one alone cannot live with the doubt. Defaults to FALSE, so a client
// that has not loaded yet, or is talking to a server too old to send the field,
// says nothing rather than guessing.
let visitedAllTime = false;
let activeTab = 0;          // index into TABS (see there)
let vendorOrigin = 0;       // which tab the open vendor screen was entered from
let historyLoaded = false;  // has the history screen fetched at least once?
const paneSlides = {};      // pane id -> its in-flight slide (#vendor, #history-screen), so it can be cut short
let justSignedIn = false;         // true between a Google sign-in and the consent check
let pendingDealLink = null;       // a ?deal=/?deals= notification tap, held until the app is ready
// The storage keys of every boot-time capture live UP HERE, not beside the
// functions that use them, and the reason is a bug that shipped. boot() below is
// an async IIFE that calls capturePunchLink(), captureReferralLink(),
// capturePosterQr() and captureSpotLink() synchronously, while this file is
// still being evaluated. A const declared further down is in its temporal dead
// zone at that moment, so each write threw a ReferenceError that the capture's
// own catch swallowed, AFTER history.replaceState had already stripped the
// parameter from the URL: an invite link or a scanned punch link looked
// captured and was simply gone. test/boot-captures.test.js pins the order.
const PENDING_PUNCH_KEY = 'wrw-pending-punch';   // sessionStorage; the functions are under "pending punch" below
const PENDING_REF_KEY = 'wr-pending-ref';        // localStorage; "referrals" below
// A stashed code the server would refuse anyway (the signup window is far
// shorter than this). Purely so a code can't sit in storage forever.
const PENDING_REF_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const PENDING_QR_KEY = 'wr-pending-qr';          // localStorage; "tracked poster QR" below
const PENDING_QR_TTL_MS = 30 * 24 * 60 * 60 * 1000;
// An NFC tag tap (/t/<ref>, see "NFC tag taps" after readSpotParam) or a ?spot=
// nearby-notification tap (migration-051), held as { spot, install, via } until
// the catalogue can open it; via is 'app' when the native shell caught the tag
// URL itself, the one tap nothing else counts (reportAppTap). It lives in BOTH
// memory and localStorage because the two fail differently: on the web,
// Google's OAuth round trip comes back to the bare origin, so a signed-out
// student's target used to die with the page, and localStorage is what survives
// that; memory covers a browser with site data blocked, where reading
// localStorage THROWS (the v83 note in sw.js) but the same page can still sign
// in and finish.
// The key and TTL sit up here rather than beside their functions for the reason
// the capture keys just above explain: boot() calls captureSpotLink() while this
// file is still evaluating.
const PENDING_TAP_KEY = 'wr-pending-tap';
const PENDING_TAP_TTL_MS = 30 * 60 * 1000;   // outlives a sign-in; short enough that a tap never ambushes next week's visit
let pendingTap = null;
// Consent-gate state (the gate itself is far below, see ensureConsent). It is
// declared up here with the rest of the module's state rather than beside the
// feature because Splash.giveUp() reads consentChecking, and boot() can call
// that synchronously while this file is still evaluating — a `let` declared
// below the boot IIFE would be in its temporal dead zone at that moment and
// throw a ReferenceError out of the very path that exists to handle failure.
let consentOk = false;            // server confirmed agreement to the CURRENT version
let consentChecking = false;      // in-flight guard: auth events can fire in bursts
let consentIsRevision = false;
// Carousel page dots (see renderVendorDots). The window is at most DOT_CAP wide;
// dotStart is its first index, so the row only ever holds DOT_CAP buttons however
// many spots there are.
let dotStart = 0;           // first vendor index shown in the dot window
let dotActive = 0;          // vendor index the carousel is parked on
let dotSnaps = [];          // scrollLeft each card snaps to; [] = needs measuring
let dotsRaf = 0;            // pending sync frame, cancelled on rebuild (cf. tickRaf)
let dotJump = null;         // index a tapped-dot scroll is flying toward, or null
let dotJumpTimer = null;    // backstop for browsers without scrollend
let dotJumpAbort = null;    // drops that jump's listeners in one go, however it ends

const $ = (id) => document.getElementById(id);

// The PWA install nudge — deferred-prompt capture, platform routing, suppression
// rules, the 5 trigger points, and its funnel analytics — lives in
// install-prompt.js → window.InstallPrompt. This file only calls its trigger
// methods at the right moments (redemption / points earned / app open / manual).

/* ---------- client crash reporting ---------- */
// Uncaught errors + promise rejections post to /api/client-error so they land in
// the same error log the operator /admin dashboard reads. Best-effort: attaches
// the auth token if we have a session, never blocks, never throws.
// What the app was doing when it crashed, so /admin shows more than a line
// number: which tab was open, installed-vs-browser, and whether the phone was
// even online. Never allowed to throw — it runs inside the error handler, and a
// failure here would swallow the report it was decorating.
/* ---------- the tab registry ----------
   ONE source of truth for tab order. This used to be three independent
   positional systems that all had to be edited together — a names array for
   crash reports, a `data-tab` attribute the nav's click handler read, and the
   button's DOM index, which setTab used to paint the active state. Adding a tab
   between two existing ones desynced them silently: taps routed to one page
   while the highlight lit a different button.

   TABS is now the order, TAB is the lookup, and NOTHING below may compare
   activeTab against a bare number. The `if (i === 1) loadHistory()` that used
   to sit at the foot of setTab is exactly the bug this prevents: inserting a
   tab ahead of History would not have made History load late, it would have
   stopped History loading at all — historyLoaded is only ever set inside
   loadHistory(), and both background refreshers are gated on it, so the tab
   would have sat on its skeleton forever with no error and no empty state.

   Keep in step with the data-tab attributes in index.html and the .tab-page
   order in #tab-track. Nothing checks this at runtime, so a mismatch fails
   silently: edit all three together.

   History is no longer in here. Its slot in the nav went to the Map, which is
   an action (it opens #map-modal) rather than a tab, so it has no index; and
   History is a screen opened from Account (openHistoryScreen), not a page in
   the track. */
const TABS = ['home', 'spots', 'account'];
const TAB = Object.fromEntries(TABS.map((name, i) => [name, i]));

// Kept for the crash reporter, which wants a name for whatever tab was open.
const TAB_NAMES = TABS;

function crashContext(extra) {
  const ctx = { ...extra };
  try {
    ctx.tab = TAB_NAMES[activeTab] ?? String(activeTab);
    // History opens over Account, so the tab alone would file a crash on it as
    // "account". /admin reads `screen` ahead of `tab`.
    if (historyScreenOpen()) ctx.screen = 'history';
    // The spot screen the student is standing in, if any. A crash on a vendor
    // screen is about that vendor — their rewards, their logo, their card — and
    // without this the operator gets "Student app · spot" and has to guess which
    // of 16 spots it was. null on home, which is the honest answer there.
    if (vendor?.name) ctx.vendor = vendor.name;
    if (vendor?.id) ctx.vendorId = vendor.id;
    ctx.installed = window.matchMedia?.('(display-mode: standalone)')?.matches === true
      || window.navigator.standalone === true;
    ctx.online = navigator.onLine;
    ctx.viewport = `${window.innerWidth}x${window.innerHeight}`;
  } catch { /* report what we have */ }
  return ctx;
}

// Module scope rather than a closure inside installErrorReporter(), because
// boot() files one of these by hand when it finds a script missing (see there).
async function reportClientError(message, stack, context) {
  let auth = {};
  try {
    const { data } = (await sb?.auth?.getSession?.()) ?? {};
    if (data?.session) auth = { Authorization: `Bearer ${data.session.access_token}` };
  } catch { /* not signed in yet */ }
  fetch('/api/client-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth },
    body: JSON.stringify({ source: 'student', message, stack, url: location.pathname, context: crashContext(context) }),
  }).catch(() => {});
}

// An error thrown inside a CROSS-ORIGIN script reaches this handler stripped to
// the bare string "Script error." with line 0, column 0 and no `error` object:
// browsers will not leak another origin's source, and there is no way to opt
// back in from this side. Every script this page loads is same-origin (see the
// block at the foot of index.html), so one of these is never our code — it is a
// content blocker, a Safari extension, or an in-app browser's injected wrapper
// throwing in its own script. The report would carry no message, no file, no
// line and no stack, which in /admin is a row that can only ever be read and
// closed again, so it is dropped instead of filed.
//
// If our own bundles ever move to another origin (a CDN host), their real
// errors would start arriving looking exactly like this — the fix then is
// crossorigin="anonymous" on the tags plus Access-Control-Allow-Origin on the
// responses, NOT loosening the test below.
const isOpaqueCrossOriginError = (e) => /^script error\.?$/i.test(e.message || '') && !e.error;

function installErrorReporter() {
  window.addEventListener('error', (e) => {
    if (isOpaqueCrossOriginError(e)) return;
    reportClientError(e.message || 'error', e.error?.stack, { line: e.lineno, col: e.colno });
  });
  window.addEventListener('unhandledrejection', (e) => reportClientError(String(e.reason?.message || e.reason || 'unhandledrejection'), e.reason?.stack));
}

/* ---------- install-funnel analytics ---------- */
// Best-effort → /api/client-event. Same posture as the crash reporter: attaches
// the auth token when we have a session, never blocks, never throws. keepalive
// so an event fired as the page unloads (e.g. a dismissal) still sends.
function track(event, props) {
  (async () => {
    let auth = {};
    try {
      const { data } = (await sb?.auth?.getSession?.()) ?? {};
      if (data?.session) auth = { Authorization: `Bearer ${data.session.access_token}` };
    } catch { /* not signed in yet — event posts anonymously */ }
    fetch('/api/client-event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...auth },
      body: JSON.stringify({ source: 'student', event, trigger: props?.trigger, props, url: location.pathname }),
      keepalive: true,
    }).catch(() => {});
  })();
}

/* ---------- boot splash ---------- */
// index.html paints #splash before any script runs, so the first frame is
// branded rather than the bare paper page you'd otherwise get while both
// #landing and #app are still hidden. It comes down at exactly one moment: when
// render() (or the consent gate) has settled which screen this visitor belongs
// on. That ordering is the point — hiding it any earlier would flash the landing
// page at someone whose stored session was about to sign them straight in.
const Splash = (() => {
  const MIN_MS = 500;    // a splash that blinks past in 80ms reads as a glitch, not a load
  const MAX_MS = 9000;   // backstop, see armBackstop
  const shownAt = Date.now();
  let leaving = false;
  let backstop = null;

  function hide() {
    const el = $('splash');
    if (leaving || !el) return;   // render() runs again on every token refresh
    leaving = true;
    clearTimeout(backstop);
    setTimeout(() => {
      el.classList.add('is-hiding');
      // Remove it rather than leave a transparent full-screen layer parked over
      // the app, which would swallow every tap. Longer than the 0.55s slide.
      setTimeout(() => el.remove(), 700);
    }, Math.max(0, MIN_MS - (Date.now() - shownAt)));
  }

  // If boot() dies before render() ever runs — /api/public-config down, a
  // vendored script that never arrived — nothing would ever call hide() and the
  // splash would sit there for good. Fall back to the landing page carrying the
  // same message a failed consent check shows.
  function giveUp() {
    if (leaving) return;
    $('landing').hidden = false;
    // A consent check still in flight isn't a failure, just a slow one, and it
    // ends by calling render() itself. Uncover it without claiming it broke.
    if (!consentChecking) {
      $('auth-error').textContent = 'Couldn’t reach WeRewards. Check your connection and try again.';
      $('auth-error').hidden = false;
    }
    hide();
  }

  function armBackstop() {
    backstop = setTimeout(giveUp, MAX_MS);
  }

  // giveUp is exported so boot() can take this exit the moment it KNOWS it can't
  // continue, rather than leaving the student watching the splash for the rest
  // of MAX_MS. Same screen either way, so the two can't drift apart.
  return { hide, armBackstop, giveUp };
})();

// The first network call of the run, and the one every line below it needs.
// WebKit aborts in-flight fetches when the phone locks, the app is backgrounded
// or the connection changes underneath it, and surfaces that as a bare
// `TypeError: Load failed` -- no status, no stack. Unguarded, that rejection
// escaped boot()'s async IIFE as an unhandledrejection: an unattributable
// "Load failed" row in /admin, and a student watching the splash for the full
// 9s backstop before the try-again screen. So: retry once (these are
// overwhelmingly transient), name the step, and give up immediately.
async function loadPublicConfig() {
  let last;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch('/api/public-config');
      // A 5xx from the dyno answers with HTML, and .json() would then throw a
      // parse error naming a stray '<' instead of the status that caused it.
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } catch (err) {
      last = err;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 600));
    }
  }
  throw new Error(`/api/public-config unreachable: ${last?.message || last}`);
}

/* ---------- boot ---------- */

// The globals boot() dereferences without asking first, and the <script> at the
// foot of index.html that defines each. Only these two: the other vendored
// libraries (qrcode, jsQR, Leaflet, socket.io) are reached lazily from a screen
// that opens later, and drawMockQr already drops its block when the encoder
// isn't there. Aborting the whole app because the map library is missing would
// be worse than the missing map.
const BOOT_SCRIPTS = { supabase: '/supabase.js', InstallPrompt: '/install-prompt.js' };

(async function boot() {
  installErrorReporter();
  Splash.armBackstop();            // nothing below this may leave the splash up forever

  // Each <script> on the page is its own fetch, and any one of them can go
  // missing: a dropped connection, a 5xx from the dyno, an extension that
  // blocks it, or a crawler's renderer deciding it has fetched enough for one
  // page (Googlebot does exactly this, which is where the reports of
  // "Cannot read properties of undefined (reading 'createClient')" came from).
  // The global is then simply absent, and the first line below that touches it
  // throws a TypeError naming app.js and never naming the file that actually
  // went missing. Ask up front instead: the log gets the filename, and the
  // student gets the try-again screen now rather than after the 9s backstop.
  const missing = Object.entries(BOOT_SCRIPTS).filter(([g]) => !window[g]).map(([, file]) => file);
  if (missing.length) {
    reportClientError(`boot aborted: ${missing.join(', ')} did not load`);
    Splash.giveUp();
    return;
  }
  capturePunchLink();              // stash a camera-scanned ?punch= link BEFORE anything can navigate it away
  captureReferralLink();           // same, for a friend's ?ref= invite link
  capturePosterQr();               // same, for a printed banner's ?qr= link (migration-050)
  pendingDealLink = captureDealLink();   // same, for a ?deal=/?deals= notification tap
  pendingTap = { spot: captureSpotLink(), install: captureInstallFlag() };   // same, for a tag tap (/t/<ref> lands here as ?spot=&install=) or a ?spot= nearby-spot tap
  mergePending();                  // plus a stash an earlier page left: that is how a tap survives the OAuth round trip
  drawMockQr();                    // landing hero card — paint it before any await, so a slow/failed config fetch never leaves it blank
  // onChange: Chrome hands over the deferred prompt whenever it likes, often
  // after first paint, and that is the moment a dead "Add to Home Screen" row
  // turns into a live one-tap install. Re-ask rather than render it once at boot.
  // collapseAway is a hoisted function declaration, so it exists this early;
  // it is only CALLED later, when the banner's ✕ is pressed.
  InstallPrompt.init({ track, onChange: syncInstallRow, collapse: collapseAway });
  const pub = await loadPublicConfig();
  // Student + vendor apps share this origin and Supabase project, so they MUST
  // use separate auth storage keys — otherwise signing into the vendor terminal
  // overwrites the student's session (and the student then reads the vendor's
  // empty balances as 0). See the vendor terminal's matching 'psu-vendor-auth'.
  applyEmailConfig(pub.emailEnabled);
  // Radius and dwell for the nearby-spots watcher (migration-051). Read here
  // rather than baked into this bundle so they can be retuned from the
  // environment — they are the two numbers most likely to need adjusting once
  // the feature meets a real street.
  applyNearbyConfig(pub.nearby);
  // PKCE on the native shell ONLY. The web keeps the implicit flow it has
  // always used, because switching it would invalidate every session currently
  // held in a student's browser.
  //
  // Native needs PKCE because its OAuth no longer finishes in this WebView: it
  // finishes in a system browser sheet that hands back a one-time code through
  // a deep link (see startOAuth). exchangeCodeForSession then trades that code
  // for a session using a verifier only this page holds, which is the whole
  // point — the code is useless to anything that intercepts the deep link.
  sb = window.supabase.createClient(pub.supabaseUrl, pub.supabaseAnonKey, {
    auth: nativePlugins()
      ? { storageKey: 'psu-student-auth', flowType: 'pkce' }
      : { storageKey: 'psu-student-auth' },
  });
  wireNativeOAuthCallback();
  wireNativePush();

  // A camera-scanned punch link dies in ~90s, but sign-in takes minutes — swap
  // the token for a 10-minute hold right away (no auth needed), then claim it
  // once the session is ready. Fire-and-forget; claiming retries the pieces.
  syncPendingPunchNote();
  showSignupBonusNote(pub.signupBonus);   // must be read BEFORE the account chooser opens
  void securePendingPunchHold();

  document.querySelectorAll('[data-signin]').forEach((b) => b.addEventListener('click', signInWithGoogle));
  document.querySelectorAll('[data-signin-apple]').forEach((b) => b.addEventListener('click', signInWithApple));
  // Vendor path: same auth pool, password credentials (the terminal login).
  $('vendor-signin-toggle').addEventListener('click', () => {
    const form = $('vendor-signin');
    form.hidden = !form.hidden;
    if (!form.hidden) $('vendor-signin-email').focus();
  });
  $('vendor-signin').addEventListener('submit', signInWithPassword);
  $('invite-btn').addEventListener('click', shareInvite);
  $('account-signout').addEventListener('click', async () => {
    await sb.auth.signOut();
    render(null);
  });
  // account → your data: export + delete
  $('account-help').addEventListener('click', openHelpSheet);
  $('help-close').addEventListener('click', closeHelpSheet);
  $('help-done').addEventListener('click', closeHelpSheet);
  $('help-modal').addEventListener('click', (e) => { if (e.target === $('help-modal')) closeHelpSheet(); });
  $('account-export').addEventListener('click', exportMyData);
  // account → link a student email (migration-057)
  $('link-email-btn').addEventListener('click', openLinkSheet);
  $('link-email-close').addEventListener('click', closeLinkSheet);
  $('link-email-send').addEventListener('click', sendLinkCode);
  $('link-email-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendLinkCode(); });
  $('link-code-submit').addEventListener('click', submitLinkCode);
  $('link-code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') submitLinkCode(); });
  // Back to the ADDRESS view rather than straight to a new send: the usual
  // reason a code never arrives is a typo in the address, and this is the only
  // screen where they can see it.
  $('link-code-resend').addEventListener('click', () => {
    $('link-email-heading').textContent = 'Add your student email';
    $('link-email-input').value = linkAddress;
    setLinkStatus('link-email-status', '');
    showLinkView('link-email-start');
    $('link-email-input').focus({ preventScroll: true });
  });
  $('link-merge-confirm').addEventListener('click', confirmMerge);
  $('link-merge-back').addEventListener('click', closeLinkSheet);
  $('link-done').addEventListener('click', closeLinkSheet);
  $('link-manage-done').addEventListener('click', closeLinkSheet);
  $('link-unlink').addEventListener('click', unlinkStudentEmail);
  $('account-delete').addEventListener('click', openDeleteModal);
  $('delete-cancel').addEventListener('click', closeDeleteModal);
  $('delete-close').addEventListener('click', closeDeleteModal);
  $('delete-confirm').addEventListener('click', confirmDelete);
  $('delete-modal').addEventListener('click', (e) => { if (e.target === $('delete-modal')) closeDeleteModal(); });
  // Consent gate. No ✕ and no backdrop-to-dismiss on purpose: Agree or Decline
  // are the only exits, so a stray tap can't skip the gate or delete an account.
  $('consent-terms').addEventListener('change', syncConsentButton);
  $('consent-accept').addEventListener('click', acceptConsent);
  $('consent-decline').addEventListener('click', declineConsent);
  // bottom nav: slide between Home / Spots / Account, open the Map, and Earn
  $('tabbar').addEventListener('click', (e) => {
    const btn = e.target.closest('.tab-btn');
    if (!btn) return;
    // Earn is an action too (see index.html), opened by its own listener in the
    // earn-code wiring. Stopped here for the same NaN reason as Map below.
    if (btn.dataset.action === 'earn') return;
    // The Map is an action, not a tab (see index.html), and it has to be caught
    // before data-tab is read: Number(undefined) is NaN, and setTab(NaN) would
    // write an invalid --tab, snapping the track to Home with nothing lit. It
    // also must not reach the spot-screen teardown below. The map slides up
    // OVER whatever is showing and closing it hands that screen back, same as
    // the Map pill on Home.
    if (btn.dataset.action === 'map') { onNavMapTap(); return; }
    const tab = Number(btn.dataset.tab);
    // Account while History is up (and no spot over it) is "back": the screen
    // slides out to reveal Account, the way the back arrow does. Keyed on
    // [hidden], not is-open, so a second tap while it is already sliding out
    // lets that slide finish rather than falling through to setTab, whose park
    // would make the half-slid screen vanish in one frame. Every other case
    // lands on a tab, and setTab() parks History on the way.
    if (tab === TAB.account && !$('history-screen').hidden && $('vendor').hidden) {
      if (historyScreenOpen()) closeHistoryScreen(true);
      return;
    }
    // Home tapped while drilled into a spot's redeem screen → return to the
    // carousel with a leftward slide, rather than re-selecting the open tab.
    // Asking for Home explicitly overrides where the spot was opened from: the
    // student pressed Home, so Home is the destination even if they arrived
    // from Spots.
    if (tab === TAB.home && !$('vendor').hidden) {
      vendorOrigin = TAB.home;
      if (activeTab === TAB.home) backToHomeSlide();   // on screen: animate the slide
      else { backToHome(); setTab(TAB.home); }         // off screen: reset, then slide the tab in
      return;
    }
    // Tapping any OTHER tab while a spot is open leaves the drill-in mounted
    // behind Home. Tear it down on the way out, so coming back to Home lands on
    // the carousel rather than on a spot the student had already left.
    if (tab !== TAB.home && !$('vendor').hidden) backToHome();
    setTab(tab);
  });
  wireSpots();      // the Spots tab's search field, rows, and hearts
  wireHistory();    // …the History screen's spot chips and its Load older button
  wireTabSwipe();   // …and the three tabs by dragging the track itself
  wirePaneSwipe();  // …and a rightward drag on the spot or History screen backs out of it
  // account → history: a screen over Account, with three ways back out (the
  // arrow, the Account tab, a rightward drag) plus Esc
  $('account-history').addEventListener('click', openHistoryScreen);
  $('history-back').addEventListener('click', () => closeHistoryScreen(true));
  // appearance: dark-mode toggle (the <head> script already applied the theme)
  applyTheme(currentTheme());
  $('dark-toggle').addEventListener('click', () => {
    const next = document.documentElement.getAttribute('data-theme') === 'dark' ? 'light' : 'dark';
    setTheme(next);
  });
  $('vendor-carousel').addEventListener('click', onVendorTap);
  $('home-reward').addEventListener('click', onHomeRewardTap);
  $('home-email-nudge').addEventListener('click', openLinkSheet);
  $('home-email-nudge-close').addEventListener('click', dismissEmailNudge);
  $('history-find-spot').addEventListener('click', () => setTab(TAB.spots));   // setTab parks History first
  // Page dots under the carousel. #vendor-carousel and #vendor-dots are stable
  // elements — only their children are replaced — so these bind exactly once.
  $('vendor-carousel').addEventListener('scroll', onCarouselScroll, { passive: true });
  $('vendor-dots').addEventListener('click', onDotTap);
  window.addEventListener('resize', () => {
    dotSnaps = [];        // card widths changed; re-measure lazily
    // The height changed too, and in mobile Safari this is the ONLY signal that
    // it did: showing and hiding the URL bar resizes the window without any
    // other event. Two layout reads, so it is cheap enough to run inline.
    syncHomeDensity();
  });
  // install-prompt.js is a separate ES5 IIFE with no import of its own; it calls
  // this by name when the nudge opens or closes, since either changes the home
  // screen's height by a whole block.
  window.syncHomeDensity = syncHomeDensity;
  // Which spots the row shows. Same story as the two above: the heading is a
  // stable element that is only relabelled, never replaced, so this binds once.
  $('home-sub').addEventListener('click', toggleHomeLensMenu);
  // Delegated to the menu, not bound per item: the items are static markup, and
  // this way the data-lens attribute stays the only thing that maps a row to a
  // mode.
  $('home-lens-menu').addEventListener('click', (e) => {
    const item = e.target.closest('.home-lens-item');
    if (item) pickHomeLens(item.dataset.lens);
  });
  // Anything outside the menu closes it. Capture, so a tap that also does
  // something else (a card, the Map pill) still puts the menu away first.
  document.addEventListener('pointerdown', (e) => {
    if ($('home-lens-menu').hidden) return;
    if (e.target.closest('#home-lens-menu') || e.target.closest('#home-sub')) return;
    closeHomeLensMenu();
  }, true);
  // spots map: the 🗺️ opens every pin; a card's map thumbnail opens it focused
  // on that one (see onVendorTap). ✕ / Esc close it, and Esc puts the pin sheet
  // away first if one is up.
  $('map-open-btn').addEventListener('click', () => openMapScreen(null));
  // Same screen from inside a spot, focused on the spot you are standing in.
  $('vendor-map-btn').addEventListener('click', onShowVendorInMap);
  $('map-close').addEventListener('click', closeMapScreen);
  $('map-locate').addEventListener('click', onMapLocateTap);
  $('map-pin-close').addEventListener('click', () => closePinSheet());
  $('map-pin-open').addEventListener('click', onMapPinOpenVendor);
  $('map-pin-dir').addEventListener('click', onMapPinDirections);
  // Info popovers: the tier (i) opens on its button; the community explainer
  // closes like every popover but no longer opens on the card itself — with a
  // balance the card opens the Move-points sheet instead (community-points.md
  // step 5), and only an empty wallet gets the explainer, because a new user's
  // first tap should say what this is, not show an empty picker.
  wireInfo('tier-info', 'tier-info-btn');
  // closeOnCardClick: the bonus card is read-only text with nothing to aim at,
  // so a tap landing on it should close rather than do nothing. The trigger is
  // the banner itself, which is [hidden] until a window is live -- wiring it
  // here regardless is safe because the element is always in the DOM.
  wireInfo('bonus-window-info', 'bonus-window', { closeOnCardClick: true });
  // rewards hub: the wordmark pill opens it; the header row, the dimmed page,
  // a flick up on the header, or Esc close it
  $('hub-toggle').addEventListener('click', openHub);
  $('hub-collapse').addEventListener('click', onHubToggleTap);
  $('hub-modal').addEventListener('click', (e) => { if (e.target === $('hub-modal')) closeHub(); });
  $('hub-collapse').addEventListener('pointerdown', onHubDragStart);
  $('hub-collapse').addEventListener('pointermove', onHubDragMove);
  $('hub-collapse').addEventListener('pointerup', onHubDragEnd);
  $('hub-collapse').addEventListener('pointercancel', onHubDragEnd);
  $('community-card').addEventListener('click', onCommunityCardTap);
  // The Daily Jam (migration-071): the card, the sheet, and the frame's messages
  $('jam-card').addEventListener('click', openJamSheet);
  $('jam-close').addEventListener('click', closeJamSheet);
  $('jam-retry').addEventListener('click', retryJamFrame);
  $('jam-frame').addEventListener('load', onJamFrameLoad);
  window.addEventListener('message', onJamMessage);
  $('community-info-close').addEventListener('click', () => closeInfo('community-info', 'community-card'));
  $('community-info').addEventListener('click', (e) => { if (e.target === $('community-info')) closeInfo('community-info', 'community-card'); });
  // move-points sheet: picker + amount, then a one-way confirm
  $('move-close').addEventListener('click', closeMoveSheet);
  $('move-modal').addEventListener('click', (e) => { if (e.target === $('move-modal')) closeMoveSheet(); });
  $('move-whatis').addEventListener('click', () => { closeMoveSheet(); openInfo('community-info', 'community-card'); });
  $('move-vendors').addEventListener('click', onMoveVendorTap);
  $('move-amount').addEventListener('input', syncMoveContinue);
  $('move-max').addEventListener('click', () => { $('move-amount').value = communityPoints; syncMoveContinue(); });
  $('move-continue').addEventListener('click', showMoveConfirm);
  $('move-back').addEventListener('click', showMovePick);
  $('move-confirm').addEventListener('click', submitMove);
  // add-to-home-screen: the permanent manual entry point (settings) + the dev
  // reset. The sheet's own buttons are wired inside install-prompt.js.
  $('account-install').addEventListener('click', () => InstallPrompt.openManual());
  $('account-install-reset').addEventListener('click', () => { InstallPrompt.reset(); syncInstallRow(); });
  window.addEventListener('appinstalled', syncInstallRow);   // drop the row the moment it's installed
  // Back arrow: returns to whichever tab the spot was opened from, animating
  // only when that is Home (see exitVendor).
  $('back-btn').addEventListener('click', () => exitVendor(true));
  $('items').addEventListener('click', onItemTap);
  $('item-close').addEventListener('click', closeItemModal);
  $('item-redeem').addEventListener('click', () => onRedeemTap('points'));
  $('item-redeem-visits').addEventListener('click', () => onRedeemTap('visits'));
  $('item-renew').addEventListener('click', renewRedemptionCode);
  $('item-modal').addEventListener('click', (e) => { if (e.target === $('item-modal')) closeItemModal(); });
  // visits: the vendor-page counter opens the progress sheet; the bottom
  // button opens the full-screen scanner
  $('punch-card-btn').addEventListener('click', openPunchModal);
  $('punch-close').addEventListener('click', closePunchModal);
  $('punch-modal').addEventListener('click', (e) => { if (e.target === $('punch-modal')) closePunchModal(); });
  // reviews (migration-066): the spot screen's button opens the sheet; ✕ /
  // backdrop / Esc / "Not now" close it
  $('spot-review-btn').addEventListener('click', () => { if (vendor) openReviewSheet(vendor.vendorId, { trigger: 'button' }); });
  $('review-close').addEventListener('click', () => closeReviewSheet('close'));
  $('review-later').addEventListener('click', () => closeReviewSheet('later'));
  $('review-done').addEventListener('click', () => closeReviewSheet('done'));
  $('review-modal').addEventListener('click', (e) => { if (e.target === $('review-modal')) closeReviewSheet('backdrop'); });
  $('review-stars').addEventListener('click', (e) => {
    const star = e.target.closest('.review-star');
    if (star) setReviewRating(Number(star.dataset.star));
  });
  $('review-stars').addEventListener('keydown', onReviewStarsKey);
  $('review-body').addEventListener('input', syncReviewCount);
  $('review-anon').addEventListener('change', syncReviewAs);
  $('review-submit').addEventListener('click', submitReview);
  $('review-google-btn').addEventListener('click', openGoogleReview);
  $('punch-scan-btn').addEventListener('click', openPunchScanSheet);
  $('punch-scan-close').addEventListener('click', closePunchScanSheet);
  $('punch-scan-modal').addEventListener('click', (e) => { if (e.target === $('punch-scan-modal')) closePunchScanSheet(); });
  // deals: the home card opens the sheet; ✕ / backdrop / Esc close it
  $('deals-card').addEventListener('click', () => openDealsSheet());
  $('deals-close').addEventListener('click', closeDealsSheet);
  $('deals-modal').addEventListener('click', (e) => { if (e.target === $('deals-modal')) closeDealsSheet(); });
  $('deals-optin-yes').addEventListener('click', enableDealAlerts);
  $('deals-optin-no').addEventListener('click', dismissDealOptin);
  $('deals-alert-retry').addEventListener('click', retryPushSubscribe);
  $('deals-toggle').addEventListener('click', onDealsToggle);
  $('deal-emails-toggle').addEventListener('click', onDealEmailsToggle);
  // nearby spots (migration-051): the switch, the one-time explanatory card,
  // and the sheet of per-device instructions for a student who has already
  // blocked location and therefore cannot be re-prompted.
  $('nearby-toggle').addEventListener('click', onNearbyToggle);
  $('reminders-toggle').addEventListener('click', onRemindersToggle);
  $('nearby-optin-enable').addEventListener('click', onNearbyOptinEnable);
  $('nearby-optin-dismiss').addEventListener('click', dismissNearbyOptin);
  $('nearby-help-close').addEventListener('click', closeNearbyHelp);
  $('nearby-help').addEventListener('click', (e) => { if (e.target === $('nearby-help')) closeNearbyHelp(); });
  // never leave the punch camera running while the tab is backgrounded
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) stopPunchScanner();
    else if ($('punch-scan-modal').classList.contains('is-open')) startPunchScanner();
    // Tell the server whether we're in the foreground, so the campaign worker
    // can spend a notification on someone who actually needs one.
    reportVisibility();
    // Coming back from the background is also when a deal may have landed
    // while we were away.
    if (!document.hidden && dealsLoaded) loadDeals();
    // High-accuracy geolocation is expensive, and a position read while the
    // app is backgrounded is worth nothing anyway: the OS suspends the watch
    // on its own schedule and the dwell timer would be measuring wall-clock
    // through a gap. Stop on the way out, start again on the way back.
    if (document.hidden) stopNearbyWatch();
    else if (nearbyOn) startNearbyWatch();
  });
  // receipt: photo → server OCR → points. The hidden file input is the actual
  // picker; "take or choose" and "use a different photo" both just click it.
  $('scan-receipt-btn').addEventListener('click', openReceiptSheet);
  $('receipt-close').addEventListener('click', closeReceiptSheet);
  $('receipt-modal').addEventListener('click', (e) => { if (e.target === $('receipt-modal')) closeReceiptSheet(); });
  $('receipt-pick').addEventListener('click', () => $('receipt-file').click());
  $('receipt-retake').addEventListener('click', () => $('receipt-file').click());
  $('receipt-file').addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';            // re-picking the same file must re-fire change
    onReceiptFile(file);
  });
  $('receipt-submit').addEventListener('click', submitReceipt);
  $('receipt-done').addEventListener('click', closeReceiptSheet);
  // earn code: the raised Earn button in the bottom bar opens the full-screen
  // sheet; ✕ / drag / Esc close it
  $('show-code-btn').addEventListener('click', openEarnSheet);
  // ...and so does the "Show your code at the counter" step of the first-visit
  // checklist, which renderHomeStart rewrites, so the listener sits on the list.
  $('home-start-list').addEventListener('click', (e) => {
    if (e.target.closest('[data-hs-action="code"]')) openEarnSheet();
  });
  $('earn-close').addEventListener('click', closeEarnSheet);
  // the sheet no longer fills the screen, so the dimmed strip above it is a
  // tap-to-dismiss target like every other overlay here
  $('earn-modal').addEventListener('click', (e) => { if (e.target === $('earn-modal')) closeEarnSheet(); });
  $('earn-grab').addEventListener('pointerdown', onEarnDragStart);
  $('earn-grab').addEventListener('pointermove', onEarnDragMove);
  $('earn-grab').addEventListener('pointerup', onEarnDragEnd);
  $('earn-grab').addEventListener('pointercancel', onEarnDragEnd);
  // ambassador code: same four ways in and out as the earn sheet above, because
  // it is the same sheet with a different payload (migration-053). The button
  // itself only exists for the handful of students who have a code.
  $('ambassador-btn').addEventListener('click', openAmbassadorSheet);
  $('ambassador-close').addEventListener('click', closeAmbassadorSheet);
  $('ambassador-modal').addEventListener('click', (e) => {
    if (e.target === $('ambassador-modal')) closeAmbassadorSheet();   // backdrop only, not the card
  });
  $('ambassador-grab').addEventListener('pointerdown', onAmbassadorDragStart);
  $('ambassador-grab').addEventListener('pointermove', onAmbassadorDragMove);
  $('ambassador-grab').addEventListener('pointerup', onAmbassadorDragEnd);
  $('ambassador-grab').addEventListener('pointercancel', onAmbassadorDragEnd);
  $('ambassador-share').addEventListener('click', shareAmbassador);
  // The QR is drawn to fit the viewport it was opened on, so a rotation with the
  // sheet up would leave a symbol sized for the other orientation — too small to
  // scan comfortably, or wide enough to force the sheet to scroll. Guarded on
  // is-open so this costs nothing for the ~everyone who never opens it. The earn
  // sheet needs no equivalent: its two-minute refresh redraws its own QR anyway.
  window.addEventListener('resize', () => {
    if ($('ambassador-modal').classList.contains('is-open')) renderAmbassadorSheet();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    // The map screen covers everything under it, so while it is up it owns Esc
    // outright — otherwise one press would also close sheets the student can't
    // even see, and they'd come back to Home with the hub collapsed.
    if (!$('map-modal').hidden) { onMapEscape(); return; }
    // Before the sheets: the lens menu is the shallowest thing on screen, and a
    // press that closed a sheet *and* this would be one press doing two jobs.
    if (!$('home-lens-menu').hidden) { closeHomeLensMenu(); return; }
    // History is a screen, not a sheet: Esc backs out of it only when nothing
    // is open over it, or one press would close a sheet and the screen under it.
    // Read BEFORE the closes below, which would otherwise make it always true.
    // A spot screen over it counts too; Esc has never closed that one.
    const historyCovered = !!document.querySelector('.overlay:not([hidden]), .info-overlay:not([hidden])')
      || !$('vendor').hidden;
    if (!historyCovered && historyScreenOpen()) { closeHistoryScreen(true); return; }
    closeJamSheet();
    closeEarnSheet();
    closeAmbassadorSheet();
    closeReceiptSheet();
    closeDealsSheet();
    closeMoveSheet();
    closeFilterSheet();
    closePickSheet();
    closePunchScanSheet();
    closePunchModal();
    closeReviewSheet('escape');
    closeHelpSheet();
    closeInfo('tier-info', 'tier-info-btn');
    closeInfo('community-info', 'community-card');
    closeInfo('bonus-window-info', 'bonus-window');
    closeHub();
  });

  sb.auth.onAuthStateChange((event, session) => {
    // SIGNED_IN fires when supabase-js consumes the OAuth redirect — i.e. they
    // just picked a Google account. INITIAL_SESSION fires for a session restored
    // from storage on page load. The consent gate only prompts on the former, so
    // a stored session that never cleared the gate is signed out instead of
    // being ambushed with a modal on load.
    if (event === 'SIGNED_IN') justSignedIn = true;
    if (event === 'SIGNED_OUT') justSignedIn = false;
    currentToken = session?.access_token ?? null;   // keep the socket's token fresh
    render(session);
  });

  const { data } = await sb.auth.getSession();
  currentToken = data?.session?.access_token ?? null;
  render(data?.session ?? null);

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/sw.js').catch(() => {});
    // Tapping a deal notification when a tab is already open focuses that tab
    // rather than navigating it, so the worker hands us the target instead.
    navigator.serviceWorker.addEventListener('message', (e) => {
      if (e.data?.type === 'open-spot') {
        const spot = readSpotParam(e.data.url);
        // queueSpot, not openVendor: it takes an id or a slug (whatever /?spot=
        // carries, the same as the tag landing's form) and holds it for the
        // catalogue instead of dropping a tap that lands mid-load.
        if (spot) queueSpot(spot);
        return;
      }
      if (e.data?.type !== 'open-deals') return;
      const id = readDealParam(e.data.url);
      openDealsSheet(id);
    });
  }
})().catch((err) => {
  // boot() is an async IIFE, so anything that throws inside it and isn't caught
  // becomes an unhandledrejection: the report reaches /admin as the reason's
  // bare message with no stack and nothing naming boot, and the splash sits
  // there until the 9s backstop because render() never ran. Catch it here so
  // the row says which phase died and the student gets the try-again screen at
  // once. giveUp() is a no-op once the splash has already come down, so a late
  // failure (after render) reports without yanking the app out from under them.
  reportClientError(`boot failed: ${err?.message || err}`, err?.stack, { step: 'boot' });
  Splash.giveUp();
});

/* Deep links from a notification: /?deals=1 opens the list, /?deal=<id> opens
   it with that campaign pulled to the top. Read once and stripped from the URL
   so a reload (or the OAuth round-trip) doesn't reopen the sheet forever. */
function readDealParam(href) {
  try {
    const u = new URL(href, location.origin);
    return u.searchParams.get('deal') || null;
  } catch { return null; }
}

/* /?spot=<vendor id or slug>. A nearby-spot notification sends the id; the NFC
   tag landing page (/t/<ref>, see the block below) sends whichever the tag
   held, which is usually the slug. Read once and stripped from the URL for the
   same reason the deal link is: without that a reload — or the OAuth round trip
   on a cold sign-in — reopens the same spot forever. The value is also stashed
   (writePendingTap) so that it SURVIVES that round trip: the strip and the
   stash are the two halves of one fix. */
function captureSpotLink() {
  try {
    const params = new URLSearchParams(location.search);
    const id = params.get('spot');
    if (!id) return null;
    params.delete('spot');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    // A new tap REPLACES whatever an earlier one left in storage: tag A's "Get
    // the app" (install=1) must not ride along on tag B's "Continue on the web"
    // half an hour later. captureInstallFlag() runs after this and patches its
    // own flag back in when THIS URL carries one.
    clearPendingTap();
    writePendingTap({ spot: id });
    return id;
  } catch { return null; }
}

function readSpotParam(href) {
  try { return new URL(href, location.origin).searchParams.get('spot') || null; }
  catch { return null; }
}

/* ---------- NFC tag taps (/t/<ref>) ---------- */
/* A passive NFC tag in a shop window holds https://we-rewards.com/t/<slug>. The
   server renders a landing page there whose two links both end up here:
   "Continue on the web" as /?spot=<ref>, "Get the app" as the same plus
   install=1. The installed apps skip the page: the iOS shell is handed the tag
   URL itself through Capacitor's appUrlOpen (routeUniversalLink, wired in
   wireNativeOAuthCallback), and an Android WebAPK loads the landing page inside
   its own window, where tap.js sends it straight on to /?spot=. The page counts
   every tap it serves (nfc_taps, migration-065), so the iOS shell, which never
   loads it, reports its own: reportAppTap, below the flush.

   However it arrives, the target usually has to wait: for the catalogue, because
   openVendor() looks the id up in allVendors and returns silently when it is not
   there, and on the web for a sign-in that goes through Google and comes back to
   the bare origin. pendingTap (declared with the module state, which also says
   why it is kept in memory AND localStorage) holds it, and flushPendingTap()
   consumes it exactly once, from whichever of render(), loadVendors() or a late
   deep link gets there first. */

// How the spot arrived. 'app': the native shell caught the tag URL itself
// (routeUniversalLink), and has to count the tap itself. 'web' is reserved for
// the landing page's own links; nothing writes it yet. Anything else, including
// nothing at all (a notification's spot, a ?spot= the page captured), is no
// origin, and an unknown value in storage, from an older build or a hand edit,
// reads as none rather than as a tap to count.
function tapVia(v) {
  return v === 'app' || v === 'web' ? v : undefined;
}

// The stored shape is { spot, install, via, at }. Null when there is nothing, it
// has expired, it is malformed, or storage itself throws (site data blocked).
// via is left out rather than set to undefined when there is none, so the
// shapes compare whole.
function readPendingTap() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_TAP_KEY) || 'null');
    if (!raw || typeof raw !== 'object') return null;
    if (typeof raw.at !== 'number' || Date.now() - raw.at > PENDING_TAP_TTL_MS) return null;
    const spot = raw.spot ? String(raw.spot) : null;
    const install = raw.install === true;
    if (!spot && !install) return null;
    const via = tapVia(raw.via);
    return via ? { spot, install, via } : { spot, install };
  } catch { return null; }
}

// A patch over what is stored, not a replacement: ?spot= and ?install=1 are
// captured by two separate calls at boot, and the second must not erase the
// first. Storage errors are swallowed because memory still has the value.
function writePendingTap(patch) {
  try {
    const next = { ...(readPendingTap() || {}), ...patch, at: Date.now() };
    localStorage.setItem(PENDING_TAP_KEY, JSON.stringify(next));
  } catch { /* site data blocked: see pendingTap */ }
}

function clearPendingTap() {
  try { localStorage.removeItem(PENDING_TAP_KEY); } catch { /* same */ }
}

// The landing page's "Get the app" is /?spot=<ref>&install=1. Same shape as
// captureSpotLink: read once and stripped, so a reload does not nudge twice.
function captureInstallFlag() {
  try {
    const params = new URLSearchParams(location.search);
    if (!params.has('install')) return false;
    params.delete('install');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    writePendingTap({ install: true });
    return true;
  } catch { return false; }
}

// A tag holds the slug (readable, and stable across a re-import), a notification
// the id, and the catalogue rows carry both. Case-insensitive on BOTH because a
// tag is written by a person: the server lower-cases a web tap, but a Universal
// Link hands the native app the tag's URL exactly as written, uppercase uuid and
// all. Returns the vendorId, or null when the catalogue has no such spot
// (deleted, paused, or simply not loaded yet).
function resolveVendorRef(ref) {
  if (!ref) return null;
  const low = String(ref).toLowerCase();
  const v = allVendors.find((x) => String(x.vendorId).toLowerCase() === low
    || (x.slug && String(x.slug).toLowerCase() === low));
  return v ? v.vendorId : null;
}

// Memory first: every write to memory also writes storage, so storage can only
// know more when this page started with nothing (a fresh load after the OAuth
// round trip). Called ONCE, from boot, never from a flush: a page that re-read
// storage on every flush would pick up a stash a NEWER tab had just written and
// open that spot in the wrong tab, clearing it from under the tab that asked.
function mergePending() {
  const mem = pendingTap || {};
  const stored = readPendingTap() || {};
  const spot = mem.spot || stored.spot || null;
  const install = Boolean(mem.install || stored.install);
  // Memory first here too. In practice only storage ever holds one at boot (the
  // shell reloading under a tag it stashed): a page that captured ?spot= itself
  // cleared storage before writing, so there is no older via for it to inherit.
  const via = tapVia(mem.via || stored.via);
  if (!spot && !install) { pendingTap = null; return; }
  pendingTap = via ? { spot, install, via } : { spot, install };
}

// The spot the last tag tap opened, and when. Nothing reads these yet: phase 2
// (an earn-code sheet that already knows the spot) will.
let lastTapVendorId = null;
let lastTapAt = 0;

// Idempotent, and it consumes BEFORE acting: the entry is gone before openVendor
// runs, so the callers that race here (render, loadVendors, a late deep link)
// cannot open the same spot twice, and a throw inside openVendor cannot leave a
// tap that re-fires on every load for the next half hour.
function flushPendingTap() {
  if (!pendingTap) return;
  if (pendingTap.spot && !vendorsLoaded) return;   // openVendor needs the catalogue; loadVendors() comes back here
  const { spot, install, via } = pendingTap;
  pendingTap = null;
  clearPendingTap();
  if (spot) {
    const id = resolveVendorRef(spot);
    if (id) {
      lastTapVendorId = id;
      lastTapAt = Date.now();
      openVendor(id, TAB.home);
    }
    if (via === 'app') reportAppTap(spot);
  }
  if (install) nudgeInstall();
}

// A Universal Link never reaches the landing page: the OS hands the tag URL
// straight to the native shell, so the app is the only thing that can count
// that tap, and this is the one beacon that does. Sent from the flush and not
// from routeUniversalLink because the flush is what runs exactly once per tap
// (the 5 s guard there only absorbs a doubled delivery), and because a tap that
// waited through sign-in has a session by the time it flushes (the catalogue is
// signed-in only), where the link had none to count with. Never for a ?spot=
// the page captured: the landing page counted that tap when it served it. The
// raw ref goes, not the resolved id: the server resolves it itself and files an
// unknown one under Unmatched, which is exactly the stale or mistyped tag the
// operator needs to hear about, so this does not wait on the catalogue's
// verdict. Fire and forget, and nothing in here can throw: a lost beacon is a
// count off by one, not a tap that failed to open. authFetch is declared far
// below with the API helpers; a slice of this block that runs without it (the
// tests) still has to flush.
function reportAppTap(ref) {
  try {
    if (typeof authFetch !== 'function') return;
    Promise.resolve(authFetch('/api/me/nfc-tap', { method: 'POST', body: JSON.stringify({ ref }) }))
      .catch(() => {});
  } catch { /* counted or not, the spot opened */ }
}

// ?install=1 is the landing page's "Get the app" on a platform where the web app
// installs itself (Android, or iOS without an App Store listing). The 800 ms
// lets the home screen and the spot's screen paint first. openManual() without
// a gesture is safe by design: on Chromium it ARMS the native prompt for the
// student's next tap, on iOS Safari it opens the Share-arrow guide outright, and
// eligibility refuses it on desktop and inside an installed app, which is also
// why the flag is harmless in the native shell (canOffer() is false there).
function nudgeInstall() {
  const ip = window.InstallPrompt;
  if (!ip || !ip.canOffer()) return;
  setTimeout(() => ip.openManual(), 800);
}

/* A URL the OS handed the native shell (see wireNativeOAuthCallback): the tag
   URL itself, https://we-rewards.com/t/<ref>, or the landing page's /?spot=
   form. Anything else, above all the OAuth callback on its custom scheme, is not
   ours and returns false without touching anything. The origin test is exact
   because the WebView's origin IS https://we-rewards.com (capacitor.config.json
   server.url), so location.origin is the right thing to compare against.

   The 5 s guard absorbs the same URL arriving twice in quick succession (iOS can
   re-deliver a tag read, and a student can bump the tag twice). A second tap of
   the same tag inside five seconds is the only thing it costs, and that was a
   double tap. */
let lastRoutedUrl = null;
let lastRoutedAt = 0;

function routeUniversalLink(url) {
  let u;
  try { u = new URL(String(url)); } catch { return false; }
  if (u.origin !== location.origin) return false;
  let ref = null;
  const m = /^\/t(?:\/([^/]+))?\/?$/.exec(u.pathname);
  if (m) {
    if (!m[1]) return false;   // the generic tag: the app is open, and there is no spot to open in it
    try { ref = decodeURIComponent(m[1]); } catch { ref = m[1]; }
  } else if (u.pathname === '/') {
    ref = readSpotParam(u.href);
  }
  if (!ref) return false;
  const now = Date.now();
  if (u.href === lastRoutedUrl && now - lastRoutedAt < 5000) return false;
  lastRoutedUrl = u.href;
  lastRoutedAt = now;
  // Only the tag URL itself is a tap nothing else has counted: the AASA in
  // server.js claims /t and /t/* and nothing more, so a /?spot= handed to the
  // shell came off a landing page the server counted when it served it, and
  // rides through with no via, like a notification's spot.
  return queueSpot(ref, m ? 'app' : undefined);
}

// Stash first, then try at once: with the catalogue loaded this opens the spot
// now, otherwise loadVendors() picks it up when the rows land. `via` belongs to
// THIS ref: a notification's spot queued over a tag's that is still waiting on
// the catalogue must not inherit the tag's beacon, so an absent via also drops
// the old one, from memory and from storage (JSON.stringify leaves out an
// undefined value, which is exactly the write wanted here).
function queueSpot(ref, via) {
  const next = { ...(pendingTap || {}), spot: ref };
  if (via) next.via = via; else delete next.via;
  pendingTap = next;
  writePendingTap({ spot: ref, via });
  flushPendingTap();
  return true;
}
/* ---------- end NFC tag taps ---------- */

function captureDealLink() {
  try {
    const params = new URLSearchParams(location.search);
    const id = params.get('deal');
    const all = params.get('deals');
    if (!id && !all) return null;
    params.delete('deal');
    params.delete('deals');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    return { id: id || null };
  } catch { return null; }
}

/* ============================================================
 * OAuth, and why the native shell cannot use the WebView for it
 *
 * Google REFUSES credential entry inside an embedded WebView. Not a warning, a
 * hard 400 from accounts.google.com the moment a password is submitted. It is
 * an anti-phishing measure and it is correct: an app that hosts Google's login
 * form in its own WebView can read what is typed into it.
 *
 * This was measured, because the failure is easy to misread. On a simulator
 * that had already signed into Google in Safari, signing in through the app
 * SUCCEEDED, because the account chooser re-authenticates from existing cookies
 * and no password is typed. On an ERASED simulator the same tap failed with the
 * 400 every time. So the path that works is the one no new install ever has:
 * every first-time student, and every App Store reviewer, would hit the 400.
 *
 * The fix is to stop hosting the login at all. On native the OAuth URL opens in
 * ASWebAuthenticationSession (@capacitor/browser), a system browser sheet this
 * app cannot read, which is exactly what Google asks for and what makes a
 * student's existing Safari session usable instead of retyped. The sheet hands
 * back a code on the com.werewards.app:// scheme registered in Info.plist, and
 * appUrlOpen below trades it for a session.
 *
 * NOT done by spoofing the WebView's user agent to look like Safari. That is
 * the popular workaround, it defeats a protection built for the user's benefit,
 * and it breaks whenever Google tightens detection.
 *
 * Everything here is gated on the native bridge being present, so the web path
 * is untouched.
 * ============================================================ */

// The native shell injects window.Capacitor into this remotely-loaded page.
// Absent in every browser, which is what gates the whole native path. Returns
// the plugin registry or null, never throws, so a shell built without these
// plugins degrades to the ordinary web flow rather than breaking sign-in.
function nativePlugins() {
  try {
    const C = window.Capacitor;
    if (!C || typeof C.isNativePlatform !== 'function' || !C.isNativePlatform()) return null;
    return C.Plugins || null;
  } catch { return null; }
}

// Must match CFBundleURLSchemes in ios/App/App/Info.plist AND the redirect
// allow-list in Supabase auth settings. All three have to agree or the sheet
// completes and then strands the student on a dead page.
const NATIVE_OAUTH_REDIRECT = 'com.werewards.app://auth-callback';

/**
 * One entry point for both providers. On the web this is exactly the call that
 * was here before. On native it asks supabase-js for the URL instead of
 * following it (skipBrowserRedirect) and opens that in the system sheet.
 */
async function startOAuth(provider, queryParams) {
  const plugins = nativePlugins();
  if (!plugins?.Browser) {
    return sb.auth.signInWithOAuth({
      provider,
      options: { redirectTo: window.location.origin, queryParams },
    });
  }
  const { data, error } = await sb.auth.signInWithOAuth({
    provider,
    options: { redirectTo: NATIVE_OAUTH_REDIRECT, skipBrowserRedirect: true, queryParams },
  });
  if (error) return { error };
  if (!data?.url) return { error: new Error('OAUTH_URL_MISSING') };
  await plugins.Browser.open({ url: data.url });
  return { error: null };
}

/**
 * Receives com.werewards.app://auth-callback?code=... from the system sheet,
 * and, since the NFC tags, every other URL the OS hands this app: a Universal
 * Link (https://we-rewards.com/t/<ref>, or the landing page's /?spot= form)
 * goes to routeUniversalLink, which opens that spot.
 *
 * Registered once at boot rather than per sign-in press: iOS can deliver the
 * deep link after the WebView has been evicted and rebuilt, in which case no
 * per-press listener exists any more.
 */
function wireNativeOAuthCallback() {
  const plugins = nativePlugins();
  if (!plugins?.App?.addListener) return;
  plugins.App.addListener('appUrlOpen', async (event) => {
    const url = String(event?.url || '');
    if (url.startsWith(NATIVE_OAUTH_REDIRECT)) {
      // Close first. Leaving the sheet up over a now-signed-in app reads as a hang.
      try { await plugins.Browser?.close(); } catch { /* already dismissed */ }

      // Custom schemes are not guaranteed to parse through URL in every WebKit,
      // so fall back to reading the query string directly.
      let params;
      try { params = new URL(url).searchParams; }
      catch { params = new URLSearchParams(url.slice(url.indexOf('?') + 1)); }

      // The student cancelled the sheet, or the provider refused. Not an error
      // worth shouting about: they are looking at the sign-in screen already.
      if (params.get('error')) return;

      const code = params.get('code');
      if (!code) return;
      const { error } = await sb.auth.exchangeCodeForSession(code);
      if (error) {
        $('auth-error').textContent = 'Couldn’t finish sign-in. Try again in a moment.';
        $('auth-error').hidden = false;
      }
      // No success branch: onAuthStateChange SIGNED_IN already drives the UI.
      return;
    }
    routeUniversalLink(url);   // a tag's Universal Link, or a deep link that is not ours (ignored)
  });
  // A cold start through a Universal Link needs nothing more: the App plugin
  // retains an appUrlOpen that fired before any listener existed and delivers it
  // to the first one registered (retainUntilConsumed), which is this one.
  // App.getLaunchUrl() is deliberately NOT consulted. Capacitor keeps the last
  // URL for the whole process and the page reloads itself whenever iOS reclaims
  // the WebContent process, so reading it at boot would replay a tag tapped an
  // hour ago over whatever the student was doing.
}

async function signInWithGoogle() {
  $('auth-error').hidden = true;
  const { error } = await startOAuth('google', {
    // ALWAYS show Google's account chooser. Signing out of WeRewards ends OUR
    // session; it does nothing to Google's, so without this Google sees one
    // active account and silently re-authenticates into it — the Sign in
    // button appears to do nothing except put you back where you were, with
    // no way to reach a second account on the same device.
    //
    // That is worst for exactly the people this app now asks to hold two
    // accounts: a student with a personal address and a university one, and a
    // vendor whose terminal login is a third. Same reasoning and same line as
    // /admin (public/admin/admin.js), which has always done this.
    //
    // The cost is one extra tap for someone with a single Google account, on
    // an action they perform about twice a term.
    prompt: 'select_account',
  });
  if (error) {
    $('auth-error').textContent = 'Couldn’t start sign-in. Try again in a moment.';
    $('auth-error').hidden = false;
  }
}

// Sign in with Apple. Required by App Store Review 4.8 once the iOS wrap ships:
// Google is the only way a student can create an account, and 4.8 says a social
// login used for primary account setup must sit beside an equivalent that takes
// only name and email and can hide the address. Apple's is that equivalent, and
// its private relay address is exactly the "hide" case, so an account here may
// carry an @privaterelay.appleid.com address that forwards. Nothing downstream
// may assume a reachable personal domain.
//
// No `prompt: select_account` twin: Apple has no such parameter, and its sheet
// already names the Apple ID and offers to switch.
//
// Reaching appleid.apple.com at all depends on `allowNavigation` in
// capacitor.config.json. Without it Capacitor treats the hop off we-rewards.com
// as an external link and hands the whole flow to Safari, where the session is
// written to a storage jar this webview cannot read. Verified in the simulator.
//
// In the iOS app none of that is used any more: Apple's own sheet slides up over
// the app (WeRewardsNativePlugin.swift) and no web page opens at all. The web
// route below is what browsers use, and app builds from before that plugin.
async function signInWithApple() {
  $('auth-error').hidden = true;
  const native = nativePlugins()?.WeRewardsNative;
  if (native?.signInWithApple && await signInWithAppleSheet(native)) return;
  const { error } = await startOAuth('apple');
  if (error) {
    $('auth-error').textContent = 'Couldn’t start sign-in. Try again in a moment.';
    $('auth-error').hidden = false;
  }
}

/**
 * Apple's native sheet. Returns true when the press has been dealt with, signed
 * in or not; false only when Supabase is not set up to accept this app's tokens,
 * where the web route still works and a working sign-in beats a tidy one.
 */
async function signInWithAppleSheet(native) {
  const fail = () => {
    $('auth-error').textContent = 'Couldn’t finish sign-in. Try again in a moment.';
    $('auth-error').hidden = false;
    return true;
  };
  let cred;
  try {
    cred = await native.signInWithApple();
  } catch (err) {
    // Closed the sheet, or pressed twice: they are looking at this screen
    // already, so there is nothing to tell them.
    if (err?.code === 'CANCELED' || err?.code === 'BUSY') return true;
    return fail();
  }
  try {
    const { data, error } = await sb.auth.signInWithIdToken({
      provider: 'apple', token: cred.identityToken, nonce: cred.nonce,
    });
    if (error) {
      if (!/audience/i.test(String(error.message))) return fail();
      reportClientError('Apple sheet refused: add com.werewards.app to the Apple provider\'s Client IDs in Supabase');
      return false;
    }
    // onAuthStateChange SIGNED_IN drives the UI from here. Apple hands the name
    // over once, ever, and not inside the token, so it is saved now or lost.
    // The refresh puts it in the token accept-terms reads the profile name from.
    if (cred.fullName && !data?.user?.user_metadata?.full_name) {
      const { error: nameErr } = await sb.auth.updateUser({ data: { full_name: cred.fullName } });
      if (!nameErr) await sb.auth.refreshSession();
    }
    return true;
  } catch {
    return fail();
  }
}

// Vendor accounts are password-based (created by the /join application flow)
// and live in the same Supabase auth pool as students, so a vendor's email
// works on both apps: here it starts a normal student session (consent gate and
// all), while the terminal keeps its own separate 'psu-vendor-auth' session.
async function signInWithPassword(e) {
  e.preventDefault();
  $('auth-error').hidden = true;
  const email = $('vendor-signin-email').value.trim();
  const password = $('vendor-signin-password').value;
  if (!email || !password) return;
  const btn = $('vendor-signin-go');
  btn.disabled = true;
  try {
    const { error } = await sb.auth.signInWithPassword({ email, password });
    if (error) {
      $('auth-error').textContent = 'Wrong email or password. Vendors use the same login as the terminal.';
      $('auth-error').hidden = false;
      return;
    }
    // Success: onAuthStateChange takes it from here (consent check → app).
    $('vendor-signin-password').value = '';
  } catch {
    $('auth-error').textContent = 'No connection. Try again in a moment.';
    $('auth-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
}

function render(session) {
  const wasSignedOut = $('app').hidden;
  // Signed in is not enough — the app shell stays hidden until the server
  // confirms current consent, so an unconsented user never sees the UI (and the
  // data loaders below never fire, which would just 403 anyway).
  const ready = !!session && consentOk;
  // Landing stays up until the app is genuinely usable, so the consent check and
  // the modal have a backdrop instead of a blank screen on a slow connection.
  $('landing').hidden = ready;
  $('app').hidden = !ready;
  // Nothing inside #app has a height until this line runs, so the first fit
  // decision has to be taken after it — renderVendors() may well have already
  // run against a shell that measured zero.
  if (ready) syncHomeDensity();

  if (!session) {
    Splash.hide();              // settled: this visitor gets the landing page
    // A drill-in still mid-slide would settle over the landing page behind us.
    closeVendorPane(false);     // park the spot screen instantly — no animation on sign-out
    closeHistoryScreen(false);  // …and History, or the next student signs in to it (setTab below parks it too; this says so)
    dropSwipe();                // a finger still down would keep writing --tab over the reset
    vendorOrigin = TAB.home;    // …and the return tab, or the next student inherits it
    setTab(TAB.home, false);
    stopMyCode();
    disconnectSocket();
    balanceReady = false;   // re-login should show the balance instantly, no ticker
    communityPoints = 0;
    communityReady = false; // same: the next sign-in paints its count, no ticker
    $('community-balance').textContent = '0';   // on-screen, so it has to be cleared
    showCommunityAmount(false); // …and back behind its placeholder, or the next student reads that 0 as theirs
    resetTier();            // …as is the tier chip on the pill above it
    allVendors = [];
    vendorsLoaded = false;      // …so the nav's Map says "loading", not "no spots", until theirs land
    resetVendorRow();           // …and unpaint the cards, or the next student reads them
    renderHomeExtras();         // …and the reward / getting-started cards built from them
    resetSpots();               // …and the directory, which carries their saved spots
    vendor = null;
    historyLoaded = false;
    dropHistory();              // …and unpaint the rows, or the next student reads them
    consentOk = false;          // next sign-in re-checks; never trust a stale pass
    hideConsentModal();
    dropEarnSheet();            // it lives at body level, so it would otherwise sit over the landing page
    dropJamSheet();             // same, and its frame is signed in to the game as this student
    $('show-code-btn').classList.remove('is-hint');   // the next student may not be new
    dropAmbassadorSheet();      // same — and it names the previous student's code
    dropLinkSheet();            // same — and it holds the previous student's address
    resetStudentEmail();        // …and put its Account button away, same reason as the line below
    resetAmbassador();          // …and put the Account button away: loadAmbassador() hides it
                                //    for a non-ambassador, but not for one that never ran (offline)
    dropHub();                  // same
    dropMoveSheet();            // same
    dropReceiptSheet();         // same, and it may hold a photo preview the next student must not see
    dropPunchScanSheet();       // same (and it holds the camera)
    dropPunchModal();           // same
    dropReviewSheet();          // same, and it can hold a half-written review
    dropDealsSheet();           // same, and the next student must not read these
    dropNearby();               // stop the location watch: it must never outlive the session that opted into it
    dropItemModal();            // same, and it can be holding a live redemption QR
    dropMapScreen();            // same, and it must not leave a location dot up for the next student
    syncPendingPunchNote();     // landing may need the "punch spotted" note
    // the popovers live at body level too — same reason
    closeInfo('tier-info', 'tier-info-btn');
    closeInfo('community-info', 'community-card');
    closeInfo('bonus-window-info', 'bonus-window');
    InstallPrompt.clearUser();  // stop keying install suppression to the signed-out user
    stopWelcome();              // the tutorial sits over everything, and belongs to who just left
    // Only on a real sign-OUT, never on a signed-out render. render(null) runs
    // at least twice on any ordinary landing-page load (onAuthStateChange's
    // INITIAL_SESSION, then the explicit getSession), and an unconditional
    // reset() there would throw away the anonymous id and start a new session
    // id on every one of them — chopping a single visit into a pile of
    // three-second recordings. wasSignedOut is false only when the app shell
    // was up, which is exactly when identify() had run.
    if (!wasSignedOut) Analytics.reset();   // stop filing this device's replay under them
    currentUserId = null;       // …and stop rolling the next student's recommendations as this one
    return;
  }

  // Signed in but unverified: ask the server, then this function runs again.
  // The splash stays up through that round trip on purpose — it's the same
  // "still deciding" state as the session check itself, and dropping it here
  // would show the landing page to someone who is already signed in.
  if (!ready) {
    void ensureConsent(session);
    return;
  }
  Splash.hide();                // settled: this visitor gets the app shell
  // A fresh sign-in lands on the Home tab, carousel view. onAuthStateChange also
  // fires on silent token refreshes — those must NOT yank the user off a vendor
  // screen or their current tab, so only reset when the app was hidden.
  if (wasSignedOut) {
    closeVendorPane(false);    // a fresh sign-in always lands on a tab, never on a spot
    closeHistoryScreen(false); // …and never on History
    vendorOrigin = TAB.home;   // never inherit the previous user's return tab
    setTab(TAB.home, false);
    // App just opened for this user: key install suppression to them + count the
    // session, then let trigger 3 (third session) fire once the shell is up.
    InstallPrompt.setUser(session.user.id);
    InstallPrompt.onAppReady();
    syncInstallRow();
  }
  fillAccount(session);
  // Set on EVERY render, not just a fresh sign-in: a silent token refresh
  // re-enters here without going through the wasSignedOut branch above, and a
  // seed that went null mid-session would reshuffle the Recommended row under
  // a student who had not touched anything.
  currentUserId = session.user?.id ?? null;
  // Put the session replay on this student's PostHog person. Set here rather
  // than in the wasSignedOut branch above for the same reason currentUserId is:
  // a silent token refresh re-enters render() without passing through it, and a
  // recording that started before the refresh has to stay attached to them.
  // The id is the ONLY thing sent — deliberately no email or name, so replay
  // gives PostHog no personal data the server-side mirror wasn't already
  // sending as a distinct_id. Repeat calls with the same id are a no-op.
  Analytics.identify(currentUserId, { role: 'student' });
  const vendorsReady = loadVendors();
  loadTier();
  loadCommunity();
  const dealsReady = loadDeals();
  startMyCode();
  connectSocket();
  void claimPendingPunch();   // a camera-scanned punch waiting through sign-in lands now
  void claimPendingReferral().then(loadReferral);   // an invite link that waited through sign-in, then the share card
  // Almost nobody is an ambassador, so this is one small request that answers
  // "no" for nearly everyone and reveals the Account section for the rest. Not
  // awaited and not on the critical path: the button appearing a beat after the
  // shell does is invisible, because Account is never the tab a sign-in lands on.
  void loadAmbassador();
  // Same shape and the same reasoning: one small request that reveals an
  // Account section for the students it applies to. Not awaited — Account is
  // never the tab a sign-in lands on, so the button appearing a beat late is
  // invisible.
  void loadStudentEmail();

  // A notification tap that had to go through sign-in first opens its sheet
  // once the list has actually loaded, so it never flashes the empty state on
  // the way in.
  if (pendingDealLink) {
    const { id } = pendingDealLink;
    pendingDealLink = null;
    dealsReady.then(() => openDealsSheet(id));
  }

  // Same story for a tag tap or a nearby-spot tap, against the catalogue rather
  // than the deals list: openVendor() looks the id up in allVendors and returns
  // silently if it is not there yet, so the flush waits for the load (and
  // loadVendors() calls it too). It is idempotent and consumes once, so calling
  // it here as well costs nothing and covers a catalogue that is already in: a
  // silent token refresh re-enters render() without reloading it.
  flushPendingTap();
  vendorsReady.then(flushPendingTap);

  void runWelcome(session, [vendorsReady, dealsReady]);
}

/* ============================================================
 * First run: the notification question (iOS app), then the tutorial
 *
 * One after the other, never together: iOS's prompt is a system alert that
 * would land on top of the tutorial. Both come after the Terms sheet, because
 * until that is accepted there is no account to attach a device to.
 * ============================================================ */

// Every button here is on Home or in the bottom bar. A step whose button is not
// on screen (no receipt button, no spots yet) is skipped by tour.js.
const TOUR_STEPS = [
  { target: '#show-code-btn, #show-code-btn .tab-earn-disc', title: 'Earn',
    text: 'Show this code at the counter when you pay. Your points land right away.' },
  { target: '#hub-toggle', title: 'Your rewards',
    text: 'See your points multiplier and any deals from your spots.' },
  { target: '#community-card', title: 'Community points',
    text: 'You get 50% back here on every visit. Tap to spend them at any spot.' },
  { target: '#scan-receipt-btn', title: 'Receipt',
    text: 'Forgot to show your code? Take a photo of your receipt instead.' },
  { target: '#vendor-carousel .vendor-card:first-child', title: 'Your spots',
    text: 'Tap a spot to see its rewards and trade points for free food.' },
  { target: '.tab-btn[data-tab="1"]', title: 'Spots',
    text: 'Every place you can earn, with search and favorites.' },
  { target: '#nav-map', title: 'Map',
    text: 'Find the spots closest to you.' },
  { target: '.tab-btn[data-tab="2"]', title: 'Account',
    text: 'Your history, notifications, dark mode and help.' },
];

const TOUR_SEEN_PREFIX = 'wr-tour-seen:';
let welcomeRun = null;       // { uid } for the signed-in student, null when signed out

async function runWelcome(session, loads) {
  const uid = session.user?.id;
  if (!uid || welcomeRun?.uid === uid) return;    // render() re-runs on every token refresh
  const mine = { uid };
  welcomeRun = mine;
  try { await askNativePushFirst(); } catch (err) { console.warn('[push] first ask failed:', err?.message ?? err); }
  if (!window.Tour || welcomeRun !== mine || await tourSeen(uid, session)) return;
  await Promise.allSettled(loads);
  // Wait for a quiet Home. Someone who arrived by scanning a spot's tag, or who
  // is reading a sheet, gets it when they are back here rather than on top.
  while (welcomeRun === mine) {
    if (homeIsQuiet() && window.Tour.start(TOUR_STEPS, () => finishTour(uid))) return;
    await new Promise((r) => setTimeout(r, 700));
  }
}

function stopWelcome() {
  welcomeRun = null;
  window.Tour?.stop();
}

function homeIsQuiet() {
  return !document.hidden && !$('splash') && activeTab === TAB.home && !toastShowing && !pendingTap?.spot
    && $('vendor').hidden && $('history-screen').hidden && $('hub-modal').hidden && $('install-guide').hidden
    && !document.querySelector('.overlay:not([hidden]), .info-overlay:not([hidden])');
}

// Remembered on the ACCOUNT (Supabase user metadata) as well as the device, so a
// student who has seen it on the website is not shown it again in the app. The
// stored session can be an hour stale about that, hence asking for the user.
async function tourSeen(uid, session) {
  try { if (localStorage.getItem(TOUR_SEEN_PREFIX + uid)) return true; } catch { /* site data blocked */ }
  let user = session.user;
  try { user = (await sb.auth.getUser()).data?.user ?? user; } catch { /* offline: the session's copy will do */ }
  return Boolean(user?.user_metadata?.tour_seen);
}

function finishTour(uid) {
  // One step may have scrolled Home down to the spot cards.
  $('hub-toggle').scrollIntoView({ block: 'center', behavior: 'smooth' });
  try { localStorage.setItem(TOUR_SEEN_PREFIX + uid, '1'); } catch { /* the account still remembers */ }
  sb.auth.updateUser({ data: { tour_seen: true } }).catch(() => {});
}

/* ---------- add-to-home-screen: account entry point (trigger 5) ----------
   The prompt logic itself lives in install-prompt.js. Here we only keep the
   permanent manual row in sync: show it whenever the app isn't installed (never
   gated by cooldown), plus a dev-only reset for re-testing the prompts. */
// Both permanent install surfaces at once: the Account row and the Home card.
// canOffer() rather than isInstalled(): on a desktop browser that never offered
// an install there is no route to one at all, and a row that opens nothing when
// tapped is worse than no row. This runs again whenever InstallPrompt says the
// answer can have changed (see the onChange handed to init).
function syncInstallRow() {
  const canOffer = InstallPrompt.canOffer();
  const isDev = /^(localhost|127\.0\.0\.1|\[::1\])$/.test(location.hostname);
  $('account-install').hidden = !canOffer;
  $('account-install-reset').hidden = !isDev;
  $('account-app-title').hidden = !canOffer && !isDev;   // hide the header only if the section is empty
  InstallPrompt.syncCard();
}

/* ---------- appearance: theme ---------- */

const THEME_KEY = 'psu-theme';

// an explicit saved choice wins; otherwise default to dark
//
// GUARDED, like every other localStorage touch in this file and like the copy
// of this same read in theme-init.js. Reading localStorage is not merely
// allowed to return null — on a browser with site data blocked (Chrome and Edge
// under "block third-party cookies and site data", an enterprise policy, or an
// in-app webview) the PROPERTY ACCESS ITSELF throws a SecurityError.
//
// This one runs inside boot(), so unguarded it took the whole app down: the
// boot catch reported "boot failed: Access is denied for this document." and
// Splash.giveUp() told the student "Couldn't reach WeRewards. Check your
// connection and try again." on a perfectly good connection — with nothing on
// screen, and nothing in the error log, pointing at a browser setting.
function currentTheme() {
  let saved = null;
  try { saved = localStorage.getItem(THEME_KEY); } catch { /* site data blocked */ }
  if (saved === 'dark' || saved === 'light') return saved;
  return 'dark';
}

function applyTheme(theme) {
  document.documentElement.setAttribute('data-theme', theme);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', theme === 'dark' ? '#0f1826' : '#12294b');
  $('dark-toggle').setAttribute('aria-checked', theme === 'dark' ? 'true' : 'false');
}

function setTheme(theme) {
  // Same guard as currentTheme above, and the order matters: apply it either
  // way. A student whose browser refuses to remember the choice should still
  // get the theme they just tapped for the rest of the session, rather than a
  // toggle that does nothing.
  try { localStorage.setItem(THEME_KEY, theme); } catch { /* site data blocked */ }
  applyTheme(theme);
}

/* ---------- account tab: profile card ---------- */

function fillAccount(session) {
  const user = session?.user;
  const meta = user?.user_metadata ?? {};
  const email = user?.email ?? meta.email ?? '';
  const name = meta.full_name ?? meta.name ?? '';
  const avatar = meta.avatar_url ?? meta.picture ?? '';

  $('account-email').textContent = email || '';
  $('account-name').textContent = name;
  $('account-name').hidden = !name;
  setAvatar(avatar, name || email);
}

// Show the Google avatar; fall back to the first initial if it's missing/blocked.
function setAvatar(url, seed) {
  const img = $('account-avatar');
  const fb = $('account-avatar-fallback');
  fb.textContent = (seed || '?').trim().charAt(0).toUpperCase() || '?';
  if (url) {
    img.onload = () => { img.hidden = false; fb.hidden = true; };
    img.onerror = () => { img.hidden = true; fb.hidden = false; };
    img.src = url;
  } else {
    img.hidden = true;
    fb.hidden = false;
  }
}

/* ---------- account: how it works ----------
   A read-only sheet, so it needs none of the state the other overlays carry:
   no fetch, no skeleton, no reset. Same .overlay.sheet mechanics as the rest
   (reflow, then .is-open, then wait out the 360ms slide on the way down) and
   the same aria-expanded bookkeeping on the button that opens it. */

function openHelpSheet() {
  const ov = $('help-modal');
  if (ov.classList.contains('is-open')) return;
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('account-help').setAttribute('aria-expanded', 'true');
}

function closeHelpSheet() {
  const ov = $('help-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  $('account-help').setAttribute('aria-expanded', 'false');
  setTimeout(() => {
    // Unless it was reopened during the slide, which would otherwise hide a
    // sheet the student is looking at.
    if (!ov.classList.contains('is-open')) ov.hidden = true;
  }, 360);
}

/* ---------- account tab: export + delete my data ---------- */

// Download everything the server holds about this student as a JSON file.
async function exportMyData() {
  const btn = $('account-export');
  const name = btn.querySelector('.data-btn-name');
  const label = name.textContent;
  btn.disabled = true;
  name.textContent = 'Preparing…';
  try {
    const res = await authFetch('/api/me/export');
    if (!res.ok) throw new Error();
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'werewards-data.json';
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    name.textContent = 'Downloaded ✓';
  } catch {
    name.textContent = 'Couldn’t download, try again';
  } finally {
    btn.disabled = false;
    setTimeout(() => { name.textContent = label; }, 2200);
  }
}

/* ---------- consent gate ----------
   Google OAuth signs someone in, but it does not make them a WeRewards user:
   since migration-022 the server creates the profile only when they accept the
   Terms + Privacy Policy. Until then every /api/me service route answers 403
   CONSENT_REQUIRED, so this modal isn't the security boundary — it's the way to
   satisfy one. Declining deletes the auth user, leaving nothing behind. */

// consentOk / consentChecking / consentIsRevision are declared with the rest of
// the module state at the top of this file, not here — see the note there.

async function ensureConsent(session) {
  if (consentChecking) return;
  consentChecking = true;
  try {
    const res = await authFetch('/api/me/consent');
    if (!res.ok) throw new Error('consent check failed');
    const info = await res.json();

    if (info.accepted) {
      consentOk = true;
      hideConsentModal();
      render(session);        // re-entry: this time `ready` is true
      return;
    }

    // A revision: they have a real account with points, so prompt wherever they
    // are — silently signing out someone mid-use to re-accept would be worse.
    if (info.isRevision) {
      openConsentModal(info);
      return;
    }

    // ⚠ AN ADDRESS THAT IS ALREADY PART OF AN ACCOUNT (migration-057). They
    // linked this university address to their personal account at some point,
    // and have now tapped it at the Google picker out of habit. Google hands us
    // a brand-new identity for it quite happily, and without this they would
    // agree to the terms, land in an EMPTY account, and conclude their points
    // were gone. Sign them back out with the one sentence that explains it.
    if (info.linkedElsewhere) {
      const who = info.linkedElsewhere.signInWith;
      await sb.auth.signOut();
      render(null);
      $('auth-error').textContent = who
        ? `That email is already part of your WeRewards account. Sign in with ${who} instead — your points and visits are all there.`
        : 'That email is already part of another WeRewards account. Sign in with that one instead.';
      $('auth-error').hidden = false;
      Splash.hide();
      return;
    }

    // Fresh sign-in: they just picked a Google account and it has no agreement
    // on record. This is the gate. Their profile stays hidden behind it.
    if (justSignedIn) {
      openConsentModal(info);
      return;
    }

    // Otherwise this is a stored session from a previous visit that never got
    // past the gate. Prompting here would ambush them on page load, and the
    // session is unusable anyway — drop it and show the landing screen.
    await sb.auth.signOut();
    render(null);
  } catch {
    // Can't confirm consent, so we can't let them in — but don't destroy the
    // session over a dropped connection. Drop back to the landing screen; a
    // retry or reload runs the check again.
    hideConsentModal();
    $('app').hidden = true;
    $('landing').hidden = false;
    $('auth-error').textContent = 'Couldn’t reach WeRewards. Check your connection and try again.';
    $('auth-error').hidden = false;
    Splash.hide();   // settled, badly — but they must see the error, not a spinner
  } finally {
    consentChecking = false;
  }
}

function openConsentModal(info) {
  // Already up: a token refresh behind it re-runs the consent check, and
  // redrawing would untick a box they have just ticked.
  const ov = $('consent-modal');
  if (!ov.hidden && ov.classList.contains('is-open')) return;
  // The gate is the answer for this visitor, so the splash has to come down —
  // it outranks every overlay in the stylesheet and would bury the modal.
  Splash.hide();
  consentIsRevision = Boolean(info?.isRevision);

  // Someone re-consenting after a revision already has an account and points,
  // so both the ask and the cost of declining are different.
  if (consentIsRevision) {
    $('consent-title').textContent = 'We’ve updated our terms';
    $('consent-desc').textContent =
      'Our Terms of Service and Privacy Policy have changed since you last agreed. Please review them and accept to keep using WeRewards.';
    $('consent-accept').textContent = 'Agree & continue';
    $('consent-decline').textContent = 'Decline and delete my account';
    $('consent-decline-note').textContent =
      'Declining deletes your account and your points. You can download your data first from the Account tab.';
  } else {
    $('consent-title').textContent = 'One quick thing';
    $('consent-desc').textContent =
      'Before we set up your account, please read and agree to the two documents below. They open in a new tab, so you won’t lose your place.';
    $('consent-accept').textContent = 'Agree & create my account';
    $('consent-decline').textContent = 'No thanks';
    $('consent-decline-note').textContent =
      'Choosing “No thanks” signs you out and no account is created.';
  }

  $('consent-terms').checked = false;
  $('consent-error').hidden = true;
  syncConsentButton();

  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
}

function hideConsentModal() {
  const ov = $('consent-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) { ov.hidden = true; return; }
  ov.classList.remove('is-open');
  setTimeout(() => { ov.hidden = true; }, 360);   // wait out the slide-down
}

// The 18+ requirement is a representation in ToS §2, not a separate tick — one
// box, covering both documents. The server enforces the same single rule.
function syncConsentButton() {
  $('consent-accept').disabled = !$('consent-terms').checked;
}

async function acceptConsent() {
  const { data } = await sb.auth.getSession();
  await submitConsent(data?.session ?? null);
}

/* ---------- what a new account is told it was paid ----------
   accept-terms is the one call that can pay a student twice over: the signup
   bonus for a school address (migration-040) and the poster award for the QR
   they arrived through (migration-050). Both come back on the same response.

   ONE sentence, because there is ONE toast element — punchToast replaces its
   contents, so a second call wipes the first before anyone can read it.

   This exists because the signup bonus was paid and never mentioned: the server
   returned it, the client read only qrBonus, and the sole trace was the
   community card quietly reading 10 instead of 0 — on a card a student seeing
   the app for the first time has never seen before and has nothing to compare
   against. Paying someone silently is indistinguishable from not paying them,
   and it gets reported as the bonus being broken.

   Returns null when there is nothing to announce. */
function welcomeBonusMessage(accepted) {
  const signup = Number(accepted?.signupBonus ?? 0);
  const qr = Number(accepted?.qrBonus?.points ?? 0);
  const total = signup + qr;
  if (!(total > 0)) return null;
  const why = signup > 0 && qr > 0 ? 'to get you started'
    : signup > 0 ? 'for signing up with your school email'
    : 'for scanning that poster';
  return `Welcome! +${total} community points ${why}.`;
}

// Records the acceptance server-side; this is the call that creates the account.
async function submitConsent(session) {
  const btn = $('consent-accept');
  btn.disabled = true;
  $('consent-error').hidden = true;
  try {
    const res = await authFetch('/api/me/accept-terms', {
      method: 'POST',
      // The banner code rides along with the one call that creates the account,
      // rather than being claimed afterwards the way an invite code is. It has
      // to: the award is for signing up through that poster, and a second later
      // there is no longer any way to tell a new account from an old one.
      body: JSON.stringify({ agreedToTerms: true, trackedQr: readPendingQr() }),
    });
    if (!res.ok) throw new Error('accept failed');
    // Read before the stash is dropped: the server has now made its decision,
    // so keeping the code around could only ever re-ask a settled question.
    const accepted = await res.json().catch(() => ({}));
    clearPendingQr();

    consentOk = true;
    hideConsentModal();
    render(session ?? (await sb.auth.getSession()).data?.session ?? null);
    // After render, not before: render() repaints the screen the toast sits on.
    const welcome = welcomeBonusMessage(accepted);
    if (welcome) punchToast(welcome);
  } catch {
    $('consent-error').textContent = 'Couldn’t save that. Check your connection and try again.';
    $('consent-error').hidden = false;
    syncConsentButton();   // let them retry if the box is still ticked
  }
}

async function declineConsent() {
  const btn = $('consent-decline');
  btn.disabled = true;
  $('consent-error').hidden = true;
  try {
    // A first-time decline removes an auth user with no profile behind it; a
    // revision-decline removes a real account. Same call — the button label and
    // the note above already told them which one this is.
    const res = await authFetch('/api/me/decline', { method: 'POST' });
    if (!res.ok) throw new Error('decline failed');
    await sb.auth.signOut();
    hideConsentModal();
    render(null);
  } catch {
    $('consent-error').textContent = 'Couldn’t complete that. Try again in a moment.';
    $('consent-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
}

function openDeleteModal() {
  $('delete-error').hidden = true;
  $('delete-confirm').disabled = false;
  const ov = $('delete-modal');
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
}

function closeDeleteModal() {
  const ov = $('delete-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  setTimeout(() => { ov.hidden = true; }, 360);   // wait out the slide-down
}

async function confirmDelete() {
  const btn = $('delete-confirm');
  btn.disabled = true;
  $('delete-error').hidden = true;
  try {
    const res = await authFetch('/api/me/delete', { method: 'POST' });
    if (!res.ok) throw new Error();
    // Account gone — drop the local session and return to the landing page.
    await sb.auth.signOut();
    closeDeleteModal();
    render(null);
  } catch {
    $('delete-error').textContent = 'Couldn’t delete your account. Try again in a moment.';
    $('delete-error').hidden = false;
    btn.disabled = false;
  }
}

/* ---------- bottom nav: sliding tabs ---------- */

// Slide the track to tab `i` and sync the nav highlight. `animate: false` snaps
// (used on sign-in/out so the reset isn't a visible swipe).
function setTab(i, animate = true) {
  activeTab = i;
  // The hub belongs to Home. It overlays the tab track and the bottom nav sits
  // above it, so leaving it open while another tab slides in underneath would
  // read as the panel having escaped its screen.
  closeHub();
  // History belongs to Account the same way, and it overlays the track too, so
  // landing on any tab parks it — instantly, like the spot screen on a tab tap.
  // That covers every way to a tab at once: the nav, "Find a spot", sign-in and
  // sign-out. The one exception, Account tapped while History is up, slides it
  // out in the nav's handler and never gets here.
  closeHistoryScreen(false);
  const track = $('tab-track');
  if (!animate) track.style.transition = 'none';
  track.style.setProperty('--tab', i);
  if (!animate) { void track.offsetWidth; track.style.transition = ''; }  // restore for next time

  // Keyed on data-tab, NOT on the button's DOM position. Those were two
  // different numbering schemes over the same buttons: the nav's click handler
  // has always dispatched on data-tab, so painting by index meant a markup
  // reorder lit the wrong button while taps still went to the right page.
  // [data-tab] skips the Map button, which is an action with no page to be on.
  document.querySelectorAll('.tab-btn[data-tab]').forEach((btn) => {
    const on = Number(btn.dataset.tab) === i;
    btn.classList.toggle('is-active', on);
    btn.setAttribute('aria-current', on ? 'page' : 'false');
  });
  // No loadHistory() here any more: History is not a tab. openHistoryScreen()
  // does the refetch-on-arrival this line used to.
}

/* ---------- bottom nav: swipe between tabs ----------
   The track already slides on a CSS transition when you tap the bar; this is the
   same slide with a finger on it. Touch events rather than pointer events on
   purpose: the only thing that stops the browser scrolling once we take a
   gesture is preventDefault() on a non-passive touchmove, and *whether* to take
   it can't be said in CSS — it depends on which way the finger went and on
   whether the carousel under it still has room to scroll that way. No mouse
   path either; the bottom bar is already the pointer + keyboard route. */

const SWIPE_SLOP = 10;      // px of travel before the axis is called (the browsers' own tap slop)
const SWIPE_RATIO = 1.2;    // |dx| must beat |dy| by this much — a ~40° cone, forgiving of a thumb's arc
const SWIPE_COMMIT = 0.35;  // drag this share of a page and letting go changes tab
const SWIPE_FLING = 0.4;    // px/ms at release: a short flick counts for as much as a long drag
const SWIPE_IDLE_MS = 90;   // parked longer than this before lifting? not a flick, whatever it was doing before
const SWIPE_RESIST = 0.3;   // past the first/last tab the track still moves, at this fraction
let swipe = null;           // the gesture in flight, or null

function wireTabSwipe() {
  const track = $('tab-track');
  // Bound on the track, not on document: every sheet and popover lives at body
  // level (see the OVERLAYS block in index.html), so a touch on an open one
  // can't reach these listeners at all — that guard comes for free.
  track.addEventListener('touchstart', onSwipeStart, { passive: true });
  track.addEventListener('touchmove', onSwipeMove, { passive: false });   // must be non-passive to preventDefault
  // …but the release goes on window. Touch events keep firing at whatever node
  // took the touchstart, so if that node is torn out mid-gesture — a socket push
  // lands while a finger is on a history row, renderHistory() wipes the list —
  // it's detached, and a track-level touchend never arrives. The track would sit
  // parked mid-slide until the next tap. Both are passive, so this costs nothing.
  window.addEventListener('touchend', onSwipeEnd, { passive: true });
  window.addEventListener('touchcancel', onSwipeEnd, { passive: true });
  window.addEventListener('resize', onSwipeResize);
}

// One page wide. The track's own box is what a % translate resolves against, so
// it's the right denominator for both halves of the maths — and reading it live
// means the first gesture after a rotation is already scaled to the new width.
function tabWidth() {
  return $('tab-track').clientWidth || window.innerWidth;
}

// Where the track is sitting *right now*, in tabs — mid-transition included,
// which is why this reads the composited matrix rather than trusting activeTab.
// Same reasoning (and the same guard) as sheetOffset() under the earn sheet.
function trackPos() {
  const t = getComputedStyle($('tab-track')).transform;
  if (!t || t === 'none') return activeTab;
  try { return -new DOMMatrixReadOnly(t).m41 / tabWidth(); } catch { return activeTab; }
}

// Paint only — deliberately not setTab(). A drag that snapped back hasn't
// changed tab, and setTab does a tab's arrival work (closing the hub and
// History), which a snap-back must not repeat on every thumb wiggle.
function paintTab(pos) {
  $('tab-track').style.setProperty('--tab', pos);
}

// Past either end there's nothing to slide to, so the track still gives — just
// far less — and springs back on release. A hard clamp reads as broken.
function paintSwipe(pos, last) {
  let out = pos;
  if (out < 0) out *= SWIPE_RESIST;
  else if (out > last) out = last + (out - last) * SWIPE_RESIST;
  paintTab(out);
}

// Easing back on with the dragged offset as its start point — the same
// remove-class-then-reflow hand-off onEarnDragEnd does for the sheet.
function releaseTrack() {
  const track = $('tab-track');
  track.classList.remove('is-dragging');
  void track.offsetWidth;
}

// Give the gesture back without changing tab: the track eases home from
// wherever the finger left it.
function abortSwipe() {
  if (!swipe) return;
  const wasOurs = swipe.axis === 'x';
  swipe = null;
  if (!wasOurs) return;
  releaseTrack();
  paintTab(activeTab);
}

// Hard reset, no animation — for sign-out, where the shell disappears out from
// under the track while a finger already down keeps firing moves at it. Same
// posture as dropEarnSheet(); the setTab(0, false) right after does the paint.
function dropSwipe() {
  swipe = null;
  $('tab-track').classList.remove('is-dragging');
}

// Does anything under the finger still want this horizontal drag? A sideways
// scroller can (the vendor carousel on Home, the spot chips on History), but
// only while it hasn't already hit the end it's being dragged toward —
// otherwise the last card would swallow every swipe off Home. The walk stops at
// the .tab-page, or at the overlay screen the touch is on (the pane back-swipe
// asks this too), because nothing above those pans sideways: .tab-viewport is
// overflow: hidden.
function scrollerInWay(target, dx) {
  let el = target && target.nodeType === 1 ? target : null;   // touches land on <path> inside the card SVGs
  while (el) {
    // First, before any overflow test: a .tab-page and both overlay screens
    // (#vendor, #history-screen: the children of .tab-viewport) only author
    // overflow-y, and a lone overflow-y makes overflow-x compute to `auto`
    // rather than visible.
    if (el.classList.contains('tab-page') || el.parentElement?.classList.contains('tab-viewport')) return false;
    // 2px of slop rather than an exact compare — scrollWidth/clientWidth are
    // rounded to integers while scrollLeft is fractional, and scroll-snap parks
    // the carousel on layout-derived fractions.
    const max = el.scrollWidth - el.clientWidth;
    if (max > 2 && /^(auto|scroll|overlay)$/.test(getComputedStyle(el).overflowX)) {
      if (dx < 0 ? el.scrollLeft < max - 2 : el.scrollLeft > 2) return true;
    }
    el = el.parentElement;
  }
  return false;
}

function onSwipeStart(e) {
  if (swipe) abortSwipe();                      // a stale gesture whose touchend never landed
  if (e.touches.length !== 1) return;           // a second finger is a pinch or a two-finger scroll, never a tab change
  if ($('app').hidden) return;                  // landing page / consent gate
  // Structurally these can't reach us — every overlay is a body-level sibling of
  // #app — but it's one selector and it survives someone nesting a future sheet.
  // Keyed on [hidden], not .is-open: is-open comes off a few hundred ms before
  // the element actually stops hit-testing.
  if (document.querySelector('.overlay:not([hidden]), .info-overlay:not([hidden])')) return;
  const t = e.touches[0];
  // A sideways drag inside a text field is the caret being moved or a selection
  // being made — the field wants it, and stealing it to change tab makes the
  // spot search unusable one-handed. scrollerInWay can't cover this: an <input>
  // is not an overflow-x scroller.
  if (t.target?.closest?.('input, textarea, [contenteditable="true"]')) return;
  const base = trackPos();
  swipe = {
    id: t.identifier,
    target: t.target,
    x0: t.clientX, y0: t.clientY,
    x: t.clientX, xPrev: t.clientX, tPrev: e.timeStamp,
    v: null,                        // px/ms, smoothed; null until there's a sample
    axis: null,                     // null = undecided, 'x' = ours, 'off' = the page's
    base,                           // grabbing mid-animation picks the track up where it visually is…
    from: Math.round(base),         // …and commits relative to the tab it was nearest
    pos: base,
    width: tabWidth(),
    last: $('tab-track').children.length - 1,
  };
}

function onSwipeMove(e) {
  if (!swipe || swipe.axis === 'off') return;
  if (e.touches.length !== 1) { abortSwipe(); return; }
  const t = e.touches[0];
  if (t.identifier !== swipe.id) return;
  const dx = t.clientX - swipe.x0;
  const dy = t.clientY - swipe.y0;

  if (swipe.axis === null) {
    // Undecided: prevent nothing, return. Staying out of the way here is what
    // keeps an ordinary vertical scroll on the browser's fast path.
    if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_SLOP) return;
    // Called once and never revisited — re-testing every move is what makes a
    // track judder when a thumb arcs through a scroll.
    if (Math.abs(dx) < Math.abs(dy) * SWIPE_RATIO) { swipe.axis = 'off'; return; }
    // A momentum scroll still running under the finger makes moves
    // uncancelable; taking the gesture then slides the track *and* the page.
    if (!e.cancelable) { swipe.axis = 'off'; return; }
    if (scrollerInWay(swipe.target, dx)) { swipe.axis = 'off'; return; }
    // The rightward-drag carve-out that used to sit here is gone. It existed
    // because the spot screen lived INSIDE #tab-home, so a back-swipe on it
    // also reached this listener and the two gestures fought over the axis.
    // The pane is an overlay on .tab-viewport now — outside #tab-track, which
    // is where these listeners are bound — so a touch on it never gets here.
    swipe.axis = 'x';
    $('tab-track').classList.add('is-dragging');   // cut the easing; the finger is the animation now
  }

  if (e.cancelable) e.preventDefault();

  const dt = e.timeStamp - swipe.tPrev;
  if (dt > 0) {
    const v = (t.clientX - swipe.xPrev) / dt;
    swipe.v = swipe.v === null ? v : swipe.v * 0.4 + v * 0.6;   // one jittery sample shouldn't read as a fling
    swipe.xPrev = t.clientX;
    swipe.tPrev = e.timeStamp;
  }
  swipe.x = t.clientX;

  // One tab per gesture, the way a paged scroller works: however far the drag
  // runs it can't fly past Spots straight into Account.
  swipe.pos = Math.min(swipe.from + 1, Math.max(swipe.from - 1, swipe.base - dx / swipe.width));
  paintSwipe(swipe.pos, swipe.last);
}

function onSwipeEnd(e) {
  if (!swipe) return;
  const s = swipe;
  swipe = null;
  if (s.axis !== 'x') return;   // the page took this one; nothing of ours to settle

  releaseTrack();

  // A finger that parked before lifting isn't flicking, however fast it was
  // moving a moment earlier. A cancel (a call landing, the app backgrounding)
  // has no release velocity at all, so it settles on distance alone — which
  // means a cancel at 80% still commits and one at 5% still goes back.
  const idle = e.timeStamp - s.tPrev;
  const v = (e.type === 'touchcancel' || idle > SWIPE_IDLE_MS) ? 0 : (s.v ?? 0);
  const dx = s.x - s.x0;

  let target;
  if (Math.abs(v) >= SWIPE_FLING) {
    // Commit the way the flick went, but never past where the gesture started:
    // a hard flick back the way you came is a cancel, not a jump.
    target = v < 0 ? Math.max(s.from, Math.ceil(s.pos)) : Math.min(s.from, Math.floor(s.pos));
  } else if (Math.abs(dx) >= s.width * SWIPE_COMMIT) {
    target = s.from + (dx < 0 ? 1 : -1);
  } else {
    target = s.from;
  }
  target = Math.max(0, Math.min(s.last, target));   // the ends don't wrap

  // setTab only on a real arrival — a drag that snapped back hasn't arrived
  // anywhere, so it gets the paint and none of the arrival work (see paintTab).
  if (target === activeTab) paintTab(activeTab);
  else setTab(target);

  // The browser can still fire a click on whatever was under the finger when it
  // went down — onVendorTap would drill into a vendor, or open the Maps app.
  if (Math.abs(dx) > SWIPE_SLOP) eatNextClick();
}

function onSwipeResize() {
  // A rotation changes the width the drag was scaled against, so its numbers are
  // now wrong. A soft keyboard or a collapsing URL bar only moves the height —
  // those must not kill a live gesture.
  if (!swipe || tabWidth() === swipe.width) return;
  abortSwipe();
}

// Capture phase on the given element (defaults to the tab track), so it lands
// ahead of every delegated handler inside it (#vendor-carousel, #items,
// #hub-toggle, #back-btn, the Account rows). Self-removing, because a
// swipe that produced no click at all must not then eat a real tap.
function eatNextClick(el = $('tab-track')) {
  let timer = 0;
  const eat = (ev) => { ev.stopPropagation(); ev.preventDefault(); clearTimeout(timer); };
  el.addEventListener('click', eat, { capture: true, once: true });
  timer = setTimeout(() => el.removeEventListener('click', eat, true), 400);
}

/* ---------- spot + History screens: swipe right to back out ----------
   Same axis-lock / fling / commit-by-distance feel as the tab swipe above,
   but scoped to the two overlay screens on .tab-viewport (#vendor and
   #history-screen) and to one direction: a rightward drag backs out of
   whichever one the finger is on. A leftward drag there means nothing, and
   neither screen is inside #tab-track, so the tab swipe never sees these
   touches at all and the two gestures cannot fight over one. */

let pswipe = null;   // the back-gesture in flight, or null; pswipe.pane is the screen it is on

function wirePaneSwipe() {
  // Bound to each screen itself. The spot screen's used to be bound to
  // #tab-home, because the pane was only as tall as its content and a vendor
  // with few rewards left a strip of bare page below it where a touch never
  // reached this listener — the tab swipe took the drag instead, so the
  // back-swipe appeared to work on some spots and not others. As overlays both
  // screens are inset:0 against .tab-viewport, so they always fill the screen
  // and that gap cannot exist.
  //
  // It also means a touch on either screen never reaches the TAB swipe, which
  // is bound to #tab-track — both are outside the track entirely. The explicit
  // "is the vendor open?" guard that used to sit in onSwipeMove is gone with
  // it; the DOM position is the guard now.
  ['vendor', 'history-screen'].forEach((id) => {
    $(id).addEventListener('touchstart', onPaneSwipeStart, { passive: true });
    $(id).addEventListener('touchmove', onPaneSwipeMove, { passive: false });   // non-passive to preventDefault
  });
  window.addEventListener('touchend', onPaneSwipeEnd, { passive: true });
  window.addEventListener('touchcancel', onPaneSwipeEnd, { passive: true });
  window.addEventListener('resize', onPaneSwipeResize);
}

// Hand the pane over to the finger: no transition in the way, so it tracks 1:1.
function beginPaneBackDrag(pane) {
  pane.classList.add('is-dragging');
  paintPaneDrag(pane, 0);
}

// pos 0 = the screen fully covering (drag start), pos 1 = fully dismissed.
// Only the one element moves; the tab underneath is a real page that was
// never hidden, so there is no second pane to counter-animate.
function paintPaneDrag(pane, pos) {
  pane.style.transform = `translateX(${pos * 100}%)`;
}

// One page wide, read off the screen being dragged. Both screens are inset:0
// against .tab-viewport, so this is the same box the tab swipe measures.
function paneWidth(pane) {
  return pane.clientWidth || window.innerWidth;
}

// Give the gesture back without navigating: the screen eases back into place
// from wherever the finger left it.
function abortPaneSwipe() {
  if (!pswipe) return;
  const { pane, axis } = pswipe;
  pswipe = null;
  if (axis === 'x') settlePaneDrag(pane, false);
}

function onPaneSwipeStart(e) {
  if (pswipe) abortPaneSwipe();                  // a stale gesture whose touchend never landed
  if (e.touches.length !== 1) return;            // a second finger is a pinch, never a back-swipe
  const pane = e.currentTarget;
  if (pane.hidden) return;                       // not open — nothing to back out of
  if (pane.classList.contains('is-sliding')) return;              // a slide already owns the axis
  if (document.querySelector('.overlay:not([hidden]), .info-overlay:not([hidden])')) return;
  const t = e.touches[0];
  pswipe = {
    pane,
    id: t.identifier,
    target: t.target,
    x0: t.clientX, y0: t.clientY,
    x: t.clientX, xPrev: t.clientX, tPrev: e.timeStamp,
    v: null,                    // px/ms, smoothed; null until there's a sample
    axis: null,                 // null = undecided, 'x' = ours, 'off' = someone else's
    width: paneWidth(pane),
  };
}

function onPaneSwipeMove(e) {
  if (!pswipe || pswipe.axis === 'off') return;
  if (e.touches.length !== 1) { abortPaneSwipe(); return; }
  const t = e.touches[0];
  if (t.identifier !== pswipe.id) return;
  const dx = t.clientX - pswipe.x0;
  const dy = t.clientY - pswipe.y0;

  if (pswipe.axis === null) {
    if (Math.max(Math.abs(dx), Math.abs(dy)) < SWIPE_SLOP) return;
    // Leftward (or too vertical) isn't the back gesture, and nothing else here wants it.
    if (dx <= 0 || dx < Math.abs(dy) * SWIPE_RATIO) { pswipe.axis = 'off'; return; }
    if (!e.cancelable) { pswipe.axis = 'off'; return; }
    // History's spot chips are a sideways scroller: a rightward drag on them
    // scrolls them back toward All while they have room to, and only past
    // that does it become the back gesture.
    if (scrollerInWay(pswipe.target, dx)) { pswipe.axis = 'off'; return; }
    pswipe.axis = 'x';
    beginPaneBackDrag(pswipe.pane);
  }

  if (e.cancelable) e.preventDefault();

  const dt = e.timeStamp - pswipe.tPrev;
  if (dt > 0) {
    const v = (t.clientX - pswipe.xPrev) / dt;
    pswipe.v = pswipe.v === null ? v : pswipe.v * 0.4 + v * 0.6;   // one jittery sample shouldn't read as a fling
    pswipe.xPrev = t.clientX;
    pswipe.tPrev = e.timeStamp;
  }
  pswipe.x = t.clientX;

  paintPaneDrag(pswipe.pane, Math.max(0, Math.min(1, dx / pswipe.width)));
}

function onPaneSwipeEnd(e) {
  if (!pswipe) return;
  const s = pswipe;
  pswipe = null;
  if (s.axis !== 'x') return;   // the page (or nothing) took this one

  const idle = e.timeStamp - s.tPrev;
  const v = (e.type === 'touchcancel' || idle > SWIPE_IDLE_MS) ? 0 : (s.v ?? 0);
  const dx = s.x - s.x0;

  settlePaneDrag(s.pane, v >= SWIPE_FLING || dx >= s.width * SWIPE_COMMIT);

  // The browser can still fire a click on whatever was under the finger when it
  // went down — a reward card, a History chip, the back button. Scoped to the
  // screen the drag was on: that is where the click would land. (The spot
  // screen's used to be scoped to #tab-home, from when the pane lived inside
  // it; as an overlay its clicks never reached there.)
  if (Math.abs(dx) > SWIPE_SLOP) eatNextClick(s.pane);
}

function onPaneSwipeResize() {
  if (!pswipe || paneWidth(pswipe.pane) === pswipe.width) return;
  abortPaneSwipe();
}

// Finish the drag from wherever the finger left it: `commit` slides the rest
// of the way out, same as tapping the screen's back arrow; otherwise the
// screen springs back into place. Records its slide in paneSlides exactly
// like slidePaneIn() does, so an interrupting nav can still cut it short.
function settlePaneDrag(pane, commit) {
  pane.classList.remove('is-dragging');

  if (commit) {
    // The screen's own way out does the rest and animates the pane the
    // remaining distance off the right edge: the inline transform the drag
    // left behind is cleared inside slidePaneOut, so the class-driven
    // translateX(100%) is what the transition runs to. For a spot,
    // backToHome(true) also clears the spot and refreshes balances.
    if (pane.id === 'history-screen') {
      closeHistoryScreen(true);
    } else {
      vendorOrigin = TAB.home;
      backToHome(true);
    }
    return;
  }

  // Not committed: spring back into place from wherever the finger let go. The
  // inline transform is the START of that transition, so it is cleared only
  // after .is-sliding is armed and a layout has been forced against it.
  pane.classList.add('is-sliding');
  void pane.offsetWidth;
  pane.style.transform = '';

  const settle = (e) => {
    if (e && e.target !== pane) return;
    endPaneSlide(pane);
  };
  paneSlides[pane.id] = { settle, timer: setTimeout(settle, 420) };
  pane.addEventListener('transitionend', settle);
}

/* ---------- history screen ----------
   Opened from Account (#account-history), over it. See index.html for why it
   is an overlay on .tab-viewport and not a page in the track. Everything below
   the open/close is what the History TAB ran, unchanged. */

function historyScreenOpen() {
  return $('history-screen').classList.contains('is-open');
}

// Slide History in over Account, and refetch it every time: the refresh that
// landing on the old History tab did (in setTab). The fetch is also what turns
// the live updates on. historyLoaded is only ever set inside loadHistory(), and
// the socket pushes that repaint the list are gated on it, so a screen opened
// without this call would sit on its skeleton forever with no error.
function openHistoryScreen(e) {
  slidePaneIn($('history-screen'));
  loadHistory();
  // Focus moves in only for a keyboard open (detail 0: Enter/Space, not a tap),
  // the hub's rule: a tap that moved focus would flash a ring on a phone.
  if (e && e.detail === 0) $('history-back').focus({ preventScroll: true });
}

// `animate` slides it out to the right, revealing Account; without it the
// screen is parked instantly (a tab change, sign-out). When it reveals Account,
// focus left inside goes back to the row that opened it, or it would sit on an
// element that is about to be display:none. Not on a park: that is a tab
// change, and the row would be on a page sliding off the screen.
function closeHistoryScreen(animate = true) {
  const screen = $('history-screen');
  if (screen.hidden) return;        // setTab calls this on every tab change
  const hadFocus = animate && screen.contains(document.activeElement);
  slidePaneOut(screen, animate);
  if (hadFocus) $('account-history').focus({ preventScroll: true });
}


// Must match the route's own default and ceiling (src/routes/student.js).
const HISTORY_DAYS = 30;
const HISTORY_DAYS_MAX = 360;

// How wide a window the tab is showing, and which spot it is filtered to. Both
// live in memory only: they are a way of looking at the list, not a setting, so
// a student who comes back tomorrow starts at the default window with every spot
// in view — the same posture spotsFilter takes on the directory.
//
// historyDays rides on EVERY fetch, including the two background ones. A scan
// landing at the counter fires loadHistory() with no arguments, and without the
// window in module state that push would snap a list the student just expanded
// back to 30 days under their thumb.
let historyDays = HISTORY_DAYS;
let historyVendor = 'all';   // vendor_id the chips are filtering to, or 'all'
let historyMore = false;     // the server says there is something older to reach
let historyTruncated = false; // …and that the feed came back capped, not complete
let historyRows = [];        // the last payload, unfiltered — what the chips are built from
let historySeq = 0;          // which fetch is the newest one out (cf. the admin roster's pager)

async function loadHistory() {
  const seq = ++historySeq;
  try {
    const res = await authFetch(`/api/me/history?days=${historyDays}`);
    if (!res.ok) throw new Error();
    const body = await res.json();
    // A "Load older" and a background push can be in flight at once, and the
    // wider request is not necessarily the one that lands last. Anything that
    // isn't the newest request is dropped rather than painted, or the rows on
    // screen and the window the strapline claims for them disagree.
    if (seq !== historySeq) return;
    // The route still answers a paramless request with a bare array, for clients
    // cached from before the window existed. We always name a window, so this is
    // the envelope — but read both shapes rather than trust one, because the
    // failure mode of guessing wrong is a silently empty tab, not an error.
    const envelope = !Array.isArray(body);
    historyMore = envelope && body.hasMore === true;
    historyTruncated = envelope && body.truncated === true;
    renderHistory(envelope ? (body.items ?? []) : body);
    historyLoaded = true;
  } catch {
    if (seq !== historySeq) return;   // a superseded request's failure is not this view's
    $('history-loading').hidden = true;
    if (!historyLoaded) {          // keep any existing list on a transient refresh failure
      $('history-list').innerHTML = '';
      $('history-empty').textContent = 'Couldn’t load your activity. Check your connection and try again.';
      $('history-empty').hidden = false;
      // …and with no rows there is nothing to filter or extend.
      $('history-filters').hidden = true;
      $('history-more').hidden = true;
    }
  }
}

// The spots this payload actually has rows for, in the order they first appear —
// the feed is newest-first, so that is most-recently-active first.
//
// A row with no vendor belongs to no spot and gets no chip: community grants
// ship vendor_id: null, and so does a transaction whose vendor the operator has
// since deleted (migration-017). Both stay visible under "All", which is where a
// student would look for them.
function historySpots(items) {
  const spots = new Map();
  items.forEach((tx) => {
    if (!tx.vendor_id || spots.has(tx.vendor_id)) return;
    spots.set(tx.vendor_id, { id: tx.vendor_id, name: tx.vendors?.name ?? 'Vendor' });
  });
  return [...spots.values()];
}

// Chips are rebuilt on every render, because every render can come from a socket
// push. The selected one is therefore re-applied from historyVendor and never
// read back off the DOM, or a scan at the counter would silently clear the
// filter. The row element itself is only ever refilled, never replaced, so the
// delegated listener in wireHistory() survives the rebuild.
function renderHistoryFilters(spots) {
  const row = $('history-filters');
  if (spots.length < 2) {          // one spot is not a choice
    row.innerHTML = '';
    row.hidden = true;
    return;
  }
  const left = row.scrollLeft;     // a background refresh must not scroll the row home
  // Tapping a chip rebuilds the row the chip lives in, so without this a
  // keyboard or switch user loses focus to <body> on every activation and the
  // next Tab restarts from the top of the page.
  const held = document.activeElement;
  const refocus = held && held.parentNode === row ? held.dataset.vendor : null;
  let refocused = null;

  row.innerHTML = '';
  [{ id: 'all', name: 'All' }, ...spots].forEach((spot) => {
    const chip = document.createElement('button');
    const on = spot.id === historyVendor;
    chip.type = 'button';
    chip.className = on ? 'hfilter is-selected' : 'hfilter';
    chip.dataset.vendor = spot.id;
    chip.setAttribute('aria-pressed', on ? 'true' : 'false');
    chip.textContent = spot.name;  // not innerHTML: a vendor name is theirs to choose
    if (refocus && spot.id === refocus) refocused = chip;
    row.appendChild(chip);
  });
  row.hidden = false;
  row.scrollLeft = left;
  if (refocused) refocused.focus();
}

function renderHistory(items) {
  const list = $('history-list');
  $('history-loading').hidden = true;
  historyRows = items;

  // Chips come from the payload, so a spot with nothing left inside the current
  // window takes the filter back to All rather than leaving the tab filtered to
  // a chip that is no longer on screen. `spots.length < 2` is that same case
  // wearing a different hat: the row hides itself below two spots, and a filter
  // left running with no chip to clear it strands the tab — every grant and
  // every deleted-vendor row gone, and nothing on screen to tap to get back.
  const spots = historySpots(items);
  const stranded = spots.length < 2 || !spots.some((s) => s.id === historyVendor);
  if (historyVendor !== 'all' && stranded) historyVendor = 'all';
  renderHistoryFilters(spots);

  // The window — unless the feed came back capped, in which case the honest line
  // is how many rows this is, not a span of days the list does not cover.
  $('history-sub').textContent = historyTruncated
    ? `Your most recent ${items.length} items`
    : `Your last ${historyDays} days`;
  $('history-more').hidden = !historyMore;

  // Filter BEFORE the loop below, never by hiding rows afterwards: the day
  // dividers are emitted on day-change while walking the list, so a hidden row
  // would leave its "YESTERDAY" heading standing over nothing.
  const shown = historyVendor === 'all'
    ? items
    : items.filter((tx) => tx.vendor_id === historyVendor);

  list.innerHTML = '';
  if (!shown.length) {
    // Three messages share this one paragraph — the two here and the connection
    // failure in loadHistory() — and it is never reset when hidden, so each
    // branch has to write its own text rather than just unhide it.
    $('history-empty').textContent = items.length
      ? 'No activity at this spot in this window.'
      : `Nothing in the last ${historyDays} days. Every time you earn or spend points, it shows up here.`;
    $('history-empty').hidden = false;
    // "Find a spot" only for a truly empty window, not a filtered one: there,
    // the way out is the All chip right above, not another tab.
    $('history-find-spot').hidden = items.length > 0;
    return;
  }
  $('history-empty').hidden = true;
  $('history-find-spot').hidden = true;

  let lastDay = null;
  shown.forEach((tx) => {
    const day = dayLabel(new Date(tx.created_at));
    if (day !== lastDay) {
      lastDay = day;
      const h = document.createElement('p');
      h.className = 'history-day';
      h.textContent = day;
      list.appendChild(h);
    }
    list.appendChild(historyRow(tx));
  });
}

// #history-filters and #history-more are stable elements — only the chips inside
// the row are replaced — so both bind exactly once, here. Nothing inside
// #history-list takes a listener: renderHistory() replaces that subtree on every
// socket push, and a handler bound to a row would go with it (the same tearing
// wireTabSwipe() has to put its release on window for).
function wireHistory() {
  $('history-filters').addEventListener('click', (e) => {
    const chip = e.target.closest('.hfilter');
    if (!chip) return;
    if (chip.dataset.vendor === historyVendor) return;
    historyVendor = chip.dataset.vendor;
    renderHistory(historyRows);      // no fetch: the rows are already here
  });
  $('history-more').addEventListener('click', onHistoryMore);
}

// One more window's worth. It goes through loadHistory() rather than fetching on
// its own because historyLoaded is only ever set in there, and both background
// refreshers are gated on it (see the header note) — a pager with its own fetch
// would quietly turn the live updates off.
async function onHistoryMore() {
  const btn = $('history-more');
  if (btn.disabled) return;          // one window per tap, however fast the taps
  historyDays = Math.min(historyDays + HISTORY_DAYS, HISTORY_DAYS_MAX);
  btn.disabled = true;
  btn.textContent = 'Loading…';
  try {
    await loadHistory();
  } finally {
    btn.disabled = false;
    btn.textContent = 'Load older';
  }
}

// Back to the first-load state. historyLoaded = false alone only stops the
// background refreshes — it doesn't unpaint anything, so without this a
// sign-out leaves one student's rows on screen for whoever signs in next on the
// same device, right up until their own fetch returns.
function dropHistory() {
  $('history-list').innerHTML = '';
  $('history-loading').hidden = false;
  $('history-empty').hidden = true;
  $('history-find-spot').hidden = true;   // only renderHistory decides, per student, if it shows
  // The chips name the spots this student goes to, which is the one part of the
  // tab that would still be readable during the next student's fetch — and a
  // stale window would quietly widen theirs too.
  $('history-filters').innerHTML = '';
  $('history-filters').hidden = true;
  $('history-more').hidden = true;
  // The strapline is painted from historyDays, so resetting the variable alone
  // would leave the next student's skeleton sitting under "Your last 120 days".
  $('history-sub').textContent = `Your last ${HISTORY_DAYS} days`;
  historyRows = [];
  historyDays = HISTORY_DAYS;
  historyVendor = 'all';
  historyMore = false;
  historyTruncated = false;
  historySeq++;      // a fetch still in flight belongs to the student who just left
}

/** How a community-point grant reads in History, by the ledger's `kind`. */
const GRANT_TITLES = {
  referral_friend: 'Invite bonus',
  // Reads the moment the friend signs up, not when they first buy something
  // (migration-058). Old rows carry the same `kind` and get this title too,
  // which is fine — "joined" was true of them then as well, it just wasn't the
  // part being paid for.
  referral_referrer: 'A friend joined with your invite',
  signup_domain: 'Signup bonus',
  daily_game: 'Daily Jam',
};

function historyRow(tx) {
  // A community-point grant (migration-039): an incentive payout, or points an
  // operator gave by hand. It has no vendor and is not a transaction at all —
  // the server shapes it into this envelope so the day-grouped list doesn't
  // have to interleave two feeds. Handled before everything below because none
  // of the vendor/reward logic applies to it.
  if (tx.type === 'grant') {
    const gtime = new Date(tx.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const gtitle = GRANT_TITLES[tx.grant_kind] ?? 'Bonus points';
    // The operator's own note on a manual grant is the only honest explanation
    // of why it happened, so it wins over the generic "added by WeRewards".
    const gsub = [tx.reason || 'added by WeRewards', gtime].filter(Boolean).join(' · ');
    const grow = document.createElement('div');
    grow.className = 'history-row transfer';
    grow.innerHTML = `
      <span class="hr-icon">🎉</span>
      <span class="hr-body">
        <span class="hr-title">${escapeHtml(gtitle)}</span>
        <span class="hr-sub">${escapeHtml(gsub)}</span>
      </span>
      <span class="hr-points">+${Number(tx.community_points) || 0}<small>community</small></span>`;
    return grow;
  }

  // A paid review (migration-066): vendor points with no purchase behind them.
  // The server shapes it into this envelope; none of the reward/undo logic below
  // applies to it.
  if (tx.type === 'review') {
    const rtime = new Date(tx.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    const rrow = document.createElement('div');
    rrow.className = 'history-row earn';
    rrow.innerHTML = `
      <span class="hr-icon">⭐</span>
      <span class="hr-body">
        <span class="hr-title">${escapeHtml(`Reviewed ${tx.vendors?.name ?? 'a spot'}`)}</span>
        <span class="hr-sub">${escapeHtml(`first review · ${rtime}`)}</span>
      </span>
      <span class="hr-points">+${Number(tx.points) || 0}<small>pts</small></span>`;
    return rrow;
  }

  const earn = tx.type === 'earn';
  // A community transfer (migration-027): the student moved pool points INTO
  // this vendor's balance. Without its own branch it would fall into the
  // redeem arm and render as "Redeemed a reward · −80", which is backwards.
  const transfer = tx.type === 'community_transfer';
  // Falls back to a generic label when the vendor is gone: a deleted vendor
  // (admin dashboard) leaves anonymized transactions with vendor_id → null, so
  // the joined vendors row is missing (migration-017).
  const vendorName = tx.vendors?.name ?? 'Vendor';
  const reward = tx.rewards?.title;
  const time = new Date(tx.created_at).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

  // earn → "Earned at X" + "$Y spent"; redeem → "Redeemed <reward>" + "at X";
  // transfer → "Moved to X" + where they came from
  // A reversal is a compensating row carrying the ORIGINAL row's type with every
  // number negated, so without this it renders as a second identical entry:
  // redeem then undo reads as two redemptions.
  const undone = tx.reverses != null;
  const title = undone
    ? (transfer ? 'Undone move' : earn ? `Undone at ${vendorName}` : 'Undone redemption')
    : transfer
      ? `Moved to ${vendorName}`
      : earn
        ? `Earned at ${vendorName}`
        : (reward ? `Redeemed ${reward}` : 'Redeemed a reward');
  // Earn rows also surface the 50% that rode along ("+15 pts · +7 community"; 10% before migration-068);
  // a compensating row's negative community_points stays out of the sub.
  const mint = earn && (tx.community_points ?? 0) > 0 ? `+${tx.community_points} community` : null;
  const sub = transfer
    ? `from your community points · ${time}`
    : earn
      ? [tx.dollar_amount != null ? `$${Number(tx.dollar_amount).toFixed(2)} spent` : null, mint, time].filter(Boolean).join(' · ')
      : `at ${vendorName} · ${time}`;

  // A visits redemption costs 0 points, so the usual chip would read "−0 pts".
  // Show what was actually spent instead (migration-029). Both arms sign from
  // the stored number rather than assuming it: a reversal negates it, so the old
  // `+${tx.points}` printed the literal "+-150" on an undone earn, and a
  // reversed visits row must read "+12", not another "12".
  const sign = (n) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${Math.abs(n)}`;
  // A free item (migration-067) is a redeem row of 0 points, so it says Free.
  const chip = tx.paid_with === 'visits'
    ? `${sign(-(tx.visits_spent ?? 0))}<small>visits</small>`
    : tx.type === 'redeem' && tx.points === 0
      ? 'Free'
      : `${sign(tx.points)}<small>pts</small>`;

  const row = document.createElement('div');
  row.className = `history-row ${transfer ? 'transfer' : earn ? 'earn' : 'redeem'}`;
  row.innerHTML = `
    <span class="hr-icon">${transfer ? '🫂' : earn ? '✨' : '🎁'}</span>
    <span class="hr-body">
      <span class="hr-title">${escapeHtml(title)}</span>
      <span class="hr-sub">${escapeHtml(sub)}</span>
    </span>
    <span class="hr-points">${chip}</span>`;
  return row;
}

// "Today" / "Yesterday" / "Mon, Jul 8" — used for the day dividers.
function dayLabel(d) {
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const that = new Date(d); that.setHours(0, 0, 0, 0);
  const diff = Math.round((today - that) / 86_400_000);
  if (diff === 0) return 'Today';
  if (diff === 1) return 'Yesterday';
  return d.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' });
}

async function authFetch(path, opts = {}) {
  const { data } = await sb.auth.getSession();
  return fetch(path, {
    ...opts,
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${data?.session?.access_token ?? ''}`,
      ...(opts.headers || {}),
    },
  });
}

/* ---------- QR codes (earn + redeem) ---------- */

// Payloads are a shared contract with the vendor terminal:
//   earn → WRW:E:<6 digits>      redeem → WRW:R:<4 digits>
// Uppercase keeps the QR in alphanumeric mode (a version-1 symbol with big,
// fast-scanning modules). The numeric code itself is exactly what the server
// mints — the QR is pure transport, and reading the digits out loud at the
// counter still works as the fallback.
//
// `mode` is the encoder's, and the two callers want different ones. The earn and
// redeem payloads are uppercase by construction, so Alphanumeric packs them into
// a smaller symbol with bigger, easier-to-scan modules. The ambassador QR
// carries a URL, and QR Alphanumeric mode has NO LOWERCASE IN ITS ALPHABET —
// asking for it there throws inside the encoder rather than degrading, which is
// why this is a parameter and not a guess made per call site.
function drawQr(canvas, payload, targetCss, mode = 'Alphanumeric') {
  const qr = qrcode(0, 'M');               // 0 = smallest version that fits
  qr.addData(payload, mode);               // library default is Byte
  qr.make();

  // Crispness: an integer number of device pixels per module (including a
  // 4-module quiet zone on all sides), and a canvas whose CSS size maps 1:1
  // onto those device pixels — no fractional scaling, so edges never blur.
  const quiet = 4;
  const count = qr.getModuleCount();
  const units = count + quiet * 2;
  const dpr = window.devicePixelRatio || 1;
  const scale = Math.max(2, Math.round((targetCss * dpr) / units));
  const px = units * scale;

  canvas.width = px;
  canvas.height = px;
  canvas.style.width = `${px / dpr}px`;
  canvas.style.height = `${px / dpr}px`;

  // Always dark-on-white, hard-coded on purpose: the QR must NOT follow the
  // app theme (no CSS vars here) — an inverted or low-contrast QR is a known
  // real-world scan failure.
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.isDark(r, c)) ctx.fillRect((c + quiet) * scale, (r + quiet) * scale, scale, scale);
    }
  }
}

/* ---------- landing: the QR in the hero mock card ---------- */

// Decorative only — the hero card is aria-hidden, and this is a sample earn
// payload, not a live code (nothing mints one for a signed-out visitor). It
// exists so the landing shows what the home screen actually looks like now
// that the QR, not the digits, is the thing students hold up at the counter.
function drawMockQr() {
  try {
    // 116, not 130, and the exact number is load-bearing. This canvas is on the
    // landing page, which is now served visible to crawlers, so any resize it
    // does after first paint is a measured layout shift on the LCP viewport.
    //
    // drawQr picks scale = round(target * dpr / units) with units = 29 here, so
    // the CSS size it settles on is (29 * scale) / dpr. At 116 the arithmetic is
    // exact: scale comes out as 4 * dpr for dpr 1, 2 and 3, and the CSS size is
    // 116px on all three. At 130 it was 116px, 130.5px and 125.67px, so the box
    // moved by up to 14px depending on the device. The <canvas width/height> in
    // index.html reserves that same 116px box before this ever runs.
    drawQr($('mock-code-qr'), 'WRW:E:742916', 116);
  } catch {
    $('mock-code').hidden = true;   // no encoder → drop the block rather than leave an empty white box
  }
}

/* ---------- the earn code (the sheet behind the bottom bar's Earn button) ---------- */

function startMyCode() {
  refreshMyCode();
  if (!myCodeTimer) myCodeTimer = setInterval(refreshMyCode, 120_000);
}

function stopMyCode() {
  clearInterval(myCodeTimer);
  myCodeTimer = null;
  clearTimeout(myCodeRetry);
  myCodeRetry = null;
}

/* THE FIRST CALL IS THE ONLY ONE A STUDENT CAN SEE FAIL.
   A failed REFRESH is invisible and harmless: the code on screen stays put and
   is still live, because the server mints them for 300s and this loop runs every
   120s, so one miss is covered twice over. A failed FIRST call is different —
   nothing has ever been painted, so the sheet opens on the ••••••  placeholder
   from index.html with no QR and no explanation, and the next attempt is two
   minutes away.

   Two short retries close that window. Deliberately only while no code has been
   shown yet, and deliberately not a general-purpose backoff: the server already
   retries its own gateway blips (src/lib/supabase.js), so what is left here is
   the phone's own connection dropping for a second on campus wifi — which is far
   more common than anything upstream and was costing the student the full 120s.
   Idempotent on the server (one live code per student, migration-056), so an
   extra attempt cannot mint a second code. */
const MY_CODE_RETRY_MS = [1500, 4000];
let myCodeRetry = null;
let myCodeAttempt = 0;

async function refreshMyCode() {
  try {
    const res = await authFetch('/api/me/earn-code', { method: 'POST' });
    if (!res.ok) throw new Error();
    const { code } = await res.json();
    $('my-code-value').textContent = code;   // digits first: the QR is transport, they're the fallback
    // The sheet grows to fit the QR, so this is what decides how far up the
    // screen it reaches: width minus the body's gutters, height minus the grab
    // strip and the digits below. Capped at 300 so it doesn't balloon on a
    // tablet, floored at 180 so a cramped landscape phone still gets a scannable
    // symbol (there the sheet hits its max-height and the body scrolls).
    const room = Math.min(window.innerWidth - 90, window.innerHeight - 300);
    drawQr($('my-code-qr'), `WRW:E:${code}`, Math.max(180, Math.min(300, room)));
    $('my-code-qr-card').hidden = false;     // stays hidden until the first successful render
    myCodeAttempt = 0;                       // a later blip gets its own two tries
  } catch {
    // Keep the last code + QR visible on a transient failure rather than blanking
    // them — and if there has never BEEN one, try again shortly (see above).
    const painted = $('my-code-qr-card') && !$('my-code-qr-card').hidden;
    const delay = MY_CODE_RETRY_MS[myCodeAttempt];
    if (!painted && delay != null) {
      myCodeAttempt += 1;
      clearTimeout(myCodeRetry);
      // One timer, replaced rather than stacked: a token refresh re-entering
      // render() calls startMyCode() again, and two loops racing here is how a
      // student ends up watching the digits change.
      myCodeRetry = setTimeout(refreshMyCode, delay);
    }
  }
}

/* ---------- Earn → the full-screen earn code sheet ---------- */

// "Halfway" is measured against the sheet's own height, which it re-reads at
// every grab — the sheet is content-sized, so that height moves. Released past
// 50% it carries on down and closes, anything less springs back to the top. One
// pointer-event path covers touch, pen, and mouse.
let earnDrag = null;

function openEarnSheet() {
  const ov = $('earn-modal');
  if (ov.classList.contains('is-open')) return;
  // Note the guard is on is-open, not on hidden: hidden stays false through the
  // 400ms close animation, and reopening inside that window has to catch the
  // sheet on its way down rather than being swallowed.
  const card = $('earn-card');
  earnDrag = null;
  card.classList.remove('is-dragging');
  card.style.transform = '';        // clear anything a previous drag left behind
  ov.hidden = false;
  void ov.offsetWidth;              // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('show-code-btn').setAttribute('aria-expanded', 'true');
  refreshMyCode();                  // freshest code, and a QR sized to this viewport
  $('earn-close').focus({ preventScroll: true });
}

function closeEarnSheet() {
  const ov = $('earn-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;  // already closing/closed
  const card = $('earn-card');
  earnDrag = null;
  card.classList.remove('is-dragging');
  card.style.transform = '';         // hand the slide-down back to the CSS transition
  ov.classList.remove('is-open');
  const btn = $('show-code-btn');
  btn.setAttribute('aria-expanded', 'false');
  // Only pull focus back if it's still inside the sheet — otherwise a close
  // triggered by something else (sign-out, Esc from elsewhere) would yank it.
  if (card.contains(document.activeElement)) btn.focus({ preventScroll: true });
  setTimeout(() => {
    if (!ov.classList.contains('is-open')) ov.hidden = true;   // unless it reopened mid-slide
  }, 400);
}

// Points just landed from a counter scan (the realtime 'balance' handler). If
// the code is still up, close it and say what arrived: under the sheet is Home,
// where the only other sign is a card's number changing. Not when the spot's
// own screen is under it (`toasted`), whose meter already pops "+N pts", and
// nothing at all when the sheet is not open, so no other screen gains a toast.
function closeEarnSheetOnEarn(earned, v, toasted) {
  if (!$('earn-modal').classList.contains('is-open')) return;
  closeEarnSheet();
  if (!toasted) showToast(`✨  +${earned} pts${v?.name ? ` at ${v.name}` : ''}`, 'gain');
}

// Hard reset, no animation — for sign-out, where the app shell disappears out
// from under the sheet and sliding it down over the landing page looks broken.
function dropEarnSheet() {
  const ov = $('earn-modal');
  const card = $('earn-card');
  earnDrag = null;
  card.classList.remove('is-dragging');
  card.style.transform = '';
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('show-code-btn').setAttribute('aria-expanded', 'false');
}

// How far down the sheet is sitting *right now* — mid-transition included, which
// is why this reads the composited matrix rather than any value we stored.
function sheetOffset(card) {
  const t = getComputedStyle(card).transform;
  if (!t || t === 'none') return 0;
  try { return new DOMMatrixReadOnly(t).m42; } catch { return 0; }
}

function onEarnDragStart(e) {
  if (earnDrag) return;                                 // one finger owns the sheet
  if (!$('earn-modal').classList.contains('is-open')) return;   // not on one that's leaving
  if (e.target.closest('#earn-close')) return;          // the ✕ is a tap, not a handle
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const card = $('earn-card');
  // Grabbing the pill mid-animation (the slide-up, or a snap-back still in
  // flight) must not teleport the sheet: pin it to where it visually is, and
  // only then cut the easing, so the finger picks it up exactly where it was.
  const base = sheetOffset(card);
  card.style.transform = `translateY(${base}px)`;
  card.classList.add('is-dragging');
  earnDrag = {
    id: e.pointerId,
    y0: e.clientY,
    base,
    dy: base,
    height: card.getBoundingClientRect().height || window.innerHeight,
  };
  e.currentTarget.setPointerCapture(e.pointerId);   // keep the moves coming past the strip
}

function onEarnDragMove(e) {
  if (!earnDrag || e.pointerId !== earnDrag.id) return;
  // downward only — dragging up would tear the sheet off the top of the screen
  earnDrag.dy = Math.max(0, earnDrag.base + (e.clientY - earnDrag.y0));
  $('earn-card').style.transform = `translateY(${earnDrag.dy}px)`;
}

function onEarnDragEnd(e) {
  if (!earnDrag || e.pointerId !== earnDrag.id) return;
  const { dy, height } = earnDrag;
  earnDrag = null;
  const card = $('earn-card');
  card.classList.remove('is-dragging');   // easing back on for either outcome…
  void card.offsetWidth;                  // …with the dragged offset as its start point
  if (dy >= height / 2) closeEarnSheet(); // past halfway → let it carry on down
  else card.style.transform = '';         // short of it → snap cleanly back to the top
}

/* ---------- ambassador code (migration-053) ----------
   An ambassador is an ordinary student who also has a short code in /admin. The
   Account tab grows a button for them, and that button opens the same kind of
   sheet the earn code uses, holding the QR a recruit scans and the code they
   put in a bio.

   ⚠ THE QR IS A URL, NOT A CODE, and that is the one thing here that is not
   like the earn sheet. The earn QR carries "WRW:E:<digits>" and is read by the
   vendor terminal, which knows the contract. This one is read by a stranger's
   camera app, which will only ever offer to open a link — so it encodes the
   full https://…/r/<CODE> the operator printed on their card, and the SERVER
   builds that string (see GET /api/me/ambassador) rather than this file
   assembling it from location.origin. One origin, decided in one place, so a
   student on a staging host cannot hand somebody a link into staging.

   NOTHING HERE IS TRUSTED TO BE PRESENT. A deployment where migration-053 has
   not been applied answers `{ ambassador: null }` for everybody, which is the
   same answer every non-ambassador gets, so this whole feature simply does not
   appear rather than erroring. */

let ambassadorState = null;   // last /api/me/ambassador payload's row, or null

// Who this is: called once per sign-in, from render(). Silent about every
// failure — the button stays hidden, which is what it already was.
async function loadAmbassador() {
  try {
    const res = await authFetch('/api/me/ambassador');
    if (!res.ok) return;                 // leave the button as it is
    const { ambassador } = await res.json();
    ambassadorState = ambassador ?? null;
  } catch {
    return;                              // offline — same
  }

  const btn = $('ambassador-btn');
  const title = $('ambassador-title');
  if (!btn || !title) return;
  if (!ambassadorState?.code || !ambassadorState.shareUrl) {
    // Covers the ordinary case (not an ambassador) AND the one that matters:
    // an ambassador who has just been paused. Their button has to go away on
    // the next sign-in, because the link behind it now redirects home.
    title.hidden = true;
    btn.hidden = true;
    dropAmbassadorSheet();               // …and it must not be left open over the tab
    return;
  }

  // The line under the button, written BEFORE it is unhidden so it is never
  // reachable without one. Three states, ranked by what the ambassador most
  // wants to know: nobody yet, people who joined, and what that has paid.
  const { code, signups, pointsEarned } = ambassadorState;
  let desc;
  if (!signups) {
    desc = `Code ${code} · nobody has joined through it yet`;
  } else if (pointsEarned > 0) {
    desc = `Code ${code} · ${signups} joined · ${pointsEarned} points earned`;
  } else {
    desc = `Code ${code} · ${signups} joined`;
  }
  $('ambassador-btn-desc').textContent = desc;
  title.hidden = false;
  btn.hidden = false;
}

// Put the section away and forget whose it was. Called on sign-out, where
// loadAmbassador() cannot be relied on to do it: it returns early on a network
// failure and leaves the button exactly as it found it, which would show the
// previous student's code to the next one on a phone with no signal.
function resetAmbassador() {
  ambassadorState = null;
  const btn = $('ambassador-btn');
  const title = $('ambassador-title');
  if (btn) btn.hidden = true;
  if (title) title.hidden = true;
}

/* ---------- the sheet ----------
   Deliberately its own open/close/drag rather than a generalised one shared
   with #earn-modal. That sheet re-fetches a code that expires every two minutes
   and is the flow a student runs at a till; this one shows a string that does
   not change and is opened a handful of times a term. Merging them would mean
   one function carrying both sets of conditions, and the earn path is the one
   that must not break. The mechanics below are the same three transitions and
   they read the same, which is the part that actually has to match. */

let ambassadorDrag = null;

function openAmbassadorSheet() {
  if (!ambassadorState?.shareUrl) return;   // no code → nothing to show
  const ov = $('ambassador-modal');
  // Guard on is-open, not on hidden: hidden stays false through the 400ms close
  // animation, and reopening inside that window has to catch the sheet on its
  // way down rather than being swallowed. Same note as openEarnSheet.
  if (ov.classList.contains('is-open')) return;
  const card = $('ambassador-card');
  ambassadorDrag = null;
  card.classList.remove('is-dragging');
  card.style.transform = '';
  ov.hidden = false;
  void ov.offsetWidth;                      // reflow so the slide-up runs
  ov.classList.add('is-open');
  $('ambassador-btn').setAttribute('aria-expanded', 'true');
  renderAmbassadorSheet();                  // …sized to THIS viewport
  $('ambassador-close').focus({ preventScroll: true });
}

// Paint the sheet's contents. Split out from the open above because the QR is
// sized to the viewport, so a rotation while it is up has to redraw it.
function renderAmbassadorSheet() {
  const a = ambassadorState;
  if (!a) return;
  $('ambassador-value').textContent = a.code;
  // The link without its scheme: it is here to be checked against a printed
  // card, and "https://" is eight characters of every line that carries no
  // information. The QR and the share button carry the real thing.
  $('ambassador-link').textContent = a.shareUrl.replace(/^https?:\/\//, '');

  const stats = $('ambassador-stats');
  if (a.signups > 0) {
    const paid = a.pointsEarned > 0 ? ` · ${a.pointsEarned} points earned` : '';
    stats.textContent = `${a.signups} joined through your code${paid}`;
    stats.hidden = false;
  } else if (a.points > 0) {
    // Nobody yet, but there is money on it — worth saying, because it is the
    // reason to hold the screen up to somebody.
    stats.textContent = `You get ${a.points} points for each person who joins`;
    stats.hidden = false;
  } else {
    stats.hidden = true;
  }

  try {
    // The same arithmetic the earn sheet uses: the sheet grows to fit the QR, so
    // this is what decides how far up the screen it reaches. Capped at 300 so it
    // doesn't balloon on a tablet, floored at 180 so a cramped landscape phone
    // still gets a scannable symbol. 320 rather than the earn sheet's 300
    // because there is a share button under this one.
    const room = Math.min(window.innerWidth - 90, window.innerHeight - 320);
    drawQr($('ambassador-qr'), a.shareUrl, Math.max(180, Math.min(300, room)), 'Byte');
    $('ambassador-qr-card').hidden = false;
  } catch {
    // No encoder, or a payload it refused. The code and the link below are still
    // on screen and both still work, so drop the box rather than leave a blank
    // white square that looks like a QR nobody can scan.
    $('ambassador-qr-card').hidden = true;
  }
}

function closeAmbassadorSheet() {
  const ov = $('ambassador-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;   // already closing/closed
  const card = $('ambassador-card');
  ambassadorDrag = null;
  card.classList.remove('is-dragging');
  card.style.transform = '';         // hand the slide-down back to the CSS transition
  ov.classList.remove('is-open');
  const btn = $('ambassador-btn');
  btn.setAttribute('aria-expanded', 'false');
  // Only pull focus back if it is still inside the sheet — a close triggered by
  // something else (sign-out, Esc from elsewhere) must not yank it.
  if (card.contains(document.activeElement)) btn.focus({ preventScroll: true });
  setTimeout(() => {
    if (!ov.classList.contains('is-open')) ov.hidden = true;    // unless it reopened mid-slide
  }, 400);
}

// Hard reset, no animation — for sign-out (same reason as dropEarnSheet): the
// app shell disappears out from under the sheet, and sliding it down over the
// landing page looks broken.
function dropAmbassadorSheet() {
  const ov = $('ambassador-modal');
  const card = $('ambassador-card');
  if (!ov || !card) return;
  ambassadorDrag = null;
  card.classList.remove('is-dragging');
  card.style.transform = '';
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('ambassador-btn').setAttribute('aria-expanded', 'false');
}

function onAmbassadorDragStart(e) {
  if (ambassadorDrag) return;                                          // one finger owns the sheet
  if (!$('ambassador-modal').classList.contains('is-open')) return;    // not one that's leaving
  if (e.target.closest('#ambassador-close')) return;                   // the X is a tap, not a handle
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const card = $('ambassador-card');
  // Grabbing mid-animation must not teleport the sheet: pin it where it visually
  // is, and only then cut the easing.
  const base = sheetOffset(card);
  card.style.transform = `translateY(${base}px)`;
  card.classList.add('is-dragging');
  ambassadorDrag = {
    id: e.pointerId,
    y0: e.clientY,
    base,
    dy: base,
    height: card.getBoundingClientRect().height || window.innerHeight,
  };
  e.currentTarget.setPointerCapture(e.pointerId);
}

function onAmbassadorDragMove(e) {
  if (!ambassadorDrag || e.pointerId !== ambassadorDrag.id) return;
  // downward only — dragging up would tear the sheet off the top of the screen
  ambassadorDrag.dy = Math.max(0, ambassadorDrag.base + (e.clientY - ambassadorDrag.y0));
  $('ambassador-card').style.transform = `translateY(${ambassadorDrag.dy}px)`;
}

function onAmbassadorDragEnd(e) {
  if (!ambassadorDrag || e.pointerId !== ambassadorDrag.id) return;
  const { dy, height } = ambassadorDrag;
  ambassadorDrag = null;
  const card = $('ambassador-card');
  card.classList.remove('is-dragging');      // easing back on for either outcome…
  void card.offsetWidth;                     // …with the dragged offset as its start point
  if (dy >= height / 2) closeAmbassadorSheet();
  else card.style.transform = '';            // short of halfway → snap back to the top
}

/* Hand the link to the OS share sheet where there is one, and fall back to the
   clipboard where there isn't. Identical ladder to shareInvite(), including the
   part that is easy to get wrong: a cancelled share sheet throws AbortError,
   which is a decision and not a failure, so it must NOT fall through to the
   clipboard and claim it copied something. */
async function shareAmbassador() {
  const a = ambassadorState;
  if (!a?.shareUrl) return;
  const text = 'Join me on WeRewards — points back at spots around campus.';

  if (navigator.share) {
    try {
      await navigator.share({ title: 'WeRewards', text, url: a.shareUrl });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      /* share unavailable in this context → clipboard below */
    }
  }
  try {
    await navigator.clipboard.writeText(a.shareUrl);
    punchToast('Link copied!');
  } catch {
    // No share sheet and no clipboard permission. The link is already on screen
    // above this button, so say the short thing they can read out instead.
    punchToast(`Your code: ${a.code}`);
  }
}

/* ---------- hub: tier meter (30-day rank → earn multiplier) ---------- */

// Paint the meter inside the rewards hub, plus the multiplier chip the
// collapsed pill shows when the hub is shut.
async function loadTier() {
  try {
    // ?day= is the date where the student is: the Daily Jam card's day (migration-071)
    const res = await authFetch(`/api/me/tier?day=${jamDay()}`);
    if (!res.ok) throw new Error();
    const t = await res.json();
    // The Daily Jam card first, and on its own: a fault in it must not take the
    // tier meter down with it, nor the other way round.
    try {
      renderJamCard(t.dailyGame);
      claimJamOnOpen();
    } catch (err) {
      console.warn('[daily-jam] card', err);
    }
    renderTier(t);
  } catch {
    // keep the last state (or stay hidden) on a transient failure — but drop
    // the placeholder either way. The chip is allowed to be absent; a
    // permanently shimmering stand-in for it is not.
    $('hub-tier-skel').hidden = true;
  }
}

function renderTier(t) {
  const nodes = [...$('tier-nodes').querySelectorAll('.tier-node')];
  const n = nodes.length;
  // One node per multiplier, and the rank that unlocks each: "top 100%" for
  // the base node, then [...rankCutoffs] (top 50%, top 10%). The nodes are
  // spaced EVENLY and the rank is mapped onto that spacing, so every leg of the
  // bar is worth exactly one tier's progress even though 100→50 and 50→10
  // aren't the same width, and so the last node means "maxed" rather than
  // "first place".
  const edges = [100, ...(t.rankCutoffs ?? [])].slice(0, n);

  nodes.forEach((el, i) => {
    const at = n > 1 ? i / (n - 1) : 0;
    // the track is inset by half a dot at each end, so a node's left is that
    // inset plus its share of what's left — this is what lines the fill up
    // with the dots (see .tier-meter in styles.css)
    el.style.left = `calc(var(--tier-inset) + (100% - var(--tier-dot)) * ${at})`;
  });

  // How far along, piecewise: which leg the rank sits on, plus its progress
  // across that leg. A smaller top-% is further along. Unranked (no visits in
  // the window, so no topPercent) is an empty bar.
  const top = t.topPercent;
  let fill = 0;
  if (top != null) {
    let leg = 0;
    while (leg < n - 1 && top <= (edges[leg + 1] ?? -Infinity)) leg++;
    fill = 1;                                     // inside the last cutoff = maxed
    if (leg < n - 1) {
      const span = edges[leg] - (edges[leg + 1] ?? 0);
      const within = span > 0 ? Math.max(0, Math.min(1, (edges[leg] - top) / span)) : 0;
      fill = (leg + within) / (n - 1);
    }
  }
  $('tier-fill').style.width = `${fill * 100}%`;

  // The tier the server reports wins over anything derived above; they agree,
  // but this is the authoritative one. Each node above the base is captioned
  // with the rank that unlocks it, unless it is the student's own.
  const cur = Math.min(n - 1, Math.max(0, (t.tier ?? 1) - 1));
  nodes.forEach((el, i) => {
    el.classList.toggle('is-done', i < cur);
    el.classList.toggle('is-current', i === cur);
    el.querySelector('.tier-node-cap').textContent =
      i === cur ? 'Current tier' : i === 0 ? 'Base tier' : edges[i] != null ? `Top ${edges[i]}%` : '';
  });

  // A live bonus window (migration-063) is already folded into what the student
  // earns, so it is painted before the lines that quote a multiplier — and the
  // two lines quote DIFFERENT multipliers on purpose, see below.
  const boosted = renderBonusWindow(t);

  const mult = `${t.multiplier}x`;
  // ⚠ THIS LINE IS NOT THE CHIP. "<b>2x</b> at every spot" is a claim about what
  // a purchase pays right now, so during a window it has to show the COMBINED
  // multiplier or it contradicts the banner three inches above it. The chips
  // below keep showing the TIER's own multiplier, because they are labelled
  // "tier" and a weekend does not change what tier anybody is.
  $('tier-earning-mult').textContent = boosted ? `${boosted.multiplier}x` : mult;
  $('tier-earning-note').hidden = !boosted;
  // Where they rank and what the next line is worth, not how far off it is in
  // score: the score it takes moves every time anyone else visits, so a number
  // printed here would be stale by the time they acted on it.
  const nextTop = edges[cur + 1];
  $('tier-hint').textContent =
    top == null
      ? `Earn at any spot to get ranked. The top ${edges[1] ?? 50}% earn ${t.nextMultiplier ?? 1.5}x.`
      : t.nextMultiplier == null || nextTop == null
        ? `You’re in the top ${top}% · max multiplier ✓`
        : `You’re in the top ${top}%. Reach the top ${nextTop}% for ${t.nextMultiplier}x points.`;

  // The same chip in two places: the collapsed pill and the panel's own header.
  // Both are painted here so they can never disagree.
  for (const [id, multId] of [['hub-tier', 'hub-tier-mult'], ['hub-tier-panel', 'hub-tier-panel-mult']]) {
    const chip = $(id);
    $(multId).textContent = mult;
    chip.classList.remove('t1', 't2', 't3');
    chip.classList.add(`t${t.tier}`);
    chip.hidden = false;
  }
  $('hub-tier-skel').hidden = true;   // the real chip is up; its stand-in steps aside

  $('tier-bar').hidden = false;
  renderLevers(t);
}

/* ---------- the bonus window banner (migration-063) ----------
   An operator-created "2x points this weekend", read off /api/me/tier beside
   the multiplier it changes. Returns the window it painted, or null, so
   renderTier can decide which multiplier its own lines should quote.

   THE NUMBER IS ALREADY THIS STUDENT'S. src/lib/bonus-window.js combines their
   tier with the window and applies the operator's cap server-side, so nothing
   here multiplies anything — a second copy of that arithmetic in the client is
   exactly how the banner and the award end up disagreeing. */

function renderBonusWindow(t) {
  const el = $('bonus-window');
  const w = t?.bonusWindow;
  // An older server sends no `bonusWindow` key at all, which lands here as
  // undefined and reads as "no window" — the right answer, and the reason this
  // is a truthiness check rather than a `in` test.
  if (!w || !(Number(w.multiplier) > 1)) {
    el.hidden = true;
    return null;
  }

  $('bonus-window-mult').textContent = `${Number(w.multiplier)}×`;

  // The name is OPERATOR-WRITTEN TEXT, so it goes in through textContent like
  // every vendor name in this file.
  //
  // ' · ' and not ' — ': the repo copy rule bans em dashes in anything a
  // student reads, and POST /api/admin/broadcasts refuses them outright on the
  // one path where an operator types their own. The middot is already this
  // app's separator for a meta line.
  const ends = w.endsAt ? new Date(w.endsAt) : null;
  const endsValid = ends && !Number.isNaN(ends.getTime());
  const when = endsValid
    ? ends.toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })
    : null;
  // This line is deliberately allowed to ellipsise: the banner stays one line
  // for the length of a weekend, and the whole of it is a tap away in the card.
  $('bonus-window-sub').textContent = when ? `${w.name} · until ${when}` : w.name;

  renderBonusWindowCard(w, t, endsValid ? ends : null);
  el.hidden = false;
  return w;
}

/**
 * The expanded card behind the banner. Painted from the live numbers every time
 * the banner is, so it cannot drift from what is actually being awarded.
 *
 * ITS REAL JOB IS THE LAST LINE. A student was pushed "2x points until Sunday"
 * and their banner says 3x, and nothing anywhere explains the difference: the
 * push goes to everybody so it has to quote the window's own multiplier, while
 * the banner is personal and quotes theirs. Left unexplained that looks like one
 * of the two numbers being wrong. This is the only surface with room to say
 * which is which.
 */
function renderBonusWindowCard(w, t, ends) {
  const windowMult = Number(w.windowMultiplier) || Number(w.multiplier);
  const mine = Number(w.multiplier);
  const tier = Number(t?.multiplier) || 1;

  $('bw-card-name').textContent = w.name;
  $('bw-card-lead').textContent =
    `You’re earning ${mine}× points on everything you buy while this is on.`;
  $('bw-card-where').textContent =
    'Every WeRewards spot counts, whether you earn at the counter or by scanning a receipt.';
  // The full date here, not the banner's short form: this is the surface with
  // room for it, and "Sunday" alone is ambiguous by Friday night.
  $('bw-card-when').textContent = ends
    ? `Ends ${ends.toLocaleString(undefined, {
      weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit',
    })}.`
    : 'Running right now.';

  // Three genuinely different situations, and the wrong one of these is worse
  // than none: telling a maxed-out student to "climb your tier" is nonsense,
  // and so is implying a tier-1 student is being short-changed.
  if (mine > windowMult) {
    $('bw-card-tier').textContent =
      `Everyone gets ${windowMult}× right now. Your ${tier}× tier is what takes you to ${mine}×.`;
  } else if (tier > 1) {
    // Their tier is real but the cap has flattened it back to the base rate.
    // Said plainly rather than hidden: they would otherwise notice their tier
    // doing nothing and assume it had been taken away.
    $('bw-card-tier').textContent =
      `This bonus tops out at ${mine}×, so everyone is on the same rate while it runs. Your ${tier}× tier is back to normal afterwards.`;
  } else {
    $('bw-card-tier').textContent =
      `Everyone gets ${windowMult}× right now. Climb your tier and you’ll earn more than this during the next one.`;
  }
}

/* ---------- hub: "how you climb" (the three score levers) ----------
   The three things the score that RANKS you is made of. The bar is how much
   credit each one is giving you; the text beside it is what you have done in
   the window ("3 spots"), not what is left to do. There used to be a countdown
   here ("12 more spots") to a fixed bar, and the tier is a rank now: no number
   of spots is "enough" when the line moves with everyone else. */

const LEVER_TIPS = [
  'Variety is holding you back most. Any spot you haven’t tried counts.',
  'Loyalty is holding you back most. Head back somewhere you’ve already been.',
  'Spend is holding you back most. Meal-sized orders count for more than a coffee.',
];

function renderLevers(t) {
  const el = $('tier-levers');
  const comps = [t.breadth, t.loyalty, t.spend];
  // An older server that sends no components: show the meter alone rather
  // than three empty bars.
  if (comps.some((c) => typeof c !== 'number')) { el.hidden = true; return; }

  $('lever-window').textContent = `last ${t.windowDays ?? 30} days`;

  const pct = (v) => `${Math.max(0, Math.min(1, v)) * 100}%`;
  const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

  $('lever-variety-fill').style.width = pct(t.breadth);
  $('lever-variety-val').textContent = count(t.distinctVendors ?? 0, 'spot');

  // Loyalty is two things at once: going back to the same spots (the bigger
  // half) and going out often. Visits is the one a student can count.
  $('lever-loyalty-fill').style.width = pct(t.loyalty);
  $('lever-loyalty-val').textContent = count(t.totalVisits ?? 0, 'visit');

  // Dollars are the credited figure: a visit counts at most $30 (the anti
  // receipt-stuffing cap), which the (i) explainer spells out.
  $('lever-spend-fill').style.width = pct(t.spend);
  $('lever-spend-val').textContent = `$${Math.round(t.totalSpend ?? 0)}`;

  // The rows say how much; this says which one to spend the effort on.
  let low = 0;
  comps.forEach((c, i) => { if (c < comps[low]) low = i; });
  $('lever-tip').textContent = t.topPercent == null
    ? 'Any visit gets you ranked. Variety, loyalty and spend all move you up.'
    : t.nextMultiplier == null
      ? 'You’re at the top tier. Keep visiting to hold it: rankings cover a rolling 30 days.'
      : LEVER_TIPS[low];

  el.hidden = false;
}

// Unpaint on sign-out. The multiplier is visible on the home screen the moment
// the shell appears now, so leaving the last student's tier chip up would show
// it to the next one.
function resetTier() {
  $('tier-bar').hidden = true;
  $('tier-levers').hidden = true;
  $('hub-tier').hidden = true;
  $('hub-tier-panel').hidden = true;
  $('hub-tier-skel').hidden = false;   // back to first-load state, like dropHistory()
  // The banner is global rather than per-student, so leaving it up would not
  // leak anything — but it quotes the LAST student's combined multiplier, which
  // the next one may not get. Down with everything else it was painted beside.
  //
  // Its expanded card is NOT closed here: this runs inside the sign-out
  // teardown that closes every body-level popover a few lines further down, and
  // a second close would be two places owning one thing.
  $('bonus-window').hidden = true;
  $('tier-earning-note').hidden = true;
}

/* ---------- shared info popovers (tier meter + community points) ----------
   A small explainer card fading in over a dimmed backdrop. `id` is the overlay,
   `triggerId` the button that opened it (kept in sync via aria-expanded), and
   the ✕ inside is `<id>-close` by convention. */

function wireInfo(id, triggerId, { closeOnCardClick = false } = {}) {
  $(triggerId).addEventListener('click', () => openInfo(id, triggerId));
  $(`${id}-close`).addEventListener('click', () => closeInfo(id, triggerId));
  // the backdrop closes it; a click on the card itself must not
  $(id).addEventListener('click', (e) => { if (e.target === $(id)) closeInfo(id, triggerId); });
  // ...unless the card is pure read-only text with nothing in it to aim at, in
  // which case a tap landing on the card and doing nothing just reads as a
  // stuck overlay. Opt-in rather than the default, because the tier and
  // community explainers are things a student reads and may want to keep open
  // while they look back at the number behind them. Listens on the CARD rather
  // than the overlay so the two paths stay separate. The ✕ inside the card
  // bubbles up to this listener too, which is harmless: closeInfo only removes
  // a class, flips aria-expanded and schedules the same hide, so running twice
  // in one tick does the same thing once.
  if (closeOnCardClick) {
    $(`${id}-card`).addEventListener('click', () => closeInfo(id, triggerId));
  }
}

function openInfo(id, triggerId) {
  const ov = $(id);
  ov.hidden = false;
  void ov.offsetWidth;          // reflow so the fade-in transition runs
  ov.classList.add('is-open');
  $(triggerId).setAttribute('aria-expanded', 'true');
  $(`${id}-close`).focus({ preventScroll: true });
}

function closeInfo(id, triggerId) {
  const ov = $(id);
  if (ov.hidden) return;
  const card = $(`${id}-card`);
  ov.classList.remove('is-open');
  $(triggerId).setAttribute('aria-expanded', 'false');
  // Only pull focus back if it's still inside the popover, so a close triggered
  // from elsewhere (sign-out, Esc while focus has moved on) doesn't yank it.
  if (card?.contains(document.activeElement)) $(triggerId).focus({ preventScroll: true });
  setTimeout(() => { ov.hidden = true; }, 160);   // wait out the fade
}

/* ---------- the rewards hub (tier meter + community wallet) ----------
   The two numbers that aren't tied to any one spot live behind the wordmark
   pill at the top of Home, so the home screen itself can lead with the spots.
   Collapsed, the pill still carries both (multiplier chip + balance) — the
   panel hides the detail, never the fact that you have something.

   Three ways out, all of them: the header row, a tap on the dimmed page, and a
   flick up on the header. Escape too, with the other overlays. */

let hubDrag = null;      // the finger currently on the panel, if any
let hubDragged = false;  // …and whether it moved, so the click it fires is ignored
let hubHideTimer = null; // backstop for the hide at the end of a fold (see closeHub)

function openHub(e) {
  const ov = $('hub-modal');
  const panel = $('hub-panel');
  hubDrag = null;
  hubDragged = false;
  clearTimeout(hubHideTimer);
  panel.classList.remove('is-dragging');
  $('hub-body').style.gridTemplateRows = '';   // clear anything a previous drag left behind
  ov.hidden = false;
  void ov.offsetWidth;              // reflow so the unfold transition runs
  ov.classList.add('is-open');
  $('hub-toggle').setAttribute('aria-expanded', 'true');
  // Move focus onto the panel's own close control — but only when the open came
  // from the keyboard. Chrome treats a programmatic focus() as focus-VISIBLE and
  // paints the ring even when the panel was opened by a tap, which is the stray
  // rectangle that used to appear on the first open and go away on the second
  // (by then focus is already inside, so this line is a no-op). A click event
  // synthesised by Enter/Space reports detail 0; a real pointer click never
  // does. Pointer opens leave focus on the pill, which closeHub() is happy with.
  if (!e || e.detail === 0) $('hub-collapse').focus({ preventScroll: true });
}

function closeHub() {
  const ov = $('hub-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;   // already closing/closed
  const panel = $('hub-panel');
  const body = $('hub-body');
  hubDrag = null;
  panel.classList.remove('is-dragging');
  body.style.gridTemplateRows = '';   // hand the fold-up back to the CSS transition
  ov.classList.remove('is-open');
  $('hub-toggle').setAttribute('aria-expanded', 'false');
  // Only pull focus back if it's still inside the panel, so a close triggered
  // from elsewhere (a tab change, sign-out) doesn't yank it.
  if (panel.contains(document.activeElement)) $('hub-toggle').focus({ preventScroll: true });

  // Hiding is what ends the fold, so it has to land AFTER the last frame and
  // never on one. A fixed timer can't promise that: the transition doesn't start
  // until the next style recalc, so a timer set to just clear its duration
  // lops off the tail and the panel vanishes a few pixels early — a snap right
  // at the end of the close. transitionend is the honest signal; the timer is
  // only the backstop for when there is no transition to end (reduced motion,
  // or a drag released with the panel already folded shut) or the event is lost
  // to a backgrounded tab.
  const finish = () => {
    clearTimeout(hubHideTimer);
    body.removeEventListener('transitionend', onFoldEnd);
    if (!ov.classList.contains('is-open')) ov.hidden = true;   // unless it reopened mid-fold
  };
  // Both halves of the guard earn their keep: the tier meter and the lever bars
  // animate their own width inside this element, and those events bubble up
  // here. Hence no { once: true } either — one of them would eat the listener.
  const onFoldEnd = (e) => {
    if (e.target === body && e.propertyName === 'grid-template-rows') finish();
  };
  clearTimeout(hubHideTimer);
  body.addEventListener('transitionend', onFoldEnd);
  hubHideTimer = setTimeout(finish, 400);
}

// Hard reset, no animation — for sign-out, same reason as dropEarnSheet().
function dropHub() {
  const ov = $('hub-modal');
  const panel = $('hub-panel');
  hubDrag = null;
  hubDragged = false;
  clearTimeout(hubHideTimer);
  panel.classList.remove('is-dragging');
  $('hub-body').style.gridTemplateRows = '';
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('hub-toggle').setAttribute('aria-expanded', 'false');
}

// The header row is both the collapse button and the drag handle. A tap closes;
// a flick that rolls up a third of what's open closes; anything shorter snaps
// back — and hubDragged stops the click that follows a real drag from closing a
// panel the user just decided to keep.
//
// The panel never moves, so the finger drives the FOLD, not an offset: the drag
// writes a fractional row size on .hub-body (0fr = shut, 1fr = full height), the
// same track the CSS transition animates, so a released drag hands straight back
// to the easing without the value changing type under it.
function onHubToggleTap() {
  if (hubDragged) { hubDragged = false; return; }
  closeHub();
}

function onHubDragStart(e) {
  if (hubDrag) return;                                          // one finger owns the panel
  if (!$('hub-modal').classList.contains('is-open')) return;     // not on one that's leaving
  if (e.pointerType === 'mouse' && e.button !== 0) return;
  const panel = $('hub-panel');
  const body = $('hub-body');
  // How much there is to roll up, and how much of it is showing right now. Both
  // come off the live boxes, mid-animation included, so grabbing the panel while
  // it is still unfolding pins it where it looks rather than where it ends up.
  // scrollHeight, not offsetHeight: the inner block is squashed to the row, and
  // its natural height is exactly what a full 1fr resolves to.
  // Capped at openH because these two are measured differently — the live box is
  // fractional, scrollHeight is rounded — so a fully open panel can read as a
  // hair over 1fr, and pinning it there bumps the panel a pixel the instant a
  // finger lands on the row to close it.
  const openH = $('hub-body-inner').scrollHeight || 1;
  const shown = Math.min(openH, body.getBoundingClientRect().height);
  body.style.gridTemplateRows = `${shown / openH}fr`;
  panel.classList.add('is-dragging');
  hubDrag = { id: e.pointerId, y0: e.clientY, base: shown, shown, openH, moved: false };
  e.currentTarget.setPointerCapture(e.pointerId);   // keep the moves coming past the row
}

function onHubDragMove(e) {
  if (!hubDrag || e.pointerId !== hubDrag.id) return;
  const { base, openH } = hubDrag;
  // upward only — there is nothing past fully open to drag into
  const shown = Math.max(0, Math.min(openH, base + (e.clientY - hubDrag.y0)));
  hubDrag.shown = shown;
  if (Math.abs(shown - base) > 4) hubDrag.moved = true;
  $('hub-body').style.gridTemplateRows = `${shown / openH}fr`;
}

function onHubDragEnd(e) {
  if (!hubDrag || e.pointerId !== hubDrag.id) return;
  const { shown, openH, moved } = hubDrag;
  hubDrag = null;
  const panel = $('hub-panel');
  panel.classList.remove('is-dragging');   // easing back on for either outcome…
  void panel.offsetWidth;                  // …with the dragged row size as its start point
  hubDragged = moved;
  if (openH - shown >= openH / 3) closeHub();          // past a third → let it carry on up
  else $('hub-body').style.gridTemplateRows = '';      // short of it → unfold cleanly again
}

/* ---------- hub: community points (the cross-vendor wallet) ----------
   50% of everything earned at a spot is also minted into this pool
   (migration-026; 10% until migration-068), and the pool isn't tied to the spot that issued it. Spending
   it means MOVING it into one vendor's balance (migration-027) — the move sheet
   below — after which the existing redeem flow takes over.

   loadCommunity() is the single seam: the socket push carries the new balance
   on an award or a move, and this refetches whenever it doesn't (an undo, a
   reconnect). */

// Reveal the amount and drop its placeholder. Idempotent, and called from both
// the success and the failure path: a fetch that never lands must not leave the
// card shimmering for the rest of the session.
function showCommunityAmount(on) {
  $('community-skel').hidden = on;
  $('community-amount').hidden = !on;
}

async function loadCommunity() {
  try {
    const res = await authFetch('/api/me/community');
    if (!res.ok) throw new Error();
    setCommunityPoints((await res.json()).balance ?? 0);
  } catch {
    // keep the last painted count on a transient failure, like loadTier() does
    // — but if there has never been one, show the card's own 0 rather than a
    // placeholder for a number that isn't coming.
    showCommunityAmount(true);
  }
}

// Paint the counter. After the first paint a change counts up (or down) the same
// way the vendor meter does, so points landing over the socket are actually seen
// rather than silently swapped in.
//
// One place shows this number: the community card on Home. It's on-screen
// whenever points land over the socket, so the ticker is worth running.
function setCommunityPoints(next) {
  const prev = communityPoints;
  communityPoints = next;

  const el = $('community-balance');
  if (!communityReady) {          // first paint: just show it, no ticker
    communityReady = true;
    el.textContent = next;
    showCommunityAmount(true);    // …and retire the placeholder it was hiding behind
    return;
  }
  if (next === prev) return;
  tickTo(el, prev, next);
}

/* ---------- home: the Daily Jam (migration-071) ----------
   Anagram Jam's three words a day, in a sheet, paid in community points. The
   card is painted from GET /api/me/tier's `dailyGame` (null: no game on, card
   hidden). The sheet frames anagramjam.com/daily?embed=werewards with a
   10-minute launch token from POST /api/me/games/anagram-jam/launch.

   THE FRAME ONLY NUDGES. Its messages are checked against the origin we framed
   AND the frame's own window, and even then a nudge only makes this page ask
   the server to CLAIM — and the server asks Anagram Jam's server what the
   student got, and pays for that. A forged message costs one extra claim.

   Claims happen after each word (the nudge), when the sheet closes, and once
   on a later app open the same day if the game was opened then. A claim lost
   to a dead connection loses nothing: the words are Anagram Jam's record, and
   the next claim pays them. */

// Anagram Jam's app is iPhone-only (its own "Get the app" decides the same
// way), so the sheet's "Open the app" link is offered there and nowhere else.
const JAM_ON_IPHONE = /iPhone|iPod/.test(navigator.userAgent);

const JAM_SEEN_KEY = 'wr-jam-seen:';       // + user id: they have opened it, so no NEW
const JAM_PLAYED_KEY = 'wr-jam-played:';   // + user id: the day they last opened it
const JAM_LEVELS = ['easy', 'medium', 'hard'];

let jamGame = null;         // tier's dailyGame, kept current by claims; null = no game on
let jamWords = null;        // the last claim's word states: { day, words: { easy: true|false|null } }
let jamOrigin = null;       // the origin the frame was loaded from, while it is loaded
let jamOpenSeq = 0;         // bumped by every open and close, so a late launch reply is dropped
let jamClaiming = null;     // the claim in flight: nudges in a burst ride on it
let jamClaimAgain = false;  // a nudge landed while one was in flight: claim once more after
let jamOpenClaimDay = null; // the day this session's on-open claim ran for

/** Today's date where the student is: a Daily Jam changes at their midnight. */
function jamDay(d = new Date()) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Per student, and guarded like every other localStorage touch in this file.
function jamGet(prefix) {
  try { return localStorage.getItem(prefix + currentUserId); } catch { return null; }
}
function jamSet(prefix, value) {
  try { localStorage.setItem(prefix + currentUserId, value); } catch { /* site data blocked: this session only */ }
}

const jamPts = (n) => `${n} pt${n === 1 ? '' : 's'}`;

/** Paint the card from a tier's dailyGame (or hide it for null). */
function renderJamCard(g) {
  jamGame = g && g.day ? g : null;
  const card = $('jam-card');
  if (!jamGame) {
    card.hidden = true;
    return;
  }
  // A claim about another day does not describe this card.
  if (jamWords && jamWords.day !== jamGame.day) jamWords = null;

  const paid = new Set(jamGame.paid ?? []);
  const states = jamWords?.words ?? {};
  const got = JAM_LEVELS.filter((l) => paid.has(l) || states[l] === true);
  const missed = JAM_LEVELS.filter((l) => !got.includes(l) && states[l] === false);
  const done = got.length + missed.length >= JAM_LEVELS.length;

  $('jam-num').textContent = `DAILY JAM #${jamGame.number}`;
  $('jam-new').hidden = !!jamGet(JAM_SEEN_KEY);
  for (const el of $('jam-words').querySelectorAll('i')) {
    el.classList.toggle('is-got', got.includes(el.dataset.level));
    el.classList.toggle('is-missed', missed.includes(el.dataset.level));
  }

  // Short on purpose: at phone width the line gets what the tiles and Play
  // leave, about twenty characters, and the rules are in the sheet.
  const per = jamPts(jamGame.pointsPerWord);
  let line;
  if (jamGame.paused) line = 'Points paused for now';
  else if (done) line = jamGame.points ? `Done · +${jamPts(jamGame.points)}` : 'Done for today';
  else if (got.length) line = `${got.length} of 3 · +${jamPts(jamGame.points ?? 0)}`;
  else if (jamGame.wordsPerDay >= JAM_LEVELS.length) line = `+${per} a word`;
  else if (jamGame.wordsPerDay === 1) line = `+${per} a day`;
  else line = `+${per} a word, ${jamGame.wordsPerDay} a day`;
  $('jam-line').textContent = line;
  // The label says it in full, for a screen reader.
  const said = jamGame.paused
    ? 'Points are paused for now; the game is still on'
    : done ? `Done for today${jamGame.points ? `, ${jamPts(jamGame.points)} earned` : ''}`
      : got.length ? `${got.length} of 3 words got, ${jamPts(jamGame.points ?? 0)} earned today`
        : `${per} for each word you get${jamGame.wordsPerDay < JAM_LEVELS.length ? `, up to ${jamGame.wordsPerDay} a day` : ''}`;

  const go = $('jam-go');
  go.textContent = done ? '✓ Done' : 'Play';
  go.classList.toggle('is-done', done);
  card.setAttribute('aria-label', `Daily Jam number ${jamGame.number}. ${said}.`);
  card.hidden = false;
}

/** The line under the game: the rules, and what Anagram Jam is told. */
function jamRules(g) {
  const per = jamPts(g.pointsPerWord);
  const words = g.wordsPerDay >= JAM_LEVELS.length
    ? `+${per} for each word you get`
    : `+${per} for ${g.wordsPerDay === 1 ? 'the first word' : `each of the first ${g.wordsPerDay} words`} you get each day`;
  const streak = g.streakBonus > 0 ? `, +${g.streakBonus} for every ${g.streakEvery} days in a row` : '';
  // "Only games played here count": the sheet links to the website and the
  // app, and a Daily Jam played there pays nothing (the owner's decision 5).
  return `${words}${streak}. Only games played here count. Anagram Jam gets your first name for its leaderboard, never your email.`;
}

function openJamSheet() {
  if (!jamGame) return;
  const ov = $('jam-modal');
  if (ov.classList.contains('is-open')) return;
  const seq = ++jamOpenSeq;
  $('jam-earned').textContent = jamGame.points > 0 ? `+${jamGame.points} today` : '';
  $('jam-rules').textContent = jamRules(jamGame);
  $('jam-problem').hidden = true;
  $('jam-loading').hidden = false;
  $('jam-app').hidden = !JAM_ON_IPHONE;
  ov.hidden = false;
  void ov.offsetWidth;                // reflow so the slide-up runs
  ov.classList.add('is-open');
  $('jam-card').setAttribute('aria-expanded', 'true');
  $('jam-close').focus({ preventScroll: true });
  // Opened: no more NEW, and a later app open today claims once more, in case
  // every claim this time fell on a dead connection.
  jamSet(JAM_SEEN_KEY, '1');
  jamSet(JAM_PLAYED_KEY, jamGame.day);
  $('jam-new').hidden = true;
  void loadJamFrame(seq);
}

/** Get a launch token and point the frame at the game. */
async function loadJamFrame(seq) {
  try {
    const res = await authFetch('/api/me/games/anagram-jam/launch', { method: 'POST', body: '{}' });
    const body = await res.json().catch(() => ({}));
    if (seq !== jamOpenSeq) return;   // closed, or opened again, meanwhile
    if (!res.ok) {
      // Switched off since Home last looked: the card goes too.
      if (body.error === 'GAME_OFF') renderJamCard(null);
      showJamProblem(body.message || 'Couldn’t open the Daily Jam.', body.error !== 'GAME_OFF');
      return;
    }
    jamOrigin = new URL(body.url).origin;
    // The website link goes to the same Anagram Jam the frame shows (a local
    // copy, when ANAGRAM_JAM_URL points at one for testing).
    $('jam-site').href = `${jamOrigin}/`;
    $('jam-frame').src = body.url;
  } catch {
    if (seq === jamOpenSeq) showJamProblem('No connection. Check it and try again.', true);
  }
}

function retryJamFrame() {
  $('jam-problem').hidden = true;
  $('jam-loading').hidden = false;
  void loadJamFrame(jamOpenSeq);
}

function showJamProblem(text, canRetry) {
  $('jam-loading').hidden = true;
  $('jam-problem-text').textContent = text;
  $('jam-retry').hidden = !canRetry;
  $('jam-problem').hidden = false;
}

// The game's own page draws its loading state from here on.
function onJamFrameLoad() {
  if (jamOrigin && $('jam-modal').classList.contains('is-open')) $('jam-loading').hidden = true;
}

function closeJamSheet() {
  const ov = $('jam-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;   // already closing/closed
  jamOpenSeq++;
  ov.classList.remove('is-open');
  const card = $('jam-card');
  card.setAttribute('aria-expanded', 'false');
  if ($('jam-panel').contains(document.activeElement)) card.focus({ preventScroll: true });
  const played = !!jamOrigin;
  setTimeout(() => {
    if (ov.classList.contains('is-open')) return;   // opened again mid-slide
    ov.hidden = true;
    // The game stops: its clock, its sound and its connection.
    $('jam-frame').src = 'about:blank';
    jamOrigin = null;
  }, 360);
  if (played) void claimJam();
}

// Hard reset, no animation — for sign-out, same reason as dropEarnSheet(). The
// frame goes first: it is signed in to the game as the student who just left.
function dropJamSheet() {
  jamOpenSeq++;
  const ov = $('jam-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('jam-frame').src = 'about:blank';
  jamOrigin = null;
  jamGame = null;
  jamWords = null;
  jamClaimAgain = false;
  jamOpenClaimDay = null;
  $('jam-card').hidden = true;
  $('jam-card').setAttribute('aria-expanded', 'false');
}

/**
 * Ask the server to check today's words with Anagram Jam and pay what is owed.
 * One at a time: nudges that land while a claim is out ride on it, and one more
 * claim follows so a word finished mid-flight is not left for later.
 */
function claimJam() {
  if (!jamGame) return Promise.resolve(null);
  if (jamClaiming) {
    jamClaimAgain = true;
    return jamClaiming;
  }
  const day = jamDay();
  jamClaiming = (async () => {
    try {
      const res = await authFetch('/api/me/games/anagram-jam/claim', { method: 'POST', body: JSON.stringify({ day }) });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (body.error === 'GAME_OFF') renderJamCard(null);
        return null;
      }
      onJamClaimed(body);
      return body;
    } catch {
      return null;   // the next claim pays it
    } finally {
      jamClaiming = null;
      if (jamClaimAgain) {
        jamClaimAgain = false;
        void claimJam();
      }
    }
  })();
  return jamClaiming;
}

function onJamClaimed(c) {
  if (typeof c.community === 'number') setCommunityPoints(c.community);
  jamWords = { day: c.day, words: Object.fromEntries((c.words ?? []).map((w) => [w.level, w.solved])) };
  if (jamGame && c.day === jamGame.day) {
    renderJamCard({ ...jamGame, paid: c.paid ?? jamGame.paid, points: c.points ?? jamGame.points, paused: !!c.paused });
  } else if (jamGame) {
    void loadTier();   // past midnight since Home loaded: the card is about another day now
  }
  if (c.awarded > 0) showToast(`🧩  +${jamPts(c.awarded)} · Daily Jam`, 'gain');
  $('jam-earned').textContent = c.points > 0 ? `+${c.points} today` : '';
}

/** Once a session, a claim for a day the game was opened on this device. */
function claimJamOnOpen() {
  if (!jamGame || jamOpenClaimDay === jamGame.day) return;
  if (jamGet(JAM_PLAYED_KEY) !== jamGame.day) return;
  jamOpenClaimDay = jamGame.day;
  void claimJam();
}

/** The frame's messages: from the origin we framed, and its own window, only. */
function onJamMessage(e) {
  if (!jamOrigin || e.origin !== jamOrigin || e.source !== $('jam-frame').contentWindow) return;
  const type = e.data && typeof e.data === 'object' ? e.data.type : null;
  if (type === 'anagramjam:ready') $('jam-loading').hidden = true;
  else if (type === 'anagramjam:word-done') void claimJam();
  else if (type === 'anagramjam:token-expired') void refreshJamToken();
}

// A game left open past its token's 10 minutes asks for a new one, which goes
// straight into the frame (it carries on where it was).
async function refreshJamToken() {
  const seq = jamOpenSeq;
  try {
    const res = await authFetch('/api/me/games/anagram-jam/launch', { method: 'POST', body: '{}' });
    const body = await res.json().catch(() => ({}));
    if (seq !== jamOpenSeq || !res.ok || !body.token || !jamOrigin) return;
    $('jam-frame').contentWindow?.postMessage({ type: 'werewards:token', token: body.token }, jamOrigin);
  } catch {
    // The frame waits ten seconds for one, then says to close and reopen.
  }
}

/* ---------- home: move community points (the transfer sheet) ----------
   Step 5 of community-points.md. One-way by design: a reversible move is a
   free-item exploit (move in, redeem, move back — item AND points), so the
   confirm view names the destination and amount and says plainly it's final.
   The picker and the amount bound are advisory — the RPC re-checks vendor
   eligibility, the monthly inbound cap, and balance >= amount server-side. */

let moveVendorId = null;    // destination picked in the sheet
let moveRequestId = null;   // idempotency token, minted once per confirmed intent
let moveBusy = false;       // one in-flight move at a time

function onCommunityCardTap() {
  if (communityPoints > 0) openMoveSheet();
  else openInfo('community-info', 'community-card');
}

function openMoveSheet() {
  moveVendorId = null;
  moveRequestId = null;
  renderMoveVendors();
  $('move-amount').value = communityPoints;   // default: move the full balance
  $('move-amount').max = String(communityPoints);
  showMovePick();
  syncMoveContinue();
  const ov = $('move-modal');
  ov.hidden = false;
  void ov.offsetWidth;              // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('community-card').setAttribute('aria-expanded', 'true');
}

function closeMoveSheet() {
  const ov = $('move-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  $('community-card').setAttribute('aria-expanded', 'false');
  setTimeout(() => { ov.hidden = true; }, 360);   // wait out the slide-down
}

// Hard reset, no animation — for sign-out, same reason as dropEarnSheet().
function dropMoveSheet() {
  const ov = $('move-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('community-card').setAttribute('aria-expanded', 'false');
}

/* ---------- account → link a student email (migration-057) ----------

   The hole this fills is documented in src/lib/signup-bonus.js: sign in with a
   personal Gmail and the signup bonus is gone for good, because Penn State
   federates with Google and the address you tap at the account picker is not
   necessarily the one that qualifies.

   FIVE VIEWS, ONE CARD (see #link-email-modal). address → code → (merge
   confirm) → done, plus a fifth for someone already linked. The merge confirm
   only appears when the address turns out to have its own account, and it is
   the only irreversible step in the app besides Move and Delete — so it shows
   the real numbers and says so, exactly as #move-final does.

   NOTHING HERE DECIDES ANYTHING. Eligibility, which domains count, whether a
   link can be undone, and what a merge would move are all answered by the
   server. A second copy of those rules living in the client is a copy free to
   disagree with the SQL that actually moves the points. */

let studentEmail = null;        // last GET /api/me/student-email
let linkBusy = false;
let linkPreview = null;         // what the merge confirm is currently showing
let linkAddress = '';           // the address a code was sent to

async function loadStudentEmail() {
  try {
    const res = await authFetch('/api/me/student-email');
    if (!res.ok) return;                 // leave the button as it is
    studentEmail = await res.json();
  } catch {
    return;                              // offline — same
  }
  renderStudentEmailButton();
}

// Put the section away and forget whose address it was. Called on sign-out,
// where loadStudentEmail() cannot be relied on to do it: it returns early on a
// network failure and leaves the button exactly as it found it, which would
// show the previous student's address to the next one on a phone with no
// signal. Same reasoning as resetAmbassador().
function resetStudentEmail() {
  studentEmail = null;
  linkPreview = null;
  linkAddress = '';
  const btn = $('link-email-btn');
  const title = $('link-email-title');
  if (btn) btn.hidden = true;
  if (title) title.hidden = true;
  renderHomeEmailNudge();     // studentEmail is null now, so this hides it
}

function renderStudentEmailButton() {
  const btn = $('link-email-btn');
  const title = $('link-email-title');
  if (!btn || !title) return;

  const s = studentEmail;
  // Not eligible AND nothing linked = there is nothing to say. Someone who now
  // signs in with a university address but linked one earlier still sees it,
  // so the screen never shows a fact with no way to explain it.
  if (!s || (!s.eligible && !s.linked)) {
    title.hidden = true;
    btn.hidden = true;
    dropLinkSheet();
    renderHomeEmailNudge();
    renderHomeStart();
    fitCardRewards();         // either one coming or going changes the cards' height
    return;
  }

  if (s.linked) {
    $('link-email-name').textContent = 'Student email';
    $('link-email-desc').textContent = s.linked.merged
      ? `${s.linked.email} · accounts merged`
      : `${s.linked.email} · linked`;
  } else {
    $('link-email-name').textContent = 'Add your student email';
    // The bonus is only mentioned when a program is actually live and paying.
    // A button promising points nobody will be paid is worse than a plain one
    // — the same rule loadReferral() follows for the invite button.
    $('link-email-desc').textContent = s.bonus?.points
      ? `Get ${s.bonus.points} community points, and bring your spots together`
      : 'Bring your spots and points together in one account';
  }
  title.hidden = false;
  btn.hidden = false;
  // Home's nudge and checklist step read the same state.
  renderHomeEmailNudge();
  renderHomeStart();
  fitCardRewards();           // either one coming or going changes the cards' height
}

function showLinkView(id) {
  for (const v of ['link-email-start', 'link-email-code-view', 'link-merge-view', 'link-done-view', 'link-manage-view']) {
    const el = $(v);
    if (el) el.hidden = v !== id;
  }
}

function setLinkStatus(id, text, kind = '') {
  const el = $(id);
  if (!el) return;
  el.textContent = text;
  el.className = kind ? `detail-status ${kind}` : 'detail-status';
}

function openLinkSheet(e) {
  const ov = $('link-email-modal');
  // Guard on is-open, not on hidden: hidden stays false through the close
  // animation, and reopening inside that window has to catch the sheet on its
  // way down rather than being swallowed. Same note as openEarnSheet.
  if (ov.classList.contains('is-open')) return;

  linkPreview = null;
  linkAddress = '';
  $('link-email-input').value = '';
  $('link-code-input').value = '';
  setLinkStatus('link-email-status', '');
  setLinkStatus('link-code-status', '');
  setLinkStatus('link-merge-status', '');
  setLinkStatus('link-manage-status', '');

  if (studentEmail?.linked) {
    $('link-email-heading').textContent = 'Student email';
    const when = studentEmail.linked.at
      ? new Date(studentEmail.linked.at).toLocaleDateString(undefined, { month: 'long', year: 'numeric' })
      : null;
    $('link-manage-line').innerHTML = studentEmail.linked.merged
      ? `<strong>${escapeHtml(studentEmail.linked.email)}</strong> is part of this account${when ? `, merged in ${escapeHtml(when)}` : ''}. Everything from it — points, visits and history — is already here.`
      : `<strong>${escapeHtml(studentEmail.linked.email)}</strong> is linked to this account${when ? ` since ${escapeHtml(when)}` : ''}.`;
    // The server decides what is reversible. A merge is not.
    $('link-unlink').hidden = !studentEmail.linked.canUnlink;
    showLinkView('link-manage-view');
  } else {
    $('link-email-heading').textContent = 'Add your student email';
    const domains = studentEmail?.domains ?? [];
    if (domains.length) $('link-email-input').placeholder = `abc1234@${domains[0]}`;
    $('link-email-intro').textContent = studentEmail?.bonus?.points
      ? `Signed in with a personal email? Add your student one for ${studentEmail.bonus.points} community points — and if it already has its own account, the two become one.`
      : 'Signed in with a personal email? Add your student one and everything lands in a single account.';
    showLinkView('link-email-start');
  }

  ov.hidden = false;
  void ov.offsetWidth;                      // reflow so the slide-up runs
  ov.classList.add('is-open');
  // Two buttons open this sheet, the Account row and Home's nudge (both pass
  // their click event). The one that was pressed is the one now expanded.
  (e?.currentTarget ?? $('link-email-btn')).setAttribute('aria-expanded', 'true');
}

// Both openers collapse together, whichever one opened the sheet.
function collapseLinkOpeners() {
  ['link-email-btn', 'home-email-nudge'].forEach((id) => $(id)?.setAttribute('aria-expanded', 'false'));
}

function closeLinkSheet() {
  const ov = $('link-email-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  collapseLinkOpeners();
  setTimeout(() => { ov.hidden = true; }, 360);   // wait out the slide-down
}

// Hard reset, no animation — for sign-out, same reason as dropEarnSheet().
function dropLinkSheet() {
  const ov = $('link-email-modal');
  if (!ov) return;
  ov.classList.remove('is-open');
  ov.hidden = true;
  collapseLinkOpeners();
}

async function sendLinkCode() {
  if (linkBusy) return;
  const email = $('link-email-input').value.trim();
  if (!email) { setLinkStatus('link-email-status', 'Enter your student email.'); return; }

  linkBusy = true;
  $('link-email-send').disabled = true;
  setLinkStatus('link-email-status', 'Sending…');
  try {
    const res = await authFetch('/api/me/student-email/start', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLinkStatus('link-email-status', data.message ?? 'That didn’t work. Try again.');
      return;
    }

    linkAddress = data.email ?? email;
    $('link-email-heading').textContent = 'Check your email';
    $('link-code-sent').innerHTML =
      `We sent a 6-digit code to <strong>${escapeHtml(linkAddress)}</strong>. `
      + `It lasts ${escapeHtml(String(data.expiresInMinutes ?? 15))} minutes.`;
    $('link-code-input').value = '';
    setLinkStatus('link-code-status', '');
    showLinkView('link-email-code-view');
    $('link-code-input').focus({ preventScroll: true });
  } catch {
    setLinkStatus('link-email-status', 'No connection. Try again.');
  } finally {
    linkBusy = false;
    $('link-email-send').disabled = false;
  }
}

/** Render "what you get" as one fact per line. Zeroes are left out entirely. */
function renderGains(listId, p) {
  const el = $(listId);
  if (!el) return;
  const rows = [];
  if (p?.points > 0) rows.push(`<b>${p.points}</b> points at your spots`);
  if (p?.community > 0) rows.push(`<b>${p.community}</b> community points`);
  if (p?.punches > 0) rows.push(`<b>${p.punches}</b> visits towards rewards`);
  if (p?.spotsGained > 0) {
    // Naming them is the difference between a number and a memory. Capped at
    // three so the list stays a list on a 360px phone.
    const names = (p.spotNames ?? []).slice(0, 3).map((n) => escapeHtml(n)).join(', ');
    const more = (p.spotsGained ?? 0) - Math.min(3, (p.spotNames ?? []).length);
    rows.push(`<b>${p.spotsGained}</b> new spot${p.spotsGained === 1 ? '' : 's'}`
      + (names ? ` <span>${names}${more > 0 ? ` and ${more} more` : ''}</span>` : ''));
  }
  if (p?.transactions > 0) rows.push(`<b>${p.transactions}</b> past visit${p.transactions === 1 ? '' : 's'} in your history`);
  // Spot reviews (migration-066): carried across, except where this account
  // already reviewed the same spot.
  if (p?.reviews > 0) rows.push(`<b>${p.reviews}</b> review${p.reviews === 1 ? '' : 's'} you posted`);
  el.innerHTML = rows.map((r) => `<li>${r}</li>`).join('');
  el.hidden = rows.length === 0;
}

async function submitLinkCode() {
  if (linkBusy) return;
  const code = $('link-code-input').value.trim();
  if (!code) { setLinkStatus('link-code-status', 'Type the code from the email.'); return; }

  linkBusy = true;
  $('link-code-submit').disabled = true;
  setLinkStatus('link-code-status', 'Checking…');
  try {
    const res = await authFetch('/api/me/student-email/verify', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLinkStatus('link-code-status', data.message ?? 'That didn’t work. Try again.');
      return;
    }

    // The address has its own account: nothing has happened yet, and the next
    // tap is the one that cannot be undone.
    if (data.needsMerge) {
      linkPreview = data.preview ?? null;
      $('link-email-heading').textContent = 'Join your accounts';
      $('link-merge-lead').innerHTML =
        `<strong>${escapeHtml(data.email ?? linkAddress)}</strong> already has its own WeRewards account. `
        + `Joining them moves everything it holds into this one:`;
      renderGains('link-merge-gains', linkPreview);
      setLinkStatus('link-merge-status', '');
      showLinkView('link-merge-view');
      return;
    }

    finishLink({ email: data.linked?.email ?? linkAddress, bonus: data.bonus ?? 0, merged: null });
  } catch {
    setLinkStatus('link-code-status', 'No connection. Try again.');
  } finally {
    linkBusy = false;
    $('link-code-submit').disabled = false;
  }
}

async function confirmMerge() {
  if (linkBusy) return;
  linkBusy = true;
  $('link-merge-confirm').disabled = true;
  setLinkStatus('link-merge-status', 'Joining your accounts…');
  try {
    const res = await authFetch('/api/me/student-email/merge', { method: 'POST' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLinkStatus('link-merge-status', data.message ?? 'That didn’t work. Try again.');
      return;
    }
    finishLink({
      email: data.linked?.email ?? linkAddress,
      bonus: data.bonus ?? 0,
      merged: data.merged ?? null,
    });
  } catch {
    setLinkStatus('link-merge-status', 'No connection. Try again.');
  } finally {
    linkBusy = false;
    $('link-merge-confirm').disabled = false;
  }
}

/**
 * The success view, and the refresh behind it. Everything on Home can have
 * changed — balances, community points, the spots list, the tier chip — so the
 * loads that paint them are re-run rather than trusted to a socket push: a
 * merge moves rows the socket never hears about.
 */
function finishLink({ email, bonus, merged }) {
  $('link-email-heading').textContent = merged ? 'All joined up' : 'Linked';
  const paid = bonus > 0 ? ` You earned <strong>${bonus} community points</strong>.` : '';
  $('link-done-line').innerHTML = merged
    ? `<strong>${escapeHtml(email)}</strong> is part of this account now.${paid}`
    : `<strong>${escapeHtml(email)}</strong> is linked to your account.${paid}`;

  renderGains('link-done-gains', merged ? {
    points: merged.points,
    community: merged.community,
    punches: merged.punches,
    spotsGained: merged.spotsGained,
    spotNames: [],
    transactions: merged.transactions,
  } : null);

  showLinkView('link-done-view');
  if (bonus > 0) showToast(`+${bonus} community points`, 'gain');

  void loadStudentEmail();
  void loadVendors();
  loadCommunity();
  loadTier();
}

async function unlinkStudentEmail() {
  if (linkBusy) return;
  linkBusy = true;
  $('link-unlink').disabled = true;
  setLinkStatus('link-manage-status', 'Unlinking…');
  try {
    const res = await authFetch('/api/me/student-email', { method: 'DELETE' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setLinkStatus('link-manage-status', data.message ?? 'That didn’t work. Try again.');
      return;
    }
    await loadStudentEmail();
    closeLinkSheet();
  } catch {
    setLinkStatus('link-manage-status', 'No connection. Try again.');
  } finally {
    linkBusy = false;
    $('link-unlink').disabled = false;
  }
}

/* ---------- home → the scan-a-receipt sheet (migration-038) ---------- */

// Downscaled before upload: OCR gains nothing above ~1600px, and the server's
// 8MB body cap is headroom for THIS output, not for 12MP originals.
const RECEIPT_MAX_EDGE = 1600;
const RECEIPT_JPEG_QUALITY = 0.72;
let receiptDataUrl = null;
let receiptBusy = false;

function openReceiptSheet() {
  const ov = $('receipt-modal');
  if (ov.classList.contains('is-open')) return;
  resetReceiptSheet();
  ov.hidden = false;
  void ov.offsetWidth;              // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('scan-receipt-btn').setAttribute('aria-expanded', 'true');
  $('receipt-close').focus({ preventScroll: true });
}

// Closing mid-upload is allowed on purpose: the request finishes server-side
// either way, and the balance push repaints the card whether the sheet is up
// or not. Blocking the ✕ to babysit a fetch would just trap the student.
function closeReceiptSheet() {
  const ov = $('receipt-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  const btn = $('scan-receipt-btn');
  btn.setAttribute('aria-expanded', 'false');
  if (ov.contains(document.activeElement)) btn.focus({ preventScroll: true });
  setTimeout(() => { if (!ov.classList.contains('is-open')) ov.hidden = true; }, 360);
}

// Hard reset, no animation — for sign-out, same reason as dropEarnSheet().
function dropReceiptSheet() {
  const ov = $('receipt-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('scan-receipt-btn').setAttribute('aria-expanded', 'false');
  resetReceiptSheet();
}

function resetReceiptSheet() {
  receiptDataUrl = null;
  receiptBusy = false;
  $('receipt-file').value = '';
  const img = $('receipt-preview');
  img.hidden = true;
  img.removeAttribute('src');
  setReceiptStatus('');
  $('receipt-pick').hidden = false;
  $('receipt-submit').hidden = true;
  $('receipt-submit').disabled = false;
  $('receipt-retake').hidden = true;
  $('receipt-retake').disabled = false;
  $('receipt-pick-view').hidden = false;
  $('receipt-success-view').hidden = true;
}

function setReceiptStatus(msg, ok) {
  const el = $('receipt-status');
  el.textContent = msg;
  el.className = ok ? 'detail-status ok' : 'detail-status locked';
}

// Same createImageBitmap-then-<img> ladder as the vendor-logo picker in
// public/join/join.js — big phone photos decoded off the main thread where
// possible, EXIF orientation respected. Neither path reads HEIC.
async function decodeReceiptImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file); } catch { /* fall through to <img> */ }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode failed')); };
    img.src = url;
  });
}

async function onReceiptFile(file) {
  if (!file) return;
  try {
    const src = await decodeReceiptImage(file);
    const scale = Math.min(1, RECEIPT_MAX_EDGE / Math.max(src.width, src.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(src.width * scale));
    canvas.height = Math.max(1, Math.round(src.height * scale));
    canvas.getContext('2d').drawImage(src, 0, 0, canvas.width, canvas.height);
    src.close?.();                  // release the ImageBitmap if that's what we got
    receiptDataUrl = canvas.toDataURL('image/jpeg', RECEIPT_JPEG_QUALITY);
  } catch {
    // Library HEICs, mostly. The camera option always yields something readable.
    setReceiptStatus('That photo format isn’t supported here — try the camera option instead.');
    return;
  }
  const img = $('receipt-preview');
  img.src = receiptDataUrl;
  img.hidden = false;
  setReceiptStatus('');
  $('receipt-pick').hidden = true;
  $('receipt-submit').hidden = false;
  $('receipt-retake').hidden = false;
}

async function submitReceipt() {
  if (receiptBusy || !receiptDataUrl) return;
  receiptBusy = true;
  $('receipt-submit').disabled = true;
  $('receipt-retake').disabled = true;
  // No fixed number any more: the AI reader answers in a few seconds and the
  // tesseract fallback in ~10, so promising either one misreads as a hang.
  setReceiptStatus('Checking your receipt… this can take a few seconds.', true);
  try {
    const res = await authFetch('/api/me/receipt', {
      method: 'POST',
      body: JSON.stringify({ image: receiptDataUrl }),
    });
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON body → generic copy below */ }
    if (!res.ok) {
      setReceiptStatus(data?.message || 'Something went wrong. Try again.');
      return;
    }
    // The card/meter/tier/history repaint arrives over the socket push, same
    // as a counter award — this view just says what landed. The Recent row is
    // the exception: the push carries `visit` for it, but the response is in
    // hand either way, so claim it here too rather than leave the row wrong on
    // a phone whose socket happens to be reconnecting. Idempotent — whichever
    // arrives second finds the flags already set and repaints nothing.
    applyVisitLocally(data.vendorId);
    // Waits for this sheet to close (see queueReviewPrompt). The socket push
    // queues the same spot too; whichever lands second is a no-op.
    queueReviewPrompt(data.vendorId, 'receipt');
    $('receipt-success-line').textContent =
      `+${data.awarded} pts at ${data.vendorName} on your $${Number(data.total).toFixed(2)} receipt 🎉`;
    $('receipt-pick-view').hidden = true;
    $('receipt-success-view').hidden = false;
    $('receipt-done').focus({ preventScroll: true });
  } catch {
    setReceiptStatus('No connection — your photo wasn’t sent. Try again.');
  } finally {
    receiptBusy = false;
    $('receipt-submit').disabled = false;
    $('receipt-retake').disabled = false;
  }
}

// Every active vendor that takes inbound transfers, the student's existing
// spots first (that's where moved points are most likely headed), keeping the
// /balances order inside each group.
function eligibleMoveVendors() {
  const list = allVendors.filter((v) => v.acceptsCommunity !== false);
  return [...list.filter((v) => (v.balance ?? 0) > 0), ...list.filter((v) => (v.balance ?? 0) <= 0)];
}

function renderMoveVendors() {
  const wrap = $('move-vendors');
  wrap.innerHTML = '';
  const list = eligibleMoveVendors();
  if (!list.length) {
    wrap.innerHTML = `<p class="move-empty">No spots can take moved points right now, check back soon.</p>`;
    return;
  }
  list.forEach((v) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'move-vendor';
    btn.dataset.id = v.vendorId;
    btn.setAttribute('role', 'radio');
    btn.setAttribute('aria-checked', 'false');
    // "there now" is a lie the moment the destination is pooled: three sibling
    // buttons would each claim the same points as if picking between them moved
    // different piles. Naming the chain says plainly that it is one pile.
    const where = poolWhereText(v);
    btn.innerHTML = `
      <span class="mv-name">${escapeHtml(v.name)}</span>
      <span class="mv-balance">${v.balance ?? 0} pts ${where ? escapeHtml(where) : 'there now'}</span>`;
    wrap.appendChild(btn);
  });
}

function onMoveVendorTap(e) {
  const btn = e.target.closest('.move-vendor');
  if (!btn) return;
  moveVendorId = btn.dataset.id;
  $('move-vendors').querySelectorAll('.move-vendor').forEach((b) => {
    const on = b === btn;
    b.classList.toggle('is-selected', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  syncMoveContinue();
}

function syncMoveContinue() {
  const amount = Number($('move-amount').value);
  const okAmount = Number.isInteger(amount) && amount >= 1 && amount <= communityPoints;
  const status = $('move-status');
  if ($('move-amount').value !== '' && !okAmount) {
    status.textContent = `You have ${communityPoints} pts to move. Enter 1 to ${communityPoints}.`;
    status.className = 'detail-status locked';
  } else {
    status.textContent = '';
    status.className = 'detail-status';
  }
  $('move-continue').disabled = !(okAmount && moveVendorId);
}

function showMovePick() {
  $('move-pick').hidden = false;
  $('move-confirm-view').hidden = true;
  $('move-confirm-status').textContent = '';
  $('move-confirm-status').className = 'detail-status';
}

function showMoveConfirm() {
  const amount = Number($('move-amount').value);
  const v = allVendors.find((x) => x.vendorId === moveVendorId);
  if (!v || !Number.isInteger(amount) || amount < 1 || amount > communityPoints) return;
  // One intent, one token: minted here so a network retry of THIS confirm can't
  // move the points twice, and re-minted if they go Back and change anything.
  moveRequestId = crypto.randomUUID?.() ?? `mv-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  // The static warning under this line says the move is one-way, which is true
  // whatever the destination. What changes for a pooled one is WHERE the points
  // land: naming only this spot would undersell them, and the picker already
  // showed the same number against each sibling.
  const where = poolWhereText(v);
  $('move-summary').innerHTML =
    `Move <strong>${amount} pts</strong> to <strong>${escapeHtml(v.name)}</strong>? ` +
    `They'll show up in your ${escapeHtml(v.name)} balance right away.` +
    (where ? ` That balance is shared ${escapeHtml(where)}, so they will work at any of them.` : '');
  $('move-pick').hidden = true;
  $('move-confirm-view').hidden = false;
}

async function submitMove() {
  if (moveBusy) return;
  const amount = Number($('move-amount').value);
  const v = allVendors.find((x) => x.vendorId === moveVendorId);
  if (!v || !Number.isInteger(amount) || amount < 1) { showMovePick(); return; }
  moveBusy = true;
  const btn = $('move-confirm');
  btn.disabled = true;
  try {
    const res = await authFetch('/api/me/community-transfer', {
      method: 'POST',
      body: JSON.stringify({ vendorId: moveVendorId, amount, requestId: moveRequestId }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('move-confirm-status').textContent = data.message || 'Couldn’t move your points, try again.';
      $('move-confirm-status').className = 'detail-status locked';
      // Our number was stale (e.g. an undo landed while the sheet was open) —
      // re-read so the picker bound is honest on the next try.
      if (data.error === 'INSUFFICIENT_POINTS') loadCommunity();
      return;
    }
    // Success: both numbers move. The socket push carries the same pair, so
    // these direct updates just beat it by a beat (and no-op when it lands).
    setCommunityPoints(data.newCommunity ?? 0);
    const landed = data.newBalance ?? v.balance;
    // A move into a POOLED destination lands in a purse its siblings spend from,
    // so patching the destination card alone would leave the other cards for the
    // same purse showing the old number until the next /balances. This route's
    // own socket push does not carry poolVendorIds, so resolve the siblings from
    // allVendors, which already knows who shares what. For an unpooled
    // destination the filter picks exactly `v` and this is the single card and
    // single applyBalance it was before.
    allVendors
      .filter((x) => (v.poolId ? x.poolId === v.poolId : x.vendorId === v.vendorId))
      .forEach((x) => {
        x.balance = landed;
        patchVendorCard(x.vendorId, landed);
        if (vendor && vendor.vendorId === x.vendorId) applyBalance(landed);
      });
    refreshHomeRewards();             // a move can make a reward ready (see the balance push)
    if (historyLoaded) loadHistory();
    closeMoveSheet();
    moveToast(amount, v.name);
  } catch {
    $('move-confirm-status').textContent = 'No connection, try again.';
    $('move-confirm-status').className = 'detail-status locked';
  } finally {
    moveBusy = false;
    btn.disabled = false;
  }
}

/* ---------- the pill at the top of the screen ----------
   One element, #points-toast, and four things that write to it: points landing,
   a redemption, a visit being collected, points moved out of the community
   wallet — and now a spot being unlocked. Each used to hold its own copy of the
   same eight lines, which is how they came to disagree about how long a pill
   stays up (2200ms vs 2600ms) for no reason anyone recorded.

   THEY QUEUE, which the copies could not do. Two of these genuinely land in the
   same tick — a first-ever visit is, by definition, a visit that came with
   points or a punch — and each copy wrote straight into the element and reset
   the shared timer, so the second silently erased the first before it had been
   on screen for a frame. The one the student never saw was whichever happened
   to be called first, which is not a good way to choose.

   Nothing here is a notification: it is a pill that appears for two seconds on
   a page they are already looking at. If the app is backgrounded the queue
   drains unseen, same as before, and that is correct — the durable record of
   all of this is History (Account → History). */
const TOAST_MS = 2200;          // how long a pill stays up
const TOAST_FADE_MS = 300;      // must match the transition in styles.css
// Two is the realistic burst (points + unlock). The cap is a backstop against a
// reconnect storm queueing a minute of pills, not a considered depth.
const TOAST_QUEUE_MAX = 3;

const toastQueue = [];
let toastShowing = false;

/**
 * Show a pill. `kind` picks the colour (see .points-toast in styles.css):
 * 'gain' for something arriving, 'lose' for something spent, 'unlock' for a
 * spot the student has just opened up, 'info' for a plain status line that is
 * none of those (the nav's Map explaining why there is no map yet).
 */
function showToast(text, kind = 'gain', ms = TOAST_MS) {
  if (toastQueue.length >= TOAST_QUEUE_MAX) return;
  toastQueue.push({ text, kind, ms });
  if (!toastShowing) runToastQueue();
}

function runToastQueue() {
  const next = toastQueue.shift();
  if (!next) { toastShowing = false; return; }
  toastShowing = true;
  const toast = $('points-toast');
  toast.className = `points-toast ${next.kind}`;
  toast.textContent = next.text;
  toast.hidden = false;
  void toast.offsetWidth;                 // restart the transition from the top
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.classList.remove('show');
    // Hidden only after the fade, then straight on to whatever is waiting.
    setTimeout(() => { toast.hidden = true; runToastQueue(); }, TOAST_FADE_MS);
  }, next.ms);
}

// Same pill the earn/redeem pushes use, so a move reads as the same kind of event.
function moveToast(amount, name) {
  showToast(`🫂  Moved ${amount} pts to ${name}`, 'gain');
}

/* ---------- home: vendor carousel ---------- */

// Fetch every vendor + this student's balance at each, render the cards, and
// (if a vendor screen is open) keep that screen's items + meter in sync.
// Swap the spots row between its placeholder cards and the real carousel. Only
// one of the two is ever mounted: both carry the row's padding, and the
// carousel is measured by the page dots the moment it has cards in it — a
// scroller sitting [hidden] under the skeleton would measure as a row of zeros.
function showVendorSkeleton(on) {
  $('vendor-skel').hidden = !on;
  $('vendor-carousel').hidden = on;
}

async function loadVendors() {
  try {
    const res = await authFetch('/api/me/balances');
    if (!res.ok) throw new Error();
    allVendors = await res.json();
    vendorsLoaded = true;
    // Same on every row, so the first one answers for the payload. `=== true`
    // rather than a truthiness test: an older server sends no such field, and
    // undefined has to mean "assume not" (see visitedAllTime).
    visitedAllTime = allVendors[0]?.visitedKnown === true;
    renderVendors();
    // A spot they just earned at is no longer somewhere they have never been.
    // Without this its dwell timer survives the refresh and fires the moment
    // the server's own visited check would have refused it anyway.
    pruneNearbyDwell();

    if (vendor && !$('vendor').hidden) {
      const v = allVendors.find((x) => x.vendorId === vendor.vendorId);
      if (v) { vendor = v; renderVendorRate(v); renderItems(); renderPunchUi(); applyBalance(v.balance ?? 0); }
    }
    // A tag tap or a native deep link that arrived while this request was in
    // flight is not stranded: it was waiting on vendorsLoaded, and this is the
    // moment that flips. Idempotent, consumes once.
    flushPendingTap();
  } catch {
    // The placeholders have to come down here too, or a student with no
    // connection is left watching two cards shimmer forever with the error
    // message stranded underneath them.
    showVendorSkeleton(false);
    $('vendors-empty').textContent = 'Couldn’t load your spots. Check your connection and try again.';
    $('vendors-empty').hidden = false;
  }
}

/**
 * Record a visit that just happened, LOCALLY — what the next loadVendors()
 * would tell us, without waiting for it.
 *
 * `recent` and `visited` arrive from the server and used to change only when a
 * fresh /balances landed. A balance push carries a number, so an earn repainted
 * the card's points and left the spot out of the RECENT SPOTS row until
 * something unrelated happened to refetch — backing out of the spot screen, a
 * punch, a reconnect. Standing at a counter watching your points go up while
 * the row above still calls the place a stranger is the bug this closes.
 *
 * Every flag, because one visit answers every question the server asks:
 * `recent` is "have I been here lately" (its 7-day window, so a visit today is
 * inside it by definition), `spotsRecent` is the same over the Spots filter's
 * 30 days, and `visited` is "do I know this place at all", which is a one-way
 * door.
 *
 * Returns null when nothing changed, and callers repaint only when it did. A
 * regular's second coffee of the week flips nothing, and that is the common
 * case: a rebuild of the row on every push would be pure waste.
 *
 * When something DID change it returns { vendor, firstEver }. `firstEver` is
 * the narrower of the two: `visited` was false, so as far as the server knows
 * this student had never been here at all. That is a different event from "back
 * again after a quiet fortnight", and only one of them is worth saying out loud.
 *
 * The caller decides WHICH vendor — never a pool sibling. See emitBalance in
 * src/lib/realtime.js: a shared purse is one balance, a visit is one door.
 */
function markVendorVisited(vendorId) {
  const v = allVendors.find((x) => x.vendorId === vendorId);
  if (!v) return null;
  const firstEver = !v.visited;
  // `spotsRecent` needs no check of its own: its window holds `recent`'s, so
  // wherever `recent` is already true it is too.
  if (!firstEver && v.recent) return null;
  v.recent = true;
  v.spotsRecent = true;
  v.visited = true;
  return { vendor: v, firstEver };
}

/**
 * Repaint after markVendorVisited() said something moved. The row's CONTENTS
 * changed, not just a number on a card, so this is a full renderVendors() —
 * the carousel may have gained a card, swapped its heading from RECOMMENDED to
 * RECENT SPOTS, or gained the lens menu that goes with having a choice.
 *
 * pruneNearbyDwell() for the same reason loadVendors() calls it: somewhere they
 * have now been is no longer somewhere to be told about, and a dwell timer left
 * running would fire the moment the server's own visited check refused it.
 */
function applyVisitLocally(vendorId) {
  // Read BEFORE the mark: the chain test below asks whether the student knew
  // this business already, and once this vendor is flagged visited its own pool
  // is in the known set and the answer is always yes.
  const knewChain = chainAlreadyKnown(vendorId);
  const hit = markVendorVisited(vendorId);
  if (!hit) return;
  renderVendors();
  pruneNearbyDwell();
  if (hit.firstEver && !knewChain) unlockToast(hit.vendor);
}

/**
 * Has this student already been to another branch of this spot's chain?
 *
 * Pools (migration-044) are what make two rows one business, and `visited` is
 * answered per VENDOR ROW — so the second branch of somewhere they go every
 * week comes back unvisited. Calling that an unlock would be the same mistake
 * the nearby watcher already refuses to make (see nearbyCandidates): "a spot
 * you have never been to" is simply false about it.
 *
 * An unpooled spot — which is every spot today — has no chain, so this is false
 * and the toast turns on the `visited` flag alone.
 */
function chainAlreadyKnown(vendorId) {
  const v = allVendors.find((x) => x.vendorId === vendorId);
  if (!v?.poolId) return false;
  return allVendors.some((x) => x.poolId === v.poolId && x.vendorId !== vendorId && x.visited);
}

/**
 * "New spot unlocked" — the pill for the first time a student ever earns,
 * redeems or collects a visit somewhere.
 *
 * GATED ON visitedAllTime, and this is the whole reason that flag exists. The
 * claim is about the student's entire history, and the server can only make it
 * where migration-048 is applied; without the RPC it falls back to punch cards
 * plus a 7-day window, which does not know about a coffee bought last month at
 * a spot that has visits switched off. Every other reader of `visited` degrades
 * quietly under that fallback — the Recommended row just suggests somewhere
 * they have been. This one would tell a regular their local was somewhere new,
 * out loud, in a pill they cannot dismiss. Silence is the honest failure, and
 * the toast starts working on its own the day the migration lands.
 */
function unlockToast(v) {
  if (!visitedAllTime) return;
  showToast(`🔓  New spot unlocked · ${v.name}`, 'unlock', 2600);
}

// Whether each vendor card carries the map thumbnail at its bottom. To restore
// it, set data-vendor-map="on" on <html> in index.html — that attribute is the
// only declaration, and this reads it.
//
// It lives in the HTML rather than as a const here because the loading skeleton
// has to reserve the right card shape in the FIRST paint of the shell, before
// this file has even been fetched. A const in app.js is unreadable at that
// point, which is exactly how the skeleton came to reserve 150px of map for
// cards that hadn't rendered one since the flag was turned off. styles.css keys
// off the same attribute (see .vskel-map).
//
// Anything other than "on" — including a missing attribute — means off, on both
// sides. The two can disagree only if someone edits one of them to a value the
// other doesn't recognise, and there is no such value.
const SHOW_VENDOR_CARD_MAP = document.documentElement.dataset.vendorMap === 'on';
const TILE_Z = 16;   // OSM zoom for the vendor card thumbnail (~street level)
// Every OSM tile request overrides the page's no-referrer policy with this. See
// buildSpotsMap for why: without a Referer, OSM serves "Access blocked" tiles.
const OSM_REFERRER_POLICY = 'strict-origin-when-cross-origin';

// Build a 2×2 OpenStreetMap tile mosaic centred on (lat,lng) as the inner HTML
// for a vendor card's .vc-map. Keyless — tiles are pulled straight from
// tile.openstreetmap.org (no API key). Four tiles guarantee the point stays
// covered even when it sits near a single tile's edge; the inner block is then
// translated so the exact point lands dead-centre under the 📍 pin.
function vendorMapHtml(lat, lng) {
  const n = 2 ** TILE_Z;
  const latRad = (lat * Math.PI) / 180;
  const xf = ((lng + 180) / 360) * n;
  const yf = ((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n;
  const x = Math.floor(xf);
  const y = Math.floor(yf);
  const px = (xf - x) * 256;                 // point's pixel within its own tile (0..256)
  const py = (yf - y) * 256;
  const x0 = px < 128 ? x - 1 : x;           // top-left tile of the surrounding 2×2 block
  const y0 = py < 128 ? y - 1 : y;
  const mx = (x - x0) * 256 + px;            // point's pixel within the 512×512 mosaic
  const my = (y - y0) * 256 + py;
  const tile = (tx, ty, left, top) =>
    `<img class="vc-tile" alt="" loading="lazy" referrerpolicy="${OSM_REFERRER_POLICY}" style="left:${left}px;top:${top}px"` +
    ` src="https://tile.openstreetmap.org/${TILE_Z}/${tx}/${ty}.png" />`;
  return (
    `<span class="vc-map">` +
    `<span class="vc-map-inner" style="transform:translate(${-mx}px,${-my}px)">` +
    tile(x0, y0, 0, 0) + tile(x0 + 1, y0, 256, 0) +
    tile(x0, y0 + 1, 0, 256) + tile(x0 + 1, y0 + 1, 256, 256) +
    `</span>` +
    `<span class="vc-map-pin" aria-hidden="true">📍</span>` +
    `</span>`
  );
}

// Open the platform's own maps app with directions to `address` (keyless deep
// links): iOS → Apple Maps, Android → whichever app handles geo: (the
// student's default, or the OS chooser), else → Google Maps in a new tab.
//
// ONE navigation, and on a phone never a new window. This used to window.open()
// on every platform, and that is what left an empty white page in the app after
// the maps app had opened. An installed app (an iOS home-screen app, an Android
// WebAPK) has no tabs to put a new window in, so it opens an in-app browser
// (SafariViewController, a Custom Tab) just to carry the URL; the maps app takes
// over from it, and the student comes back to a blank sheet they have to close.
// On iOS the https://maps.apple.com link did it even without window.open: it is
// out of the app's scope, so navigating to it opens that same in-app browser.
// And with 'noopener', window.open() returns null by spec, so the "blocked"
// fallback that used to follow it ran on every tap: two navigations each time,
// and on a desktop the app's own tab went to Google Maps along with the new one.
//
// A custom scheme assigned to location.href never unloads the page: the browser
// hands it to the OS and stays exactly where it was. Hence maps:// on iOS, the
// URL scheme Apple Maps registers, rather than its https form.
function openMaps(address) {
  const q = encodeURIComponent(address);
  const ua = navigator.userAgent || '';
  // iPadOS 13+ asks for desktop sites and says "Macintosh"; a Mac has no touch points.
  const iOS = /iphone|ipad|ipod/i.test(ua)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  if (iOS) { location.href = `maps://?daddr=${q}`; return; }
  if (/android/i.test(ua)) { location.href = `geo:0,0?q=${q}`; return; }
  // A desktop has real tabs, so a new one is right there. A detached anchor
  // rather than window.open(): it opens the tab and nothing else, and there is
  // no return value to misread.
  const a = document.createElement('a');
  a.href = `https://www.google.com/maps/dir/?api=1&destination=${q}`;
  a.target = '_blank';
  a.rel = 'noopener';
  a.click();
}

// Every spot on here is in downtown State College, so "State College, PA 16801"
// is the same eleven characters of noise on every card — and it is the part that
// pushes the street line into a second row on a phone. Trim the tail off for
// DISPLAY only: "123 College Ave, State College, PA 16801" reads as "123 College
// Ave", while openMaps() below still gets handed the full stored address, or the
// maps app would be guessing which College Ave the student meant.
//
// Only a comma-separated part that is ENTIRELY city/state/ZIP is dropped, so a
// street named "Pennsylvania Ave" and a "Suite 200" both survive. An address
// that is nothing but a city ("State College, PA") would trim to empty, and
// falls back to its original text rather than rendering a bare pin.
const ADDR_TAIL_TOKEN = '(?:state\\s*coll?ege|pennsylvania|pa|usa?|united\\s+states|\\d{5}(?:-\\d{4})?)';
const ADDR_TAIL_PART = new RegExp(`^${ADDR_TAIL_TOKEN}(?:[\\s,]+${ADDR_TAIL_TOKEN})*[.]?$`, 'i');
// The comma-free spelling ("123 College Ave State College PA"). Anchored on the
// city name specifically — without it, a trailing "Suite 10012" looks exactly
// like a ZIP to a regex, and the suite is the half a student actually needs.
const ADDR_TAIL_RUN = new RegExp(`[\\s,]+state\\s*coll?ege\\b(?:[\\s,]+${ADDR_TAIL_TOKEN})*[\\s,.]*$`, 'i');

function shortAddress(address) {
  const full = String(address ?? '').trim();
  if (!full) return '';
  const parts = full.split(',').map((p) => p.trim()).filter(Boolean);
  while (parts.length && ADDR_TAIL_PART.test(parts[parts.length - 1])) parts.pop();
  const out = parts.join(', ').replace(ADDR_TAIL_RUN, '').replace(/[\s,]+$/, '').trim();
  return formatAddress(out || full);
}

/* ---------- how an address is spelled ----------
   Addresses are typed by whoever onboarded the vendor, and they arrive in every
   spelling a person uses: "123 east college ave", "123 EAST COLLEGE AVE",
   "1234 N. Atherton Street". The card gives the line one row and no more, so
   the spelling decides both whether it reads as an address and whether it fits.

   DISPLAY-only, the same seam shortAddress() above already is, and for the same
   reason: the STORED text is what openMaps() hands the platform's maps app, and
   rewriting a query someone else has to resolve is not worth a tidier card. It
   is also what buildVendorIndex() reads — and that indexes both spellings of a
   compass word (see there), so "east college" and "e college" find the same
   shop whichever way the address happens to be stored.

   Two rules:

     1. Every word starts with a capital — but ONLY a word that is entirely
        lower case is touched. A word already carrying a capital past its first
        letter was typed that way on purpose, and a title-caser is precisely
        what gets those wrong: "McAllister" (a real street here) would become
        "Mcallister", "O'Brien" would become "O'brien". A SHORT all-caps word is
        left for the same reason — "PSU", "HUB", "BJC" and "PA" are how those
        are written, and "Psu Hub" is not an improvement on anything.

     2. A compass word standing on its own becomes its letter: "East College
        Ave" → "E College Ave". The match is EXACT, and that is the whole
        safeguard — State College has a Northland Center, a Westerly Parkway, a
        Southgate Drive and an Easterly Parkway, and not one of them is a
        direction. A trailing period leaves with the word ("S." → "S"), since
        "S. Allen St" and "S Allen St" are the same address and only one of them
        is short.

   The collateral, named so nobody re-derives it: a street whose NAME is a bare
   compass word ("120 North St") abbreviates too. It stays unambiguous to a
   reader and to the maps app, which gets the stored text anyway.

   Words with a digit in them never go through rule 1 — "3rd" must not become
   "3Rd" — and are handled first. */

const ADDR_DIRECTIONS = { east: 'E', west: 'W', north: 'N', south: 'S' };
// Words that are upper case in an address however they were typed. The
// preserve-what-was-typed rule below can only recognise an acronym that ARRIVED
// as one, so an address typed entirely in lower case ("state college, pa") needs
// this short list to keep its state code from becoming "Pa". Deliberately not a
// general abbreviation dictionary: every entry is something that appears in a US
// postal address and nowhere else, so none of them can collide with a shop or a
// street name.
const ADDR_ALWAYS_UPPER = new Set(['pa', 'us', 'usa', 'po', 'ne', 'nw', 'se', 'sw']);
// Spelled out rather than \p{L}: unicode property escapes need the /u flag and
// a Safari past this app's floor. Same call, and the same range, as
// vendorMonogram() above.
const ADDR_WORD_PARTS = /^([^0-9A-Za-zÀ-ɏ]*)([\s\S]*?)([^0-9A-Za-zÀ-ɏ]*)$/;
const ADDR_ORDINAL = /^[0-9]+(?:st|nd|rd|th)$/i;

// Capitalise the first letter, and the first letter after a hyphen — "bell-vue"
// is two names. After an apostrophe only when more than one letter follows, so
// "o'brien" gets its B while "vito's" keeps its lower-case s.
function addrTitleCase(core) {
  const lower = core.toLowerCase();
  let out = '';
  for (let i = 0; i < lower.length; i += 1) {
    const prev = i === 0 ? '' : lower[i - 1];
    const boundary = i === 0
      || prev === '-' || prev === '–'
      || ((prev === "'" || prev === '\u2019') && lower.length - i > 1);
    out += boundary ? lower[i].toUpperCase() : lower[i];
  }
  return out;
}

// One whitespace-separated word, with whatever punctuation is welded to it. The
// punctuation is peeled off so the core can be matched EXACTLY (rule 2 depends
// on that) and put back afterwards — "Ave," has to keep its comma and "(rear)"
// its brackets.
function addrWord(word, shouted) {
  const m = ADDR_WORD_PARTS.exec(word);
  if (!m) return word;
  const [, lead, core, trail] = m;
  if (!core) return word;

  // Rule 2 first: a direction is a whole word, so no other rule can apply to
  // it. Addresses already stored short come through here too, which is what
  // drops the period a card has no room for.
  const dir = ADDR_DIRECTIONS[core.toLowerCase()]
    || (/^[ewns]$/i.test(core) ? core.toUpperCase() : '');
  if (dir) return lead + dir + (trail === '.' ? '' : trail);

  if (ADDR_ALWAYS_UPPER.has(core.toLowerCase())) return lead + core.toUpperCase() + trail;

  // "3rd" keeps its lower-case suffix; everything else carrying a digit gets
  // upper case, which is what turns a unit "4b" into "4B" and a route "us-322"
  // into "US-322".
  if (/[0-9]/.test(core)) {
    return lead + (ADDR_ORDINAL.test(core) ? core.toLowerCase() : core.toUpperCase()) + trail;
  }

  if (!shouted) {
    if (/[A-ZÀ-Þ]/.test(core.slice(1))) return word;                    // McAllister, O'Brien
    if (core === core.toUpperCase() && core.length <= 4) return word;   // PSU, HUB, PA
  }
  return lead + addrTitleCase(core) + trail;
}

/** Rules 1 and 2 over a whole address. Pure; safe to run twice. */
function formatAddress(text) {
  const s = String(text ?? '');
  if (!s) return '';
  // An address in ALL CAPS is shouting, not acronyms: nothing inside it can be
  // told apart from "PSU", so the whole thing is title-cased. Only a MIXED-case
  // address keeps its short all-caps words, which is the one way "PSU HUB"
  // survives without "123 COLLEGE AVE" surviving with it.
  const shouted = s === s.toUpperCase();
  // Capturing split, so the original spacing is rebuilt rather than guessed at.
  return s.split(/(\s+)/).map((w) => (w && !/\s/.test(w) ? addrWord(w, shouted) : w)).join('');
}

// A vendor's earn rate, worded for a student. points_per_dollar crosses the
// wire as a JSON number, so 10.00 has already parsed to 10 by the time it gets
// here; toLocaleString is what keeps that "10" rather than toFixed(2)'s "10.00",
// while still printing 2.5 as "2.5" and 1000 as "1,000".
//
// This is the BASE rate. The award path is
// floor(floor(dollars * points_per_dollar) * multiplier) (routes/vendor.js), so
// a tier 2 student at a 10-point spot actually earns 15. Surfaces with enough
// room explain that the student's multiplier applies on top; compact cards show
// only the ratio.
//
// A missing or nonsense rate renders NOTHING rather than a number. Number(null)
// is 0, and "0 pts per $1" is a lie, so an old cached payload with no rate in it
// must go quiet instead of promising a student they earn nothing here.
//
// Since migration-068 every spot earns 1 point per $1, so the cards, the Spots
// rows, the random pick and the map sheet no longer print the rate: the same
// words on every spot told a student nothing about any of them. The spot screen
// says it once (renderVendorRate) and the nearby notification uses it as its
// nudge.
function earnRateText(n) {
  const r = Number(n);
  if (!isFinite(r) || r <= 0) return '';
  // "1 pts" reads as a typo, and 1 is now the only rate there is.
  const unit = r === 1 ? 'pt' : 'pts';
  return `${r.toLocaleString(undefined, { maximumFractionDigits: 2 })} ${unit} per $1`;
}

/* ---------- shared purses (migration-044) ---------- */

// A spot's points either live at that one counter or in a purse shared with the
// owner's other locations, and the ONLY thing that says which is poolId on the
// /balances payload. There is deliberately no separate "sharing" flag server
// side, so nothing here may infer sharing from a label or a size: an operator
// can name a pool and a pool whose other members are switched off still reports
// a size of 1, and both of those are still shared purses.
//
// Every vendor today has poolId null, so every helper below returns the empty
// string and every caller falls through to exactly the wording it printed
// before. That is the property to keep when editing any of them.
const isPooled = (v) => Boolean(v?.poolId);

// The operator's name for the chain, or '' when they never gave it one. Trimmed
// because it is free text and " " would otherwise render as a real label and
// produce "Shared across  spots".
const poolLabelOf = (v) => String(v?.poolLabel ?? '').trim();

// The one sentence that explains why the same number is sitting on three cards.
// poolSize counts ACTIVE members only (src/lib/pools.js), so it can legitimately
// be 1 or missing while the purse is still shared: in that case say the fact
// without a number rather than printing one the server cannot stand behind.
function poolChipText(v) {
  if (!isPooled(v)) return '';
  const label = poolLabelOf(v);
  const n = Number(v.poolSize);
  const many = Number.isFinite(n) && n > 1;
  // The label-without-a-count case has to read as a sentence too: "Shared
  // across Joe's Pizza spots." is what you get by dropping the number out of
  // the plural form, and it reads like a bug because it is one.
  if (label) return many ? `Shared across ${n} ${label} spots.` : `Shared across every ${label} spot.`;
  return many ? `Shared across ${n} spots with the same owner.` : 'Shared with this spot\u2019s sibling locations.';
}

// The same fact as a fragment, for lines that already have a subject: "120 pts
// ___". It never contains the words "here" or "there", which are exactly what
// makes a shared balance read as a local one.
function poolWhereText(v) {
  if (!isPooled(v)) return '';
  const label = poolLabelOf(v);
  return label ? `across ${label} spots` : 'across the same owner\u2019s spots';
}

// "any Joe's Pizza spot" — for sentences about where the points can be SPENT,
// rather than where the balance is held.
function poolAnySpotText(v) {
  if (!isPooled(v)) return '';
  const label = poolLabelOf(v);
  return label ? `any ${label} spot` : 'any of this owner\u2019s spots';
}

// The rate line on the vendor screen: since migration-068 the one place in the
// app that states the rate, so it says it is the same everywhere. Kept beside
// earnRateText rather than down with openVendor.
function renderVendorRate(v) {
  const el = $('vendor-rate');
  if (!el) return;
  const text = earnRateText(v?.pointsPerDollar);
  // The one surface with room for the whole truth, so it names the multiplier
  // rather than just hinting at it with the word "base".
  // The pool line goes HERE, not only on the cards: this screen is where the
  // balance is largest, and a customer looking at 420 points in 48pt type is
  // the one most likely to believe it is 420 at this spot alone. The cards and
  // the Spots rows carry the same fact; leaving it off the detail screen means
  // the biggest number on the app is the least explained.
  const pool = poolChipText(v);
  const base = text ? 'Every $1 earns 1 point, at every spot. Your tier multiplier applies on top.' : '';
  el.textContent = [pool, base].filter(Boolean).join(' ');
  // Not `!text`: a pooled spot whose rate is missing still has something to say,
  // and hiding on the rate alone would swallow the pool line with it.
  el.hidden = !(pool || base);
}

// Words that carry no identity of their own, so "The Waffle Shop" initials as
// WS rather than TW. Only ever applied when something survives the filter — a
// vendor literally called "The Diner" still gets a monogram, not a blank plate.
const MONOGRAM_STOPWORDS = new Set(['the', 'a', 'an', 'of', 'and', 'at', 'on', 'in', 'for']);

// Initials for a vendor who never uploaded a logo. Every card gets a mark on
// its plate this way, which is what lets the card assume ONE layout instead of
// branching on hasLogo (styles.css → .vc-band).
//
// Split on separators first and strip punctuation inside each word, not the
// other way around: splitting on every non-letter turns "Webster's Bookstore"
// into Webster / s / Bookstore and yields WS. The character class is spelled
// out rather than using \p{L}, which needs the /u flag and a Safari newer than
// this app's floor (scripts/build-client.js lowers syntax, not regex features).
function vendorMonogram(name) {
  const raw = String(name ?? '').trim();
  // Ampersands and periods are stripped INSIDE a word rather than split on:
  // "A&B Deli" has to stay two words (AD), because splitting it into A / B / Deli
  // makes the stopword filter below eat the vendor's actual first initial.
  const words = raw
    .split(/[\s\-–—/]+/)
    .map((w) => w.replace(/[^0-9A-Za-zÀ-ɏ]/g, ''))
    .filter(Boolean);
  // Nothing Latin to work with. A name in another script keeps its own opening
  // characters — far better than a placeholder glyph, and toUpperCase would be
  // a no-op on it anyway.
  if (!words.length) return Array.from(raw).slice(0, 2).join('') || '•';
  const named = words.filter((w) => !MONOGRAM_STOPWORDS.has(w.toLowerCase()));
  const use = named.length ? named : words;
  // Two letters read as a mark; one reads as a typo. A single-word vendor
  // borrows its own second letter ("Irving's" -> IR).
  const initials = use.length > 1 ? use[0].charAt(0) + use[1].charAt(0) : use[0].slice(0, 2);
  return initials.toUpperCase();
}

/* ---------- reward progress (card bars + Home's reward cards) ----------
   Everything here reads the `rewards` each row of /api/me/balances already
   carries (the same list renderItems() draws on the spot screen), so it costs
   no extra request and moves with every balance push.

   Points-priced rewards only. A visit price has its own counter on the spot
   screen, and one bar cannot honestly show two currencies at once. */

/**
 * Where this spot's balance stands against its rewards.
 * null when the spot has no points-priced reward, which hides the bar.
 * `best` is the dearest reward the balance already covers (what "ready" names),
 * `next` is the cheapest one it does not cover yet.
 */
function spotRewardState(v) {
  const bal = v?.balance ?? 0;
  const priced = (v?.rewards ?? [])
    .filter((r) => r.cost_in_points != null)
    .slice()
    .sort((a, b) => a.cost_in_points - b.cost_in_points);
  if (!priced.length) return null;
  const ready = priced.filter((r) => bal >= r.cost_in_points);
  return {
    bal,
    ready,
    best: ready[ready.length - 1] ?? null,
    next: priced.find((r) => bal < r.cost_in_points) ?? null,
  };
}

// How many reward rows a card is ever built with. fitCardRewards() then hides
// whatever does not fit the card's actual height on this phone, so this is a
// ceiling, not what is shown.
const CARD_REWARDS_MAX = 4;

// The card's rewards list: every points-priced reward, cheapest first, each
// with its own bar. '' when the spot has none, so the slot collapses instead
// of drawing an empty heading.
function cardProgressHtml(v) {
  const st = spotRewardState(v);
  if (!st) return '';
  const priced = (v.rewards ?? [])
    .filter((r) => r.cost_in_points != null)
    .slice()
    .sort((a, b) => a.cost_in_points - b.cost_in_points)
    .slice(0, CARD_REWARDS_MAX);
  const rows = priced.map((r) => {
    const ready = st.bal >= r.cost_in_points;
    const pct = ready ? 100 : Math.max(0, Math.min(1, st.bal / (r.cost_in_points || 1))) * 100;
    return `<span class="vc-reward${ready ? ' is-ready' : ''}">
        <span class="vc-goal"><b>${escapeHtml(r.title)}</b><span>${r.cost_in_points === 0 ? 'Free ✓' : ready ? 'Ready ✓' : `${r.cost_in_points - st.bal} pts to go`}</span></span>
        <span class="vc-track"><i style="width:${pct.toFixed(1)}%"></i></span>
      </span>`;
  }).join('');
  return `<span class="vc-progress">
      <span class="vc-rewards-head">Rewards</span>
      <span class="vc-reward-list">${rows}</span>
    </span>`;
}

// Show as many reward rows as the card has room for on THIS screen, never
// fewer than one. The card stretches to fill Home (see .home-spots in
// styles.css), so its height depends on the phone and on whatever else is on
// Home right now (reward card, checklist, banners). Rows are only ever hidden
// from the bottom, so the cheapest — the nearest goal — always survives.
function fitCardRewards() {
  document.querySelectorAll('#vendor-carousel .vc-reward-list').forEach((list) => {
    const rows = [...list.children];
    rows.forEach((r) => { r.hidden = false; });
    for (let n = rows.length - 1; n > 0 && list.scrollHeight > list.clientHeight + 1; n--) {
      rows[n].hidden = true;
    }
  });
}

// Repaint a card's bar in place. Cards are pooled and only .vc-num is patched
// on a balance push (see syncVendorCards), so the bar needs the same treatment
// or it would sit at the balance the card was built with.
function paintCardProgress(card, v) {
  const slot = card.querySelector('.vc-progress-slot');
  if (!slot) return;
  const html = cardProgressHtml(v);
  if (slot.dataset.html !== html) { slot.innerHTML = html; slot.dataset.html = html; }
}

// The vendor's mark: their artwork when they have it, their initials when not.
// Shared by the carousel cards and Home's reward cards so the two always match.
function vendorMarkHtml(v) {
  return v.hasLogo
    ? `<span class="vc-logo" style="background-image:url('/api/vendor-logo/${encodeURIComponent(v.vendorId)}')"></span>`
    : `<span class="vc-mono">${escapeHtml(vendorMonogram(v.name))}</span>`;
}

function buildVendorCard(v) {
  const card = document.createElement('button');
  card.className = 'vendor-card';
  card.dataset.id = v.vendorId;
  const map = SHOW_VENDOR_CARD_MAP && v.latitude != null && v.longitude != null
    ? vendorMapHtml(v.latitude, v.longitude)
    : '';
  if (!map) card.classList.add('no-map');   // shrink to content + centre in the row (styles.css)
  // The underline already says "tappable"; the old 📍 … 👆 emoji pair said it
  // twice and crowded a line that only has two lines to work with.
  const address = v.address ? `<span class="vc-address">${escapeHtml(shortAddress(v.address))}</span>` : '';
  // Why the same number is on three cards. Empty for every vendor with no pool,
  // which is all of them until an operator makes one, so the card is unchanged.
  const poolChip = poolChipText(v);
  // The mark in the letterhead: the vendor's own artwork from the cacheable
  // endpoint when they have it, their initials when they don't. Never empty, so
  // both kinds of vendor render the same card — the point of the whole layout.
  // aria-hidden because it is the vendor name rendered as a picture and the name
  // itself sits right beside it; announcing it twice buys nothing.
  const mark = vendorMarkHtml(v);
  const progress = cardProgressHtml(v);
  // Two zones sharing one left edge: the letterhead band says who, the body says
  // how much. Then the map at the bottom — band and map are the two parts that
  // bleed to the card's rounded edges.
  card.innerHTML = `
    <span class="vc-band">
      <span class="vc-mark" aria-hidden="true">${mark}</span>
      <span class="vc-name">${escapeHtml(v.name)}</span>
    </span>
    <span class="vc-body">
      <span class="vc-points"><span class="vc-num">${v.balance ?? 0}</span><small>pts</small></span>
      ${poolChip ? `<span class="vc-pool">${escapeHtml(poolChip)}</span>` : ''}
      <span class="vc-progress-slot" data-html="${escapeHtml(progress)}">${progress}</span>
      ${address}
    </span>
    ${map}`;
  return card;
}

// Everything on a card except the points number is fixed for the life of that
// vendor, so this is what decides "reuse it" vs "build it again". Balances move
// constantly and are patched in place below — deliberately NOT part of the
// signature, or every socket push would throw the map tiles away and refetch.
// pointsPerDollar IS in it: a vendor can change the rate from their Settings
// tab, and without it here the card would keep rendering the old one forever,
// since syncVendorCards only ever patches .vc-num on a reused card. That costs
// a rebuild on a ratio change, which is a rare edit and worth the correctness.
// The pool chip joins it for the same reason pointsPerDollar did, and this is
// the trap in the whole feature: the chip is baked into innerHTML but the
// balance is not in the signature, so syncVendorCards() only ever patches
// .vc-num on a card it reuses. Leave the chip out and a card built before its
// vendor joined a pool would keep its unpooled body forever while its number
// silently became a shared one. poolChipText() rather than the three raw fields
// so a size change that does not alter the sentence (there isn't one today, but
// a future fallback could) does not throw the map tiles away for nothing.
function vendorCardSig(v) {
  // The rewards are in it too: the progress bar names one, so a vendor renaming
  // or repricing a reward has to rebuild the card rather than keep the old one.
  const rewards = (v.rewards ?? []).map((r) => [r.id, r.title, r.cost_in_points ?? null]);
  return JSON.stringify([v.name, v.address ?? '', v.latitude ?? null, v.longitude ?? null, !!v.hasLogo, v.pointsPerDollar ?? null, poolChipText(v), rewards]);
}

// Bring the card pool in line with allVendors — build what's new, patch what
// moved, drop what's gone. Nothing here touches the DOM order; paintVendorRow()
// owns that, because the order depends on the search, not on the data.
function syncVendorCards() {
  const live = new Set();
  allVendors.forEach((v) => {
    const id = String(v.vendorId);
    live.add(id);
    const sig = vendorCardSig(v);
    const card = vendorCards.get(id);
    if (!card || card.dataset.sig !== sig) {
      const next = buildVendorCard(v);
      next.dataset.sig = sig;
      card?.remove();                      // the stale node may still be mounted
      vendorCards.set(id, next);
      return;
    }
    const num = card.querySelector('.vc-num');
    const points = String(v.balance ?? 0);
    if (num && num.textContent !== points) num.textContent = points;
    paintCardProgress(card, v);
  });
  vendorCards.forEach((card, id) => {      // deleting while iterating a Map is safe
    if (!live.has(id)) { card.remove(); vendorCards.delete(id); }
  });
}

// Mount exactly shownVendors, in order. appendChild/insertBefore MOVE a node
// that is already in the document rather than recreating it, so a card that
// survives a keystroke keeps its loaded map tiles and its layout — the whole
// reason cards are pooled. Set membership rather than an array scan for the
// unmount pass: that one is otherwise quadratic, which is exactly the stall the
// search is supposed to avoid.
function paintVendorRow() {
  const wrap = $('vendor-carousel');
  const want = shownVendors.map((v) => vendorCards.get(String(v.vendorId))).filter(Boolean);
  const wanted = new Set(want);
  [...wrap.children].forEach((el) => { if (!wanted.has(el)) el.remove(); });
  want.forEach((el, k) => {
    // Live HTMLCollection: index k is re-read after each move, so this settles
    // in one pass with a move only where the order actually differs.
    if (wrap.children[k] !== el) wrap.insertBefore(el, wrap.children[k] ?? null);
  });
}

/* ---------- Home: rewards ready / closest reward / getting started ----------
   Three cards that only ever show one at a time, in this order of priority:

     1. Rewards ready: every spot where the balance already covers a reward,
        each with its own Redeem, which opens that spot's screen AND the
        named reward's redeem sheet on top of it (onHomeRewardTap).
     2. Closest reward: nothing is ready yet, so name the reward the student
        is nearest to, and where. Tapping it opens the spot only. With more
        than one spot in reach, its arrow pages on to the next nearest, one
        spot at a time, up to HOME_CLOSE_CAP (showNextClosest).
     3. Getting started: a student who has never been anywhere gets the
        steps instead (#home-start), since there is no balance to talk about.

   All of it is drawn from allVendors and costs no request of its own. It
   repaints with renderVendors() on a refetch, and through refreshHomeRewards()
   on a balance push or a community move, which change balances WITHOUT a
   renderVendors(). */

const HOME_READY_CAP = 3;   // more than this and the card outgrows the screen
const HOME_CLOSE_CAP = 5;   // spots the "Closest reward" arrow pages through

// One row per business, not per branch: pooled spots share one balance, so
// their identical rewards would otherwise be listed once for every counter.
// spotOf picks the spot out of each entry, for lists that wrap one.
function onePerPool(list, spotOf = (x) => x) {
  const seen = new Set();
  return list.filter((x) => {
    const v = spotOf(x);
    const key = v.poolId ? `p:${v.poolId}` : `v:${v.vendorId}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

const GIFT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="8" width="18" height="13" rx="2"/><path d="M12 8v13M3 12h18M12 8c-2-4-6-4-6-1s6 1 6 1 6 2 6-1-4-3-6 1"/></svg>`;
const NEXT_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9.5 5.5l6.5 6.5-6.5 6.5"/></svg>`;

// The "Closest reward" card's pages, in order, as vendor ids, and the one on
// show. Remembered by spot, not by position: a balance push can reorder the
// list, and the student should stay on the reward they were reading (the dots
// follow it). In memory only, like spotsFilter: a fresh open starts at the
// closest again.
let homeCloseIds = [];
let homeCloseShown = null;

function renderHomeReward() {
  const el = $('home-reward');
  if (!el) return;
  // Recent spots first: those are the counters the student is likeliest to be
  // standing at, which is where a Redeem is any use.
  const byRecency = allVendors.slice().sort((a, b) => Number(!!b.recent) - Number(!!a.recent));

  const ready = onePerPool(byRecency.filter((v) => spotRewardState(v)?.best));
  if (ready.length) {
    homeCloseShown = null;   // when the Closest reward card comes back, it starts at the closest
    // data-reward is the reward the row names, so Redeem can open that
    // reward's own sheet (onHomeRewardTap) instead of the spot's whole list.
    const rows = ready.slice(0, HOME_READY_CAP).map((v) => {
      const st = spotRewardState(v);
      return `<button class="hr-row" type="button" data-vendor="${escapeHtml(String(v.vendorId))}" data-reward="${escapeHtml(String(st.best.id))}">
        <span class="hr-mark" aria-hidden="true">${vendorMarkHtml(v)}</span>
        <span class="hr-text">
          <span class="hr-name">${escapeHtml(st.best.title)}</span>
          <span class="hr-sub">${escapeHtml(v.name)}</span>
        </span>
        <span class="hr-go">Redeem</span>
      </button>`;
    }).join('');
    const more = ready.length - HOME_READY_CAP;
    // Counts SPOTS, and says so: there is one row per spot (per pool), each
    // naming only the dearest reward its balance covers, so "6 rewards ready"
    // over two rows would be a number the card never shows.
    paintHomeReward(el, 'home-reward is-ready', `
      <h2 class="hr-title">${GIFT_SVG}${ready.length === 1 ? 'Reward ready' : `Rewards ready at ${ready.length} spots`}</h2>
      ${rows}
      ${more > 0 ? `<p class="hr-more">+${more} more on the Spots tab</p>` : ''}`);
    return;
  }

  // Nearest by points still to earn, one per business. Only spots with a
  // balance: "200 pts to a free drink" at a place they have never been is an
  // advert, not progress. sort() is stable, so a tie keeps allVendors' order
  // and the first page is the spot this card always named.
  const near = [];
  allVendors.forEach((v) => {
    const st = spotRewardState(v);
    if (st?.next && st.bal > 0) near.push({ v, r: st.next, gap: st.next.cost_in_points - st.bal });
  });
  near.sort((a, b) => a.gap - b.gap);
  const close = onePerPool(near, (x) => x.v).slice(0, HOME_CLOSE_CAP);
  homeCloseIds = close.map((x) => String(x.v.vendorId));
  if (close.length) {
    // The spot on show, or the closest when it has dropped out of the list
    // (its points were spent, or five others are nearer now).
    const at = Math.max(0, homeCloseIds.indexOf(homeCloseShown));
    homeCloseShown = homeCloseIds[at];
    const n = close.length;
    // Every page is in the markup, stacked in one grid cell, so the card is
    // always as tall as its tallest page and paging never moves the rest of
    // Home. Only .is-active is visible (styles.css → .hr-slides). Each page is
    // a whole button that opens its own spot, as the single card always did.
    const pages = close.map((x, k) => `<button class="hr-close${k === at ? ' is-active' : ''}" type="button" data-vendor="${escapeHtml(String(x.v.vendorId))}">
        <span class="hr-icon" aria-hidden="true">${GIFT_SVG}</span>
        <span class="hr-text">
          <span class="hr-kicker">${n > 1 ? `Closest rewards${homeCloseDots(n, k)}<span class="sr-only">, ${k + 1} of ${n}</span>` : 'Closest reward'}</span>
          <span class="hr-name">${x.gap} pts to ${escapeHtml(x.r.title)}</span>
          <span class="hr-sub">${escapeHtml(x.v.name)}</span>
        </span>
      </button>`).join('');
    // The arrow is a sibling of the pages, never inside one: a button cannot
    // hold a button.
    paintHomeReward(el, `home-reward is-close${n > 1 ? ' has-more' : ''}`, `
      <div class="hr-slides">${pages}</div>
      ${n > 1 ? `<button class="hr-next" type="button" aria-label="Next closest reward">${NEXT_SVG}</button>` : ''}`);
    return;
  }

  homeCloseShown = null;
  paintHomeReward(el, 'home-reward', '');
}

// The page dots, inline after the kicker so they cost the card no height: one
// per page, the current one drawn as a pill. Seen, not heard; the kicker says
// "2 of 5" to a screen reader instead.
function homeCloseDots(n, at) {
  let dots = '';
  for (let k = 0; k < n; k++) dots += `<i${k === at ? ' class="is-active"' : ''}></i>`;
  return `<span class="hr-dots" aria-hidden="true">${dots}</span>`;
}

// The arrow on the "Closest reward" card: the next nearest spot, in place.
// After the last it wraps to the closest, so it never dead-ends; there is no
// back arrow to undo with.
function showNextClosest() {
  if (homeCloseIds.length < 2) return;
  const el = $('home-reward');
  // The repaint replaces the arrow along with the rest of the card, which
  // would drop a keyboard user's focus to <body> on every press.
  const hadFocus = Boolean(document.activeElement?.classList?.contains('hr-next'));
  const i = homeCloseIds.indexOf(homeCloseShown);
  homeCloseShown = homeCloseIds[(i + 1) % homeCloseIds.length];
  renderHomeReward();
  // Slides the new reward in from the arrow's side. Only on a press: a
  // repaint from new balances writes markup without the class.
  el.querySelector('.hr-close.is-active')?.classList.add('is-arriving');
  if (hadFocus) el.querySelector('.hr-next')?.focus();
}

// Writes the card only when what it says actually changed. #home-reward is
// aria-live, and renderVendors() and every balance push re-run renderHomeReward,
// so rewriting identical markup would have a screen reader read the card out
// again on each one. Empty markup means nothing to show: hidden.
let homeRewardShown = null;
function paintHomeReward(el, cls, html) {
  const key = `${cls}\n${html}`;
  if (key === homeRewardShown) return;
  homeRewardShown = key;
  el.className = cls;
  el.innerHTML = html;
  el.hidden = !html;
}

// A balance moved WITHOUT a full renderVendors() (a socket push, a community
// move): patchVendorCard has already repainted each card's number and bars, so
// bring Home's reward card along, then re-fit the bars, since repainting them
// un-hides every row and the reward card can change the cards' height.
function refreshHomeRewards() {
  renderHomeReward();
  fitCardRewards();
}

// The first-visit checklist. Only for a student the server says has never
// been anywhere: visitedAllTime false means an older server that cannot say,
// and guessing "new" there would greet regulars with a tutorial.
//
// The same test drives the Earn button's pulse (.is-hint): the button moved off
// Home into the bottom bar, so until a student has earned somewhere, the bar
// points at it and the checklist step below opens it. Both stop together, at
// the first visit (a purchase, a receipt claim or a scanned visit).
function renderHomeStart() {
  const el = $('home-start');
  if (!el) return;
  const isNew = visitedAllTime && allVendors.length > 0 && !allVendors.some((v) => v.visited);
  $('show-code-btn').classList.toggle('is-hint', isNew);
  if (!isNew) { el.hidden = true; return; }

  const s = studentEmail;
  const steps = [];
  // The email step only where linking is actually on offer for this student.
  if (s && (s.eligible || s.linked)) {
    steps.push({
      done: Boolean(s.linked),
      title: 'Add your student email',
      sub: s.bonus?.points ? `Unlocks ${s.bonus.points} community points` : 'Brings your spots together',
    });
  }
  // The one step a tap can do for them: it opens the code, the same sheet as
  // the Earn button its sub-line points at.
  steps.push({ done: false, title: 'Show your code at the counter', sub: 'Tap Earn below. Points land right away', action: 'code' });
  steps.push({ done: false, title: 'Trade points for free food', sub: 'Each spot sets its own rewards' });

  // The lead counts the steps actually listed: the email step is only there
  // where linking is on offer, so "Three steps" over a two-item list was wrong
  // for every student who signed in with their student address.
  $('home-start-lead').textContent = `${steps.length === 2 ? 'Two' : 'Three'} steps, takes a minute.`;
  $('home-start-list').innerHTML = steps.map((st, i) => {
    const inner = `
      <span class="hs-num" aria-hidden="true">${st.done ? '✓' : i + 1}</span>
      <span class="hs-text">
        <span class="hs-title">${escapeHtml(st.title)}${st.done ? '<span class="sr-only"> (done)</span>' : ''}</span>
        <span class="hs-sub">${escapeHtml(st.sub)}</span>
      </span>`;
    // An actionable step is a button filling the row, so the whole line is
    // the tap target; the rest stay plain list items.
    return st.action
      ? `<li><button class="hs-step hs-step-btn" type="button" data-hs-action="${st.action}"
            aria-haspopup="dialog" aria-controls="earn-modal">${inner}
          <span class="hs-go" aria-hidden="true">›</span></button></li>`
      : `<li class="hs-step${st.done ? ' is-done' : ''}">${inner}</li>`;
  }).join('');
  el.hidden = false;
}

// The green "add your student email" nudge at the top of Home. Same rule as
// the Account button it shortcuts to: only when the student can link one and
// has not, and not once this account has closed it with the ✕. The bonus is
// only named when the server says THIS student would be paid it (bonus is
// null otherwise, see studentEmailState), and it is named as community points,
// the same words the sheet and the checklist use.
function renderHomeEmailNudge() {
  const wrap = $('home-email-nudge-wrap');
  if (!wrap) return;
  // Mid-fold after its ✕ (collapseAway): a balance push repaints Home, and
  // writing `hidden` now would cut the fade off. The fold's own callback
  // calls back in here once it is done.
  if (wrap.dataset.collapsing) return;
  const s = studentEmail;
  const show = Boolean(s?.eligible && !s.linked) && !emailNudgeDismissed();
  wrap.hidden = !show;
  if (show) {
    $('home-email-nudge-sub').textContent = s.bonus?.points
      ? `Get ${s.bonus.points} community points to start`
      : 'Bring your spots and points together';
  }
}

// The nudge's ✕. Not everyone here has a Penn State address (staff, people
// from town), and a big green card they can never act on is just in the way.
// Remembered per ACCOUNT, unlike the device-wide deal/nearby opt-in flags: the
// reason to close it is "this account has no student email", and the app
// expects more than one account on a phone (sign-in always offers the account
// chooser), so a friend signing in here must still be offered it. The Account
// row stays as the way in for anyone who changes their mind.
const EMAIL_NUDGE_DISMISS_PREFIX = 'wr-email-nudge-dismissed:';
// renderHomeExtras() runs on every balance push and refetch, so when storage
// is blocked (it THROWS then, see THEME_KEY) the card would pop straight back.
// This remembers the close for the rest of the session in that case.
let emailNudgeClosedFor = null;

function emailNudgeDismissed() {
  if (!currentUserId) return false;
  if (emailNudgeClosedFor === currentUserId) return true;
  try { return localStorage.getItem(EMAIL_NUDGE_DISMISS_PREFIX + currentUserId) === '1'; } catch { return false; }
}

function dismissEmailNudge() {
  if (!currentUserId) return;
  emailNudgeClosedFor = currentUserId;
  try { localStorage.setItem(EMAIL_NUDGE_DISMISS_PREFIX + currentUserId, '1'); } catch { /* site data blocked: this session only */ }
  // Saved first, animated second: closing the app mid-fade still counts.
  collapseAway($('home-email-nudge-wrap'), () => {
    renderHomeEmailNudge();   // settles it: hidden for good
    fitCardRewards();         // the stack is shorter, so the spot cards are taller
  });
}

function renderHomeExtras() {
  renderHomeReward();
  renderHomeStart();
  renderHomeEmailNudge();
}

function onHomeRewardTap(e) {
  if (e.target.closest('.hr-next')) { showNextClosest(); return; }
  const hit = e.target.closest('[data-vendor]');
  if (!hit) return;
  openVendor(hit.dataset.vendor);
  // A ready row's "Redeem" promises THAT reward, so open its sheet on top of
  // the spot screen rather than leaving the student to find it in the list.
  // openVendor() renders the item cards synchronously, so the card is already
  // there, and going through onItemTap keeps one code path (affordability,
  // sheet state, the funnel event) for both ways in. The "Closest reward" row
  // carries no data-reward and stops at the spot screen, as does a reward that
  // has gone since the card was drawn.
  const rid = hit.dataset.reward;
  if (!rid || !vendor || String(vendor.vendorId) !== hit.dataset.vendor) return;
  const card = [...$('items').querySelectorAll('.item-card.live')].find((c) => c.dataset.id === rid);
  if (card) onItemTap({ target: card });
}

/* ============================================================
 * The Spots tab — every vendor, alphabetical, searchable.
 *
 * Home's carousel answers "where have I been lately"; this answers "where can
 * I go". It renders from the SAME allVendors array the carousel uses, so it
 * costs no extra request — every field it needs (balance, logo, favorite) is
 * already in the /api/me/balances payload the app fetched on load.
 * ============================================================ */

let spotsQuery = '';
// 'all' | 'recent' | 'top' — the pill beside the strapline. In memory only:
// it is a way of looking at the list, not a setting, and a student who comes
// back tomorrow should get the whole directory rather than yesterday's lens.
let spotsFilter = 'all';
// Cuisine tags and price tiers the student has ticked in the filter sheet
// (migration-042). Sets, because both are membership tests run once per vendor
// per render and the answer is "is this one of them".
//
// They are a SEPARATE axis from spotsFilter above, not more values of it: a
// student can ask for saved AND coffee AND cheap, and each narrows the last.
// In memory only, for the same reason spotsFilter is — see above.
const spotsCuisine = new Set();
const spotsPrice = new Set();
// Rows are pooled by vendor id, exactly like the carousel's cards: a keystroke
// re-orders the list rather than rebuilding it, so a row keeps its loaded logo
// and its heart doesn't flicker mid-save.
const spotRows = new Map();
// Vendor ids with a favorite request in flight. The heart is painted
// optimistically, and this is what stops a second tap racing the first.
const favoritePending = new Set();

/** Alphabetical by name, case- and accent-insensitively. */
function spotsOrder(a, b) {
  return searchFold(a.name).localeCompare(searchFold(b.name), undefined, { numeric: true });
}

/** Newest first. Ties keep the server's order, which is already created_at DESC. */
function newestFirst(a, b) {
  return new Date(b.createdAt ?? 0).getTime() - new Date(a.createdAt ?? 0).getTime();
}

/** Spots that joined inside the server's new-vendor window, newest first. */
function newVendors() {
  return allVendors.filter((v) => v.isNew).sort(newestFirst);
}

/** How many spots the Recommended row shows. A hard cap, never a target. */
const RECOMMENDED_TARGET = 5;

/**
 * How many of those five a newly-joined spot may take. Two, so the row is
 * always MOSTLY places other students actually go: a recommendation nobody has
 * been to yet is a punt, and a row of five punts is not a recommendation, it is
 * a directory with a nicer heading.
 */
const RECOMMENDED_NEW_SLOTS = 2;

/**
 * Which cards the newcomers take when they win one. Second and fourth, so the
 * row still OPENS on a proven spot — the first card is the one every student
 * sees and most never swipe past — while the new place sits where a thumb
 * lands rather than at the end of a carousel nobody reaches.
 */
const RECOMMENDED_NEW_CARDS = [1, 3];

/**
 * The freshness ramp. A spot's odds of being trickled into the row HALVE every
 * NEW_SPOT_HALF_LIFE_DAYS and hit zero at NEW_SPOT_MAX_AGE_DAYS: opened today
 * it is certain, at a fortnight it is a coin flip, at a month one in four, and
 * past two months it is simply not new any more and has to earn its place on
 * visits like everywhere else.
 *
 * Deliberately a much longer ramp than the server's NEW_VENDOR_WINDOW_DAYS (7),
 * which drives the NEW strip on the Spots tab. That badge is a binary claim
 * about a spot and has to expire quickly to stay honest; this is a probability,
 * and a spot that opened three weeks ago is still worth putting in front of
 * someone who has not tried it.
 */
const NEW_SPOT_HALF_LIFE_DAYS = 14;
const NEW_SPOT_MAX_AGE_DAYS = 60;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * When the trickle re-draws. 4am LOCAL, and both halves of that matter.
 *
 * LOCAL, not UTC. `Date.now() / DAY_MS` buckets by the UTC day, whose boundary
 * on this campus is 8pm Eastern — the middle of dinner, and one of the busiest
 * moments the app has. A student sitting on Home when that ticked over would
 * watch two recommendation cards swap under their thumb.
 *
 * 4am rather than midnight, because midnight local is still a time students are
 * awake and holding their phones. Nothing here needs to happen at a particular
 * hour; it only needs to happen when nobody is looking.
 */
const DAY_ROLLOVER_HOUR = 4;

/**
 * Which local day a moment belongs to, as an integer.
 *
 * getTimezoneOffset() is read off the moment itself rather than off "now", so a
 * spot created either side of a daylight-saving change is bucketed by the offset
 * that was actually in force then. NaN in (an unparseable createdAt) gives NaN
 * out, which is what lets newcomerChance reject it below.
 */
function dayIndex(ms) {
  return Math.floor((ms - new Date(ms).getTimezoneOffset() * 60_000) / DAY_MS - DAY_ROLLOVER_HOUR / 24);
}

/**
 * This spot's odds of being trickled into the Recommended row, in [0, 1].
 *
 * Age is counted in whole days off dayIndex — the SAME clock the roll below
 * uses — and that is load-bearing rather than tidiness. A continuously-decaying
 * chance compared against a roll that only moves once a day would let a spot
 * sitting near the threshold flip from in to out mid-session, the carousel
 * silently losing a card between one socket push and the next. Sharing one day
 * boundary means the row can change at exactly one instant per day, 4am, and is
 * otherwise frozen for as long as the student has the app open.
 */
function newcomerChance(v) {
  const age = dayIndex(Date.now()) - dayIndex(new Date(v.createdAt ?? 0).getTime());
  if (!Number.isFinite(age)) return 0;          // no createdAt: not evidence of being new
  if (age > NEW_SPOT_MAX_AGE_DAYS) return 0;
  // Clamped, not rejected: a phone clock a few minutes behind the server turns
  // a spot that opened this morning into age -1, and dropping the very newest
  // spot is the exact opposite of what this is for.
  return Math.pow(0.5, Math.max(0, age) / NEW_SPOT_HALF_LIFE_DAYS);
}

/**
 * A stable number in [0, 1) for one spot, one student, one day.
 *
 * NOT Math.random(). recommendedList() runs on every repaint — including every
 * socket-driven balance push — so a live dice would reshuffle the row while the
 * student was looking at it, and tapping a card would open whatever had slid
 * into its place. Hashing (student, spot, day) instead makes the roll a pure
 * function of things that do not change during a session.
 *
 * All three parts matter. The STUDENT keeps the whole campus from being shown
 * the same newcomer on the same morning — the trickle is meant to spread a new
 * spot across the student body, not to spike it. The SPOT gives each newcomer
 * its own independent roll. The DAY is what makes it a trickle at all: the draw
 * is redone every night, so a spot that missed today gets another go tomorrow,
 * and a student who ignored one is not shown it forever.
 */
function spotRoll(v) {
  return hash01(`${currentUserId ?? ''}:${v.vendorId}:${dayIndex(Date.now())}`);
}

/** FNV-1a, folded into [0, 1). Fast, no dependencies, stable across engines. */
function hash01(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  // >>> 0 first: Math.imul returns a SIGNED int32, and a negative modulo would
  // hand back a negative "probability" that every chance test then passes.
  return ((h >>> 0) % 1e6) / 1e6;
}

/**
 * The most-visited spots, in the server's ranking. What the Spots tab's "Top"
 * filter shows — an objective answer to "what is popular here", identical for
 * every student, and deliberately NOT the same list as recommendedList().
 *
 * The two used to be one function, on the reasoning that the two surfaces must
 * never disagree about what is being recommended. They no longer answer the
 * same question, so there is nothing left to disagree about: "Top" is a fact
 * about the town, Recommended is advice to one student, and a student's own
 * local belongs in the first and not the second.
 *
 * Three rules, in order:
 *
 *   1. A SMALL CATALOGUE IS ITS OWN RECOMMENDATION. At five spots or fewer,
 *      ranking them is theatre — the student can see the whole town either way,
 *      and a "top 3 of 4" reads as though something is being withheld. So the
 *      whole list is returned, alphabetically.
 *   2. Otherwise the server's visit ranking leads, best first.
 *   3. If that ranking is short of the target — a young deployment where few
 *      spots have visits yet — the remainder is filled from the newest spots.
 *      They go at the BOTTOM, after everything that earned its place by being
 *      visited, so topping up never displaces a genuinely popular spot.
 *
 * The slice is new and it matters: since the Recommended row started filtering
 * out spots the student has been to, the server sends a POOL of 25 ranked ids
 * rather than exactly five (src/lib/cache.js → RECOMMENDED_LIMIT). Without the
 * cap this filter would quietly grow from a five-row shortlist into most of the
 * directory.
 */
function topSpotsList() {
  if (allVendors.length <= RECOMMENDED_TARGET) {
    return allVendors.slice().sort(spotsOrder);
  }

  const ranked = allVendors
    .filter((v) => v.recommendedRank != null)
    .sort((a, b) => a.recommendedRank - b.recommendedRank);

  if (ranked.length >= RECOMMENDED_TARGET) return ranked.slice(0, RECOMMENDED_TARGET);

  // Top up with new spots the ranking didn't already include.
  const taken = new Set(ranked.map((v) => String(v.vendorId)));
  const filler = newVendors().filter((v) => !taken.has(String(v.vendorId)));
  return ranked.concat(filler.slice(0, RECOMMENDED_TARGET - ranked.length));
}

/**
 * The Recommended row: at most five spots, none of them anywhere this student
 * has already been, with the newest places trickled in.
 *
 * WHY NOT JUST THE TOP FIVE. "Recommended" is an answer to "where should I go
 * next", and the five spots a regular already visits most are not an answer to
 * that — they are that student's own habits handed back to them under a heading
 * that promises something new. So everywhere they have ever bought, redeemed or
 * scanned a visit (the server's `visited` flag, migration-048) is out of the
 * running before anything is picked.
 *
 * The rules, in order:
 *
 *   1. BEEN EVERYWHERE? A row of nothing is worse than a re-run of the
 *      classics, so a student who has visited the entire catalogue falls back
 *      to the plain ranking. This is also the graceful path on a deployment
 *      where migration-048 has not been applied: `visited` is then absent on
 *      every spot, nothing is excluded, and the row behaves as it did before
 *      plus the trickle.
 *   2. THE BACKBONE is the visit ranking over what is left, best first, then
 *      whatever else they have not tried, newest first. Five of those is
 *      already a good row.
 *   3. THE TRICKLE. Every unvisited spot that did NOT make the backbone rolls
 *      for one of two reserved cards, with odds that decay by age
 *      (newcomerChance). A place that opened this week is close to certain; one
 *      from last month is a long shot. Winners are taken newest-first, so when
 *      more spots win than there are cards the fresher one gets it.
 *
 * Rule 3 is why the row is labelled "Recommended" rather than "Most visited":
 * a brand-new spot has no visits by definition, so it is there on the strength
 * of being new, and the heading has to be able to carry both.
 *
 * The five is a HARD CAP, and the row is allowed to be shorter. If a student
 * has only two spots left they have not tried, then two is the honest answer —
 * padding it out with places they already go would undo the whole point.
 */
function recommendedList() {
  const key = (v) => String(v.vendorId);
  const unvisited = allVendors.filter((v) => !v.visited);
  // Rule 1. Nowhere left to send them — show the ranking rather than nothing.
  if (!unvisited.length) return topSpotsList();

  // Rule 2.
  const ranked = unvisited
    .filter((v) => v.recommendedRank != null)
    .sort((a, b) => a.recommendedRank - b.recommendedRank);
  const unranked = unvisited.filter((v) => v.recommendedRank == null).sort(newestFirst);
  const backbone = ranked.concat(unranked).slice(0, RECOMMENDED_TARGET);

  // Rule 3. Only spots that would MISS the row otherwise roll for a card — a
  // newcomer already sitting in the backbone would just be spending a reserved
  // card on itself and pushing a second one out for nothing.
  const seated = new Set(backbone.map(key));
  const winners = [];
  for (const v of unvisited.filter((s) => !seated.has(key(s))).sort(newestFirst)) {
    if (winners.length >= RECOMMENDED_NEW_SLOTS) break;
    const chance = newcomerChance(v);
    if (chance > 0 && spotRoll(v) < chance) winners.push(v);
  }
  if (!winners.length) return backbone;

  // Seat the winners on their reserved cards, then fill around them from the
  // backbone in order — so what gets displaced is always its weakest tail.
  const row = new Array(RECOMMENDED_TARGET).fill(null);
  winners.forEach((v, i) => { row[RECOMMENDED_NEW_CARDS[i]] = v; });
  const rest = backbone.slice();
  for (let i = 0; i < row.length; i++) if (!row[i]) row[i] = rest.shift() ?? null;
  // filter(Boolean) closes the gaps a short backbone leaves behind, which is
  // why the winners' card numbers are a preference and not a guarantee.
  return row.filter(Boolean);
}

/**
 * The list the current filter describes, before any search is applied.
 *
 *   all       — every spot, alphabetical. The directory.
 *   favorites — the spots this student saved with the heart, alphabetical.
 *   recent    — spots with activity in the last 30 days (the server's
 *               `spotsRecent` flag), alphabetical. Wider than the Home
 *               carousel's 7-day `recent` on purpose; see
 *               SPOTS_RECENT_WINDOW_DAYS in src/routes/student.js.
 *   top       — the most-visited spots, in the server's ranking, capped at
 *               five. NOT the Home carousel's Recommended row: this one is the
 *               same for everybody and includes the student's own regular
 *               haunts, which is what "Top" means.
 *
 * Each returns a NEW array; nothing here may sort allVendors in place, or the
 * carousel's own ordering would change underneath it.
 */
function spotsFilterList() {
  return applySpotsTags(baseSpotsList());
}

function baseSpotsList() {
  if (spotsFilter === 'favorites') {
    return allVendors.filter((v) => v.favorite).sort(spotsOrder);
  }
  if (spotsFilter === 'recent') {
    return allVendors.filter((v) => v.spotsRecent).sort(spotsOrder);
  }
  if (spotsFilter === 'top') return topSpotsList();
  return allVendors.slice().sort(spotsOrder);
}

/**
 * Narrow a list by the ticked cuisine tags and price tiers (migration-042).
 *
 * The two axes are ANDed with each other and ORed within themselves, which is
 * what a chip row means to the person tapping it: ticking Coffee and Pizza asks
 * for either, ticking Coffee and $ asks for both. Nothing ticked in an axis
 * means that axis is not asking anything, NOT that it matches nothing.
 *
 * An UNTAGGED spot fails a filter it can't answer. `{}` never contains coffee
 * and a null price is not $$, so a vendor who hasn't said drops out of a
 * narrowed view rather than being shown on the chance they might qualify — the
 * filter has to mean what it says, and spotsEmptyText explains the case where
 * that empties the list. Untagged spots are untouched with nothing ticked,
 * which is the default and the overwhelmingly common view.
 *
 * Order is preserved: this filters, it never re-sorts.
 */
function applySpotsTags(list) {
  if (!spotsCuisine.size && !spotsPrice.size) return list;
  return list.filter((v) => {
    if (spotsCuisine.size && !(v.cuisine ?? []).some((c) => spotsCuisine.has(c))) return false;
    if (spotsPrice.size && !spotsPrice.has(Number(v.priceLevel))) return false;
    return true;
  });
}

/** How many separate things the student has narrowed by. Drives the pill. */
function activeFilterCount() {
  return (spotsFilter === 'all' ? 0 : 1) + spotsCuisine.size + spotsPrice.size;
}

/* ---------- naming a tag ----------
   Prettifying the slug ("bubble-tea" → "Bubble tea") is right for every tag in
   src/lib/cuisines.js except the acronyms, so only those are listed here. A tag
   added there and not here still renders sensibly — the drift this can produce
   is cosmetic, never functional, which is the whole reason the chips are built
   from the data rather than from a copy of the vocabulary shipped in this file. */
const CUISINE_EXCEPTIONS = { bbq: 'BBQ' };

function cuisineLabel(slug) {
  return CUISINE_EXCEPTIONS[slug]
    ?? String(slug).replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase());
}

const priceLabel = (n) => '$'.repeat(Number(n) || 0);

/** Every narrowing currently on, in the order the sheet lists them. */
function activeFilterNames() {
  const showing = { favorites: 'Saved', recent: 'Recent', top: 'Top' }[spotsFilter];
  return [
    ...(showing ? [showing] : []),
    ...[...spotsCuisine].map(cuisineLabel),
    ...[...spotsPrice].map(priceLabel),
  ];
}

/** Just the tag axes, phrased for a sentence: "coffee or pizza", "$ or $$". */
function filterTagSummary() {
  const parts = [
    ...[...spotsCuisine].map((c) => cuisineLabel(c).toLowerCase()),
    ...[...spotsPrice].map(priceLabel),
  ];
  if (parts.length <= 1) return parts[0] ?? '';
  return `${parts.slice(0, -1).join(', ')} or ${parts[parts.length - 1]}`;
}

/** What to say when the current filter (plus any query) matches nothing. */
function spotsEmptyText(query) {
  // The tag axes are checked FIRST and answer for the whole empty state. When
  // they are on they are overwhelmingly the reason the list is empty, and every
  // message below would actively mislead: "No saved spots yet, tap the heart to
  // save one" is wrong advice for a student who has saved six spots, none of
  // which happen to sell coffee.
  if (spotsCuisine.size || spotsPrice.size) {
    const what = filterTagSummary();
    if (query) return `Nothing matching “${query}” in ${what}.`;
    // Names the exclusion rule, because a spot the student KNOWS is in the app
    // going missing under a price filter otherwise reads as a bug rather than
    // as the filter doing its job.
    return `Nothing here for ${what} yet. Spots that haven't said what they sell are hidden while a filter is on.`;
  }

  if (query) {
    if (spotsFilter === 'favorites') return `None of your saved spots match “${query}”.`;
    if (spotsFilter === 'recent') return `No recent spots match “${query}”.`;
    if (spotsFilter === 'top') return `No top spots match “${query}”.`;
    return `No spots match “${query}”.`;
  }
  // Says what to DO, not just what is missing: an empty Favorites list is the
  // one empty state here a student can fix in one tap, so it should say how.
  if (spotsFilter === 'favorites') return 'No saved spots yet. Tap the heart on a spot to save it.';
  if (spotsFilter === 'recent') return "You haven't been anywhere in the last 30 days.";
  if (spotsFilter === 'top') return 'No visits recorded yet, so there is nothing to rank.';
  return 'No spots yet, check back soon!';
}

function buildSpotRow(v) {
  // A <div role="button"> rather than a <button>: the heart is itself a button
  // and nesting one inside another is invalid HTML, which browsers "fix" by
  // un-nesting them — the heart would end up as a sibling and the row's layout
  // would break. Both elements carry their own handler; the heart's stops
  // propagation so tapping it never also opens the spot.
  const row = document.createElement('div');
  row.className = 'spot-row';
  row.setAttribute('role', 'button');
  row.setAttribute('tabindex', '0');
  row.dataset.id = v.vendorId;

  const mark = v.hasLogo
    ? `<span class="spot-logo" style="background-image:url('/api/vendor-logo/${encodeURIComponent(v.vendorId)}')"></span>`
    : `<span class="spot-mono">${escapeHtml(vendorMonogram(v.name))}</span>`;

  // Same chip as the carousel card's, and it must join spotRowSig() below for
  // the same reason. It is a fifth grid child spanning the full width, so it
  // sits UNDER the whole row rather than squeezing the name column.
  const poolChip = poolChipText(v);
  // "★ 4.6 (12)" on the small line under the name (migration-066). It shared
  // the line with the earn rate until migration-068 made that the same at
  // every spot. In spotRowSig() too: a new review must rebuild the row, since
  // only the balance and the heart are ever patched in place.
  const sub = ratingChipText(v.rating);

  row.innerHTML = `
    <span class="spot-mark" aria-hidden="true">${mark}</span>
    <span class="spot-name"><span class="spot-title">${escapeHtml(v.name)}</span>${sub ? `<small class="spot-sub">${escapeHtml(sub)}</small>` : ''}</span>
    <span class="spot-points"><span class="spot-num">${v.balance ?? 0}</span><small>pts</small></span>
    <button class="spot-heart" type="button" aria-pressed="false">
      <svg viewBox="0 0 24 24" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
        <path d="M12 20.4S3.6 15 3.6 9.1a4.6 4.6 0 0 1 8.4-2.6 4.6 4.6 0 0 1 8.4 2.6c0 5.9-8.4 11.3-8.4 11.3z" />
      </svg>
    </button>
    ${poolChip ? `<span class="spot-pool">${escapeHtml(poolChip)}</span>` : ''}`;

  paintSpotHeart(row, Boolean(v.favorite), v.name);
  return row;
}

/** The heart's two states, in one place so the class and the label can't drift. */
function paintSpotHeart(row, on, name) {
  const heart = row.querySelector('.spot-heart');
  if (!heart) return;
  heart.classList.toggle('is-on', on);
  heart.setAttribute('aria-pressed', on ? 'true' : 'false');
  // The accessible name has to carry the ACTION, not just the icon: "heart"
  // tells a screen-reader user nothing about what tapping it will do.
  heart.setAttribute('aria-label', `${on ? 'Remove' : 'Save'} ${name}${on ? ' from' : ' to'} your spots`);
}

// Everything on a row except the balance and the heart is fixed for the life of
// the vendor, so this decides reuse vs rebuild — same contract as
// vendorCardSig(). `favorite` is deliberately NOT in it: the heart is patched
// in place, and rebuilding on a toggle would throw the logo away mid-tap.
// The pool chip is in it for the reason spelled out over vendorCardSig(): the
// balance is patched in place and never rebuilds the row, so a chip left out of
// here would never appear on a row that already exists.
function spotRowSig(v) {
  return JSON.stringify([v.name, !!v.hasLogo, v.pointsPerDollar ?? null, poolChipText(v), ratingChipText(v.rating)]);
}

/**
 * Mount exactly `vendors`' rows into `container`, in order, and return them.
 *
 * insertBefore MOVES a node that is already in the document rather than
 * recreating it, which is the whole reason rows are pooled: a row that survives
 * a keystroke — or moves between the NEW strip and the main list — keeps its
 * loaded logo and its heart state. Set membership for the unmount pass, since
 * an array scan there is quadratic.
 */
function mountRows(container, vendors) {
  const want = vendors.map((v) => spotRows.get(String(v.vendorId))).filter(Boolean);
  const wanted = new Set(want);
  [...container.children].forEach((el) => { if (!wanted.has(el)) el.remove(); });
  want.forEach((el, k) => {
    // Live HTMLCollection: index k is re-read after each move, so this settles
    // in one pass with a move only where the order actually differs.
    if (container.children[k] !== el) container.insertBefore(el, container.children[k] ?? null);
  });
  return want;
}

/**
 * Exactly the spots the tab is showing right now — filter, then search.
 *
 * That order is deliberate: the filter is an explicit choice the student can
 * see in the pill, so a search running outside it would quietly return spots
 * they had just asked to exclude. When nothing matches, spotsEmptyText names
 * the filter so the empty state reads as "not in Recent" rather than "does not
 * exist".
 *
 * Shared by the three places that must agree on this set — the list itself, the
 * sheet's "Show N spots" footer, and the random pick. They were three copies of
 * these eight lines, which is three chances for the number in the footer, the
 * rows behind it, and the spot the dice lands on to disagree.
 *
 * Includes the vendors renderSpots() lifts into the NEW strip: those are still
 * on screen, just in a different container, and a random pick that could not
 * land on them would be lying about its pool.
 */
function shownSpots() {
  const base = spotsFilterList();
  if (!spotsQuery.trim()) return base;
  // filterVendors() returns RELEVANCE order over the whole catalogue, which is
  // what a query wants; intersecting preserves that ranking while honouring the
  // pill. A Set because this is otherwise quadratic on every keystroke.
  const allowed = new Set(base.map((v) => String(v.vendorId)));
  return filterVendors(spotsQuery).filter((v) => allowed.has(String(v.vendorId)));
}

function renderSpots() {
  const list = $('spots-list');
  const skel = $('spots-skel');
  const empty = $('spots-empty');

  // Bring the pool in line with allVendors — build what's new, patch what
  // moved, drop what's gone.
  const live = new Set();
  allVendors.forEach((v) => {
    const id = String(v.vendorId);
    live.add(id);
    const sig = spotRowSig(v);
    const existing = spotRows.get(id);
    if (!existing || existing.dataset.sig !== sig) {
      const next = buildSpotRow(v);
      next.dataset.sig = sig;
      existing?.remove();
      spotRows.set(id, next);
      return;
    }
    const num = existing.querySelector('.spot-num');
    const points = String(v.balance ?? 0);
    if (num && num.textContent !== points) num.textContent = points;
    // Don't stomp a heart the student just tapped — the optimistic paint is
    // ahead of the payload until the save lands.
    if (!favoritePending.has(id)) paintSpotHeart(existing, Boolean(v.favorite), v.name);
  });
  spotRows.forEach((row, id) => {
    if (!live.has(id)) { row.remove(); spotRows.delete(id); }
  });

  const q = spotsQuery.trim();
  const shown = shownSpots();

  // The NEW strip only exists on the unfiltered, unsearched view — once the
  // student has narrowed things deliberately, a strip of unrelated spots is
  // noise. When it is not showing, new spots are NOT lifted out; they stay in
  // the main list wherever their name sorts.
  const strip = $('spots-new');
  const stripList = $('spots-new-list');
  // activeFilterCount() rather than `spotsFilter === 'all'`: a cuisine or price
  // chip narrows the view just as deliberately as the list picker does, and a
  // strip of unrelated new spots is exactly as much noise in that view.
  const newOnes = (!q && !activeFilterCount()) ? newVendors() : [];
  const lifted = new Set(newOnes.map((v) => String(v.vendorId)));

  // Mount into the strip first, so a row moving between the two containers has
  // left the list before the list is measured. One pool serves both: a row can
  // only be in one place at a time, and lifting it out of `shown` below is what
  // guarantees no vendor is asked to render twice.
  mountRows(stripList, newOnes);
  strip.hidden = newOnes.length === 0;

  const rest = shown.filter((v) => !lifted.has(String(v.vendorId)));
  const want = mountRows(list, rest);

  const loaded = allVendors.length > 0;
  skel.hidden = loaded;
  list.hidden = !loaded || want.length === 0;
  // The empty state speaks for the WHOLE tab, so a directory whose only spots
  // are new ones (all of them lifted into the strip) is not empty.
  const total = want.length + newOnes.length;
  empty.hidden = total > 0 || !loaded;
  if (!total && loaded) empty.textContent = spotsEmptyText(q);

  // Announced for a query OR a filter change — both are actions the student
  // took whose only visible result is the list changing under them, and a screen
  // reader gets no cue from that on its own. Silent otherwise: an idle live
  // region that re-announced on every socket push would talk over everything.
  $('spots-search-status').textContent = (q || activeFilterCount())
    ? `${total} ${total === 1 ? 'spot' : 'spots'} found`
    : '';
  $('spots-search-clear').hidden = !q;
  // shown.length, not want.length: the NEW strip's rows are on screen too, and
  // they are in the pool the dice draws from.
  syncRandomBtn(shown.length);

  // Last: the pill names the active filter, which is downstream of the state
  // this render just applied.
  syncFilterPill();
  // The sheet only when it is actually up. Its chips are rebuilt from scratch
  // on open, so a closed sheet has nothing worth keeping current — and this
  // runs on every socket push, where walking the modal's inputs to set state
  // nobody can see is pure waste.
  if (!$('spots-filter-modal').hidden) syncFilterSheet();
}

/* ---------- "Pick a random spot" ----------
   Draws from shownSpots(), so the pick is always one of the spots on screen —
   narrow to $ coffee places and the dice can only land on a $ coffee place.
   That is the whole feature: the filter sheet answers "which of these", this
   answers "I don't care, choose".

   THE WAIT IS DELIBERATE AND IT IS NOT HIDING ANY WORK. The catalogue is
   already in memory and Math.random() returns before the tap's own ripple
   finishes, so a button that navigated on the click would read as a mis-tap —
   the spot screen would simply appear, with nothing connecting it to the thing
   that was pressed. The roll spends that second flashing candidate NAMES, which
   also happens to be the only honest evidence the pick respected the filter:
   every name that goes past is one the student could have got.

   THE RESULT IS A SHEET, NOT A NAVIGATION. A draw is a suggestion, and landing
   the student on the spot's own screen makes declining it a back-tap — the same
   gesture as undoing a mistake. openPickSheet() offers it over a dimmed list
   instead, with "Check it out" as the only forward move.

   `picking` spans BOTH the roll and the sheet it opens, because the button has
   to hold the name it landed on for that whole stretch and must not take a
   second tap until the first result has been decided about. Closing the sheet
   is what releases it — which makes closing the only route back to a fresh
   draw, and is why nothing here needs a "pick again" button.

   Cancelled from resetSpots() on sign-out, or the timer would fire into the
   next student's session and open a spot from the previous one's list. */

const ROLL_STEPS = 11;        // names flashed before it lands
const ROLL_FAST = 55;         // ms between the first few…
const ROLL_SLOW = 190;        // …and the last, so it visibly comes to rest
const ROLL_HOLD = 340;        // the name sits on the button before the sheet arrives

let rollTimer = null;
let picking = false;
let pickedVendor = null;      // what the sheet is currently offering
let randomIdleLabel = '';     // read off the markup at wire time so the two can't drift

/**
 * Show or hide the button. Called from renderSpots with what it just mounted.
 *
 * Hidden below two spots for the same reason the carousel hides its dots at
 * one: there is no choice to make, and a control that can only return the row
 * directly beneath it is worse than no control. That also covers the skeleton —
 * an unloaded catalogue is zero spots — so there is no separate loading branch.
 *
 * Never touches the button while a pick is live. renderSpots() runs on every
 * socket push, and a balance landing mid-roll — or while the sheet is up —
 * would otherwise wipe the name the student is looking at.
 */
function syncRandomBtn(count) {
  if (picking) return;
  const btn = $('spots-random');
  if (btn) btn.hidden = count < 2;
}

/** Back to idle: a fresh draw is one tap away again. Safe to call when idle. */
function stopRoll() {
  clearTimeout(rollTimer);
  rollTimer = null;
  picking = false;
  pickedVendor = null;
  const btn = $('spots-random');
  if (!btn) return;
  btn.classList.remove('is-rolling', 'is-landed');
  btn.removeAttribute('aria-busy');
  btn.disabled = false;
  $('spots-random-label').textContent = randomIdleLabel;
  // The pool can have moved while the sheet was up — on a socket push the sync
  // above deliberately ignored — so re-decide visibility now that it may act.
  syncRandomBtn(shownSpots().length);
}

function pickRandomSpot() {
  if (picking) return;
  const pool = shownSpots();
  if (pool.length < 2) return;

  const winner = pool[Math.floor(Math.random() * pool.length)];
  const btn = $('spots-random');
  const label = $('spots-random-label');
  picking = true;
  btn.disabled = true;
  btn.setAttribute('aria-busy', 'true');
  btn.classList.add('is-rolling');

  const land = () => {
    label.textContent = winner.name;
    btn.classList.remove('is-rolling');
    btn.classList.add('is-landed');
    btn.removeAttribute('aria-busy');
    // The name holds on the button for a beat before the sheet covers the list,
    // so the two read as one event rather than as a button press and then an
    // unrelated dialog. It stays there for as long as the sheet is up.
    rollTimer = setTimeout(() => { rollTimer = null; openPickSheet(winner); }, ROLL_HOLD);
  };

  // Reduced motion gets the pause without the flicker — a label changing eleven
  // times in under a second is precisely the effect that setting asks us not to
  // produce. The wait stays, because the wait is what makes the result read as
  // a draw rather than as a link.
  if (reducedMotion()) {
    label.textContent = 'Picking…';
    rollTimer = setTimeout(land, 700);
    return;
  }

  let step = 0;
  const tick = () => {
    label.textContent = pool[Math.floor(Math.random() * pool.length)].name;
    step += 1;
    if (step >= ROLL_STEPS) { land(); return; }
    // Eased, not evenly spaced: constant intervals read as a progress bar,
    // slowing down reads as a wheel losing momentum.
    const t = step / ROLL_STEPS;
    rollTimer = setTimeout(tick, ROLL_FAST + (ROLL_SLOW - ROLL_FAST) * t * t);
  };
  tick();
}

/** Fill the sheet from the vendor it landed on, and slide it up. */
function openPickSheet(v) {
  pickedVendor = v;

  // The same two-way mark buildSpotRow() puts on every row, so the spot the
  // sheet names is recognisably the row it came out of.
  $('pick-mark').innerHTML = v.hasLogo
    ? `<span class="spot-logo" style="background-image:url('/api/vendor-logo/${encodeURIComponent(v.vendorId)}')"></span>`
    : `<span class="spot-mono">${escapeHtml(vendorMonogram(v.name))}</span>`;
  $('pick-title').textContent = v.name;

  // Cuisine and price (migration-042) as one line of "what this place is" — the
  // only surface that SHOWS the tags rather than filtering on them, because
  // after a blind draw "Coffee · Vegan · $$" is what decides whether to accept
  // it. Hidden rather than left blank when the vendor has declared neither: an
  // empty line under the name reads as something that failed to render.
  const tags = (v.cuisine ?? []).map(cuisineLabel);
  if (v.priceLevel) tags.push(priceLabel(v.priceLevel));
  $('pick-tags').textContent = tags.join(' · ');
  $('pick-tags').hidden = tags.length === 0;

  const bal = Number(v.balance) || 0;
  // "here" is only true when the purse belongs to this one counter. A pooled
  // spot names the chain instead, or a blind draw that lands on a sibling reads
  // as a second, separate balance the student did not know they had.
  const where = poolWhereText(v);
  $('pick-rate').textContent = bal > 0 ? `You have ${bal} pts ${where || 'here'}.` : '';

  const ov = $('spots-pick-modal');
  ov.hidden = false;
  void ov.offsetWidth;              // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('spots-random').setAttribute('aria-expanded', 'true');
  // The CLOSE button, not "Check it out": the dialog is labelled by the spot's
  // name, so focus landing inside announces the pick, and an Enter on the way
  // in does not commit to a navigation nobody has agreed to yet. Same call the
  // filter sheet makes, for the same reason.
  $('pick-close').focus();
}

/**
 * Close it and hand the picker back.
 *
 * The stopRoll() here is what makes dismissing the sheet the way to draw again:
 * the button is disabled from the moment it is tapped until this runs.
 *
 * `{ focus: false }` on the "Check it out" path only — the spot's own screen is
 * about to take focus, and putting it back on the picker first makes a screen
 * reader announce a control that is already sliding away.
 */
function closePickSheet(opts) {
  const ov = $('spots-pick-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;   // already closing/closed
  ov.classList.remove('is-open');
  $('spots-random').setAttribute('aria-expanded', 'false');
  setTimeout(() => { ov.hidden = true; }, 360);   // wait out the slide-down
  const restore = opts?.focus !== false;
  stopRoll();
  if (restore) $('spots-random').focus();
}

/** Hard reset, no animation — for sign-out, same as dropFilterSheet(). */
function dropPickSheet() {
  const ov = $('spots-pick-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('spots-random').setAttribute('aria-expanded', 'false');
}

/** The one forward move out of the sheet. */
function checkOutPick() {
  const v = pickedVendor;             // read before closePickSheet clears it
  closePickSheet({ focus: false });
  // After the sheet has slid away rather than under it — the same beat
  // openVendor gets when the map sheet hands a spot over.
  if (v) setTimeout(() => openVendor(v.vendorId, TAB.spots), 260);
}

/**
 * Save or un-save a spot.
 *
 * Painted optimistically, because a heart that waits for a round trip feels
 * broken on a phone. The request sends the STATE WANTED (PUT to save, DELETE to
 * un-save) rather than a toggle, so a double-tap or a retry converges instead
 * of alternating. On failure the paint is reverted and a toast says so — a
 * silent revert reads as the tap not having registered.
 */
async function toggleFavorite(vendorId, row) {
  const id = String(vendorId);
  if (favoritePending.has(id)) return;          // a save is already in flight

  const v = allVendors.find((x) => String(x.vendorId) === id);
  if (!v) return;

  const want = !v.favorite;
  favoritePending.add(id);
  row.querySelector('.spot-heart')?.classList.add('is-busy');
  v.favorite = want;                            // optimistic, so the next render agrees
  paintSpotHeart(row, want, v.name);

  try {
    const res = await authFetch(`/api/me/favorites/${encodeURIComponent(id)}`, {
      method: want ? 'PUT' : 'DELETE',
    });
    if (!res.ok) throw new Error('FAVORITE_FAILED');
    // The response carries the full saved list, so the client never has to
    // guess what the server now believes — reconcile every row against it
    // rather than trusting the one we just painted.
    const { favorites } = await res.json();
    if (Array.isArray(favorites)) {
      const saved = new Set(favorites.map(String));
      allVendors.forEach((x) => { x.favorite = saved.has(String(x.vendorId)); });
      spotRows.forEach((r, rid) => {
        const rv = allVendors.find((x) => String(x.vendorId) === rid);
        if (rv) paintSpotHeart(r, Boolean(rv.favorite), rv.name);
      });
    }
  } catch {
    v.favorite = !want;                         // put it back
    paintSpotHeart(row, !want, v.name);
    // The same pill every other event uses, in its "lose" colour — a silent
    // revert reads as the tap never having registered.
    punchToast(want ? "Couldn't save that spot" : "Couldn't remove that spot", false);
  } finally {
    // Cleared BEFORE the re-render below, or renderSpots would skip this row's
    // heart — it deliberately leaves pending rows alone so an in-flight save is
    // not stomped by a socket push landing mid-tap.
    favoritePending.delete(id);
    row.querySelector('.spot-heart')?.classList.remove('is-busy');
    // Under the Favorites filter the heart decides MEMBERSHIP, not just the
    // icon: un-saving a spot means it no longer belongs in the list at all.
    // Re-render so the row leaves (and the empty state appears when it was the
    // last one) at a moment the student can connect to their own tap — without
    // this it lingered until some unrelated socket push happened to repaint,
    // which is the same outcome arriving at a random time.
    //
    // Only for this filter. Everywhere else the row's membership is unchanged
    // and the in-place heart paint above is the whole update, so a full
    // re-render would be wasted work that can also shift the scroll position.
    if (spotsFilter === 'favorites') renderSpots();
  }
}

// One filter per frame at most, same reasoning as the carousel's search.
let spotsSearchRaf = 0;
function onSpotsSearchInput() {
  if (spotsSearchRaf) return;
  spotsSearchRaf = requestAnimationFrame(() => {
    spotsSearchRaf = 0;
    spotsQuery = $('spots-search').value ?? '';
    renderSpots();
  });
}

/* ---------- the filter sheet ----------
   The pill's label does the work a closed <select> used to do for free: name
   what the list is currently showing, so a student who opens the tab to a short
   list can see why without opening anything. One name plus a count for the
   rest — three chip names would not fit the pill on any phone. */

function syncFilterPill() {
  const names = activeFilterNames();
  const btn = $('spots-filter-btn');
  const count = $('spots-filter-count');
  $('spots-filter-label').textContent = names[0] ?? 'Filter';
  // "+2", not "3": the label already accounts for the first one, and a bare 3
  // beside the word "Saved" reads as three saved spots.
  count.textContent = names.length > 1 ? `+${names.length - 1}` : '';
  count.hidden = names.length <= 1;
  btn.classList.toggle('is-on', names.length > 0);
  btn.setAttribute('aria-label', names.length
    ? `Filter spots. Showing ${names.join(', ')}.`
    : 'Filter spots');
}

/**
 * The cuisines worth offering: every tag the loaded spots actually carry.
 *
 * Union'd with what is already ticked, so a chip cannot disappear out from
 * under the filter it is applying — if the last coffee shop is deactivated
 * while Coffee is ticked, the chip has to stay visible or the student is left
 * with an empty list and no way to see why.
 */
function availableCuisines() {
  const seen = new Set(spotsCuisine);
  allVendors.forEach((v) => (v.cuisine ?? []).forEach((c) => seen.add(c)));
  // By label, not by slug: the student reads labels, and the vocabulary's own
  // order (src/lib/cuisines.js) is a server-side judgement the client can't see.
  return [...seen].sort((a, b) => cuisineLabel(a).localeCompare(cuisineLabel(b)));
}

/** True if any loaded spot has said what it costs (or a tier is ticked). */
function anyPriceTagged() {
  return spotsPrice.size > 0 || allVendors.some((v) => v.priceLevel != null);
}

// Chips are rebuilt only when the SET of them changes, not on every render:
// this runs on every socket push, and replacing the nodes each time would drop
// a chip mid-tap and lose focus inside an open sheet.
let cuisineChipSig = '';

function syncFilterSheet() {
  const cuisines = availableCuisines();
  const sig = cuisines.join(',');
  if (sig !== cuisineChipSig) {
    cuisineChipSig = sig;
    const box = $('filter-cuisine');
    box.innerHTML = '';
    cuisines.forEach((c) => {
      const label = document.createElement('label');
      label.className = 'filter-chip';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.name = 'spots-cuisine';
      input.value = c;
      const span = document.createElement('span');
      span.textContent = cuisineLabel(c);
      label.append(input, span);
      box.append(label);
    });
  }

  // A group with nothing in it is a promise the data can't keep — hide the
  // whole thing rather than show an empty row under a heading.
  $('filter-cuisine-group').hidden = cuisines.length === 0;
  $('filter-price-group').hidden = !anyPriceTagged();

  // Push state INTO the controls, so the sheet always opens agreeing with the
  // list. paintFilterChip carries the .is-on class the styling actually uses —
  // see the :has() note in styles.css.
  document.querySelectorAll('#spots-filter-modal input').forEach((el) => {
    if (el.name === 'spots-show') el.checked = el.value === spotsFilter;
    else if (el.name === 'spots-cuisine') el.checked = spotsCuisine.has(el.value);
    else if (el.name === 'spots-price') el.checked = spotsPrice.has(Number(el.value));
    el.closest('.filter-chip')?.classList.toggle('is-on', el.checked);
  });

  $('filter-clear').hidden = activeFilterCount() === 0;

  // The footer button counts what the student would be left with, so the sheet
  // answers "how many" before they dismiss it to find out. shownSpots() is the
  // same list renderSpots() mounts, so this number and the rows behind the
  // sheet cannot disagree.
  const n = shownSpots().length;
  $('filter-done').textContent = n === 1 ? 'Show 1 spot' : `Show ${n} spots`;
}

function readFilterSheet() {
  spotsCuisine.clear();
  spotsPrice.clear();
  document.querySelectorAll('#spots-filter-modal input:checked').forEach((el) => {
    if (el.name === 'spots-show') spotsFilter = el.value;
    else if (el.name === 'spots-cuisine') spotsCuisine.add(el.value);
    else if (el.name === 'spots-price') spotsPrice.add(Number(el.value));
  });
}

// Applied LIVE, with no Apply button: the list is one tap behind the sheet on a
// phone, and making every adjustment cost two taps and a guess is worse than
// re-rendering a list that is already cheap to re-render (rows are pooled).
function onFilterChange() {
  readFilterSheet();
  renderSpots();
  // The list under the sheet just became a different list, so being scrolled to
  // where row 30 used to be is meaningless. Same reason applyVendorFilter
  // resets the carousel on a query change.
  $('tab-spots').scrollTop = 0;
}

function openFilterSheet() {
  syncFilterSheet();
  const ov = $('spots-filter-modal');
  ov.hidden = false;
  void ov.offsetWidth;              // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('spots-filter-btn').setAttribute('aria-expanded', 'true');
  // Focus lands INSIDE the dialog, or a keyboard student's next Tab walks the
  // page behind it. The close button rather than the first chip: landing on a
  // radio would announce the group as if it were the point of opening.
  $('filter-close').focus();
}

function closeFilterSheet() {
  const ov = $('spots-filter-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;   // already closing/closed
  ov.classList.remove('is-open');
  $('spots-filter-btn').setAttribute('aria-expanded', 'false');
  // Focus back on the control that opened it — a dialog that dumps focus onto
  // <body> leaves a keyboard student at the top of the document.
  $('spots-filter-btn').focus();
  setTimeout(() => { ov.hidden = true; }, 360);   // wait out the slide-down
}

// Hard reset, no animation — for sign-out, same reason as dropMoveSheet().
function dropFilterSheet() {
  const ov = $('spots-filter-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('spots-filter-btn').setAttribute('aria-expanded', 'false');
}

function clearFilters() {
  spotsFilter = 'all';
  spotsCuisine.clear();
  spotsPrice.clear();
  renderSpots();                    // repaints the chips through syncFilterSheet
  $('tab-spots').scrollTop = 0;
}

function wireSpots() {
  $('spots-filter-btn').addEventListener('click', openFilterSheet);
  $('filter-close').addEventListener('click', closeFilterSheet);
  $('filter-done').addEventListener('click', closeFilterSheet);
  $('filter-clear').addEventListener('click', clearFilters);
  // Backdrop only, not the card — the same dismiss every other overlay here has.
  $('spots-filter-modal').addEventListener('click', (e) => {
    if (e.target === $('spots-filter-modal')) closeFilterSheet();
  });
  // Delegated: the cuisine chips are rebuilt whenever the catalogue's tag set
  // changes, so listeners bound to the inputs would have to be rebound with them.
  $('spots-filter-modal').addEventListener('change', onFilterChange);

  $('spots-search').addEventListener('input', onSpotsSearchInput);
  $('spots-search-clear').addEventListener('click', () => {
    $('spots-search').value = '';
    spotsQuery = '';
    renderSpots();
    $('spots-search').focus();
  });

  // Delegated on the PAGE, not on #spots-list. Rows live in two containers —
  // the NEW strip and the main list — and a listener on the list alone is deaf
  // to every row in the strip, which made both the heart and the row tap dead
  // there. Binding one level up covers both, and covers any container added
  // later without this having to be remembered again. Everything above a row
  // (the search field, the filter pill) fails the .spot-row test and falls
  // through untouched.
  // Its own listener rather than another branch in the row delegation below:
  // the button is not a .spot-row and would fall straight through it.
  randomIdleLabel = $('spots-random-label').textContent;
  $('spots-random').addEventListener('click', pickRandomSpot);
  $('pick-close').addEventListener('click', () => closePickSheet());
  $('pick-go').addEventListener('click', checkOutPick);
  // Backdrop only, not the card — the same dismiss every other overlay here has.
  $('spots-pick-modal').addEventListener('click', (e) => {
    if (e.target === $('spots-pick-modal')) closePickSheet();
  });

  $('spots').addEventListener('click', (e) => {
    const row = e.target.closest('.spot-row');
    if (!row) return;
    if (e.target.closest('.spot-heart')) {
      // The heart is inside the row's hit area, so this must not also drill in.
      e.stopPropagation();
      void toggleFavorite(row.dataset.id, row);
      return;
    }
    openVendor(row.dataset.id, TAB.spots);
  });

  // role="button" carries no built-in keyboard activation, so it has to be
  // written out — Enter and Space, matching what a real <button> does. Same
  // page-level delegation, for the same reason.
  $('spots').addEventListener('keydown', (e) => {
    const row = e.target.closest?.('.spot-row');
    if (!row || e.target !== row) return;
    if (e.key !== 'Enter' && e.key !== ' ' && e.key !== 'Spacebar') return;
    e.preventDefault();
    openVendor(row.dataset.id, TAB.spots);
  });
}

/** Sign-out unpaint: the next student must not read the previous one's list. */
function resetSpots() {
  // Before anything else: a roll left running would fire into the next
  // student's session and open a spot off the previous one's list.
  stopRoll();
  $('spots-random').hidden = true;
  spotsQuery = '';
  spotsFilter = 'all';
  spotsCuisine.clear();
  spotsPrice.clear();
  dropFilterSheet();                  // may be open over the landing page
  dropPickSheet();                    // …and so may the random pick
  // The chips keep their own checked state, and the signature guard would skip
  // rebuilding them for the next student if the tag set happened to match.
  cuisineChipSig = '';
  $('filter-cuisine').innerHTML = '';
  syncFilterPill();
  const input = $('spots-search');
  if (input) input.value = '';
  spotRows.forEach((row) => row.remove());
  spotRows.clear();
  favoritePending.clear();
  $('spots-new').hidden = true;      // …including the NEW strip's rows, which share the pool
  $('spots-list').hidden = true;
  $('spots-skel').hidden = false;
  $('spots-empty').hidden = true;
  $('spots-search-clear').hidden = true;
}

/* ---------- Home's carousel: recent spots, or a recommendation ----------
   The row used to be every vendor in the app, ordered by the date each one
   signed up — so at twenty spots a student's daily coffee shop could sit at
   card seventeen, behind sixteen places they had never been. It is now the
   places they actually go.

   Two modes, decided by the data rather than by a setting:

     RECENT — anything with activity in the last 7 days (the server's `recent`
       flag: bought, redeemed, scanned a receipt, or collected a visit).
     RECOMMENDED — the fallback when there is no recent activity at all, which
       is every brand-new student and anyone back from a break. Shows up to five
       spots they have NOT been to — the popular ones, with the newest places
       trickled in — so the first screen of the app is never empty and never
       just hands a returning student their own history back.

   Saved spots (the heart on the Spots tab) sort to the front of the recent row.
   They do not ADD to it — a spot you saved but haven't been to in a month
   belongs in the directory, not in a row that claims to be recent. */
const RECOMMENDED_HEADING = 'RECOMMENDED';
const RECENT_HEADING = 'RECENT SPOTS';

/**
 * The vendors the carousel shows, and what to call the row.
 * Returns { list, heading, mode }.
 *
 * Pure, and it stays pure: `homeLens` is READ here and only ever written by the
 * menu's own handlers (pickHomeLens / resetVendorRow). A student who asked for
 * RECENT and then went quiet for a week self-heals below — the empty recent set
 * falls through to the recommendations rather than the lens being rewritten out
 * from under them, so the choice comes back the moment they shop again.
 */
function recentVendors() {
  // Asked for recommendations explicitly: skip the recent branch entirely,
  // however much activity there is.
  const recent = homeLens === 'recommended' ? [] : allVendors.filter((v) => v.recent);
  if (recent.length) {
    // Saved first, then the rest; alphabetical within each group so the order
    // is stable between loads rather than reshuffling on every socket push.
    const sorted = recent.slice().sort((a, b) => {
      const fav = Number(Boolean(b.favorite)) - Number(Boolean(a.favorite));
      return fav || spotsOrder(a, b);
    });
    return { list: sorted, heading: RECENT_HEADING, mode: 'recent' };
  }

  // No recent activity — show the Recommended list instead. recommendedList()
  // owns all of it: dropping the spots this student has already been to, the
  // five-card cap, and the newcomer trickle. The guard below covers a brand-new
  // deployment with no spots ranked and none new: better the whole list than an
  // empty carousel, since "check back soon" is wrong when spots plainly exist.
  const list = recommendedList();
  return {
    list: list.length ? list : allVendors.slice().sort(spotsOrder),
    heading: RECOMMENDED_HEADING,
    mode: 'recommended',
  };
}

/* ---------- home: fitting one screen ----------
 * Home is built to fit a phone exactly once (see .home-main's gap arithmetic in
 * styles.css) and degrades to scrolling rather than clipping when it can't. On
 * a short phone it can't: at 8 spots the blocks add up to ~655px, and an
 * iPhone SE gives the scroller 606px — worse in mobile Safari, and worse again
 * with the install nudge up.
 *
 * The earn actions are what gives. Ranked (a full-width earn code over a shared
 * row) they are 145-167px; collapsed to one row of three they are 88px. That is
 * the whole of .is-flat.
 *
 * Why a measurement and not @media (max-height): #app is `height: 100vh` with a
 * `100dvh` after it, and dvh is dead below Safari 15.4 (the CSS floor is 13.1),
 * so in mobile Safari the layout is laid out to the FULL screen height while the
 * URL bar covers the bottom ~110px of it. A height query would report 667 on a
 * phone showing 553. The scroll container's own clientHeight does not lie.
 */
// (HOME_OVERFLOW_TOLERANCE retired with the collapse, see syncHomeDensity.)

function syncHomeDensity() {
  const page = $('tab-home');
  const actions = document.querySelector('.home-actions');
  if (!page || !actions) return;
  // Shell still hidden (landing page, consent gate, cold boot): everything
  // measures zero, which would read as "fits" and drop a collapse that was
  // right. Leave the class alone and wait to be called again from render().
  if (!page.clientHeight) return;
  // Measure in the RANKED form every time, then decide. Reading the collapsed
  // height would be reading the consequence of the last decision: the row would
  // fit, un-collapse, stop fitting, re-collapse, and flip on every resize.
  // The collapse is retired (Oct 2026). Home no longer has to fit one screen:
  // the spots block stretches to fill whatever is left and the page simply
  // scrolls when there is less than its floor (see .home-spots in styles.css),
  // so squeezing the earn buttons into a row of squares to win back ~60px is
  // no longer worth the inconsistent shape. The class is still cleared here so
  // a session that had it set before this change does not keep it.
  actions.classList.remove('is-flat');
  // The cards' height just settled, so this is the moment to decide how many
  // reward rows each one has room for.
  fitCardRewards();
}

function renderVendors() {
  // First, and before anything measures: applyVendorFilter() ends in
  // renderVendorDots(), which reads the carousel's geometry back off the page.
  showVendorSkeleton(false);
  syncVendorCards();
  buildVendorIndex();
  applyVendorFilter();          // …which ends in syncHomeLens(), so the heading follows the data
  // The directory shares allVendors with the carousel, so it repaints on the
  // same data — including every socket-driven balance push.
  renderSpots();
  // The map's own entry point and, if the screen happens to be open, its badges.
  // Both are cheap no-ops when there is nothing to change, which matters: this
  // runs on every socket push, not just the first load.
  syncMapButton();
  refreshMapPins();
  // Home's reward / getting-started cards ride the same data, and they change
  // the stack's height, so they go in before the density pass measures it.
  renderHomeExtras();
  // Last: the carousel's own height is part of what decides this, so it has to
  // be measured after the row it pages through exists.
  syncHomeDensity();
}

// The one place the visible row is decided. `reset` is for a lens change: the
// list under the finger just became a different list, so being parked on card 7
// of the old one is meaningless — go back to the start. A socket push must NOT
// pass it, or an award landing while you browse would yank you to the first card.
function applyVendorFilter(reset = false) {
  const wrap = $('vendor-carousel');
  const { list, heading, mode } = recentVendors();
  shownVendors = list;
  $('home-sub-label').textContent = heading;
  syncHomeLens(mode);
  paintVendorRow();
  wrap.classList.toggle('single', shownVendors.length === 1);   // lone vendor → full width

  const empty = $('vendors-empty');
  empty.hidden = shownVendors.length > 0;
  // `allVendors.length` guarded, not just `shownVendors`: loadVendors' catch
  // writes a connection error into this same element WITHOUT going through
  // render(), and overwriting it with a claim about the catalogue would turn a
  // true "check your connection" into a false "there are no spots".
  if (!shownVendors.length && allVendors.length === 0) {
    empty.textContent = 'No spots yet, check back soon!';
  }

  if (reset) wrap.scrollLeft = 0;   // before the dots: they read the row back
  renderVendorDots();               // the pager rebuilds with the row it pages through
}

/* ---------- home: which list, and who decides ----------
   The row has two possible contents — the spots you have been to lately, and a
   set of recommendations — and until now the DATA chose, permanently: one
   purchase flipped a student to RECENT and there was no way back to
   RECOMMENDED for as long as they kept shopping. That is fine as a default and
   wrong as a rule, so the heading became the control.

   `homeLens` is the override and null is the normal state, which is what keeps
   the default behaviour intact for a student who never opens the menu.

   The menu is only offered when there is something to switch BETWEEN. A student
   with no recent activity has one meaningful list, and a picker whose second
   option produces an empty carousel is worse than no picker — same rule the
   Spots tab's cuisine group follows ("a group with nothing in it is a promise
   the data can't keep"). */

/** True when the student has spots the RECENT list would actually contain. */
const hasRecentSpots = () => allVendors.some((v) => v.recent);

// Paints the heading's control state. Runs from applyVendorFilter, so it is
// re-evaluated on every socket push — which is exactly when a last visit can
// age out of the 7-day window and take the choice away again.
//
// `mode` is what recentVendors() actually RESOLVED to, not what homeLens asked
// for, and the difference is the whole reason it is a parameter. A student who
// picked Recent and then went quiet for a week still has homeLens === 'recent'
// while the row has fallen through to the recommendations — ticking "Recent
// spots" there would have the menu disagree with the heading directly above it.
function syncHomeLens(mode) {
  const offered = hasRecentSpots();
  const btn = $('home-sub');
  btn.classList.toggle('is-static', !offered);
  btn.setAttribute('aria-haspopup', offered ? 'true' : 'false');
  // The menu can be up when the last recent spot ages out from under it. Close
  // it rather than leave a menu whose owner has stopped being a menu button.
  // Focus goes back to the heading, which is still there, so this cannot strand
  // a keyboard or switch user on an element that just became display:none.
  if (!offered && !$('home-lens-menu').hidden) closeHomeLensMenu(true);
  Array.from($('home-lens-menu').children).forEach((item) => {
    item.setAttribute('aria-checked', item.dataset.lens === mode ? 'true' : 'false');
  });
}

function toggleHomeLensMenu() {
  if ($('home-lens-menu').hidden) openHomeLensMenu();
  else closeHomeLensMenu();
}

function openHomeLensMenu() {
  if (!hasRecentSpots()) return;    // nothing to switch between; the heading is just a heading
  $('home-lens-menu').hidden = false;
  $('home-sub').setAttribute('aria-expanded', 'true');
}

function closeHomeLensMenu(refocus = false) {
  if ($('home-lens-menu').hidden) return;
  $('home-lens-menu').hidden = true;
  $('home-sub').setAttribute('aria-expanded', 'false');
  // Only on a deliberate dismiss (Esc, a pick). A tap elsewhere on the page has
  // already decided where focus belongs, and yanking it back to the heading
  // would undo that.
  if (refocus) $('home-sub').focus();
}

function pickHomeLens(lens) {
  if (lens !== 'recent' && lens !== 'recommended') return;
  homeLens = lens;
  closeHomeLensMenu(true);
  applyVendorFilter(true);          // a different list — start at card 1
  fitCardRewards();                 // cards just mounted for this lens were never fitted
  // Written ONLY here. The cards swap silently, and this is the one moment a
  // student asked for that to happen, so it is the one moment worth saying it
  // out loud; on every other repaint the region stays quiet.
  const n = shownVendors.length;
  $('home-spots-status').textContent =
    `${$('home-sub-label').textContent.toLowerCase()}, ${n} ${n === 1 ? 'spot' : 'spots'}`;
}

/* ---------- searching the spots ----------
   The Spots tab's field, and the only search in the app now that Home's is gone
   (see index.html → .home-sub-row). It stays here, above the home code that used
   to be its first caller, because the ranking rules below were written against
   the vendor list and are read alongside it.

   The matching is an index, not a scan: an inverted index over the spot names
   and addresses, held in a trie keyed by character, so a keystroke costs the
   length of the word being typed instead of a pass over every vendor.

   Each token is inserted at every start position, not just at 0 — that is what
   makes "bucks" find Starbucks. It costs O(len^2) characters per token at BUILD
   time (once per vendor list, capped below) to buy an O(len) LOOKUP on every
   keystroke, which is the trade that matters: the build happens when the list
   arrives, the lookup happens while a thumb is moving.

   Every node carries the set of vendors reachable through it, so a prefix walk
   ends holding the answer with no subtree to collect. Multi-word queries
   intersect those sets smallest-first, so "star camp" costs the size of the
   rarer word, not the sum.

   Ranking then runs over MATCHES ONLY — never the full list — which is why the
   .some() calls in scoreVendor are not the for-loop this is meant to replace. */

const SEARCH_SUFFIX_CAP = 24;  // start positions indexed per token (a bound on the O(len^2))
// Fold to a comparable form: case and accents are not something a student typing
// one-handed should have to match ("Café" and "cafe" are the same shop).
const SEARCH_SPLIT = /[^\p{L}\p{N}]+/u;
const searchFold = (s) => String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '');
const searchTokens = (s) => searchFold(s).split(SEARCH_SPLIT).filter(Boolean);

// The address, tokenised for the index, with every compass word carrying BOTH
// its spellings. The card shows "E College Ave" (formatAddress, above) while the
// column may well hold "East College Ave", or the other way round — so a student
// typing what they can see has to find the shop either way. Indexing both is a
// build-time cost paid once per vendor list; the alternative is rewriting the
// query on every keystroke, and that only works in one direction.
const ADDR_SEARCH_ALIAS = { east: 'e', west: 'w', north: 'n', south: 's', e: 'east', w: 'west', n: 'north', s: 'south' };
function addressSearchTokens(address) {
  const tokens = searchTokens(address);
  const out = tokens.slice();
  tokens.forEach((t) => {
    const alias = ADDR_SEARCH_ALIAS[t];
    if (alias && !out.includes(alias)) out.push(alias);
  });
  return out;
}

const trieNode = () => ({ kids: new Map(), ids: new Set() });
// recs[i] describes allVendors[i]: folded name, its words, and the address's.
const vendorIndex = { root: trieNode(), recs: [], sig: '' };

function trieAdd(root, token, id) {
  const chars = [...token];   // by code point: an emoji in a shop name is one key, not two
  const starts = Math.min(chars.length, SEARCH_SUFFIX_CAP);
  for (let s = 0; s < starts; s += 1) {
    let node = root;
    for (let k = s; k < chars.length; k += 1) {
      let next = node.kids.get(chars[k]);
      if (!next) { next = trieNode(); node.kids.set(chars[k], next); }
      next.ids.add(id);
      node = next;
    }
  }
}

// The set of vendors whose name or address contains `term`, or null if nothing does.
function trieFind(root, term) {
  let node = root;
  for (const ch of term) {
    node = node.kids.get(ch);
    if (!node) return null;
  }
  return node.ids;
}

// Rebuilt only when the SPOTS change, not when their balances do — loadVendors()
// runs on every punch push and every reconnect, and re-indexing there would be
// pure waste.
function buildVendorIndex() {
  const sig = JSON.stringify(allVendors.map((v) => [v.vendorId, v.name, v.address ?? '']));
  if (sig === vendorIndex.sig) return;
  const root = trieNode();
  const recs = allVendors.map((v, i) => {
    const nameTokens = searchTokens(v.name);
    const addrTokens = addressSearchTokens(v.address);
    nameTokens.forEach((t) => trieAdd(root, t, i));
    addrTokens.forEach((t) => trieAdd(root, t, i));
    // "Joe's Coffee" is two tokens to a tokenizer and one word to anyone typing
    // "joes", so the punctuation-free run gets indexed too — otherwise the
    // apostrophe is a wall you can only get past by guessing it's there.
    const squashed = nameTokens.join('');
    if (nameTokens.length > 1) trieAdd(root, squashed, i);
    return { flat: nameTokens.join(' '), squashed, nameTokens, addrTokens };
  });
  vendorIndex.root = root;
  vendorIndex.recs = recs;
  vendorIndex.sig = sig;
}

// AND across the query's words, intersecting the smaller set into the larger.
function searchVendorIds(terms) {
  let acc = null;
  for (const term of terms) {
    const ids = trieFind(vendorIndex.root, term);
    if (!ids || !ids.size) return [];
    if (acc === null) { acc = ids; continue; }   // never mutated: it may BE an index node's set
    const [small, big] = acc.size <= ids.size ? [acc, ids] : [ids, acc];
    const next = new Set();
    small.forEach((id) => { if (big.has(id)) next.add(id); });
    if (!next.size) return [];
    acc = next;
  }
  return acc === null ? [] : [...acc];
}

// What "best match" means here, in order: the whole query leads the name, then a
// word of the name starts with it, then it appears anywhere in the name, then
// the address. Runs per match, never per vendor.
function scoreVendor(rec, terms, joined, squashed) {
  let score = rec.flat.startsWith(joined) || rec.squashed.startsWith(squashed) ? 100 : 0;
  for (const term of terms) {
    if (rec.nameTokens.some((t) => t.startsWith(term))) score += 10;
    else if (rec.squashed.includes(term)) score += 5;
    else if (rec.addrTokens.some((t) => t.startsWith(term))) score += 2;
  }
  return score;
}

function filterVendors(query) {
  const terms = searchTokens(query);
  if (!terms.length) return allVendors.slice();   // no query: the row is the whole list
  buildVendorIndex();                             // no-op unless the spots changed
  const ids = searchVendorIds(terms);
  if (!ids.length) return [];
  // Both spellings of the query, so a name is ranked by whichever way the
  // student happened to type it — "joe s" and "joes" both lead Joe's Coffee.
  const joined = terms.join(' ');
  const squashed = terms.join('');
  return ids
    .map((i) => ({ i, score: scoreVendor(vendorIndex.recs[i], terms, joined, squashed) }))
    .sort((a, b) => b.score - a.score || a.i - b.i)   // ties keep the server's order
    .map((m) => allVendors[m.i]);
}

// Sign-out: the next student must not find the last one's spots — the same
// reason dropHistory() unpaints the activity list.
function resetVendorRow() {
  homeLens = null;
  closeHomeLensMenu();
  // The live region is written on a pick and never cleared by one, so without
  // this the next student signs in to the previous one's spot count sitting in
  // a role="status" node.
  $('home-spots-status').textContent = '';
  vendorCards.forEach((card) => card.remove());
  vendorCards.clear();
  vendorIndex.root = trieNode();
  vendorIndex.recs = [];
  vendorIndex.sig = '';
  shownVendors = [];
  renderVendorDots();
  showVendorSkeleton(true);   // back to first-load state for whoever signs in next
}

/* ---------- carousel page dots ----------
   At most DOT_CAP dots are in the DOM at once, showing a window onto the full
   list. The rule the whole thing hangs off: the active dot is never a window
   edge unless it is genuinely the first or last spot — i.e. there is always one
   dot of lookahead in the direction you are heading. Walking onto the
   second-to-last dot is therefore what pushes the window along by one.

   That invariant also keeps the window from juddering: the band it accepts is
   DOT_CAP - 2 wide, so crossing back over a boundary you just crossed does not
   shift it back. And because a shrunken edge dot can never be the active one,
   .is-active and .is-edge never land on the same dot. */

const DOT_CAP = 8;          // most dots on screen at once
const clampNum = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

// Where the window should start, given the active index and where it starts now.
function dotWindowStart(n, i, prevStart) {
  if (n <= DOT_CAP) return 0;                     // whole list fits: no window
  let s = clampNum(prevStart, 0, n - DOT_CAP);    // prevStart can be stale after n changed
  if (i < s + 1) s = i - 1;                       // walked off the left lookahead
  else if (i > s + DOT_CAP - 2) s = i - DOT_CAP + 2;
  return clampNum(s, 0, n - DOT_CAP);
}

// Rebuilt with the carousel. Note that emptying and refilling the scroller in one
// task does NOT reset its scrollLeft — the browser never lays out against the empty
// element, so it never clamps the offset, and no scroll event fires either. The
// card on screen therefore survives a rebuild and the active dot has to be read
// back from the scroller rather than assumed (see below).
function renderVendorDots() {
  cancelAnimationFrame(dotsRaf); dotsRaf = 0;   // a frame queued against the old cards
  endDotJump();
  dotSnaps = [];                                 // dirty; measured on demand, see syncDots
  const row = $('vendor-dots');
  const wrap = $('vendor-carousel');
  const n = shownVendors.length;
  row.hidden = n < 2;                            // 0 or 1 spots: nothing to page through
  row.innerHTML = '';
  dotStart = 0;
  dotActive = 0;
  if (n < 2) return;

  // Read the carousel's position back rather than assuming it reset. Emptying a
  // scroller does NOT reliably zero scrollLeft when it is refilled in the same
  // task, so after backing out of a vendor screen (loadVendors → renderVendors)
  // the card on screen is still the one you left from — and defaulting to 0 lit
  // the first dot while a different card was in view.
  // Guarded on the carousel having a width: this also runs from socket pushes
  // while #home is hidden, where [hidden] makes every offset read 0. In that case
  // dotSnaps stays dirty and the first scroll (or the next rebuild, once home is
  // back on screen) corrects it.
  if (wrap.clientWidth > 0) {
    measureDotSnaps();
    dotActive = activeFromScroll();
    dotStart = dotWindowStart(n, dotActive, dotActive - Math.floor(DOT_CAP / 2));
  }

  for (let k = dotStart; k < Math.min(n, dotStart + DOT_CAP); k += 1) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'vdot';
    b.dataset.i = k;
    // The circle is a real element rather than a ::before on the button: iOS
    // Safari can leave a pseudo-element holding its previous paint when the
    // parent's class changes, which left every dot you scrolled past still
    // wearing the active look. A real child repaints reliably.
    const circle = document.createElement('span');
    circle.className = 'vdot-i';
    b.appendChild(circle);
    row.appendChild(b);
  }
  paintDots();
}

// Classes + labels only, never innerHTML: this runs on every scroll frame, and
// rebuilding would drop focus and restart the transitions mid-flight.
function paintDots() {
  const n = shownVendors.length;
  const dots = $('vendor-dots').children;
  // More list past the window on this side → that edge dot shrinks. Both can.
  const shrinkLeft = n > DOT_CAP && dotStart > 0;
  const shrinkRight = n > DOT_CAP && dotStart + DOT_CAP < n;
  for (let d = 0; d < dots.length; d += 1) {
    const k = dotStart + d;
    const b = dots[d];
    b.dataset.i = k;
    b.classList.toggle('is-active', k === dotActive);
    b.classList.toggle('is-edge', (d === 0 && shrinkLeft) || (d === dots.length - 1 && shrinkRight));
    if (k === dotActive) b.setAttribute('aria-current', 'true');
    else b.removeAttribute('aria-current');
    // Only the windowed dots exist, so the label is what carries the real count.
    b.setAttribute('aria-label', `${shownVendors[k]?.name ?? 'Spot'}, spot ${k + 1} of ${n}`);
  }
}

// The scrollLeft each card actually parks at, mirroring the alignment styles.css
// hands it: the first card to the start gutter (0), the last to the end gutter
// (the maximum scroll), and every card between them to the middle of the view.
// Measured off live rects rather than offsetLeft — a .vendor-card's offsetParent
// is not the scroller, and the centred case needs the card's width and the
// viewport's, not just an offset. Reading `left` for both and subtracting keeps
// it correct under the pane's slide transform, which shifts the pair together.
// Deferred until the carousel is actually on screen: renderVendors() also runs
// from socket pushes while #home is hidden, and [hidden] makes every rect 0.
function measureDotSnaps() {
  const wrap = $('vendor-carousel');
  const cards = [...wrap.querySelectorAll('.vendor-card')];
  const max = Math.max(0, wrap.scrollWidth - wrap.clientWidth);
  const mid = wrap.getBoundingClientRect().left + wrap.clientWidth / 2;
  dotSnaps = cards.map((c, k) => {
    if (k === 0) return 0;
    if (k === cards.length - 1) return max;
    const r = c.getBoundingClientRect();
    // Clamped for the same reason the ends are special-cased: a card close to
    // either end may not have the room to reach the true centre.
    return clampNum(wrap.scrollLeft + r.left + r.width / 2 - mid, 0, max);
  });
}

// Nearest snap wins — an argmin, never an equality test, so scroll-snap's
// fractional scrollLeft is fine.
function activeFromScroll() {
  const x = $('vendor-carousel').scrollLeft;
  let best = 0;
  let bestD = Infinity;
  for (let k = 0; k < dotSnaps.length; k += 1) {
    const d = Math.abs(x - dotSnaps[k]);
    if (d < bestD) { bestD = d; best = k; }
  }
  return best;
}

function onCarouselScroll() {
  if (dotsRaf) return;                    // coalesce a burst of scroll events into one frame
  dotsRaf = requestAnimationFrame(() => { dotsRaf = 0; syncDots(); });
}

function syncDots() {
  const n = shownVendors.length;
  if (n < 2) return;
  if (dotSnaps.length !== n) measureDotSnaps();
  const i = activeFromScroll();
  // A tapped-dot scroll fires `scroll` across every card on the way; the dots
  // already show the destination, so ignore what's under us until it lands.
  if (dotJump !== null) { if (i === dotJump) endDotJump(); return; }
  if (i === dotActive) return;            // nothing moved: no DOM writes
  dotActive = i;
  dotStart = dotWindowStart(n, i, dotStart);
  paintDots();
}

// Re-derive the active dot from where the carousel actually sits, ignoring the
// tapped-dot guard. Idempotent, and a no-op while #home is hidden — [hidden]
// makes every offset read 0, and measuring then would poison dotSnaps with a
// full-length row of zeros that nothing would ever re-measure.
function dotsFromScroll() {
  const n = shownVendors.length;
  if (n < 2) return;
  const wrap = $('vendor-carousel');
  if (!wrap.clientWidth) return;
  if (dotSnaps.length !== n) measureDotSnaps();
  dotActive = activeFromScroll();
  dotStart = dotWindowStart(n, dotActive, dotStart);
  paintDots();
}

// Release the tapped-dot guard, whichever way the jump ended, and take that
// jump's listeners with it — scrollend is not universal, so a `once` listener
// waiting on it would otherwise pile up one per tap on the browsers that lack it.
// `resync` re-reads the carousel: an INTERRUPTED jump (wheel-scrolled away
// mid-flight, or a finger that cancelled the smooth scroll) never reaches its
// target, so every scroll event on the way was swallowed by the guard and
// dotActive is left pointing at a card that is no longer on screen.
function endDotJump(resync = false) {
  dotJump = null;
  clearTimeout(dotJumpTimer);
  dotJumpTimer = null;
  dotJumpAbort?.abort();
  dotJumpAbort = null;
  if (resync) dotsFromScroll();
}

function onDotTap(e) {
  const btn = e.target.closest('.vdot');
  if (!btn) return;
  const k = Number(btn.dataset.i);
  if (!Number.isInteger(k) || k < 0 || k >= shownVendors.length) return;
  const wrap = $('vendor-carousel');
  if (dotSnaps.length !== shownVendors.length) measureDotSnaps();   // on screen by now
  endDotJump();                           // supersede a jump still in flight
  dotJump = k;
  dotActive = k;
  dotStart = dotWindowStart(shownVendors.length, k, dotStart);
  paintDots();                            // the dots lead, the scroll follows
  const smooth = !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  wrap.scrollTo({ left: dotSnaps[k] ?? 0, behavior: smooth ? 'smooth' : 'auto' });
  // The jump may never land exactly on the target (see activeFromScroll), and a
  // finger on the carousel cancels the browser's smooth scroll outright — so
  // release on either, with the timer as the backstop that always fires.
  dotJumpAbort = new AbortController();
  const { signal } = dotJumpAbort;
  const release = () => endDotJump(true);   // re-read the carousel: the jump may have been cut short
  wrap.addEventListener('scrollend', release, { once: true, signal });
  wrap.addEventListener('touchstart', release, { once: true, passive: true, signal });
  wrap.addEventListener('wheel', release, { once: true, passive: true, signal });   // trackpad/mouse has no touchstart
  dotJumpTimer = setTimeout(release, 700);
}

// Live-patch just the points number on a card (used by socket pushes on home).
// Straight off the pool rather than a scan of the row: a card filtered out by a
// search is still that student's card, and it has to be right the moment the
// query is cleared — not a loadVendors() later.
function patchVendorCard(vendorId, next) {
  const card = vendorCards.get(String(vendorId));
  const num = card?.querySelector('.vc-num');
  if (num) num.textContent = next;
  // The reward bars under the number read the same balance, and without this
  // they sat at whatever the card was built with until the next /balances.
  // Both callers write the new balance into allVendors BEFORE calling here, so
  // the row is already current. They follow with refreshHomeRewards(), which
  // re-fits the rows this un-hides.
  const row = card && allVendors.find((x) => x.vendorId === vendorId);
  if (row) paintCardProgress(card, row);
}

/* ==================== the spots map ====================
   A full-screen Leaflet map of every vendor that has coordinates. It opens two
   ways: the 🗺️ in the YOUR SPOTS row (all pins, nothing focused) or a tap on a
   card's map thumbnail (that vendor centred, its sheet already up).

   The map is walled to the vendors' own extent — pan hits a hard edge just past
   the outermost pin instead of letting someone flick off to the Atlantic and
   wonder where the app went. Nothing here is keyed or metered: Leaflet is
   self-hosted (public/student/leaflet/) and the tiles are the same keyless
   tile.openstreetmap.org the card thumbnails already pull from, so the whole
   screen costs nothing and needs no account. */

const MAP_MAX_ZOOM = 18;      // deepest zoom we ask OSM for (19 exists but is patchy)
const MAP_FOCUS_ZOOM = 17;    // "this one, right here" when opening from a card
const MAP_VIEW_PAD = 0.22;    // breathing room around the pins when fully zoomed out
const MAP_MIN_SPAN = 0.008;   // ~900m: the smallest world one lone spot may own
const MAP_PIN_W = 40;         // must match .mp-body in styles.css
const MAP_PIN_H = 48;         // ...and the bottom of .mp-tip, which is the anchor

let spotsMap = null;             // the Leaflet map, built once on first open
let mapPins = null;              // L.LayerGroup holding every vendor marker
const mapMarkers = new Map();    // vendorId -> L.Marker, for lookups by id
let mapWall = null;              // the LatLngBounds panning is clamped to
let mapFocusId = null;           // vendor whose pin is highlighted (null = none)
let mapPinId = null;             // vendor whose sheet is showing
let mapMe = null;                // the "you are here" marker, once located
let mapSheetTimer = null;        // pin-sheet slide-out, so it can be cut short
let mapNoteBase = '';            // the persistent note; flashes restore to this
let mapNoteTimer = null;

// A coordinate we can actually put on a map, or NaN.
//
// The null check is load-bearing and cannot be folded into Number.isFinite:
// Number(null) and Number('') are both 0, so a vendor with no coordinates would
// come back as a perfectly finite (0, 0) — a pin in the Gulf of Guinea, and a
// map walled to a box stretching from campus to the Atlantic.
function mapCoord(x) {
  if (x == null || x === '') return NaN;
  const n = Number(x);
  return Number.isFinite(n) ? n : NaN;
}

// A vendor we can actually put somewhere. One with no address (or one Nominatim
// could not geocode) has null coordinates — see src/lib/geocode.js.
function vendorMappable(v) {
  return !!v && !Number.isNaN(mapCoord(v.latitude)) && !Number.isNaN(mapCoord(v.longitude));
}

function mappableVendors() {
  return allVendors.filter(vendorMappable);
}

// The 🗺️ is pointless with nothing to show, so it only appears once at least one
// spot has coordinates. Called from renderVendors, i.e. on every balances load.
function syncMapButton() {
  const btn = $('map-open-btn');
  if (btn) btn.hidden = mappableVendors().length === 0;
}

// Same rule one spot down: "Show in map" can only ever open a map with THIS spot
// on it, so it goes away for a vendor with no coordinates rather than opening a
// map that quietly focuses nothing. Called from openVendor, so it is decided
// once per screen — coordinates do not move while the screen is up.
function syncVendorMapCta(v) {
  const bar = $('vendor-map-cta');
  if (bar) bar.hidden = !vendorMappable(v);
}

function mapScreenOpen() {
  return $('map-modal').classList.contains('is-open');
}

/* ---------- geometry ---------- */

// Grow `bounds` by `ratio` on each side, but never let it come out smaller than
// minSpanLat tall. Without that floor a single vendor (or two doors apart) makes
// a zero-area box, which fitBounds answers with the maximum zoom and a view of
// one rooftop. A degree of longitude shrinks with latitude, so the east-west
// floor is divided by cos(lat) — otherwise the smallest world is a letterbox.
function padBounds(bounds, ratio, minSpanLat) {
  const sw = bounds.getSouthWest();
  const ne = bounds.getNorthEast();
  const midLat = (sw.lat + ne.lat) / 2;
  const midLng = (sw.lng + ne.lng) / 2;
  const minSpanLng = minSpanLat / Math.max(0.2, Math.cos((midLat * Math.PI) / 180));
  const latSpan = Math.max(ne.lat - sw.lat, minSpanLat) * (1 + ratio * 2);
  const lngSpan = Math.max(ne.lng - sw.lng, minSpanLng) * (1 + ratio * 2);
  return L.latLngBounds(
    [Math.max(-85, midLat - latSpan / 2), Math.max(-180, midLng - lngSpan / 2)],
    [Math.min(85, midLat + latSpan / 2), Math.min(180, midLng + lngSpan / 2)]
  );
}

// Fit the pins, then decide the two limits that make the map finite:
//   minZoom — you cannot zoom out past the whole set of spots
//   maxBounds — you cannot pan past the edge of what that zoom shows
//
// The wall is read back off the map AFTER fitting rather than computed
// alongside `view`, and that ordering is the whole trick: getBoundsZoom floors
// to a whole zoom level, so what is actually on screen at full zoom-out is a
// little wider than `view`. Walling to `view` would leave the viewport larger
// than its own limit, and Leaflet resolves that contradiction by jamming the
// map into the wall's top-left corner. Measuring the real bounds instead makes
// the two agree by construction.
function wallMap(spots) {
  const view = padBounds(
    L.latLngBounds(spots.map((v) => [mapCoord(v.latitude), mapCoord(v.longitude)])),
    MAP_VIEW_PAD,
    MAP_MIN_SPAN
  );

  spotsMap.setMinZoom(0);          // ...or fitBounds cannot zoom out far enough to measure
  spotsMap.setMaxBounds(null);
  spotsMap.fitBounds(view, { animate: false });
  spotsMap.setMinZoom(spotsMap.getZoom());
  mapWall = spotsMap.getBounds().pad(0.02);   // the hair of slack keeps the edge off the outermost pin
  spotsMap.setMaxBounds(mapWall);
}

function frameMap(spots, focusId) {
  wallMap(spots);

  const focus = focusId && spots.find((v) => String(v.vendorId) === focusId);
  if (!focus) return;
  // Clamped to minZoom: a single spot can leave the whole map zoomed further out
  // than FOCUS_ZOOM, and asking for a zoom below the floor is ignored anyway.
  const zoom = Math.max(spotsMap.getMinZoom(), MAP_FOCUS_ZOOM);
  spotsMap.setView([mapCoord(focus.latitude), mapCoord(focus.longitude)], zoom, { animate: false });
  // Bias the centre up by half the sheet, so the pin the student tapped is not
  // sitting underneath the card describing it. panBy moves the viewport down,
  // which moves the pin up the screen.
  const lift = mapSheetHeight() / 2;
  if (lift > 0) spotsMap.panBy([0, lift], { animate: false });
}

// The wall and the zoom floor are measurements of the viewport, so a viewport
// that changes size while the map is up leaves both describing a screen that is
// no longer there. A phone never does this; a laptop does it all the time
// (maximise, full screen, dragging the window edge, DevTools). Grow the window
// and the old wall is narrower than the view, so the map cannot pan and sits
// stuck zoomed out; shrink it and the floor stops short of the outermost pins.
// Re-measure for the new size, then put the student back where they were,
// clamped by the new limits.
function onSpotsMapResize() {
  if (!mapScreenOpen() || !mapWall) return;   // closed: the next open frames afresh
  const spots = mappableVendors();
  if (!spots.length) return;
  const center = spotsMap.getCenter();
  const zoom = spotsMap.getZoom();
  wallMap(spots);
  spotsMap.setView(center, Math.max(zoom, spotsMap.getMinZoom()), { animate: false });
}

/* ---------- pins ---------- */

// 1240 -> "1.2k". A four-figure balance in a 20px badge is unreadable, and the
// exact number is one tap away in the sheet.
function shortPoints(n) {
  if (n < 1000) return String(n);
  if (n < 10000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}k`;
  return `${Math.round(n / 1000)}k`;
}

// Array.from, not [0]: a name starting with an emoji or an astral character
// would otherwise be cut mid-surrogate and render as a replacement box.
function firstLetter(name) {
  const ch = Array.from(String(name ?? '').trim())[0] ?? '?';
  return ch.toUpperCase();
}

function pinHtml(v, focused) {
  const pts = Number(v.balance ?? 0);
  const cls = ['mp'];
  if (focused) cls.push('is-focus');
  const face = v.hasLogo
    ? `<span class="mp-body" style="background-image:url('/api/vendor-logo/${encodeURIComponent(v.vendorId)}')"></span>`
    : `<span class="mp-body"><span class="mp-initial">${escapeHtml(firstLetter(v.name))}</span></span>`;
  // The badge is a ~2ch disc pinned to a map, so the shared-purse sentence
  // cannot fit inside it as words. It gets a marker class (styles.css rings it)
  // and the sentence itself rides on the marker's accessible name and title in
  // buildMapPins, with the full wording one tap away in the pin sheet.
  const badge = pts > 0
    ? `<span class="mp-badge${isPooled(v) ? ' is-shared' : ''}">${escapeHtml(shortPoints(pts))}</span>`
    : '';
  return `<span class="${cls.join(' ')}">${face}<span class="mp-tip"></span>${badge}</span>`;
}

// Rebuilt outright on every open rather than diffed like the vendor cards. The
// screen opens rarely and holds a handful of markers, so the pooling that the
// carousel needs (it rebuilds on every keystroke) would be complexity for
// nothing here; logo URLs are already in the browser cache either way.
function buildMapPins(spots) {
  mapPins.clearLayers();
  mapMarkers.clear();
  spots.forEach((v) => {
    const id = String(v.vendorId);
    const focused = id === mapFocusId;
    // '' for every unpooled vendor, so both strings below are byte-identical to
    // what they were.
    const where = poolWhereText(v);
    const marker = L.marker([mapCoord(v.latitude), mapCoord(v.longitude)], {
      icon: L.divIcon({
        // className replaces Leaflet's own 'leaflet-div-icon', which would
        // otherwise draw a white box with a grey border behind every pin.
        className: 'mp-wrap',
        html: pinHtml(v, focused),
        iconSize: [MAP_PIN_W, MAP_PIN_H],
        iconAnchor: [MAP_PIN_W / 2, MAP_PIN_H],   // the tip, not the middle
      }),
      // Hover tooltip on a desktop pointer: whose purse the badge is counting,
      // since the badge itself has no room to say it.
      title: where ? `${v.name}, points shared ${where}` : v.name,
      riseOnHover: true,
      zIndexOffset: focused ? 1000 : 0,
    });
    marker.on('click', () => openPinSheet(id, true));
    // Leaflet gives the element a tabindex but no role and no name of its own,
    // so a screen reader would announce every pin as a bare focusable div.
    //
    // On 'add' rather than straight after addTo, and this ordering matters: a
    // map that has not been given a view yet is not "ready", and Leaflet queues
    // the whole layer-add — icon element included — until it is. frameMap() is
    // what sets the first view, so at addTo time getElement() is still null and
    // labelling there silently does nothing on the very first open.
    marker.on('add', () => {
      const el = marker.getElement();
      if (!el) return;
      el.setAttribute('role', 'button');
      el.setAttribute('aria-label', `${v.name}, ${Number(v.balance ?? 0)} points${where ? ` shared ${where}` : ''}`);
      // Re-assert the ring here for the same reason: setFocusPin runs while the
      // screen is opening, which is before this element exists. pinHtml bakes
      // the class in for the pin that opened the screen, but a pin tapped
      // during that window would otherwise never light up.
      el.querySelector('.mp')?.classList.toggle('is-focus', id === mapFocusId);
    });
    marker.addTo(mapPins);
    mapMarkers.set(id, marker);
  });
}

// Balances move while the screen is up (socket pushes land in loadVendors), so
// the badges are patched in place. Deliberately not a rebuild: re-creating the
// markers mid-view would drop the focus ring and re-request every logo.
function refreshMapPins() {
  if (!spotsMap || !mapScreenOpen()) return;
  mapMarkers.forEach((marker, id) => {
    const v = allVendors.find((x) => String(x.vendorId) === id);
    if (!v) return;
    const el = marker.getElement();
    const mp = el?.querySelector('.mp');
    if (!mp) return;
    const pts = Number(v.balance ?? 0);
    let badge = mp.querySelector('.mp-badge');
    if (pts > 0) {
      if (!badge) {
        badge = document.createElement('span');
        badge.className = 'mp-badge';
        mp.appendChild(badge);
      }
      const next = shortPoints(pts);
      if (badge.textContent !== next) badge.textContent = next;
      // A badge created by this function (rather than by pinHtml) would
      // otherwise never get the ring, and a vendor can join a pool while the
      // map is open.
      badge.classList.toggle('is-shared', isPooled(v));
    } else if (badge) {
      badge.remove();
    }
    const where = poolWhereText(v);
    el.setAttribute('aria-label', `${v.name}, ${pts} points${where ? ` shared ${where}` : ''}`);
  });
  if (mapPinId) {
    const v = allVendors.find((x) => String(x.vendorId) === mapPinId);
    if (v) {
      $('map-pin-num').textContent = String(v.balance ?? 0);
      paintPinPool(v);
    }
  }
}

// The sheet's shared-purse line, in one place because two callers write it: the
// open, and the live patch above when a push lands while the sheet is up.
// Hidden (and emptied) for an unpooled vendor, which is every vendor today, so
// the sheet keeps exactly the height it has now. styles.css gives .map-pin-pool
// no display of its own, but carries the [hidden] display:none companion anyway
// (the rate line it was copied from left with migration-068): the day anyone adds one, an author display rule beats
// the hidden attribute and every unpooled spot gains a blank line in its sheet.
function paintPinPool(v) {
  const el = $('map-pin-pool');
  if (!el) return;
  const text = poolChipText(v);
  el.textContent = text;
  el.hidden = !text;
}

/* ---------- the note strip ---------- */

function paintMapNote(text) {
  const note = $('map-note');
  note.textContent = text;
  note.hidden = !text;
}

// The standing message ("2 spots aren't on the map yet"), which every transient
// one falls back to.
function setMapNote(text) {
  mapNoteBase = text;
  clearTimeout(mapNoteTimer);
  paintMapNote(text);
}

function flashMapNote(text) {
  clearTimeout(mapNoteTimer);
  paintMapNote(text);
  mapNoteTimer = setTimeout(() => paintMapNote(mapNoteBase), 5000);
}

/* ---------- the pin sheet ---------- */

function mapSheetHeight() {
  const sheet = $('map-pin-sheet');
  return sheet.hidden ? 0 : sheet.offsetHeight;
}

// The locate button and the OSM attribution both ride on this: the sheet's
// height depends on how far the address wraps, so it cannot be a constant in
// the stylesheet. The attribution is licence-required, so it gets moved out of
// the way rather than covered.
function syncMapSheetVar() {
  $('map-stage').style.setProperty('--map-sheet-h', `${mapSheetHeight()}px`);
}

function openPinSheet(vendorId, pan) {
  const id = String(vendorId);
  const v = allVendors.find((x) => String(x.vendorId) === id);
  if (!v) return;
  mapPinId = id;
  clearTimeout(mapSheetTimer);

  $('map-pin-name').textContent = v.name;
  $('map-pin-num').textContent = String(v.balance ?? 0);
  const addr = $('map-pin-address');
  addr.textContent = v.address ? `📍 ${shortAddress(v.address)}` : '';
  addr.hidden = !v.address;
  // The number right above this is the chain's when the spot is pooled, and the
  // sheet is the surface with room to say so in full.
  paintPinPool(v);
  // Directions need an address to hand to the platform's maps app; a vendor
  // pinned from coordinates alone gets the rewards button on its own.
  $('map-pin-dir').hidden = !v.address;
  const logo = $('map-pin-logo');
  logo.hidden = !v.hasLogo;
  logo.style.backgroundImage = v.hasLogo
    ? `url('/api/vendor-logo/${encodeURIComponent(v.vendorId)}')`
    : '';
  if (v.hasLogo) logo.setAttribute('aria-label', `${v.name} logo`);

  const sheet = $('map-pin-sheet');
  sheet.hidden = false;
  void sheet.offsetWidth;              // reflow so the slide-up transition runs
  sheet.classList.add('is-open');
  syncMapSheetVar();

  // Whichever pin is showing is the one that gets the ring, so tapping around
  // the map moves the highlight rather than leaving the original card's pin lit.
  setFocusPin(id);

  if (!pan) return;
  const marker = mapMarkers.get(id);
  if (marker) {
    spotsMap.panInside(marker.getLatLng(), {
      paddingTopLeft: [28, 28],
      paddingBottomRight: [28, mapSheetHeight() + 28],
    });
  }
}

function closePinSheet(instant = false) {
  const sheet = $('map-pin-sheet');
  mapPinId = null;
  // The sheet IS the selection, so putting it away drops the ring, the lift, and
  // the full-strength pin with it — whichever way it was closed (the X, a tap on
  // open map, Esc). Otherwise the map is left claiming a pin is selected with
  // nothing on screen to select it.
  setFocusPin(null);
  clearTimeout(mapSheetTimer);
  sheet.classList.remove('is-open');
  $('map-stage').style.setProperty('--map-sheet-h', '0px');
  if (instant) { sheet.hidden = true; return; }
  mapSheetTimer = setTimeout(() => {
    if (!sheet.classList.contains('is-open')) sheet.hidden = true;   // unless it reopened mid-slide
  }, 340);
}

// Move the ring (and the z-order) to `id`, or clear it with null.
function setFocusPin(id) {
  mapFocusId = id == null ? null : String(id);
  mapMarkers.forEach((marker, key) => {
    const mp = marker.getElement()?.querySelector('.mp');
    const on = key === mapFocusId;
    if (mp) mp.classList.toggle('is-focus', on);
    marker.setZIndexOffset(on ? 1000 : 0);
  });
}

/* ---------- open / close the screen ---------- */

function buildSpotsMap() {
  if (spotsMap) return;
  spotsMap = L.map('map-canvas', {
    maxZoom: MAP_MAX_ZOOM,
    zoomControl: true,
    // A wall, not a rubber band. At the default viscosity a flick sails past the
    // edge and springs back, which reads as the map being broken rather than
    // finite; 1 makes the boundary immovable.
    maxBoundsViscosity: 1,
    bounceAtZoomLimits: false,
    // The page kills the wheel-zoom gesture everywhere else (no-zoom.js), but
    // inside a map a wheel IS a zoom. no-zoom.js skips events over this element.
    scrollWheelZoom: true,
  });
  spotsMap.zoomControl.setPosition('topleft');
  spotsMap.attributionControl.setPosition('bottomleft');
  spotsMap.attributionControl.setPrefix('');   // drop the Leaflet flag, keep the licence

  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: MAP_MAX_ZOOM,
    // OSM's tile usage policy requires a Referer and its servers answer a request
    // without one with a 403 "Access blocked" tile. helmet sends the page as
    // Referrer-Policy: no-referrer, so each tile has to ask for one itself. This
    // sends the origin alone (https://we-rewards.com/), never the path or query.
    referrerPolicy: OSM_REFERRER_POLICY,
    // Required by the OpenStreetMap tile licence, and listed as a third party in
    // legal/student-privacy-policy.html. Do not remove this.
    attribution: '© <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener">OpenStreetMap</a>',
  }).addTo(spotsMap);

  mapPins = L.layerGroup().addTo(spotsMap);
  // Tapping the map itself (not a pin) puts the sheet away.
  spotsMap.on('click', () => closePinSheet());
  spotsMap.on('resize', onSpotsMapResize);
  spotsMap.on('locationfound', onMapLocationFound);
  spotsMap.on('locationerror', onMapLocationError);
}

// `focusId` null opens the whole set with nothing selected.
function openMapScreen(focusId = null) {
  const spots = mappableVendors();
  // Leaflet is same-origin and cached by the service worker, but if the script
  // did not make it we fall back to the behaviour the thumbnail used to have
  // rather than doing nothing at all.
  if (typeof L === 'undefined') {
    const v = focusId && allVendors.find((x) => String(x.vendorId) === String(focusId));
    if (v?.address) openMaps(v.address);
    return;
  }
  if (!spots.length || mapScreenOpen()) return;

  mapFocusId = focusId == null ? null : String(focusId);
  const ov = $('map-modal');
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');

  buildSpotsMap();
  // The container had no size until the line above un-hid it, so whatever
  // Leaflet measured on construction is stale. Everything below reads geometry.
  spotsMap.invalidateSize(false);
  buildMapPins(spots);

  // Sheet first, then frame: frameMap lifts the focused pin by half the sheet,
  // and it can only measure a sheet that is already laid out.
  if (mapFocusId) openPinSheet(mapFocusId, false);
  else closePinSheet(true);
  frameMap(spots, mapFocusId);

  const missing = allVendors.length - spots.length;
  setMapNote(missing > 0 ? `${missing} ${missing === 1 ? 'spot isn’t' : 'spots aren’t'} on the map yet` : '');
}

function closeMapScreen() {
  const ov = $('map-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;   // already closing/closed
  ov.classList.remove('is-open');
  stopMapLocate();
  closePinSheet(true);   // clears the focus ring too
  setMapNote('');
  setTimeout(() => {
    if (!ov.classList.contains('is-open')) ov.hidden = true;     // unless it reopened mid-slide
  }, 400);
}

// Hard reset, no animation — for sign-out, same reason as dropItemModal: the
// screen is a body-level sibling of #app, so hiding #app cannot hide it.
function dropMapScreen() {
  const ov = $('map-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  stopMapLocate();
  closePinSheet(true);
  setMapNote('');
  // The pins are the previous student's spots and balances. The map object
  // itself is kept — it is expensive to build and holds no personal data once
  // the layer is empty — but nothing of theirs may survive into the next
  // session, and the entry point goes with it until fresh balances land.
  mapPins?.clearLayers();
  mapMarkers.clear();
  mapFocusId = null;
  $('map-open-btn').hidden = true;
  $('vendor-map-cta').hidden = true;   // ...and the way in from a spot's screen
}

// Esc backs out one layer at a time: the sheet if it is up, otherwise the map.
function onMapEscape() {
  if (mapPinId) closePinSheet();
  else closeMapScreen();
}

function onMapPinOpenVendor() {
  const id = mapPinId;
  if (!id) return;
  closeMapScreen();
  openVendor(id);
}

// The other direction: from a spot's own screen up to its pin. The map is a
// body-level overlay above .tabbar, so it slides up OVER the spot screen and
// leaves it standing — closing the map drops the student back exactly where they
// were, with no pane to rebuild and no back-stack to keep.
function onShowVendorInMap() {
  if (vendor) openMapScreen(vendor.vendorId);
}

// The bottom nav's Map: the whole set, nothing selected, the same screen the
// Home pill opens. Unlike that pill it is on screen from the first paint
// (index.html says why), so it can be tapped while openMapScreen() has nothing
// to draw, and openMapScreen() returns silently then, which from a nav button
// reads as broken. So each of those cases says what it is instead.
function onNavMapTap() {
  if (typeof L === 'undefined') { mapNavToast('The map didn’t load'); return; }
  if (mappableVendors().length) { openMapScreen(null); return; }
  if (!vendorsLoaded) {
    mapNavToast('Loading your spots…');
    loadVendors();       // the retry after a failed load; a harmless duplicate while the first is still out
    return;
  }
  mapNavToast(allVendors.length ? 'No spots on the map yet' : 'No spots yet');
}

// The points pill, in its neutral colour. One copy at a time: a thumb tapping
// Map again while the first is still up would otherwise queue the same words
// for another two seconds per tap.
//
// The pill is not a live region (every points pill would talk over a screen
// reader if it were), so the words also go to #nav-map-status, or the button,
// announced as opening a dialog, would do nothing audible at all. Emptied
// first and set a beat later, so a second tap repeats the message.
function mapNavToast(text) {
  const sr = $('nav-map-status');
  sr.textContent = '';
  setTimeout(() => { sr.textContent = text; }, 50);
  if (toastShowing && $('points-toast').textContent === text) return;
  if (toastQueue.some((t) => t.text === text)) return;
  showToast(text, 'info');
}

function onMapPinDirections() {
  const v = mapPinId && allVendors.find((x) => String(x.vendorId) === mapPinId);
  if (v?.address) openMaps(v.address);
}

/* ---------- my location ----------
   Read on tap only, never on open, and never sent anywhere: the coordinates go
   from the browser straight into a marker on this student's own screen. See
   "Location on the Map" in legal/student-privacy-policy.html. */

function onMapLocateTap() {
  if (!spotsMap) return;
  const btn = $('map-locate');
  // Second tap on a dot we already have: put it away rather than re-prompting.
  if (mapMe) { stopMapLocate(); return; }
  btn.classList.add('is-busy');
  spotsMap.locate({ setView: false, enableHighAccuracy: true, timeout: 10000, maximumAge: 30000 });
}

function onMapLocationFound(e) {
  const btn = $('map-locate');
  btn.classList.remove('is-busy');
  btn.classList.add('is-on');
  if (!mapMe) {
    mapMe = L.marker(e.latlng, {
      // A 0x0 box: the dot and its halo are absolutely positioned children that
      // centre themselves on the anchor, so there is nothing to line up.
      icon: L.divIcon({
        className: 'map-me',
        html: '<span class="map-me-ring"></span><span class="map-me-dot"></span>',
        iconSize: [0, 0],
      }),
      interactive: false,
      keyboard: false,
      zIndexOffset: -500,        // never on top of a pin they are trying to tap
    }).addTo(spotsMap);
  } else {
    mapMe.setLatLng(e.latlng);
  }
  // Only chase them if they are inside the walled area. Pan to a student who is
  // home for the summer and the wall stops the map at a corner of campus with no
  // dot anywhere in sight, which looks like a bug.
  if (mapWall?.contains(e.latlng)) {
    spotsMap.panInside(e.latlng, {
      paddingTopLeft: [28, 28],
      paddingBottomRight: [28, mapSheetHeight() + 28],
    });
  } else {
    flashMapNote('You’re outside the map area, so the view stayed on your spots.');
  }
}

function onMapLocationError(e) {
  $('map-locate').classList.remove('is-busy');
  // code 1 is PERMISSION_DENIED — worth saying plainly, because the browser only
  // asks once and the fix is in settings, not in here.
  flashMapNote(e?.code === 1
    ? 'Location is off for this site. Turn it on in your browser settings.'
    : 'Couldn’t get your location. Try again in a moment.');
}

function stopMapLocate() {
  spotsMap?.stopLocate();
  if (mapMe) { mapMe.remove(); mapMe = null; }
  const btn = $('map-locate');
  btn.classList.remove('is-on', 'is-busy');
}

/* ---------- open / leave a vendor screen ---------- */

function onVendorTap(e) {
  const card = e.target.closest('.vendor-card');
  if (!card) return;
  // Three targets, three destinations. The map picture opens the in-app map on
  // this vendor's pin; the address line keeps its one tap to walking directions
  // in the platform's own maps app; the rest of the card opens the rewards
  // screen. Splitting the first two is why nobody loses the fast path out.
  if (e.target.closest('.vc-map')) {
    openMapScreen(card.dataset.id);
    return;
  }
  if (e.target.closest('.vc-address')) {
    const v = allVendors.find((x) => String(x.vendorId) === card.dataset.id);
    if (v?.address) openMaps(v.address);
    return;
  }
  openVendor(card.dataset.id);
}

/**
 * Open a spot's screen.
 *
 * The pane is an overlay on .tab-viewport (see index.html), so it slides in from
 * the right over WHICHEVER tab is showing and there is no tab to change. That
 * is the whole reason it was moved out of #tab-home: while it lived inside the
 * Home page it could only ever cover Home, so opening a spot from anywhere else
 * had to snap the track first — which meant either a visible flash of the Home
 * carousel, or no animation at all.
 *
 * `origin` is now advisory only, kept so the caller can say where the student
 * should end up if a future path needs to differ. Closing the pane simply
 * uncovers the tab that was underneath it, so the common case needs no bookkeeping.
 */
function openVendor(vendorId, origin) {
  const v = allVendors.find((x) => String(x.vendorId) === String(vendorId));
  if (!v) return;
  closeHub();     // the spot's own screen slides in over it — same story as setTab
  vendorOrigin = origin ?? activeTab;
  vendor = v;
  balanceReady = false;                       // paint the number instantly, no ticker
  $('pb-vendor').textContent = v.name.toUpperCase();
  renderVendorRate(v);
  syncVendorMapCta(v);
  renderItems();
  applyBalance(v.balance ?? 0);
  openVendorPane();
  // After the pane is shown, not before: it un-hides the pane, and the stamp
  // rows are measured against a card that has no width while #vendor is still
  // hidden. Nothing has painted between the two calls, so the block still
  // arrives with the screen rather than a frame late.
  renderPunchUi();
  loadSpotReviews(v);
}

/**
 * Leave the spot screen.
 *
 * The tab underneath never moved, so this is just the pane sliding back out —
 * a spot opened from Spots reveals Spots, one opened from Home reveals Home,
 * with no tab bookkeeping and no snap.
 */
function exitVendor(animate) {
  vendorOrigin = TAB.home;
  backToHome(animate);
}

/**
 * Tear the spot screen down and put the pane back where it started.
 *
 * `animate` slides it out to the right; without it the pane is parked instantly
 * (sign-out, an interrupting navigation, reduced motion).
 */
function backToHome(animate = false) {
  vendor = null;
  balanceReady = false;
  loadVendors();                              // refresh card balances on the way back
  closeVendorPane(animate);
  // The carousel keeps its scroll position while the pane is over it, so the
  // dots are re-read as soon as it is uncovered rather than waiting on the next
  // loadVendors() to land — that fetch can fail, and the pager would otherwise
  // sit on the wrong card until the user scrolled.
  dotsFromScroll();
}

/* ---------- the spot and History screens' slide ----------
   #vendor is an overlay on .tab-viewport now, not one of a pair of panes inside
   #tab-home, so this is a single element moving between translateX(100%) and 0.
   The old slidePanes/endPaneSlide pair drove two panes against a .home-sliding
   layout and is gone with them: it could only ever animate over the Home tab,
   because both panes lived on it. #history-screen is the same kind of overlay
   and slides through the same two functions (slidePaneIn / slidePaneOut).

   paneSlides holds each pane's in-flight settle, keyed by its id, so an
   interrupting navigation can cancel it rather than letting it fire against a
   pane it no longer describes. One per pane, because both can be moving at
   once: a spot opened from the map while History is still sliding in. */

/** Cut any in-flight slide on `pane` short. Leaves it wherever the caller puts it. */
function endPaneSlide(pane) {
  const slide = paneSlides[pane.id];
  if (!slide) return;
  delete paneSlides[pane.id];           // first, so a re-entrant call is a no-op
  clearTimeout(slide.timer);
  pane.removeEventListener('transitionend', slide.settle);
  pane.classList.remove('is-sliding');
}

/** True when the device asks for less motion (or can't be asked). */
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;

/* ---------- closing a card: fade, then fold it away ----------
   Every card a student can close in place goes through here: Home's student
   email nudge, the install banner (install-prompt.js, handed this at init),
   the nearby opt-in, and the deal-alerts opt-in in the hub. Flipping `hidden`
   made everything below jump up in a single frame. Now the card fades, then
   its height AND the space it was holding fold to zero, so what is below
   slides up into the gap, and only then is it really hidden. Its inline styles
   are put back afterwards, so it looks the way the stylesheet says if it ever
   comes back.

   The fold's distance is MEASURED, not assumed: the card is hidden for one
   synchronous layout to see where the next thing on the page will settle, and
   restored before anything paints. That covers flex gap, the no-flex-gap
   margin fallback (boot-guard.js), the card's own margins and a follower in a
   different container, with no special cases, and it is why the end of the
   fold and the real `hidden` land on the same pixel. So redraw anything else
   that changes in the same breath BEFORE calling this (syncDealAlertUi does
   its card last for that reason), and have any code that writes the card's
   `hidden` on its own leave it alone while `dataset.collapsing` is set, or it
   cuts the fade short.

   With reduced motion, or when the card is not on screen at all (a closed
   hub, a hidden app shell), it just hides, as it always did. The durations
   are local, not module constants: install-prompt.js is handed this during
   boot, before the rest of this file has run. */
function collapseAway(el, done) {
  const FADE_MS = 240;
  const FOLD_MS = 320;
  const end = () => { if (typeof done === 'function') done(); };
  if (!el || el.hidden) { end(); return; }
  if (el.dataset.collapsing) return;            // a second tap mid-fold: the first one finishes the job
  if (!el.getClientRects().length || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    el.hidden = true;
    end();
    return;
  }
  el.dataset.collapsing = '1';

  // Where the card's leaving shows: the top of the next thing in flow after
  // it, or, when it is the last thing in its container, that container's
  // bottom edge. Never looked for past an overlay (a fixed or absolute
  // ancestor, like the hub): nothing outside one moves when something inside
  // it does. Overlays among the siblings are skipped for the same reason.
  let follower = null;
  for (let node = el; node && node !== document.body && !follower; node = node.parentElement) {
    for (let sib = node.nextElementSibling; sib; sib = sib.nextElementSibling) {
      const pos = getComputedStyle(sib).position;
      if (pos !== 'absolute' && pos !== 'fixed' && sib.getClientRects().length) { follower = sib; break; }
    }
    const up = node.parentElement;
    if (!follower && (!up || /^(absolute|fixed)$/.test(getComputedStyle(up).position))) break;
  }
  const anchor = follower ?? el.parentElement;
  const read = () => (anchor ? anchor.getBoundingClientRect()[follower ? 'top' : 'bottom'] : 0);

  // The props this touches, as they were, so they can be put back exactly.
  const PROPS = ['transition', 'opacity', 'transform', 'overflow', 'height', 'minHeight',
    'paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth', 'marginBottom'];
  const saved = PROPS.map((p) => el.style[p]);
  const restore = () => { PROPS.forEach((p, i) => { el.style[p] = saved[i]; }); };
  const finish = () => {
    el.hidden = true;
    restore();
    delete el.dataset.collapsing;
    end();
  };

  // Solve the fold's end state before anything paints. `goal` is where the
  // anchor settles once the card is really gone; then the folded state is
  // applied for real and its bottom margin corrected until the anchor lands
  // there too. Measured, not computed, because block layout collapses a card's
  // margins with its neighbours' and that bends the arithmetic: the nearby
  // opt-in folded 2px short on the arithmetic alone and then jumped. Covers
  // flex gap and the no-flex-gap margin fallback (boot-guard.js) the same way.
  const height = el.getBoundingClientRect().height;
  const marginBottom = parseFloat(getComputedStyle(el).marginBottom) || 0;
  const start = read();
  el.hidden = true;
  const goal = read();
  el.hidden = false;
  el.style.overflow = 'hidden';
  el.style.minHeight = '0px';
  el.style.height = '0px';
  el.style.paddingTop = '0px';
  el.style.paddingBottom = '0px';
  el.style.borderTopWidth = '0px';
  el.style.borderBottomWidth = '0px';
  let endMargin = marginBottom - (start - goal - height);       // the arithmetic's guess...
  for (let i = 0; i < 2; i++) {                                 // ...then checked and corrected
    el.style.marginBottom = `${endMargin}px`;
    const miss = read() - goal;
    if (Math.abs(miss) < 0.25) break;
    endMargin -= miss;
  }
  restore();                                    // back to exactly as it was; nothing has painted

  // 1. Fade, with a slight shrink so it reads as going away, not blinking out.
  void el.offsetWidth;                          // the un-hide above must not be what the fade starts from
  el.style.transition = `opacity ${FADE_MS}ms ease, transform ${FADE_MS}ms ease`;
  el.style.opacity = '0';
  el.style.transform = 'scale(0.97)';

  // 2. Fold: pin the current height, then take it, the padding and the space
  // it held to zero together, so the content below glides up.
  setTimeout(() => {
    if (el.hidden) { finish(); return; }        // something else already took it down
    const cs = getComputedStyle(el);
    const px = (v) => parseFloat(v) || 0;
    el.style.overflow = 'hidden';
    el.style.minHeight = '0px';
    el.style.height = `${height}px`;
    el.style.marginBottom = `${marginBottom}px`;
    // Borders do not fold smoothly: Chrome draws any width between 0 and 1px as
    // a whole pixel, so a 3px border animating to 0 parks at 1px until the last
    // frame (measured: the nearby opt-in sat 2px short, its height floored at
    // its two borders, then jumped when hidden). The card is invisible by now,
    // so trade its top and bottom borders for the same padding, which leaves
    // its size alone, and fold the padding instead.
    el.style.paddingTop = `${px(cs.paddingTop) + px(cs.borderTopWidth)}px`;
    el.style.paddingBottom = `${px(cs.paddingBottom) + px(cs.borderBottomWidth)}px`;
    el.style.borderTopWidth = '0px';
    el.style.borderBottomWidth = '0px';
    void el.offsetWidth;
    el.style.transition = [
      `opacity ${FADE_MS}ms ease`, `transform ${FADE_MS}ms ease`,
      `height ${FOLD_MS}ms ease`, `padding ${FOLD_MS}ms ease`, `margin-bottom ${FOLD_MS}ms ease`,
    ].join(', ');
    el.style.height = '0px';
    el.style.paddingTop = '0px';
    el.style.paddingBottom = '0px';
    el.style.marginBottom = `${endMargin}px`;
    // Hidden when the height has actually arrived, not when a timer guesses it
    // has: the transition starts a frame after the style change, so a bare
    // FOLD_MS timer fired with the last sliver still to go. The timer stays as
    // the fallback, for when no transitionend comes (a backgrounded tab).
    let settled = false;
    const onEnd = (e) => { if (e.target === el && e.propertyName === 'height') settle(); };
    const settle = () => {
      if (settled) return;
      settled = true;
      el.removeEventListener('transitionend', onEnd);
      finish();
    };
    el.addEventListener('transitionend', onEnd);
    setTimeout(settle, FOLD_MS + 100);
  }, FADE_MS);
}

/** Slide the spot screen in from the right over whatever tab is showing. */
function openVendorPane() {
  slidePaneIn($('vendor'));
}

/** Slide it back out to the right, or park it instantly. */
function closeVendorPane(animate = true) {
  slidePaneOut($('vendor'), animate);
}

/** Slide an overlay screen (#vendor, #history-screen) in from the right. */
function slidePaneIn(pane) {
  endPaneSlide(pane);
  pane.hidden = false;
  pane.scrollTop = 0;

  // Already standing where it is going. "Show in map" made this ordinary: open a
  // spot, open the map on its pin, tap View rewards — openVendor runs against a
  // pane that never left. Re-running the slide would park it off the right edge
  // for a frame and drag it back in, which reads as a flicker behind the map
  // sliding down. The content swap the caller did is the whole job here.
  if (pane.classList.contains('is-open')) return;

  if (reducedMotion()) { pane.classList.add('is-open'); return; }

  // Two frames' worth of care: the pane was display:none a moment ago, so it has
  // no layout yet and a transform set now would be its FIRST computed value —
  // there would be nothing to transition from. Force layout while it is still
  // parked at translateX(100%), then flip the class.
  pane.classList.remove('is-open');
  void pane.offsetWidth;
  pane.classList.add('is-sliding', 'is-open');

  const settle = (e) => {
    if (e && e.target !== pane) return;   // ignore transitions bubbling from children
    endPaneSlide(pane);
  };
  paneSlides[pane.id] = { settle, timer: setTimeout(settle, 420) };  // timer: if transitionend never fires
  pane.addEventListener('transitionend', settle);
}

/** Slide an overlay screen back out to the right, or park it instantly. */
function slidePaneOut(pane, animate = true) {
  endPaneSlide(pane);
  pane.classList.remove('is-dragging');

  if (!animate || reducedMotion()) {
    pane.classList.remove('is-open', 'is-sliding');
    pane.style.transform = '';
    pane.hidden = true;
    return;
  }

  // A drag may have left an inline transform mid-way; clearing it lets the
  // class-driven translateX(100%) be what the transition runs to.
  pane.style.transform = '';
  pane.classList.add('is-sliding');
  pane.classList.remove('is-open');

  const settle = (e) => {
    if (e && e.target !== pane) return;
    endPaneSlide(pane);
    pane.hidden = true;                   // only once it is actually off-screen
  };
  paneSlides[pane.id] = { settle, timer: setTimeout(settle, 420) };
  pane.addEventListener('transitionend', settle);
}

// Back arrow: the spot screen slides out to the right, revealing the tab that
// was underneath it all along — Home, Spots, wherever it was opened from.
function backToHomeSlide() {
  backToHome(true);
}

/* ---------- live balance: socket push + ticker + notification ---------- */

// The server pushes a { vendorId, balance } event the instant a vendor awards
// or redeems, so the meter updates live with no polling. The socket.io client
// is served by our own server at /socket.io/socket.io.js.
//
// Not every 'balance' push names a vendor, though: community points are not
// tied to a spot, so the paths that only move THAT pool emit { community: N }
// with no vendorId — pushCommunityBalance and the email-link bonus in
// src/routes/student.js, the operator's Give in src/routes/admin.js, and the
// account merge, which adds refresh: true. The listener handles that shape
// first — see the note on the guard below.
function connectSocket() {
  if (!socket) {
    socket = io({ autoConnect: false, auth: (cb) => cb({ token: currentToken }) });
    socket.on('balance', (payload) => {
      // A push with no vendorId is NOT malformed — it is the community pool
      // moving on its own, which is the only kind of earn that belongs to no
      // spot. FOUR server paths send it, and they do not all send the same
      // fields. Each is cited BY SYMBOL — function or route — and not by line,
      // because student.js and admin.js both grew by hundreds of lines in this
      // change set, which walked the line numbers that used to be here onto
      // unrelated statements. Same reason src/lib/student-email.js cites
      // sendEmail's RECIPIENT_FIELD_RE branch by name:
      //   • pushCommunityBalance() in src/routes/student.js — { community: N }.
      //     A referral now pays the referrer as well as the new student
      //     (migration-058) and the referrer is not the one who made the
      //     request, which is why it exists as its own function.
      //   • the email-link bonus — { community: N }. Emitted by
      //     POST /api/me/student-email/verify (src/routes/student.js), in the
      //     "no student account to merge" half, after payLinkBonus pays.
      //   • an operator pressing Give — { community: N }. Emitted by
      //     POST /api/admin/grants (src/routes/admin.js), after
      //     grant_community_points returns the new balance.
      //   • the ACCOUNT MERGE, POST /api/me/student-email/merge
      //     (src/routes/student.js) — { community: N, refresh: true }. The odd
      //     one out, handled below.
    //
      // This has to run BEFORE the vendorId guard, and until it did, every one
      // of those pushes was dropped on the floor: the points were in the
      // database, but the counter on Home sat at its old number until the next
      // reconnect or home load, so a student who told a friend to use their
      // code watched nothing happen.
    //
      // Repaint the same way the vendor-scoped path below does — straight into
      // setCommunityPoints, which tickers the Home card and needs no
      // screen check (see its own note: that card is the one place this number
      // appears, and it is on-screen whenever points land). A push that somehow
      // arrives without the number still means "your pool changed", so fall
      // back to a re-read rather than ignoring it.
    //
      // An event carrying no payload at all is the one shape that still leaves
      // without doing anything: there is nothing to paint and nothing to
      // re-read, and it must not cost a fetch.
    //
      // refresh: true means "a number is not enough". Only the merge sends it,
      // and a merge moved far more than the community pool: per-spot balances
      // were SUMMED, punches and transactions were reparented and the tier
      // snapshot recomputed — all of it in POST /api/me/student-email/merge
      // (src/routes/student.js), named rather than numbered for the reason
      // above. The tab that pressed Confirm repaints itself in finishLink();
      // this flag is for the student's OTHER open sessions, which emitBalance
      // reaches by user id and which would otherwise keep showing pre-merge
      // per-spot numbers until a reload. So do what finishLink does, plus the
      // history reload the vendor-scoped path below does for the same reason —
      // a merge is a pile of new activity rows.
      if (!payload) return;
      if (!payload.vendorId) {
        if (payload.community != null) setCommunityPoints(payload.community);
        else loadCommunity();
        if (payload.refresh) {
          void loadStudentEmail();              // the address is linked now
          void loadVendors();                   // summed balances + any spots gained
          loadTier();                           // the snapshot the merge recomputed
          if (historyLoaded) loadHistory();     // the transactions it reparented
        }
        return;
      }
      const next = payload.balance ?? 0;
      // One shared purse changing is ONE event that has to repaint every spot
      // spending from it, not one event per spot: the server sends the sibling
      // list (itself always included, so an unpooled vendor is exactly
      // [vendorId] and this loop runs once) instead of firing three pushes,
      // which would fire three "+50 pts" toasts for a single purchase.
      // Everything after the loop still runs exactly once, for the same reason.
      const ids = payload.poolVendorIds ?? [payload.vendorId];
      // prev is read BEFORE the loop writes, and off the vendor the event names
      // — the gain it feeds InstallPrompt is one earn, not one per sibling.
      const v = allVendors.find((x) => x.vendorId === payload.vendorId);
      const prev = v ? (v.balance ?? 0) : 0;
      let hitOpen = false;
      ids.forEach((id) => {
        const sib = allVendors.find((x) => x.vendorId === id);
        if (sib) sib.balance = next;
        patchVendorCard(id, next);                                   // live-update the home card
        if (vendor && vendor.vendorId === id) hitOpen = true;
      });
      if (hitOpen) applyBalance(next);                               // and the open meter
      // ...and Home's reward card, which reads the balances just written. A
      // regular's earn is the common case here and does NOT reach
      // renderVendors() (applyVisitLocally below returns early when nothing
      // about their visits changed), so without this "Closest reward: 20 pts
      // to Free Coffee" stayed up after they had earned it.
      refreshHomeRewards();
      // ...and the Recent row, when this event was the student turning up
      // somewhere. `visit` is the server's own word for that (see emitBalance
      // in src/lib/realtime.js) — a community-points move fires this same event
      // and is deliberately NOT one, so the flag is what tells them apart on a
      // device that did not make the move. Origin only, never the siblings.
      if (payload.visit) applyVisitLocally(payload.vendorId);
      // An award, a redeem or a receipt just landed at this spot: ask how it
      // was (migration-066), once whatever is on screen has finished. A review
      // credit itself carries no `visit`, so it can never prompt for another.
      if (payload.visit) queueReviewPrompt(payload.vendorId, next > prev ? 'earn' : 'redeem');
      // The counter just scanned the earn code and the points are in, so the
      // code has done its job: take the student off it. Only for an earn (a
      // visit that raised the balance), never a redemption, a review credit or
      // a community-points move. Ahead of the install nudge below, which would
      // otherwise wait behind the sheet like the review prompt above does.
      if (payload.visit && next > prev && !payload.review) closeEarnSheetOnEarn(next - prev, v, hitOpen);
      // A gain here is a scan landing → install triggers 2 (near a reward
      // threshold) and 4 (first points earned). `v` carries the vendor's rewards
      // so the hook can decide "within 1 visit". Redemptions (a drop) are handled
      // in applyBalance, which knows the code sheet was open.
      // Not for a review credit (migration-066): it is not a purchase, and the
      // sheet thanking them for the review is still up when it lands.
      if (next > prev && !payload.review) {
        InstallPrompt.onPointsEarned({ vendor: v, prevBalance: prev, newBalance: next, earned: next - prev });
      }
      loadTier();                             // an earn just landed — score may have moved
      // The community mint (50% since migration-068) rides along on the same push (community-points.md
      // step 3), so honour it the moment the field appears; until then fall back
      // to a re-read. Neither does anything visible before the mint path exists.
      if (payload.community != null) setCommunityPoints(payload.community);
      else loadCommunity();
      if (historyLoaded) loadHistory();       // ...and it's a new activity row
    });
    // Visit pushes (migration-029). EVERY event carries the new count: a punch
    // from another device, a counter redemption, or an undo restoring visits.
    // Patch locally for instant feedback, then let loadVendors() confirm.
    socket.on('punch', (payload) => {
      if (!payload?.vendorId) return;
      const v = allVendors.find((x) => x.vendorId === payload.vendorId);
      if (v?.punch && payload.visits != null) v.punch.visits = payload.visits;
      // A scanned visit is activity here, the same as a sale — so the Recent
      // row takes the spot now rather than a loadVendors() round trip later.
      // Flagged rather than assumed: this event also fires for an undo putting
      // forfeited visits back, which is not somewhere the student just was.
      if (payload.visit) applyVisitLocally(payload.vendorId);
      if (vendor && vendor.vendorId === payload.vendorId) {
        renderPunchUi();
        // Visits changed, so every reward's lock state may have too.
        document.querySelectorAll('.item-card').forEach(decorateCard);
      }
      if (payload.redeemed) {
        // A visits redemption also pushes `balance` with `visit`, so this is
        // the belt to that brace for a socket that only delivered this one.
        queueReviewPrompt(payload.vendorId, 'redeem');
        punchToast(`🎉 Redeemed${payload.reward ? ` · ${payload.reward}` : ''}`);
        if (!$('punch-modal').hidden) closePunchModal();
        if (!$('item-modal').hidden) closeItemModal();
      }
      loadVendors();
    });
    // A vendor queued a deal aimed at us (migration-032). This fires at
    // CREATION, not at delivery, so the list is current the moment it exists —
    // whether or not a notification is ever allowed or sent. It is also why the
    // server skips pushing to students whose app is open: this already told us.
    socket.on('deal', () => loadDeals());
    // Catch up on (re)connect in case an update landed while we were offline.
    socket.on('connect', () => { loadVendors(); loadTier(); loadCommunity(); loadDeals(); reportVisibility(); });
  }
  if (!socket.connected) socket.connect();
}

// Foreground/background, so the campaign worker can skip students who are
// looking at the app rather than spending one of their two daily notification
// slots to tell them something they can already see.
function reportVisibility() {
  if (socket?.connected) socket.emit('visible', !document.hidden);
}

function disconnectSocket() {
  if (socket) socket.disconnect();
}

// Update the balance everywhere. After the first load, a change animates the
// meter and pops a toast so gains/losses register live.
function applyBalance(next) {
  const prev = balance;
  if (next === prev && balanceReady) return;   // no change — nothing to do
  balance = next;
  document.querySelectorAll('.item-card').forEach(decorateCard); // live lock/unlock

  if (!balanceReady) {              // first paint: just show it, no ticker/toast
    balanceReady = true;
    $('pb-balance').textContent = next;
    return;
  }
  tickTo($('pb-balance'), prev, next);
  notifyPoints(next - prev);

  // A drop while the sheet is showing a code means this redemption just went
  // through — close the card (after a beat so the "Redeemed" toast registers).
  if (next < prev && !$('item-modal').hidden && !$('item-code').hidden) {
    // Funnel close. Paired with redeem_code_shown this is the number the whole
    // exercise is for: how many shown codes a counter actually consumes.
    track('redeem_confirmed', {
      secondsToConfirm: redeemShownAt ? Math.round((Date.now() - redeemShownAt) / 1000) : null,
      paidWith: redeemPaidWith ?? 'points',
    });
    setTimeout(closeItemModal, 1000);
    // Trigger 1: first successful redemption. The hook waits ~1.5s so the nudge
    // lands after the success toast + card-close animation, not during them.
    InstallPrompt.onRedemption();
  }
}

// Count an element from one value to another (eased, capped at 1s). The frame id
// is keyed per element so the vendor meter and the community counter — which can
// move on the same push — don't cancel each other's animation.
function tickTo(el, from, to) {
  cancelAnimationFrame(tickRaf.get(el) ?? 0);
  if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = to;
    return;
  }
  const start = performance.now();
  const dur = Math.min(1000, 300 + Math.abs(to - from) * 3);
  const step = (now) => {
    const p = Math.min(1, (now - start) / dur);
    const eased = 1 - Math.pow(1 - p, 3);
    el.textContent = Math.round(from + (to - from) * eased);
    if (p < 1) tickRaf.set(el, requestAnimationFrame(step));
    else el.textContent = to;
  };
  tickRaf.set(el, requestAnimationFrame(step));
}

// Pop a pill + bump/flash the meter: green for points added, amber for redeemed.
function notifyPoints(delta) {
  const gain = delta > 0;

  showToast(
    gain ? `✨  +${delta} pts` : `🎉  Redeemed · ${Math.abs(delta)} pts`,
    gain ? 'gain' : 'lose'
  );

  const pts = document.querySelector('.pb-points');
  pts.classList.remove('is-bump');
  void pts.offsetWidth;                       // restart the animation
  pts.classList.add('is-bump', gain ? 'gain' : 'lose');
  setTimeout(() => pts.classList.remove('gain', 'lose'), 900);
}

function renderItems() {
  const wrap = $('items');

  // Remove previously rendered live cards (keep placeholders where they are)
  wrap.querySelectorAll('.item-card.live').forEach((el) => el.remove());

  // Live items from the vendor's ITEMS tab, cheapest first.
  // A visits-only reward at a spot with punch cards OFF is unreachable, so it
  // is dropped rather than rendered as a permanently locked card.
  const live = (vendor?.rewards ?? [])
    .filter((r) => r.cost_in_points != null || vendor?.punch?.enabled)
    .slice()
    .sort(rewardOrder);

  live.forEach((r) => {
    const card = document.createElement('button');
    card.className = 'item-card live';
    card.dataset.id = r.id;
    card.dataset.title = r.title;
    // Two independent prices, either of which may be absent. Empty string (not
    // the string "null") so Number() never yields NaN downstream.
    card.dataset.costPoints = r.cost_in_points ?? '';
    card.dataset.costVisits = r.cost_in_visits ?? '';
    // A once-per-student free item (migration-067). The server already leaves
    // one this student has used out of the list, so this only changes wording.
    if (r.once_per_student) card.dataset.once = '1';
    card.dataset.emoji = r.emoji || '🎁';
    wrap.appendChild(card);
  });

  // Decorate every card (placeholders included) with the same inner layout + lock state
  wrap.querySelectorAll('.item-card').forEach(decorateCard);

  const total = wrap.querySelectorAll('.item-card').length;
  $('items-empty').hidden = total > 0;
}

// Cheapest first across two currencies. A visit is worth far more than a point
// (one a night, versus points per dollar), so visits are weighted before they
// are compared; absent prices sort last instead of poisoning the sort with NaN.
// The visit price only counts when it is actually on show: with punch cards off
// it is hidden everywhere else, so ranking by it would order the list by a
// number the student cannot see.
function rewardOrder(a, b) {
  const visitsOn = Boolean(vendor?.punch?.enabled);
  const key = (r) => Math.min(
    r.cost_in_points ?? Infinity,
    (visitsOn ? (r.cost_in_visits ?? Infinity) : Infinity) * 100
  );
  return key(a) - key(b);
}

// The single affordability read, shared by the row and the sheet so the two can
// never disagree. `balance` is the open vendor's points; visits come off the
// vendor's counter and only count while punch cards are on.
function affordability(card) {
  const pts = card.dataset.costPoints === '' || card.dataset.costPoints == null
    ? null : Number(card.dataset.costPoints);
  const vis = card.dataset.costVisits === '' || card.dataset.costVisits == null
    ? null : Number(card.dataset.costVisits);
  const visitsOn = Boolean(vendor?.punch?.enabled);
  const visits = vendor?.punch?.visits ?? 0;
  return {
    pts, vis, visitsOn, visits,
    byPoints: pts != null && balance >= pts,
    byVisits: visitsOn && vis != null && visits >= vis,
  };
}

// "50 pts / 5 visits", or just the half that exists. 0 points is a free item
// (migration-067), which never has a visit price.
function priceBits(a) {
  const bits = [];
  if (a.pts === 0) bits.push('Free');
  else if (a.pts != null) bits.push(`${a.pts} pts`);
  if (a.vis != null && a.visitsOn) bits.push(`${a.vis} visits`);
  return bits;
}

function decorateCard(card) {
  const a = affordability(card);
  const ready = a.byPoints || a.byVisits;
  card.classList.toggle('locked', !ready);

  // Per-currency shortfall: never say "pts" for a reward sold only in visits.
  const gaps = [];
  // A bare "20 pts to go" is read as "to go HERE". On a pooled spot the
  // shortfall is against the chain's purse, so those 20 can be earned at any of
  // its counters and the line says where. '' for an unpooled vendor, which
  // leaves the original sentence untouched.
  const anySpot = poolAnySpotText(vendor);
  if (a.pts != null && !a.byPoints) {
    gaps.push(anySpot
      ? `${a.pts - balance} pts to go, earn at ${anySpot}`
      : `${a.pts - balance} pts to go`);
  }
  if (a.vis != null && a.visitsOn && !a.byVisits) gaps.push(`${a.vis - a.visits} visits to go`);

  // The prices stack in their own right-hand column rather than running on one
  // line, so a long title has somewhere to give (it ellipsises) and two prices
  // never push the row past the card edge.
  // join() puts the dot only BETWEEN the two lines, so a single-price reward
  // gets no stray separator.
  const prices = priceBits(a)
    .map((b) => `<span class="ic-cost-line">${escapeHtml(b)}</span>`)
    .join('<span class="ic-cost-dot" aria-hidden="true">•</span>');
  card.innerHTML = `
    <span class="ic-emoji">${escapeHtml(card.dataset.emoji || '🎁')}</span>
    <span class="ic-body">
      <span class="ic-title">${escapeHtml(card.dataset.title)}</span>
      <p class="ic-status">${ready ? 'Ready to redeem ✓' : escapeHtml(gaps.join(' or '))}</p>
    </span>
    <span class="ic-cost">${prices}</span>`;
}

/* ---------- item detail modal ---------- */

function onItemTap(e) {
  const card = e.target.closest('.item-card');
  if (!card) return;
  const a = affordability(card);
  selectedItem = {
    id: card.dataset.id ?? null,
    title: card.dataset.title,
    emoji: card.dataset.emoji || '🎁',
    pts: a.pts,
    vis: a.vis,
  };

  const bits = priceBits(a);
  $('item-emoji').textContent = selectedItem.emoji;
  $('item-title').textContent = selectedItem.title;
  $('item-cost').textContent = bits.join(' / ');
  // A screen reader would otherwise announce the slash: "50 pts slash 5 visits".
  $('item-cost').setAttribute('aria-label', bits.join(' or '));
  // "Redeem at X." on its own reads as "and nowhere else", which is wrong for a
  // pooled spot: the points it just showed are the chain's, so the sheet has to
  // say the reward's price comes out of a purse the siblings share.
  const anySpot = poolAnySpotText(vendor);
  const free = a.pts === 0;
  // A free item spends no points, so the pooled "these points work at" line
  // has nothing to explain; what it needs instead is how often it can be had.
  $('item-desc').textContent = free
    ? `Redeem at ${vendor?.name ?? 'this spot'}. ${card.dataset.once === '1' ? 'One per student.' : 'Free every visit.'}`
    : anySpot
      ? `Redeem at ${vendor?.name ?? 'this spot'}. These points work at ${anySpot}.`
      : `Redeem at ${vendor?.name ?? 'this spot'}.`;

  // The buttons carry the user's own wording, so the numbers live here instead
  // of vanishing with the old disabled-button state.
  const status = $('item-status');
  status.textContent = `You have ${balance} pts${a.visitsOn ? ` · ${a.visits} visits` : ''}`;
  status.className = (a.byPoints || a.byVisits) ? 'detail-status ok' : 'detail-status locked';

  $('item-redeem').hidden = !a.byPoints;
  $('item-redeem').disabled = false;
  $('item-redeem').textContent = free ? 'Redeem for free' : 'Redeem with points';
  $('item-redeem-visits').hidden = !a.byVisits;
  $('item-redeem-visits').disabled = false;
  $('item-notready').hidden = a.byPoints || a.byVisits;
  // The row under the finger already computed the exact shortfall (decorateCard,
  // which also handles the pooled "earn at any of them" wording), so the sheet
  // reads it back rather than deriving it a second time and risking a different
  // sentence. Only when short: a ready card's status line says "Ready to redeem".
  if (!(a.byPoints || a.byVisits)) {
    const gap = card.querySelector('.ic-status')?.textContent?.trim();
    if (gap) $('item-notready-sub').textContent = gap;
  }

  // Only warn when there is actually surplus to lose: spending exactly what you
  // have forfeits nothing.
  // Names the action, not just the cost: with a points button beside it, a bare
  // "Uses all 12 of your visits" reads as if either button would burn them.
  const surplus = a.byVisits && a.visits > a.vis;
  $('item-forfeit').hidden = !surplus;
  if (surplus) $('item-forfeit').textContent = `Redeeming with visits uses all ${a.visits} of your visits`;

  // fresh open: hide any prior code, then slide up
  clearInterval(redeemCountdown);
  redeemCountdown = null;
  $('item-code').hidden = true;
  $('item-expired').hidden = true;
  $('item-renew').hidden = true;
  openSheet();
  // Funnel step 1. `affordable` is what makes the rest readable: a sheet opened
  // on a reward they cannot afford yet is not a redemption that failed.
  track('reward_sheet_opened', {
    vendorId: vendor?.vendorId ?? null,
    rewardId: selectedItem.id,
    affordable: a.byPoints || a.byVisits,
  });
}

function openSheet() {
  const overlay = $('item-modal');
  overlay.hidden = false;
  void overlay.offsetWidth;          // reflow so the slide-up transition runs
  overlay.classList.add('is-open');
}

function closeItemModal() {
  const overlay = $('item-modal');
  if (overlay.hidden || !overlay.classList.contains('is-open')) return; // already closing/closed
  overlay.classList.remove('is-open'); // slide the card down + fade the backdrop
  clearInterval(redeemCountdown);
  redeemCountdown = null;
  setTimeout(() => {
    overlay.hidden = true;
    // Every node onItemTap can flip has to be reset here, or state leaks into
    // the next open. onItemTap decides visibility from scratch, so both buttons
    // start hidden rather than shown.
    $('item-redeem').hidden = true;
    $('item-redeem').disabled = false;
    $('item-redeem-visits').hidden = true;
    $('item-redeem-visits').disabled = false;
    $('item-notready').hidden = true;
    $('item-forfeit').hidden = true;
    $('item-code').hidden = true;
    $('item-expired').hidden = true;
    $('item-renew').hidden = true;
    $('item-renew').disabled = false;
    selectedItem = null;
    loadVendors();                     // balance may have changed while open
  }, 360);
}

// Hard reset, no animation — for sign-out (same reason as dropEarnSheet). The
// sheet is a body-level sibling of #app, so hiding #app cannot hide it, and it
// may be showing a live code whose countdown would keep ticking on the landing
// page. Deliberately NOT closeItemModal: that animates for 360ms and then calls
// loadVendors() with a token we no longer have.
function dropItemModal() {
  const ov = $('item-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  clearInterval(redeemCountdown);
  redeemCountdown = null;
  $('item-redeem').hidden = true;
  $('item-redeem').disabled = false;
  $('item-redeem-visits').hidden = true;
  $('item-redeem-visits').disabled = false;
  $('item-notready').hidden = true;
  $('item-forfeit').hidden = true;
  $('item-code').hidden = true;
  $('item-expired').hidden = true;
  $('item-renew').hidden = true;
  $('item-renew').disabled = false;
  selectedItem = null;
}

/* ---------- redemption code ---------- */

async function onRedeemTap(paidWith = 'points') {
  if (!selectedItem || !vendor) return false;
  // Held for renewRedemptionCode, which has no other way to know which of the
  // two buttons produced the code that just lapsed.
  redeemPaidWith = paidWith;
  track('redeem_tapped', { vendorId: vendor.vendorId, rewardId: selectedItem.id, paidWith });
  // Both buttons go down: whichever currency wins, the other code is invalidated
  // server-side (one live code per student per vendor across both).
  $('item-redeem').disabled = true;
  $('item-redeem-visits').disabled = true;
  try {
    const res = await authFetch('/api/me/redeem-code', {
      method: 'POST',
      body: JSON.stringify({ vendorId: vendor.vendorId, rewardId: selectedItem.id, paidWith }),
    });
    const data = await res.json();
    if (!res.ok) {
      $('item-status').textContent = data.message || 'Couldn’t start redemption, try again.';
      $('item-status').className = 'detail-status locked';
      $('item-redeem').disabled = false;
      $('item-redeem-visits').disabled = false;
      track('redeem_failed', { error: data.error || String(res.status) });
      return false;
    }
    // Still `?? 120` deliberately, even though the server now sends 300: an
    // unknown TTL has to be assumed SHORT. Guessing long would paint a countdown
    // that outlives the code and send a student to the counter holding a number
    // the terminal has already forgotten.
    showRedemptionCode(data.code, data.ttlSeconds ?? 120);
    return true;
  } catch {
    $('item-status').textContent = 'No connection, try again.';
    $('item-redeem').disabled = false;
    $('item-redeem-visits').disabled = false;
    track('redeem_failed', { error: 'NETWORK' });
    return false;
  }
}

/**
 * Mint a replacement for a code that ran out, from the same currency as the one
 * it replaces.
 *
 * Takes the expired block down FIRST so there is no frame where the student sees
 * "that code ran out" above a live QR, and puts it back if the mint fails --
 * otherwise a failed renew leaves the sheet with no affordance at all, which is
 * the dead end this whole block exists to remove.
 */
async function renewRedemptionCode() {
  track('redeem_code_renewed', { paidWith: redeemPaidWith ?? 'points' });
  $('item-renew').disabled = true;
  $('item-expired').hidden = true;
  $('item-renew').hidden = true;
  const ok = await onRedeemTap(redeemPaidWith ?? 'points');
  $('item-renew').disabled = false;
  if (!ok) {
    $('item-expired').hidden = false;
    $('item-renew').hidden = false;
  }
}

/* Replace the Redeem button, in place, with the live QR + code + a countdown. */
function showRedemptionCode(code, seconds) {
  // The sheet can be gone by the time the mint lands: closeItemModal resets its
  // contents 360ms after the tap, and a slow network (or a second mint from the
  // renew button) can easily outlast that. Painting anyway would un-hide
  // #item-code inside a closed sheet and, worse, arm a countdown that nothing on
  // screen owns — it would tick until the next open happened to clear it. The
  // code itself is not lost by returning here: it stays live server-side for its
  // full TTL, and create_redeem_code replaces it on the next tap either way.
  const ov = $('item-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  // All three of the pre-code affordances go, or one would sit live beside the QR.
  $('item-redeem').hidden = true;
  $('item-redeem-visits').hidden = true;
  $('item-notready').hidden = true;
  $('item-forfeit').hidden = true;
  // A renewed code lands here too, so the expired block has to come down.
  $('item-expired').hidden = true;
  $('item-renew').hidden = true;
  // Names the staff action, because the student is the one who has to prompt a
  // cashier who has not done this before. (No em dash: repo copy rule.)
  $('item-status').textContent = 'Show this at the counter. Staff scan it on their terminal.';
  $('item-status').className = 'detail-status ok';
  $('item-code-value').textContent = code;
  try {
    drawQr($('item-code-qr'), `WRW:R:${code}`, 190);
  } catch { /* QR failed to render — the digits below still work */ }
  $('item-code').hidden = false;

  clearInterval(redeemCountdown);
  redeemShownAt = Date.now();
  track('redeem_code_shown', { ttlSeconds: seconds, paidWith: redeemPaidWith ?? 'points' });
  let left = seconds;
  const tick = () => {
    if (left > 0) {
      $('item-code-timer').textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`;
    } else {
      // Take the QR DOWN rather than label it. A code the terminal will refuse is
      // worse than no code: the student goes on holding it up at the counter and
      // reads the refusal as the app being broken. The renew button replaces it.
      clearInterval(redeemCountdown);
      redeemCountdown = null;
      $('item-code').hidden = true;
      $('item-expired').hidden = false;
      $('item-renew').hidden = false;
      $('item-renew').disabled = false;
      $('item-status').textContent = '';
      $('item-status').className = 'detail-status';
      track('redeem_code_expired', { secondsShown: seconds });
    }
    left -= 1;
  };
  tick();
  redeemCountdown = setInterval(tick, 1000);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/* ==================== punch cards (migration-028) ====================
   The vendor's terminal shows a rotating, server-signed QR (a URL carrying
   ?punch=<token>). Scanning it in here — or with the phone camera, which
   lands on this origin and stashes the token through sign-in — earns one
   punch per vendor per night. A full card becomes a 4-digit WRW:P: code the
   counter scans, mirroring the reward redemption flow. */

/* ---------- pending punch: camera-scan → sign-in handoff ---------- */

// PENDING_PUNCH_KEY is declared with the module state at the top of this file,
// next to the other capture keys; the note there says why it cannot live here.

function readPendingPunch() {
  try {
    const raw = sessionStorage.getItem(PENDING_PUNCH_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch { return null; }
}
function writePendingPunch(v) {
  try { sessionStorage.setItem(PENDING_PUNCH_KEY, JSON.stringify(v)); } catch { /* private mode */ }
}
function clearPendingPunch() {
  try { sessionStorage.removeItem(PENDING_PUNCH_KEY); } catch { /* private mode */ }
  syncPendingPunchNote();
}

// Runs before anything else at boot: pull ?punch= out of the URL (so a reload
// can't double-claim and the OAuth redirect keeps a clean origin URL) and
// stash it for the claim after sign-in. sessionStorage survives the Google
// round-trip in this tab, and — unlike localStorage — dies with it, so a
// stale token never ambushes a later visit.
function capturePunchLink() {
  try {
    const params = new URLSearchParams(location.search);
    const token = params.get('punch');
    if (!token) return;
    params.delete('punch');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    writePendingPunch({ token, at: Date.now() });
  } catch { /* malformed URL — nothing to capture */ }
}

/* ---------- referrals (migration-039) ----------
   A friend's invite link is `/?ref=<code>`. The code is stashed at boot, claimed
   once a session exists, and the same button that shares it doubles as the
   status line for the ones already sent.

   localStorage, not sessionStorage (which is what capturePunchLink uses): a
   punch token dies in ninety seconds, but an invite link is routinely opened on
   Monday and acted on when the app is finally installed on Thursday. The code
   is not a secret and the server decides whether it is still claimable, so
   there is nothing to protect by letting it die with the tab. */
// PENDING_REF_KEY and PENDING_REF_TTL_MS are declared with the module state at
// the top of this file, next to the other capture keys; the note there says why.

let referralState = null;   // last /api/me/referral payload, or null

function readPendingRef() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_REF_KEY) || 'null');
    if (!raw?.code) return null;
    if (Date.now() - (raw.at ?? 0) > PENDING_REF_TTL_MS) return null;
    return raw.code;
  } catch { return null; }
}

function clearPendingRef() {
  try { localStorage.removeItem(PENDING_REF_KEY); } catch { /* private mode */ }
}

// Runs at boot, before anything can navigate: pull ?ref= out of the URL and
// stash it. Stripping the query matters twice over — a reload must not look
// like a second claim, and the OAuth redirect has to leave from a clean origin
// URL, because Google sends the browser back WITHOUT the query string. That
// round trip is the entire reason this is stored rather than read on demand.
function captureReferralLink() {
  try {
    const params = new URLSearchParams(location.search);
    const code = params.get('ref');
    if (!code) return;
    params.delete('ref');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    localStorage.setItem(PENDING_REF_KEY, JSON.stringify({ code, at: Date.now() }));
  } catch { /* malformed URL or private mode — nothing to capture */ }
}

/* ---------- poster / banner QR attribution (migration-050) ----------
   A printed banner's QR points at `/r/<code>`. The server counts the scan
   there and bounces the phone here as `/?qr=<code>`, which this stashes and
   submitConsent() hands to accept-terms — the moment the account is created,
   and the only moment a banner award can be earned.

   BELT AND BRACES, NOT THE MECHANISM. /r also set an httpOnly cookie the
   server reads on its own, so a browser that clears localStorage still gets
   the credit. This half exists for the reverse case: a browser that refuses
   the cookie. Neither half is trusted — the server decides what is owed, and
   the once-per-account index caps it however many codes a client sends.

   localStorage and a 30-day life, matching the invite link above: a poster is
   scanned on the walk to class and acted on that evening. */
// PENDING_QR_KEY and PENDING_QR_TTL_MS are declared with the module state at the
// top of this file, next to the other capture keys; the note there says why.

function readPendingQr() {
  try {
    const raw = JSON.parse(localStorage.getItem(PENDING_QR_KEY) || 'null');
    if (!raw?.code) return null;
    if (Date.now() - (raw.at ?? 0) > PENDING_QR_TTL_MS) return null;
    return raw.code;
  } catch { return null; }
}

function clearPendingQr() {
  try { localStorage.removeItem(PENDING_QR_KEY); } catch { /* private mode */ }
}

// Runs at boot, before anything can navigate. Stripping the query matters for
// the same two reasons the invite link strips its own: a reload must not look
// like a second scan, and Google's OAuth round trip returns the browser to a
// bare origin URL with every query parameter gone.
function capturePosterQr() {
  try {
    const params = new URLSearchParams(location.search);
    const code = params.get('qr');
    if (!code) return;
    params.delete('qr');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
    localStorage.setItem(PENDING_QR_KEY, JSON.stringify({ code, at: Date.now() }));
  } catch { /* malformed URL or private mode — nothing to capture */ }
}

// Claim a stashed code, once, after sign-in. Every outcome except a network
// failure clears the stash: "you already used a code", "that code doesn't
// exist" and "too late" are all final answers, and retrying them on every app
// open would mean a toast every time. A network failure keeps it for next time.
async function claimPendingReferral() {
  const code = readPendingRef();
  if (!code) return;
  try {
    const res = await authFetch('/api/me/referral', {
      method: 'POST',
      body: JSON.stringify({ code }),
    });
    let body = {};
    try { body = await res.json(); } catch { /* non-JSON body → generic copy below */ }
    clearPendingRef();

    if (res.ok) {
      if (body.friendPoints > 0) {
        punchToast(`Invite accepted, +${body.friendPoints} community points!`);
        loadCommunity();
      } else {
        punchToast('Invite accepted!');
      }
      return;
    }
    // Silent on the two that aren't the student's doing and aren't news: no
    // program running, and a code they already used. Everything else gets the
    // server's own sentence.
    if (body.error === 'REFERRAL_INACTIVE' || body.error === 'REFERRAL_ALREADY_SET') return;
    punchToast(body.message || 'That invite code didn’t work.', false);
  } catch {
    /* offline — keep the stash and try again next launch */
  }
}

// Row two of the earn actions divides itself between whatever is showing, so
// the receipt button is either sharing it with invite or holding all of it. Wide
// is the markup's default because invite ships hidden; this is the one thing
// that has to move when that changes.
function syncEarnRowWidth(inviteShown) {
  const receipt = $('scan-receipt-btn');
  if (receipt) receipt.classList.toggle('earn-btn-wide', !inviteShown);
  // A third button is a taller block, so the fit decision has to be taken again.
  syncHomeDensity();
}

// The invite button's label and visibility. `program: null` means nothing is
// running, and the button stays hidden rather than promising a bonus that
// wouldn't be paid.
async function loadReferral() {
  try {
    const res = await authFetch('/api/me/referral');
    if (!res.ok) return;
    referralState = await res.json();
  } catch {
    return;   // offline — leave the button as it is
  }

  const btn = $('invite-btn');
  if (!btn) return;
  if (!referralState?.program || !referralState.shareUrl) {
    btn.hidden = true;
    syncEarnRowWidth(false);
    return;
  }

  const { program, joined, waiting, earned } = referralState;
  let sub;
  if (!joined) {
    sub = program.friendPoints > 0
      ? `They get ${program.friendPoints}, you get ${program.referrerPoints}`
      : `Get ${program.referrerPoints} points when a friend joins`;
  } else if (waiting) {
    // Since migration-058 this is no longer "they haven't bought anything yet",
    // and the student can no longer do anything about it — the bonus was earned
    // and refused, which in practice means the program is out of budget. So the
    // line stops naming a condition they could chase and just says it is owed.
    sub = `${joined} joined · ${waiting} bonus still to land`;
  } else {
    sub = `${joined} joined · ${earned} points earned`;
  }
  // Half a row is no room for this line, and unlike the other two buttons there
  // is no sheet to move it into — tapping goes straight to the OS share sheet —
  // so it becomes the button's accessible name instead of a subtitle. Written
  // here rather than in the markup because every one of these sentences is live
  // state, and a stale one announced over the real one is worse than no line at
  // all. Set BEFORE unhiding, so the button is never reachable without it.
  btn.setAttribute('aria-label', `Invite a friend — ${sub}`);
  btn.hidden = false;
  syncEarnRowWidth(true);
}

// Hand the link to the OS share sheet where there is one (every iOS and Android
// browser this app targets), and fall back to the clipboard where there isn't —
// desktop Chrome and Firefox. A cancelled share sheet throws AbortError, which
// is a decision, not a failure, so it must not fall through to the clipboard.
async function shareInvite() {
  const url = referralState?.shareUrl;
  if (!url) return;

  const text = referralState.program?.friendPoints > 0
    ? `Join me on WeRewards and get ${referralState.program.friendPoints} community points to start.`
    : 'Join me on WeRewards.';

  if (navigator.share) {
    try {
      await navigator.share({ title: 'WeRewards', text, url });
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
      /* share unavailable in this context → clipboard below */
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    punchToast('Invite link copied!');
  } catch {
    // No share sheet and no clipboard permission: show the code itself, which
    // is short enough to read aloud and is all the link really carries.
    punchToast(`Your invite code: ${referralState.code}`);
  }
}

/**
 * Landing-page nudge for the signup bonus (migration-040), shown above the
 * Google button and only while a program is actually running.
 *
 * The timing is the whole point. The bonus is decided by the email address the
 * student arrives with, and once they have picked a Google account there is no
 * way to change which address WeRewards sees short of deleting the account. So
 * this has to be readable BEFORE the chooser opens — which is why it is drawn
 * from /api/public-config during boot rather than after sign-in.
 */
function showSignupBonusNote(bonus) {
  const el = $('signup-bonus-note');
  if (!el) return;
  const points = Number(bonus?.points) || 0;
  const domains = Array.isArray(bonus?.domains) ? bonus.domains.filter(Boolean) : [];
  if (!points || !domains.length) { el.hidden = true; return; }

  // "@psu.edu" for the usual single-domain case; "@psu.edu or @alumni.psu.edu"
  // when an operator has listed more than one.
  const list = domains.map((d) => `@${d}`);
  const which = list.length === 1
    ? list[0]
    : `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`;

  el.textContent = `🎓 Sign in with your ${which} email and start with ${points} community points.`;
  el.hidden = false;
}

// Landing-page nudge: "sign in and the punch lands".
function syncPendingPunchNote() {
  const el = $('pending-punch-note');
  if (el) el.hidden = !readPendingPunch();
}

// Swap the short-lived token for a 10-minute single-use hold, pre-auth. On a
// definitive "expired" answer, say so now — before the student bothers to
// sign in. On network failure keep the raw token; claim retries the swap.
//
// One swap at a time, and never write back into a stash that changed while we
// were in flight: boot fires this and claimPendingPunch can too, so a slow
// first response could otherwise resurrect a stash the claim already cleared —
// and the orphan would surface hours later as a phantom "already punched"
// toast in an idle session.
let punchHoldSwap = null;

function securePendingPunchHold() {
  if (punchHoldSwap) return punchHoldSwap;
  punchHoldSwap = (async () => {
    const pending = readPendingPunch();
    if (!pending?.token || pending.holdId) return;
    try {
      const res = await fetch('/api/punch/hold', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: pending.token }),
      });
      const data = await res.json().catch(() => ({}));
      const current = readPendingPunch();
      // Claimed, cleared, or replaced while we waited — this answer is stale.
      if (!current?.token || current.holdId || current.token !== pending.token) return;
      if (res.ok && data.holdId) {
        writePendingPunch({ holdId: data.holdId, expiresAt: Date.now() + (data.expiresIn ?? 600) * 1000 });
      } else if (res.status === 401 || res.status === 403) {
        clearPendingPunch();
        punchToast(data.message || 'That visit code expired. Scan the live code at the counter.', false);
      }
      // other statuses (rate limit, 5xx): keep the token and let the claim retry
    } catch { /* offline — keep the token, the claim will retry */ }
  })().finally(() => {
    punchHoldSwap = null;
    syncPendingPunchNote();
  });
  return punchHoldSwap;
}

let punchClaiming = false;

// Called whenever the app becomes ready (signed in + consented). Claims the
// stashed hold/token, then defers to loadVendors() for the authoritative
// counts. Network failures keep the stash so the next render retries.
async function claimPendingPunch() {
  if (punchClaiming) return;
  const pending = readPendingPunch();
  if (!pending) return;
  punchClaiming = true;
  try {
    if (!pending.holdId && pending.token) {
      // The pre-auth swap never landed (offline at boot?) — try once more now;
      // if the token is somehow still fresh a direct claim below also works.
      await securePendingPunchHold();
    }
    const current = readPendingPunch();
    if (!current) return;
    if (current.holdId && current.expiresAt && Date.now() > current.expiresAt) {
      clearPendingPunch();
      punchToast('That visit link expired. Scan the code at the counter again.', false);
      return;
    }
    const body = current.holdId ? { holdId: current.holdId } : { token: current.token };
    const res = await authFetch('/api/me/punch', { method: 'POST', body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (res.status === 403 && (data.error === 'CONSENT_REQUIRED' || data.error === 'CONSENT_STALE')) {
      return;   // keep the stash — the consent flow re-renders and we retry
    }
    if (res.status === 429 || res.status >= 500) {
      return;   // transient server-side trouble — keep the stash, retry on the next render
    }
    clearPendingPunch();   // definitive answer either way: never claim twice
    if (!res.ok) {
      punchToast(data.message || 'Couldn’t add that visit.', false);
      return;
    }
    onPunchClaimed(data);
  } catch {
    // network hiccup — keep the stash; the next render() retries
  } finally {
    punchClaiming = false;
  }
}

/* ---------- punch state on the vendor page ---------- */

// A punch just landed (scanner or claimed link): patch the local state for
// instant feedback, toast, and let loadVendors() confirm.
function onPunchClaimed(data) {
  const v = allVendors.find((x) => x.vendorId === data.vendorId);
  if (v?.punch) v.punch.visits = data.visits ?? v.punch.visits;
  if (vendor && vendor.vendorId === data.vendorId) {
    renderPunchUi();
    document.querySelectorAll('.item-card').forEach(decorateCard);
  }
  punchToast(`🎟️ Visit added at ${data.vendorName} · ${data.visits} total`);
  // AFTER the visit pill, so a first-ever punch reads as "here is what you
  // just did" and then "…and it was somewhere new", which is the order the
  // balance push lands them in too. Standing in the shop with the QR still on
  // screen, the Recent row should also already say so by the time either lands.
  // The socket push carries the same fact for their other devices, and
  // repeating it here is free — the second call finds both flags set, repaints
  // nothing, and pops nothing.
  applyVisitLocally(data.vendorId);
  loadVendors();
}

// The cheapest visits-priced reward still out of reach, or null when the
// student can already afford every one of them.
function nextVisitReward(visits) {
  return (vendor?.rewards ?? [])
    .filter((r) => r.cost_in_visits != null && r.cost_in_visits > visits)
    .sort((a, b) => a.cost_in_visits - b.cost_in_visits)[0] ?? null;
}

// Any visits-priced reward the student can afford right now.
function hasUnlockedVisitReward(visits) {
  return (vendor?.rewards ?? []).some((r) => r.cost_in_visits != null && r.cost_in_visits <= visits);
}

// Render the visit counter + bottom scan button for the OPEN vendor page.
// Both follow punch_enabled: with the feature off there is no counter to show
// and nothing a visit could buy.
function renderPunchUi() {
  const p = vendor?.punch;
  const enabled = Boolean(p?.enabled);
  $('punch-block').hidden = !enabled;
  $('punch-scan-btn').hidden = !enabled;
  if (!enabled) return;

  const visits = p.visits ?? 0;
  const unit = visits === 1 ? 'visit' : 'visits';
  $('punch-count').textContent = visits;
  $('punch-count-unit').textContent = unit;
  // The digits are aria-hidden, so the button needs its own name.
  $('punch-card-btn').setAttribute(
    'aria-label',
    `${visits} ${unit} at ${vendor.name}, open your visits`
  );

  // A vendor can have visits on while nothing is priced in them (they
  // deactivated or repriced those rewards). Say so, rather than leaving the
  // counter with a blank subtitle and the sheet with an empty list.
  const anyVisitPriced = (vendor?.rewards ?? []).some((r) => r.cost_in_visits != null);
  const next = nextVisitReward(visits);
  const ready = hasUnlockedVisitReward(visits);
  $('punch-next').textContent =
    !anyVisitPriced ? 'Nothing to spend these on here yet'
    : visits === 0  ? 'Scan the code at the counter to start'
    : next          ? `${next.cost_in_visits - visits} more for ${next.title}`
    : ready         ? 'Ready to redeem, see the rewards below'
                    : '';
  $('punch-next').classList.toggle('is-ready', ready && !next);
  $('punch-scan-sub').textContent = 'Scan the code at the counter';

  // VISITS ARE NOT SHARED, and this is the likeliest confusion in the whole
  // feature: on a pooled spot a chain-wide points number sits a few pixels above
  // this counter with the same visual weight, so without a line saying
  // otherwise a student reasonably expects a visit collected downtown to show
  // up here too. Only the money is common (src/lib/pools.js). Empty and hidden
  // for an unpooled vendor, so the block keeps its current height.
  const poolNote = $('punch-pool-note');
  if (poolNote) {
    const shared = isPooled(vendor);
    poolNote.textContent = shared ? 'Visits are counted at this spot only, they are not shared.' : '';
    poolNote.hidden = !shared;
  }
}

/* ---------- visits sheet: progress only ---------- */

function openPunchModal() {
  const p = vendor?.punch;
  if (!p) return;

  const visits = p.visits ?? 0;
  const unit = visits === 1 ? 'visit' : 'visits';
  const priced = (vendor?.rewards ?? [])
    .filter((r) => r.cost_in_visits != null)
    .sort((a, b) => a.cost_in_visits - b.cost_in_visits);

  $('punch-modal-title').textContent = `${visits} ${unit}`;
  $('punch-modal-desc').textContent =
    !priced.length ? `${vendor.name} hasn’t priced anything in visits yet. Yours are safe, keep collecting.`
    : visits === 0 ? `Scan the visit code at the counter to collect your first visit at ${vendor.name}. One a night.`
                   : `Collected at ${vendor.name}, one a night. Spend them on any reward below that shows a visit price.`;
  // The sheet that explains the counter has to carry the same warning the
  // counter does, because this is where a student comes to work out what the
  // number means. Appended rather than folded into the three branches above so
  // each of them keeps its own wording intact.
  if (isPooled(vendor)) {
    $('punch-modal-desc').textContent +=
      ` Visits are counted at ${vendor.name} only. Your points are shared ${poolWhereText(vendor)}, your visits are not.`;
  }

  // What the counter buys, cheapest first. Redemption itself lives on the
  // reward, so this is a read-out, not a control.
  const list = $('punch-modal-list');
  list.innerHTML = '';
  priced
    .forEach((r) => {
      const ready = visits >= r.cost_in_visits;
      const li = document.createElement('li');
      if (ready) li.className = 'is-ready';
      li.innerHTML = `
        <span class="pml-title">${escapeHtml(r.title)}</span>
        <span class="pml-need">${ready ? 'Ready ✓' : `${r.cost_in_visits - visits} more`}</span>`;
      list.appendChild(li);
    });

  const ov = $('punch-modal');
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('punch-card-btn').setAttribute('aria-expanded', 'true');
}

function closePunchModal() {
  const ov = $('punch-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  $('punch-card-btn').setAttribute('aria-expanded', 'false');
  setTimeout(() => {
    if (ov.classList.contains('is-open')) return;   // reopened mid-slide
    ov.hidden = true;
  }, 360);
}

// Hard reset, no animation — for sign-out (same reason as dropEarnSheet).
function dropPunchModal() {
  const ov = $('punch-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('punch-card-btn').setAttribute('aria-expanded', 'false');
}

/* ============================================================
   REVIEWS — rate a spot in the app (migration-066)

   The points are for the review WE hold. After posting, the sheet offers the
   spot's Google review page if the operator set one, at EVERY star rating, and
   nothing about points depends on it. Both halves of that are Google's rules
   (no incentives for Google reviews, no "review gating"), and the penalty for
   breaking them lands on the vendor's own Google listing. Do not add a rating
   check in front of the Google button, and do not add points to it.

   PRESENCE. A first review needs the student to have been there: a visit in
   the last 24h (the server knows), or their location right now. So the sheet
   only asks for location when the server says there was no recent visit, and
   only at the moment they press Post.

   THE PROMPT. After an earn, a redeem or a receipt at a spot they have not
   reviewed, the sheet opens by itself, but only once nothing else is on
   screen: the QR sheet the cashier just scanned, the redeem code closing, the
   receipt confirmation, the install nudge. "Not now" (or any dismissal) is good
   for the rest of that visit, which is the REVIEW_PROMPT_SNOOZE_MS window.
   ============================================================ */

const REVIEW_PROMPT_DELAY_MS = 1800;              // after the "+N pts" toast, not on top of it
const REVIEW_PROMPT_RETRY_MS = 700;
const REVIEW_PROMPT_GIVE_UP_MS = 5 * 60 * 1000;   // the QR sheet can stay up a while
const REVIEW_PROMPT_SNOOZE_MS = 3 * 60 * 60 * 1000;

let reviewState = null;        // GET /api/me/reviews/:id for the spot the sheet is about
let reviewVendorId = null;     // which spot the sheet is about (not always the open one)
let reviewRating = 0;
let reviewMode = 'button';     // 'button' | 'earn' | 'redeem' | 'receipt'
let reviewBusy = false;
let reviewLoadSeq = 0;         // drops a stale section load when spots change fast
let reviewPromptQueued = null; // { vendorId, trigger, since }
let reviewPromptTimer = null;
// Bumped by dropReviewSheet (sign-out). Every await in this block checks it,
// so a read that was already in flight for the last student can never open a
// sheet — with their name in it — over the landing page or the next session.
let reviewEpoch = 0;

/* The per-visit snooze: vendorId -> when this student was last asked (or
   opened the sheet themselves). In localStorage, per student, so "Not now"
   survives an app relaunch for the rest of that visit; in memory too, because
   storage can be unavailable (private mode, a full quota) and the snooze must
   still hold for this session. */
const reviewSnoozeMemory = new Map();
const reviewSnoozeKey = () => (currentUserId ? `wr_review_snooze:${currentUserId}` : null);

function readReviewSnoozes() {
  const key = reviewSnoozeKey();
  if (!key) return {};
  try {
    const raw = JSON.parse(localStorage.getItem(key) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function reviewSnoozedAt(vendorId) {
  const stored = Number(readReviewSnoozes()[vendorId]) || 0;
  return Math.max(stored, reviewSnoozeMemory.get(vendorId) ?? 0);
}

function snoozeReviewPrompt(vendorId) {
  const now = Date.now();
  reviewSnoozeMemory.set(vendorId, now);
  const key = reviewSnoozeKey();
  if (!key) return;
  try {
    const all = readReviewSnoozes();
    all[vendorId] = now;
    // Forget expired entries so the record cannot grow without bound.
    for (const [id, at] of Object.entries(all)) {
      if (!(now - Number(at) < REVIEW_PROMPT_SNOOZE_MS)) delete all[id];
    }
    localStorage.setItem(key, JSON.stringify(all));
  } catch { /* the in-memory snooze still holds */ }
}

/** "★ 4.6 (12)", or '' with no reviews. Shared by the Spots rows and the spot screen. */
function ratingChipText(r) {
  if (!r || !r.count || r.avg == null) return '';
  return `★ ${Number(r.avg).toFixed(1)} (${r.count})`;
}

const reviewStarsText = (n) => '★'.repeat(n) + '☆'.repeat(5 - n);

async function fetchSpotReviews(vendorId) {
  const res = await authFetch(`/api/me/reviews/${encodeURIComponent(vendorId)}`);
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.message || 'Couldn’t load reviews.'), { code: data.error });
  return data;
}

/* ---------- the REVIEWS section on the spot screen ---------- */

async function loadSpotReviews(v) {
  const seq = ++reviewLoadSeq;
  const sec = $('spot-reviews');
  // `rating` is null on every spot when the server has no reviews to offer
  // (migration-066 not applied): the section stays hidden and nothing is fetched.
  if (!v || v.rating == null) { sec.hidden = true; return; }
  // Paint what the catalogue already knows, so the section arrives with the
  // screen; the list fills in when the read lands.
  $('spot-reviews-avg').textContent = ratingChipText(v.rating);
  paintSpotReviewButton(v.reviewPoints, null);
  $('spot-reviews-list').innerHTML = '';
  $('spot-reviews-empty').hidden = true;
  $('spot-review-mine-note').hidden = true;
  sec.hidden = false;
  try {
    const data = await fetchSpotReviews(v.vendorId);
    if (seq !== reviewLoadSeq || vendor?.vendorId !== v.vendorId) return;
    if (!data.available) { sec.hidden = true; return; }
    renderSpotReviews(data);
  } catch {
    // The head and the button already stand on their own; an empty list here
    // is a blip, and the sheet fetches for itself when opened.
  }
}

function paintSpotReviewButton(points, mine) {
  $('spot-review-btn').textContent = mine
    ? 'Edit your review'
    : points > 0 ? `Rate this spot · +${points} pts` : 'Rate this spot';
}

function renderSpotReviews(data) {
  $('spot-reviews-avg').textContent = ratingChipText(data.summary);
  paintSpotReviewButton(data.reviewPoints, data.mine);
  const mineNote = $('spot-review-mine-note');
  mineNote.hidden = !data.mine?.hidden;
  mineNote.textContent = data.mine?.hidden
    ? 'Your review is hidden by WeRewards for breaking the review rules, so only you can see it.'
    : '';
  const list = $('spot-reviews-list');
  list.innerHTML = (data.reviews ?? []).map((r) => `
    <li class="spot-review${r.mine ? ' is-mine' : ''}">
      <span class="spot-review-stars" aria-label="${r.rating} out of 5 stars">${reviewStarsText(r.rating)}</span>
      <span class="spot-review-who">${escapeHtml(r.mine ? 'You' : (r.authorName ?? 'WeRewards member'))}${r.edited ? ' · edited' : ''}</span>
      ${r.body ? `<p class="spot-review-body">${escapeHtml(r.body)}</p>` : ''}
    </li>`).join('');
  $('spot-reviews-empty').hidden = (data.reviews ?? []).length > 0;
}

/* ---------- the sheet ---------- */

/**
 * Open the review sheet for a spot. `data` is a fresh GET when the caller
 * already has one (the prompt does); otherwise it is fetched here. Returns
 * false when the sheet did not open.
 */
async function openReviewSheet(vendorId, { trigger = 'button', data = null } = {}) {
  const epoch = reviewEpoch;
  if (!data) {
    try {
      data = await fetchSpotReviews(vendorId);
    } catch (err) {
      if (epoch === reviewEpoch) showToast(err.message || 'Couldn’t open reviews. Try again.', 'info');
      return false;
    }
  }
  if (epoch !== reviewEpoch || !data.available) return false;
  // However it was opened, this counts as having asked about this spot for the
  // visit: an award landing while they look at the sheet must not reopen it a
  // second after they close it.
  snoozeReviewPrompt(vendorId);
  const v = allVendors.find((x) => x.vendorId === vendorId);
  const name = v?.name ?? 'this spot';
  reviewState = data;
  reviewVendorId = vendorId;
  reviewMode = trigger;
  reviewBusy = false;

  const mine = data.mine;
  const prompted = trigger !== 'button';
  $('review-title').textContent = mine ? 'Edit your review' : prompted ? `How was ${name}?` : `Rate ${name}`;
  $('review-desc').textContent = mine
    ? 'Change it whenever you like. Points are only for your first review of a spot.'
    : data.reviewPoints > 0
      ? `Your first review here earns ${data.reviewPoints} pts, whatever you rate it.`
      : 'Your review helps other students find good food.';

  setReviewRating(mine?.rating ?? 0);
  $('review-body').value = mine?.body ?? '';
  syncReviewCount();
  // Anonymous when they last chose it, and ALWAYS when there is no name we can
  // publish (appearAs null: src/lib/reviews.js reviewAuthorName).
  const canName = Boolean(data.appearAs);
  $('review-anon').checked = !canName || Boolean(mine?.anonymous);
  $('review-anon-row').hidden = !canName;
  syncReviewAs();

  // Where the presence check will come from, said up front rather than as a
  // surprise permission prompt after they have written something.
  paintReviewWhere(name);
  $('review-later').hidden = !prompted;
  setReviewError(null);
  $('review-form-view').hidden = false;
  $('review-done-view').hidden = true;
  syncReviewSubmit();

  const ov = $('review-modal');
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('spot-review-btn').setAttribute('aria-expanded', 'true');
  track('review_sheet_opened', { vendorId, trigger, editing: Boolean(mine) });
  return true;
}

/** `why` is what closed it: 'later' | 'close' | 'backdrop' | 'escape' | 'done'. */
function closeReviewSheet(why) {
  const ov = $('review-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  // A prompt dismissed before posting is the funnel's drop-off. 'done' is the
  // thank-you view, which is past the point that matters.
  if (reviewMode !== 'button' && !$('review-form-view').hidden) {
    track('review_prompt_dismissed', { vendorId: reviewVendorId, trigger: reviewMode, via: why });
  }
  ov.classList.remove('is-open');
  $('spot-review-btn').setAttribute('aria-expanded', 'false');
  setTimeout(() => {
    if (ov.classList.contains('is-open')) return;   // reopened mid-slide
    ov.hidden = true;
  }, 360);
}

// Hard reset, no animation — for sign-out. Also forgets the queue and the
// per-visit snoozes: the next student starts with none of this one's state.
function dropReviewSheet() {
  const ov = $('review-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('review-body').value = '';
  reviewState = null;
  reviewVendorId = null;
  reviewPromptQueued = null;
  clearTimeout(reviewPromptTimer);
  reviewSnoozeMemory.clear();   // localStorage snoozes are per student and stay theirs
  reviewEpoch++;
  reviewLoadSeq++;              // and drop a spot-screen load still in flight
  $('spot-reviews').hidden = true;
}

function setReviewRating(n) {
  reviewRating = n;
  document.querySelectorAll('#review-stars .review-star').forEach((b) => {
    const k = Number(b.dataset.star);
    b.classList.toggle('is-on', k <= n);
    b.setAttribute('aria-checked', k === n ? 'true' : 'false');
    // Roving tabindex: the radiogroup is one tab stop, arrows move within it.
    b.tabIndex = k === (n || 1) ? 0 : -1;
  });
  syncReviewSubmit();
}

function onReviewStarsKey(e) {
  const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const next = Math.min(5, Math.max(1, (reviewRating || 0) + step));
  setReviewRating(next);
  document.querySelector(`#review-stars .review-star[data-star="${next}"]`)?.focus();
}

function syncReviewCount() {
  const n = [...$('review-body').value].length;
  $('review-count').textContent = `${n} / 500`;
}

function syncReviewAs() {
  const named = !$('review-anon').checked && reviewState?.appearAs;
  $('review-as').textContent = `Shown as “${named ? reviewState.appearAs : 'WeRewards member'}”.`;
}

/**
 * Why this sheet cannot post at all, or null. 'own': staff of this spot.
 * 'unmapped': a first review with no visit in the last 24h, at a spot with no
 * map position, so there is no way to show they are there.
 */
function reviewBlock() {
  const st = reviewState;
  if (st?.ownSpot) return 'own';
  if (!st?.mine && !st?.recentVisit && !st?.mapped) return 'unmapped';
  return null;
}

/**
 * The Post button's state AND its words. A dimmed button that says "Post
 * review" reads as broken (it was reported as exactly that on staging), so
 * whenever it cannot be pressed its label says why. While a post is in flight
 * submitReview owns the label ("Checking you're here…", "Posting…").
 */
function syncReviewSubmit() {
  const btn = $('review-submit');
  const block = reviewBlock();
  btn.disabled = reviewBusy || !reviewRating || Boolean(block);
  if (reviewBusy) return;
  btn.textContent = block === 'own' ? 'You run this spot'
    : block === 'unmapped' ? 'Review after your next visit'
    : !reviewRating ? 'Tap a star to rate'
    : reviewState?.mine ? 'Save changes' : 'Post review';
}

/** The line under the form saying how presence will be checked, or why it can't be. */
function paintReviewWhere(name) {
  const st = reviewState;
  const where = $('review-where');
  const block = reviewBlock();
  const needsPresence = !st?.mine && !st?.recentVisit;
  const text = block === 'own' ? `You run ${name}, so you can’t review it.`
    : block === 'unmapped' ? `We can’t check your location at ${name} yet, so you can review it within a day of earning or redeeming there.`
    : !needsPresence ? ''
    : `When you post, we’ll check your location once to make sure you’re at ${name}. It isn’t saved.`;
  where.hidden = !text;
  where.textContent = text;
  // A reason they cannot post is a warning, not fine print.
  where.classList.toggle('is-blocked', Boolean(block));
}

function setReviewError(text) {
  const el = $('review-error');
  el.hidden = !text;
  el.textContent = text ?? '';
}

/** One fix, for the presence check. Rejects with the GeolocationPositionError. */
function reviewPosition() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) { reject({ code: 'unsupported' }); return; }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({ lat: pos.coords.latitude, lng: pos.coords.longitude, accuracy: pos.coords.accuracy }),
      reject,
      { enableHighAccuracy: true, timeout: 20_000, maximumAge: 30_000 },
    );
  });
}

async function submitReview() {
  if (reviewBusy || !reviewRating || !reviewState) return;
  const vendorId = reviewVendorId;
  const st = reviewState;
  const body = $('review-body').value.trim();
  const anonymous = $('review-anon').checked;
  const payload = { rating: reviewRating, body: body || null, anonymous };
  const needsPresence = !st.mine && !st.recentVisit;
  // Read BEFORE the location wait (up to 20s): a sign-out during it must stop
  // this post, not send it under whoever signs in next.
  const epoch = reviewEpoch;

  reviewBusy = true;
  syncReviewSubmit();
  setReviewError(null);
  try {
    if (needsPresence) {
      $('review-submit').textContent = 'Checking you’re here…';
      try {
        payload.location = await reviewPosition();
      } catch (err) {
        setReviewError(err?.code === 1
          ? 'Location is off for WeRewards. Turn it on to review from here, or review within a day of your next visit.'
          : 'Couldn’t find your location. Try again, or review within a day of your next visit.');
        track('review_failed', { vendorId, code: `geo_${err?.code ?? 'error'}` });
        return;
      }
      if (epoch !== reviewEpoch) return;         // signed out while locating
    }
    $('review-submit').textContent = st.mine ? 'Saving…' : 'Posting…';
    const res = await authFetch(`/api/me/reviews/${encodeURIComponent(vendorId)}`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    const data = await res.json().catch(() => ({}));
    if (epoch !== reviewEpoch) return;           // signed out mid-post
    if (!res.ok) {
      // The 24h visit window closed while the sheet was open: the server now
      // wants a location this sheet did not know to ask for. Learn that, so
      // the next press asks, rather than resending the same thing forever.
      if (data.error === 'REVIEW_NEEDS_LOCATION' && st.recentVisit) {
        st.recentVisit = false;
        paintReviewWhere(data.vendorName ?? allVendors.find((x) => x.vendorId === vendorId)?.name ?? 'this spot');
        setReviewError('Your last visit here was over a day ago, so we need to check your location. Press Post again.');
      } else {
        setReviewError(data.message || 'Couldn’t post that. Try again.');
      }
      track('review_failed', { vendorId, code: data.error ?? `http_${res.status}` });
      return;
    }
    track('review_submitted', {
      vendorId,
      rating: reviewRating,
      created: Boolean(data.created),
      points: data.pointsAwarded ?? 0,
      hasText: Boolean(body),
      anonymous,
      presence: st.mine ? 'edit' : needsPresence ? 'onsite' : 'visit',
      trigger: reviewMode,
    });
    showReviewDone(data);
    // The section under the sheet, and the stars on the Spots rows.
    if (vendor?.vendorId === vendorId) loadSpotReviews(vendor);
    loadVendors();
  } catch {
    setReviewError('No connection. Your review wasn’t sent. Try again.');
  } finally {
    reviewBusy = false;
    syncReviewSubmit();               // restores the label as well as the state
  }
}

function showReviewDone(data) {
  const name = data.vendorName ?? 'this spot';
  $('review-done-line').textContent = data.created
    ? (data.pointsAwarded > 0 ? `+${data.pointsAwarded} pts at ${name}. Your review is up.` : 'Your review is up.')
    : 'Your review is updated.';
  // EVERY rating, no exceptions — see the block comment at the top.
  const g = data.googleReviewUrl;
  $('review-google').hidden = !g;
  $('review-google').dataset.url = g ?? '';
  $('review-google-line').textContent = g ? `Want to post it on Google too? It helps other students find ${name}.` : '';
  $('review-form-view').hidden = true;
  $('review-done-view').hidden = false;
  $('review-done').focus({ preventScroll: true });
}

/**
 * Open the Google review page OUTSIDE the app's own webview. In the iOS app
 * `*.google.com` is in capacitor.config.json's allowNavigation (for sign-in),
 * so a plain navigation would load Google inside the app with no way back;
 * the Browser plugin's sheet has a Done button instead. Everywhere else it is
 * a new tab, from a detached anchor for the reasons openMaps() gives.
 */
function openGoogleReview() {
  const url = $('review-google').dataset.url;
  if (!/^https:\/\//.test(url ?? '')) return;
  track('review_google_opened', { vendorId: reviewVendorId });
  const plugins = nativePlugins();
  if (plugins?.Browser?.open) {
    plugins.Browser.open({ url }).catch(() => {});
    return;
  }
  const a = document.createElement('a');
  a.href = url;
  a.target = '_blank';
  a.rel = 'noopener';
  a.click();
}

/* ---------- the prompt after an earn / redeem / receipt ---------- */

function queueReviewPrompt(vendorId, trigger) {
  if (!vendorId) return;
  const v = allVendors.find((x) => x.vendorId === vendorId);
  if (!v || v.rating == null) return;                       // reviews not available
  if (Date.now() - reviewSnoozedAt(vendorId) < REVIEW_PROMPT_SNOOZE_MS) return;  // asked this visit already
  // Already looking at this spot's sheet: the visit is being reviewed right now.
  if (reviewVendorId === vendorId && !$('review-modal').hidden) return;
  if (reviewPromptQueued?.vendorId === vendorId) return;    // the same visit's second push
  reviewPromptQueued = { vendorId, trigger, since: Date.now() };
  clearTimeout(reviewPromptTimer);
  reviewPromptTimer = setTimeout(tryReviewPrompt, REVIEW_PROMPT_DELAY_MS);
}

/** Anything a prompt would land on top of. */
function screenIsBusy() {
  return Boolean(document.querySelector('.overlay:not([hidden]), .info-overlay:not([hidden]), #install-guide:not([hidden])'))
    || window.InstallPrompt?.isPending?.()
    || document.hidden;
}

async function tryReviewPrompt() {
  const q = reviewPromptQueued;
  if (!q) return;
  if (Date.now() - q.since > REVIEW_PROMPT_GIVE_UP_MS) { reviewPromptQueued = null; return; }
  if (screenIsBusy()) { reviewPromptTimer = setTimeout(tryReviewPrompt, REVIEW_PROMPT_RETRY_MS); return; }
  reviewPromptQueued = null;
  const epoch = reviewEpoch;
  let data;
  try {
    data = await fetchSpotReviews(q.vendorId);
  } catch {
    return;                                  // a prompt is never worth an error
  }
  if (epoch !== reviewEpoch) return;         // signed out while that was in flight
  if (data.ownSpot) return;                  // staff are never asked about their own spot
  // Already reviewed here: never prompt again for this spot (their button on
  // the spot screen still says "Edit your review").
  if (!data.available || data.mine) return;
  // Something may have opened during the read; try once more rather than stack.
  if (screenIsBusy()) {
    reviewPromptQueued = { ...q };
    reviewPromptTimer = setTimeout(tryReviewPrompt, REVIEW_PROMPT_RETRY_MS);
    return;
  }
  if (await openReviewSheet(q.vendorId, { trigger: q.trigger, data })) {
    track('review_prompt_shown', { vendorId: q.vendorId, trigger: q.trigger });
  }
}

/* ============================================================
   DEALS — vendor campaigns (migration-032)

   THIS LIST IS THE MESSAGE. The notification is only a shortcut to it.

   That distinction is the whole design. A student's favourite spots overlap
   heavily with everyone else's (the tier score pays for breadth, so the
   regulars at one place are regulars at five), which means the naive version of
   this feature buries the best students under five notifications on a Friday
   and gets the channel blocked forever. So the server hard-limits notifications
   to at most two a day, never closer than four hours apart, never at night, and
   bundles whatever several vendors queued at once into ONE. Everything it
   suppresses still lands HERE, in full, immediately. See the header of
   supabase/migration-032.sql.
   ============================================================ */

let deals = [];
let dealsLoaded = false;
let vapidKey = null;              // server's public VAPID key; null = push disabled
let pushInitDone = false;
// Whether the SERVER holds a push endpoint for this student. The browser's own
// permission state is not enough to know that: permission can be granted while
// the subscribe never completed, or while the endpoint we had was pruned as dead
// (see the 401/403/404/410 handling in src/lib/push.js). That combination is
// silent — the switch reads "on" and nothing is ever delivered — so the server
// reports it and syncDealAlertUi() offers the repair.
let pushReady = null;             // null = not known yet
// The student's own switch (Account → Deal alerts), mirrored from the server.
// Kept apart from pushReady because "I turned this off" and "this is broken"
// look identical from the endpoint count alone, and only one of them should be
// offered a repair prompt.
let dealAlertsOn = true;
// Why the last enable attempt failed, in the student's words. There is no
// console on a phone PWA, so a subscribe that fails there is otherwise
// indistinguishable from one that worked — which is exactly how this went
// unnoticed. Shown on the repair line; cleared by a success.
let pushFailNote = '';
// The second channel (migration-047). Independent of dealAlertsOn: for a
// student on iOS who never installed the PWA this is the only switch that can
// do anything at all, because web push does not exist for them.
let dealEmailsOn = true;
// The fourth switch (migration-060). A plain preference like dealEmailsOn: there
// is no permission and no endpoint of its own to reconcile, because the server's
// claim re-derives reachability and also requires push_opt_in -- which is why the
// row explains itself when deal alerts are off rather than lying about delivery.
let remindersOn = true;
// Whether THIS deployment can send mail at all (/api/public-config). The Deal
// emails row stays hidden without it: a switch that cannot do anything reads as
// a promise, and a student who turns it on and never gets an email learns that
// the settings screen lies. Same instinct as setDealsToggle showing what is
// TRUE rather than what is stored.
let emailEnabled = false;
const DEAL_OPTIN_DISMISS_KEY = 'wr-deal-optin-dismissed';

async function loadDeals() {
  try {
    const res = await authFetch('/api/me/deals');
    if (!res.ok) return;
    const data = await res.json();
    deals = data.deals ?? [];
    dealsLoaded = true;
    pushReady = data.pushReady ?? null;
    dealAlertsOn = data.dealAlerts !== false;
    dealEmailsOn = data.dealEmails !== false;
    // The third switch (migration-051). Rides this payload rather than getting
    // an endpoint of its own: it is notification state, it is read on exactly
    // the same occasions, and a second request would double the cost of every
    // foreground return to carry one boolean.
    nearbyOn = data.nearbyAlerts !== false;
    remindersOn = data.reminders !== false;
    renderDealsCard(data.unread ?? 0);
    setDealsToggle(dealAlertsOn);
    setDealEmailsToggle(dealEmailsOn);
    setRemindersToggle(remindersOn);
    void initNearby();
    if (!$('deals-modal').hidden) renderDealsList();
    // Only ask about notifications once there is something to be notified
    // about. A permission prompt before the first deal exists is a prompt
    // about nothing, and the browser only grants it once.
    // (The iPhone app asks up front instead, see askNativePushFirst, so there
    // this only re-registers the device.)
    if (deals.length || nativePush()) void initPush();
    else syncDealAlertUi();
  } catch { /* deals are a nice-to-have — never let them break the app */ }
}

// The deals block lives at the foot of the rewards hub, so with the hub shut
// there is nothing on screen to say a deal landed — that is what #hub-dot on the
// collapsed pill is for. Both dots are driven from the same unread count.
function renderDealsCard(unread) {
  const block = $('hub-deals');
  if (!deals.length) {
    block.hidden = true;
    $('hub-dot').hidden = true;
    return;
  }
  const first = deals[0];
  $('deals-card-line').textContent = deals.length === 1
    ? `${first.vendor}: ${first.title}`
    : `${first.vendor} and ${deals.length - 1} more have something on`;
  $('deals-dot').hidden = !unread;
  $('hub-dot').hidden = !unread;
  block.hidden = false;
  syncDealAlertUi();
}

function openDealsSheet(focusId) {
  if (!dealsLoaded) void loadDeals();
  renderDealsList(focusId);
  // The button that opens this sits INSIDE the hub panel, which would otherwise
  // stay unfolded behind the sheet (.overlay is z-index 40, .hub-modal 25) and
  // still be there when the sheet slides away. Fold it on the way out. Harmless
  // when the sheet was opened from a notification tap instead — closeHub()
  // returns immediately if the hub was never open.
  closeHub();
  const ov = $('deals-modal');
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('deals-card').setAttribute('aria-expanded', 'true');
  // Opening the list IS reading it: both dots go away and stay away.
  authFetch('/api/me/deals/read', { method: 'POST', body: '{}' })
    .then(() => {
      $('deals-dot').hidden = true;
      $('hub-dot').hidden = true;
      deals.forEach((d) => { d.read = true; });
    })
    .catch(() => {});
}

function closeDealsSheet() {
  const ov = $('deals-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  $('deals-card').setAttribute('aria-expanded', 'false');
  setTimeout(() => {
    if (ov.classList.contains('is-open')) return;   // reopened mid-slide
    ov.hidden = true;
  }, 360);
}

// Hard reset, no animation — for sign-out (same reason as dropEarnSheet).
function dropDealsSheet() {
  const ov = $('deals-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('hub-deals').hidden = true;
  $('hub-dot').hidden = true;
  $('deals-dot').hidden = true;
  $('deals-card').setAttribute('aria-expanded', 'false');
  deals = [];
  dealsLoaded = false;
  pushReady = null;
  nativeTokenSent = false;    // the next student has to claim this phone for themselves
  nativeWantsOn = false;
  dealAlertsOn = true;
  dealEmailsOn = true;
  remindersOn = true;
  pushFailNote = '';
}

function renderDealsList(focusId) {
  const list = $('deals-list');
  list.innerHTML = '';
  $('deals-empty').hidden = deals.length > 0;

  // A deal opened from its own notification sorts to the top, so the tap lands
  // on the thing the student actually tapped.
  const ordered = focusId
    ? [...deals].sort((a, b) => (a.id === focusId ? -1 : b.id === focusId ? 1 : 0))
    : deals;

  for (const d of ordered) {
    const li = document.createElement('li');
    if (!d.read) li.className = 'is-unread';
    const logo = d.hasLogo
      ? `<span class="deal-logo" style="background-image:url('/api/vendor-logo/${encodeURIComponent(d.vendorId)}')"></span>`
      : '<span class="deal-logo">🏷️</span>';
    li.innerHTML = `
      ${logo}
      <span class="deal-text">
        <span class="deal-vendor">${escapeHtml(d.vendor)}</span>
        <span class="deal-head">${escapeHtml(d.title)}</span>
        <span class="deal-copy">${escapeHtml(d.body)}</span>
        <span class="deal-ends">${dealEndsLabel(d.expiresAt)}</span>
      </span>`;
    li.addEventListener('click', () => onDealTap(d));
    list.appendChild(li);
  }
}

function dealEndsLabel(iso) {
  const ms = new Date(iso) - Date.now();
  if (ms <= 0) return 'Ended';
  const hours = Math.round(ms / 3_600_000);
  if (hours < 1) return 'Ends within the hour';
  if (hours < 24) return `Ends in ${hours} ${hours === 1 ? 'hour' : 'hours'}`;
  const days = Math.round(hours / 24);
  return `Ends in ${days} ${days === 1 ? 'day' : 'days'}`;
}

// Tapping a deal takes you to the spot it came from — the point of the whole
// feature — and records the click-through the vendor's DEALS tab counts.
function onDealTap(d) {
  authFetch('/api/me/deals/open', { method: 'POST', body: JSON.stringify({ id: d.id }) }).catch(() => {});
  // Captured before anything moves: the deals sheet can be opened from any tab,
  // and this is the tab the student should come back to.
  const from = activeTab;
  closeDealsSheet();
  // The manual setTab(0, false) that used to sit here is gone: openVendor now
  // hops to the Home tab itself, because #vendor lives inside it. Hopping here
  // ALSO meant openVendor read activeTab as 0 and recorded Home as the return
  // tab, so backing out of a deal always dumped you on Home no matter where you
  // opened it from.
  setTimeout(() => openVendor(d.vendorId, from), 260);   // after the sheet has slid away
}

/* ---------- notification permission ---------- */

// Runs once a deal exists. Already granted: (re-)subscribe, since the server
// upserts and endpoints do rotate. Never asked: show the soft ask in the hub,
// because requestPermission() has to come from a gesture and the browser only
// ever grants it once. Denied: stay out of the way, since re-prompting is
// impossible.
//
// pushInitDone latches the SETUP, not the subscribe. A subscribe that failed
// used to be latched too, which made it unrecoverable for the life of the page
// and — because the throw skipped the UI sync below — completely silent: the
// student saw an Account switch reading "on" and received nothing, forever. The
// failure is caught around the subscribe alone now, so the state it leaves is
// reported (pushReady stays false) and syncDealAlertUi offers the retry.
async function initPush() {
  if (nativePush()) return initNativePush();
  try {
    // Latched AFTER the support guard, not before: on a platform where push
    // isn't available yet (an iOS tab before Add to Home Screen) this costs one
    // cheap property check per call, and leaves onDealsToggle's `if (!vapidKey)
    // await initPush()` able to succeed later instead of being a no-op for the
    // rest of the page's life.
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      syncDealAlertUi();
      return;
    }
    if (!pushInitDone) {
      // Latched only on SUCCESS. Latching before the fetch meant one failed
      // public-key request disabled push for the rest of the page's life —
      // line below is the only place vapidKey is ever assigned, and every
      // later call (including the toggle's own `if (!vapidKey) await
      // initPush()`) found the latch set and gave up without retrying.
      const res = await authFetch('/api/me/push/public-key');
      if (!res.ok) return;                       // not latched — the next call retries
      vapidKey = (await res.json())?.publicKey ?? null;
      pushInitDone = true;
    }
    if (!vapidKey) return;              // server has no VAPID keys → push disabled
    // Permission granted is NOT the same as "the server can reach this device".
    // Re-post on every load: the upsert is idempotent and cheap, and it is what
    // repairs a subscribe that failed earlier or an endpoint the server pruned.
    // The dealAlertsOn gate respects an explicit opt-out: without it, a student
    // who toggled alerts OFF was silently re-subscribed on the next load —
    // /push/subscribe force-sets push_opt_in=true server-side, so their choice
    // was quietly undone while the switch went on reading "off".
    if (Notification.permission === 'granted' && dealAlertsOn) {
      try {
        await subscribePush();
        pushReady = true;
        pushFailNote = '';
      } catch (err) {
        pushReady = false;
        pushFailNote = pushErrorNote(err);
        console.warn('[push] subscribe failed:', err?.message ?? err);
      }
    }
  } catch (err) {
    console.warn('[push] setup failed:', err?.message ?? err);
  }
  syncDealAlertUi();
}

function optinDismissed() {
  try { return !!localStorage.getItem(DEAL_OPTIN_DISMISS_KEY); } catch { return false; }
}

/**
 * Every notification state the hub's deals block can be in, in one place. The
 * point is that a student receiving nothing can always see WHY: silence with no
 * explanation is the state that makes people stop trusting the app.
 *
 *   unsupported  — an iOS tab before Add to Home Screen; say so, since installing
 *                  is the fix and nothing else here will work until they do
 *   switched off — their own choice, in Account. Say it and offer nothing: a
 *                  "fix this" prompt under a switch they deliberately turned off
 *                  is nagging, not help
 *   default      — the soft ask (the only gesture that may call requestPermission)
 *   denied       — blocked at the browser; we cannot re-prompt, so just say it
 *   granted, no endpoint — the silent-failure case; offer the repair
 *   granted, endpoint    — "alerts on"
 */
function syncDealAlertUi() {
  const state = $('deals-alert-state');
  const optin = $('deals-optin');
  const fix = $('deals-alert-fix');
  const native = Boolean(nativePush());
  const supported = native || ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
  const perm = supported ? pushPermission() : null;

  let label = '';
  let showOptin = false;
  let showFix = false;

  if (!supported) {
    // Only worth saying on iOS, where installing genuinely unlocks it. Anywhere
    // else "unsupported" is a dead end the student cannot act on.
    label = isIosSafariTab() ? 'add to home screen for alerts' : '';
  } else if (native ? !nativePushServer : !vapidKey) {
    label = '';                                    // server has push disabled — not their problem
  } else if (perm === 'denied') {
    label = 'alerts blocked';
  } else if (!dealAlertsOn) {
    label = 'alerts off';                          // their own switch — no repair offered
  } else if (perm === 'default') {
    showOptin = !optinDismissed();
    label = showOptin ? '' : 'alerts off';
  } else if (pushReady === false) {
    label = 'alerts off';
    showFix = true;
  } else if (pushReady === true) {
    label = 'alerts on';
  }

  state.textContent = label;
  state.hidden = !label;
  fix.hidden = !showFix;
  // The repair line carries the actual reason when we have one. Without it the
  // student sees the same "not registered yet" whether their browser refused the
  // prompt, the push service was unreachable, or the save failed — three
  // different problems with three different next steps.
  $('deals-alert-why').textContent = pushFailNote;
  $('deals-alert-why').hidden = !(showFix && pushFailNote);
  // The opt-in card LAST: when it is no longer wanted (Not now, or alerts just
  // turned on) it folds away rather than blinking out (collapseAway), and the
  // fold measures the layout it lands in, so everything above must already be
  // drawn. Left alone while a fold is running, which would otherwise be cut off.
  if (optin.dataset.collapsing) return;
  if (showOptin) optin.hidden = false;
  else collapseAway(optin);
}

/**
 * Turn a subscribe failure into something a student can act on. The three that
 * actually happen in the field are worth naming; anything else keeps its own
 * message, because a specific string a student can read out beats "something
 * went wrong" when the next step is them telling us what they saw.
 */
function pushErrorNote(err) {
  const msg = String(err?.message ?? err ?? '');
  const name = err?.name ?? '';
  if (name === 'NotAllowedError') return 'Your browser refused the notification prompt.';
  // Chrome on a device with no Google Play services, and every browser when the
  // push service itself is unreachable.
  if (name === 'AbortError' || /registration failed|service not available/i.test(msg)) {
    return 'Your browser could not reach its push service. Check your connection and try again.';
  }
  if (/^(subscribe|notify) failed: \d\d\d$/.test(msg)) return 'We could not save this device. Try again.';
  if (/never became ready/i.test(msg)) return 'The app did not finish setting up on this device. Reload and try again.';
  if (/timed out/i.test(msg)) return 'The push service did not answer. Try again in a moment.';
  return msg || 'Something stopped this device registering.';
}

// iOS gates PushManager behind an installed PWA, so a Safari tab reports push as
// unsupported outright. Distinguishing it matters: on iOS the student can fix it
// (Share → Add to Home Screen), everywhere else "unsupported" means nothing they
// can do.
function isIosSafariTab() {
  const iOS = /iPad|iPhone|iPod/.test(navigator.userAgent)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);   // iPadOS
  return iOS && !window.InstallPrompt?.isInstalled?.();
}

/**
 * Ask for notification permission. MUST be called with NOTHING awaited before it
 * in the handler — that is the whole reason it exists as its own function.
 *
 * requestPermission() needs transient user activation, and an `await` spends it:
 * the browser sees the call arrive a network round-trip after the tap and is
 * entitled to refuse. Safari does refuse, and the promise it hands back can sit
 * unsettled forever rather than rejecting — which is worse than a refusal,
 * because the caller then never reaches the code that would put the switch back.
 *
 * So: call this FIRST, keep the promise, and do the network work while it is in
 * flight. Awaiting the result later is fine; only the CALL has to be in the
 * gesture. The timeout is the backstop for the never-settles case.
 */
function askNotificationPermission() {
  if (!('Notification' in window)) return Promise.resolve('unsupported');
  if (Notification.permission !== 'default') return Promise.resolve(Notification.permission);
  let p;
  try {
    p = Promise.resolve(Notification.requestPermission());
  } catch {
    return Promise.resolve('default');           // older callback-only signature
  }
  return Promise.race([
    p.catch(() => 'default'),
    new Promise((resolve) => setTimeout(() => resolve('timeout'), 60_000)),
  ]);
}

/**
 * The one path that turns deal alerts on, shared by the soft opt-in and the
 * Account switch.
 *
 * It reports success ONLY when the server ends up holding an endpoint for this
 * device. Both callers used to be able to finish "successfully" having created
 * no subscription at all — the permission branch is skipped when `vapidKey` is
 * null or permission is not granted, nothing throws, and the switch was left
 * reading "on" over a server that could not reach this device. It looked fine
 * until the next launch, when the truth arrived from /api/me/deals and the
 * switch went back to off on its own.
 *
 * @returns {Promise<boolean>} whether alerts are genuinely on now
 */
async function enablePushAlerts(permPromise) {
  if (nativePush()) return enableNativePush();
  // The caller started the permission request inside its gesture; if it didn't,
  // this is still correct, just liable to be refused.
  const permP = permPromise ?? askNotificationPermission();
  if (!vapidKey) await initPush();
  const perm = await permP;
  if (perm !== 'granted') {
    dealAlertsOn = false;
    // 'timeout' is the never-settled case: the prompt was never really put to
    // them, so say that rather than "you declined".
    pushFailNote = perm === 'timeout'
      ? 'Your browser never answered the permission prompt. Try again.'
      : perm === 'unsupported'
        ? 'This browser cannot show notifications.'
        : perm === 'default'
          // Dismissed — or never shown at all: after enough dismissals the
          // browser quiets the prompt and resolves 'default' with no UI. From
          // the outside that is "the switch refuses and nothing says why".
          ? 'The notification prompt went unanswered. If you never saw one, your browser is quieting prompts for this site — allow notifications in your browser\'s site settings, then try again.'
          : '';                                  // an explicit Block gets deals-blocked-note instead
    return false;
  }
  if (!vapidKey) {
    // Two different states end here, and only one is fixable from the student's
    // side. pushInitDone latched = the server ANSWERED and said it has no push
    // keys (publicKey: null) — true until someone configures the server, so
    // "reload and try again" would be a lie. Not latched = the key fetch itself
    // failed this session (initPush above retries it); a reload can fix that.
    // (This branch used to be the ONE enable path that failed with no note and
    // no switch movement — a switch that silently refuses.)
    pushFailNote = pushInitDone
      ? 'Deal alerts aren\'t available right now. Try again later.'
      : 'Alerts could not be set up. Reload the app and try again.';
    return false;
  }
  // Record the INTENT before attempting the subscribe, and in this order.
  // A student who said yes and whose endpoint then failed to register has opted
  // in with a broken device, not opted out: leaving dealAlertsOn false here made
  // syncDealAlertUi read it as "their own switch, no repair offered" and hide the
  // very explanation they need. /push/subscribe would set the flag too, but it is
  // the call that just failed.
  dealAlertsOn = true;
  const saved = await authFetch('/api/me/notify', { method: 'PATCH', body: JSON.stringify({ dealAlerts: true }) });
  // authFetch resolves on a 4xx; unchecked, a rejected opt-in read as success.
  if (!saved.ok) throw new Error(`notify failed: ${saved.status}`);
  // initPush above may already have subscribed on its own — it does that whenever
  // permission was granted by the time it ran, which is every re-enable and any
  // prompt the browser answered instantly. Subscribing again would be harmless
  // (the server upserts) but it is a second pushManager.subscribe and a second
  // round trip for nothing.
  if (pushReady !== true) await subscribePush();  // throws if the endpoint never lands
  pushFailNote = '';
  pushReady = true;
  return true;
}

async function enableDealAlerts() {
  const permP = askNotificationPermission();     // FIRST — see askNotificationPermission
  const btn = $('deals-optin-yes');
  btn.disabled = true;
  try {
    await enablePushAlerts(permP);
  } catch (err) {
    // Permission may well have been granted and only the subscribe failed, so
    // this is not "they said no" — it is the repairable state, and
    // syncDealAlertUi below is what offers the repair.
    pushReady = false;
    pushFailNote = pushErrorNote(err);
    console.warn('[push] enable failed:', err?.message ?? err);
  }
  btn.disabled = false;
  setDealsToggle(dealAlertsOn);
  // Folds the card away if alerts are now on or need repair; keeps it if the
  // browser's prompt was dismissed and the question is still open (see its end).
  syncDealAlertUi();
}

// The explicit repair for "permission granted, no endpoint on file".
async function retryPushSubscribe() {
  const btn = $('deals-alert-retry');
  btn.disabled = true;
  btn.textContent = 'Fixing…';
  try {
    if (nativePush()) {
      await registerNativePush();
    } else {
      if (!vapidKey) await initPush();
      // Throw the browser's own subscription away first. This path is reached
      // precisely when the endpoint we hold is unusable, and getSubscription()
      // would otherwise hand the same dead one back to be re-uploaded.
      try {
        const reg = await swReady();
        const sub = await reg.pushManager.getSubscription();
        if (sub) await sub.unsubscribe();
      } catch { /* nothing to drop */ }
      await subscribePush();
    }
    pushReady = true;
    dealAlertsOn = true;
    pushFailNote = '';
  } catch (err) {
    pushReady = false;
    pushFailNote = pushErrorNote(err);
    console.warn('[push] retry failed:', err?.message ?? err);
  }
  btn.disabled = false;
  btn.textContent = 'Fix it';
  setDealsToggle(dealAlertsOn);
  syncDealAlertUi();
}

function dismissDealOptin() {
  try { localStorage.setItem(DEAL_OPTIN_DISMISS_KEY, '1'); } catch { /* private mode */ }
  syncDealAlertUi();          // reads "alerts off" now, and folds the card away (see its end)
}

// navigator.serviceWorker.ready has no failure mode: if registration failed
// (the register() call swallows its error) it never resolves, and an await on
// it freezes whichever handler is holding the switch disabled — with no
// :disabled styling, that reads as a switch that ignores taps. Race a timeout.
function swReady(ms = 10_000) {
  return Promise.race([
    navigator.serviceWorker.ready,
    new Promise((_, reject) => setTimeout(() => reject(new Error('service worker never became ready')), ms)),
  ]);
}

async function subscribePush() {
  // No key means the server has push disabled: subscribing is impossible, and
  // without this guard urlBase64ToUint8Array(null) throws a raw TypeError that
  // reaches the student's fail note verbatim (the "Fix it" path gets here even
  // when initPush could not produce a key).
  if (!vapidKey) throw new Error('Deal alerts aren\'t available right now. Try again later.');
  const reg = await swReady();
  const appKey = urlBase64ToUint8Array(vapidKey);
  let sub = await reg.pushManager.getSubscription();
  // A subscription is bound to the applicationServerKey it was minted with. If
  // the server's keypair has changed since, the push service answers every send
  // with 403 "credentials do not correspond" — the endpoint is alive, reusable
  // and completely dead. getSubscription() hands the same one back forever, so
  // reusing it blindly makes that state unrecoverable: the client keeps
  // re-uploading the rejected endpoint on every load. Compare, and re-mint.
  if (sub && !sameAppServerKey(sub.options?.applicationServerKey, appKey)) {
    try { await sub.unsubscribe(); } catch { /* already gone */ }
    sub = null;
  }
  sub ??= await mintPushSubscription(reg, appKey);
  const { endpoint, keys } = sub.toJSON();
  const res = await authFetch('/api/me/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint, keys }),
  });
  // authFetch resolves on a 4xx, so without this a rejected subscribe would
  // leave the switch reading "on" with nothing stored server-side.
  if (!res.ok) throw new Error(`subscribe failed: ${res.status}`);
}

// pushManager.subscribe() is the one await in the enable path with no backstop
// of its own, and it needs one twice over: right after an unsubscribe() the
// push service is still tearing the old token down, and a subscribe() inside
// that window can reject with AbortError — or simply never settle, which would
// hang the caller (and the disabled switch above it) forever. So: race a hard
// timeout, and give the teardown one short-fuse retry to finish. A second
// failure is a real outage and is thrown to the caller for the fail note.
// The repair path (retryPushSubscribe) unsubscribes deliberately, so it walks
// straight into this race every time; the timeout is what keeps the never-
// settles case from freezing the UI.
async function mintPushSubscription(reg, appKey) {
  const attempt = () => Promise.race([
    reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: appKey }),
    new Promise((_, reject) => setTimeout(() => reject(new Error('push subscribe timed out')), 20_000)),
  ]);
  try {
    return await attempt();
  } catch (err) {
    if (err?.name === 'NotAllowedError') throw err;   // permission problem — a retry cannot help
    await new Promise((r) => setTimeout(r, 3000));
    return attempt();
  }
}

function sameAppServerKey(stored, want) {
  if (!stored) return false;
  const a = new Uint8Array(stored);
  return a.length === want.length && a.every((v, i) => v === want[i]);
}

// Standard VAPID key decoder: base64url → the Uint8Array PushManager expects.
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

/* ---------- notifications in the iPhone app ----------
   Everything above is web push, which Apple does not offer inside an App Store
   app. There, iOS itself is asked: it shows its own prompt (once, ever), gives
   this phone a device token, and the server sends to that through Apple
   (src/lib/apns.js). From there on it is the same switch, the same caps and the
   same deals.

   nativePush() is null in every browser and in app builds that predate the
   plugin, so nothing above changes for them. */

let nativePerm = null;          // 'granted' | 'denied' | 'prompt', null until iOS has been asked
let nativePushServer = false;   // the server holds an Apple push key
let nativeTokenSent = false;    // this phone's token has reached the server for THIS student
let nativeWantsOn = false;      // they went to Settings from the switch, so a Yes there means on
let nativeTokenWaiter = null;
let nativeRegistering = null;   // one registration at a time: the first ask and a deals load can overlap
const NATIVE_ENDPOINT_KEY = 'wr-ios-push-endpoint';

function nativePush() {
  return nativePlugins()?.PushNotifications ?? null;
}

// One answer to "may we notify here", in the browser's words, whichever of the
// two is being asked. null = this device cannot be asked at all.
function pushPermission() {
  if (nativePush()) return nativePerm === 'prompt' ? 'default' : nativePerm;
  return 'Notification' in window ? Notification.permission : null;
}

function wireNativePush() {
  const push = nativePush();
  if (!push) return;
  const settle = (err, token) => { nativeTokenWaiter?.(err, token); nativeTokenWaiter = null; };
  push.addListener('registration', (t) => settle(null, t?.value));
  push.addListener('registrationError', (e) => settle(new Error(e?.error || 'iOS could not register this phone.')));
  push.addListener('pushNotificationActionPerformed', (e) => {
    if (e?.actionId === 'tap') openNotificationUrl(e.notification?.data?.url);
  });
}

// The same three destinations sw.js picks between: a spot, the deals list, or
// just the app. The plugin holds a tap that LAUNCHED the app until boot() adds
// the listener, which can be before sign-in has been checked, hence the stash.
function openNotificationUrl(url) {
  const spot = readSpotParam(url);
  if (spot) { queueSpot(spot); return; }
  let q;
  try { q = new URL(url, location.origin).searchParams; } catch { return; }
  if (!q.has('deal') && !q.has('deals')) return;
  if ($('app').hidden) pendingDealLink = { id: q.get('deal') };
  else openDealsSheet(q.get('deal'));
}

function registerNativePush() {
  nativeRegistering ??= sendNativeToken().finally(() => { nativeRegistering = null; });
  return nativeRegistering;
}

async function sendNativeToken() {
  const token = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => { nativeTokenWaiter = null; reject(new Error('Apple’s push service timed out')); }, 15_000);
    nativeTokenWaiter = (err, value) => { clearTimeout(timer); if (err || !value) reject(err ?? new Error('no token')); else resolve(value); };
    nativePush().register().catch((err) => nativeTokenWaiter?.(err));
  });
  let sandbox = false;
  try { sandbox = (await nativePlugins()?.WeRewardsNative?.pushEnvironment())?.sandbox === true; } catch { /* a store build */ }
  const res = await authFetch('/api/me/push/subscribe-ios', { method: 'POST', body: JSON.stringify({ token, sandbox }) });
  if (!res.ok) throw new Error(`subscribe failed: ${res.status}`);
  nativeTokenSent = true;
  try { localStorage.setItem(NATIVE_ENDPOINT_KEY, (await res.json()).endpoint); } catch { /* only costs the clean-up below */ }
}

// Switched off in iOS Settings. Apple still answers "delivered" for a phone that
// will show nothing, so while the server holds this phone it believes it reached
// the student and never falls back to email. Take the phone off the list.
async function dropNativeEndpoint() {
  let endpoint = null;
  try { endpoint = localStorage.getItem(NATIVE_ENDPOINT_KEY); } catch { /* site data blocked */ }
  if (!endpoint) return;
  const res = await authFetch('/api/me/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) });
  if (!res.ok) return;                       // kept, so the next open tries again
  nativeTokenSent = false;
  try { localStorage.removeItem(NATIVE_ENDPOINT_KEY); } catch { /* as above */ }
}

async function readNativePushState() {
  if (!nativePushServer) {
    const res = await authFetch('/api/me/push/public-key');
    if (res.ok) nativePushServer = (await res.json())?.ios === true;
  }
  nativePerm = (await nativePush().checkPermissions())?.receive ?? null;
}

// Runs with every deals load, which includes each return to the app: that is
// what notices a permission changed in Settings, and what re-sends the token,
// since Apple may change it between launches. Never prompts.
async function initNativePush() {
  try {
    await readNativePushState();
    if (nativePerm === 'denied') await dropNativeEndpoint();
    if (nativePerm === 'granted' && nativePushServer && (dealAlertsOn || nativeWantsOn)
        && (!nativeTokenSent || pushReady === false)) {
      await finishNativeEnable();
    }
  } catch (err) {
    console.warn('[push] setup failed:', err?.message ?? err);
  }
  setDealsToggle(dealAlertsOn);
  syncDealAlertUi();
}

// Permission is granted; make it true on the server too. The route records the
// opt-in along with the token.
async function finishNativeEnable() {
  dealAlertsOn = true;
  nativeWantsOn = false;
  try {
    await registerNativePush();
    pushReady = true;
    pushFailNote = '';
    return true;
  } catch (err) {
    pushReady = false;
    pushFailNote = pushErrorNote(err);
    console.warn('[push] iOS registration failed:', err?.message ?? err);
    return false;
  }
}

async function enableNativePush() {
  if (!nativePushServer || nativePerm === null) await readNativePushState();
  if (!nativePushServer) {
    // Checked BEFORE the prompt: iOS shows it once, and a Yes to notifications
    // nobody can send would be spent for nothing.
    pushFailNote = 'Deal alerts aren\'t available right now. Try again later.';
    return false;
  }
  if (nativePerm !== 'granted') nativePerm = (await nativePush().requestPermissions())?.receive ?? null;
  if (nativePerm !== 'granted') return false;
  return finishNativeEnable();
}

/** The first thing a student sees after signing in to the iPhone app. */
async function askNativePushFirst() {
  if (!nativePush()) return;
  await readNativePushState();
  if (nativePerm !== 'prompt' || !nativePushServer) return;
  await enableNativePush();
  setDealsToggle(dealAlertsOn);
  syncDealAlertUi();
  if (nativePerm === 'denied') {
    showToast('No problem. To turn notifications on later, go to Account → Deal alerts.', 'note', 5000);
  }
}

/* ---------- account: the deal-alerts switch ---------- */

// The switch shows what actually happens, not what the server has on file: a
// student whose browser has never granted permission receives nothing, however
// the opt-in flag reads, and a switch sitting on "on" while nothing arrives is
// the kind of thing people stop trusting the app over.
//
// Permission alone was not enough to make that promise. The server also has to
// HOLD an endpoint for this device, and it can be granted without one — a
// subscribe that failed, or an endpoint pruned as dead (src/lib/push.js). That
// is the exact state this switch used to render as "on", so pushReady is part of
// the answer. `null` means not yet known, and is treated as fine rather than
// flickering the switch off on every load.
function setDealsToggle(on) {
  const perm = pushPermission();
  const blocked = perm === 'denied';
  const granted = perm === 'granted';
  const reachable = pushReady !== false;
  $('deals-toggle').setAttribute('aria-checked', on && granted && reachable ? 'true' : 'false');
  // A browser that blocked us is a dead end from here. In the iPhone app the
  // switch still does something: it opens the Settings page that undoes it.
  $('deals-toggle').disabled = blocked && !nativePush();
  if (nativePush()) $('deals-blocked-note').textContent = 'Notifications are off for WeRewards. Tap the switch to open Settings and allow them.';
  $('deals-blocked-note').hidden = !blocked;
  // The reminders note is a statement ABOUT this switch, so it is re-derived
  // whenever this one is repainted (a permission change, a lost endpoint).
  syncRemindersNote();
}

async function onDealsToggle() {
  const wasOn = $('deals-toggle').getAttribute('aria-checked') === 'true';
  const next = !wasOn;
  // iOS never shows its prompt a second time, so a student who said No and has
  // changed their mind is taken to the one screen that can change it. Coming
  // back to the app re-reads the answer (visibilitychange → loadDeals).
  if (next && nativePush() && nativePerm === 'denied') {
    nativeWantsOn = true;
    try { await nativePlugins()?.WeRewardsNative?.openSettings(); } catch { /* the note under the switch still says where */ }
    return;
  }
  // Turning ON is asked for here but not granted here: it needs a permission
  // prompt and a round trip, either of which can fail or never come back. So the
  // switch does NOT move yet. It used to move optimistically, which is how it
  // could sit on "on" all session over a device the server could not reach and
  // then appear to "turn itself off" at the next launch — that was the truth
  // arriving, not a setting being lost.
  //
  // Turning OFF moves immediately: that direction is safe to promise, since the
  // worst case is we stop sending to a device that would have accepted.
  const sw = $('deals-toggle');
  sw.disabled = true;
  if (!next) { dealAlertsOn = false; setDealsToggle(false); }
  // Started before any await, inside this click's gesture — see
  // askNotificationPermission. Cheap and side-effect-free when it isn't needed.
  const permP = next ? askNotificationPermission() : null;
  let ok = true;
  try {
    if (next) {
      // enablePushAlerts owns the whole ON path — permission, the opt-in flag,
      // and the subscription — so the switch and the soft opt-in cannot drift.
      ok = await enablePushAlerts(permP);
    } else {
      // Server-side only: PATCH false deletes every stored endpoint, and an
      // endpoint nobody holds cannot be pushed to — that alone is "off".
      // The browser's own subscription is deliberately KEPT. unsubscribe()
      // tears the push service's token down ASYNCHRONOUSLY, and a re-enable
      // landing inside that window gets an AbortError — or a subscribe() that
      // never settles — out of pushManager.subscribe(). The never-settles case
      // is the worst: it hangs this handler while the switch is disabled, so
      // the switch stays dead for the life of the page ("it won't turn back
      // on"). Keeping the subscription also makes re-enable instant and
      // prompt-free: the same subscription is simply uploaded again.
      const res = await authFetch('/api/me/notify', { method: 'PATCH', body: JSON.stringify({ dealAlerts: false }) });
      if (!res.ok) throw new Error(`notify failed: ${res.status}`);   // catch puts the switch back
      pushReady = false;
    }
  } catch (err) {
    ok = false;
    if (next) { pushReady = false; pushFailNote = pushErrorNote(err); }
    else dealAlertsOn = wasOn;               // the server never heard the opt-out
    console.warn('[push] toggle failed:', err?.message ?? err);
  }
  sw.disabled = false;
  // The switch now shows what is actually true, not what was asked for.
  setDealsToggle(dealAlertsOn);
  // …and the hub's deals block has to agree with it — "alerts on" up there while
  // this reads off is the confusion the whole pushReady thread exists to prevent.
  syncDealAlertUi();
  // A turn-on that failed snaps the switch straight back — which reads as "it
  // won't let me" unless the reason is said HERE, at the switch being touched.
  // The hub's repair line is a different screen entirely. An explicit Block is
  // the one case with its own note (deals-blocked-note, via setDealsToggle).
  const denied = pushPermission() === 'denied';
  const showWhy = next && !ok && Boolean(pushFailNote) && !denied;
  $('deals-fail-note').textContent = showWhy ? pushFailNote : '';
  $('deals-fail-note').hidden = !showWhy;
}

/* ---------- account: the deal-emails switch ----------

   Far simpler than the one above, and the difference is the whole reason both
   exist. The push switch has to reconcile three things that can disagree — a
   browser permission, an endpoint the server holds, and a stored flag — so it
   renders what is TRUE rather than what was asked for. Email has none of that:
   there is no permission to grant, no device to be reachable, and no endpoint
   to go stale. The flag is the entire truth, so the switch can simply move and
   then be corrected if the write fails. */

function applyEmailConfig(on) {
  emailEnabled = Boolean(on);
  $('deal-emails-row').hidden = !emailEnabled;
}

function setDealEmailsToggle(on) {
  $('deal-emails-toggle').setAttribute('aria-checked', on ? 'true' : 'false');
}

async function onDealEmailsToggle() {
  // The row is hidden when mail is off, but hidden is a display rule, not a
  // guarantee. Refusing here keeps the screen and the server in agreement.
  if (!emailEnabled) return;
  const sw = $('deal-emails-toggle');
  const wasOn = sw.getAttribute('aria-checked') === 'true';
  const next = !wasOn;

  // Moves immediately in BOTH directions, unlike the push switch. Turning on is
  // safe to promise here because nothing can refuse it: no prompt, no round trip
  // to a push service, nothing that can come back "granted but unreachable".
  dealEmailsOn = next;
  setDealEmailsToggle(next);
  sw.disabled = true;
  try {
    // Only this key. Sending both would let a stale Account screen overwrite the
    // push switch with whatever it happened to be showing.
    const res = await authFetch('/api/me/notify', {
      method: 'PATCH',
      body: JSON.stringify({ dealEmails: next }),
    });
    if (!res.ok) throw new Error(`notify failed: ${res.status}`);
  } catch (err) {
    dealEmailsOn = wasOn;                    // the server never heard it
    setDealEmailsToggle(wasOn);
    console.warn('[email] deal-emails toggle failed:', err?.message ?? err);
  }
  sw.disabled = false;
}


/* ---------- account: the weekly-reminders switch (migration-060) ----------

   Same shape as the deal-emails switch above and for the same reason: the flag
   is the entire truth, so the switch may move immediately and be put back if the
   write fails. No permission to grant, no endpoint to go stale.

   The one thing it does owe the student is honesty about a dependency. The
   server's claim_reminder_pushes requires push_opt_in AND a stored student
   endpoint, so with Deal alerts off these cannot arrive however this switch
   reads. Rather than show an "on" switch that silently delivers nothing, the
   note under the row says what else has to be on. */

function setRemindersToggle(on) {
  $('reminders-toggle').setAttribute('aria-checked', on ? 'true' : 'false');
  syncRemindersNote();
}

function syncRemindersNote() {
  const note = $('reminders-fail-note');
  // Read the deal-alerts switch's own aria-checked rather than dealAlertsOn: that
  // attribute is the EFFECTIVE truth (setDealsToggle folds in the browser
  // permission and whether the server still holds an endpoint), and the stored
  // flag can be true while none of that holds. Reusing it means this note cannot
  // drift from the switch it is talking about.
  const alertsLive = $('deals-toggle').getAttribute('aria-checked') === 'true';
  // Only worth saying when the switch is ON and therefore making a promise it
  // cannot keep. Off-and-undeliverable needs no explanation.
  const stranded = remindersOn && !alertsLive;
  note.hidden = !stranded;
  if (stranded) note.textContent = 'Turn on Deal alerts above and these will start arriving too.';
}

async function onRemindersToggle() {
  const sw = $('reminders-toggle');
  const wasOn = sw.getAttribute('aria-checked') === 'true';
  const next = !wasOn;

  remindersOn = next;
  setRemindersToggle(next);
  sw.disabled = true;
  try {
    // Only this key, for the same reason the other switches send only theirs: a
    // stale Account screen must not overwrite a sibling switch with whatever it
    // happened to be showing.
    const res = await authFetch('/api/me/notify', {
      method: 'PATCH',
      body: JSON.stringify({ reminders: next }),
    });
    if (!res.ok) throw new Error(`notify failed: ${res.status}`);
  } catch (err) {
    remindersOn = wasOn;                     // the server never heard it
    setRemindersToggle(wasOn);
    console.warn('[reminders] toggle failed:', err?.message ?? err);
  }
  sw.disabled = false;
}


/* ---------- nearby spots: "you're walking past somewhere new" ----------

   The one notification in this app the SERVER does not send. Deal alerts and
   the operator's application alerts are web push, delivered to an endpoint the
   server holds; this one is shown by this page, on the service worker this
   browser already registered, while the app is open.

   That is forced, not chosen. There is no background geolocation on the web:
   navigator.geolocation does not exist inside a service worker, the Geofencing
   API was withdrawn from Chrome in 2018 and shipped nowhere else, and Periodic
   Background Sync cannot read a position even where it runs. The only moment a
   proximity test is possible at all is while a page is alive — so that is when
   this runs, and the Account screen's wording says so rather than implying a
   watcher that follows the student around with the app closed.

   WHAT THE SERVER IS STILL FOR (src/lib/nearby.js, migration-051): the two
   facts this page cannot hold — "have I already told them about this spot",
   which has to survive a reinstall, and "may they be interrupted at all right
   now", which is shared with deal alerts. Nothing below decides either. It
   works out WHERE the student is, and asks.

   TWO PERMISSIONS, and this is the part most likely to trip someone reading
   this later. Geolocation says where they are; NOTIFICATIONS is what lets us
   show anything at all. A student can easily have one and not the other — most
   will already have granted notifications through the deal-alerts flow — so the
   enable path asks for whichever are missing, notifications FIRST because that
   is the one that needs a user gesture (see askNotificationPermission). */

// Fallbacks only. The live values arrive from GET /api/public-config so the
// radius and dwell can be retuned from the environment without a rebuild; these
// exist so the watcher still behaves sanely if that fetch failed.
const NEARBY_DEFAULTS = { radiusMeters: 150, dwellSeconds: 30 };

// A fix this vague cannot answer "am I within 150m of that door", and acting on
// one is how a student gets told they are passing a shop on the other side of
// campus. Cell-tower and coarse wifi fixes routinely report 500m-3km; a phone
// with GPS in a street reports 5-30m. Dropping everything above this is the
// single most effective false-positive filter here, ahead of even the dwell.
const NEARBY_ACCURACY_MAX_M = 100;

// Leaving takes more than arriving did. Without this a student standing right
// on the boundary has their dwell timer reset by every GPS wobble and is never
// notified at all — the failure mode is silence, which is invisible.
const NEARBY_EXIT_FACTOR = 1.35;

// Re-check the candidate list at most this often. watchPosition can fire every
// second or two while walking, and the filter below runs over every vendor.
const NEARBY_MIN_INTERVAL_MS = 5000;

const NEARBY_OPTIN_DISMISS_KEY = 'wr-nearby-optin-dismissed';

// The student's own switch (Account → Nearby spots), mirrored from the server.
// Defaults on, like the other two, and is written back to FALSE by this file
// when the device says location is denied or unavailable — so it never sits on
// over a phone that could never deliver. See onNearbyGeoError.
let nearbyOn = true;
let nearbyConfig = { ...NEARBY_DEFAULTS };
let nearbyWatchId = null;
// vendorId → the timestamp we first saw them inside the radius. This map IS the
// dwell test; an entry disappearing is what "they left" means.
let nearbyDwell = new Map();
// One claim in flight at a time per spot. watchPosition keeps firing while the
// request is out, and without this a thirty-second dwell posts a dozen claims.
let nearbyClaiming = new Set();
// Spots this PAGE has already fired for. The durable guard is the server's
// ledger; this only stops a second notification inside one session while the
// balances payload still says `visited: false` (it is refreshed on earn, but
// not necessarily before the next position update).
let nearbyFired = new Set();
let nearbyLastScanAt = 0;
// The live PermissionStatus, kept so its 'change' event can flip the switch off
// the moment a student revokes location in their OS settings. Held rather than
// re-queried because the event is the only way to hear about that at all.
let nearbyPermStatus = null;
// initNearby() runs from loadDeals(), which re-runs on every foreground
// return. The watcher is safe to re-enter, but the explanatory card is not:
// without this it would reappear on every return until dismissed, which is
// the behaviour of a nag rather than an offer.
let nearbyInitDone = false;

/** Live radius/dwell from /api/public-config; falls back to the constants. */
function applyNearbyConfig(cfg) {
  const r = Number(cfg?.radiusMeters);
  const d = Number(cfg?.dwellSeconds);
  nearbyConfig = {
    radiusMeters: Number.isFinite(r) && r > 0 ? r : NEARBY_DEFAULTS.radiusMeters,
    dwellSeconds: Number.isFinite(d) && d >= 0 ? d : NEARBY_DEFAULTS.dwellSeconds,
  };
}

// Both halves have to exist for this feature to do anything: somewhere to read
// a position from, and somewhere to show the result. A desktop Safari tab has
// geolocation and no service worker notifications; an iOS tab has neither.
function nearbySupported() {
  return 'geolocation' in navigator
    && 'serviceWorker' in navigator
    && 'Notification' in window;
}

/**
 * What the browser thinks of our location permission, WITHOUT asking for it.
 *
 * The Permissions API is the only way to learn "denied" without firing a
 * request, and it is missing on older Safari — where the honest answer is
 * 'unknown', not 'prompt'. Treating unknown as prompt would be worse than it
 * sounds: it is what makes an app fire a geolocation request at a student who
 * has already refused one, which some browsers answer by silently never
 * resolving the callback at all.
 */
async function nearbyGeoPermission() {
  if (!('geolocation' in navigator)) return 'unsupported';
  try {
    if (!navigator.permissions?.query) return 'unknown';
    const st = await navigator.permissions.query({ name: 'geolocation' });
    return st?.state ?? 'unknown';
  } catch {
    // Some engines throw on an unrecognised permission name rather than
    // rejecting. Same answer: we cannot tell.
    return 'unknown';
  }
}

/**
 * Watch for the student revoking (or granting) location in their OS or browser
 * settings while the app is open.
 *
 * This is the whole of the "turn the switch off if they take it away later"
 * promise. Nothing else can see it happen: a revoked permission produces no
 * error until the next position request, and on a page that has already stopped
 * watching there may never be one.
 */
async function watchNearbyPermission() {
  if (nearbyPermStatus) return;                       // already listening
  try {
    if (!navigator.permissions?.query) return;
    const st = await navigator.permissions.query({ name: 'geolocation' });
    if (!st || typeof st.addEventListener !== 'function') return;
    nearbyPermStatus = st;
    st.addEventListener('change', () => {
      if (st.state === 'denied') {
        // Their choice, made elsewhere. Record it so the Account screen agrees
        // with their phone rather than showing a switch that does nothing.
        void disableNearby('Location is off for WeRewards on this device.');
      } else if (st.state === 'granted' && nearbyOn) {
        startNearbyWatch();
      }
    });
  } catch { /* no Permissions API — the error path in the watcher covers us */ }
}

/**
 * Decide what this feature should be doing, and do it. Called after the
 * catalogue and the notification state have both loaded, and again whenever the
 * app comes back to the foreground.
 *
 * Deliberately never asks for a permission. Everything here is either silent or
 * a card the student can ignore — the actual request happens in
 * onNearbyOptinEnable and onNearbyToggle, both of which are gestures.
 */
async function initNearby() {
  // Re-entrant by design: only the first pass may raise the card, but every
  // pass re-reads the permission and re-renders the switch, because both can
  // have changed in another tab or in the OS settings while we were away.
  const first = !nearbyInitDone;
  nearbyInitDone = true;
  if (!nearbySupported()) {
    // Nothing to offer and nothing to fix: hide the row rather than show a dead
    // switch. Same reasoning as the Deal emails row — a control that cannot do
    // anything reads as a promise.
    $('nearby-row').hidden = true;
    return;
  }
  $('nearby-row').hidden = false;

  const perm = await nearbyGeoPermission();
  void watchNearbyPermission();

  if (perm === 'denied') {
    // They have refused location at some point. The switch must not sit on over
    // that, and we cannot re-prompt — the popup in openNearbyHelp is the only
    // route back, and it is offered when they touch the switch, not now.
    if (nearbyOn) await disableNearby(null);
    setNearbyToggle();
    return;
  }

  if (!nearbyOn) { setNearbyToggle(); return; }

  if (perm === 'granted' && Notification.permission === 'granted') {
    startNearbyWatch();
  } else if (first && !nearbyOptinDismissed()) {
    // On by default, but not yet usable: one card explaining what it does, with
    // the button that spends the gesture. A cold geolocation prompt on app open
    // is refused far more often, and on the web a refusal is close to permanent.
    showNearbyOptin();
  }
  setNearbyToggle();
}

function nearbyOptinDismissed() {
  try { return localStorage.getItem(NEARBY_OPTIN_DISMISS_KEY) === '1'; }
  catch { return false; }
}

function showNearbyOptin() {
  $('nearby-optin').hidden = false;
}

function dismissNearbyOptin() {
  try { localStorage.setItem(NEARBY_OPTIN_DISMISS_KEY, '1'); } catch { /* private mode */ }
  // Faded and folded, not flipped (see collapseAway); the spot cards below
  // get the room, so their reward rows are re-fitted once it has gone.
  collapseAway($('nearby-optin'), fitCardRewards);
}

/**
 * The explanatory card's Enable button. The one place both permissions are
 * asked for together.
 *
 * ORDER IS LOAD-BEARING. Notification.requestPermission() must be called with
 * nothing awaited before it — it needs the transient activation from this tap
 * and an await spends it (see askNotificationPermission, and note that Safari
 * answers a late call with a promise that never settles). Geolocation has no
 * such rule, so it goes second, after the notification answer is in.
 */
async function onNearbyOptinEnable() {
  const btn = $('nearby-optin-enable');
  btn.disabled = true;
  // FIRST, inside the gesture. Nothing above this line may await.
  const permP = askNotificationPermission();
  try {
    const notif = await permP;
    if (notif !== 'granted') {
      // Without this there is nowhere to show the notification, so enabling
      // location would buy nothing. Leave the switch alone — this is a
      // notifications problem, and the deal-alerts row already explains it.
      $('nearby-optin-note').textContent = notif === 'denied'
        ? 'Notifications are blocked for WeRewards, so there’s nowhere to show this. Allow them in your browser settings first.'
        : 'We need permission to show notifications before this can work.';
      $('nearby-optin-note').hidden = false;
      return;
    }
    const ok = await requestNearbyLocation();
    if (ok) {
      dismissNearbyOptin();
      startNearbyWatch();
    } else {
      $('nearby-optin-note').textContent = 'Location is off for WeRewards, so we can’t tell when you’re nearby. You can turn this on later in Account.';
      $('nearby-optin-note').hidden = false;
    }
  } finally {
    btn.disabled = false;
    setNearbyToggle();
  }
}

/**
 * Ask for location once, and answer whether we ended up with it.
 *
 * THIS is where "if anything comes back as not enabled, turn it off" is
 * implemented, and the distinction it draws is deliberate:
 *
 *   PERMISSION_DENIED (1)      — they said no. Switch off.
 *   POSITION_UNAVAILABLE (2)   — the device cannot produce a fix at all, which
 *                                is what location services being off system-wide
 *                                looks like from here. Switch off.
 *   TIMEOUT (3)                — nothing was refused; the fix just did not
 *                                arrive in time. Switch LEFT ON. A student in a
 *                                lift or a basement must not silently lose a
 *                                feature they never turned off, and this is the
 *                                one error here that is routinely transient.
 *
 * The same three codes are treated more conservatively once the watch is
 * running — see onNearbyGeoError.
 */
function requestNearbyLocation() {
  return new Promise((resolve) => {
    if (!('geolocation' in navigator)) { void disableNearby(null); resolve(false); return; }
    let settled = false;
    const done = (v) => { if (!settled) { settled = true; resolve(v); } };
    navigator.geolocation.getCurrentPosition(
      () => done(true),
      (err) => {
        if (err?.code === 1 || err?.code === 2) {
          void disableNearby(err?.code === 1
            ? 'Location is off for WeRewards on this device.'
            : 'This device couldn’t provide a location.');
        }
        done(false);
      },
      // A generous timeout: this runs once, from a tap, and the student is
      // watching. A cold GPS fix outdoors is routinely 10-20 seconds.
      { enableHighAccuracy: true, timeout: 25_000, maximumAge: 60_000 }
    );
  });
}

/**
 * Start following the student's position.
 *
 * enableHighAccuracy is ON. It costs battery, and it is not optional at a 150m
 * radius: the coarse wifi/cell fix a browser hands back without it is commonly
 * accurate to several hundred metres, which cannot answer the only question
 * this feature asks. NEARBY_ACCURACY_MAX_M then throws away whatever still
 * arrives too vague to use.
 *
 * The watch is stopped whenever the page is hidden (see the visibilitychange
 * wiring), so "high accuracy" only ever means "while they are looking at it".
 */
function startNearbyWatch() {
  if (nearbyWatchId !== null || !nearbySupported() || !nearbyOn) return;
  if (Notification.permission !== 'granted') return;   // nowhere to show it
  try {
    nearbyWatchId = navigator.geolocation.watchPosition(
      onNearbyPosition,
      onNearbyGeoError,
      { enableHighAccuracy: true, timeout: 30_000, maximumAge: 15_000 }
    );
  } catch {
    nearbyWatchId = null;
  }
}

function stopNearbyWatch() {
  if (nearbyWatchId === null) return;
  try { navigator.geolocation.clearWatch(nearbyWatchId); } catch { /* already gone */ }
  nearbyWatchId = null;
  // Dwell is wall-clock, so a timer left running across a backgrounded app
  // would "complete" on a spot the student walked away from ten minutes ago.
  nearbyDwell.clear();
}

/**
 * A watch error, which is a different situation from the one-shot ask above:
 * the student already granted this once, and the app is now running in their
 * pocket where transient failures are normal.
 *
 * So only an explicit revoke (code 1) turns the switch off here. A device that
 * momentarily cannot produce a fix (code 2 indoors, code 3 in a tunnel) is left
 * alone — turning the feature off for a student who walked into a building
 * would be a silent, permanent-feeling loss of something they never touched.
 */
function onNearbyGeoError(err) {
  if (err?.code === 1) {
    stopNearbyWatch();
    void disableNearby('Location is off for WeRewards on this device.');
  }
}

/** Great-circle metres between two points. Accurate far beyond what a 150m
    radius needs, and cheap enough to run over the whole catalogue. */
function metersBetween(aLat, aLon, bLat, bLon) {
  const R = 6371000;
  const rad = (d) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLon = rad(bLon - aLon);
  const s = Math.sin(dLat / 2) * Math.sin(dLat / 2)
    + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(s)));
}

/**
 * The spots this student could be told about. Everything here is a rule the
 * server ALSO enforces, except the two it cannot see (a chain sibling, and what
 * this page has already fired) — the client filters first purely to avoid
 * posting claims that are certain to be refused.
 */
function nearbyCandidates() {
  // A chain the student already knows. migration-048 answers per VENDOR ROW, so
  // a second branch of somewhere they go every week comes back `visited: false`
  // — and "a spot you haven't tried" is simply false about it. pool_id
  // (migration-044) is what makes two rows one business, so it is the right key
  // here even though it exists for the shared purse.
  const knownPools = new Set();
  for (const v of allVendors) if (v.visited && v.poolId) knownPools.add(v.poolId);

  return allVendors.filter((v) => {
    if (v.visited) return false;
    if (nearbyFired.has(v.vendorId)) return false;
    if (v.latitude == null || v.longitude == null) return false;
    if (v.poolId && knownPools.has(v.poolId)) return false;
    // Nothing to walk in for. A spot with no live rewards can still be earned
    // at, but "you haven't earned here yet" is a thin thing to interrupt
    // someone for when there is nothing on the other side of the door.
    if (!(v.rewards ?? []).length) return false;
    return true;
  });
}

/**
 * A position update. Runs the dwell bookkeeping and, at most, starts ONE claim.
 *
 * One, not one per spot in range: the student's cooldown means the server would
 * refuse the rest anyway, and firing several claims to collect several refusals
 * is a round trip per spot for nothing. Saved spots go first — they told us they
 * were interested in that one — then whatever is nearest.
 */
function onNearbyPosition(pos) {
  const now = Date.now();
  if (now - nearbyLastScanAt < NEARBY_MIN_INTERVAL_MS) return;
  nearbyLastScanAt = now;

  const { latitude, longitude, accuracy } = pos?.coords ?? {};
  if (latitude == null || longitude == null) return;
  // Too vague to answer the question. Not an error and not worth a note: it
  // happens constantly indoors and resolves itself the moment they step out.
  if (Number.isFinite(accuracy) && accuracy > NEARBY_ACCURACY_MAX_M) return;

  const enter = nearbyConfig.radiusMeters;
  const exit = enter * NEARBY_EXIT_FACTOR;
  const dwellMs = nearbyConfig.dwellSeconds * 1000;
  const ready = [];

  for (const v of nearbyCandidates()) {
    const d = metersBetween(latitude, longitude, Number(v.latitude), Number(v.longitude));
    const seen = nearbyDwell.get(v.vendorId);
    if (seen == null) {
      if (d <= enter) nearbyDwell.set(v.vendorId, now);
      continue;
    }
    // Already inside. The wider exit radius is what stops boundary jitter
    // restarting the timer forever.
    if (d > exit) { nearbyDwell.delete(v.vendorId); continue; }
    if (now - seen >= dwellMs && !nearbyClaiming.has(v.vendorId)) ready.push({ v, d });
  }

  if (!ready.length) return;
  ready.sort((a, b) => (Number(b.v.favorite) - Number(a.v.favorite)) || (a.d - b.d));
  void claimNearbySpot(ready[0].v);
}

// Anything no longer a candidate (they just earned there, the catalogue
// refreshed) must not keep a dwell timer that would fire the moment it is
// re-added. Called after every loadVendors().
function pruneNearbyDwell() {
  if (!nearbyDwell.size) return;
  const live = new Set(nearbyCandidates().map((v) => v.vendorId));
  for (const id of [...nearbyDwell.keys()]) if (!live.has(id)) nearbyDwell.delete(id);
}

/**
 * Ask the server whether this spot may be announced, and announce it if so.
 *
 * The claim SPENDS the slot server-side before we show anything, so a failure
 * between here and showNotification costs the student one notification. That
 * asymmetry is deliberate and matches the campaign worker: two notifications
 * about one thing is worse than none.
 */
async function claimNearbySpot(v) {
  if (nearbyClaiming.has(v.vendorId)) return;
  nearbyClaiming.add(v.vendorId);
  try {
    const res = await authFetch('/api/me/nearby/claim', {
      method: 'POST',
      body: JSON.stringify({ vendorId: v.vendorId }),
    });
    if (!res.ok) return;
    const { allowed } = await res.json();
    // Refused — cooldown, quiet hours, their cap, or the server knows something
    // this page does not (they earned here five minutes ago). Drop the dwell so
    // the next pass starts the timer again rather than re-claiming instantly.
    if (!allowed) { nearbyDwell.delete(v.vendorId); return; }
    nearbyFired.add(v.vendorId);
    nearbyDwell.delete(v.vendorId);
    await showNearbySpotNotification(v);
  } catch {
    // Offline, or the claim never landed. Nothing was granted, so nothing is
    // lost; the dwell entry stays and the next fix tries again.
  } finally {
    nearbyClaiming.delete(v.vendorId);
  }
}

/**
 * Show it. Through the service worker registration rather than `new
 * Notification(...)`: the constructor does not exist on Android Chrome at all,
 * and it is the registration form that survives the page being backgrounded
 * mid-call — which, for a notification whose entire premise is that the phone is
 * in someone's pocket, is the normal case rather than the edge one.
 */
async function showNearbySpotNotification(v) {
  try {
    const reg = await navigator.serviceWorker.ready;
    // earnRateText, not a second copy of the formatting: it already renders ''
    // for a missing or nonsense rate, which is exactly the "say nothing rather
    // than promise zero" rule this sentence needs.
    const rate = earnRateText(v.pointsPerDollar);
    await reg.showNotification(`You’re near ${v.name}`, {
      body: rate ? `You haven’t earned here yet — ${rate}.` : 'You haven’t earned here yet.',
      icon: '/icons/icon-192.png',
      badge: '/icons/icon-192.png',
      // Its OWN tag family, not the deals one. Sharing 'wr-deals' would make a
      // nearby notification silently REPLACE a deal the student has not read
      // yet (renotify:false in sw.js), destroying a message to deliver an
      // interruption. Per-vendor so two spots can never collapse into one.
      tag: `wr-nearby-${v.vendorId}`,
      renotify: false,
      data: { url: `/?spot=${encodeURIComponent(v.vendorId)}` },
    });
  } catch {
    // The slot is already spent (see claimNearbySpot). Nothing to recover, and
    // nothing the student could act on if we told them.
  }
}

/* ---------- account: the nearby-spots switch ---------- */

/**
 * Render what is TRUE, not what is stored — the rule setDealsToggle follows,
 * and for the same reason: a switch reading "on" while nothing ever arrives is
 * what makes people stop believing the settings screen.
 *
 * "True" here means all three of: they have not opted out, the browser will let
 * us read a position, and it will let us show a notification. The last one is
 * why this reads Notification.permission as well — this feature borrows the
 * deal-alerts permission, and a student who blocked notifications has silenced
 * this too whatever the location permission says.
 */
function setNearbyToggle() {
  const sw = $('nearby-toggle');
  if (!sw) return;
  const geoBlocked = nearbyPermStatus?.state === 'denied';
  const notifBlocked = 'Notification' in window && Notification.permission === 'denied';
  const live = nearbyOn && !geoBlocked && !notifBlocked;
  sw.setAttribute('aria-checked', live ? 'true' : 'false');
  // NOT disabled when location is blocked, unlike the deals switch. Tapping it
  // is how the student reaches the instructions for un-blocking it — a dead
  // control would leave them with a switch that will not move and no way to
  // find out why. It IS disabled when notifications are blocked, because that
  // fix lives on the deal-alerts row above and is already explained there.
  sw.disabled = notifBlocked;
  $('nearby-blocked-note').hidden = !notifBlocked;
}

/**
 * Record that this device cannot do it, and stop pretending otherwise.
 *
 * Written to the SERVER, not just to this page: the student's next launch reads
 * the switch back from /api/me/deals, so a local-only flag would come back on
 * and re-prompt them forever. `reason` is shown at the switch when there is
 * one; null means "just correct the state quietly" (app start-up, where nobody
 * touched anything and a note would be an accusation out of nowhere).
 */
async function disableNearby(reason) {
  stopNearbyWatch();
  nearbyOn = false;
  setNearbyToggle();
  if (reason) {
    $('nearby-fail-note').textContent = reason;
    $('nearby-fail-note').hidden = false;
  }
  try {
    await authFetch('/api/me/notify', {
      method: 'PATCH',
      body: JSON.stringify({ nearbyAlerts: false }),
    });
  } catch {
    // The server still thinks it is on. Harmless: it sends nothing for this
    // feature, so the only cost is this page asking again next launch.
  }
}

/**
 * The switch itself.
 *
 * Turning OFF moves immediately — that direction is always deliverable.
 * Turning ON does not move until it has actually worked, because it can fail in
 * three separate ways (notifications blocked, location refused, location
 * already permanently denied) and a switch that flips on and silently flips
 * back at the next launch is the exact bug the deals switch was rewritten to
 * avoid.
 */
async function onNearbyToggle() {
  const sw = $('nearby-toggle');
  const wasOn = sw.getAttribute('aria-checked') === 'true';
  const next = !wasOn;
  $('nearby-fail-note').hidden = true;
  sw.disabled = true;

  // Started before any await, inside this tap's gesture — askNotificationPermission
  // is only meaningful from one. Cheap and side-effect-free when already granted.
  const permP = next ? askNotificationPermission() : null;
  try {
    if (!next) {
      nearbyOn = false;
      stopNearbyWatch();
      setNearbyToggle();
      const res = await authFetch('/api/me/notify', {
        method: 'PATCH',
        body: JSON.stringify({ nearbyAlerts: false }),
      });
      if (!res.ok) throw new Error(`notify failed: ${res.status}`);
      return;
    }

    // ---- turning on ----
    const notif = await permP;
    if (notif !== 'granted') {
      $('nearby-fail-note').textContent = notif === 'denied'
        ? 'Notifications are blocked for WeRewards, so there’s nowhere to show this.'
        : 'We need permission to show notifications before this can work.';
      $('nearby-fail-note').hidden = false;
      return;
    }

    // The case the whole help sheet exists for. A browser that has recorded a
    // denial will NOT prompt again — getCurrentPosition fails instantly, or on
    // some engines never calls back at all — so re-asking is not an option and
    // pretending to try would just look broken. Show them where the setting is.
    const perm = await nearbyGeoPermission();
    if (perm === 'denied') { openNearbyHelp(); return; }

    if (!(await requestNearbyLocation())) {
      // requestNearbyLocation has already written the opt-out for a denial or
      // an unavailable device; a timeout deliberately leaves the flag alone.
      $('nearby-fail-note').textContent = 'We couldn’t get a location from this device. Try again outside, or check that location is on.';
      $('nearby-fail-note').hidden = false;
      return;
    }

    nearbyOn = true;
    const res = await authFetch('/api/me/notify', {
      method: 'PATCH',
      body: JSON.stringify({ nearbyAlerts: true }),
    });
    if (!res.ok) throw new Error(`notify failed: ${res.status}`);
    dismissNearbyOptin();
    void watchNearbyPermission();
    startNearbyWatch();
  } catch (err) {
    if (next) {
      nearbyOn = false;
      $('nearby-fail-note').textContent = 'We couldn’t save that. Check your connection and try again.';
      $('nearby-fail-note').hidden = false;
    } else {
      nearbyOn = wasOn;                    // the server never heard the opt-out
    }
    console.warn('[nearby] toggle failed:', err?.message ?? err);
  } finally {
    sw.disabled = false;
    setNearbyToggle();
  }
}

/* ---------- "turn location back on" instructions ----------

   Reached only when the browser has already recorded a denial, which is a state
   nothing in a web page can undo: there is no API to re-prompt, and calling
   getCurrentPosition again fails instantly (or, on some engines, never calls
   back at all). Steps are the only thing left to offer.

   Written per platform because the generic version — "check your browser
   settings" — is the kind of help that is technically true and practically
   useless on a phone, where the setting is four screens deep under a name the
   student has no reason to guess. */

function nearbyPlatform() {
  const ua = navigator.userAgent || '';
  const iOS = /iPad|iPhone|iPod/.test(ua)
    || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);   // iPadOS
  const android = /Android/.test(ua);
  // The one that matters for the instructions, not for the feature: an
  // installed app's permissions live under the APP on both mobile platforms,
  // while a tab's live under the browser. Sending someone to the wrong one is
  // the difference between a 20-second fix and giving up.
  const installed = Boolean(window.InstallPrompt?.isInstalled?.())
    || window.matchMedia?.('(display-mode: standalone)')?.matches
    || window.navigator.standalone === true;
  if (iOS) return installed ? 'ios-app' : 'ios-browser';
  if (android) return installed ? 'android-app' : 'android-browser';
  return 'desktop';
}

const NEARBY_HELP = {
  'ios-app': [
    'Open Settings and tap Privacy & Security, then Location Services.',
    'Make sure Location Services is on.',
    'Scroll down to WeRewards and choose “While Using the App”.',
    'If WeRewards isn’t listed, find Safari Websites in the same list and choose “While Using the App”.',
  ],
  'ios-browser': [
    'Open Settings and tap Privacy & Security, then Location Services.',
    'Make sure Location Services is on.',
    'Scroll down to Safari Websites and choose “While Using the App”.',
    'Come back here, reload the page, and turn this on again.',
  ],
  'android-app': [
    'Press and hold the WeRewards icon on your home screen, then tap App info (ⓘ).',
    'Tap Permissions, then Location.',
    'Choose “Allow only while using the app”.',
  ],
  'android-browser': [
    'Tap the ⋮ menu in Chrome, then Settings.',
    'Tap Site settings, then Location.',
    'Find we-rewards.com under Blocked and tap it, then choose Allow.',
  ],
  desktop: [
    'Click the icon just left of the web address (a lock, a slider, or a globe).',
    'Find Location and set it to Allow.',
    'Reload the page, then turn this on again.',
  ],
};

function openNearbyHelp() {
  const list = $('nearby-help-steps');
  list.innerHTML = '';
  for (const step of NEARBY_HELP[nearbyPlatform()] ?? NEARBY_HELP.desktop) {
    const li = document.createElement('li');
    li.textContent = step;                    // textContent, never innerHTML
    list.appendChild(li);
  }
  const ov = $('nearby-help');
  ov.hidden = false;
  void ov.offsetWidth;                        // reflow so the slide-up runs
  ov.classList.add('is-open');
}

function closeNearbyHelp() {
  const ov = $('nearby-help');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  ov.classList.remove('is-open');
  setTimeout(() => {
    if (ov.classList.contains('is-open')) return;   // reopened mid-slide
    ov.hidden = true;
  }, 360);
}

// Hard reset, no animation — for sign-out (same reason as dropDealsSheet).
function dropNearby() {
  stopNearbyWatch();
  const ov = $('nearby-help');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('nearby-optin').hidden = true;
  $('nearby-fail-note').hidden = true;
  nearbyOn = true;
  // The next student to sign in on this device is a different person who has
  // never been offered this. The dismissal in localStorage is per-device and
  // deliberately survives, but the one-per-session guard must not.
  nearbyInitDone = false;
  nearbyFired.clear();
  nearbyClaiming.clear();
  nearbyLastScanAt = 0;
}

/* ---------- the full-screen punch-in scanner ---------- */

const PUNCH_SCAN_DEFAULT = 'Point your camera at the visit code on the counter screen.';
const PUNCH_JSQR_INTERVAL_MS = 120;   // ~8 decode attempts/sec
const PUNCH_JSQR_MAX_DIM = 640;       // downscale frames before jsQR for speed
const PUNCH_DETECTOR_GRACE_MS = 3000; // BarcodeDetector's head start before jsQR joins

let punchScanSession = 0;   // bumped by stop(); stale async work checks it and bails
let punchScanStream = null;
let punchScanRunning = false;
let punchScanBusy = false;  // a claim is mid-flight — ignore sightings
let punchScanRaf = 0;
let punchScanDetectorTimer = null;
let punchScanJsqrTimer = null;
let punchScanRetryTimer = null;
let punchScanCanvas = null;
let punchScanCtx = null;
let punchScanLastAttempt = 0;
let punchScanLastPayload = null;
let punchScanLastPayloadAt = 0;

function setPunchScanStatus(msg, isError) {
  const el = $('punch-scan-status');
  el.textContent = msg;
  el.classList.toggle('is-error', Boolean(isError));
}

// The rotating QR carries a URL (?punch=<token>); accept a bare token too.
function punchTokenFromPayload(raw) {
  const s = String(raw ?? '').trim();
  try {
    const u = new URL(s);
    const t = u.searchParams.get('punch');
    if (t) return t;
  } catch { /* not a URL */ }
  if (/^[0-9a-f-]{36}\.\d{1,12}\.[0-9a-f]{16}$/i.test(s)) return s;
  return null;
}

function openPunchScanSheet() {
  if (!vendor?.punch?.enabled) return;
  $('punch-scan-vendor').textContent = vendor.name;
  setPunchScanStatus(PUNCH_SCAN_DEFAULT, false);
  const ov = $('punch-scan-modal');
  if (ov.classList.contains('is-open')) return;
  ov.hidden = false;
  void ov.offsetWidth;                 // reflow so the slide-up transition runs
  ov.classList.add('is-open');
  $('punch-scan-btn').setAttribute('aria-expanded', 'true');
  startPunchScanner();
  $('punch-scan-close').focus({ preventScroll: true });
}

function closePunchScanSheet() {
  const ov = $('punch-scan-modal');
  if (ov.hidden || !ov.classList.contains('is-open')) return;
  stopPunchScanner();
  clearTimeout(punchScanRetryTimer);
  ov.classList.remove('is-open');
  $('punch-scan-btn').setAttribute('aria-expanded', 'false');
  setTimeout(() => {
    if (!ov.classList.contains('is-open')) ov.hidden = true;
  }, 400);
}

// Hard reset, no animation — for sign-out (it also releases the camera).
function dropPunchScanSheet() {
  stopPunchScanner();
  clearTimeout(punchScanRetryTimer);
  const ov = $('punch-scan-modal');
  ov.classList.remove('is-open');
  ov.hidden = true;
  $('punch-scan-btn').setAttribute('aria-expanded', 'false');
}

async function startPunchScanner() {
  if (punchScanRunning) return;
  const my = ++punchScanSession;
  const video = $('punch-scan-video');
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return setPunchScanStatus('This browser can’t use the camera here. Scan the code with your phone camera instead.', true);
  }
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: { ideal: 'environment' } },
    });
  } catch (err) {
    if (punchScanSession !== my) return;
    const name = err?.name || '';
    return setPunchScanStatus(
      name === 'NotAllowedError' || name === 'SecurityError'
        ? 'Camera access is blocked. Allow it in your browser settings, or scan the code with your phone camera.'
        : 'Couldn’t start the camera. Scan the code with your phone camera instead.',
      true
    );
  }
  if (punchScanSession !== my) { stream.getTracks().forEach((t) => t.stop()); return; }
  punchScanStream = stream;
  video.srcObject = stream;
  try { await video.play(); } catch { /* autoplay+muted+playsinline: frames still arrive */ }
  if (punchScanSession !== my) { stream.getTracks().forEach((t) => t.stop()); return; }
  punchScanRunning = true;
  startPunchDecoders(my, video);
}

function stopPunchScanner() {
  punchScanSession += 1;
  punchScanRunning = false;
  cancelAnimationFrame(punchScanRaf);
  clearInterval(punchScanDetectorTimer);
  clearTimeout(punchScanJsqrTimer);
  // Also the "look again in 2s" timer: without this, backgrounding the app
  // during a retry wait would let that timer re-open the camera on a hidden
  // page — permission is already granted, so the indicator light would come on
  // with nothing on screen. submitPunch stops the scanner BEFORE scheduling a
  // retry, so a just-scheduled retry is never cancelled here.
  clearTimeout(punchScanRetryTimer);
  if (punchScanStream) { punchScanStream.getTracks().forEach((t) => t.stop()); punchScanStream = null; }
  $('punch-scan-video').srcObject = null;
}

// Belt-and-braces decoding, same rationale as the terminal: BarcodeDetector
// where it works, jsQR joining after a grace period (or from the start).
async function startPunchDecoders(my, video) {
  let detector = null;
  if ('BarcodeDetector' in window) {
    try {
      const formats = await window.BarcodeDetector.getSupportedFormats();
      if (formats.includes('qr_code')) detector = new window.BarcodeDetector({ formats: ['qr_code'] });
    } catch { detector = null; }
  }
  if (punchScanSession !== my) return;
  const startJsqr = () => {
    if (punchScanSession !== my) return;
    punchScanLastAttempt = 0;
    const tick = (ts) => {
      if (punchScanSession !== my || !punchScanRunning) return;
      punchScanRaf = requestAnimationFrame(tick);
      if (ts - punchScanLastAttempt < PUNCH_JSQR_INTERVAL_MS || !video.videoWidth) return;
      punchScanLastAttempt = ts;
      const scale = Math.min(1, PUNCH_JSQR_MAX_DIM / Math.max(video.videoWidth, video.videoHeight));
      const w = Math.max(1, Math.round(video.videoWidth * scale));
      const h = Math.max(1, Math.round(video.videoHeight * scale));
      if (!punchScanCanvas) {
        punchScanCanvas = document.createElement('canvas');
        punchScanCtx = punchScanCanvas.getContext('2d', { willReadFrequently: true });
      }
      if (punchScanCanvas.width !== w) punchScanCanvas.width = w;
      if (punchScanCanvas.height !== h) punchScanCanvas.height = h;
      let img;
      try {
        punchScanCtx.drawImage(video, 0, 0, w, h);
        img = punchScanCtx.getImageData(0, 0, w, h);
      } catch { return; }
      const hit = typeof jsQR === 'function' ? jsQR(img.data, w, h, { inversionAttempts: 'attemptBoth' }) : null;
      if (hit?.data) onPunchScanPayload(String(hit.data));
    };
    punchScanRaf = requestAnimationFrame(tick);
  };
  if (!detector) return startJsqr();
  let produced = false;
  let detBusy = false;
  punchScanDetectorTimer = setInterval(async () => {
    if (detBusy || punchScanSession !== my) return;
    detBusy = true;
    try {
      const codes = await detector.detect(video);
      if (punchScanSession === my && codes?.length) {
        produced = true;
        if (codes[0].rawValue != null) onPunchScanPayload(String(codes[0].rawValue));
      }
    } catch { /* jsQR below covers builds that throw forever */
    } finally { detBusy = false; }
  }, 130);
  punchScanJsqrTimer = setTimeout(() => { if (punchScanSession === my && !produced) startJsqr(); }, PUNCH_DETECTOR_GRACE_MS);
}

function onPunchScanPayload(raw) {
  if (!punchScanRunning || punchScanBusy) return;
  const now = Date.now();
  if (raw === punchScanLastPayload && now - punchScanLastPayloadAt < 3000) {
    punchScanLastPayloadAt = now;   // still in view — hold the debounce open
    return;
  }
  punchScanLastPayload = raw;
  punchScanLastPayloadAt = now;

  const token = punchTokenFromPayload(raw);
  if (!token) return setPunchScanStatus('That’s not a visit code. Look for it on the counter screen.', true);
  submitPunch(token);
}

// Back to looking, after a failure the student can retry through. Bails while
// the page is hidden — the visibilitychange handler restarts the scanner when
// they come back, so nothing is lost and the camera never wakes off-screen.
function retryPunchScan() {
  if (document.hidden) return;
  if (!$('punch-scan-modal').classList.contains('is-open')) return;
  setPunchScanStatus(PUNCH_SCAN_DEFAULT, false);
  startPunchScanner();
}

async function submitPunch(token) {
  if (punchScanBusy) return;
  punchScanBusy = true;
  stopPunchScanner();
  setPunchScanStatus('Punching in…', false);
  try {
    const res = await authFetch('/api/me/punch', { method: 'POST', body: JSON.stringify({ token }) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setPunchScanStatus(data.message || 'Couldn’t punch in, try again.', true);
      if (data.error === 'ALREADY_PUNCHED' || data.error === 'PUNCH_DISABLED') {
        // Re-scanning won't change the answer tonight — close after a beat.
        punchScanRetryTimer = setTimeout(closePunchScanSheet, 2600);
      } else {
        // Stale slot / hiccup: keep the sheet up and look again.
        punchScanRetryTimer = setTimeout(retryPunchScan, 2200);
      }
      return;
    }
    closePunchScanSheet();
    onPunchClaimed(data);
  } catch {
    setPunchScanStatus('No connection. Check the internet and try again.', true);
    punchScanRetryTimer = setTimeout(retryPunchScan, 2200);
  } finally {
    punchScanBusy = false;
  }
}

/* ---------- shared punch toast (reuses the points pill) ---------- */

// 2600ms rather than the standard 2200: these carry a spot name and a running
// count, so there is more to read than "+50 pts".
function punchToast(msg, gain = true) {
  showToast(msg, gain ? 'gain' : 'lose', 2600);
}
