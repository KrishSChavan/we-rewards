/* WeRewards — operator admin dashboard.
   Google sign-in (must match an ADMIN_EMAILS entry, enforced server-side) →
   platform analytics (/api/admin/overview) + the error log (/api/admin/errors),
   which aggregates server 500s and client-reported crashes from both apps. */

// Tells the boot guard this file parsed and is executing. Keep it the first
// statement. See public/shared/boot-guard.js.
if (window.__wrBooted) window.__wrBooted();

let sb = null;
let errorSource = '';   // '' = all sources; else server|student|vendor|admin
let vendors = [];       // full roster (active + inactive) for the on/off panel
let applications = [];  // pending vendor applications (the Applications tab)
let incentives = [];    // operator-created deals (the Incentives tab)
let referrals = [];     // newest referrals, both sides named
let grants = [];        // the community-point payout ledger
let errors = [];        // the page(s) of the error log pulled so far
// Rows the server has for the three lists it pages, which is not the same as the
// number of rows loaded — that gap is what "Show more (N left)" counts.
let errorsTotal = 0;
let referralsTotal = 0;
let grantsTotal = 0;
// One filter-and-page header per list, built in wireLists() once the shell is in
// the DOM. Null until then: nothing renders before boot has run.
let vendorTools = null;
let appTools = null;
let errorTools = null;
let refTools = null;
let grantTools = null;
let poster = null;      // the published scan-here QR file, or null
let pendingPoster = null; // a file chosen but not published yet
let vapidKey = null;    // server's public VAPID key; null = push disabled
let pushEndpoint = null;
let pushInitDone = false;
const PUSH_DISMISS_KEY = 'wr-admin-push-prompt-dismissed'; // set once "Not now" is tapped

// Mutually exclusive views under one topbar; `hidden` is the source of truth
// (same convention as the #login/#dash panels). Driven off one list so adding a
// tab is adding its name here plus the matching #tab-/#view- ids in the markup.
// Up here rather than beside setView() because crashContext() reads it to say
// which view was open, and boot() can file a report while this file is still
// evaluating — declared below the boot IIFE it would be in its temporal dead
// zone at that moment, and the throw is swallowed, so the report would quietly
// arrive missing the context it exists for.
const VIEWS = ['dashboard', 'roi', 'applications', 'incentives', 'poster', 'pools', 'ambassadors', 'broadcast', 'notifications', 'students', 'reviews'];

const $ = (id) => document.getElementById(id);

/* ---------- boot ---------- */

// The globals boot() dereferences without asking first, and the <script> at the
// foot of index.html that defines each. supabase-js is the only one: this app
// vendors nothing else.
const BOOT_SCRIPTS = { supabase: '/admin/supabase.js' };

// #login and every #view-* section ship `hidden`, so a boot that dies before
// render() leaves this page blank with nothing to read. Put the sign-in card
// back carrying the reason.
function bootFailed(message) {
  const el = $('login-error');
  el.textContent = message;
  el.hidden = false;
  $('login').hidden = false;
}

(async function boot() {
  // Before the first line that could throw. This used to sit ~80 lines down,
  // after the whole wiring block, which meant a boot that died on the
  // createClient below reported NOTHING: the listeners that would have filed it
  // were installed by code the throw had already skipped.
  installErrorReporter();

  // Each <script> on the page is its own fetch, and any one of them can go
  // missing: a dropped connection, a 5xx from the dyno, a crawler's renderer
  // deciding it has fetched enough for one page. The global is then simply
  // absent, and the first line below that touches it throws a TypeError naming
  // admin.js and never naming the file that actually went missing.
  const missing = Object.entries(BOOT_SCRIPTS).filter(([g]) => !window[g]).map(([, file]) => file);
  if (missing.length) {
    reportClientError(`boot aborted: ${missing.join(', ')} did not load`);
    bootFailed('Couldn’t load the dashboard. Check the connection and reload this page.');
    return;
  }

  const pub = await (await fetch('/api/public-config')).json();
  // Distinct storage key so signing into the admin dash never collides with a
  // student or vendor session on the same device.
  sb = window.supabase.createClient(pub.supabaseUrl, pub.supabaseAnonKey, {
    auth: { storageKey: 'psu-admin-auth' },
  });

  $('login-btn').addEventListener('click', signIn);
  $('signout-btn').addEventListener('click', signOut);
  $('refresh-btn').addEventListener('click', loadAll);
  $('clear-errors-btn').addEventListener('click', clearErrors);
  $('tab-dashboard').addEventListener('click', () => setView('dashboard'));
  $('tab-applications').addEventListener('click', () => setView('applications'));
  $('tab-incentives').addEventListener('click', () => setView('incentives'));
  $('tab-poster').addEventListener('click', openPoster);
  $('qr-new-form').addEventListener('submit', createQr);
  $('qr-export').addEventListener('click', () => exportQrAll($('qr-export')));
  $('nfc-export').addEventListener('click', () => exportNfcAll($('nfc-export')));
  $('tab-roi').addEventListener('click', openRoi);
  // Changing the window is a reload, not a re-render: the rollup happens on the
  // server, and 7/30/90 are different queries rather than different slices of
  // one payload.
  $('roi-window').addEventListener('change', () => loadRoi());
  $('tab-pools').addEventListener('click', openPools);
  $('tab-ambassadors').addEventListener('click', openAmbassadors);
  $('tab-broadcast').addEventListener('click', openBroadcast);
  $('bc-form').addEventListener('submit', onBroadcastSubmit);
  $('bc-title').addEventListener('input', onBroadcastInput);
  $('bc-body').addEventListener('input', onBroadcastInput);
  $('bc-url').addEventListener('input', onBroadcastInput);
  $('bc-audience').addEventListener('click', onBroadcastAudiencePick);
  $('bc-vendor').addEventListener('change', refreshBroadcastReach);
  $('bc-history').addEventListener('click', onBroadcastHistoryTap);
  $('dr-pending').addEventListener('click', onDealRequestTap);
  $('dr-decided').addEventListener('click', onDealRequestTap);
  $('tab-reviews').addEventListener('click', openReviewsView);
  $('rv-hidden-only').addEventListener('change', loadAdminReviews);
  $('rv-list').addEventListener('click', onReviewListTap);
  $('vendor-reviews-save').addEventListener('click', saveVendorReviewSettings);
  // The ✕ in every dialog's top-right corner does exactly what that dialog's
  // backdrop does — for the alerts card that is "Not now", so the X never
  // turns into a quiet way to re-nag. One table so a new dialog is one line;
  // test/admin-modal-close.test.js fails if an .overlay in index.html is
  // missing either its button or its row here.
  const MODAL_X = {
    'amb-modal': closeAmbModal,
    'amb-qr-modal': closeAmbQrModal,
    'push-modal': dismissPushModal,
    'reset-modal': closeResetModal,
    'student-modal': closeStudentDetail,
    'notif-modal': closeNotifDetail,
    'vendor-modal': closeVendorModal,
    'new-vendor-modal': closeNewVendorModal,
  };
  for (const [id, close] of Object.entries(MODAL_X)) {
    $(id).querySelector('.modal-x').addEventListener('click', () => close());
  }
  wireNotifications();   // the Notifications tab, its popup and the dashboard tile
  $('amb-add-btn').addEventListener('click', () => openAmbModal(null));
  $('amb-form').addEventListener('submit', submitAmbassador);
  $('amb-cancel').addEventListener('click', closeAmbModal);
  // Live preview of the link the code will build, so a typo is visible before
  // it is saved into a QR somebody prints.
  $('amb-code').addEventListener('input', syncAmbCodePreview);
  $('amb-modal').addEventListener('click', (e) => {
    if (e.target === $('amb-modal')) closeAmbModal();       // backdrop only, not the card
  });
  $('amb-qr-close').addEventListener('click', closeAmbQrModal);
  $('amb-qr-copy').addEventListener('click', () => copyAmbLink($('amb-qr-copy')));
  $('amb-qr-png').addEventListener('click', () => downloadAmbQrPng($('amb-qr-png')));
  $('amb-qr-modal').addEventListener('click', (e) => {
    if (e.target === $('amb-qr-modal')) closeAmbQrModal();  // backdrop only, not the card
  });
  $('tot-errors-card').addEventListener('click', jumpToErrors);
  $('tot-students-card').addEventListener('click', openStudents);
  $('students-back').addEventListener('click', () => setView('dashboard'));
  $('student-q').addEventListener('input', onStudentSearch);
  $('student-q-clear').addEventListener('click', clearStudentSearch);
  $('students-more').addEventListener('click', () => loadStudents());
  $('student-detail-close').addEventListener('click', closeStudentDetail);
  $('student-modal').addEventListener('click', (e) => {
    if (e.target === $('student-modal')) closeStudentDetail();   // backdrop only, not the card
  });
  $('inc-form').addEventListener('submit', saveIncentive);
  $('inc-toggle').addEventListener('click', toggleIncentive);
  $('inc-delete').addEventListener('click', deleteIncentive);
  $('sb-form').addEventListener('submit', saveSignup);
  $('sb-toggle').addEventListener('click', toggleSignup);
  $('sb-delete').addEventListener('click', deleteSignupIncentive);
  $('bw-form').addEventListener('submit', saveBonusWindow);
  $('bw-toggle').addEventListener('click', toggleBonusWindow);
  $('bw-delete').addEventListener('click', deleteBonusWindow);
  $('bw-push-btn').addEventListener('click', composeBonusWindowPush);
  $('dj-form').addEventListener('submit', saveDailyJam);
  $('dj-toggle').addEventListener('click', toggleDailyJam);
  $('dj-delete').addEventListener('click', deleteDailyJam);
  // The per-tier preview is the only thing in this tab that answers a question
  // the operator has BEFORE they save ("what does a cap of 3 actually do?"), so
  // it repaints as they change the knobs rather than after a round trip.
  $('bw-multiplier').addEventListener('change', renderBonusPreview);
  $('bw-cap').addEventListener('change', renderBonusPreview);
  $('ref-settle-btn').addEventListener('click', settleReferrals);
  $('grant-form').addEventListener('submit', giveGrant);
  $('push-btn').addEventListener('click', handlePushButton);
  // Popup: "Turn on alerts" runs the SAME enable flow directly on the click so the
  // requestPermission() gesture is preserved; "Not now"/backdrop just dismiss.
  $('push-enable').addEventListener('click', enablePush);
  $('push-dismiss').addEventListener('click', dismissPushModal);
  $('push-modal').addEventListener('click', (e) => {
    if (e.target === $('push-modal')) dismissPushModal();   // backdrop only, not the card
  });
  $('reset-close').addEventListener('click', closeResetModal);
  $('reset-go').addEventListener('click', () => mintResetCode());
  $('reset-copy').addEventListener('click', copyResetCode);
  $('reset-modal').addEventListener('click', (e) => {
    if (e.target === $('reset-modal')) closeResetModal();    // backdrop only, not the card
  });
  $('vendor-edit-close').addEventListener('click', closeVendorModal);
  $('vendor-name-save').addEventListener('click', saveVendorName);
  $('vendor-slug-save').addEventListener('click', saveVendorSlug);
  // Live: the two addresses the typed slug becomes, before Save is pressed.
  $('vendor-edit-slug').addEventListener('input', syncVendorSlugHint);
  $('vendor-location-save').addEventListener('click', saveVendorLocationLabel);
  $('vendor-contact-save').addEventListener('click', saveVendorContact);
  $('vendor-sells-save').addEventListener('click', saveVendorSells);
  $('vendor-logo-pick').addEventListener('click', () => $('vendor-logo-file').click());
  $('vendor-logo-file').addEventListener('change', onVendorLogoPick);
  $('vendor-logo-clear').addEventListener('click', () => stageVendorLogo(null, 'Removed. Save to apply.'));
  $('vendor-logo-save').addEventListener('click', saveVendorLogo);
  // Delegated: both grids are rebuilt from scratch on every open, so a listener
  // bound to the checkboxes themselves would have to be rebound each time.
  $('vendor-edit-cuisine').addEventListener('change', (e) => syncCuisineCap(e.currentTarget));
  $('nv-cuisine').addEventListener('change', (e) => syncCuisineCap(e.currentTarget));
  $('vendor-reward-add').addEventListener('click', addRewardDraft);
  $('vendor-modal').addEventListener('click', (e) => {
    if (e.target === $('vendor-modal')) closeVendorModal();  // backdrop only, not the card
  });
  $('vendor-add-btn').addEventListener('click', openNewVendorModal);
  $('new-vendor-close').addEventListener('click', closeNewVendorModal);
  $('new-vendor-form').addEventListener('submit', createVendor);
  $('nv-password-show').addEventListener('click', toggleNewVendorPassword);
  // The address placeholder follows the name, so the default is visible before
  // the operator decides whether to override it.
  $('nv-name').addEventListener('input', syncNewVendorSlugPlaceholder);
  $('nv-logo-pick').addEventListener('click', () => $('nv-logo-file').click());
  $('nv-logo-file').addEventListener('change', onNewVendorLogoPick);
  $('nv-logo-remove').addEventListener('click', () => setNewVendorLogo(null));
  $('new-vendor-modal').addEventListener('click', (e) => {
    if (e.target === $('new-vendor-modal')) closeNewVendorModal();  // backdrop only, not the card
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('reset-modal').hidden) closeResetModal();
    if (!$('vendor-modal').hidden) closeVendorModal();
    if (!$('new-vendor-modal').hidden) closeNewVendorModal();
    // The notification popup can sit over the student card (its Notifications
    // section opens it), so it goes first and alone: one Escape, one layer.
    if (!$('notif-modal').hidden) closeNotifDetail();
    else if (!$('student-modal').hidden) closeStudentDetail();
    // The QR dialog is opened FROM the editor's list and can sit over it, so it
    // is closed first — one Escape should peel one layer, not both.
    if (!$('amb-qr-modal').hidden) closeAmbQrModal();
    else if (!$('amb-modal').hidden) closeAmbModal();
  });
  $('poster-pick').addEventListener('click', () => $('poster-file').click());
  $('poster-file').addEventListener('change', onPosterPick);
  $('poster-upload').addEventListener('click', publishPoster);
  $('poster-cancel').addEventListener('click', () => { pendingPoster = null; renderPoster(); });
  $('poster-download').addEventListener('click', downloadPoster);
  $('poster-remove').addEventListener('click', removePoster);
  $('pool-new-form').addEventListener('submit', createPool);
  document.querySelectorAll('.err-filter').forEach((b) =>
    b.addEventListener('click', () => setErrorSource(b.dataset.src)));
  wireLists();   // the five filter/paging headers, before anything renders

  sb.auth.onAuthStateChange(onAuthEvent);
  const { data } = await sb.auth.getSession();
  render(data?.session ?? null);

  // Register the PWA service worker (scope /admin/) so the dashboard is
  // installable to a home screen and its shell works offline. Best-effort.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/admin/sw.js').catch(() => {});
  }
})();

async function signIn() {
  $('login-error').hidden = true;
  const { error } = await sb.auth.signInWithOAuth({
    provider: 'google',
    options: {
      redirectTo: window.location.origin + '/admin',
      // Always show Google's account chooser so someone bounced for using the
      // wrong email can pick a different one instead of being re-logged silently.
      queryParams: { prompt: 'select_account' },
    },
  });
  if (error) {
    $('login-error').textContent = 'Couldn’t start sign-in. Try again.';
    $('login-error').hidden = false;
  }
}

async function signOut() {
  await sb.auth.signOut();
  render(null);
}

// Supabase refreshes the access token about once an hour and reports it as an
// auth event. The session is the same person with a new token, and authFetch
// reads the token fresh on every call, so there is nothing to redo. Sending it
// through render() would hide the dashboard and reload every list, throwing
// away the Notifications log's extra pages and the operator's scroll. Before
// the dashboard is up (a refresh racing the first access check) it still goes
// through, exactly as before.
function onAuthEvent(event, session) {
  if (event === 'TOKEN_REFRESHED' && !$('dash').hidden) return;
  render(session);
}

// Panels are mutually exclusive: exactly one of #login / #dash is ever visible.
// Being signed in is NOT proof of admin access — that's decided server-side — so
// we keep the dashboard hidden until /api/admin/overview returns 200. A
// non-approved account is bounced back to the login screen by denyAccess().
function render(session) {
  if (!session) {
    // A sign-out (even from another tab) must not leave any overlay over the
    // login card — closeResetModal also wipes a live reset code out of the DOM,
    // and closeNewVendorModal wipes a half-typed vendor password out of it.
    closePushModal();
    closeResetModal();
    closeVendorModal();
    closeNewVendorModal();
    // Same reason as the two above: this dialog holds a real person's email and
    // phone number, and this dashboard sits open on a desk.
    closeAmbModal();
    closeAmbQrModal();
    // Both hold students' names and full email addresses (the student card
    // gained a notification history in migration-062), and the Notifications
    // tab polls the API on a timer that must not outlive the session.
    closeNotifDetail();
    closeStudentDetail();
    stopNotifTimers();
    $('dash').hidden = true;
    $('login').hidden = false;
    return;
  }
  $('login').hidden = true;
  $('dash').hidden = true; // stays hidden until the server confirms admin access
  $('admin-email').textContent = session.user?.email ?? '';
  loadAll();
}

// Valid Google login, but the email isn't on the server's ADMIN_EMAILS list.
// Sign them out and return to the login screen with a clear red message —
// no separate "denied" card. The gate itself is server-side (requireAdmin); this
// is only the UI reaction to the 403.
async function denyAccess() {
  await sb.auth.signOut();
  $('dash').hidden = true;
  $('login').hidden = false;
  const el = $('login-error');
  el.textContent = 'This email isn’t approved for admin access. Try another account.';
  el.hidden = false;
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

/* ---------- data load ---------- */

async function loadAll() {
  // Overview is the access check: only load the rest once it confirms admin.
  const ok = await loadOverview();
  if (ok) {
    await Promise.all([
      loadVendors(), loadErrors(), loadApplications(),
      loadIncentives(), loadReferrals(), loadGrants(), loadPoster(),
      // Only if the operator has actually opened the roster: a page of students
      // is two extra queries, and boot shouldn't pay for a screen nobody is on.
      students.length ? loadStudents({ reset: true }) : null,
      // Same bargain for the pools screen, which is three queries of its own:
      // it loads when the tab is first opened, and only refreshes here after
      // that. Refreshing it matters because a join changes the vendor roster
      // loading beside it.
      poolsLoaded ? loadPools() : null,
      // And the same for the trackable QR codes, for a third reason: the ↻
      // button is what this card's own load-failure message tells the operator
      // to press, so it has to be reachable from here or that sentence is a lie.
      qrLoaded ? loadQrCodes() : null,
      // And for the NFC tag card beside those codes, for the same ↻ reason.
      nfcLoaded ? loadNfc() : null,
      // Same bargain again for the ambassadors tab: one view query, paid for
      // only once somebody has opened the screen it draws.
      ambLoaded ? loadAmbassadors() : null,
      // And again for broadcasts: the history card's counts move on their own as
      // the worker drains a queue, so a reload here keeps an operator who left
      // the tab open from reading a stale "0 of 312 sent".
      bcLoaded ? loadBroadcasts() : null,
      // NOT lazy, unlike the line above: a spot waiting on an answer is the
      // reason to open the Broadcast tab at all, so the tab badge has to be
      // right before anyone opens it.
      loadDealRequests(),
      // The Reviews tab (migration-066), same bargain again.
      rvLoaded ? loadAdminReviews() : null,
      // The Notifications tab, same bargain as the four above. Its dashboard
      // tile is not lazy: it sits on the screen every sign-in lands on.
      notifLoaded ? refreshNotifications() : null,
      loadNotifSummary(),
      // Unauthenticated and tiny, but it belongs to a dialog only an admin can
      // open, so it rides along here rather than firing on the sign-in screen.
      loadCuisineVocab(),
    ]);
    initPush();   // best-effort, runs once — after admin access is confirmed
  }
}

/* ---------- view tabs ---------- */

// VIEWS is declared with the module state at the top of this file, not here —
// see the note there.

function setView(view) {
  const target = VIEWS.includes(view) ? view : 'dashboard';
  VIEWS.forEach((v) => {
    $(`view-${v}`).hidden = v !== target;
    // `students` is opened from a tile, not the tab row, so it has no tab to
    // light up: every tab sits inactive while it is on screen, and its own Back
    // button is the way out.
    $(`tab-${v}`)?.classList.toggle('is-active', v === target);
  });
  // The Notifications tab's auto-refresh runs only while it is the view on
  // screen, so every view change is a chance to start or stop it.
  syncNotifTimers();
}

// "Errors · 24h" tile → the error log. The tile is the alert; this is the detail,
// so the two are one tap apart. Focus moves as well as the scroll, otherwise a
// keyboard or screen-reader operator is left back up at the tile. scroll-margin-top
// on #errors-card is what keeps the card head out from under the sticky topbar.
function jumpToErrors() {
  setView('dashboard');           // the tile lives on the dashboard, but be safe
  const card = $('errors-card');
  // behavior:'smooth' overrides any CSS scroll-behavior, so reduced-motion has to
  // be checked here rather than left to a media query.
  const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  card.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
  card.focus({ preventScroll: true });
}

async function loadOverview() {
  const res = await authFetch('/api/admin/overview');
  if (res.status === 403) { await denyAccess(); return false; }
  if (!res.ok) return false;
  $('dash').hidden = false; // confirmed admin → reveal the dashboard
  // render() hid the dashboard without leaving the Notifications view, so this
  // is the moment its auto-refresh can run again (after a sign-in from another
  // tab, render(null) had stopped it, and nothing else would restart it).
  syncNotifTimers();
  renderOverview(await res.json());
  return true;
}

const money = (n) => '$' + (Number(n) || 0).toFixed(2);
const num = (n) => (Number(n) || 0).toLocaleString();

function renderOverview(d) {
  // top-line lifetime totals
  $('tot-vendors').textContent = num(d.totals?.vendors);
  $('tot-students').textContent = num(d.totals?.students);
  $('tot-transactions').textContent = num(d.totals?.transactions);
  renderErrorCard(d.errors ?? {});

  // today
  $('td-revenue').textContent = money(d.today?.revenue);
  $('td-awards').textContent = num(d.today?.awards);
  $('td-redemptions').textContent = num(d.today?.redemptions);
  $('td-customers').textContent = num(d.today?.activeStudents);

  buildChart(d.daily ?? []);
  fillWindow('win-7', d.last7 ?? {});
  fillWindow('win-30', d.last30 ?? {});
  renderTopVendors(d.topVendors ?? []);
}

// The top "Errors · 24h" tile: 24h count, all-time subtotal, and a red alert
// border when there's anything in the last 24h. Split out so a log deletion can
// refresh just this tile (via refreshErrorCard) without rebuilding the dashboard.
// `counts`, not `errors`: the module-level `errors` is the log's loaded rows,
// and this takes the server's count block, which is a different thing entirely.
function renderErrorCard(counts) {
  const err24 = counts?.last24h ?? 0;
  $('tot-errors').textContent = num(err24);
  $('tot-errors-card').classList.toggle('is-alert', err24 > 0);
  $('tot-errors-sub').textContent = `${num(counts?.total)} all-time`;
}

// Re-pull the error counts after a delete so the top tile stays in sync with the
// log below it. Overview is the source of truth for the counts (server-side
// count queries); we render only its `errors` block and leave the rest untouched.
async function refreshErrorCard() {
  try {
    const res = await authFetch('/api/admin/overview');
    if (!res.ok) return;
    const d = await res.json();
    renderErrorCard(d.errors ?? {});
  } catch { /* non-fatal — the tile just keeps its last value until next refresh */ }
}

function fillWindow(id, b) {
  const rows = [
    ['Revenue', money(b.revenue)],
    ['Points awarded', num(b.pointsAwarded)],
    ['Points redeemed', num(b.pointsRedeemed)],
    ['Awards', num(b.awards)],
    ['Redemptions', num(b.redemptions)],
    ['Active students', num(b.activeStudents)],
    ['New students', num(b.newStudents)],
  ];
  if (b.newVendors != null) rows.push(['New vendors', num(b.newVendors)]);
  $(id).innerHTML = rows.map(([k, v]) => `<li><span>${k}</span><strong>${v}</strong></li>`).join('');
}

function renderTopVendors(list) {
  const wrap = $('top-vendors');
  if (!list.length) {
    wrap.innerHTML = `<p class="muted">No revenue in the last 30 days.</p>`;
    return;
  }
  const max = Math.max(...list.map((v) => v.revenue), 1);
  wrap.innerHTML = list.map((v) => `
    <div class="topv-row">
      <span class="topv-name">${escapeHtml(v.name)}</span>
      <span class="topv-bar-wrap"><span class="topv-bar" style="width:${Math.round((v.revenue / max) * 100)}%"></span></span>
      <span class="topv-val">${money(v.revenue)}</span>
    </div>`).join('');
}

/* ---------- shared list tools: filter, count, paging ----------

   Five operator lists — vendors, applications, the error log, referrals and the
   payout ledger — used to render every row they were handed, with no way to find
   one and no way to reach past the newest page. This is the header they now
   share: a text filter, a count that says what it is counting, and, on the three
   logs the server pages, a Show more. Each list keeps its own row renderer, so
   nothing about a row has changed; only the chrome around it is shared.

   The filter searches what the browser has LOADED. For vendors and applications
   that is the whole table (both routes return everything), so it is exact. For
   the three logs it is the pages pulled so far, which is why their count names
   the loaded set and Show more sits directly underneath: the operator can always
   widen what is being searched, and is never told "no match" when the truthful
   answer is "not in the part I have". Searching those server-side instead would
   be more than a query parameter, because the names being searched on referrals
   and payouts live in profiles, not in either table. */

const LIST_DEBOUNCE = 200;   // ms of quiet after a keystroke before re-filtering

// "3 of 50" beats "3": the second number is what tells the operator whether a
// miss means "not here" or "not here yet".
function listCountText({ shown, loaded, total, filtered }) {
  const partial = total > loaded;
  if (filtered) return `${num(shown)} of ${num(loaded)}${partial ? ` loaded · ${num(total)} total` : ''}`;
  return partial ? `${num(loaded)} of ${num(total)}` : `${num(loaded)} shown`;
}

// Rows arriving from a later page, added to the ones already held.
//
// These logs are ordered newest first and paged by offset, so a row written
// between two requests shifts the window and the next page can open with a row
// that is already on screen. Dropping the repeat on arrival matters most in the
// error log, where a row rendered twice would also be counted twice and read as
// "×2" — one failure reported as two. (The mirror case, rows deleted between
// pages, skips a row instead; that needs cursor paging, which these lists don't
// have and, at one operator watching one log, don't yet need.)
function appendPage(current, incoming) {
  const seen = new Set(current.map((r) => r.id));
  return current.concat((incoming ?? []).filter((r) => !seen.has(r.id)));
}

// A list's own error line: shown when a page fails to load, hidden again by the
// render that follows the next success.
function showListError(id, message) {
  const el = $(id);
  el.textContent = message;
  el.hidden = false;
}

/**
 * Wire one list's header and hand back the handle its renderers call.
 *
 * cfg:
 *   key         id prefix — <key>-q, <key>-q-clear, <key>-count, <key>-more
 *   listId      the row container
 *   noun        singular, for the "no match" line ("No vendor matches…")
 *   rows()      every row loaded, in display order
 *   text(row)   that row as one searchable string
 *   paint(rows) the list's own renderer, given the rows that survived the filter
 *   empty()     HTML for "nothing here at all" (author-written, hence innerHTML)
 *   count()     optional: the unfiltered count text, where a list has a better
 *               one than "N shown" (vendors' on/off split, the apps queue)
 *   total()     optional: how many rows the server has, when it pages
 *   loadMore()  optional: fetch the next page; resolves falsy if it failed
 */
function listTools(cfg) {
  const input = $(`${cfg.key}-q`);
  const clearBtn = $(`${cfg.key}-q-clear`);
  const countEl = $(`${cfg.key}-count`);
  const moreBtn = cfg.loadMore ? $(`${cfg.key}-more`) : null;
  const wrap = $(cfg.listId);
  let query = '';
  let timer = null;
  let busy = false;

  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const next = input.value.trim();
      if (next === query) return;   // a trailing space is not a new search
      query = next;
      clearBtn.hidden = !query;
      tools.paint();
    }, LIST_DEBOUNCE);
  });

  clearBtn.addEventListener('click', () => {
    clearTimeout(timer);            // a pending keystroke must not re-apply itself
    input.value = '';
    clearBtn.hidden = true;
    query = '';
    tools.paint();
    input.focus();
  });

  if (moreBtn) {
    moreBtn.addEventListener('click', async () => {
      if (busy) return;             // one page in flight at a time
      busy = true;
      moreBtn.disabled = true;
      const label = moreBtn.textContent;
      moreBtn.textContent = 'Loading…';
      try {
        await cfg.loadMore();       // repaints through the list's own render fn
      } finally {
        busy = false;
        moreBtn.disabled = false;
        // A successful page has already relabelled the button with the new
        // remainder; only a failed one is still sitting on "Loading…".
        if (moreBtn.textContent === 'Loading…') moreBtn.textContent = label;
      }
    });
  }

  const tools = {
    // Every term has to appear somewhere in the row, so "casey paid" narrows the
    // result the way an operator expects rather than widening it.
    visible() {
      const rows = cfg.rows();
      if (!query) return rows;
      const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
      return rows.filter((row) => {
        const hay = cfg.text(row).toLowerCase();
        return terms.every((term) => hay.includes(term));
      });
    },

    // The whole list: rows through the list's own renderer, then the count and
    // the pager. Every render* function ends here.
    paint() {
      const loaded = cfg.rows();
      const shown = tools.visible();
      if (shown.length) {
        cfg.paint(shown);
      } else if (!loaded.length) {
        // Nothing loaded is nothing to search: the list's own empty state is the
        // honest line even with a term still in the box (the operator has just
        // cleared the log, say), and "no match in 0 rows" would not be.
        wrap.innerHTML = cfg.empty();
      } else {
        wrap.innerHTML = '';
        const p = document.createElement('p');
        p.className = 'muted';
        p.textContent = tools.total() > loaded.length
          ? `No ${cfg.noun} matches that search in the ${num(loaded.length)} loaded. Show more to look further back.`
          : `No ${cfg.noun} matches that search.`;
        wrap.appendChild(p);
      }
      tools.refresh(shown.length);
    },

    total() { return cfg.total ? cfg.total() : cfg.rows().length; },

    // Count and pager only. For callers that have already changed the DOM
    // themselves (a dismissed error, an accepted application) and must not have
    // the list repainted out from under the row they just removed.
    refresh(shownCount) {
      const loaded = cfg.rows().length;
      const total = tools.total();
      const shown = shownCount == null ? tools.visible().length : shownCount;
      if (!loaded) countEl.textContent = '';
      else if (!query && cfg.count) countEl.textContent = cfg.count();
      else countEl.textContent = listCountText({ shown, loaded, total, filtered: !!query });

      if (moreBtn) {
        const left = Math.max(0, total - loaded);
        moreBtn.hidden = left <= 0;
        moreBtn.textContent = `Show more (${num(left)} left)`;
      }
    },
  };

  return tools;
}

/** The five headers, built once the shell is in the DOM (see boot). */
function wireLists() {
  vendorTools = listTools({
    key: 'vendors',
    listId: 'vendor-list',
    noun: 'vendor',
    rows: () => vendors,
    // Contact details are searchable too (migration-049), and this is not a
    // nicety: the operator's own lookup usually starts from an inbound call or
    // a reply to a reset email, so the thing they have in hand is the number or
    // the address, not the shop's name. It already works this way on the
    // applications list below — a vendor stopping being searchable by phone the
    // moment they were accepted was part of the same gap 049 closes.
    text: (v) => [
      v.name, v.slug, v.address, v.location_label, v.contact_name, v.phone,
      ...(v.staff ?? []).map((s) => s.email),
    ].filter(Boolean).join(' '),
    paint: paintVendorRows,
    empty: () => '<p class="muted">No vendors yet.</p>',
    count: vendorCountText,
  });

  appTools = listTools({
    key: 'apps',
    listId: 'app-list',
    noun: 'application',
    rows: () => applications,
    // Every location is searchable, not just the first: an operator looking up
    // "Campus" must find the chain that named a Campus branch on page two of
    // its application (migration-043).
    text: (a) => [
      a.business_name, a.contact_name, a.email, a.phone, a.address, a.location_label, a.message,
      ...(Array.isArray(a.locations) ? a.locations : []).flatMap((l) => [l.name, l.locationLabel, l.address]),
    ].filter(Boolean).join(' '),
    paint: paintApplicationRows,
    empty: () => '<p class="muted">No pending applications. Share <strong>/join</strong> with prospective vendors.</p>',
    count: () => (applications.length ? `${applications.length} pending` : ''),
  });

  errorTools = listTools({
    key: 'errors',
    listId: 'error-list',
    noun: 'error',
    rows: () => errors,
    // What an operator types is the message they can see, the path, the source
    // badge, or the person who hit it — so all four are searchable, plus the
    // plain-language action the row shows in place of the raw path.
    text: (e) => [e.source, e.message, e.method, e.path, e.status, e.actor?.email, describeAction(e)]
      .filter(Boolean).join(' '),
    paint: paintErrorRows,
    empty: () => `<p class="muted">No errors logged${errorSource ? ` for “${escapeHtml(errorSource)}”` : ''}. 🎉</p>`,
    total: () => errorsTotal,
    loadMore: () => loadErrors({ append: true }),
  });

  refTools = listTools({
    key: 'ref',
    listId: 'referral-list',
    noun: 'referral',
    rows: () => referrals,
    // Both the stored status and the word the badge shows for it: an operator
    // hunting the unpaid ones types "waiting", which is not a value in the data.
    text: (r) => [r.referrer, r.friend, r.code, r.status, (REFERRAL_STATUS[r.status] ?? [])[0]]
      .filter(Boolean).join(' '),
    paint: paintReferralRows,
    empty: () => `<p class="muted">No referrals yet. They appear here as soon as a student uses someone's invite link.</p>`,
    total: () => referralsTotal,
    loadMore: () => loadReferrals({ append: true }),
  });

  grantTools = listTools({
    key: 'grants',
    listId: 'grant-list',
    noun: 'payout',
    rows: () => grants,
    // grantedBy is searched as the row shows it: an automatic payout is stored
    // as "system" and displayed as "automatic", and either should find it.
    text: (g) => [
      g.student, GRANT_KINDS[g.kind] ?? g.kind, g.reason,
      g.grantedBy === 'system' ? 'system automatic' : g.grantedBy,
    ].filter(Boolean).join(' '),
    paint: paintGrantRows,
    empty: () => '<p class="muted">Nothing paid out yet.</p>',
    total: () => grantsTotal,
    loadMore: () => loadGrants({ append: true }),
  });
}

/* ---------- vendor on/off control ---------- */

async function loadVendors() {
  const res = await authFetch('/api/admin/vendors');
  if (res.status === 403) return denyAccess(); // safety net; overview already gates
  if (!res.ok) return;
  vendors = await res.json();
  renderVendors();
}

function vendorCountText() {
  const live = vendors.filter((v) => v.active).length;
  return `${live} on · ${vendors.length - live} off`;
}

// Apply a vendor's on/off state to its existing row + toggle. Updating in place
// (rather than rebuilding the list) keeps keyboard focus on the switch the
// operator just activated and lets the aria-checked change be announced there.
function paintVendorRow(row, toggle, v) {
  toggle.classList.toggle('is-on', v.active);
  toggle.setAttribute('aria-checked', v.active ? 'true' : 'false');
  const label = toggle.querySelector('.vt-label');
  if (label) label.textContent = v.active ? 'ON' : 'OFF';
  row.classList.toggle('is-off', !v.active);
}

// Shared error line for the vendor roster (toggle, delete).
//
// `message` is the SERVER'S OWN WORDS when it sent any. DELETE
// /api/admin/vendors/:id refuses with 409 + a precondition the operator has to
// go and fix — a points pool to leave (VENDOR_IN_POOL), or a live Stripe
// subscription to cancel first (VENDOR_HAS_BILLING when Stripe isn't
// configured here at all, VENDOR_BILLING_CANCEL_FAILED when the cancel itself
// is refused or cannot be confirmed) — all three raised by the pre-delete
// guards of DELETE /api/admin/vendors/:id in src/routes/admin.js, cited by
// route and not by line because that handler keeps moving — and those
// sentences are the entire reason that route refuses instead of deleting and
// leaving a card being charged forever. Overwriting them with the generic line
// told the operator to retry the one thing that cannot succeed.
//
// The fallback stays for the cases where there genuinely is nothing to report:
// a thrown fetch (offline), or a non-JSON error page from a proxy.
function showVendorError(message) {
  const el = $('vendor-error');
  el.textContent = message || 'Couldn’t complete that action. Check your connection and try again.';
  el.hidden = false;
}

/* How to reach this location, on the roster row itself (migration-049).

   Both halves are here because they answer the same question from opposite
   ends. The PHONE is a column on the vendors row, carried over from the
   application at accept. The EMAIL is the login behind it, which lives in
   auth.users and arrives on `v.staff` from the definer RPC — it is also the
   address a reset code is mailed to, so seeing it next to the Reset password
   button is what tells the operator where that code is about to go.

   Real links, not text. The operator reading this roster is usually reading it
   BECAUSE they need to contact somebody, and on a phone a tel: link is the
   difference between a tap and copying nine digits by eye.

   A MISSING PHONE IS SHOWN, not hidden. Every vendor onboarded before 049 has
   a blank one — the number was destroyed with their application row and cannot
   be recovered — so those forty gaps have to be re-collected by hand through
   the Edit dialog. A row that quietly renders nothing is a row nobody ever
   fixes; a visible "no phone" is a to-do list. */
function vendorContactHtml(v) {
  const bits = [];

  if (v.phone) {
    // The href is the same string, so escapeHtml covers both the attribute (it
    // escapes " and ') and the text. PHONE_RE already bounds what can be stored
    // to digits and () + . - , none of which need URL encoding in a tel:.
    bits.push(`<a class="vendor-contact-link" href="tel:${escapeHtml(v.phone)}">${escapeHtml(v.phone)}</a>`);
  } else {
    bits.push('<span class="vendor-contact-missing">no phone</span>');
  }

  // Every login, not just the first: a multi-location owner can have several,
  // and the roster is where the operator picks which one to chase.
  (v.staff ?? []).forEach((s) => {
    if (!s?.email) return;
    bits.push(`<a class="vendor-contact-link" href="mailto:${escapeHtml(s.email)}">${escapeHtml(s.email)}</a>`);
  });

  // staffUnavailable means the lookup failed, which is NOT the same as "no
  // login" — the same distinction the Reset password button is careful about.
  // Saying so beats rendering an empty space that reads as "no email".
  if (v.staffUnavailable) bits.push('<span class="vendor-contact-missing">login unknown</span>');

  return `<span class="vendor-contact">${bits.join('<span class="vendor-contact-sep"> · </span>')}</span>`;
}

// One row's name + contact + meta line, shared by renderVendors and the Edit
// modal's saves (which repaint it in place so the roster shows the new value).
const vendorInfoHtml = (v) =>
  `<span class="vendor-name">${escapeHtml(v.name)}</span>` +
  // Which branch this row is, when one login runs several (migration-043).
  // Without it two locations of a chain are the same name twice, told apart
  // only by a slug suffix nobody can read as a place.
  (v.location_label ? `<span class="vendor-loc">${escapeHtml(v.location_label)}</span>` : '') +
  // Above the slug line on purpose. The slug is what the row IS; the phone
  // and email are what the operator came here to do something with, so they
  // sit closer to the name. (The earn rate used to share the slug's line; it
  // is 1 point per $1 everywhere since migration-068.)
  vendorContactHtml(v) +
  `<span class="vendor-meta">${escapeHtml(v.slug)}</span>`;

function renderVendors() {
  $('vendor-error').hidden = true;
  vendorTools.paint();
}

// Rows only. The count, the empty state and the filter belong to the shared list
// tools, which hand this the vendors that survived the filter.
function paintVendorRows(list) {
  const wrap = $('vendor-list');
  wrap.innerHTML = '';
  list.forEach((v) => {
    const row = document.createElement('div');
    row.className = 'vendor-row';
    // So the NFC card's Edit slug button can find this row's info block and
    // repaint it after a save, the way the roster's own Edit button does.
    row.dataset.vendorId = v.id;

    const top = document.createElement('div');
    top.className = 'vendor-top';

    const info = document.createElement('div');
    info.className = 'vendor-info';
    info.innerHTML = vendorInfoHtml(v);

    // role=switch with the vendor name as its accessible name; aria-checked
    // carries the on/off state (SR reads e.g. "Local Eats, switch, on").
    const toggle = document.createElement('button');
    toggle.className = 'vendor-toggle';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', v.name);
    toggle.innerHTML = `<span class="vt-track"><span class="vt-knob"></span></span><span class="vt-label"></span>`;
    paintVendorRow(row, toggle, v);
    toggle.addEventListener('click', () => toggleVendor(v, toggle, row));

    // Drill into the pricing editor: points-per-dollar + reward items.
    const edit = document.createElement('button');
    edit.className = 'vendor-edit';
    edit.type = 'button';
    edit.textContent = 'Edit';
    edit.setAttribute('aria-label', `Edit ${v.name}`);
    edit.addEventListener('click', () => openVendorModal(v, info));

    // Mint a one-time password-reset code to read to the vendor.
    //
    // Hidden only when this vendor genuinely has no login to reset. If the
    // server couldn't resolve the logins at all (staffUnavailable), the button
    // STAYS so the operator can see something is wrong and get a real error,
    // rather than watching the only recovery channel silently disappear.
    const reset = document.createElement('button');
    reset.className = 'vendor-reset';
    reset.type = 'button';
    reset.textContent = 'Reset password';
    reset.setAttribute('aria-label', `Reset password for ${v.name}`);
    reset.hidden = !v.staffUnavailable && !(v.staff && v.staff.length);
    reset.addEventListener('click', () => openResetModal(v));

    // Permanent delete — the irreversible counterpart to the on/off switch.
    const del = document.createElement('button');
    del.className = 'vendor-delete';
    del.type = 'button';
    del.textContent = 'Delete';
    del.setAttribute('aria-label', `Delete ${v.name}`);
    del.addEventListener('click', () => deleteVendor(v, del, row));

    const actions = document.createElement('div');
    actions.className = 'vendor-actions';
    actions.append(toggle, edit, reset, del);

    top.append(info, actions);

    // Address editor: sets the street address shown as a tappable map on the
    // student card. Saving geocodes it server-side; the note shows the result.
    const addr = document.createElement('div');
    addr.className = 'vendor-addr';
    const input = document.createElement('input');
    input.className = 'vendor-addr-input';
    input.type = 'text';
    input.maxLength = 300;
    input.placeholder = 'Street address (optional), shown as a map';
    input.value = v.address || '';
    const save = document.createElement('button');
    save.className = 'vendor-addr-save';
    save.type = 'button';
    save.textContent = 'Save';
    const note = document.createElement('span');
    note.className = 'vendor-addr-note';
    setAddrNote(note, v);
    save.addEventListener('click', () => saveVendorAddress(v, input, save, note));
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') saveVendorAddress(v, input, save, note); });
    addr.append(input, save, note);

    row.append(top, addr);
    wrap.appendChild(row);
  });
}

// Reflect whether the saved address resolved to map coordinates.
function setAddrNote(note, v) {
  note.classList.remove('is-err', 'is-ok');
  if (!v.address) { note.textContent = ''; return; }
  if (v.latitude != null && v.longitude != null) {
    note.textContent = '📍 on map';
    note.classList.add('is-ok');
  } else {
    note.textContent = "couldn’t locate";
    note.classList.add('is-err');
  }
}

async function saveVendorAddress(v, input, save, note) {
  const address = input.value.trim();
  save.disabled = true;
  note.classList.remove('is-err', 'is-ok');
  note.textContent = 'Saving…';
  try {
    const res = await authFetch(`/api/admin/vendors/${v.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ address }),
    });
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      note.textContent = 'Save failed';
      note.classList.add('is-err');
      save.disabled = false;
      return;
    }
    const updated = await res.json();
    Object.assign(v, updated);   // keep the in-memory roster in sync
    input.value = v.address || '';
    setAddrNote(note, v);
    save.disabled = false;
  } catch {
    note.textContent = 'No connection';
    note.classList.add('is-err');
    save.disabled = false;
  }
}

async function toggleVendor(v, toggle, row) {
  const turningOff = v.active;
  // Turning a vendor off is disruptive (it cuts the live terminal off and hides
  // the vendor from students), so confirm that direction. Turning back on is
  // harmless, so it's one tap. Nothing is destroyed either way.
  if (turningOff && !confirm(
    `Turn OFF “${v.name}”?\n\nIts terminal will stop working and it disappears from the student app immediately. Points and history are kept, so you can turn it back on anytime.`
  )) return;

  $('vendor-error').hidden = true;
  toggle.disabled = true;
  try {
    const res = await authFetch(`/api/admin/vendors/${v.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !v.active }),
    });
    if (res.status === 403) return denyAccess();
    if (!res.ok) { showVendorError(); toggle.disabled = false; return; }
    const updated = await res.json();
    // `v` is the live array element, so mutating it updates our in-memory roster
    // too. Repaint just this row and refresh the count — focus stays on the switch.
    Object.assign(v, updated);
    paintVendorRow(row, toggle, v);
    vendorTools.refresh();
    toggle.disabled = false;
  } catch {
    showVendorError();
    toggle.disabled = false;
  }
}

// Permanently delete a vendor. Unlike the toggle (reversible, non-destructive),
// this wipes the vendor and everything it owns and CANNOT be undone — so it's
// gated behind an explicit confirm that spells out what's removed vs. kept.
async function deleteVendor(v, btn, row) {
  if (!confirm(
    `Permanently DELETE “${v.name}”?\n\n` +
    `This removes the vendor and all its data (logo, rewards, point balances, ` +
    `and its login account) and CANNOT be undone. Past transactions are kept ` +
    `but show as “Vendor” in student history.\n\n` +
    `To just take it offline instead, use the ON/OFF switch.`
  )) return;

  $('vendor-error').hidden = true;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/vendors/${v.id}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      // Show what the server actually said. Every refusal from this route is an
      // explanation with a next step in it (leave the pool / cancel in Stripe),
      // so it is parsed out and printed the same way the applications queue does
      // it — see acceptApplication's `data?.message || …` below. `.catch` covers
      // a body that isn't JSON; showVendorError then falls back to the generic
      // line rather than blanking the error row.
      const data = await res.json().catch(() => ({}));
      showVendorError(data?.message);
      btn.disabled = false;
      return;
    }
    // Drop it from the in-memory roster and the DOM, then refresh the count. If
    // that leaves nothing on screen, re-render for the empty (or "no match")
    // state; otherwise leave the surviving rows exactly as they are.
    vendors = vendors.filter((x) => x.id !== v.id);
    row.remove();
    if (!vendorTools.visible().length) renderVendors();
    else vendorTools.refresh();
  } catch {
    showVendorError();
    btn.disabled = false;
  }
}

/* ---------- vendor password reset ----------
   The OPERATOR OVERRIDE for a locked-out vendor. Vendors sign in with a password
   rather than Google, so Supabase's own recovery email isn't available to them.
   Since migration-047 the everyday path is self-serve — the terminal's "Email me
   a code" button — and this dialog stays for the vendor who has lost the mailbox
   too. A code minted here is emailed AND shown, so the operator can still read it
   down the phone. The vendor spends it at the terminal's "Forgot password?" form
   (POST /api/vendor/recover).

   The plaintext exists only in this dialog. The server stores a bcrypt hash and
   returns the code exactly once, so closing without reading it out means
   generating another. */

let resetTarget = null;   // { vendor, userId } while the dialog is open

function openResetModal(v) {
  const logins = v.staff ?? [];
  resetTarget = { vendor: v, userId: logins.length === 1 ? logins[0].userId : null };

  $('reset-title').textContent = `Reset password: ${v.name}`;
  $('reset-error').hidden = true;
  $('reset-result').hidden = true;
  $('reset-copy').hidden = true;
  $('reset-code').textContent = '';
  $('reset-expiry').textContent = '';
  $('reset-go').hidden = false;
  $('reset-go').disabled = false;
  $('reset-go').textContent = 'Generate code';

  const pick = $('reset-pick');
  const list = $('reset-pick-list');
  list.innerHTML = '';

  if (logins.length > 1) {
    // A multi-location owner has several staff logins. Never guess which one
    // gets a credential — same stance as the server's LOGIN_AMBIGUOUS guard and
    // requireVendor's VENDOR_AMBIGUOUS.
    pick.hidden = false;
    $('reset-sub').textContent = 'This vendor has more than one login. Pick the one that’s locked out.';
    logins.forEach((s) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'reset-login';
      b.textContent = s.role ? `${s.email} · ${s.role}` : s.email;
      b.addEventListener('click', () => {
        resetTarget.userId = s.userId;
        list.querySelectorAll('.reset-login').forEach((el) => el.classList.remove('is-picked'));
        b.classList.add('is-picked');
        $('reset-error').hidden = true;
      });
      list.appendChild(b);
    });
  } else {
    pick.hidden = true;
    if (logins.length) {
      $('reset-sub').textContent = `A one-time code for ${logins[0].email}, good for 30 minutes. We email it there, and show it here so you can read it out.`;
    } else if (v.staffUnavailable) {
      // The lookup failed rather than coming back empty. Say so, and let them
      // try anyway: the mint route re-resolves the logins server-side, so a
      // transient failure here doesn't have to block a vendor who is locked out.
      $('reset-sub').textContent = 'Couldn’t load this vendor’s logins. Generating a code may still work, try it.';
    } else {
      $('reset-sub').textContent = 'This vendor has no login to reset.';
      $('reset-go').disabled = true;
    }
  }

  $('reset-modal').hidden = false;
  $('reset-go').focus();
}

function closeResetModal() {
  // Wipe the code out of the DOM on the way out — it's a live credential for
  // another 30 minutes and this dashboard is often left open on a desk.
  $('reset-code').textContent = '';
  $('reset-expiry').textContent = '';
  $('reset-result').hidden = true;
  $('reset-modal').hidden = true;
  resetTarget = null;
}

function resetError(msg) {
  const el = $('reset-error');
  el.textContent = msg;
  el.hidden = false;
}

async function mintResetCode() {
  if (!resetTarget) return;
  const { vendor, userId } = resetTarget;
  const logins = vendor.staff ?? [];

  // staffUnavailable means we never learned the logins, not that there are none,
  // so let the request through and let the server be the authority.
  if (!logins.length && !vendor.staffUnavailable) return resetError('This vendor has no login to reset.');
  if (logins.length > 1 && !userId) return resetError('Pick which login to reset first.');

  $('reset-error').hidden = true;
  $('reset-go').disabled = true;
  try {
    const res = await authFetch(`/api/admin/vendors/${vendor.id}/reset-code`, {
      method: 'POST',
      body: JSON.stringify(userId ? { userId } : {}),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('reset-go').disabled = false;
      return resetError(data.message || 'Couldn’t generate a code. Try again.');
    }
    showResetCode(data);
  } catch {
    $('reset-go').disabled = false;
    resetError('No connection. Check the internet and try again.');
  }
}

function showResetCode(data) {
  $('reset-pick').hidden = true;
  // Whether the email actually went is the one thing the operator cannot see for
  // themselves, and it decides what they do next: hang up, or read eight
  // characters down the phone. `emailed` is false for a send that failed AND for
  // a deployment with no mail configured, so say which — "it didn't send" and
  // "this install never sends" call for different reactions.
  const mail = data.emailed
    ? `We’ve emailed it to ${data.email}. Read it out too if they’re on the phone.`
    : data.emailConfigured
      ? `The email did NOT send. Read this code out to them.`
      : `Email isn’t set up on this deployment, so read this code out to them.`;
  $('reset-sub').textContent = `The vendor signs in as ${data.email}. They enter that address and this code at the terminal’s “Forgot password?” screen. ${mail}`;
  $('reset-code').textContent = data.code;
  $('reset-expiry').textContent = data.expiresAt
    ? `Expires ${new Date(data.expiresAt).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} · one use · 5 tries`
    : `Expires in ${data.ttlMinutes ?? 30} minutes · one use · 5 tries`;
  $('reset-result').hidden = false;
  $('reset-copy').hidden = false;
  // Re-minting immediately would invalidate the code just read out, so the
  // generate button steps aside once there's a code on screen.
  $('reset-go').hidden = true;
  $('reset-copy').focus();
}

async function copyResetCode() {
  const code = $('reset-code').textContent;
  if (!code) return;
  const btn = $('reset-copy');
  try {
    await navigator.clipboard.writeText(code);
    btn.textContent = 'Copied';
  } catch {
    // Clipboard is blocked on insecure origins and in some embedded webviews;
    // the code is on screen either way, so this is a nicety, not a failure.
    btn.textContent = 'Copy failed, read it off the screen';
  }
  setTimeout(() => { btn.textContent = 'Copy code'; }, 2000);
}

/* ---------- vendor editor (Edit modal) ----------
   Drill-in for one vendor: its display name, the points-per-dollar rate and the
   reward-item catalog. The last two are normally managed from the vendor's own
   terminal, and the server routes (/api/admin/vendors/:id...) reuse the
   terminal's validators, so messages here match what the vendor would see saving
   the same thing. The NAME has no terminal-side editor at all — this is the only
   place it can be changed. */

/* ---------- cuisine tags + price tier (migration-042) ----------
   Two surfaces need the same checkbox grid — the Edit dialog and the Add-vendor
   form — so the grid is built by one function against whichever container it is
   handed. The vocabulary comes from /api/cuisines rather than being duplicated
   here: it is the same list src/lib/cuisines.js validates writes against, so a
   grid built from anything else could offer a tag the server then drops.

   Loaded once at boot and cached. On failure the grids stay empty and the price
   selects still work — an operator can always set a price, and cuisine can be
   filled in after a reload. */

let cuisineVocab = [];
let cuisineMax = 3;

async function loadCuisineVocab() {
  try {
    const res = await fetch('/api/cuisines');
    if (!res.ok) return;
    const body = await res.json();
    if (Array.isArray(body?.cuisines)) cuisineVocab = body.cuisines;
    if (Number.isInteger(body?.max) && body.max > 0) cuisineMax = body.max;
  } catch { /* leave the grids empty — see above */ }
}

/**
 * Display name for a stored tag.
 *
 * Falls back to the slug itself when the vocab hasn't loaded (or has since
 * dropped the tag) — a row reading "bubble-tea" is worse than "Bubble tea" and
 * fine next to a blank.
 */
function cuisineLabel(value) {
  return cuisineVocab.find((c) => c.value === value)?.label ?? value;
}

/** Ticked values in one grid, in the vocabulary's order. */
function pickedCuisine(container) {
  return [...container.querySelectorAll('input:checked')].map((el) => el.value);
}

// At the cap, disable what ISN'T ticked. The alternative — accepting the tick
// and dropping it on save — hides the limit until after the operator has
// committed to a choice, and looks like the server losing data.
function syncCuisineCap(container) {
  const atCap = pickedCuisine(container).length >= cuisineMax;
  container.querySelectorAll('input').forEach((el) => {
    el.disabled = atCap && !el.checked;
    el.closest('.tag-opt')?.classList.toggle('is-disabled', el.disabled);
  });
}

/** (Re)build a grid, ticking `selected`. Safe to call before the vocab lands. */
function buildCuisineGrid(container, selected) {
  const on = new Set(Array.isArray(selected) ? selected : []);
  container.innerHTML = '';
  cuisineVocab.forEach((c) => {
    const label = document.createElement('label');
    label.className = 'tag-opt';
    const input = document.createElement('input');
    input.type = 'checkbox';
    input.value = c.value;
    input.checked = on.has(c.value);
    const span = document.createElement('span');
    span.textContent = c.label;      // response text → textContent, never innerHTML
    label.append(input, span);
    container.append(label);
  });
  syncCuisineCap(container);
}

// One save for both controls — they answer the same question about the shop.
async function saveVendorSells() {
  if (!editVendor) return;
  const btn = $('vendor-sells-save');
  const note = $('vendor-sells-note');
  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}`, {
      method: 'PATCH',
      // priceLevel is sent as null (not omitted) when the select is blank —
      // that is how the operator CLEARS a price back to untagged, and the route
      // distinguishes the two.
      body: JSON.stringify({
        cuisine: pickedCuisine($('vendor-edit-cuisine')),
        priceLevel: $('vendor-edit-price').value || null,
      }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    Object.assign(editVendor.v, data);        // keep the in-memory roster in sync
    // Repaint from what came BACK, not from what was sent: the server drops
    // unknown tags and clamps the list, so the grid should show what is now
    // stored rather than what was asked for.
    buildCuisineGrid($('vendor-edit-cuisine'), editVendor.v.cuisine);
    $('vendor-edit-price').value = editVendor.v.price_level ?? '';
    setNote(note, 'Saved', 'ok');
    btn.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

/* ---------- the vendor's logo, operator-side ----------
   The vendor has this control too, in their own terminal Settings, and the
   server takes the same value from both (src/lib/logo.js). This exists because
   most vendors never open Settings: a logo emailed or handed over at onboarding
   otherwise has no way into the app.

   Staged, not saved on pick. The file picker sets `editLogo` and lights the
   Save button; nothing reaches the server until it is pressed. That matches the
   three sections above it, and it means Remove is undoable by closing the
   dialog rather than by finding the original file again. `staged` is a separate
   flag from `value` because null is a real staged value — it is what a Remove
   stages — and `value === null` alone cannot tell "cleared" from "untouched".

   Reuses shrinkImage / LOGO_MAX_PX / LOGO_MAX_FILE from the Add-vendor form
   below: same 128px pipeline, same 8 MB source cap, one implementation. */

let editLogo = { value: null, staged: false };

// Called on every open, BEFORE the fetch: the dialog is reused, so without this
// the previous vendor's artwork is what the operator sees for as long as the
// request takes.
function resetVendorLogoSection(v) {
  editLogo = { value: null, staged: false };
  // The staged-pick highlight is a CLASS on a reused element, so it outlives the
  // close that discarded the pick — the next vendor would open with someone
  // else's artwork ringed as if it were waiting to be saved.
  $('vendor-logo-preview').classList.remove('is-pending');
  paintVendorLogo(null, v.has_logo ? 'loading' : 'none');
  setNote($('vendor-logo-note'), '', null);
  $('vendor-logo-save').disabled = true;
}

// `state` is what the preview should SAY when there is no image to show:
// 'loading' while the fetch is out, 'none' for a vendor with no artwork.
function paintVendorLogo(dataUrl, state) {
  const box = $('vendor-logo-preview');
  box.style.backgroundImage = dataUrl ? `url('${dataUrl}')` : 'none';
  box.classList.toggle('is-empty', !dataUrl);
  // The preview is the only report of what this vendor currently has, so its
  // accessible name has to carry the state rather than being decorative.
  box.setAttribute('aria-label', dataUrl ? 'Current logo' : (state === 'loading' ? 'Logo: loading' : 'No logo'));
  // Remove is for taking artwork away; with nothing there it would be a button
  // that does nothing to a vendor who has nothing.
  $('vendor-logo-clear').hidden = !dataUrl;
}

async function loadVendorLogo(vendorId) {
  try {
    const res = await authFetch(`/api/admin/vendors/${vendorId}/logo`);
    if (res.status === 403) return denyAccess();
    // The dialog may have been closed, or reopened on a DIFFERENT vendor, while
    // this was in flight. Painting either way would show one vendor's artwork
    // over another's name.
    if (!editVendor || editVendor.v.id !== vendorId) return;
    if (!res.ok) { setNote($('vendor-logo-note'), 'Couldn’t load the current logo.', 'err'); return; }
    const data = await res.json().catch(() => ({}));
    // A pick made while the fetch was out wins: the operator's intent is newer
    // than the server's answer.
    if (editLogo.staged) return;
    paintVendorLogo(data.logo || null, 'none');
  } catch {
    if (editVendor && editVendor.v.id === vendorId) {
      setNote($('vendor-logo-note'), 'Couldn’t load the current logo.', 'err');
    }
  }
}

function stageVendorLogo(dataUrl, message) {
  editLogo = { value: dataUrl, staged: true };
  paintVendorLogo(dataUrl, 'none');
  $('vendor-logo-preview').classList.toggle('is-pending', true);
  setNote($('vendor-logo-note'), message, null);
  $('vendor-logo-save').disabled = false;
}

async function onVendorLogoPick(e) {
  const file = e.target.files?.[0];
  e.target.value = '';                   // let the same file be re-picked later
  if (!file) return;
  if (file.size > LOGO_MAX_FILE) {
    setNote($('vendor-logo-note'), 'That image is too large. Pick one under 8 MB.', 'err');
    return;
  }
  try {
    const { dataUrl } = await shrinkImage(file, LOGO_MAX_PX);
    stageVendorLogo(dataUrl, 'Not saved yet.');
  } catch {
    setNote($('vendor-logo-note'), 'Couldn’t read that image. Try a PNG or JPG, since HEIC and PDF files aren’t supported.', 'err');
  }
}

async function saveVendorLogo() {
  if (!editVendor || !editLogo.staged) return;
  const btn = $('vendor-logo-save');
  const note = $('vendor-logo-note');
  const sent = editLogo.value;
  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}`, {
      method: 'PATCH',
      // null CLEARS the logo — the route reads the KEY's presence, not its
      // value, so this has to be sent rather than omitted.
      body: JSON.stringify({ logo: sent }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    Object.assign(editVendor.v, data);        // keep the in-memory roster in sync (incl. has_logo)
    editLogo = { value: null, staged: false };
    $('vendor-logo-preview').classList.toggle('is-pending', false);
    paintVendorLogo(sent, 'none');
    setNote(note, sent ? 'Saved' : 'Logo removed', 'ok');
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

let editVendor = null;   // { v, infoEl } while the dialog is open

// Paint a small inline status note: 'ok' | 'err' | null (neutral).
function setNote(el, text, kind) {
  el.textContent = text;
  el.classList.toggle('is-ok', kind === 'ok');
  el.classList.toggle('is-err', kind === 'err');
}

function openVendorModal(v, infoEl) {
  editVendor = { v, infoEl };
  $('vendor-edit-title').textContent = `Edit: ${v.name}`;
  $('vendor-edit-name').value = v.name ?? '';
  setNote($('vendor-name-note'), '', null);
  // The slug, straight off the roster row (migration-065), and the two
  // addresses it currently is, under the field.
  $('vendor-edit-slug').value = v.slug ?? '';
  setNote($('vendor-slug-note'), '', null);
  syncVendorSlugHint();
  $('vendor-edit-location').value = v.location_label ?? '';
  setNote($('vendor-location-note'), '', null);
  // Straight off the roster row — GET /admin/vendors selects both since
  // migration-049, so opening this dialog to fill in a missing number costs no
  // extra request.
  $('vendor-edit-contact').value = v.contact_name ?? '';
  $('vendor-edit-phone').value = v.phone ?? '';
  setNote($('vendor-contact-note'), '', null);
  // Straight off the roster row — GET /admin/vendors already selects both, so
  // opening the dialog costs no extra request.
  buildCuisineGrid($('vendor-edit-cuisine'), v.cuisine);
  $('vendor-edit-price').value = v.price_level ?? '';
  setNote($('vendor-sells-note'), '', null);
  resetVendorReviewSettings();
  $('vendor-edit-error').hidden = true;
  $('vendor-reward-list').innerHTML = '';
  showRewardsMsg('Loading items…');
  resetVendorLogoSection(v);
  $('vendor-modal').hidden = false;
  $('vendor-edit-name').focus();
  loadVendorRewards(v.id);
  loadVendorReviewSettings(v.id);
  // Only when the roster says there is artwork to fetch. has_logo rides along on
  // GET /admin/vendors precisely so this dialog can skip the request for the
  // majority of vendors, who have no logo at all.
  if (v.has_logo) loadVendorLogo(v.id);
}

function closeVendorModal() {
  $('vendor-modal').hidden = true;
  editVendor = null;
  editLogo = { value: null, staged: false };
}

function showRewardsMsg(text) {
  const el = $('vendor-rewards-msg');
  el.textContent = text || '';
  el.hidden = !text;
}

// Rename the vendor everywhere it appears (student cards and history, terminal
// header, this roster). The slug is NOT regenerated server-side: it is the
// address written on every NFC tag for the spot, so it changes only when the
// operator changes it on purpose (saveVendorSlug, in the NFC block), and the
// hint under the field says so.
async function saveVendorName() {
  if (!editVendor) return;
  const btn = $('vendor-name-save');
  const note = $('vendor-name-note');
  const name = $('vendor-edit-name').value.trim();
  if (!name) { setNote(note, 'Enter a name.', 'err'); return; }

  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    Object.assign(editVendor.v, data);                             // keep the in-memory roster in sync
    editVendor.infoEl.innerHTML = vendorInfoHtml(editVendor.v);    // roster row shows the new name
    $('vendor-edit-name').value = editVendor.v.name;
    $('vendor-edit-title').textContent = `Edit: ${editVendor.v.name}`;
    repaintVendorLabels(editVendor.v, editVendor.infoEl);
    setNote(note, 'Saved', 'ok');
    btn.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

// Set (or clear) which BRANCH a vendor row is, for a login that runs several
// (migration-043). Same shape as saveVendorName above; '' clears the label back
// to unlabelled, which is where a single-location vendor stays.
async function saveVendorLocationLabel() {
  if (!editVendor) return;
  const btn = $('vendor-location-save');
  const note = $('vendor-location-note');
  const locationLabel = $('vendor-edit-location').value.trim();

  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ locationLabel }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    Object.assign(editVendor.v, data);                             // keep the in-memory roster in sync
    editVendor.infoEl.innerHTML = vendorInfoHtml(editVendor.v);    // roster row shows the new label
    $('vendor-edit-location').value = editVendor.v.location_label ?? '';
    setNote(note, 'Saved', 'ok');
    btn.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

// Set (or clear) who the operator phones about this location (migration-049).
// One save for both fields — see the dialog markup for why.
//
// This is the function that fills the gap 049 leaves behind: every vendor
// accepted before it has a blank phone, the application row it came from is
// long deleted, and there is no backfill. They are re-collected one at a time,
// here, which is why the roster renders a missing number as a visible "no
// phone" rather than an empty space.
/* ---------- reviews settings, in the Edit vendor dialog (migration-066) ---------- */

function resetVendorReviewSettings() {
  $('vendor-edit-google').value = '';
  $('vendor-edit-review-points').value = '';
  $('vendor-edit-google').disabled = true;
  $('vendor-edit-review-points').disabled = true;
  $('vendor-reviews-save').disabled = true;
  $('vendor-reviews-summary').hidden = true;
  setNote($('vendor-reviews-note'), 'Loading…', null);
}

async function loadVendorReviewSettings(vendorId) {
  const note = $('vendor-reviews-note');
  try {
    const res = await authFetch(`/api/admin/vendors/${encodeURIComponent(vendorId)}/review-settings`);
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (editVendor?.v.id !== vendorId) return;          // the dialog moved on
    if (!res.ok) { setNote(note, data.message || 'Couldn’t load.', 'err'); return; }
    if (!data.available) { setNote(note, 'Needs migration 066.', 'err'); return; }
    $('vendor-edit-google').value = data.googleReviewUrl ?? '';
    $('vendor-edit-review-points').value = String(data.reviewPoints ?? 0);
    $('vendor-edit-google').disabled = false;
    $('vendor-edit-review-points').disabled = false;
    $('vendor-reviews-save').disabled = false;
    const c = data.summary?.count ?? 0;
    $('vendor-reviews-summary').textContent = c
      ? `★ ${Number(data.summary.avg).toFixed(1)} from ${c} ${c === 1 ? 'review' : 'reviews'}. See the Reviews tab to moderate.`
      : 'No reviews yet.';
    $('vendor-reviews-summary').hidden = false;
    setNote(note, '', null);
  } catch {
    if (editVendor?.v.id === vendorId) setNote(note, 'No connection.', 'err');
  }
}

async function saveVendorReviewSettings() {
  if (!editVendor) return;
  const btn = $('vendor-reviews-save');
  const note = $('vendor-reviews-note');
  const vendorId = editVendor.v.id;
  // Both keys, always: '' clears the link, '' or 0 switches review points off.
  const googleReviewUrl = $('vendor-edit-google').value.trim();
  const reviewPoints = $('vendor-edit-review-points').value.trim();
  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${encodeURIComponent(vendorId)}/review-settings`, {
      method: 'PATCH',
      body: JSON.stringify({ googleReviewUrl, reviewPoints: reviewPoints === '' ? 0 : Number(reviewPoints) }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    if (editVendor?.v.id === vendorId) {
      // Normalised by the server (a pasted link can come back re-encoded).
      $('vendor-edit-google').value = data.googleReviewUrl ?? '';
      $('vendor-edit-review-points').value = String(data.reviewPoints ?? 0);
    }
    setNote(note, 'Saved', 'ok');
    btn.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

async function saveVendorContact() {
  if (!editVendor) return;
  const btn = $('vendor-contact-save');
  const note = $('vendor-contact-note');
  const contactName = $('vendor-edit-contact').value.trim();
  const phone = $('vendor-edit-phone').value.trim();

  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    // Both keys, always. '' is a real value on this endpoint (it clears the
    // field), which is what lets a wrong number be removed rather than only
    // overwritten.
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ contactName, phone }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    Object.assign(editVendor.v, data);                             // keep the in-memory roster in sync
    editVendor.infoEl.innerHTML = vendorInfoHtml(editVendor.v);    // roster row shows the new contact
    $('vendor-edit-contact').value = editVendor.v.contact_name ?? '';
    $('vendor-edit-phone').value = editVendor.v.phone ?? '';
    setNote(note, 'Saved', 'ok');
    btn.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

// The row's buttons and switch carry the vendor name in their accessible names
// ("Delete Local Eats"), so a rename has to reach those too or a screen reader
// keeps announcing the old one. The visible label is repainted by the caller.
function repaintVendorLabels(v, infoEl) {
  const row = infoEl.closest('.vendor-row');
  if (!row) return;
  const label = (sel, text) => {
    const el = row.querySelector(sel);
    if (el) el.setAttribute('aria-label', text);
  };
  label('.vendor-toggle', v.name);
  label('.vendor-edit', `Edit ${v.name}`);
  label('.vendor-reset', `Reset password for ${v.name}`);
  label('.vendor-delete', `Delete ${v.name}`);
}

async function loadVendorRewards(vendorId) {
  try {
    const res = await authFetch(`/api/admin/vendors/${vendorId}/rewards`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) return showRewardsMsg('Couldn’t load the items. Close and try again.');
    const items = await res.json();
    // The modal may have been closed (or reopened on another vendor) meanwhile.
    if (!editVendor || editVendor.v.id !== vendorId) return;
    showRewardsMsg(items.length ? '' : 'No items yet. Add the first one below.');
    const list = $('vendor-reward-list');
    list.innerHTML = '';
    items.forEach((r) => list.appendChild(buildRewardRow(r)));
  } catch {
    showRewardsMsg('No connection. Close and try again.');
  }
}

function addRewardDraft() {
  showRewardsMsg('');
  const row = buildRewardRow(null);
  $('vendor-reward-list').appendChild(row);
  row.querySelector('.vr-title').focus();
}

// One editable item row. `r` is the rewards row, or null for an unsaved draft
// (Save creates it; Cancel just removes the row). Reward titles are vendor
// text, so everything renders via DOM APIs / value assignment, never innerHTML.
function buildRewardRow(r) {
  const row = document.createElement('div');
  row.className = 'vr-row';

  const emoji = document.createElement('input');
  emoji.className = 'vr-emoji';
  emoji.maxLength = 16;
  emoji.value = r?.emoji ?? '🎁';
  emoji.setAttribute('aria-label', 'Emoji');

  const title = document.createElement('input');
  title.className = 'vr-title';
  title.maxLength = 60;
  title.placeholder = 'Item name';
  title.value = r?.title ?? '';
  title.setAttribute('aria-label', 'Item name');

  const pts = document.createElement('input');
  pts.className = 'vr-pts';
  pts.type = 'number';
  pts.min = '0';
  pts.max = '100000';
  pts.placeholder = 'pts';
  pts.title = 'Point cost (blank: not sold for points, 0: free)';
  pts.value = r?.cost_in_points ?? '';
  pts.setAttribute('aria-label', 'Point cost');

  const visits = document.createElement('input');
  visits.className = 'vr-visits';
  visits.type = 'number';
  visits.min = '1';
  visits.max = '50';
  visits.placeholder = 'visits';
  visits.title = 'Visit cost (blank: no punch price)';
  visits.value = r?.cost_in_visits ?? '';
  visits.setAttribute('aria-label', 'Visit cost');

  // A free item (0 points, migration-067) asks how often a student can have it.
  // In the actions strip rather than the grid, so the row's columns don't move.
  const once = document.createElement('select');
  once.className = 'vr-once';
  once.setAttribute('aria-label', 'How often a student can redeem this free item');
  once.innerHTML = '<option value="">Free every visit</option><option value="1">Free once per student</option>';
  once.value = r?.once_per_student ? '1' : '';
  const syncOnce = () => { once.hidden = !(pts.value.trim() !== '' && Number(pts.value) === 0); };
  pts.addEventListener('input', syncOnce);
  syncOnce();

  const actions = document.createElement('div');
  actions.className = 'vr-actions';
  const note = document.createElement('span');
  note.className = 'vr-note';
  const save = document.createElement('button');
  save.className = 'vr-save';
  save.type = 'button';
  save.textContent = r ? 'Save' : 'Add item';
  save.addEventListener('click', () => saveReward(r, { emoji, title, pts, visits, once }, save, note, row));

  if (r) {
    // Same switch chrome as the roster's on/off toggle; saves immediately.
    const toggle = document.createElement('button');
    toggle.className = 'vendor-toggle';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', `${r.title} shown to students`);
    toggle.innerHTML = `<span class="vt-track"><span class="vt-knob"></span></span><span class="vt-label"></span>`;
    paintRewardToggle(toggle, row, r);
    toggle.addEventListener('click', () => toggleReward(r, toggle, row, note));
    actions.append(once, note, toggle, save);
  } else {
    const cancel = document.createElement('button');
    cancel.className = 'vr-cancel';
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => row.remove());
    actions.append(once, note, cancel, save);
  }

  row.append(emoji, title, pts, visits, actions);
  return row;
}

function paintRewardToggle(toggle, row, r) {
  toggle.classList.toggle('is-on', r.active);
  toggle.setAttribute('aria-checked', r.active ? 'true' : 'false');
  const label = toggle.querySelector('.vt-label');
  if (label) label.textContent = r.active ? 'ON' : 'OFF';
  row.classList.toggle('is-off', !r.active);
}

async function toggleReward(r, toggle, row, note) {
  if (!editVendor) return;
  toggle.disabled = true;
  setNote(note, '', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}/rewards/${r.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: !r.active }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); toggle.disabled = false; return; }
    Object.assign(r, data);
    paintRewardToggle(toggle, row, r);
    toggle.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    toggle.disabled = false;
  }
}

async function saveReward(r, fields, save, note, row) {
  if (!editVendor) return;
  // Number inputs report '' for a cleared (or unparseable) value; the server
  // reads '' as "no price in this currency", which is the clearing semantics
  // the hint text promises.
  const body = {
    title: fields.title.value,
    costInPoints: fields.pts.value.trim(),
    costInVisits: fields.visits.value.trim(),
    emoji: fields.emoji.value,
    // The server ignores it unless the point cost is 0.
    oncePerStudent: fields.once.value === '1',
  };
  save.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const path = r
      ? `/api/admin/vendors/${editVendor.v.id}/rewards/${r.id}`
      : `/api/admin/vendors/${editVendor.v.id}/rewards`;
    const res = await authFetch(path, { method: r ? 'PATCH' : 'POST', body: JSON.stringify(body) });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); save.disabled = false; return; }
    if (r) {
      Object.assign(r, data);
      setNote(note, 'Saved', 'ok');
      save.disabled = false;
    } else {
      // The created item gets a real row (with the ON/OFF switch) in place of the draft.
      row.replaceWith(buildRewardRow(data));
    }
  } catch {
    setNote(note, 'No connection.', 'err');
    save.disabled = false;
  }
}

/* ---------- add vendor (the /join form, operator side) ----------
   Onboards a vendor without the application queue, for one signed up in person
   or over the phone. POST /api/admin/vendors runs the same server code accepting
   an application does, so what this creates is indistinguishable from an accepted
   /join: the email and password below are a working terminal login immediately.

   The logo goes through the same shrink-to-128px pipeline as /join and the
   terminal's Settings — a copy rather than a shared module, matching how those
   two already carry their own (each app root is built and cached separately). */

let newVendorLogo = null;   // data-URL or null

const LOGO_MAX_PX = 128;                 // stored icon size
const LOGO_MAX_FILE = 8 * 1024 * 1024;   // reject huge source files up front

function openNewVendorModal() {
  closeNewVendorModal();          // always open on a clean, empty form
  // Rebuilt per open rather than once at boot: the vocab may not have landed
  // the first time the dashboard painted, and this is the cheap way to be right
  // either way.
  buildCuisineGrid($('nv-cuisine'), []);
  $('new-vendor-modal').hidden = false;
  $('nv-name').focus();
}

function closeNewVendorModal() {
  $('new-vendor-modal').hidden = true;
  // reset() also wipes the typed password out of the DOM, which matters here for
  // the same reason it does on the reset dialog: this dashboard sits open on a desk.
  $('new-vendor-form').reset();
  syncNewVendorSlugPlaceholder();   // reset() clears the name but not the placeholder it drove
  setNewVendorLogo(null);
  setNewVendorPasswordVisible(false);
  $('new-vendor-error').hidden = true;
  $('nv-submit').disabled = false;
  $('nv-submit').textContent = 'Create vendor';
}

function showNewVendorError(msg) {
  const el = $('new-vendor-error');
  el.textContent = msg;
  el.hidden = false;
}

// The operator has to read this password to the vendor, so let them see what
// they typed rather than confirm it blind in a second field.
function toggleNewVendorPassword() {
  setNewVendorPasswordVisible($('nv-password').type === 'password');
}

function setNewVendorPasswordVisible(show) {
  $('nv-password').type = show ? 'text' : 'password';
  $('nv-password-show').textContent = show ? 'Hide' : 'Show';
  $('nv-password-show').setAttribute('aria-pressed', show ? 'true' : 'false');
}

function setNewVendorLogo(dataUrl) {
  newVendorLogo = dataUrl;
  const box = $('nv-logo-preview');
  box.style.backgroundImage = dataUrl ? `url('${dataUrl}')` : 'none';
  box.classList.toggle('is-empty', !dataUrl);
  $('nv-logo-remove').hidden = !dataUrl;
  $('nv-logo-error').hidden = true;
}

function showNewVendorLogoError(msg) {
  $('nv-logo-error').textContent = msg;
  $('nv-logo-error').hidden = false;
}

async function onNewVendorLogoPick(e) {
  const file = e.target.files?.[0];
  e.target.value = '';                   // let the same file be re-picked later
  if (!file) return;
  if (file.size > LOGO_MAX_FILE) {
    showNewVendorLogoError('That image is too large. Pick one under 8 MB.');
    return;
  }
  try {
    const { dataUrl } = await shrinkImage(file, LOGO_MAX_PX);
    setNewVendorLogo(dataUrl);
  } catch {
    showNewVendorLogoError('Couldn’t read that image. Try a PNG or JPG, since HEIC and PDF files aren’t supported.');
  }
}

// Decode a picked File into something drawable. createImageBitmap is the most
// robust path (large images, EXIF orientation, off the main thread); fall back
// to an <img> where it's missing. Neither reads HEIC/PDF — clear error above.
async function decodeImage(file) {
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

// Shrink the image to fit maxPx and return a PNG data-URL (keeps transparency).
async function shrinkImage(file, maxPx) {
  const src = await decodeImage(file);
  const scale = Math.min(1, maxPx / Math.max(src.width, src.height));
  const w = Math.max(1, Math.round(src.width * scale));
  const h = Math.max(1, Math.round(src.height * scale));
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  canvas.getContext('2d').drawImage(src, 0, 0, w, h);
  src.close?.();   // release the ImageBitmap if that's what we got
  return { dataUrl: canvas.toDataURL('image/png') };
}

/**
 * The optional first item on the Add vendor form: [] or [ {title, price, emoji} ],
 * the same shape /join sends (migration-052, priced since 068). Both blank means the operator is
 * skipping it; one blank and one filled is a half-typed item, which
 * firstNewVendorProblem below refuses rather than silently dropping.
 */
function newVendorItems() {
  const title = $('nv-item-title').value.trim();
  const price = $('nv-item-price').value.trim();
  if (!title && !price) return [];
  // The terminal defaults new items to this too, and the vendor can change it
  // there; a picker on a modal the operator uses at a demo is not worth the room.
  return [{ title, price, emoji: '🎁' }];
}

// Client-side pre-checks mirror the server's rules (validNewVendor) so most
// mistakes are caught before the round-trip; the server re-validates regardless.
function firstNewVendorProblem() {
  if (!$('nv-name').value.trim()) return 'Enter the business name.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test($('nv-email').value.trim())) return 'Enter a valid email address.';
  if ($('nv-password').value.length < 8) return 'Password must be at least 8 characters.';
  if ($('nv-password').value.length > 72) return 'Password must be 72 characters or fewer.';
  // Optional, but checked when given (migration-049) — the same shape /join
  // enforces and the same one validNewVendor re-checks server-side. Catching it
  // here saves a round trip on a form the operator has otherwise finished.
  const phone = $('nv-phone').value.trim();
  if (phone && !/^[\d\s()+.-]{7,20}$/.test(phone)) return 'Enter a valid phone number, or leave it blank.';
  // Optional too (migration-065), checked by the server's own slug rule when
  // given; blank means "from the name", exactly as before.
  const slug = $('nv-slug').value.trim();
  if (slug) {
    const check = validSlugClient(slug);
    if (!check.ok) return `Web address: ${check.error}`;
  }
  // Half an item is the only way to get this wrong: the field is optional as a
  // pair, so say which half is missing rather than dropping what was typed.
  const items = newVendorItems();
  if (items.length) {
    if (!items[0].title) return 'Name the first item, or clear its price to skip it.';
    const price = Number(items[0].price);
    if (!items[0].price || !Number.isFinite(price) || price < 0.01 || price > 1000) {
      return 'For the first item, enter what it sells for, from $0.01 to $1,000 (or clear the name to skip it).';
    }
  }
  return null;
}

async function createVendor(e) {
  e.preventDefault();
  $('new-vendor-error').hidden = true;

  const problem = firstNewVendorProblem();
  if (problem) { showNewVendorError(problem); return; }

  const email = $('nv-email').value.trim();
  const btn = $('nv-submit');
  btn.disabled = true;
  btn.textContent = 'Creating…';
  try {
    const res = await authFetch('/api/admin/vendors', {
      method: 'POST',
      body: JSON.stringify({
        name: $('nv-name').value.trim(),
        // Only when typed: undefined is dropped by JSON.stringify, and the
        // server then builds the address from the name as it always has.
        slug: $('nv-slug').value.trim() || undefined,
        email,
        password: $('nv-password').value,
        address: $('nv-address').value.trim(),
        // Blank for the single-location vendor, which is nearly all of them.
        locationLabel: $('nv-location').value.trim(),
        // Optional on this door (migration-049) — a vendor added at a demo can
        // have their number filled in from the roster afterwards.
        contactName: $('nv-contact').value.trim(),
        phone: $('nv-phone').value.trim(),
        logo: newVendorLogo,
        cuisine: pickedCuisine($('nv-cuisine')),
        priceLevel: $('nv-price').value || null,
        // [] unless the operator typed one. Priced in dollars; the server
        // converts at the new vendor's rate (migration-052).
        rewards: newVendorItems(),
      }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      showNewVendorError(data.message || 'Couldn’t create that vendor. Try again.');
      btn.disabled = false;
      btn.textContent = 'Create vendor';
      return;
    }
    closeNewVendorModal();
    // Same warning the accept flow gives: the email already had an account, so
    // it was LINKED as the login and the password just typed does not apply.
    if (data?.linkedExisting) {
      alert(
        `${email} already had a WeRewards account, so that account is now this vendor's login. ` +
        `The password you typed was not applied: they sign in with their usual password (or Google). ` +
        `If they need a terminal password, use Reset password on the vendor row.`
      );
    }
    // The new vendor should show up in the roster + totals without a manual refresh.
    loadVendors();
    loadOverview();
  } catch {
    showNewVendorError('No connection, try again.');
    btn.disabled = false;
    btn.textContent = 'Create vendor';
  }
}

// Single-series revenue bars for the last 14 days (mirrors the vendor terminal).
function buildChart(daily) {
  const wrap = $('chart');
  wrap.innerHTML = '';
  const max = Math.max(1, ...daily.map((x) => Number(x.revenue) || 0));
  $('chart-max').textContent = daily.length ? `peak ${money(max)}` : '';
  const mid = Math.floor((daily.length - 1) / 2);
  daily.forEach((x, i) => {
    const rev = Number(x.revenue) || 0;
    const h = Math.round((rev / max) * 100);
    const showTick = i === 0 || i === daily.length - 1 || i === mid;
    const col = document.createElement('div');
    col.className = 'chart-col';
    col.innerHTML =
      `<span class="chart-bar-wrap"><span class="chart-bar${rev > 0 ? '' : ' zero'}" style="height:${h}%"></span></span>` +
      `<span class="chart-tick">${showTick ? tickLabel(x.date) : ''}</span>`;
    col.querySelector('.chart-bar').title = `${x.date}: ${money(rev)} · ${num(x.awards)} awards`;
    wrap.appendChild(col);
  });
}

const tickLabel = (iso) => { const [, m, d] = String(iso).split('-'); return `${Number(m)}/${Number(d)}`; };

/* ---------- vendor applications ---------- */

async function loadApplications() {
  const res = await authFetch('/api/admin/applications');
  if (res.status === 403) return denyAccess(); // safety net; overview already gates
  if (!res.ok) return;
  applications = await res.json();
  renderApplications();
}

// The red bubble on the Applications tab: pending count, hidden at zero. Always
// the whole queue, never the filtered view — the badge is what tells the operator
// there is work waiting on a tab they are not looking at. The count beside the
// card title is the shared list tools' job.
function updateAppsBadge() {
  const badge = $('apps-badge');
  badge.textContent = applications.length > 99 ? '99+' : String(applications.length);
  badge.hidden = applications.length === 0;
}

function showAppsError(msg) {
  const el = $('apps-error');
  el.textContent = msg || 'Couldn’t complete that action. Check your connection and try again.';
  el.hidden = false;
}

// Applicant fields are untrusted text → built with DOM APIs / textContent only
// (same rule as renderVendors). The logo is server-validated, but the data:image
// check here keeps a bad row from ever becoming a live URL.
function renderApplications() {
  updateAppsBadge();
  $('apps-error').hidden = true;
  appTools.paint();
}

// Rows only — see paintVendorRows for why the chrome isn't here.
function paintApplicationRows(list) {
  const wrap = $('app-list');
  wrap.innerHTML = '';
  list.forEach((a) => {
    const row = document.createElement('div');
    row.className = 'app-row';

    const top = document.createElement('div');
    top.className = 'app-top';

    let logo;
    if (a.logo && /^data:image\//.test(a.logo)) {
      logo = document.createElement('img');
      logo.className = 'app-logo';
      logo.alt = '';
      logo.src = a.logo;
    } else {
      logo = document.createElement('span');
      logo.className = 'app-logo is-empty';
      logo.textContent = (a.business_name || '?').charAt(0).toUpperCase();
    }

    const info = document.createElement('div');
    info.className = 'app-info';
    const name = document.createElement('span');
    name.className = 'app-name';
    name.textContent = a.business_name;
    const contact = document.createElement('span');
    contact.className = 'app-meta';
    contact.textContent = `${a.contact_name} · ${a.phone}`;
    const email = document.createElement('span');
    email.className = 'app-meta';
    const mail = document.createElement('a');
    mail.href = `mailto:${a.email}`;
    mail.textContent = a.email;
    email.appendChild(mail);
    info.append(name, contact, email);
    if (a.address) {
      const addr = document.createElement('span');
      addr.className = 'app-meta';
      addr.textContent = a.address;
      info.appendChild(addr);
    }
    // What they said they sell (migration-042). Shown because it is part of
    // deciding — "Coffee · $" tells the operator what this place IS faster than
    // the business name usually does. Accepting copies both onto the vendor.
    const sells = [
      (a.cuisine ?? []).map(cuisineLabel).join(', '),
      a.price_level ? '$'.repeat(a.price_level) : '',
    ].filter(Boolean).join(' · ');
    if (sells) {
      const el = document.createElement('span');
      el.className = 'app-meta';
      el.textContent = sells;
      info.appendChild(el);
    }

    const when = document.createElement('span');
    when.className = 'app-when';
    when.textContent = new Date(a.created_at).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

    top.append(logo, info, when);
    row.appendChild(top);

    // Every location this ONE application asks for (migration-043). Accepting
    // creates a vendors row for each, all linked to the same login, so the
    // operator has to be able to see what they are agreeing to before they
    // click. Location one is the row's own columns; the rest ride in `locations`.
    const extra = Array.isArray(a.locations) ? a.locations : [];
    if (extra.length) {
      const box = document.createElement('div');
      box.className = 'app-locations';
      const head = document.createElement('span');
      head.className = 'app-meta';
      head.textContent = `${extra.length + 1} locations, one sign-in:`;
      box.appendChild(head);
      [{ name: a.business_name, locationLabel: a.location_label, address: a.address }, ...extra]
        .forEach((l, i) => {
          const line = document.createElement('span');
          line.className = 'app-location';
          // textContent, and every part optional: only `name` is required of a
          // location, and this is applicant-typed text either way.
          const bits = [l.locationLabel, l.name, l.address].filter(Boolean);
          line.textContent = `${i + 1}. ${bits.join(' · ')}`;
          box.appendChild(line);
        });
      row.appendChild(box);
    }

    // What this spot will GIVE students (migration-052), and the one part of an
    // application the operator cannot fix afterwards without a conversation: a
    // vendor whose only item is "free car" is a decision, not a typo. Shown as
    // dollars, because dollars is what the applicant typed and what the accept
    // will convert; a points figure here would be this dashboard guessing at a
    // rate the vendors row has not been given yet. See src/lib/rewards.js.
    const items = Array.isArray(a.rewards) ? a.rewards : [];
    if (items.length) {
      const box = document.createElement('div');
      box.className = 'app-locations';
      const head = document.createElement('span');
      head.className = 'app-meta';
      head.textContent = items.length === 1 ? 'Redeemable item:' : `${items.length} redeemable items:`;
      box.appendChild(head);
      items.forEach((r) => {
        const line = document.createElement('span');
        line.className = 'app-location';
        // textContent throughout: every part of this is applicant-typed.
        // `price` since migration-068 (saved at 4x in points); an application
        // sent before that named a `spend`, which is still its point cost.
        line.textContent = r.price != null
          ? `${r.emoji || '🎁'} ${r.title} · sells for $${r.price} · ${Math.max(1, Math.floor(Number(r.price))) * 4} pts`
          : `${r.emoji || '🎁'} ${r.title} · $${r.spend} of purchases`;
        box.appendChild(line);
      });
      row.appendChild(box);
    }
    if (a.message) {
      const msg = document.createElement('p');
      msg.className = 'app-message';
      msg.textContent = a.message;
      row.appendChild(msg);
    }

    const actions = document.createElement('div');
    actions.className = 'app-actions';
    const err = document.createElement('span');
    err.className = 'app-error';
    err.hidden = true;
    const accept = document.createElement('button');
    accept.className = 'app-accept';
    accept.type = 'button';
    accept.textContent = 'Accept';
    accept.setAttribute('aria-label', `Accept ${a.business_name}`);
    const reject = document.createElement('button');
    reject.className = 'app-reject';
    reject.type = 'button';
    reject.textContent = 'Reject';
    reject.setAttribute('aria-label', `Reject ${a.business_name}`);
    accept.addEventListener('click', () => acceptApplication(a, row, accept, reject, err));
    reject.addEventListener('click', () => rejectApplication(a, row, accept, reject, err));
    actions.append(err, accept, reject);
    row.appendChild(actions);

    wrap.appendChild(row);
  });
}

// Drop one application from the in-memory list + DOM, keeping badge/count and
// the empty state in sync.
function removeApplicationRow(a, row) {
  applications = applications.filter((x) => x.id !== a.id);
  row.remove();
  updateAppsBadge();
  // Repaint only when nothing is left on screen. Rebuilding the list would tear
  // out the Accept/Reject buttons of a neighbouring row mid-decision.
  if (!appTools.visible().length) renderApplications();
  else appTools.refresh();
}

// Accept = onboard now: the server creates the login (from the password chosen
// when applying), the vendor row, and the staff link, then deletes the application.
async function acceptApplication(a, row, accept, reject, err) {
  // One application can name several locations (migration-043), and accepting
  // it creates one vendor per location. Say how many before the click, not after.
  const count = (Array.isArray(a.locations) ? a.locations.length : 0) + 1;
  if (!confirm(
    count > 1
      ? `Accept “${a.business_name}”?\n\nThis creates ${count} vendors, one per location, all sharing the login from their application. Each keeps its own points, items, deals and stats, and their terminal gets a switcher to move between them.`
      : `Accept “${a.business_name}”?\n\nThis creates the vendor immediately, so they can sign in to the terminal right away with the email and password from their application.`
  )) return;

  err.hidden = true;
  accept.disabled = true;
  reject.disabled = true;
  try {
    const res = await authFetch(`/api/admin/applications/${a.id}/accept`, { method: 'POST' });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // 404 = another admin (or a double-click) already handled it — reload the list.
      if (res.status === 404) { removeApplicationRow(a, row); return; }
      err.textContent = data?.message || 'Accept failed, try again.';
      err.hidden = false;
      accept.disabled = false;
      reject.disabled = false;
      return;
    }
    // The email already had a WeRewards account (usually a student), so the
    // server linked it as the vendor login instead of creating a new one.
    // Tell the operator, since "the password from their application" does NOT
    // apply in this case.
    if (data?.linkedExisting) {
      alert(
        `${a.email} already had a WeRewards account, so that account is now this vendor's login. ` +
        `Its password was not changed: they sign in with their usual password (or Google). ` +
        `If they need a terminal password, use Reset password on the vendor row.`
      );
    }
    removeApplicationRow(a, row);
    // The new vendor should show up in the roster + totals without a manual refresh.
    loadVendors();
    loadOverview();
  } catch {
    err.textContent = 'No connection, try again.';
    err.hidden = false;
    accept.disabled = false;
    reject.disabled = false;
  }
}

// Reject = permanent delete of the application (nothing else was ever created).
async function rejectApplication(a, row, accept, reject, err) {
  if (!confirm(
    `Reject the application from “${a.business_name}”?\n\nThis permanently deletes it, including their contact info and chosen password. They can always apply again.`
  )) return;

  err.hidden = true;
  accept.disabled = true;
  reject.disabled = true;
  try {
    const res = await authFetch(`/api/admin/applications/${a.id}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (!res.ok && res.status !== 404) {
      err.textContent = 'Reject failed, try again.';
      err.hidden = false;
      accept.disabled = false;
      reject.disabled = false;
      return;
    }
    removeApplicationRow(a, row);
  } catch {
    err.textContent = 'No connection, try again.';
    err.hidden = false;
    accept.disabled = false;
    reject.disabled = false;
  }
}

/* ---------- points pools (migration-044/046) ----------
   One owner, several locations, one customer purse: earn at any member and
   spend at any other. Operator-only, and there is no vendor-facing equivalent
   anywhere on purpose — a terminal cannot prove which locations belong to one
   owner, and one shop's four-digit staff PIN is not consent to move every
   sibling's customer balances. The owner asks; this screen is where it happens.
   See the note above the routes in src/routes/admin.js.

   THE CONFIRMS ARE THE FEATURE, not decoration around it. Every other
   destructive control in this dashboard can be summarised honestly in a clause
   ("this deletes the vendor and can't be undone"), and neither of these can:
   adding a location looks like grouping some shops and is actually emptying
   every customer balance it holds into a purse its siblings can spend from,
   and removing one looks like undoing that but is a contribution split that
   lands somewhere new. So each confirm says what happens to the money before
   the click, and each result line quotes the server's own count of what it
   just moved. That line is the only receipt an operator gets for a transfer
   nothing on this page can reverse.

   Deliberately NOT on the shared list tools above. Those exist for logs and
   rosters that run to hundreds of rows and get searched; a deployment has a
   handful of pools, all of which have to be on screen at once, and a filter
   that could hide one would make the add-location picker's omissions (a
   location already in somebody else's pool) unreadable. */

let pools = [];           // every pool, with its members and what its purse holds
let poolsLoaded = false;  // false until the first open pays for the load
// Fetched settlement rows, keyed by pool id. Presence here IS "this pool's
// table is open", which is what lets a repaint put back what was on screen.
// loadPools() empties it: any reload means the numbers under those tables have
// moved, and a quietly stale settlement figure on the screen an owner's
// per-location stats get reconciled from is worse than a panel to reopen.
const poolSettlements = new Map();

// Loaded on first open rather than at boot: three queries for a screen most
// sessions never touch. Same trade the student roster makes, and loadAll()
// keeps it fresh from then on.
/* ---------- ROI ---------- */

// The screen the operator reads down the phone. Every figure comes from
// GET /api/admin/roi (src/lib/roi.js); nothing is re-derived here, so the
// browser and the server can never disagree about what "came back" means.
let roiLoaded = false;

function openRoi() {
  setView('roi');
  if (!roiLoaded) loadRoi();
}

async function loadRoi() {
  const err = $('roi-error');
  err.hidden = true;
  const days = Number($('roi-window').value) || 30;
  try {
    const res = await authFetch(`/api/admin/roi?days=${days}`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) throw new Error(`roi ${res.status}`);
    renderRoi(await res.json());
    roiLoaded = true;
  } catch {
    err.textContent = 'Couldn’t load the ROI figures. Check your connection and try again.';
    err.hidden = false;
  }
}

// A rate is a fraction 0-1 from the server, or null when nobody came at all.
// null renders as an em dash, never 0% — "0% came back" is a claim about
// churn, and "no data" is not.
const pct = (v) => (v === null || v === undefined ? '—' : `${Math.round(v * 100)}%`);
const orDash = (v, fmt) => (v === null || v === undefined ? '—' : fmt(v));

function renderRoi(d) {
  const p = d.platform ?? {};
  const days = d.window?.days ?? 30;

  $('roi-truncated').hidden = !d.truncated;
  $('roi-window-label').textContent = `last ${days} days`;

  $('roi-students').textContent = num(p.activeStudents);
  $('roi-active-vendors').textContent = num(p.vendorsWithActivity);
  $('roi-median-return').textContent = pct(p.medianReturnRate);
  $('roi-median-ticket').textContent = orDash(p.medianAvgTicket, money);
  $('roi-total-repeat').textContent = money(p.totalRepeatRevenue);
  $('roi-total-giveaway').textContent = money(p.totalGiveawayValue);

  // The honesty line. Below sixty students a "top 100 regulars" audience is a
  // handful of people and every figure on this page is a small sample — saying
  // so here is cheaper than the operator discovering it in front of a vendor.
  // (Sixty is the threshold in the condition below; keep the two in step.)
  const thin = $('roi-thin');
  const students = Number(p.activeStudents) || 0;
  if (students < 60) {
    thin.textContent = students === 0
      ? 'No students bought anything in this window, so there is nothing here to show a vendor yet.'
      : `Only ${students} student${students === 1 ? '' : 's'} bought anything in this window. `
        + 'These are small-sample numbers — real enough to check against a till, too thin to sell on. '
        + 'Growing the student side moves every figure on this page.';
    thin.hidden = false;
  } else {
    thin.hidden = true;
  }

  const vendors = Array.isArray(d.vendors) ? d.vendors : [];
  $('roi-count').textContent = vendors.length
    ? `${num(vendors.length)} spot${vendors.length === 1 ? '' : 's'}`
    : '';

  // Anybody the billing ladder says is in trouble, surfaced once at the top so
  // it cannot be missed by scrolling. `warn` is deliberately included: the
  // point of the day counter is to catch a failing card on day three, not on
  // day thirty-one.
  const trouble = vendors.filter((v) => v.billing?.state && v.billing.state !== 'ok');
  const warn = $('roi-billing-warning');
  if (trouble.length) {
    warn.textContent = trouble
      .map((v) => `${v.name}: payment ${v.billing.daysPastDue ?? 0} day${v.billing.daysPastDue === 1 ? '' : 's'} late`
        + (v.billing.state === 'suspend' ? ' — past the 45-day line, suspend'
          : v.billing.state === 'degrade' ? ' — past 30 days, deals and stats are off' : ''))
      .join(' · ');
    warn.hidden = false;
  } else {
    warn.hidden = true;
  }

  const wrap = $('roi-list');
  wrap.innerHTML = '';
  if (!vendors.length) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent = 'No vendors yet.';
    wrap.appendChild(none);
    return;
  }
  vendors.forEach((v) => wrap.appendChild(buildRoiRow(v, p)));
}

// Vendor names are typed by people, so the row is built with DOM APIs and
// textContent throughout — same rule, same reason, as buildPoolRow.
function buildRoiRow(v, platform) {
  const row = document.createElement('div');
  row.className = 'roi-row';
  if (!v.active) row.classList.add('is-off');

  const head = document.createElement('div');
  head.className = 'roi-row-head';

  const name = document.createElement('strong');
  name.className = 'roi-name';
  name.textContent = v.name;
  head.appendChild(name);

  const tags = document.createElement('div');
  tags.className = 'roi-tags';

  const plan = document.createElement('span');
  plan.className = `roi-tag roi-plan-${v.plan}`;
  plan.textContent = { freshman: 'Freshman', discovery: 'Discovery', goto: 'Go-to' }[v.plan] ?? v.plan;
  tags.appendChild(plan);

  if (v.grandfathered) {
    const gf = document.createElement('span');
    gf.className = 'roi-tag roi-tag-gf';
    gf.textContent = 'Free for life';
    gf.title = 'Predates the price. No Stripe customer, never billed.';
    tags.appendChild(gf);
  }
  if (!v.active) {
    const off = document.createElement('span');
    off.className = 'roi-tag roi-tag-off';
    off.textContent = 'Switched off';
    tags.appendChild(off);
  }
  const state = v.billing?.state;
  if (state && state !== 'ok') {
    const late = document.createElement('span');
    late.className = `roi-tag roi-tag-${state}`;
    const dpd = v.billing.daysPastDue ?? 0;
    late.textContent = `${dpd} day${dpd === 1 ? '' : 's'} late`;
    tags.appendChild(late);
  }
  head.appendChild(tags);
  row.appendChild(head);

  // The headline. Net first because it is the only number that is an argument;
  // everything after it is the working that produced it.
  const netWrap = document.createElement('div');
  netWrap.className = 'roi-net';
  const netVal = document.createElement('span');
  netVal.className = `roi-net-value ${v.net >= 0 ? 'is-up' : 'is-down'}`;
  netVal.textContent = money(v.net);
  const netLbl = document.createElement('span');
  netLbl.className = 'roi-net-label';
  netLbl.textContent = 'repeat spend after giveaways';
  netWrap.append(netVal, netLbl);
  row.appendChild(netWrap);

  const stats = document.createElement('div');
  stats.className = 'roi-stats';

  const cell = (label, value, hint) => {
    const c = document.createElement('div');
    c.className = 'roi-cell';
    const val = document.createElement('span');
    val.className = 'roi-cell-value';
    val.textContent = value;
    const lab = document.createElement('span');
    lab.className = 'roi-cell-label';
    lab.textContent = label;
    if (hint) c.title = hint;
    c.append(val, lab);
    return c;
  };

  stats.append(
    cell('customers', num(v.customers)),
    cell('new to them', num(v.newCustomers), 'Never earned here before this window opened.'),
    cell('came back', `${num(v.returningCustomers)} (${pct(v.returnRate)})`, 'Two or more separate visit days.'),
    cell('visits', num(v.visits), 'One per customer per day, however many purchases.'),
    cell('repeat spend', money(v.repeatRevenue), 'Money taken on return visits only.'),
    cell('gave away', money(v.giveawayValue), 'Points redeemed, priced at their own rate.'),
    cell('avg ticket', orDash(v.avgTicket, money)),
    cell('total spend', money(v.revenue)),
  );
  row.appendChild(stats);

  // The one thing only a network can say. Skipped when there is no median to
  // compare against, and when this vendor had nobody through the door.
  const med = platform?.medianReturnRate;
  if (v.returnRate !== null && med !== null && med !== undefined && platform.vendorsWithActivity > 2) {
    const bench = document.createElement('p');
    bench.className = 'roi-bench';
    const diff = v.returnRate - med;
    // POINTS, not percent. A 40% rate against a 30% median is ten percentage
    // POINTS above it, not "10% above" — which reads as 33% better and is the
    // kind of quiet inflation the honesty rule at the top of src/lib/roi.js
    // exists to prevent. The operator says this sentence out loud to a vendor.
    const points = Math.round(Math.abs(diff) * 100);
    bench.textContent = Math.abs(diff) < 0.005
      ? `Came-back rate is right on the downtown median (${pct(med)}).`
      : `Came-back rate is ${points} point${points === 1 ? '' : 's'} `
        + `${diff > 0 ? 'above' : 'below'} the downtown median (${pct(med)}).`;
    bench.classList.add(diff >= 0 ? 'is-up' : 'is-down');
    row.appendChild(bench);
  }

  return row;
}

function openPools() {
  setView('pools');
  if (!poolsLoaded) loadPools();
}

async function loadPools() {
  const err = $('pools-error');
  err.hidden = true;
  try {
    const res = await authFetch('/api/admin/pools');
    if (res.status === 403) return denyAccess();
    if (!res.ok) throw new Error(`pools ${res.status}`);
    pools = await res.json();
    poolsLoaded = true;
    poolSettlements.clear();
    renderPools();
  } catch {
    err.textContent = 'Couldn’t load the pools. Check your connection and try again.';
    err.hidden = false;
  }
}

// After anything that moved points. The vendor roster is reloaded alongside the
// pools because the add-location picker is built out of it: a location that has
// just joined must not still be on offer in the pool row underneath.
async function refreshPools() {
  await Promise.all([loadPools(), loadVendors()]);
}

// The outcome line sits above the list rather than in the row that changed,
// because every change repaints that list: a note pinned to the row that just
// joined would be destroyed by the reload that proves it joined.
function poolOk(text) {
  const el = $('pools-ok');
  el.textContent = text;
  el.hidden = false;
}

function poolRowError(el, message) {
  el.textContent = message;
  el.hidden = false;
}

// "300 points moved for 12 customers", in the server's own numbers and never a
// figure this file worked out for itself. A call that found nothing to move (a
// double-tapped button, which the RPCs treat as a no-op rather than an error)
// says so instead of reporting a confident zero.
function poolMoveText(d, verb) {
  const points = Number(d?.pointsMoved) || 0;
  const customers = Number(d?.customers) || 0;
  if (!points && !customers) return 'nothing to move';
  return `${num(points)} point${points === 1 ? '' : 's'} ${verb} for ` +
    `${num(customers)} customer${customers === 1 ? '' : 's'}`;
}

// Which shop a row is about, in the words the operator uses on the phone to the
// owner. Two locations of a chain are the same name twice without the label.
const poolVendorLabel = (v) => (v?.location_label ? `${v.name} (${v.location_label})` : (v?.name ?? 'that location'));

function renderPools() {
  $('pools-error').hidden = true;
  $('pools-count').textContent = pools.length
    ? `${num(pools.length)} pool${pools.length === 1 ? '' : 's'}`
    : '';

  const wrap = $('pool-list');
  wrap.innerHTML = '';
  if (!pools.length) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent = 'No pools yet. Create one below, then add the owner’s locations to it.';
    wrap.appendChild(none);
    return;
  }
  pools.forEach((pool) => wrap.appendChild(buildPoolRow(pool)));
}

// Pool labels, vendor names and location labels are all typed by people, so the
// whole row is built with DOM APIs and textContent. Same rule, same reason, as
// paintVendorRows and paintApplicationRows.
function buildPoolRow(pool) {
  const members = Array.isArray(pool.members) ? pool.members : [];
  const held = pool.held ?? { points: 0, customers: 0 };
  const points = Number(held.points) || 0;
  const customers = Number(held.customers) || 0;

  const row = document.createElement('div');
  row.className = 'pool-row';

  const info = document.createElement('div');
  info.className = 'pool-info';
  const name = document.createElement('span');
  name.className = 'pool-name';
  name.textContent = pool.label;
  const meta = document.createElement('span');
  meta.className = 'pool-meta';
  // The purse leads because it decides what the operator may do next: a pool
  // holding nothing can be retired, one holding points cannot until its
  // locations are out, and the customer count is the size of the promise.
  meta.textContent =
    `${num(points)} point${points === 1 ? '' : 's'} across ` +
    `${num(customers)} customer${customers === 1 ? '' : 's'} · ` +
    `${num(members.length)} location${members.length === 1 ? '' : 's'}`;
  info.append(name, meta);

  // One error line per pool, because every button that can fail here belongs to
  // one pool and the operator's eye is already in this row. The view-level
  // #pools-error is for a failed load, which belongs to no row at all.
  const err = document.createElement('span');
  err.className = 'pool-error';
  err.hidden = true;

  const addBtn = document.createElement('button');
  addBtn.className = 'pool-btn';
  addBtn.type = 'button';
  addBtn.textContent = 'Add location';
  addBtn.setAttribute('aria-label', `Add a location to ${pool.label}`);

  const settleBtn = document.createElement('button');
  settleBtn.className = 'pool-btn';
  settleBtn.type = 'button';
  settleBtn.setAttribute('aria-expanded', 'false');

  const delBtn = document.createElement('button');
  delBtn.className = 'pool-btn-danger';
  delBtn.type = 'button';
  delBtn.textContent = 'Delete pool';
  delBtn.setAttribute('aria-label', `Delete the ${pool.label} pool`);
  delBtn.addEventListener('click', () => deletePool(pool, delBtn, err));

  const actions = document.createElement('div');
  actions.className = 'pool-actions';
  actions.append(addBtn, settleBtn, delBtn);

  const head = document.createElement('div');
  head.className = 'pool-head';
  head.append(info, actions);
  row.append(head, err);

  const list = document.createElement('div');
  list.className = 'pool-members';
  if (!members.length) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent = 'No locations in it yet. An empty pool holds nothing and changes nothing.';
    list.appendChild(none);
  } else {
    members.forEach((m) => list.appendChild(buildPoolMemberRow(pool, m, err)));
  }
  row.appendChild(list);

  // The picker is built with the row but FILLED when it is opened: the roster
  // is reloaded after every change, and an option for a location that has since
  // joined somewhere else is an offer the server could only refuse.
  const picker = document.createElement('div');
  picker.className = 'pool-picker';
  picker.hidden = true;
  const select = document.createElement('select');
  select.className = 'nv-input pool-select';
  select.setAttribute('aria-label', `Location to add to ${pool.label}`);
  const go = document.createElement('button');
  go.className = 'pool-btn';
  go.type = 'button';
  go.textContent = 'Add';
  const cancel = document.createElement('button');
  cancel.className = 'pool-btn';
  cancel.type = 'button';
  cancel.textContent = 'Cancel';
  const hint = document.createElement('span');
  hint.className = 'pool-picker-hint';
  picker.append(select, go, cancel, hint);
  row.appendChild(picker);

  addBtn.addEventListener('click', () => {
    if (!picker.hidden) { picker.hidden = true; return; }
    const eligible = fillPoolPicker(select);
    hint.textContent = eligible
      ? 'Only locations that are not already in a pool are listed. Adding one empties its customer balances into this purse.'
      : 'Every location is already in a pool, so there is nothing to add.';
    select.hidden = !eligible;
    go.hidden = !eligible;
    picker.hidden = false;
    if (eligible) select.focus();
  });
  cancel.addEventListener('click', () => { picker.hidden = true; addBtn.focus(); });
  go.addEventListener('click', () => addPoolMember(pool, select.value, go, err));

  const panel = document.createElement('div');
  panel.className = 'pool-settle';
  panel.hidden = true;
  // The pool id, so the toggle can point at the panel it opens: aria-expanded
  // alone says 'expanded what?' when a screen reader meets the fourth of these
  // on one screen.
  panel.id = `pool-settle-${pool.id}`;
  settleBtn.setAttribute('aria-controls', panel.id);
  row.appendChild(panel);
  settleBtn.addEventListener('click', () => togglePoolSettlement(pool, panel, settleBtn, err));
  paintPoolSettlement(pool, panel, settleBtn);   // sets the button's own label too

  return row;
}

function buildPoolMemberRow(pool, m, err) {
  const row = document.createElement('div');
  row.className = 'pool-member';
  if (!m.active) row.classList.add('is-off');

  const info = document.createElement('div');
  info.className = 'pool-member-info';
  const name = document.createElement('span');
  name.className = 'vendor-name';
  name.textContent = m.name;
  info.appendChild(name);
  if (m.location_label) {
    const loc = document.createElement('span');
    loc.className = 'vendor-loc';
    loc.textContent = m.location_label;
    info.appendChild(loc);
  }
  const meta = document.createElement('span');
  meta.className = 'vendor-meta';
  // "Switched off" is here because an off member is still IN the pool: its customers'
  // points sit in the purse and stay spendable at its siblings, which is not
  // what off means anywhere else in this dashboard. The join date is what every
  // settlement number below is windowed on.
  meta.textContent = [
    m.pool_joined_at
      ? `joined ${new Date(m.pool_joined_at).toLocaleDateString([], { month: 'short', day: 'numeric' })}`
      : null,
    m.active ? null : 'switched off',
  ].filter(Boolean).join(' · ');
  info.appendChild(meta);

  const remove = document.createElement('button');
  remove.className = 'pool-btn-danger';
  remove.type = 'button';
  remove.textContent = 'Remove';
  remove.setAttribute('aria-label', `Remove ${m.name} from the ${pool.label} pool`);
  remove.addEventListener('click', () => removePoolMember(pool, m, remove, err));

  row.append(info, remove);
  return row;
}

// The roster this page already holds, minus everyone who is in a pool (this one
// or anybody else's). Not a second fetch: /api/admin/vendors carries pool_id for
// exactly this, and refetching here would race the reload that runs after every
// membership change.
function fillPoolPicker(select) {
  select.innerHTML = '';
  const free = vendors
    .filter((v) => !v.pool_id)
    .sort((a, b) => poolVendorLabel(a).localeCompare(poolVendorLabel(b)));
  free.forEach((v) => {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = [
      poolVendorLabel(v),
      v.active ? null : 'off',
    ].filter(Boolean).join(' · ');
    select.appendChild(opt);
  });
  return free.length;
}

async function addPoolMember(pool, vendorId, btn, err) {
  const v = vendors.find((x) => x.id === vendorId);
  if (!v) { poolRowError(err, 'Pick a location to add.'); return; }
  const label = poolVendorLabel(v);

  // Everything the button cannot say: whose money moves, where it goes, and
  // that taking the location back out is a different operation, not an undo.
  if (!confirm(
    `Add “${label}” to the “${pool.label}” pool?\n\n` +
    `Every customer balance at this location is emptied into the shared purse the moment you confirm. ` +
    `Those points stop being this shop’s points: they can be spent at any other location in the pool, ` +
    `and this shop starts honouring points earned at all of them. This moves real money between businesses.\n\n` +
    `Taking it out again later returns only what its own trading funded, which is not the same as putting this back.`
  )) return;

  err.hidden = true;
  $('pools-ok').hidden = true;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/pools/${pool.id}/members`, {
      method: 'POST',
      body: JSON.stringify({ vendorId }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      // The server's line, never one of ours. POOL_PIN_MISSING and
      // POOL_RATE_MISMATCH each name the exact thing to go and fix first, and
      // anything written here could only lose that.
      poolRowError(err, data.message || 'Couldn’t add that location.');
      return;
    }
    poolOk(`${label} joined ${pool.label}: ${poolMoveText(data, 'moved')}.`);
    await refreshPools();
  } catch {
    poolRowError(err, 'No connection, try again.');
  } finally {
    btn.disabled = false;
  }
}

async function removePoolMember(pool, m, btn, err) {
  const label = poolVendorLabel(m);
  const last = (Array.isArray(pool.members) ? pool.members.length : 0) <= 1;

  if (!confirm(
    `Remove “${label}” from the “${pool.label}” pool?\n\n` +
    (last
      ? `It is the last location in the pool, so it takes the whole remaining purse back with it. ` +
        `Anything left behind would sit where no customer could ever spend it.`
      : `It takes back only what its own trading funded, which is what its customers earned there ` +
        `less what they spent there, since it joined. Everything the other locations funded stays ` +
        `in the pool with them.`) +
    `\n\nPoints are conserved either way, but this does not put the balances back the way they were before it joined.`
  )) return;

  err.hidden = true;
  $('pools-ok').hidden = true;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/pools/${pool.id}/members/${m.id}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      poolRowError(err, data.message || 'Couldn’t remove that location.');
      return;
    }
    poolOk(`${label} left ${pool.label}: ${poolMoveText(data, 'moved back')}.`);
    await refreshPools();
  } catch {
    poolRowError(err, 'No connection, try again.');
  } finally {
    btn.disabled = false;
  }
}

// Retiring the name. The button is never hidden or disabled on a pool that
// still has members: the server refuses with POOL_HAS_MEMBERS or
// POOL_NOT_EMPTY, and that answer tells the operator what to do next, which a
// greyed-out button never does.
async function deletePool(pool, btn, err) {
  if (!confirm(
    `Delete the “${pool.label}” pool?\n\n` +
    `Only an empty pool can be deleted, so this removes the name and nothing else. ` +
    `If locations are still in it, take them out first: that is what hands their customers’ points back.`
  )) return;

  err.hidden = true;
  $('pools-ok').hidden = true;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/pools/${pool.id}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      poolRowError(err, data.message || 'Couldn’t delete that pool.');
      return;
    }
    poolOk(`Deleted the ${pool.label} pool. Nothing moved: it was already empty.`);
    await loadPools();
  } catch {
    poolRowError(err, 'No connection, try again.');
  } finally {
    btn.disabled = false;
  }
}

async function createPool(e) {
  e.preventDefault();
  const input = $('pool-new-label');
  const err = $('pool-new-error');
  const label = input.value.trim();
  err.hidden = true;
  if (!label) {
    err.textContent = 'Give the pool a name.';
    err.hidden = false;
    return;
  }

  // The one step here that moves nothing, so it is the one step with no confirm
  // in front of it: an empty pool is a name and a row, and deleting it again
  // costs the operator one click.
  $('pool-new-submit').disabled = true;
  try {
    const res = await authFetch('/api/admin/pools', {
      method: 'POST',
      body: JSON.stringify({ label }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      err.textContent = data.message || 'Couldn’t create that pool.';
      err.hidden = false;
      return;
    }
    input.value = '';
    poolOk(`Created the ${data.pool?.label ?? label} pool. It is empty until you add locations to it.`);
    await loadPools();
  } catch {
    err.textContent = 'No connection, try again.';
    err.hidden = false;
  } finally {
    $('pool-new-submit').disabled = false;
  }
}

/* ----- settlement: who funded whom inside one pool -----
   On demand, per pool, because it is a report rather than a control: an
   operator opens it when an owner asks why one location's stats look wrong.
   They look wrong for a real reason — a shop that hands over a coffee bought
   with points earned next door records a redemption with no matching revenue,
   which is correct and reads as broken — and these five columns are what turn
   that back into a number the owner can act on. */

async function togglePoolSettlement(pool, panel, btn, err) {
  if (poolSettlements.has(pool.id)) {
    poolSettlements.delete(pool.id);
    paintPoolSettlement(pool, panel, btn);
    return;
  }
  err.hidden = true;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/pools/${pool.id}/settlement`);
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ([]));
    if (!res.ok) {
      poolRowError(err, data?.message || 'Couldn’t work out the settlement for this pool.');
      return;
    }
    poolSettlements.set(pool.id, Array.isArray(data) ? data : []);
    paintPoolSettlement(pool, panel, btn);
  } catch {
    poolRowError(err, 'No connection, try again.');
  } finally {
    btn.disabled = false;
  }
}

function paintPoolSettlement(pool, panel, btn) {
  const rows = poolSettlements.get(pool.id);
  panel.innerHTML = '';
  panel.hidden = !rows;
  btn.textContent = rows ? 'Hide settlement' : 'Settlement';
  btn.setAttribute('aria-expanded', rows ? 'true' : 'false');
  btn.setAttribute('aria-label', `${rows ? 'Hide the settlement for' : 'Settlement for'} ${pool.label}`);
  if (!rows) return;

  const legend = document.createElement('p');
  legend.className = 'muted';
  legend.textContent = 'Minted: points this location put into the purse, its earns plus community points brought in here. '
    + 'Burned: points it paid out. Moved: what it contributed on joining, less anything it has taken back. '
    + 'Everything is counted from the day that location joined.';
  panel.appendChild(legend);

  // The line this table exists for. Anyone can read five columns of numbers;
  // what an owner needs told is which direction the debt runs.
  const note = document.createElement('p');
  note.className = 'muted pool-settle-note';
  note.textContent = 'Net is minted plus moved, less burned. A negative net means this location has given away more than it brought in, so its siblings owe it.';
  panel.appendChild(note);

  if (!rows.length) {
    const none = document.createElement('p');
    none.className = 'muted';
    none.textContent = 'Nothing to settle: there are no locations in this pool.';
    panel.appendChild(none);
    return;
  }

  const table = document.createElement('table');
  table.className = 'pool-table';
  const thead = document.createElement('thead');
  const headRow = document.createElement('tr');
  ['Location', 'Minted', 'Burned', 'Moved', 'Net'].forEach((label, i) => {
    const th = document.createElement('th');
    th.scope = 'col';
    th.textContent = label;
    if (i) th.className = 'is-num';
    headRow.appendChild(th);
  });
  thead.appendChild(headRow);

  // pool_settlement returns the pool's CURRENT members only, so the name is
  // always one of the rows above; the raw id is the fallback for the seconds
  // between another admin adding a location and this page being reloaded.
  const byId = new Map((Array.isArray(pool.members) ? pool.members : []).map((m) => [m.id, m]));
  const tbody = document.createElement('tbody');
  rows.forEach((r) => {
    const tr = document.createElement('tr');
    const who = document.createElement('td');
    const m = byId.get(r.vendor_id);
    who.textContent = m ? poolVendorLabel(m) : r.vendor_id;
    tr.appendChild(who);
    [r.minted, r.burned, r.moved, r.net].forEach((value, i) => {
      const td = document.createElement('td');
      td.className = 'is-num';
      td.textContent = num(value);
      // Only the net is coloured. Minted and burned are facts about one shop;
      // the net is the single number that says who owes whom, and colouring its
      // neighbours would bury it.
      if (i === 3) td.classList.add(Number(value) < 0 ? 'is-neg' : 'is-pos');
      tr.appendChild(td);
    });
    tbody.appendChild(tr);
  });
  table.append(thead, tbody);

  // Five columns of numbers that have to stay in their columns: the table
  // scrolls sideways inside the row rather than squeezing the names to two
  // characters on a phone.
  const scroller = document.createElement('div');
  scroller.className = 'pool-table-wrap';
  scroller.appendChild(table);
  panel.appendChild(scroller);
}

/* ---------- incentives (migration-039) ----------
   Operator-created deals that pay COMMUNITY points — the cross-vendor pool, so
   the platform funds them rather than a vendor honoring a promise it never
   made. Four panels: the referral program editor, the referrals it has
   produced, a manual grant form, and the payout ledger underneath everything.

   Every list here is built with DOM APIs rather than innerHTML: the rows carry
   student and operator email addresses, which are user-controlled text. Same
   rule as renderVendors and renderApplications. */

// Mirrors REFERRAL_DEFAULTS / SIGNUP_DEFAULTS in src/lib/referrals.js and
// src/lib/signup-bonus.js. Only used to pre-fill an empty form; the server is
// the authority on what a saved program actually holds.
const REFERRAL_DEFAULTS = {
  referrerPoints: 10,
  friendPoints: 10,
  maxPerReferrer: 10,
  signupWindowDays: 14,
};

const SIGNUP_DEFAULTS = { points: 10, domains: ['psu.edu'] };

async function loadIncentives() {
  const res = await authFetch('/api/admin/incentives');
  if (res.status === 403) return denyAccess();
  if (!res.ok) return;
  incentives = await res.json();
  renderIncentives();
}

/* Both ledgers are loaded a page at a time, newest first, and both are appended
   to rather than replaced when the operator asks for more. Each request carries
   a sequence number and a reply that isn't the newest is dropped: "Settle now"
   reloads the referral list from the top, and without the guard a page still in
   flight from a Show more could land afterwards and staple stale rows onto a
   list that has already been rebuilt. Same guard, same reason, as loadStudents. */
const REFERRAL_PAGE = 50;
const GRANT_PAGE = 50;
let referralReqSeq = 0;
let grantReqSeq = 0;

async function loadReferrals({ append = false } = {}) {
  const seq = ++referralReqSeq;
  const offset = append ? referrals.length : 0;
  try {
    const res = await authFetch(`/api/admin/referrals?limit=${REFERRAL_PAGE}&offset=${offset}`);
    if (res.status === 403) { denyAccess(); return false; }
    if (!res.ok) throw new Error(`referrals ${res.status}`);
    const d = await res.json();
    if (seq !== referralReqSeq) return false;         // a newer load already won
    referrals = append ? appendPage(referrals, d.referrals) : (d.referrals ?? []);
    referralsTotal = d.total ?? referrals.length;
    renderReferrals();
    return true;
  } catch {
    if (seq !== referralReqSeq) return false;
    showListError('ref-error', 'Couldn’t load referrals. Check your connection and try again.');
    return false;
  }
}

async function loadGrants({ append = false } = {}) {
  const seq = ++grantReqSeq;
  const offset = append ? grants.length : 0;
  try {
    const res = await authFetch(`/api/admin/grants?limit=${GRANT_PAGE}&offset=${offset}`);
    if (res.status === 403) { denyAccess(); return false; }
    if (!res.ok) throw new Error(`grants ${res.status}`);
    const d = await res.json();
    if (seq !== grantReqSeq) return false;
    grants = append ? appendPage(grants, d.grants) : (d.grants ?? []);
    grantsTotal = d.total ?? grants.length;
    renderGrants();
    return true;
  } catch {
    if (seq !== grantReqSeq) return false;
    showListError('grants-error', 'Couldn’t load the payout log. Check your connection and try again.');
    return false;
  }
}

/** The program panel for a kind shows the ACTIVE one if there is one, else the
    most recently created one — because a program is created switched off, and
    the panel that just saved it has to keep editing it rather than reset to a
    blank form and create a duplicate on the next save. The server orders
    active-first then newest-first, so the first match is the right one. */
function currentIncentive(kind) {
  const of = incentives.filter((i) => i.kind === kind);
  return of.find((i) => i.active) ?? of[0];
}

/** Everything of that kind the panel is NOT currently editing. */
function pastIncentives(kind) {
  const cur = currentIncentive(kind);
  return incentives.filter((i) => i.kind === kind && i.id !== cur?.id);
}

// <input type="datetime-local"> wants "YYYY-MM-DDTHH:mm" in LOCAL time, and an
// ISO string from the server is UTC. Shifting by the offset before slicing is
// what keeps a program that starts at 9am local from displaying as 1pm.
function toLocalInput(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}

/** How much of a program's budget is gone, in words. */
function budgetLine(p) {
  return p.budget_points
    ? `${num(p.spent_points)} of ${num(p.budget_points)} points paid out`
    : `${num(p.spent_points)} points paid out, no budget cap`;
}

/**
 * The chrome every program panel shares: the Running/Off chip, the primary
 * button's verb, and which of turn-on/off and delete are offered.
 *
 * Creating a program does NOT switch it on (see POST /api/admin/incentives), so
 * "Off" is the normal state of a brand new one and the chip has to distinguish
 * it from "Not created" or an operator can't tell whether their save worked.
 */
function paintProgram(prefix, program) {
  const running = !!program?.active;
  const state = $(`${prefix}-state`);
  state.textContent = program ? (running ? 'Running' : 'Off') : 'Not set up';
  state.classList.toggle('is-live', running);

  $(`${prefix}-save`).textContent = program ? 'Save changes' : 'Create program';

  const toggle = $(`${prefix}-toggle`);
  toggle.hidden = !program;
  toggle.textContent = running ? 'Turn off' : 'Turn on';
  toggle.classList.toggle('btn-primary', !running);
  toggle.classList.toggle('btn-ghost', running);

  // A program that has moved points is the record of why they moved, so it can
  // only be turned off. The server refuses the delete either way; hiding the
  // button means an operator is never offered an action that will fail.
  //
  // `locked` COMES FROM THE SERVER and is not `spent_points > 0` any more. A
  // bonus window spends vendor points, which never touch spent_points — it
  // stays 0 for the life of the row — so the old test would have offered Delete
  // on a window that had multiplied every sale on campus for a weekend. The
  // fallback keeps this working against an older payload.
  $(`${prefix}-delete`).hidden = !program
    || (program.locked ?? program.spent_points > 0);
}

function renderIncentives() {
  renderReferralPanel();
  renderSignupPanel();
  renderBonusWindowPanel();
  renderDailyJamPanel();
  renderPastIncentives();
}

/* ---------- panel 1: refer a friend ---------- */

function renderReferralPanel() {
  const p = currentIncentive('referral');
  const cfg = { ...REFERRAL_DEFAULTS, ...(p?.config ?? {}) };

  $('inc-name').value = p?.name ?? 'Refer a friend';
  $('inc-referrer-points').value = cfg.referrerPoints;
  $('inc-friend-points').value = cfg.friendPoints;
  $('inc-max-per').value = cfg.maxPerReferrer ?? '';
  $('inc-window').value = cfg.signupWindowDays;
  $('inc-budget').value = p?.budget_points ?? '';
  $('inc-starts').value = toLocalInput(p?.starts_at);
  $('inc-ends').value = toLocalInput(p?.ends_at);

  paintProgram('inc', p);

  const note = $('inc-note');
  if (p) {
    const r = p.referrals ?? {};
    note.textContent = `${budgetLine(p)}. ${num(r.paid ?? 0)} referrals paid, ${num(r.pending ?? 0)} refused so far.`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
}

/** The referral form's fields as the API's body shape. Numbers stay strings
    where blank means "unlimited" — the server tells blank from zero, so this
    must not coerce one into the other. */
function incentiveBody() {
  const val = (id) => $(id).value.trim();
  return {
    kind: 'referral',
    name: val('inc-name'),
    budgetPoints: val('inc-budget'),
    startsAt: val('inc-starts'),
    endsAt: val('inc-ends'),
    config: {
      referrerPoints: val('inc-referrer-points'),
      friendPoints: val('inc-friend-points'),
      maxPerReferrer: val('inc-max-per'),
      signupWindowDays: val('inc-window'),
    },
  };
}

/* ---------- panel 2: signup bonus ---------- */

function renderSignupPanel() {
  const p = currentIncentive('signup_domain');
  const cfg = { ...SIGNUP_DEFAULTS, ...(p?.config ?? {}) };

  $('sb-name').value = p?.name ?? 'PSU email signup bonus';
  $('sb-points').value = cfg.points;
  $('sb-domains').value = (cfg.domains ?? []).join(', ');
  $('sb-budget').value = p?.budget_points ?? '';
  $('sb-starts').value = toLocalInput(p?.starts_at);
  $('sb-ends').value = toLocalInput(p?.ends_at);

  paintProgram('sb', p);

  const note = $('sb-note');
  if (p) {
    note.textContent = `${budgetLine(p)}. ${num(p.payouts ?? 0)} students paid.`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
}

function signupBody() {
  const val = (id) => $(id).value.trim();
  return {
    kind: 'signup_domain',
    name: val('sb-name'),
    budgetPoints: val('sb-budget'),
    startsAt: val('sb-starts'),
    endsAt: val('sb-ends'),
    config: { points: val('sb-points'), domains: val('sb-domains') },
  };
}

/* ---------- panel 3: the bonus window (migration-063) ----------
   The one kind here that does NOT pay community points. It multiplies the
   VENDOR balance — the points a student spends at the shop — at every active
   spot, with no vendor opt-in, which is why this panel leads with a warning and
   ends with a per-vendor bill. See the header of src/lib/bonus-window.js.

   No budget field, deliberately and not by omission: budget_points is a
   community-point rail that nothing in this kind feeds, so the server REFUSES a
   budget for a bonus window rather than showing a cap that could never fire. */

// Mirrors BONUS_WINDOW_DEFAULTS and TIER_MULTIPLIERS in src/lib/bonus-window.js.
// Pre-fill and preview only; the server is the authority on both.
const BONUS_WINDOW_DEFAULTS = { multiplier: 2, maxMultiplier: 3, announce: true };
const TIER_MULTIPLIERS = [1, 1.5, 2];

/** Trim a multiplier for display: 2 not 2.00, 1.5 not 1.50. */
const mult = (n) => `${Number(n)}×`;

function renderBonusWindowPanel() {
  const p = currentIncentive('bonus_window');
  const cfg = { ...BONUS_WINDOW_DEFAULTS, ...(p?.config ?? {}) };

  $('bw-name').value = p?.name ?? 'Double points weekend';
  $('bw-multiplier').value = String(Number(cfg.multiplier));
  $('bw-cap').value = String(Number(cfg.maxMultiplier));
  $('bw-starts').value = toLocalInput(p?.starts_at);
  $('bw-ends').value = toLocalInput(p?.ends_at);
  // `?? true` and not `|| true`: a saved `false` has to survive. A window the
  // operator deliberately silenced must not come back ticked.
  $('bw-announce').checked = cfg.announce ?? true;

  paintProgram('bw', p);
  renderBonusPreview();
  renderBonusPush(p);
  renderBonusReport(p);

  const note = $('bw-note');
  if (p) {
    note.textContent = bonusWindowStatus(p);
    note.hidden = false;
  } else {
    note.hidden = true;
  }
}

/**
 * Where this window is in its life, in words. A window differs from the other
 * two kinds in that `active` is NOT the same question as "is it multiplying
 * anything right now" — the dates decide that, and the evaluator applies them
 * (src/lib/bonus-window.js) while the row stays active and says so. An operator
 * looking at a "Running" chip on a window that finished on Sunday needs this
 * line to tell them the difference.
 */
function bonusWindowStatus(p) {
  const starts = p.starts_at ? new Date(p.starts_at) : null;
  const ends = p.ends_at ? new Date(p.ends_at) : null;
  const now = Date.now();
  if (!p.active) return 'Switched off. The dates below do nothing until you turn it on.';
  if (starts && starts.getTime() > now) return `On, but not started — points start multiplying ${starts.toLocaleString()}.`;
  if (ends && ends.getTime() <= now) return `Finished ${ends.toLocaleString()}. It is still switched on but no longer multiplying anything — turn it off to tidy up.`;
  return `Live now. Ends ${ends ? ends.toLocaleString() : 'never (this should be impossible)'}.`;
}

/**
 * The effective multiplier per tier. Mirrors effectiveMultiplier() in
 * src/lib/bonus-window.js — min(tier × window, cap) — and exists to make the
 * CAP'S FLATTENING VISIBLE: at 2× capped to 3×, a 1.5× tier and a 2× tier both
 * land on 3× and the loyal student's edge disappears for the weekend. That is
 * inherent to capping a product, and an operator should meet it here rather
 * than in a support ticket.
 */
function renderBonusPreview() {
  const windowMult = Number($('bw-multiplier').value);
  const cap = Number($('bw-cap').value);
  const wrap = $('bw-preview');
  wrap.innerHTML = '';

  TIER_MULTIPLIERS.forEach((tier, i) => {
    const applied = Math.min(tier * windowMult, cap);
    const capped = applied < tier * windowMult;

    const row = document.createElement('div');
    row.className = 'bw-preview-row';

    const label = document.createElement('span');
    label.className = 'bw-preview-tier';
    label.textContent = `Tier ${i + 1} (${mult(tier)} normally)`;

    const value = document.createElement('span');
    value.className = 'bw-preview-value';
    value.textContent = mult(applied);
    if (capped) value.classList.add('is-capped');

    row.append(label, value);

    if (capped) {
      const why = document.createElement('span');
      why.className = 'app-meta';
      why.textContent = `capped from ${mult(tier * windowMult)}`;
      row.appendChild(why);
    }
    wrap.appendChild(row);
  });
}

/**
 * The announcement's state, in one sentence.
 *
 * FOUR CASES THAT ALL LOOK LIKE SILENCE from the operator's chair, which is the
 * whole reason this function exists rather than a fixed line of copy:
 *   · the switch is off              -> nothing will ever be sent
 *   · switch on, window not started  -> it will be sent, at the start date
 *   · switch on, live, not yet sent  -> it is about to be sent (within a minute)
 *   · sent                           -> how many were queued, and how many have
 *                                       actually been delivered so far
 *
 * The last pair is the one worth separating. `sent` lags `queued` by design:
 * the worker drains under quiet hours and the shared two-a-day cap, so a window
 * announced at 2am legitimately reads "0 of 1,400 delivered" until morning, and
 * without that sentence an operator would reasonably conclude it was broken.
 */
function renderBonusPush(p) {
  const wrap = $('bw-push');
  wrap.hidden = !p;
  if (!p) return;

  const cfg = { ...BONUS_WINDOW_DEFAULTS, ...(p.config ?? {}) };
  const a = p.announced;
  const note = $('bw-push-note');
  const starts = p.starts_at ? new Date(p.starts_at) : null;

  if (a) {
    const when = new Date(a.at).toLocaleString();
    const tail = a.status === 'done'
      ? 'That announcement has finished going out.'
      : 'Still going out: the worker delivers under quiet hours and the two-a-day cap, so this finishes over the next few hours rather than at once.';
    note.textContent = `Announced ${when}. ${num(a.sent)} of ${num(a.queued)} students reached. ${tail}`;
  } else if (!cfg.announce) {
    note.textContent = 'Announcements are switched off for this window, so nothing will be sent. '
      + 'Tick the box above and save, or write one by hand.';
  } else if (!p.active) {
    note.textContent = 'Nobody has been told yet. One push goes out automatically within a minute of this window going live.';
  } else if (starts && starts.getTime() > Date.now()) {
    note.textContent = `Queued up: the push goes out automatically when the window opens at ${starts.toLocaleString()}.`;
  } else {
    note.textContent = 'The window is live and the push is going out now. Reload in a minute to see how many it reached.';
  }
}

/**
 * What the window has actually cost, from bonus_window_report (migration-063).
 *
 * Built with DOM APIs rather than innerHTML because the rows carry VENDOR NAMES,
 * which are operator- and vendor-controlled text — the same rule renderVendors
 * and this tab's other lists follow.
 */
function renderBonusReport(p) {
  const r = p?.report;
  const wrap = $('bw-report');
  if (!r || !(r.awards > 0)) {
    wrap.hidden = true;
    return;
  }
  wrap.hidden = false;

  // bonusPoints is the MARGINAL cost — points above what each student's tier
  // alone would have paid — which is the number a vendor is actually asking
  // about. basePoints is there to size it against.
  $('bw-report-sum').textContent =
    `${num(r.bonusPoints)} extra points across ${num(r.awards)} purchase${r.awards === 1 ? '' : 's'} `
    + `by ${num(r.students)} student${r.students === 1 ? '' : 's'}. `
    + `Those purchases would have earned ${num(r.basePoints)} points at the spots' own rates before any multiplier.`;

  const list = $('bw-report-vendors');
  list.innerHTML = '';
  (r.vendors ?? []).forEach((v) => {
    const row = document.createElement('div');
    row.className = 'inc-past-row';

    const info = document.createElement('div');
    info.className = 'inc-past-info';
    const name = document.createElement('span');
    name.className = 'inc-past-name';
    // Null when the spot has been deleted — the row survives on purpose so the
    // breakdown still adds up towards the total above.
    name.textContent = v.name ?? 'Deleted spot';
    const meta = document.createElement('span');
    meta.className = 'app-meta';
    meta.textContent = `${num(v.awards)} purchase${v.awards === 1 ? '' : 's'}`;
    info.append(name, meta);

    const cost = document.createElement('span');
    cost.className = 'bw-report-cost';
    cost.textContent = `+${num(v.bonusPoints)} pts`;

    row.append(info, cost);
    list.appendChild(row);
  });

  // The RPC caps the breakdown at 50 vendors. Say so rather than let a big
  // campus quietly read as if the list were complete — the totals above are
  // over everything, so only this table is short.
  const foot = $('bw-report-foot');
  const shown = r.vendorsShown ?? (r.vendors ?? []).length;
  foot.hidden = shown < 50;
  foot.textContent = 'Showing the 50 spots that gave the most away. The totals above cover every spot.';
}

function bonusWindowBody() {
  const val = (id) => $(id).value.trim();
  return {
    kind: 'bonus_window',
    name: val('bw-name'),
    // NOT SENT: budgetPoints. The server refuses a budget for this kind, so
    // sending a blank one would be harmless and sending a number would be a
    // 400 — leaving the field out entirely is what says "this kind has none".
    startsAt: val('bw-starts'),
    endsAt: val('bw-ends'),
    config: {
      multiplier: val('bw-multiplier'),
      maxMultiplier: val('bw-cap'),
      // A real boolean, not the string a form would give. The server reads it
      // defensively anyway (Boolean('false') is true, which would turn every
      // silenced window into an announcement), but sending the right type is
      // where that stops being a question.
      announce: $('bw-announce').checked,
    },
  };
}

/**
 * Prefill the Broadcast composer with this window and switch to it. The push is
 * a SEPARATE, DELIBERATE act — turning a window on changes what points are
 * worth and tells nobody — so this is a handoff, not an automation: the
 * operator still reads the copy and presses Send on the tab that owns sending.
 */
function composeBonusWindowPush() {
  const p = currentIncentive('bonus_window');
  if (!p) return;
  const cfg = { ...BONUS_WINDOW_DEFAULTS, ...(p.config ?? {}) };
  const ends = p.ends_at ? new Date(p.ends_at) : null;
  // The headline number is the WINDOW's multiplier, not any one student's
  // effective one: the audience is everybody, their tiers differ, and the app
  // shows each of them what they personally earn.
  const until = ends
    ? ends.toLocaleString(undefined, { weekday: 'long', hour: 'numeric', minute: '2-digit' })
    : null;

  $('bc-title').value = `${Number(cfg.multiplier)}× points${until ? ` until ${until}` : ''}`.slice(0, 60);
  $('bc-body').value = `${p.name} is on. Every purchase at every spot earns ${Number(cfg.multiplier)}× points right now — your tier multiplier still stacks on top.`.slice(0, 140);
  $('bc-url').value = '/';
  // The counters under both fields are driven by input events, which setting
  // .value does not fire.
  $('bc-title').dispatchEvent(new Event('input'));
  $('bc-body').dispatchEvent(new Event('input'));
  setView('broadcast');
}

/* ---------- panel 4: the Daily Jam (migration-071) ----------
   Anagram Jam's daily words, played from a card on Home, each word a student
   gets paying community points. src/lib/anagram-jam.js has the rules; this
   panel is only their knobs. The budget is REQUIRED (the server refuses a
   program without one): this pays every student every day it is on. */

// Mirrors DAILY_GAME_DEFAULTS in src/lib/anagram-jam.js. Pre-fill only.
const DAILY_GAME_DEFAULTS = { pointsPerWord: 1, wordsPerDay: 3, streakBonus: 5, streakEvery: 7 };
const DAILY_GAME_BUDGET = 1500;   // what a new program's form starts at

function renderDailyJamPanel() {
  const p = currentIncentive('daily_game');
  const cfg = { ...DAILY_GAME_DEFAULTS, ...(p?.config ?? {}) };

  $('dj-name').value = p?.name ?? 'Daily Jam';
  $('dj-points').value = cfg.pointsPerWord;
  $('dj-words').value = cfg.wordsPerDay;
  $('dj-streak').value = cfg.streakBonus;
  $('dj-every').value = cfg.streakEvery;
  $('dj-budget').value = p ? (p.budget_points ?? '') : DAILY_GAME_BUDGET;
  $('dj-starts').value = toLocalInput(p?.starts_at);
  $('dj-ends').value = toLocalInput(p?.ends_at);

  paintProgram('dj', p);

  const note = $('dj-note');
  if (p) {
    // gameProblem comes from the server: the game also needs its two secrets in
    // the server's config and the terms that disclose it posted, and without
    // either the card never shows, switched on or not. That is the first thing
    // to know when "it's on but nobody sees it".
    const missing = p.gameProblem
      ? ` ⚠ ${p.gameProblem} Students can’t see the game until that’s fixed, even switched on.`
      : '';
    note.textContent = `${budgetLine(p)}. ${num(p.payouts ?? 0)} payouts so far.${missing}`;
    note.hidden = false;
  } else {
    note.hidden = true;
  }
}

function dailyJamBody() {
  const val = (id) => $(id).value.trim();
  return {
    kind: 'daily_game',
    name: val('dj-name'),
    budgetPoints: val('dj-budget'),
    startsAt: val('dj-starts'),
    endsAt: val('dj-ends'),
    config: {
      pointsPerWord: val('dj-points'),
      wordsPerDay: val('dj-words'),
      streakBonus: val('dj-streak'),
      streakEvery: val('dj-every'),
    },
  };
}

/* ---------- previous programs (both kinds) ---------- */

function renderPastIncentives() {
  const past = [
    ...pastIncentives('referral'),
    ...pastIncentives('signup_domain'),
    ...pastIncentives('bonus_window'),
    ...pastIncentives('daily_game'),
  ];
  const wrap = $('inc-past-list');
  $('inc-past').hidden = past.length === 0;
  wrap.innerHTML = '';

  const KIND_LABEL = {
    referral: 'Refer a friend',
    signup_domain: 'Signup bonus',
    bonus_window: 'Double points weekend',
    daily_game: 'Daily Jam',
  };

  past.forEach((p) => {
    const row = document.createElement('div');
    row.className = 'inc-past-row';

    const info = document.createElement('div');
    info.className = 'inc-past-info';
    const name = document.createElement('span');
    name.className = 'inc-past-name';
    name.textContent = p.name;
    const meta = document.createElement('span');
    meta.className = 'app-meta';
    // Per kind, because spent_points is a COMMUNITY-point counter and a bonus
    // window never touches it — "0 points paid" on a window that doubled a
    // whole weekend would be a flat untruth. Its numbers come from `report`.
    const r = p.report;
    meta.textContent = p.kind === 'bonus_window'
      ? `${KIND_LABEL[p.kind]} · ${num(r?.bonusPoints ?? 0)} extra points · ${num(r?.students ?? 0)} students`
      : `${KIND_LABEL[p.kind] ?? p.kind} · ${num(p.spent_points)} points paid · ${num(p.payouts ?? 0)} students`;
    info.append(name, meta);

    row.appendChild(info);

    // A finished bonus window cannot be restarted by switching it on: the
    // evaluator applies the dates, so it would read "Running" while multiplying
    // nothing (see bonusWindowStatus). Offering the button would be offering an
    // action that silently does nothing — copy the dates into the live panel
    // instead. The other kinds have no end-date semantics like this.
    const finished = p.kind === 'bonus_window'
      && p.ends_at && new Date(p.ends_at).getTime() <= Date.now();
    if (!finished) {
      const on = document.createElement('button');
      on.className = 'app-accept';
      on.type = 'button';
      on.textContent = 'Turn on';
      on.addEventListener('click', () => patchIncentive(p.id, { active: true }));
      row.appendChild(on);
    }

    if (!(p.locked ?? p.spent_points > 0)) {
      const del = document.createElement('button');
      del.className = 'app-reject';
      del.type = 'button';
      del.textContent = 'Delete';
      del.addEventListener('click', () => deletePastIncentive(p));
      row.appendChild(del);
    }

    wrap.appendChild(row);
  });
}

/* ---------- saving, switching, deleting ---------- */

function showIncError(prefix, msg) {
  const el = $(`${prefix}-error`);
  el.textContent = msg || 'Couldn’t save that. Check your connection and try again.';
  el.hidden = false;
}

// One save path for both panels: `prefix` picks the form's element ids, `kind`
// picks which program the panel is editing. Creating leaves the program OFF —
// switching it on is the separate, deliberate button beside this one.
async function saveProgram(prefix, kind, body) {
  const p = currentIncentive(kind);
  $(`${prefix}-error`).hidden = true;
  $(`${prefix}-save`).disabled = true;
  try {
    const res = await authFetch(
      p ? `/api/admin/incentives/${p.id}` : '/api/admin/incentives',
      { method: p ? 'PATCH' : 'POST', body: JSON.stringify(body) }
    );
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return showIncError(prefix, out.message);
    await loadIncentives();
  } catch {
    showIncError(prefix, 'No connection, try again.');
  } finally {
    $(`${prefix}-save`).disabled = false;
  }
}

function saveIncentive(e) { e.preventDefault(); saveProgram('inc', 'referral', incentiveBody()); }
function saveSignup(e) { e.preventDefault(); saveProgram('sb', 'signup_domain', signupBody()); }
function saveBonusWindow(e) { e.preventDefault(); saveProgram('bw', 'bonus_window', bonusWindowBody()); }
function saveDailyJam(e) { e.preventDefault(); saveProgram('dj', 'daily_game', dailyJamBody()); }

async function patchIncentive(id, patch, prefix = 'inc') {
  $(`${prefix}-error`).hidden = true;
  try {
    const res = await authFetch(`/api/admin/incentives/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return showIncError(prefix, out.message);
    await loadIncentives();
  } catch {
    showIncError(prefix, 'No connection, try again.');
  }
}

// Turning a program off stops NEW attributions. Referrals already recorded keep
// their snapshotted payout and are still owed — which is the honest behavior,
// and worth saying out loud in the confirm. Since migration-058 the only ones
// left in that state are payouts a budget refused.
function toggleIncentive() {
  const p = currentIncentive('referral');
  if (!p) return;
  if (!p.active) {
    if (!confirm(`Turn on “${p.name}”?\n\nInvite codes start working immediately and points start being paid out.`)) return;
    return patchIncentive(p.id, { active: true });
  }
  const waiting = p.referrals?.pending ?? 0;
  const tail = waiting
    ? `\n\n${waiting} referral${waiting === 1 ? '' : 's'} already recorded are still owed and will be paid as soon as there is budget for them.`
    : '';
  if (!confirm(`Turn off “${p.name}”?\n\nNo new invite codes will be accepted.${tail}`)) return;
  patchIncentive(p.id, { active: false });
}

function toggleSignup() {
  const p = currentIncentive('signup_domain');
  if (!p) return;
  if (!p.active) {
    const when = p.starts_at ? new Date(p.starts_at).toLocaleString() : 'its start date';
    if (!confirm(`Turn on “${p.name}”?\n\nStudents who sign up with a matching email address after ${when} will be paid automatically.`)) return;
    return patchIncentive(p.id, { active: true }, 'sb');
  }
  if (!confirm(`Turn off “${p.name}”?\n\nNew signups stop being paid. Nobody already paid is affected.`)) return;
  patchIncentive(p.id, { active: false }, 'sb');
}

function deleteCurrent(prefix, kind) {
  const p = currentIncentive(kind);
  if (!p) return;
  if (!confirm(`Delete “${p.name}”?\n\nIt has never paid anything out, so there is nothing to keep. This can’t be undone.`)) return;
  removeIncentive(p.id, prefix);
}

/**
 * ⚠ THE ONLY CONFIRM IN THIS TAB THAT NAMES WHOSE MONEY IT IS. Turning this on
 * starts giving away the vendors' product, at every active spot, from whenever
 * the start date says — so the confirm states the multiplier, the window and
 * the funding, because this is the last point at which a mistake is cheap.
 */
function toggleBonusWindow() {
  const p = currentIncentive('bonus_window');
  if (!p) return;
  const cfg = { ...BONUS_WINDOW_DEFAULTS, ...(p.config ?? {}) };
  if (!p.active) {
    const from = p.starts_at ? new Date(p.starts_at).toLocaleString() : 'immediately';
    const to = p.ends_at ? new Date(p.ends_at).toLocaleString() : 'never';
    // The announce line is part of the confirm, not a footnote: with the switch
    // ticked this click also interrupts the entire student body, and that is
    // the half an operator is most likely not to be holding in their head.
    const announce = (cfg.announce ?? true)
      ? '\n\nEvery student will get a push about it, once, within a minute of it going live.'
      : '\n\nAnnouncements are off for this window, so nothing will be sent to students.';
    if (!confirm(
      `Turn on “${p.name}”?\n\n`
      + `Every purchase at every active spot earns ${Number(cfg.multiplier)}× points `
      + `from ${from} until ${to}, capped at ${Number(cfg.maxMultiplier)}× combined with a student's tier.\n\n`
      + 'These points come out of the spots, not out of community points, and no vendor has opted in.'
      + announce
    )) return;
    return patchIncentive(p.id, { active: true }, 'bw');
  }
  if (!confirm(`Turn off “${p.name}”?\n\nPoints go back to normal rates within about 30 seconds. Purchases already made keep what they earned.`)) return;
  patchIncentive(p.id, { active: false }, 'bw');
}

/**
 * The confirm says what turning it on DOES, in numbers: the card appears on
 * every student's Home and starts paying, up to the budget.
 */
function toggleDailyJam() {
  const p = currentIncentive('daily_game');
  if (!p) return;
  const cfg = { ...DAILY_GAME_DEFAULTS, ...(p.config ?? {}) };
  if (!p.active) {
    const per = `${cfg.pointsPerWord} community point${cfg.pointsPerWord === 1 ? '' : 's'}`;
    const words = cfg.wordsPerDay >= 3 ? 'every word they get' : `the first ${cfg.wordsPerDay === 1 ? 'word' : `${cfg.wordsPerDay} words`} they get each day`;
    const streak = cfg.streakBonus > 0 ? `, plus ${cfg.streakBonus} for every ${cfg.streakEvery}-day streak` : '';
    const ready = p.gameProblem
      ? `\n\n⚠ ${p.gameProblem} Nobody will see it until that's fixed.`
      : '';
    if (!confirm(
      `Turn on “${p.name}”?\n\n`
      + `The Daily Jam card appears on every student's Home. ${per} for ${words}${streak}, `
      + `until ${num(p.budget_points ?? 0)} points have been paid in all.${ready}`
    )) return;
    return patchIncentive(p.id, { active: true }, 'dj');
  }
  if (!confirm(`Turn off “${p.name}”?\n\nThe card leaves Home and no more words are paid. Points already paid stay where they are.`)) return;
  patchIncentive(p.id, { active: false }, 'dj');
}

function deleteDailyJam() { deleteCurrent('dj', 'daily_game'); }

function deleteIncentive() { deleteCurrent('inc', 'referral'); }
function deleteSignupIncentive() { deleteCurrent('sb', 'signup_domain'); }
function deleteBonusWindow() { deleteCurrent('bw', 'bonus_window'); }

function deletePastIncentive(p) {
  if (!confirm(`Delete “${p.name}”?\n\nThis can’t be undone.`)) return;
  removeIncentive(p.id);
}

async function removeIncentive(id, prefix = 'inc') {
  $(`${prefix}-error`).hidden = true;
  try {
    const res = await authFetch(`/api/admin/incentives/${id}`, { method: 'DELETE' });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) return showIncError(prefix, out.message);
    await loadIncentives();
  } catch {
    showIncError(prefix, 'No connection, try again.');
  }
}

/* ---------- referrals ---------- */

const REFERRAL_STATUS = {
  pending: ['Waiting', 'is-waiting'],
  paid: ['Paid', 'is-paid'],
  void: ['Void', 'is-void'],
};

function renderReferrals() {
  $('ref-error').hidden = true;
  refTools.paint();
}

// Rows only — see paintVendorRows for why the chrome isn't here.
function paintReferralRows(list) {
  const wrap = $('referral-list');
  wrap.innerHTML = '';
  list.forEach((r) => {
    const row = document.createElement('div');
    row.className = 'referral-row';

    const [label, cls] = REFERRAL_STATUS[r.status] ?? ['Unknown', ''];
    const badge = document.createElement('span');
    badge.className = `referral-status ${cls}`;
    badge.textContent = label;

    const info = document.createElement('div');
    info.className = 'referral-info';

    const line = document.createElement('span');
    line.className = 'referral-people';
    // Built as three nodes rather than one string so neither address can be
    // read as markup, and so the arrow can be styled apart from the emails.
    const from = document.createElement('strong');
    from.textContent = r.referrer;
    const arrow = document.createElement('span');
    arrow.className = 'referral-arrow';
    arrow.textContent = ' invited ';
    const to = document.createElement('strong');
    to.textContent = r.friend;
    line.append(from, arrow, to);

    const meta = document.createElement('span');
    meta.className = 'app-meta';
    const bits = [`code ${r.code}`];
    bits.push(r.status === 'paid'
      ? `referrer paid ${num(r.referrerPoints)}`
      : `referrer owed ${num(r.referrerPoints)}`);
    // friendPoints is what they were promised; friendPaid is whether the ledger
    // actually has it. They differ exactly when a budget ran out mid-program.
    if (r.friendPoints > 0) {
      bits.push(r.friendPaid ? `friend paid ${num(r.friendPoints)}` : `friend bonus unpaid`);
    }
    meta.textContent = bits.join(' · ');

    info.append(line, meta);

    const when = document.createElement('span');
    when.className = 'app-when';
    when.textContent = new Date(r.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

    row.append(badge, info, when);
    wrap.appendChild(row);
  });
}

// The worker sweeps on its own timer; this is only so an operator watching the
// screen doesn't have to wait for it. The sweep is idempotent, so a double-tap
// costs a round trip and nothing else.
async function settleReferrals() {
  const btn = $('ref-settle-btn');
  $('ref-error').hidden = true;
  btn.disabled = true;
  btn.textContent = 'Settling…';
  try {
    const res = await authFetch('/api/admin/referrals/settle', { method: 'POST' });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const el = $('ref-error');
      el.textContent = body.message || 'Couldn’t settle right now, try again.';
      el.hidden = false;
      return;
    }
    await Promise.all([loadReferrals(), loadIncentives(), loadGrants()]);
  } catch {
    const el = $('ref-error');
    el.textContent = 'No connection, try again.';
    el.hidden = false;
  } finally {
    btn.disabled = false;
    btn.textContent = 'Settle now';
  }
}

/* ---------- manual grants + the payout ledger ---------- */

async function giveGrant(e) {
  e.preventDefault();
  const email = $('grant-email').value.trim();
  const points = $('grant-points').value.trim();
  const reason = $('grant-reason').value.trim();
  const err = $('grant-error');
  const ok = $('grant-ok');
  err.hidden = true;
  ok.hidden = true;

  if (!email || !points || !reason) {
    err.textContent = 'Fill in the email, the points, and what it is for.';
    err.hidden = false;
    return;
  }
  if (!confirm(`Give ${points} community points to ${email}?\n\nThis is immediate and there is no undo — you would have to work out a correction by hand.`)) return;

  $('grant-submit').disabled = true;
  try {
    const res = await authFetch('/api/admin/grants', {
      method: 'POST',
      body: JSON.stringify({ email, points: Number(points), reason }),
    });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      err.textContent = body.message || 'Couldn’t give those points.';
      err.hidden = false;
      return;
    }
    ok.textContent = `Gave ${num(body.points)} points to ${body.student}. Their balance is now ${num(body.newBalance)}.`;
    ok.hidden = false;
    $('grant-email').value = '';
    $('grant-points').value = '';
    $('grant-reason').value = '';
    await loadGrants();
  } catch {
    err.textContent = 'No connection, try again.';
    err.hidden = false;
  } finally {
    $('grant-submit').disabled = false;
  }
}

const GRANT_KINDS = {
  manual: 'By hand',
  referral_friend: 'Referral · friend',
  referral_referrer: 'Referral · referrer',
  daily_game: 'Daily Jam',
};

function renderGrants() {
  $('grants-error').hidden = true;
  grantTools.paint();
}

// Rows only — see paintVendorRows for why the chrome isn't here.
function paintGrantRows(list) {
  const wrap = $('grant-list');
  wrap.innerHTML = '';
  list.forEach((g) => {
    const row = document.createElement('div');
    row.className = 'grant-row';

    const pts = document.createElement('span');
    pts.className = 'grant-points';
    pts.textContent = `+${num(g.points)}`;

    const info = document.createElement('div');
    info.className = 'grant-info';
    const who = document.createElement('span');
    who.className = 'grant-student';
    who.textContent = g.student;
    const meta = document.createElement('span');
    meta.className = 'app-meta';
    const bits = [GRANT_KINDS[g.kind] ?? g.kind];
    if (g.reason) bits.push(g.reason);
    bits.push(g.grantedBy === 'system' ? 'automatic' : (g.grantedBy ?? 'unknown'));
    meta.textContent = bits.join(' · ');
    info.append(who, meta);

    const when = document.createElement('span');
    when.className = 'app-when';
    when.textContent = new Date(g.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

    row.append(pts, info, when);
    wrap.appendChild(row);
  });
}

/* ---------- web-push: new-application alerts ---------- */

// Runs once per page load, after admin access is confirmed. If notifications
// are already granted, silently (re-)subscribe — the server upserts, so
// repeating this every load just keeps the subscription fresh. If permission
// was never asked, reveal the 🔔 button: requestPermission() must run from a
// user gesture (Safari enforces this). Every other state stays visible too, so
// an operator can tell whether alerts are active, blocked or unavailable.
async function initPush() {
  if (pushInitDone) return;
  pushInitDone = true;
  try {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
      return setPushButton('unsupported');
    }
    const res = await authFetch('/api/admin/push/public-key');
    if (!res.ok) throw new Error('The server could not load notification settings.');
    vapidKey = (await res.json())?.publicKey ?? null;
    if (!vapidKey) return setPushButton('unsupported');
    // Only 'default' is actionable: 'granted' silently re-subscribes; 'denied'
    // can't be re-prompted (requestPermission would no-op), so we stay quiet.
    if (Notification.permission === 'granted') {
      await subscribePush();
      setPushButton('active');
    }
    else if (Notification.permission === 'default') {
      setPushButton('enable');
      // Louder one-time nudge — suppressed once the operator has said "Not now".
      let dismissed = false;
      try { dismissed = !!localStorage.getItem(PUSH_DISMISS_KEY); } catch { /* private mode */ }
      if (!dismissed) openPushModal();
    } else {
      setPushButton('blocked');
    }
  } catch (err) {
    showPushFailure(err?.message || 'Alerts could not be connected.');
  }
}

// The prominent popup and the topbar 🔔 button both call this. requestPermission()
// must run from the user gesture, so it's the first thing awaited. Whatever the
// outcome is reflected in the persistent topbar control, so a failed enrollment
// can never look like success.
async function enablePush() {
  $('push-error').hidden = true;
  try {
    if (Notification.permission === 'denied') {
      setPushButton('blocked');
      return showPushFailure('Notifications are blocked for this site. Allow them in your browser or device settings, then retry.', true);
    }
    const perm = await Notification.requestPermission();
    if (perm !== 'granted') {
      setPushButton(perm === 'denied' ? 'blocked' : 'enable');
      closePushModal();
      return;
    }
    await subscribePush();
    setPushButton('active');
    closePushModal();
  } catch (err) {
    showPushFailure(err?.message || 'Alerts could not be connected. Try again.', true);
  }
}

function setPushButton(mode) {
  const btn = $('push-btn');
  btn.dataset.pushMode = mode;
  btn.hidden = false;
  btn.disabled = mode === 'unsupported';
  if (mode === 'active') {
    btn.textContent = '🔔 Test alerts';
    btn.title = 'Send a test notification to this device';
  } else if (mode === 'blocked') {
    btn.textContent = '🔕 Alerts blocked';
    btn.title = 'Notifications are blocked in this browser';
  } else if (mode === 'failed') {
    btn.textContent = '⚠ Fix alerts';
    btn.title = 'Notifications are not connected';
  } else if (mode === 'enable') {
    btn.textContent = '🔔 Turn on alerts';
    btn.title = 'Get application and error notifications';
  } else if (mode === 'unsupported') {
    btn.textContent = '🔕 Alerts unavailable';
    btn.title = 'Push notifications are not available on this device or server';
  }
}

function handlePushButton() {
  const mode = $('push-btn').dataset.pushMode;
  if (mode === 'active') return sendPushTest();
  if (mode === 'blocked') {
    return showPushFailure('Notifications are blocked for this site. Allow them in your browser or device settings, then retry.', true);
  }
  return enablePush();
}

function showPushFailure(message, open = false) {
  setPushButton(Notification.permission === 'denied' ? 'blocked' : 'failed');
  const error = $('push-error');
  error.textContent = message;
  error.hidden = false;
  if (open) openPushModal();
}

// ----- enable-notifications popup (a louder entry point to enablePush) -----

function openPushModal() {
  $('push-modal').hidden = false;
  $('push-enable').focus();                               // move focus into the dialog
  document.addEventListener('keydown', onPushKeydown);
}

function closePushModal() {
  $('push-modal').hidden = true;
  document.removeEventListener('keydown', onPushKeydown);
}

// Escape dismisses, same as "Not now".
function onPushKeydown(e) { if (e.key === 'Escape') dismissPushModal(); }

// "Not now" / backdrop / Escape: close and remember it so we never auto-nag again.
// Permission is untouched; the topbar 🔔 button remains available forever.
function dismissPushModal() {
  closePushModal();
  try { localStorage.setItem(PUSH_DISMISS_KEY, '1'); } catch { /* private mode — fine */ }
}

async function subscribePush() {
  // Register this exact worker instead of relying on navigator.serviceWorker.ready,
  // which can resolve to another registration when the dashboard is opened from
  // an unusual URL. Also recover cleanly after a VAPID key rotation.
  const reg = await navigator.serviceWorker.register('/admin/sw.js', { scope: '/admin/' });
  const desiredKey = urlBase64ToUint8Array(vapidKey);
  let sub = await reg.pushManager.getSubscription();
  if (sub && !subscriptionUsesKey(sub, desiredKey)) {
    await sub.unsubscribe();
    sub = null;
  }
  if (!sub) {
    sub = await reg.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: desiredKey,
    });
  }
  const { endpoint, keys } = sub.toJSON();
  if (!endpoint || !keys?.p256dh || !keys?.auth) {
    throw new Error('The browser returned an incomplete push subscription.');
  }
  const res = await authFetch('/api/admin/push/subscribe', {
    method: 'POST',
    body: JSON.stringify({ endpoint, keys }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.message || 'The server could not save this notification subscription.');
  pushEndpoint = endpoint;
  return endpoint;
}

function subscriptionUsesKey(subscription, desiredKey) {
  const stored = subscription.options?.applicationServerKey;
  if (!stored) return true; // older engines do not expose it; keep their live subscription
  const bytes = new Uint8Array(stored);
  return bytes.length === desiredKey.length && bytes.every((value, i) => value === desiredKey[i]);
}

async function sendPushTest() {
  const btn = $('push-btn');
  btn.disabled = true;
  try {
    const endpoint = pushEndpoint || await subscribePush();
    const res = await authFetch('/api/admin/push/test', {
      method: 'POST',
      body: JSON.stringify({ endpoint }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.message || 'The test notification was not delivered.');
    btn.textContent = '✓ Test sent';
    setTimeout(() => setPushButton('active'), 2500);
  } catch (err) {
    await discardBrowserPush();
    showPushFailure(err?.message || 'The test notification was not delivered.', true);
  } finally {
    btn.disabled = false;
  }
}

async function discardBrowserPush() {
  pushEndpoint = null;
  try {
    const reg = await navigator.serviceWorker.getRegistration('/admin/');
    const sub = await reg?.pushManager.getSubscription();
    if (sub) await sub.unsubscribe();
  } catch { /* the next retry still has a chance to replace it */ }
}

// Standard VAPID key decoder: base64url → the Uint8Array PushManager expects.
function urlBase64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(base64);
  return Uint8Array.from([...raw].map((c) => c.charCodeAt(0)));
}

/* ---------- scan-here QR poster ---------- */
// One file for the whole platform: published here, downloaded by every vendor
// terminal from its Settings tab and printed for the counter. Kept in a private
// Supabase Storage bucket (src/lib/qr-poster.js) — the browser never talks to
// storage directly, both ways go through /api/admin/qr-poster.

const POSTER_MAX_BYTES = 10 * 1024 * 1024;          // keep in sync with src/lib/qr-poster.js
const POSTER_TYPES = /\.(zip|pdf|png|jpe?g|webp)$/i; // …and with its TYPES table

function fmtBytes(n) {
  if (!Number.isFinite(n)) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1048576).toFixed(1)} MB`;
}

function posterError(msg) {
  const el = $('poster-error');
  el.textContent = msg || '';
  el.hidden = !msg;
}

async function loadPoster() {
  const res = await authFetch('/api/admin/qr-poster');
  if (res.status === 403) return denyAccess();
  if (!res.ok) {
    // Say so rather than leaving the card's default "Nothing published yet" up:
    // that would read as "terminals have no poster", which we don't know.
    posterError('Couldn’t check the published poster. Hit ↻ to try again.');
    return;
  }
  const d = await res.json().catch(() => ({}));
  poster = d.poster ?? null;
  renderPoster();
}

// Three states, one renderer: nothing published, something published, or a file
// chosen and waiting for Publish. The pending state deliberately hides Download
// and Remove — they'd act on the OLD file while the name on screen is the new one.
function renderPoster() {
  const show = (id, on) => { $(id).hidden = !on; };

  if (pendingPoster) {
    $('poster-name').textContent = pendingPoster.name;
    $('poster-meta').textContent = `${fmtBytes(pendingPoster.size)} · not published yet`;
    $('poster-state').textContent = poster ? 'Will replace the live file' : 'Ready to publish';
  } else if (poster) {
    $('poster-name').textContent = poster.name;
    $('poster-meta').textContent = [
      fmtBytes(poster.size),
      poster.updatedAt
        ? `published ${new Date(poster.updatedAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`
        : '',
    ].filter(Boolean).join(' · ');
    $('poster-state').textContent = 'Live on every terminal';
  } else {
    $('poster-name').textContent = 'Nothing published yet';
    $('poster-meta').textContent = 'Terminals see no download until you publish a file.';
    $('poster-state').textContent = '';
  }

  $('poster-pick').textContent = poster || pendingPoster ? 'Choose a different file' : 'Choose file';
  show('poster-upload', !!pendingPoster);
  show('poster-cancel', !!pendingPoster);
  show('poster-download', !!poster && !pendingPoster);
  show('poster-remove', !!poster && !pendingPoster);
}

function onPosterPick(e) {
  const file = e.target.files?.[0];
  e.target.value = '';                 // let the same file be re-picked later
  if (!file) return;
  posterError('');
  if (!POSTER_TYPES.test(file.name)) {
    posterError('Use a ZIP, PDF, PNG, JPG or WEBP file.');
    return;
  }
  if (file.size > POSTER_MAX_BYTES) {
    posterError(`That file is too large (${fmtBytes(file.size)}). The limit is 10 MB.`);
    return;
  }
  pendingPoster = file;
  renderPoster();
}

/** File → base64 data URL, which is how the JSON-only API takes binary. */
function fileToDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('read failed'));
    reader.readAsDataURL(file);
  });
}

async function publishPoster() {
  if (!pendingPoster) return;
  const btn = $('poster-upload');
  btn.disabled = true;
  btn.textContent = 'Publishing…';
  posterError('');
  try {
    const data = await fileToDataUrl(pendingPoster);
    const res = await authFetch('/api/admin/qr-poster', {
      method: 'PUT',
      body: JSON.stringify({ filename: pendingPoster.name, data }),
    });
    if (res.status === 403) return denyAccess();
    const d = await res.json().catch(() => ({}));
    if (!res.ok) {
      posterError(d.message || 'Couldn’t publish that file. Try again.');
      return;
    }
    poster = d.poster ?? null;
    pendingPoster = null;
    renderPoster();
  } catch {
    posterError('Couldn’t publish that file. Check the connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = 'Publish';
  }
}

// Same bytes a terminal gets, so the operator can check what they published.
// Streamed through the API (the bucket is private), so it needs the auth header
// — which rules out a plain link and makes this a fetch + object URL.
async function downloadPoster() {
  const btn = $('poster-download');
  btn.disabled = true;
  posterError('');
  try {
    const res = await authFetch('/api/admin/qr-poster/file');
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      posterError('Couldn’t download that file. Try again.');
      return;
    }
    saveBlob(await res.blob(), poster?.name || 'werewards-qr-poster');
  } catch {
    posterError('Couldn’t download that file. Check the connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

function saveBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  // Revoked late: Safari can still be reading the blob when the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

async function removePoster() {
  if (!confirm('Remove the QR poster? Terminals will have nothing to download until you publish another one.')) return;
  const btn = $('poster-remove');
  btn.disabled = true;
  posterError('');
  try {
    const res = await authFetch('/api/admin/qr-poster', { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      posterError('Couldn’t remove that file. Try again.');
      return;
    }
    poster = null;
    renderPoster();
  } catch {
    posterError('Couldn’t remove that file. Check the connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

/* ---------- students ---------- */

// The roster behind the Students tile: a drill-in screen, not a tab. Search and
// paging are BOTH server-side — the student an operator is hunting for is
// usually not on the loaded page, so filtering what happens to be in memory
// would answer "no such student" for someone who exists.
const STUDENT_PAGE = 100;
const STUDENT_SEARCH_DEBOUNCE = 250;

let students = [];
let studentsTotal = 0;
let studentQuery = '';
let studentSearchTimer = null;
// Every request carries a sequence number and a reply that isn't the newest is
// dropped. Without it, a slower earlier query can land last and leave the list
// showing results for a term the operator has already finished deleting.
let studentReqSeq = 0;

function openStudents() {
  setView('students');
  if (!students.length && !studentQuery) loadStudents({ reset: true });
  $('student-q').focus();
}

const studentDate = (iso) => (iso
  ? new Date(iso).toLocaleDateString([], { month: 'short', day: 'numeric', year: 'numeric' })
  : '');
const studentWhen = (iso) => (iso
  ? new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
  : '');

function onStudentSearch() {
  clearTimeout(studentSearchTimer);
  studentSearchTimer = setTimeout(() => {
    const next = $('student-q').value.trim();
    if (next === studentQuery) return;
    studentQuery = next;
    $('student-q-clear').hidden = !studentQuery;
    loadStudents({ reset: true });
  }, STUDENT_SEARCH_DEBOUNCE);
}

function clearStudentSearch() {
  $('student-q').value = '';
  $('student-q-clear').hidden = true;
  studentQuery = '';
  loadStudents({ reset: true });
  $('student-q').focus();
}

async function loadStudents({ reset = false } = {}) {
  const seq = ++studentReqSeq;
  const offset = reset ? 0 : students.length;
  $('students-error').hidden = true;
  $('students-more').disabled = true;
  try {
    const q = studentQuery ? `&q=${encodeURIComponent(studentQuery)}` : '';
    const res = await authFetch(`/api/admin/students?limit=${STUDENT_PAGE}&offset=${offset}${q}`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) throw new Error(`students ${res.status}`);
    const d = await res.json();
    if (seq !== studentReqSeq) return;              // a newer search already won
    students = reset ? (d.students ?? []) : students.concat(d.students ?? []);
    studentsTotal = d.total ?? students.length;
    renderStudents();
  } catch {
    if (seq !== studentReqSeq) return;
    $('students-error').textContent = 'Couldn’t load students. Check your connection and try again.';
    $('students-error').hidden = false;
  } finally {
    $('students-more').disabled = false;
  }
}

// Names and emails are whatever Google handed us, i.e. untrusted text, so every
// row is built with DOM APIs and textContent (same rule as renderApplications).
function renderStudents() {
  const wrap = $('student-list');
  wrap.innerHTML = '';
  $('students-count').textContent = studentQuery
    ? `${num(studentsTotal)} matching`
    : `${num(studentsTotal)} total`;

  if (!students.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = studentQuery ? 'No student matches that search.' : 'No students yet.';
    wrap.appendChild(p);
    $('students-more').hidden = true;
    return;
  }

  students.forEach((s) => {
    const row = document.createElement('button');
    row.type = 'button';
    row.className = 'student-row';

    const info = document.createElement('span');
    info.className = 'student-info';
    const name = document.createElement('span');
    name.className = 'student-name';
    name.textContent = s.name || s.email || 'Unnamed student';
    const meta = document.createElement('span');
    meta.className = 'student-meta';
    meta.textContent = s.email || 'No email on file';
    // Everything wordy lives in this column, which is the one allowed to shrink
    // and ellipsize. The right-hand column is a number and nothing else: giving
    // it a text line made the row unshrinkable and overflowed a 360px phone.
    // Community points are a separate pool, so they're named, not summed in.
    const facts = document.createElement('span');
    facts.className = 'student-meta';
    facts.textContent = [
      s.spots ? `${num(s.spots)} spot${s.spots === 1 ? '' : 's'}` : 'no balances',
      s.community ? `${num(s.community)} community` : null,
      `joined ${studentDate(s.createdAt)}`,
    ].filter(Boolean).join(' · ');
    info.append(name, meta, facts);

    const pts = document.createElement('span');
    pts.className = 'student-pts';
    pts.textContent = `${num(s.points)} pts`;

    row.append(info, pts);
    row.addEventListener('click', () => openStudentDetail(s));
    wrap.appendChild(row);
  });

  const left = studentsTotal - students.length;
  $('students-more').hidden = left <= 0;
  $('students-more').textContent = `Show more (${num(left)} left)`;
}

/* ----- one student's card ----- */

function closeStudentDetail() {
  $('student-modal').hidden = true;
}

async function openStudentDetail(s) {
  cancelStudentNotifSection();
  $('student-detail-title').textContent = s.name || s.email || 'Student';
  $('student-detail-sub').textContent = s.email && s.name ? s.email : '';
  $('student-detail-error').hidden = true;
  $('student-detail-body').innerHTML = '';
  $('student-modal').hidden = false;
  $('student-detail-close').focus();

  try {
    const res = await authFetch(`/api/admin/students/${encodeURIComponent(s.id)}`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) throw new Error(`student ${res.status}`);
    renderStudentDetail(await res.json());
    // Its own request, after the card has painted: the notification history is
    // the slow, optional half, and a missing migration-062 must not cost the
    // operator the rest of the card.
    loadStudentNotifSection(s.id);
  } catch {
    $('student-detail-error').textContent = 'Couldn’t load this student. Check your connection and try again.';
    $('student-detail-error').hidden = false;
  }
}

// Small builders, local to this dialog: everything below is untrusted text.
const sdEl = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};

function sdSection(title) {
  const box = sdEl('div', 'sd-section');
  box.appendChild(sdEl('p', 'sd-title', title));
  return box;
}

// label + value pair, the shape used for both the stat grid and the list rows
function sdRow(label, value, cls) {
  const row = sdEl('div', `sd-row${cls ? ` ${cls}` : ''}`);
  row.append(sdEl('span', 'sd-label', label), sdEl('span', 'sd-value', value));
  return row;
}

function renderStudentDetail(d) {
  const body = $('student-detail-body');
  body.innerHTML = '';
  const t = d.totals ?? {};

  $('student-detail-sub').textContent = [
    d.student?.email,
    d.student?.joinedAt ? `joined ${studentDate(d.student.joinedAt)}` : null,
  ].filter(Boolean).join(' · ');

  // headline numbers
  const stats = sdEl('div', 'sd-stats');
  [
    ['Points', num(t.points)],
    ['Community', num(t.community)],
    ['Visits', num(t.visits)],
    ['Spend', money(t.spend)],
    ['Awards', num(t.awards)],
    ['Redemptions', num(t.redemptions)],
  ].forEach(([label, value]) => {
    const cell = sdEl('div', 'sd-stat');
    cell.append(sdEl('span', 'sd-stat-num', value), sdEl('span', 'sd-stat-label', label));
    stats.appendChild(cell);
  });
  body.appendChild(stats);
  if (t.truncated) {
    body.appendChild(sdEl('p', 'muted', 'Lifetime totals cover this student’s most recent 500 transactions.'));
  }

  // per-spot points and visits
  const spots = sdSection('By spot');
  if (!(d.spots ?? []).length) {
    spots.appendChild(sdEl('p', 'muted', 'No points or visits anywhere yet.'));
  } else {
    d.spots.forEach((s) => {
      // A pooled location's points are the CHAIN's points, and the server prints
      // that same figure on every member row on purpose. Say so, or three rows
      // reading "420 pts" look like 1,260 points across three separate piles —
      // on the exact screen an operator opens when a customer is on the phone
      // asking where their points went.
      const parts = [`${num(s.points)} pts${s.shared ? ' shared' : ''}`];
      if (s.visits) parts.push(`${num(s.visits)} visit${s.visits === 1 ? '' : 's'}`);
      const row = sdRow(s.vendor + (s.vendorActive ? '' : ' (off)'), parts.join(' · '));
      if (!s.vendorActive) row.classList.add('is-off');
      if (s.shared) {
        row.classList.add('is-shared');
        // Which purse, so two different chains in one list stay distinguishable.
        row.title = s.poolLabel
          ? `Shared points: one balance across every ${s.poolLabel} spot`
          : 'Shared points: one balance across this owner’s spots';
      }
      spots.appendChild(row);
    });
  }
  body.appendChild(spots);

  // recent activity
  const recent = sdSection('Recent activity');
  if (!(d.recent ?? []).length) {
    recent.appendChild(sdEl('p', 'muted', 'Nothing yet.'));
  } else {
    d.recent.forEach((r) => {
      const what = r.type === 'earn'
        ? `Earned ${num(r.points)} at ${r.vendor ?? 'a spot'}${r.dollarAmount ? ` on ${money(r.dollarAmount)}` : ''}`
        : `Redeemed ${r.reward ? r.reward : `${num(-r.points)} pts`} at ${r.vendor ?? 'a spot'}`;
      recent.appendChild(sdRow(what, studentWhen(r.createdAt), 'sd-row-wrap'));
    });
  }
  body.appendChild(recent);

  // referral position, both directions
  const ref = sdSection('Referrals');
  const by = d.referral?.referredBy;
  ref.appendChild(sdRow('Referred by', by ? `${by.name || 'a student'} (${by.status})` : 'Nobody'));
  const made = d.referral?.made ?? [];
  ref.appendChild(sdRow('Friends referred', made.length ? String(made.length) : 'None'));
  made.slice(0, 10).forEach((m) => {
    ref.appendChild(sdRow(m.name || 'A student', `${m.status} · ${studentDate(m.at)}`, 'sd-row-sub'));
  });
  body.appendChild(ref);

  // account state
  const acct = sdSection('Account');
  const alerts = d.alerts ?? {};
  acct.appendChild(sdRow('Deal alerts',
    alerts.optIn === null ? 'Never set' : alerts.optIn ? 'On' : 'Off'));
  acct.appendChild(sdRow('Devices subscribed', num(alerts.subscriptions)));
  if (alerts.lastPushAt) acct.appendChild(sdRow('Last push', studentWhen(alerts.lastPushAt)));
  acct.appendChild(sdRow('Terms accepted',
    d.terms ? `${d.terms.version} · ${studentDate(d.terms.acceptedAt)}` : 'Not accepted'));
  acct.appendChild(sdRow('User id', d.student?.id ?? '', 'sd-row-id'));
  body.appendChild(acct);
}

/* ---------- error log ---------- */

function setErrorSource(src) {
  errorSource = src || '';
  document.querySelectorAll('.err-filter').forEach((b) =>
    b.classList.toggle('is-active', (b.dataset.src || '') === errorSource));
  loadErrors();   // a different source is a different log: start from its top
}

// One page of the log. 100 rows is what this dashboard has always loaded; what
// is new is that there is now a way to ask for the next 100 rather than being
// silently capped at whatever the newest page happened to hold.
const ERROR_PAGE = 100;
let errorReqSeq = 0;

async function loadErrors({ append = false } = {}) {
  const seq = ++errorReqSeq;
  const offset = append ? errors.length : 0;
  const src = errorSource ? `&source=${encodeURIComponent(errorSource)}` : '';
  try {
    const res = await authFetch(`/api/admin/errors?limit=${ERROR_PAGE}&offset=${offset}${src}`);
    if (res.status === 403) { denyAccess(); return false; }  // safety net; overview already gates
    if (!res.ok) throw new Error(`errors ${res.status}`);
    const d = await res.json();
    // Dropped if the operator switched source (or hit refresh) while this was in
    // flight — otherwise a page of "vendor" errors appends to the "server" list.
    if (seq !== errorReqSeq) return false;
    errors = append ? appendPage(errors, d.errors) : (d.errors ?? []);
    errorsTotal = d.total ?? errors.length;
    renderErrors();
    return true;
  } catch {
    if (seq !== errorReqSeq) return false;
    showListError('errors-error', 'Couldn’t load the error log. Check your connection and try again.');
    return false;
  }
}

/* What a failing request was FOR, in the operator's language. A row that reads
   "POST /api/vendor/redeem" tells you nothing unless you already know the
   codebase; "Terminal · redeeming a reward" is answerable from the dashboard.
   Matched against the path with ids normalised out, longest-specific first
   (/deals/read before /deals, /redeem-preview before /redeem). */
const ERROR_ACTIONS = [
  // student app → /api/me/*
  [/^\/api\/me\/balances/,           'Student app · loading points and rewards'],
  [/^\/api\/me\/consent/,            'Student app · checking terms acceptance'],
  [/^\/api\/me\/accept-terms/,       'Student · accepting the terms'],
  [/^\/api\/me\/decline/,            'Student · declining the terms (account wipe)'],
  [/^\/api\/me\/punch/,              'Student · counting a visit'],
  [/^\/api\/me\/receipt/,            'Student · scanning a receipt for points'],
  [/^\/api\/me\/earn-code/,          'Student · showing their code at the counter'],
  [/^\/api\/me\/redeem-code/,        'Student · starting a reward redemption'],
  [/^\/api\/me\/tier/,               'Student app · loading tier progress'],
  [/^\/api\/me\/community-transfer/, 'Student · moving community points to a spot'],
  [/^\/api\/me\/community/,          'Student app · loading community points'],
  [/^\/api\/me\/referral/,           'Student · invite code (loading or entering one)'],
  [/^\/api\/me\/history/,            'Student app · loading transaction history'],
  [/^\/api\/me\/deals\/(read|open)/, 'Student · opening a deal'],
  [/^\/api\/me\/deals/,              'Student app · loading deals'],
  [/^\/api\/me\/push/,               'Student · push notification subscription'],
  [/^\/api\/me\/notify/,             'Student · notification settings'],
  [/^\/api\/me\/export/,             'Student · exporting their data'],
  [/^\/api\/me\/delete/,             'Student · deleting their account'],
  // vendor terminal → /api/vendor/*
  [/^\/api\/vendor\/recover/,        'Vendor · password recovery (locked out)'],
  [/^\/api\/vendor\/config/,         'Terminal · signing in / loading its setup'],
  [/^\/api\/vendor\/punch-token/,    'Terminal · refreshing the rotating visit code'],
  [/^\/api\/vendor\/scan/,           'Terminal · scanning a customer code'],
  [/^\/api\/vendor\/award/,          'Terminal · awarding points for a purchase'],
  [/^\/api\/vendor\/redeem-preview/, 'Terminal · previewing a redemption'],
  [/^\/api\/vendor\/redeem/,         'Terminal · redeeming a reward'],
  [/^\/api\/vendor\/reverse/,        'Terminal · undoing a transaction'],
  [/^\/api\/vendor\/visit-impact/,   'Terminal · visits analytics'],
  [/^\/api\/vendor\/rewards/,        'Terminal · editing reward items'],
  [/^\/api\/vendor\/verify-pin/,     'Terminal · staff PIN check'],
  [/^\/api\/vendor\/recent/,         'Terminal · loading recent activity'],
  [/^\/api\/vendor\/analytics/,      'Terminal · loading the STATS tab'],
  [/^\/api\/vendor\/campaigns/,      'Terminal · deals (sending or loading)'],
  [/^\/api\/vendor\/settings/,       'Terminal · loading or saving settings'],
  [/^\/api\/vendor\/qr-poster/,      'Terminal · downloading the scan-here QR poster'],
  // operator dashboard → /api/admin/*
  [/^\/api\/admin\/overview/,        'Admin · loading platform stats'],
  [/^\/api\/admin\/vendors\/[^/]+\/rewards/, 'Admin · editing a vendor’s rewards'],
  [/^\/api\/admin\/vendors\/[^/]+\/reset-code/, 'Admin · minting a vendor password-reset code'],
  [/^\/api\/admin\/vendors\/[^/]+\/logo/, 'Admin · loading a vendor’s logo'],
  [/^\/api\/admin\/vendors/,         'Admin · adding, editing or removing a vendor'],
  [/^\/api\/admin\/applications/,    'Admin · vendor applications'],
  [/^\/api\/admin\/incentives/,      'Admin · signup / referral incentives'],
  [/^\/api\/admin\/referrals/,       'Admin · referral payouts'],
  [/^\/api\/admin\/grants/,          'Admin · granting community points'],
  [/^\/api\/admin\/qr-poster/,       'Admin · the scan-here QR poster file'],
  [/^\/api\/admin\/push/,            'Admin · alert notifications'],
  [/^\/api\/admin\/errors/,          'Admin · this error log'],
  // public / shared
  [/^\/api\/apply/,                  'Public /join page · a vendor applying'],
  [/^\/api\/punch/,                  'Phone-camera visit scan (sign-in handoff)'],
  [/^\/api\/vendor-logo/,            'Serving a vendor logo image'],
  [/^\/api\/public-config/,          'App boot · public config'],
  [/^\/api\/client-(error|event)/,   'A client reporting its own crash'],
  [/^\/api\/health/,                 'Uptime health check'],
  // client rows carry a PAGE url, not an API path
  [/^\/terminal/,                    'Vendor terminal app'],
  [/^\/admin/,                       'Operator dashboard'],
  [/^\/scan/,                        'Backup scan screen (older iPads)'],
  [/^\/join/,                        'Public vendor application page'],
  [/^\/legal/,                       'Terms / privacy document'],
  [/^\/(index\.html)?$/,             'Student app'],
];

// uuids and numeric ids collapse to placeholders so one label covers every row.
function normalizeErrPath(path) {
  return String(path || '').split('?')[0]
    .replace(/\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '/:id')
    .replace(/\/\d+(?=\/|$)/g, '/:n');
}

function describeAction(e) {
  const p = normalizeErrPath(e.path);
  if (!p) return null;
  const hit = ERROR_ACTIONS.find(([re]) => re.test(p));
  return hit ? hit[1] : null;
}

// Rough but useful: which browser on which device. The full UA string is still
// shown underneath, so a wrong guess costs nothing.
function describeDevice(ua) {
  if (!ua) return null;
  const browser =
    /Edg\//.test(ua) ? 'Edge'
    : /OPR\//.test(ua) ? 'Opera'
    : /CriOS\//.test(ua) ? 'Chrome (iOS)'
    : /FxiOS\//.test(ua) ? 'Firefox (iOS)'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Safari\//.test(ua) ? 'Safari'
    : null;
  const version = (/(?:Version|Edg|OPR|CriOS|FxiOS|Firefox|Chrome)\/(\d+)/.exec(ua) || [])[1];
  const os =
    /iPhone/.test(ua) ? 'iPhone'
    : /iPad/.test(ua) ? 'iPad'
    : /Android/.test(ua) ? 'Android'
    : /Macintosh/.test(ua) ? 'Mac'
    : /Windows/.test(ua) ? 'Windows'
    : /Linux/.test(ua) ? 'Linux'
    : null;
  const parts = [browser && version ? `${browser} ${version}` : browser, os].filter(Boolean);
  return parts.length ? parts.join(' · ') : null;
}

// "4 minutes ago" reads faster than a timestamp when you're scanning for what
// just broke; the exact time is right next to it.
function relTime(iso) {
  const ms = Date.now() - new Date(iso).getTime();
  if (!Number.isFinite(ms)) return '';
  const mins = Math.round(ms / 60000);
  if (mins < 1) return 'just now';
  if (mins < 60) return `${mins} min ago`;
  const hrs = Math.round(mins / 60);
  if (hrs < 24) return `${hrs} hr${hrs === 1 ? '' : 's'} ago`;
  const days = Math.round(hrs / 24);
  return `${days} day${days === 1 ? '' : 's'} ago`;
}

function describeActor(actor) {
  if (!actor) return 'Signed out (or before sign-in)';
  const role = actor.role === 'vendor' ? (actor.vendor ? `vendor · ${actor.vendor}` : 'vendor staff')
    : actor.role === 'admin' ? 'operator'
    : actor.role === 'student' ? 'student'
    : 'unknown account';
  const who = actor.email || actor.name || actor.id;
  return `${who} — ${role}`;
}

/** One <dt>/<dd> pair, skipped entirely when there's nothing to say. */
/**
 * Which spot an error belongs to: { name, ref, label }, any of which may be null.
 *
 * Shared by the row renderer and "Copy details" ON PURPOSE. A pasted report is
 * the version that ends up in a message to somebody, so the two must never drift
 * — the whole point of the Vendor line is that the paste carries it too.
 */
function vendorOfError(e) {
  const c = e?.context && typeof e.context === 'object' ? e.context : null;
  const name = c?.vendor || null;
  const ref = c?.vendorId || c?.vendorSlug || null;
  return { name, ref, label: [name, ref].filter(Boolean).join(' · ') || null };
}

function fact(label, value, cls) {
  if (!value) return '';
  return `<div class="err-fact${cls ? ` ${cls}` : ''}"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;
}

function renderErrors() {
  $('errors-error').hidden = true;
  errorTools.paint();
}

// Rows only — see paintVendorRows for why the chrome isn't here.
function paintErrorRows(items) {
  const wrap = $('error-list');
  // How often the same failure appears in what is on screen. One row saying
  // "×14" is the difference between a fluke and something actively broken.
  // Counted over the rows being shown, so the number keeps matching the card's
  // own wording ("×N marks a failure that appears more than once in this view")
  // when a filter is narrowing the view.
  const repeats = new Map();
  items.forEach((e) => {
    const k = `${e.source}|${e.message}`;
    repeats.set(k, (repeats.get(k) ?? 0) + 1);
  });

  wrap.innerHTML = '';
  items.forEach((e) => {
    const when = new Date(e.created_at);
    const shortWhen = when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const fullWhen = when.toLocaleString([], {
      weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', second: '2-digit',
    });
    const action = describeAction(e);
    const where = [e.method, e.path].filter(Boolean).join(' ');
    const count = repeats.get(`${e.source}|${e.message}`) ?? 1;
    const ctx = e.context && typeof e.context === 'object' ? { ...e.context } : null;
    // Some context fields graduate to their own labelled rows — they answer
    // "where in the app", "which page" and "which spot" better than a JSON blob.
    const screen = ctx?.screen || ctx?.tab || ctx?.view || null;
    const referer = ctx?.referer || null;
    // WHICH SPOT. The name is what a person recognises, so it's the half that
    // goes on the summary line; the id rides along in the detail because it is
    // the half you can paste into the Spots tab. Either may be missing on its
    // own: a deactivated vendor isn't in the catalogue the server names them
    // from, and a client crash reports a name with no id.
    const { name: vendorName, label: vendorLabel } = vendorOfError(e);
    if (ctx) {
      delete ctx.referer; delete ctx.actorEmail; delete ctx.actorId;
      delete ctx.vendor; delete ctx.vendorId; delete ctx.vendorSlug;
    }

    const row = document.createElement('details');
    row.className = 'err-row';
    row.innerHTML = `
      <summary>
        <span class="err-badge err-${escapeHtml(e.source)}">${escapeHtml(e.source)}</span>
        <span class="err-lines">
          <span class="err-msg">${escapeHtml(e.message)}</span>
          <span class="err-sub">${escapeHtml(action || where || 'unknown request')}${
            vendorName ? ` · ${escapeHtml(vendorName)}` : ''
          }${
            e.status ? ` · ${escapeHtml(String(e.status))}` : ''
          }${e.actor?.email ? ` · ${escapeHtml(e.actor.email)}` : ''}</span>
        </span>
        ${count > 1 ? `<span class="err-count" title="${count} of these in the log">×${count}</span>` : ''}
        <span class="err-when" title="${escapeHtml(fullWhen)}">${escapeHtml(shortWhen)}</span>
        <button class="err-del" type="button" title="Delete this error" aria-label="Delete this error">×</button>
      </summary>
      <div class="err-detail">
        <dl class="err-facts">
          ${fact('What broke', e.message, 'err-fact-wide')}
          ${fact('What it was for', action)}
          ${fact('Request', `${where || 'unknown'}${e.status ? ` → ${e.status}` : ''}`)}
          ${fact('Who', describeActor(e.actor))}
          ${fact('Vendor', vendorLabel)}
          ${fact('Where in the app', screen)}
          ${fact('Page', referer)}
          ${fact('When', `${fullWhen} · ${relTime(e.created_at)}`)}
          ${fact('Device', describeDevice(e.user_agent))}
          ${fact('Seen', count > 1 ? `${count} times in this view` : 'once in this view')}
        </dl>
        ${ctx && Object.keys(ctx).length
          ? `<div class="err-block"><h4>What the request carried</h4><pre>${escapeHtml(JSON.stringify(ctx, null, 2))}</pre></div>`
          : ''}
        ${e.stack ? `<div class="err-block"><h4>Stack</h4><pre>${escapeHtml(e.stack)}</pre></div>` : ''}
        ${e.user_agent ? `<div class="err-block"><h4>User agent</h4><pre>${escapeHtml(e.user_agent)}</pre></div>` : ''}
        <div class="err-actions">
          <button class="err-copy btn-ghost btn-compact" type="button">Copy details</button>
          <span class="err-id">${escapeHtml(e.id)}</span>
        </div>
      </div>`;
    row.querySelector('.err-del').addEventListener('click', (ev) => deleteError(e.id, row, ev));
    row.querySelector('.err-copy').addEventListener('click', (ev) => copyErrorDetail(e, ev));
    wrap.appendChild(row);
  });
}

// Everything about one error as plain text, for pasting into a bug report or a
// message to whoever owns the failing code.
async function copyErrorDetail(e, ev) {
  const btn = ev.currentTarget;
  const text = [
    `[${e.source}] ${e.message}`,
    `What it was for: ${describeAction(e) || 'unknown'}`,
    `Request: ${[e.method, e.path].filter(Boolean).join(' ') || 'unknown'}${e.status ? ` → ${e.status}` : ''}`,
    `Who: ${describeActor(e.actor)}`,
    vendorOfError(e).label ? `Vendor: ${vendorOfError(e).label}` : '',
    `When: ${new Date(e.created_at).toISOString()}`,
    `Device: ${describeDevice(e.user_agent) || 'unknown'} — ${e.user_agent || 'no user agent'}`,
    e.context ? `Context: ${JSON.stringify(e.context, null, 2)}` : '',
    e.stack ? `Stack:\n${e.stack}` : '',
    `Log id: ${e.id}`,
  ].filter(Boolean).join('\n');
  try {
    await navigator.clipboard.writeText(text);
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Press ⌘/Ctrl+C';
  }
  setTimeout(() => { btn.textContent = 'Copy details'; }, 2000);
}

// Permanently delete one error_logs row. The X lives inside <summary>, so we
// stop the click from toggling the row open/closed. On success we just drop the
// row from the DOM (and repaint the empty state if it was the last one).
async function deleteError(id, row, ev) {
  ev.preventDefault();
  ev.stopPropagation();
  const btn = ev.currentTarget;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/errors/${id}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (!res.ok) { btn.disabled = false; return; }
    // Drop it from the loaded page and the DOM. The row is removed rather than
    // the list repainted so that any other row the operator has expanded stays
    // open; the total comes down with it so "Show more (N left)" stays honest.
    errors = errors.filter((x) => x.id !== id);
    errorsTotal = Math.max(0, errorsTotal - 1);
    row.remove();
    refreshErrorCard();                                 // keep the top tile in sync
    if (errorTools.visible().length) errorTools.refresh();
    // Dismissing the last LOADED row while the log still has rows behind it
    // refills from the top, as this did before it was paged: otherwise the card
    // would read "No errors logged" directly above a live "Show more (N left)".
    // A filter hiding the rest is a different thing, and falls through to the
    // repaint so it can say so.
    else if (!errors.length && errorsTotal > 0) loadErrors();
    else renderErrors();
  } catch {
    btn.disabled = false;
  }
}

// Bulk-clear the log. Respects the active source filter: with a filter on, it
// clears just that source (what you're looking at); with "All" selected, it
// wipes the whole log. Confirmed first — unlike the single-row ×, this is bulk.
async function clearErrors() {
  const scope = errorSource ? `all “${errorSource}” errors` : 'ALL errors';
  if (!confirm(`Permanently delete ${scope} from the log? This can’t be undone.`)) return;

  const btn = $('clear-errors-btn');
  btn.disabled = true;
  try {
    const q = errorSource ? `?source=${encodeURIComponent(errorSource)}` : '';
    const res = await authFetch('/api/admin/errors' + q, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (res.ok) {
      await loadErrors();   // repaint the (now empty) list
      refreshErrorCard();   // keep the top tile in sync
    }
  } finally {
    btn.disabled = false;
  }
}

/* ---------- report this page's own errors ---------- */

// Which tab was open when the dashboard itself crashed — the same "what was it
// for" the rows above show for everyone else's errors. Never throws.
function crashContext(extra) {
  const ctx = { ...extra };
  try {
    ctx.view = VIEWS.find((v) => !$(`view-${v}`)?.hidden) ?? null;
    ctx.online = navigator.onLine;
  } catch { /* report what we have */ }
  return ctx;
}

// Module scope rather than a closure inside installErrorReporter(), because
// boot() files one of these by hand when it finds a script missing (see there).
//
// Plain fetch, not authFetch: this now runs before boot() has built `sb`, and
// authFetch dereferences it unconditionally. /api/client-error is
// unauthenticated anyway (the token is only ever used to attribute a report to
// a user), so an anonymous post is a slightly thinner row, not a lost one.
async function reportClientError(message, stack, context) {
  let auth = {};
  try {
    const { data } = (await sb?.auth?.getSession?.()) ?? {};
    if (data?.session) auth = { Authorization: `Bearer ${data.session.access_token}` };
  } catch { /* not signed in yet */ }
  fetch('/api/client-error', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...auth },
    body: JSON.stringify({ source: 'admin', message, stack, url: location.pathname, context: crashContext(context) }),
  }).catch(() => {});
}

// An error thrown inside a CROSS-ORIGIN script reaches this handler stripped to
// the bare string "Script error." with line 0, column 0 and no `error` object:
// browsers will not leak another origin's source, and there is no way to opt
// back in from this side. Every script this page loads is same-origin, so one of
// these is never our code — it is a content blocker, an extension, or an in-app
// browser's injected wrapper throwing in its own script. The report would carry
// no message, no file, no line and no stack, which in this very dashboard is a
// row that can only ever be read and closed again, so it is dropped rather than
// filed.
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
  window.addEventListener('unhandledrejection', (e) =>
    reportClientError(String(e.reason?.message || e.reason || 'unhandledrejection'), e.reason?.stack));
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

/* ===================== Trackable QR codes (migration-050) =====================
   The operator's half of the poster feature: make a code, print its QR onto a
   banner, read the traffic back. The award itself is decided server-side at
   signup — nothing here can pay anybody, which is why every control below is
   safe to fiddle with except the award amount on a banner already on a wall.

   ⚠ Sibling of the scan-here poster card above and unrelated to it. */

let qrCodes = [];
// Set on the first successful load. Same bargain as poolsLoaded: boot does not
// pay for a tab nobody has opened, but once opened, ↻ refreshes it like
// everything else on screen.
let qrLoaded = false;
// Open detail panels, keyed by code id, holding the fetched series or 'loading'.
// A Map rather than a flag on the node, for the same reason the pool settlement
// panel does it: every mutation repaints the whole list and would destroy it.
const qrOpen = new Map();

function qrError(msg) {
  const el = $('qr-error');
  el.textContent = msg || '';
  el.hidden = !msg;
}

function qrOkMsg(msg) {
  const el = $('qr-ok');
  el.textContent = msg || '';
  el.hidden = !msg;
}

/** The URL the printed QR encodes. Built from where the dashboard itself is
 *  served, so staging prints staging links and production prints production
 *  ones, with nothing to configure and nothing to get wrong. */
const qrUrl = (code) => `${location.origin}/r/${code}`;

async function loadQrCodes() {
  try {
    const res = await authFetch('/api/admin/tracked-qr');
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      qrError('Couldn’t load the QR codes. Hit ↻ to try again.');
      return;
    }
    const d = await res.json().catch(() => ({}));
    qrCodes = d.codes ?? [];
    qrLoaded = true;
    qrError('');
    renderQrCodes();
  } catch {
    qrError('Couldn’t load the QR codes. Check the connection and try again.');
  }
}

function renderQrCodes() {
  const list = $('qr-list');
  list.textContent = '';
  $('qr-count').textContent = qrCodes.length
    ? `${qrCodes.length} code${qrCodes.length === 1 ? '' : 's'}`
    : '';
  $('qr-export').hidden = !qrCodes.length;

  if (!qrCodes.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No codes yet. Make one below, print its QR onto a banner, and the scans show up here.';
    list.appendChild(empty);
    return;
  }
  for (const c of qrCodes) list.appendChild(buildQrRow(c));
}

/** A short, human date. Nulls read as a sentence rather than an empty cell. */
function qrWhen(iso) {
  if (!iso) return 'never';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return 'never';
  return `${d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })} `
    + d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
}

function qrStat(value, label) {
  const wrap = document.createElement('span');
  wrap.className = 'qr-stat';
  const n = document.createElement('b');
  n.textContent = String(value ?? 0);
  wrap.appendChild(n);
  wrap.appendChild(document.createTextNode(` ${label}`));
  return wrap;
}

function buildQrRow(c) {
  const row = document.createElement('div');
  row.className = 'qr-row';

  /* ---- line 1: name, the printed URL, and the pause switch ---- */
  const head = document.createElement('div');
  head.className = 'qr-head';

  const name = document.createElement('input');
  name.className = 'nv-input qr-name';
  name.type = 'text';
  name.maxLength = 80;
  name.value = c.name ?? '';
  name.setAttribute('aria-label', 'Name');
  head.appendChild(name);

  const link = document.createElement('span');
  link.className = 'qr-link';
  link.textContent = `/r/${c.code}`;
  link.title = qrUrl(c.code);
  head.appendChild(link);

  const sw = document.createElement('label');
  sw.className = 'qr-switch';
  const active = document.createElement('input');
  active.type = 'checkbox';
  active.checked = !!c.active;
  sw.appendChild(active);
  const swText = document.createElement('span');
  swText.textContent = c.active ? 'Paying' : 'Paused';
  sw.appendChild(swText);
  active.addEventListener('change', () => { swText.textContent = active.checked ? 'Paying' : 'Paused'; });
  head.appendChild(sw);
  row.appendChild(head);

  /* ---- line 2: what it has actually done ---- */
  const stats = document.createElement('div');
  stats.className = 'qr-stats';
  stats.appendChild(qrStat(c.scans, c.scans === 1 ? 'scan' : 'scans'));
  // "people" rather than "unique visitors": one phone scanning twice is one
  // person, and the operator reading this is asking how many people walked
  // past, not how many times a camera fired.
  stats.appendChild(qrStat(c.uniques, 'people'));
  stats.appendChild(qrStat(c.signups, c.signups === 1 ? 'signup' : 'signups'));
  stats.appendChild(qrStat(c.points_awarded, 'points paid'));
  const last = document.createElement('span');
  last.className = 'qr-stat qr-stat-muted';
  last.textContent = `last scan ${qrWhen(c.last_scan)}`;
  stats.appendChild(last);
  row.appendChild(stats);

  /* ---- line 3: the two editable knobs ---- */
  const edit = document.createElement('div');
  edit.className = 'qr-edit';

  const ptsWrap = document.createElement('label');
  ptsWrap.className = 'qr-field';
  const ptsLabel = document.createElement('span');
  ptsLabel.textContent = 'Award';
  ptsWrap.appendChild(ptsLabel);
  const points = document.createElement('input');
  points.className = 'nv-input qr-points';
  points.type = 'number';
  points.min = '0';
  points.max = '5000';
  points.step = '1';
  points.value = String(c.points ?? 0);
  ptsWrap.appendChild(points);
  edit.appendChild(ptsWrap);

  const noteWrap = document.createElement('label');
  noteWrap.className = 'qr-field qr-field-wide';
  const noteLabel = document.createElement('span');
  noteLabel.textContent = 'Note';
  noteWrap.appendChild(noteLabel);
  const note = document.createElement('input');
  note.className = 'nv-input qr-note';
  note.type = 'text';
  note.maxLength = 200;
  note.value = c.note ?? '';
  note.placeholder = 'where it is';
  noteWrap.appendChild(note);
  edit.appendChild(noteWrap);
  row.appendChild(edit);

  const rowError = document.createElement('span');
  rowError.className = 'qr-row-error';
  rowError.hidden = true;
  row.appendChild(rowError);

  const detail = document.createElement('div');
  detail.className = 'qr-detail';
  detail.hidden = !qrOpen.has(c.id);
  row.appendChild(detail);

  /* ---- line 4: the buttons ---- */
  const actions = document.createElement('div');
  actions.className = 'qr-actions';
  const button = (label, cls, fn) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls;
    b.textContent = label;
    b.addEventListener('click', () => fn(b));
    actions.appendChild(b);
    return b;
  };

  const fields = { name, points, note, active };
  button('Save', 'qr-btn', (b) => saveQr(c, fields, b, rowError));
  button('Copy link', 'qr-btn', (b) => copyQrLink(c, b));
  button('PNG', 'qr-btn', (b) => downloadQrPng(c, b, rowError));
  button('SVG', 'qr-btn', (b) => downloadQrSvg(c, b, rowError));
  button(qrOpen.has(c.id) ? 'Hide traffic' : 'Traffic', 'qr-btn', (b) => toggleQrDetail(c, detail, b, rowError));
  button('Delete', 'qr-btn qr-btn-danger', (b) => deleteQr(c, b, rowError));
  row.appendChild(actions);

  if (qrOpen.has(c.id)) paintQrDetail(detail, qrOpen.get(c.id), c);
  return row;
}

/** Row-local failures go beside the row, not at the top of the card: a repaint
 *  destroys anything pinned inside a row, so the two live in different places
 *  on purpose (same split the pool rows use). */
function qrRowError(el, msg) {
  el.textContent = msg || '';
  el.hidden = !msg;
}

async function saveQr(c, fields, btn, errEl) {
  const name = fields.name.value.trim();
  if (!name) return qrRowError(errEl, 'Give it a name you’ll recognise later.');
  const points = Number(fields.points.value);
  if (!Number.isInteger(points) || points < 0 || points > 5000) {
    return qrRowError(errEl, 'The award must be a whole number from 0 to 5000.');
  }

  // ⚠ THE ONE GENUINELY DANGEROUS EDIT IN THIS CARD. The banner is already
  // printed and screwed to a wall, and community_grants has no reversal path —
  // there is no undo for points this pays out. A raise is therefore confirmed;
  // a cut is not, because the failure mode of a cut is a support ticket rather
  // than money that cannot come back.
  if (points > (c.points ?? 0) && points >= 100) {
    const ok = confirm(
      `Raise “${name}” to ${points} community points per signup?\n\n`
      + 'The banner is already printed, and points paid out cannot be reversed.'
    );
    if (!ok) return;
  }

  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Saving…';
  qrRowError(errEl, '');
  qrOkMsg('');
  try {
    const res = await authFetch(`/api/admin/tracked-qr/${c.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ name, points, note: fields.note.value.trim(), active: fields.active.checked }),
    });
    if (res.status === 403) return denyAccess();
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return qrRowError(errEl, body.message || 'Couldn’t save that.');

    // Replace in place rather than reloading the list: a repaint of every row
    // would collapse any traffic panel the operator has open beside this one.
    const i = qrCodes.findIndex((x) => x.id === c.id);
    if (i >= 0 && body.code) qrCodes[i] = body.code;
    renderQrCodes();
    qrOkMsg(`Saved “${name}”.`);
  } catch {
    qrRowError(errEl, 'Couldn’t save that. Check the connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function createQr(e) {
  e.preventDefault();
  const btn = $('qr-new-submit');
  const errEl = $('qr-new-error');
  const name = $('qr-new-name').value.trim();
  const setErr = (m) => { errEl.textContent = m || ''; errEl.hidden = !m; };

  if (!name) return setErr('Give it a name you’ll recognise later, e.g. “HUB east entrance”.');
  const points = Number($('qr-new-points').value || 0);
  if (!Number.isInteger(points) || points < 0 || points > 5000) {
    return setErr('The award must be a whole number from 0 to 5000. 0 tracks traffic and pays nothing.');
  }

  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Creating…';
  setErr('');
  qrOkMsg('');
  try {
    const res = await authFetch('/api/admin/tracked-qr', {
      method: 'POST',
      body: JSON.stringify({ name, points, note: $('qr-new-note').value.trim() }),
    });
    if (res.status === 403) return denyAccess();
    const body = await res.json().catch(() => ({}));
    if (!res.ok) return setErr(body.message || 'Couldn’t create that code.');

    qrCodes.unshift(body.code);
    renderQrCodes();
    $('qr-new-name').value = '';
    $('qr-new-note').value = '';
    $('qr-new-points').value = '0';
    qrOkMsg(`Created “${body.code.name}”. Its QR is the PNG or SVG button on its row.`);
  } catch {
    setErr('Couldn’t create that code. Check the connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function deleteQr(c, btn, errEl) {
  // The server refuses a delete once a code has traffic; this only asks first so
  // the refusal isn't the operator's first hint that it might matter.
  const warn = c.scans > 0 || c.signups > 0
    ? `“${c.name}” has ${c.scans} scan${c.scans === 1 ? '' : 's'} and ${c.signups} signup${c.signups === 1 ? '' : 's'}.\n\n`
      + 'Deleting throws that history away, and any banner already on a wall stops working. Pausing keeps both. Delete anyway?'
    : `Delete “${c.name}”? It has never been scanned, so nothing is lost.`;
  if (!confirm(warn)) return;

  btn.disabled = true;
  qrRowError(errEl, '');
  qrOkMsg('');
  try {
    const force = c.scans > 0 || c.signups > 0 ? '?force=1' : '';
    const res = await authFetch(`/api/admin/tracked-qr/${c.id}${force}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return qrRowError(errEl, body.message || 'Couldn’t delete that code.');
    }
    qrOpen.delete(c.id);
    qrCodes = qrCodes.filter((x) => x.id !== c.id);
    renderQrCodes();
    qrOkMsg(`Deleted “${c.name}”.`);
  } catch {
    qrRowError(errEl, 'Couldn’t delete that code. Check the connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

async function copyQrLink(c, btn) {
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(qrUrl(c.code));
    btn.textContent = 'Copied';
  } catch {
    // Clipboard is permission-gated and fails on http:// origins. Falling back
    // to showing the URL beats a button that silently does nothing.
    btn.textContent = qrUrl(c.code);
  }
  setTimeout(() => { btn.textContent = label; }, 1600);
}

/* ---------- the traffic panel ---------- */

async function toggleQrDetail(c, panel, btn, errEl) {
  if (qrOpen.has(c.id)) {
    qrOpen.delete(c.id);
    panel.hidden = true;
    panel.textContent = '';
    btn.textContent = 'Traffic';
    return;
  }
  qrOpen.set(c.id, 'loading');
  panel.hidden = false;
  panel.textContent = 'Loading…';
  btn.textContent = 'Hide traffic';
  btn.disabled = true;
  qrRowError(errEl, '');
  try {
    const res = await authFetch(`/api/admin/tracked-qr/${c.id}/detail?days=30`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      qrOpen.delete(c.id);
      panel.hidden = true;
      btn.textContent = 'Traffic';
      return qrRowError(errEl, 'Couldn’t load the traffic for that code.');
    }
    const detail = await res.json();
    qrOpen.set(c.id, detail);
    paintQrDetail(panel, detail, c);
  } catch {
    qrOpen.delete(c.id);
    panel.hidden = true;
    btn.textContent = 'Traffic';
    qrRowError(errEl, 'Couldn’t load the traffic. Check the connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

/** One bar chart. Bars carry their number as a title, because 30 labels do not
 *  fit on a phone and an unlabelled bar is decoration.
 *
 *  `value` and `unit` default to the tracked-QR series (p.scans); the NFC card
 *  reads the same chart off p.taps, so the two never drift into two charts. */
function qrChart(series, labelOf, { value = (p) => p.scans ?? 0, unit = 'scan' } = {}) {
  // The TRUE peak, reported above the chart. Kept separate from the divisor
  // below: tracked_qr_detail fills every bucket (generate_series), so an
  // unscanned code arrives as 30 rows of zero rather than as an empty array,
  // and a divisor floor leaking into the label made that read "peak 1 in a
  // day" next to a chart correctly showing none.
  const peak = Math.max(0, ...series.map(value));
  const max = Math.max(1, peak);
  const chart = document.createElement('div');
  chart.className = 'qr-chart';
  for (const p of series) {
    const n = value(p);
    const col = document.createElement('div');
    col.className = 'qr-bar-col';
    col.title = `${labelOf(p)}: ${n} ${unit}${n === 1 ? '' : 's'}`;
    const bar = document.createElement('div');
    bar.className = 'qr-bar';
    // A floor of 2% so a day with one scan is visibly different from a day with
    // none — the difference between "nobody" and "somebody" is the whole point
    // of the chart and it must not round away to a flat line.
    bar.style.height = n ? `${Math.max(2, Math.round((n / max) * 100))}%` : '0';
    if (!n) bar.classList.add('qr-bar-empty');
    col.appendChild(bar);
    chart.appendChild(col);
  }
  return { chart, peak };
}

// Zero is a real answer and says so, rather than being dressed up as a peak.
const peakText = (n, unit, noun = 'scans') => (n ? `peak ${n} in a${unit === 'hour' ? 'n' : ''} ${unit}` : `no ${noun} yet`);

/** The title line over one chart: what it is, and the peak or its absence. */
function qrDetailHead(title, hint) {
  const h = document.createElement('div');
  h.className = 'qr-detail-head';
  const t = document.createElement('strong');
  t.textContent = title;
  h.appendChild(t);
  const s = document.createElement('span');
  s.textContent = hint;
  h.appendChild(s);
  return h;
}

function paintQrDetail(panel, detail, c) {
  panel.textContent = '';
  if (detail === 'loading') { panel.textContent = 'Loading…'; return; }

  const daily = detail.daily ?? [];
  const hourly = detail.hourly ?? [];

  const d = qrChart(daily, (p) => p.day);
  panel.appendChild(qrDetailHead('Last 30 days', peakText(d.peak, 'day')));
  panel.appendChild(d.chart);

  const h = qrChart(hourly, (p) => `${p.hour}:00`);
  panel.appendChild(qrDetailHead('Time of day', `local time · ${peakText(h.peak, 'hour')}`));
  panel.appendChild(h.chart);

  const foot = document.createElement('div');
  foot.className = 'qr-detail-foot';
  const first = document.createElement('span');
  first.textContent = `first scan ${qrWhen(c.first_scan)}`;
  foot.appendChild(first);
  const csv = document.createElement('button');
  csv.type = 'button';
  csv.className = 'qr-btn';
  csv.textContent = 'Export scans CSV';
  csv.addEventListener('click', () => exportQrScans(c, csv));
  foot.appendChild(csv);
  panel.appendChild(foot);
}

/* ---------- the printable QR ----------
   Drawn here, in this browser, from the vendored qrcode-generator build the
   student and terminal apps already use. Not a third-party QR service, and the
   distinction is not paranoia: pasting a URL that pays out community points
   into someone else's website is handing them a link they can then print.

   BYTE MODE, and deliberately not the denser Alphanumeric one. Uppercasing the
   whole URL would let it encode as Alphanumeric and buy roughly one QR version
   — bigger modules, easier to scan from across a room, which for a banner is
   worth real money. It is still not worth it: this artwork gets printed on
   vinyl, and every scanner app on every phone has to read a screaming-uppercase
   URL correctly for that trade to pay off. The 8-character code is what keeps
   the symbol small instead.

   4-module quiet zone on all sides, because a QR with the margin cropped off is
   the single most common reason a printed one doesn't scan, and whoever lays
   this into the banner artwork will crop to the edge of the image. */
const QR_QUIET = 4;

function makeQr(text) {
  const qr = qrcode(0, 'M');   // 0 = smallest version that fits; M = 15% recovery
  qr.addData(String(text), 'Byte');
  qr.make();
  return qr;
}

/**
 * The symbol as a <canvas>, about `target` pixels square.
 *
 * Separate from qrPngBlob below because the ambassadors tab shows a QR ON
 * SCREEN as well as saving one, and the two must be the SAME artwork: an
 * operator holds a phone up to this screen to test the code, and a QR that
 * scanned in the dialog but not in the downloaded file (or the reverse) would
 * be a bug nobody could reproduce.
 *
 * The size is rounded to a whole number of modules rather than set exactly, so
 * every module is the same integer number of pixels. A fractional scale is what
 * produces the faintly uneven QR that reads on one phone and not another.
 */
function drawQrCanvas(text, target = 1240) {
  const qr = makeQr(text);
  const count = qr.getModuleCount();
  const units = count + QR_QUIET * 2;
  const scale = Math.max(4, Math.round(target / units));
  const px = units * scale;

  const canvas = document.createElement('canvas');
  canvas.width = px;
  canvas.height = px;
  const ctx = canvas.getContext('2d');
  // Hard-coded black on white, never the dashboard theme: an inverted or
  // low-contrast QR is a known real-world scan failure, and this one is going
  // to a printer that has no idea what dark mode is.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, px, px);
  ctx.fillStyle = '#000000';
  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.isDark(r, c)) ctx.fillRect((c + QR_QUIET) * scale, (r + QR_QUIET) * scale, scale, scale);
    }
  }
  return canvas;
}

/** A PNG about 1240px square: enough to print at ~4 inches without a soft edge. */
function qrPngBlob(text) {
  const canvas = drawQrCanvas(text, 1240);
  return new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
}

/** The same symbol as vector, which is what a print shop actually wants. */
function qrSvgBlob(text) {
  const qr = makeQr(text);
  const count = qr.getModuleCount();
  const units = count + QR_QUIET * 2;
  let rects = '';
  for (let r = 0; r < count; r += 1) {
    for (let c = 0; c < count; c += 1) {
      if (qr.isDark(r, c)) rects += `<rect x="${c + QR_QUIET}" y="${r + QR_QUIET}" width="1" height="1"/>`;
    }
  }
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${units} ${units}" width="1240" height="1240" shape-rendering="crispEdges">
<rect width="${units}" height="${units}" fill="#ffffff"/>
<g fill="#000000">${rects}</g>
</svg>
`;
  return new Blob([svg], { type: 'image/svg+xml' });
}

// A filename the operator can find again in six months, from a name they typed.
const qrFileName = (c, ext) => {
  const slug = String(c.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
  return `werewards-qr-${slug || 'code'}-${c.code}.${ext}`;
};

async function downloadQrPng(c, btn, errEl) {
  btn.disabled = true;
  qrRowError(errEl, '');
  try {
    const blob = await qrPngBlob(qrUrl(c.code));
    if (!blob) return qrRowError(errEl, 'Couldn’t draw that QR. Try the SVG instead.');
    saveBlob(blob, qrFileName(c, 'png'));
  } catch {
    qrRowError(errEl, 'Couldn’t draw that QR.');
  } finally {
    btn.disabled = false;
  }
}

function downloadQrSvg(c, btn, errEl) {
  try {
    qrRowError(errEl, '');
    saveBlob(qrSvgBlob(qrUrl(c.code)), qrFileName(c, 'svg'));
  } catch {
    qrRowError(errEl, 'Couldn’t draw that QR.');
  }
}

/* ---------- CSV ----------
   Both exports come down as an authenticated fetch and then a blob, not as a
   plain link: every /api/admin call carries a bearer token, and an <a href> has
   nowhere to put one. Same shape as the poster download above. */

async function exportQrAll(btn) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Exporting…';
  qrError('');
  try {
    const res = await authFetch('/api/admin/tracked-qr/export');
    if (res.status === 403) return denyAccess();
    if (!res.ok) return qrError('Couldn’t export that. Try again.');
    saveBlob(await res.blob(), 'werewards-qr-codes.csv');
  } catch {
    qrError('Couldn’t export that. Check the connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

async function exportQrScans(c, btn) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Exporting…';
  try {
    const res = await authFetch(`/api/admin/tracked-qr/${c.id}/export`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) { btn.textContent = 'Export failed'; return; }
    saveBlob(await res.blob(), `werewards-qr-${c.code}-scans.csv`);
  } catch {
    btn.textContent = 'Export failed';
    return;
  } finally {
    btn.disabled = false;
    // A failure leaves its own word on the button, then puts the label back —
    // otherwise the row keeps saying "Export failed" long after the operator
    // has fixed whatever caused it.
    if (btn.textContent === 'Exporting…') btn.textContent = label;
    else setTimeout(() => { btn.textContent = label; }, 2400);
  }
}

/**
 * The QR poster tab, which now has three very different things on it.
 *
 * Reloads the codes AND the tag counts on EVERY open rather than only the
 * first, unlike the pools tab's one-shot flag. The operator comes to this tab
 * specifically to read scan and tap counts, so a cached count from whenever
 * the dashboard happened to boot is the one thing it must never show. Two view
 * queries, one each.
 */
function openPoster() {
  setView('poster');
  loadQrCodes();
  loadNfc();
}

/* ---------- NFC tags (migration-065) ----------
   The reading-back for the passive tags stuck to counters (src/routes/tap.js),
   and the one place the slug those tags carry can be changed.

   TWO THINGS HERE ARE NOT THE QR CARD'S, though the rows are shaped like it.

     THERE IS NOTHING TO MINT. A spot's tag address is /t/<its slug>, and the
     slug already exists for every vendor (it is the /spots/ page address), so
     a row per vendor appears whether or not a tag was ever written. A zero
     row is real information: that counter has no tag, or nobody taps it.

     THE SLUG IS HARDWARE. A tag is programmed once and stuck down, so the
     Edit dialog's address field carries a warning rather than a confirm:
     renaming strands every tag written with the old address until somebody
     goes and rewrites it, and the row offers a PERMANENT link (/t/<uuid>) for
     exactly that reason. validSlugClient mirrors the server's validSlug
     (src/routes/admin.js) so a bad address is refused before the round trip;
     the server re-checks regardless, and uniqueness is only known there
     (409 SLUG_TAKEN, shown in the note in the server's own words).

   The counts come from nfc_taps through GET /api/admin/nfc. client_events
   still carries the generic funnel log and is not read here. A database
   without the migration answers { unavailable: 'migration-065' } rather than
   failing, and this card says so in a banner instead of an error, because
   the fix is a paste and not a retry.

   Everything in this block is sliced and evaluated by
   test/admin-nfc-client.test.js, which anchors on the two landmark comments
   and holds the whole block, comments included, to the no-em-dash rule. */

let nfcRows = [];           // one per vendor, from GET /api/admin/nfc, active first then by name
let nfcUnmatched = [];      // refs that matched no spot, 'generic' (the bare /t tag) among them
let nfcUnavailable = null;  // 'migration-065' while the table is missing, else null
// Set on the first successful load. Same bargain as qrLoaded: boot does not
// pay for a card nobody has opened, but once opened, ↻ refreshes it.
let nfcLoaded = false;
// Open traffic panels, keyed by vendor id, holding the fetched series or
// 'loading'. A Map rather than a flag on the node, as qrOpen is: every repaint
// rebuilds the list and would destroy it.
const nfcOpen = new Map();

/** The server's rule for vendors.slug, mirrored (validSlug in src/routes/admin.js):
 *  one to sixty of [a-z0-9-], no hyphen at either end. */
const NFC_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,58}[a-z0-9])?$/;
const NFC_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// Words the server refuses as a slug: the app's own top-level paths, so an
// address can never read like a page of the app's own. Same list as the
// server, which is the one that counts.
const NFC_RESERVED_SLUGS = ['t', 'spots', 'admin', 'terminal', 'scan', 'join', 'legal', 'api', 'r'];

/**
 * A typed address, normalised, or why it will be refused. Lower-cased rather
 * than refused for case: slugs are stored lowercase and a phone keyboard
 * capitalises the first letter of anything.
 * @returns {{ ok: true, slug: string } | { ok: false, error: string }}
 */
function validSlugClient(raw) {
  const slug = String(raw ?? '').trim().toLowerCase();
  if (!slug) return { ok: false, error: 'Enter a web address.' };
  if (slug.length > 60) return { ok: false, error: 'Keep it to 60 characters.' };
  if (!NFC_SLUG_RE.test(slug)) {
    return { ok: false, error: 'Lowercase letters, numbers and hyphens only, and it cannot start or end with a hyphen.' };
  }
  // A uuid is the other thing /t/<ref> can carry, so a slug shaped like one
  // would be looked up as an id and never found.
  if (NFC_UUID_RE.test(slug)) return { ok: false, error: 'That looks like an id. Pick a readable address.' };
  if (NFC_RESERVED_SLUGS.includes(slug)) return { ok: false, error: `“${slug}” is reserved. Pick another.` };
  return { ok: true, slug };
}

/** vendors.slug from a business name: the server's slugify, copied, for the
 *  Add vendor form's placeholder only. The server builds the real one. */
function slugify(name) {
  const s = String(name).toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/, '');
  return s || 'vendor';
}

/** The URL a tag carries. Built from where the dashboard itself is served, as
 *  qrUrl is, so staging copies staging links and production copies production
 *  ones. No slug is the generic campus tag, bare /t. */
const nfcUrl = (slug) => (slug ? `${location.origin}/t/${slug}` : `${location.origin}/t`);
/** The same tag by the vendor's id, which no rename can change. */
const nfcPermanentUrl = (id) => `${location.origin}/t/${id}`;

function nfcError(msg) {
  const el = $('nfc-error');
  el.textContent = msg || '';
  el.hidden = !msg;
}

function nfcOkMsg(msg) {
  const el = $('nfc-ok');
  el.textContent = msg || '';
  el.hidden = !msg;
}

async function loadNfc() {
  try {
    const res = await authFetch('/api/admin/nfc');
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      nfcError('Couldn’t load the tag counts. Hit ↻ to try again.');
      return;
    }
    const d = await res.json().catch(() => ({}));
    nfcRows = d.vendors ?? [];
    nfcUnmatched = d.unmatched ?? [];
    nfcUnavailable = d.unavailable || null;
    nfcLoaded = true;
    nfcError('');
    nfcOkMsg('');
    renderNfc();
  } catch {
    nfcError('Couldn’t load the tag counts. Check the connection and try again.');
  }
}

function renderNfc() {
  const list = $('nfc-list');
  list.textContent = '';
  $('nfc-unavailable').hidden = !nfcUnavailable;
  $('nfc-export').hidden = Boolean(nfcUnavailable) || !nfcRows.length;
  $('nfc-count').textContent = nfcUnavailable ? '' : nfcCountText();
  if (nfcUnavailable) {
    // Nothing under the banner, not a list of zeros: a zero that means "no
    // table yet" must not read as "nobody taps".
    renderNfcUnmatched([]);
    return;
  }
  if (!nfcRows.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No spots yet. Every spot gets a tag address the moment it is added.';
    list.appendChild(empty);
  }
  for (const v of nfcRows) list.appendChild(buildNfcRow(v));
  list.appendChild(buildNfcGenericRow(nfcUnmatched.find((u) => u.ref === 'generic')));
  renderNfcUnmatched(nfcUnmatched.filter((u) => u.ref !== 'generic'));
}

/** "12 spots · 340 taps in 30 days": the unmatched taps count too, since a
 *  tap on a mistyped tag was still somebody at a counter. */
function nfcCountText() {
  const spots = nfcRows.length;
  if (!spots) return '';
  const taps30 = nfcRows.reduce((n, v) => n + (Number(v.taps30d) || 0), 0)
    + nfcUnmatched.reduce((n, u) => n + (Number(u.taps30d) || 0), 0);
  return `${num(spots)} spot${spots === 1 ? '' : 's'} · ${num(taps30)} tap${taps30 === 1 ? '' : 's'} in 30 days`;
}

/** One small button in a row's action strip, the shape buildQrRow uses. */
function nfcButton(actions, label, fn, title) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'qr-btn';
  b.textContent = label;
  if (title) b.title = title;
  b.addEventListener('click', () => fn(b));
  actions.appendChild(b);
  return b;
}

function buildNfcRow(v) {
  const row = document.createElement('div');
  row.className = 'qr-row nfc-row';
  // Faded, not hidden: a spot turned off still has its tag on the counter.
  if (v.active === false) row.classList.add('is-off');

  /* ---- line 1: the spot, its slug, and the address a tag carries ---- */
  const head = document.createElement('div');
  head.className = 'qr-head';
  const name = document.createElement('span');
  name.className = 'nfc-name';
  name.textContent = v.name ?? '';
  head.appendChild(name);
  if (v.active === false) {
    const off = document.createElement('span');
    off.className = 'amb-off-tag';
    off.textContent = 'Off';
    head.appendChild(off);
  }
  // The slug on its own is the /spots/ page name; the link beside it is what
  // goes on the tag. Two things, so two chips, even though one is inside the
  // other: the operator checking the web page and the one writing a tag are
  // reading for different strings.
  const slug = document.createElement('span');
  slug.className = 'nfc-slug';
  slug.textContent = v.slug || 'no web address yet';
  if (v.slug) slug.title = `${location.host}/spots/${v.slug}`;
  head.appendChild(slug);
  if (v.slug) {
    const link = document.createElement('span');
    link.className = 'qr-link';
    link.textContent = `/t/${v.slug}`;
    link.title = nfcUrl(v.slug);
    head.appendChild(link);
  }
  row.appendChild(head);

  /* ---- line 2: what the tag has actually done ---- */
  const stats = document.createElement('div');
  stats.className = 'qr-stats';
  stats.appendChild(qrStat(v.tapsToday, v.tapsToday === 1 ? 'tap today' : 'taps today'));
  stats.appendChild(qrStat(v.taps7d, 'in 7 days'));
  stats.appendChild(qrStat(v.taps30d, 'in 30 days'));
  stats.appendChild(qrStat(v.taps, 'all time'));
  // "people" rather than "unique visitors", as the banner rows say it: one
  // phone tapping twice is one person. Over 30 days, like the app share next
  // to it, because the cookie behind the count lives that long.
  stats.appendChild(qrStat(v.uniques30d, 'people in 30 days'));
  // Only once there is one: "0 of 0 from the app" on every row would bury the
  // one row where the app share is the interesting number.
  if ((Number(v.appTaps30d) || 0) > 0) {
    const app = document.createElement('span');
    app.className = 'qr-stat qr-stat-muted';
    app.textContent = `${num(v.appTaps30d)} of ${num(v.taps30d)} from the app`;
    stats.appendChild(app);
  }
  const last = document.createElement('span');
  last.className = 'qr-stat qr-stat-muted';
  last.textContent = `last tap ${qrWhen(v.lastTap)}`;
  stats.appendChild(last);
  row.appendChild(stats);

  const rowError = document.createElement('span');
  rowError.className = 'qr-row-error';
  rowError.hidden = true;
  row.appendChild(rowError);

  const detail = document.createElement('div');
  detail.className = 'qr-detail';
  detail.hidden = !nfcOpen.has(v.vendorId);
  row.appendChild(detail);

  /* ---- line 3: the buttons ---- */
  const actions = document.createElement('div');
  actions.className = 'qr-actions';
  if (v.slug) {
    nfcButton(actions, 'Copy link', (b) => copyNfcLink(nfcUrl(v.slug), b),
      'The address by web address. Changes when the web address does.');
  }
  nfcButton(actions, 'Copy permanent link', (b) => copyNfcLink(nfcPermanentUrl(v.vendorId), b),
    'The address by id. It survives a rename, so write this one on a tag that will stay down for years.');
  nfcButton(actions, nfcOpen.has(v.vendorId) ? 'Hide traffic' : 'Traffic', (b) => toggleNfcDetail(v, detail, b, rowError));
  nfcButton(actions, 'Edit slug', (b) => editNfcSlug(v, b, rowError));
  row.appendChild(actions);

  if (nfcOpen.has(v.vendorId)) paintNfcDetail(detail, nfcOpen.get(v.vendorId), v);
  return row;
}

/** The campus tag, bare /t with no spot on it. Always drawn, with zeros when
 *  nobody has tapped one: it is the only place the operator learns the
 *  address exists. `u` is its unmatched row, or undefined. */
function buildNfcGenericRow(u) {
  const row = document.createElement('div');
  row.className = 'qr-row nfc-row nfc-generic';

  const head = document.createElement('div');
  head.className = 'qr-head';
  const name = document.createElement('span');
  name.className = 'nfc-name';
  name.textContent = 'Generic tag (/t)';
  head.appendChild(name);
  const sub = document.createElement('span');
  sub.className = 'nfc-sub';
  sub.textContent = 'opens the app with no spot';
  head.appendChild(sub);
  const link = document.createElement('span');
  link.className = 'qr-link';
  link.textContent = '/t';
  link.title = nfcUrl('');
  head.appendChild(link);
  row.appendChild(head);

  const stats = document.createElement('div');
  stats.className = 'qr-stats';
  stats.appendChild(qrStat(u?.taps30d, 'in 30 days'));
  stats.appendChild(qrStat(u?.taps, 'all time'));
  const last = document.createElement('span');
  last.className = 'qr-stat qr-stat-muted';
  last.textContent = `last tap ${qrWhen(u?.lastTap)}`;
  stats.appendChild(last);
  row.appendChild(stats);

  const actions = document.createElement('div');
  actions.className = 'qr-actions';
  nfcButton(actions, 'Copy link', (b) => copyNfcLink(nfcUrl(''), b));
  row.appendChild(actions);
  return row;
}

/** Refs that matched nothing, each exactly as the tag carried it. textContent
 *  only, never markup: a ref is whatever somebody wrote on a tag, and nothing
 *  about it is trusted. */
function renderNfcUnmatched(list) {
  const rows = $('nfc-unmatched-list');
  rows.textContent = '';
  $('nfc-unmatched').hidden = !list.length;
  for (const u of list) {
    const row = document.createElement('div');
    row.className = 'nfc-unmatched-row';
    const ref = document.createElement('span');
    ref.className = 'qr-link nfc-unmatched-ref';
    ref.textContent = `/t/${u.ref}`;
    row.appendChild(ref);
    const n = document.createElement('span');
    n.className = 'qr-stat';
    n.textContent = `${num(u.taps)} tap${u.taps === 1 ? '' : 's'}, ${num(u.taps30d)} in 30 days, last ${qrWhen(u.lastTap)}`;
    row.appendChild(n);
    rows.appendChild(row);
  }
}

async function copyNfcLink(url, btn) {
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(url);
    btn.textContent = 'Copied';
  } catch {
    // Clipboard is permission-gated and fails on http:// origins. Showing the
    // URL beats a button that silently does nothing (copyQrLink does the same).
    btn.textContent = url;
  }
  setTimeout(() => { btn.textContent = label; }, 1600);
}

/* ---- the traffic panel, the QR card's with taps for scans ---- */

async function toggleNfcDetail(v, panel, btn, errEl) {
  if (nfcOpen.has(v.vendorId)) {
    nfcOpen.delete(v.vendorId);
    panel.hidden = true;
    panel.textContent = '';
    btn.textContent = 'Traffic';
    return;
  }
  nfcOpen.set(v.vendorId, 'loading');
  panel.hidden = false;
  panel.textContent = 'Loading…';
  btn.textContent = 'Hide traffic';
  btn.disabled = true;
  qrRowError(errEl, '');
  try {
    const res = await authFetch(`/api/admin/nfc/${v.vendorId}/detail?days=30`);
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      nfcOpen.delete(v.vendorId);
      panel.hidden = true;
      btn.textContent = 'Traffic';
      return qrRowError(errEl, 'Couldn’t load the traffic for that tag.');
    }
    const detail = await res.json();
    nfcOpen.set(v.vendorId, detail);
    paintNfcDetail(panel, detail, v);
  } catch {
    nfcOpen.delete(v.vendorId);
    panel.hidden = true;
    btn.textContent = 'Traffic';
    qrRowError(errEl, 'Couldn’t load the traffic. Check the connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

function paintNfcDetail(panel, detail, v) {
  panel.textContent = '';
  if (detail === 'loading') { panel.textContent = 'Loading…'; return; }
  // The detail route answers 200 with empty series while the migration is
  // missing, so the panel says why rather than drawing thirty empty days.
  if (detail.unavailable) { panel.textContent = 'Migration 065 not applied, so there is no tap history to draw yet.'; return; }

  const taps = { value: (p) => p.taps ?? 0, unit: 'tap' };
  const d = qrChart(detail.daily ?? [], (p) => p.day, taps);
  panel.appendChild(qrDetailHead('Last 30 days', peakText(d.peak, 'day', 'taps')));
  panel.appendChild(d.chart);

  const h = qrChart(detail.hourly ?? [], (p) => `${p.hour}:00`, taps);
  panel.appendChild(qrDetailHead('Time of day', `local time · ${peakText(h.peak, 'hour', 'taps')}`));
  panel.appendChild(h.chart);

  const foot = document.createElement('div');
  foot.className = 'qr-detail-foot';
  const first = document.createElement('span');
  first.textContent = `first tap ${qrWhen(v.firstTap)}`;
  foot.appendChild(first);
  panel.appendChild(foot);
}

/** Open the Edit dialog on the address field. The dialog edits a ROSTER row,
 *  the live object every save mutates, so it is opened from the roster rather
 *  than from this card's copy of the vendor, and the roster is fetched first
 *  when the operator got here before boot had finished loading it. */
async function editNfcSlug(v, btn, errEl) {
  qrRowError(errEl, '');
  let row = vendors.find((x) => x.id === v.vendorId);
  if (!row) {
    btn.disabled = true;
    try { await loadVendors(); } catch { /* reported below, as a row that is not there */ }
    btn.disabled = false;
    row = vendors.find((x) => x.id === v.vendorId);
  }
  if (!row) return qrRowError(errEl, 'Couldn’t find that spot in the roster. Hit ↻ and try again.');
  // The roster row's own info block, so a save repaints the name line there
  // too. A detached stand-in when the row is filtered out of view or the
  // roster has not painted yet; saveVendorSlug repaints the whole roster then.
  const info = document.querySelector(`#vendor-list .vendor-row[data-vendor-id="${row.id}"] .vendor-info`)
    || document.createElement('div');
  openVendorModal(row, info);
  $('vendor-edit-slug').focus();
}

/* Same shape as exportQrAll: an authenticated fetch and then a blob, because
   every /api/admin call carries a bearer token and an <a href> has nowhere to
   put one. */
async function exportNfcAll(btn) {
  btn.disabled = true;
  const label = btn.textContent;
  btn.textContent = 'Exporting…';
  nfcError('');
  try {
    const res = await authFetch('/api/admin/nfc/export');
    if (res.status === 403) return denyAccess();
    if (!res.ok) return nfcError('Couldn’t export that. Try again.');
    saveBlob(await res.blob(), 'werewards-nfc-taps.csv');
  } catch {
    nfcError('Couldn’t export that. Check the connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/* ---- the slug, from the Edit vendor dialog ---- */

/** The two addresses the typed slug becomes, live under the field, or why it
 *  will be refused. The host is the dashboard's own, so staging shows
 *  staging; on production it reads we-rewards.com/spots/<slug>. */
function syncVendorSlugHint() {
  const el = $('vendor-slug-urls');
  const raw = $('vendor-edit-slug').value;
  const check = validSlugClient(raw);
  if (check.ok) {
    el.textContent = `${location.host}/spots/${check.slug} · ${location.host}/t/${check.slug}`;
    el.classList.remove('is-err');
    return;
  }
  // An empty field is not yet a mistake; anything else is told what is wrong
  // while it is still being typed.
  const typed = Boolean(raw.trim());
  el.textContent = typed ? check.error : '';
  el.classList.toggle('is-err', typed);
}

/** Same shape as saveVendorName. The check runs here first so the operator is
 *  told why before a round trip; the server re-checks and is the only one that
 *  knows whether another spot already has the address (409 SLUG_TAKEN, shown
 *  in its own words). */
async function saveVendorSlug() {
  if (!editVendor) return;
  const btn = $('vendor-slug-save');
  const note = $('vendor-slug-note');
  const check = validSlugClient($('vendor-edit-slug').value);
  if (!check.ok) { setNote(note, check.error, 'err'); return; }

  btn.disabled = true;
  setNote(note, 'Saving…', null);
  try {
    const res = await authFetch(`/api/admin/vendors/${editVendor.v.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ slug: check.slug }),
    });
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { setNote(note, data.message || 'Couldn’t save.', 'err'); btn.disabled = false; return; }
    Object.assign(editVendor.v, data);                             // keep the in-memory roster in sync
    editVendor.infoEl.innerHTML = vendorInfoHtml(editVendor.v);    // roster meta shows the new address
    // Opened from the NFC card with the roster row out of view, the info block
    // above is a stand-in nobody can see: repaint the roster so it catches up.
    if (!editVendor.infoEl.isConnected) renderVendors();
    $('vendor-edit-slug').value = editVendor.v.slug ?? '';
    syncVendorSlugHint();
    nfcSlugChanged(editVendor.v);
    setNote(note, 'Saved. Rewrite any tag that carried the old address.', 'ok');
    btn.disabled = false;
  } catch {
    setNote(note, 'No connection.', 'err');
    btn.disabled = false;
  }
}

/** After a slug save: the NFC row for that spot shows the new address at once,
 *  and the card says what the operator now has to go and do. */
function nfcSlugChanged(v) {
  const r = nfcRows.find((x) => x.vendorId === v.id);
  if (!r) return;
  r.slug = v.slug;
  r.name = v.name;
  if (!nfcLoaded) return;
  renderNfc();
  nfcOkMsg(`Address saved for ${v.name}: /t/${v.slug}. Rewrite any tag that carried the old one.`);
}

/** The Add vendor form's address placeholder follows the name as it is typed:
 *  what the server will make of the name if the field stays blank. */
function syncNewVendorSlugPlaceholder() {
  const name = $('nv-name').value.trim();
  $('nv-slug').placeholder = name ? slugify(name) : '';
}

/* ---------- end NFC tags ---------- */

/* ===================== Ambassadors (migration-053) =====================
   People who recruit for the app. The operator adds one, gives them a code they
   chose, and hands them a QR; the row reads back how many people scanned it and
   how many of those signed up.

   ⚠ NOTHING ON THIS TAB PAYS ANYBODY. There is no award field, by design. See
   migration-053 before adding one — an input alone would be a lie, because the
   evaluator that would pay it does not exist.

   ⚠ Sibling of the trackable-QR card on the poster tab, and it shares that
   feature's /r/<code> rail, but three rules are different: the code is TYPED
   rather than minted, the email is unique, and the on/off switch stops the LINK
   rather than a payout (a banner is bolted to a wall; a person can be told they
   are finished). */

let ambassadors = [];
// Set on the first successful load. Same bargain as poolsLoaded and qrLoaded:
// boot does not pay for a tab nobody has opened, but once opened, the refresh
// button refreshes it like everything else on screen.
let ambLoaded = false;
// The row the editor dialog is currently working on, or null for "Add". This is
// what makes one dialog serve both jobs.
let ambEditing = null;
// The row the QR dialog is showing, so its Copy and Download buttons know what
// they are acting on without reading it back out of the DOM.
let ambShowing = null;

function ambError(msg) {
  const el = $('amb-error');
  el.textContent = msg || '';
  el.hidden = !msg;
}

function ambOkMsg(msg) {
  const el = $('amb-ok');
  el.textContent = msg || '';
  el.hidden = !msg;
}

/** The URL the QR encodes. Built from where the dashboard itself is served, so
 *  staging hands out staging links and production production ones, with nothing
 *  to configure and nothing to get wrong. Same rule as the banner codes. */
const ambUrl = (code) => `${location.origin}/r/${code}`;

async function loadAmbassadors() {
  try {
    const res = await authFetch('/api/admin/ambassadors');
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      ambError('Couldn’t load the ambassadors. Hit ↻ to try again.');
      return;
    }
    const d = await res.json().catch(() => ({}));
    ambassadors = d.ambassadors ?? [];
    ambLoaded = true;
    ambError('');
    renderAmbassadors();
  } catch {
    ambError('Couldn’t load the ambassadors. Check the connection and try again.');
  }
}

function renderAmbassadors() {
  const list = $('amb-list');
  list.textContent = '';
  $('amb-count').textContent = ambassadors.length
    ? `${ambassadors.length} ambassador${ambassadors.length === 1 ? '' : 's'}`
    : '';

  if (!ambassadors.length) {
    const empty = document.createElement('p');
    empty.className = 'muted';
    empty.textContent = 'No ambassadors yet. Add one and they get a code and a QR straight away.';
    list.appendChild(empty);
    return;
  }
  for (const a of ambassadors) list.appendChild(buildAmbRow(a));
}

/** Row-local failures go beside the row, not at the top of the card: a repaint
 *  destroys anything pinned inside a row, so the two live in different places
 *  on purpose (the same split the pool and QR rows use). */
function ambRowError(el, msg) {
  el.textContent = msg || '';
  el.hidden = !msg;
}

function buildAmbRow(a) {
  const row = document.createElement('div');
  row.className = 'amb-row';
  if (!a.active) row.classList.add('is-off');

  /* ---- line 1: who they are, small, on one line ---- */
  const who = document.createElement('div');
  who.className = 'amb-who';
  const name = document.createElement('span');
  name.className = 'amb-name';
  name.textContent = a.name ?? '';
  who.appendChild(name);
  // Phone is optional, so the separator before it has to be too — a trailing
  // "·" with nothing after it reads as missing data rather than as no data.
  for (const part of [a.email, a.phone].filter(Boolean)) {
    const sep = document.createElement('span');
    sep.className = 'amb-sep';
    sep.setAttribute('aria-hidden', 'true');
    sep.textContent = '·';
    who.appendChild(sep);
    const span = document.createElement('span');
    span.className = 'amb-contact';
    span.textContent = part;
    who.appendChild(span);
  }
  if (!a.active) {
    const off = document.createElement('span');
    off.className = 'amb-off-tag';
    off.textContent = 'Off';
    who.appendChild(off);
  }
  // ⚠ THE ONE ROW STATE THAT COSTS SOMEBODY MONEY. has_account goes false when
  // an ambassador deletes their student account: the code keeps working and
  // keeps recruiting, but there is nowhere to pay them and the evaluator can
  // only log it. Only worth saying when there is a rate to lose — a 0-rate
  // ambassador with no account has nothing going wrong.
  if (a.has_account === false && (a.points ?? 0) > 0) {
    const gone = document.createElement('span');
    gone.className = 'amb-noacct-tag';
    gone.textContent = 'No account';
    gone.title = 'They have no student account, so their points cannot be paid. Re-save this row once they have signed up again.';
    who.appendChild(gone);
  }
  row.appendChild(who);

  /* ---- line 2: the code, big, with its two buttons at the right end ---- */
  const codeLine = document.createElement('div');
  codeLine.className = 'amb-code-line';
  const code = document.createElement('span');
  code.className = 'amb-code';
  code.textContent = a.code ?? '';
  code.title = ambUrl(a.code);
  codeLine.appendChild(code);

  const codeActions = document.createElement('div');
  codeActions.className = 'amb-code-actions';
  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'amb-btn';
  copyBtn.textContent = 'Copy';
  copyBtn.title = 'Copy the code itself. The full link is in Show QR.';
  copyBtn.addEventListener('click', () => copyAmbCode(a, copyBtn));
  codeActions.appendChild(copyBtn);
  const qrBtn = document.createElement('button');
  qrBtn.type = 'button';
  qrBtn.className = 'amb-btn';
  qrBtn.textContent = 'Show QR';
  qrBtn.addEventListener('click', () => openAmbQrModal(a));
  codeActions.appendChild(qrBtn);
  codeLine.appendChild(codeActions);
  row.appendChild(codeLine);

  /* ---- line 3: what the code has actually done ---- */
  const stats = document.createElement('div');
  stats.className = 'amb-stats';
  stats.appendChild(qrStat(a.scans, a.scans === 1 ? 'scan' : 'scans'));
  // "people" rather than "unique visitors", for the same reason the banner rows
  // say it: one phone scanning twice is one person.
  stats.appendChild(qrStat(a.uniques, 'people'));
  stats.appendChild(qrStat(a.signups, a.signups === 1 ? 'signup' : 'signups'));
  // The rate and the running total are different questions ("what do they earn"
  // vs "what have they earned") and both belong here. points_awarded is summed
  // from what each recruit was worth AT THE TIME, so it will not equal
  // signups x rate once the rate has ever been edited — which is the point.
  stats.appendChild(qrStat(a.points_awarded, 'points earned'));
  const rate = document.createElement('span');
  rate.className = 'qr-stat qr-stat-muted';
  rate.textContent = (a.points ?? 0) > 0 ? `${a.points} per signup` : 'pays nothing';
  stats.appendChild(rate);
  const last = document.createElement('span');
  last.className = 'qr-stat qr-stat-muted';
  last.textContent = `last scan ${qrWhen(a.last_scan)}`;
  stats.appendChild(last);
  row.appendChild(stats);

  const rowError = document.createElement('p');
  rowError.className = 'amb-row-error';
  rowError.hidden = true;
  row.appendChild(rowError);

  /* ---- line 4: the buttons ---- */
  const actions = document.createElement('div');
  actions.className = 'amb-actions';

  // The on/off switch saves ON CHANGE rather than waiting for a Save button,
  // because it is the only control here with nothing to type: an operator who
  // flips it and walks away has said what they meant.
  const sw = document.createElement('label');
  sw.className = 'qr-switch';
  const active = document.createElement('input');
  active.type = 'checkbox';
  active.checked = !!a.active;
  sw.appendChild(active);
  const swText = document.createElement('span');
  swText.textContent = a.active ? 'On' : 'Off';
  sw.appendChild(swText);
  active.addEventListener('change', () => toggleAmbassador(a, active, swText, rowError));
  actions.appendChild(sw);

  const edit = document.createElement('button');
  edit.type = 'button';
  edit.className = 'amb-btn';
  edit.textContent = 'Edit';
  edit.addEventListener('click', () => openAmbModal(a));
  actions.appendChild(edit);

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'amb-btn amb-btn-danger';
  del.textContent = 'Delete';
  del.addEventListener('click', () => deleteAmbassador(a, del, rowError));
  actions.appendChild(del);

  row.appendChild(actions);
  return row;
}

/* ---------- the editor dialog ----------
   One dialog, two jobs. `ambEditing` is the whole difference: null means Add.
   Keeping them in one place is deliberate — the validation, the field-level
   error slots and the uniqueness messages are identical, and two dialogs would
   drift the moment one of those changed. */

/** Clear every red message in the dialog: the four per-field ones and the
 *  catch-all. Called before each submit so a fixed error actually disappears. */
function clearAmbErrors() {
  document.querySelectorAll('.amb-field-error').forEach((el) => {
    el.textContent = '';
    el.hidden = true;
  });
  $('amb-form-error').textContent = '';
  $('amb-form-error').hidden = true;
  ['amb-name', 'amb-email', 'amb-phone', 'amb-code', 'amb-points'].forEach((id) => {
    $(id).classList.remove('is-bad');
    $(id).removeAttribute('aria-invalid');
  });
}

/**
 * Put one red message under the input it is about, and move focus there.
 *
 * `field` comes from the server for a uniqueness refusal and from the local
 * checks otherwise, so both halves land in the same place. Anything with no
 * field to blame — or a field name this dialog does not have an input for —
 * falls through to the dialog-level line, which is the case that would
 * otherwise be silent.
 */
function ambFieldError(field, msg) {
  const el = document.querySelector(`.amb-field-error[data-for="${field}"]`);
  const input = el ? $(`amb-${field}`) : null;
  if (!el || !input) {
    $('amb-form-error').textContent = msg;
    $('amb-form-error').hidden = false;
    return;
  }
  el.textContent = msg;
  el.hidden = false;
  input.classList.add('is-bad');
  input.setAttribute('aria-invalid', 'true');
  input.focus();
}

// Uppercase as it is typed, in the hint, so the operator sees the code that
// will actually be stored rather than what their keyboard produced.
function syncAmbCodePreview() {
  const code = $('amb-code').value.trim().toUpperCase();
  $('amb-code-preview').textContent = code ? `/r/${code}` : '/r/CODE';
}

function openAmbModal(a) {
  ambEditing = a ?? null;
  clearAmbErrors();
  ambOkMsg('');

  $('amb-modal-title').textContent = a ? 'Edit ambassador' : 'Add ambassador';
  $('amb-submit').textContent = a ? 'Save changes' : 'Create ambassador';
  $('amb-submit').disabled = false;
  $('amb-name').value = a?.name ?? '';
  $('amb-email').value = a?.email ?? '';
  $('amb-phone').value = a?.phone ?? '';
  $('amb-code').value = a?.code ?? '';
  // String(), not a truthiness shortcut: a rate of 0 is falsy, and an `a.points
  // || ''` here would render an empty box for the very setting the field exists
  // to make visible. Showing the 0 is what makes "pays nothing" a choice the
  // operator can see rather than one they have to infer from a blank.
  $('amb-points').value = String(a?.points ?? 0);
  syncAmbCodePreview();

  $('amb-modal').hidden = false;
  $('amb-name').focus();
}

function closeAmbModal() {
  $('amb-modal').hidden = true;
  ambEditing = null;
  // reset() also wipes a real person's email and phone number out of the DOM,
  // which is why this runs on sign-out too.
  $('amb-form').reset();
  clearAmbErrors();
  // reset() restores the markup's value="0", but being explicit costs nothing
  // and survives somebody editing that attribute out.
  $('amb-points').value = '0';
  syncAmbCodePreview();
}

/* The client half of the rules in src/lib/ambassadors.js. Duplicated on purpose
   and NOT authoritative: the server validates everything again and its answer
   wins. This exists so a typo is caught without a round trip, and so the
   message lands under the right box either way. */
const AMB_CODE_RE = /^[A-Z0-9]{3,10}$/;
const AMB_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const AMB_PHONE_RE = /^[\d\s()+.-]{7,20}$/;

async function submitAmbassador(e) {
  e.preventDefault();
  clearAmbErrors();

  const name = $('amb-name').value.trim();
  const email = $('amb-email').value.trim().toLowerCase();
  const phone = $('amb-phone').value.trim();
  // Uppercased here as well as in CSS: the CSS is only paint, and what gets
  // sent has to be what was shown.
  const code = $('amb-code').value.trim().toUpperCase();

  if (!name) return ambFieldError('name', 'Enter their name.');
  if (!AMB_EMAIL_RE.test(email)) return ambFieldError('email', 'Enter a valid email address.');
  if (phone && !AMB_PHONE_RE.test(phone)) {
    return ambFieldError('phone', 'That doesn’t look like a phone number. Digits, spaces and ( ) + - . only.');
  }
  if (!AMB_CODE_RE.test(code)) {
    return ambFieldError('code', code && /[^A-Z0-9]/.test(code)
      ? 'Letters and numbers only, no spaces or symbols.'
      : 'The code must be 3 to 10 letters or numbers.');
  }
  /* ⚠ A type="number" BOX NEVER HANDS BACK THE TEXT SOMEONE TYPED. Its value
     is either a parseable number or the empty string, so `Number(value)` turns
     every unusable entry into 0 — and a plain range check then passes it,
     silently paying an ambassador nothing instead of saying no. On the field
     that decides what somebody earns, quietly meaning something else is the
     worst outcome available, so both unusable shapes are refused:

       plain letters ("lots") are rejected by the input outright. The box ends
       up EMPTY and badInput stays FALSE, so the empty check is what catches it.

       a half-typed number ("1e-") is accepted as text and cannot be parsed.
       The box also reads empty, and badInput is TRUE.

     Empty is therefore refused rather than read as 0, which is safe because the
     dialog always opens with a 0 already in it: an empty box means the operator
     cleared it or typed something the browser threw away, and neither is a
     request to pay nothing. badInput is checked first only so that case gets
     the more specific sentence. */
  const pointsBox = $('amb-points');
  if (pointsBox.validity?.badInput) {
    return ambFieldError('points', 'That isn’t a number. Enter a whole number from 0 to 5000.');
  }
  if (pointsBox.value.trim() === '') {
    return ambFieldError('points', 'Enter a payout, or 0 to pay nothing.');
  }
  const points = Number(pointsBox.value);
  if (!Number.isInteger(points) || points < 0 || points > 5000) {
    return ambFieldError('points', 'The payout must be a whole number from 0 to 5000. 0 pays nothing.');
  }

  // ⚠ THE ONE EDIT THAT BREAKS SOMETHING ALREADY IN THE WORLD. Every QR handed
  // out carries the old code, and there is no redirect from it — changing this
  // makes those dead. Confirmed rather than refused, because a code typed wrong
  // an hour ago is exactly the case this screen has to allow.
  if (ambEditing && code !== ambEditing.code) {
    const ok = confirm(
      `Change ${ambEditing.name}’s code from ${ambEditing.code} to ${code}?\n\n`
      + 'Every QR and link already using the old code stops working. Their scan and signup history is kept.'
    );
    if (!ok) return;
  }

  // ⚠ THE ONE EDIT THAT SPENDS MONEY. community_grants has no reversal path —
  // reverse_transaction only unwinds `transactions` rows — so points paid out
  // at a raised rate cannot come back. A RAISE is therefore confirmed; a cut is
  // not, because the worst case of a cut is a conversation rather than points
  // that cannot be recovered. Same split, and the same 100-point floor, as the
  // trackable-QR award above.
  if (ambEditing && points > (ambEditing.points ?? 0) && points >= 100) {
    const ok = confirm(
      `Pay ${ambEditing.name} ${points} community points for every signup?\n\n`
      + 'Points paid out cannot be reversed, and there is no cap on how many signups they can bring in.'
    );
    if (!ok) return;
  }

  const btn = $('amb-submit');
  const label = btn.textContent;
  btn.disabled = true;
  btn.textContent = ambEditing ? 'Saving…' : 'Creating…';
  try {
    const res = ambEditing
      ? await authFetch(`/api/admin/ambassadors/${ambEditing.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ name, email, phone, code, points }),
      })
      : await authFetch('/api/admin/ambassadors', {
        method: 'POST',
        body: JSON.stringify({ name, email, phone, code, points }),
      });
    if (res.status === 403) return denyAccess();
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      // `field` is what turns "that code is taken" into red text under the code
      // box rather than a line at the top the operator has to map back onto an
      // input themselves. Everything without one falls through to the dialog.
      return ambFieldError(body.field ?? 'form', body.message || 'Couldn’t save that.');
    }

    const saved = body.ambassador;
    if (ambEditing) {
      const i = ambassadors.findIndex((x) => x.id === ambEditing.id);
      if (i >= 0 && saved) ambassadors[i] = saved;
      ambOkMsg(`Saved ${saved?.name ?? name}.`);
    } else {
      if (saved) ambassadors.unshift(saved);
      ambOkMsg(`Added ${saved?.name ?? name}. Their QR is the Show QR button on their row.`);
    }
    renderAmbassadors();
    closeAmbModal();
  } catch {
    ambFieldError('form', 'Couldn’t save that. Check the connection and try again.');
  } finally {
    btn.disabled = false;
    btn.textContent = label;
  }
}

/* ---------- the row's own controls ---------- */

/**
 * Flip someone on or off.
 *
 * ⚠ OFF STOPS THEIR LINK, unlike a paused banner, which keeps resolving and
 * only stops paying. That difference is why the switch is put BACK if the save
 * fails: a row showing "Off" over an ambassador whose link is still live is
 * worse than a click that visibly did nothing.
 */
async function toggleAmbassador(a, input, labelEl, errEl) {
  const next = input.checked;
  input.disabled = true;
  labelEl.textContent = next ? 'On' : 'Off';
  ambRowError(errEl, '');
  ambOkMsg('');
  try {
    const res = await authFetch(`/api/admin/ambassadors/${a.id}`, {
      method: 'PATCH',
      body: JSON.stringify({ active: next }),
    });
    if (res.status === 403) return denyAccess();
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      input.checked = !next;
      labelEl.textContent = !next ? 'On' : 'Off';
      return ambRowError(errEl, body.message || 'Couldn’t change that.');
    }
    const i = ambassadors.findIndex((x) => x.id === a.id);
    if (i >= 0 && body.ambassador) ambassadors[i] = body.ambassador;
    renderAmbassadors();
    ambOkMsg(next ? `${a.name}’s link is on.` : `${a.name}’s link is off. Their history is kept.`);
  } catch {
    input.checked = !next;
    labelEl.textContent = !next ? 'On' : 'Off';
    ambRowError(errEl, 'Couldn’t change that. Check the connection and try again.');
  } finally {
    input.disabled = false;
  }
}

async function deleteAmbassador(a, btn, errEl) {
  // The server refuses a delete once a code has traffic; this only asks first so
  // the refusal isn't the operator's first hint that it might matter.
  const warn = a.scans > 0 || a.signups > 0
    ? `${a.name}’s code has ${a.scans} scan${a.scans === 1 ? '' : 's'} and ${a.signups} signup${a.signups === 1 ? '' : 's'}.\n\n`
      + 'Deleting throws that history away and stops every QR they have handed out. Turning them off does the same to the link and keeps the record. Delete anyway?'
    : `Delete ${a.name}? Their code has never been scanned, so nothing is lost.`;
  if (!confirm(warn)) return;

  btn.disabled = true;
  ambRowError(errEl, '');
  ambOkMsg('');
  try {
    const force = a.scans > 0 || a.signups > 0 ? '?force=1' : '';
    const res = await authFetch(`/api/admin/ambassadors/${a.id}${force}`, { method: 'DELETE' });
    if (res.status === 403) return denyAccess();
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      return ambRowError(errEl, body.message || 'Couldn’t delete that.');
    }
    ambassadors = ambassadors.filter((x) => x.id !== a.id);
    renderAmbassadors();
    ambOkMsg(`Deleted ${a.name}.`);
  } catch {
    ambRowError(errEl, 'Couldn’t delete that. Check the connection and try again.');
  } finally {
    btn.disabled = false;
  }
}

/** Copies the CODE, not the link — the link is behind Show QR, which is also
 *  where somebody would be if they wanted to send it. */
async function copyAmbCode(a, btn) {
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(a.code);
    btn.textContent = 'Copied';
  } catch {
    // Clipboard is permission-gated and fails outright on http:// origins.
    // Showing the code beats a button that silently does nothing.
    btn.textContent = a.code;
  }
  setTimeout(() => { btn.textContent = label; }, 1600);
}

/* ---------- the QR dialog ---------- */

function openAmbQrModal(a) {
  ambShowing = a;
  const url = ambUrl(a.code);

  $('amb-qr-title').textContent = a.name ?? 'Ambassador QR';
  // Phone is optional; the separator goes with it rather than being left
  // dangling. Same rule as the row above.
  $('amb-qr-contact').textContent = [a.email, a.phone].filter(Boolean).join(' · ');
  $('amb-qr-code').textContent = a.code ?? '';
  $('amb-qr-link').textContent = url;
  $('amb-qr-error').hidden = true;

  const holder = $('amb-qr-holder');
  holder.textContent = '';
  try {
    // Drawn at print resolution and scaled down by CSS, so it is sharp on a
    // retina screen AND is the same artwork Download PNG saves.
    const canvas = drawQrCanvas(url, 1240);
    canvas.className = 'amb-qr-canvas';
    canvas.setAttribute('role', 'img');
    canvas.setAttribute('aria-label', `QR code for ${a.name}, ${url}`);
    holder.appendChild(canvas);
  } catch {
    $('amb-qr-error').textContent = 'Couldn’t draw that QR. The link below still works.';
    $('amb-qr-error').hidden = false;
  }

  $('amb-qr-modal').hidden = false;
  $('amb-qr-close').focus();
}

function closeAmbQrModal() {
  $('amb-qr-modal').hidden = true;
  ambShowing = null;
  // Drop the canvas rather than leaving it parked in the DOM: at 1240px square
  // it is several megabytes of pixel data, and there is no reason to hold one
  // per ambassador the operator has looked at.
  $('amb-qr-holder').textContent = '';
}

async function copyAmbLink(btn) {
  if (!ambShowing) return;
  const label = btn.textContent;
  try {
    await navigator.clipboard.writeText(ambUrl(ambShowing.code));
    btn.textContent = 'Copied';
  } catch {
    btn.textContent = 'Copy failed';
  }
  setTimeout(() => { btn.textContent = label; }, 1600);
}

async function downloadAmbQrPng(btn) {
  if (!ambShowing) return;
  const a = ambShowing;
  btn.disabled = true;
  $('amb-qr-error').hidden = true;
  try {
    const blob = await qrPngBlob(ambUrl(a.code));
    if (!blob) throw new Error('no blob');
    const slug = String(a.name ?? '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    saveBlob(blob, `werewards-ambassador-${slug || 'code'}-${a.code}.png`);
  } catch {
    $('amb-qr-error').textContent = 'Couldn’t save that QR. The link below still works.';
    $('amb-qr-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
}

/**
 * The Ambassadors tab.
 *
 * Reloads on EVERY open rather than only the first, the same as the poster tab
 * and unlike the pools one. The operator comes here to read scan counts, so a
 * cached count from whenever the dashboard happened to boot is the one thing it
 * must never show. It is a single view query.
 */
function openAmbassadors() {
  setView('ambassadors');
  loadAmbassadors();
}

/* ---------- notifications (migration-062) ----------

   The operator's window onto everything the platform pushes or emails: a log of
   what went out (or was tried, or was refused before it was tried) and a view of
   what is still waiting. It exists because none of the senders say anything
   when they fail quietly, and "are the notifications even populating?" had no
   answer short of reading the database by hand.

   Three rules shape everything below.

     1. READ-ONLY. Nothing here sends, retries, cancels or reorders. The queue is
        a picture of the workers' own state, and the reminder Preview runs the
        composer without claiming anything (the server guarantees that; this
        side only ever POSTs to the preview route).

     2. EVERY PANEL DEGRADES ON ITS OWN. The log needs migration-062, the
        broadcast queue 061, reminders 060, and prod routinely runs a few pastes
        behind the code. The API answers 200 with `unavailable: 'migration-0NN'`
        for a missing table instead of a 500, and each panel turns that into a
        banner naming the migration, so one missing paste never blanks the tab.

     3. UNTRUSTED TEXT EVERYWHERE. Push titles are written by vendors, names and
        emails come from Google, a worker's lastError can carry anything. Rows are
        built as HTML strings (one innerHTML per list, which is what keeps a
        200-row redraw cheap and lets test/admin-notifications-client.test.js
        render a row without a DOM), so every interpolated value goes through
        escapeHtml, attributes included. Class names that come from data are
        whitelisted first, never escaped-and-trusted.

   Timers: there is no auto-refresh anywhere else in this dashboard, and the
   bargain here is that it runs ONLY while this tab is the one on screen and the
   page is visible. Leaving the tab, hiding the window and signing out all stop
   it (syncNotifTimers / stopNotifTimers), so an admin PWA left open in a drawer
   does not poll the API all night. */

const NOTIF_PAGE = 50;
const NOTIF_SEARCH_DEBOUNCE = 300;
const NOTIF_FAST_MS = 15000;   // health strip, plus the queue while it is shown
const NOTIF_POLL_MS = 30000;   // the log's "N new" count

const NOTIF_KIND_LABEL = {
  deal: 'Deal',
  nearby: 'Nearby',
  reminder: 'Reminder',
  broadcast: 'Broadcast',
  admin_alert: 'Admin alert',
  admin_test: 'Test push',
  vendor_reset: 'Reset code',
  application_received: 'Application received',
  application_accepted: 'Application accepted',
  student_link_code: 'Link code',
  deal_request: 'Deal request answer',
  other: 'Other',
};
const NOTIF_CHANNEL_LABEL = { push: 'Push', email: 'Email' };
// 'allowed' is nearby only, and the wording is the point: the server said yes,
// then the student's own phone decided whether to show it. Nothing on our side
// ever learns whether it appeared, so it must never read as "delivered".
const NOTIF_OUTCOME_LABEL = {
  sent: 'Sent',
  failed: 'Failed',
  refused: 'Refused',
  allowed: 'Allowed, shown by device',
};
const NOTIF_REASON_LABEL = {
  push_disabled: 'Push not configured',
  no_devices: 'No devices',
  no_device_accepted: 'No device accepted it',
  send_error: 'Send error',
  content_empty: 'Nothing to say',
  disabled: 'Email not configured',
  invalid_to: 'Invalid address',
  empty: 'Empty message',
  suppressed: 'Address suppressed',
  no_email_address: 'No email on file',
  http: 'Email provider rejected it',
  timeout: 'Email provider timed out',
  network: 'Network error',
};
const NOTIF_BLOCKER_LABEL = {
  quiet_hours: 'Quiet hours',
  hold: 'Bundling window',
  daily_cap: 'Daily cap reached',
  weekly_cap: 'Weekly cap reached',
  no_channel: 'No device or email',
  no_device: 'No device',
  push_opt_out: 'Alerts off',
  reminder_opt_out: 'Reminders off',
  expired: 'Expired, clears next tick',
  cancelled: 'Cancelled',
  sending: 'Sending now',
  stuck: 'Stuck sending over 10 min',
  app_open: 'App open now',
  backoff: 'Backing off after a failed send',
  expires_first: 'Expires before it can send',
  same_spot_queued: 'Another deal from this spot goes first',
};
// cooldown, vendor_cooldown and interval are worded in notifBlockerText from
// the `config` the queue and student routes send, so an operator who changed a
// limit in the environment does not read the old figure. These are the
// fallbacks for a reply without one.
const NOTIF_CONFIG_DEFAULT = { cooldownMinutes: 240, vendorCooldownHours: 20, minIntervalHours: 72 };
// Blockers time will not fix. Red, because somebody has to act (or accept it);
// everything else is amber and clears by itself.
const NOTIF_BLOCKER_HARD = new Set(['expired', 'cancelled', 'push_opt_out', 'reminder_opt_out', 'no_device', 'no_channel', 'stuck', 'expires_first']);
const NOTIF_DELIVERY_LABEL = { delivered: 'Delivered', bounced: 'Bounced', complained: 'Marked as spam' };
const NOTIF_SERVICE_LABEL = { apple: 'Apple', google: 'Google', mozilla: 'Mozilla', microsoft: 'Microsoft', other: 'Other' };
const NOTIF_RECIPIENT_LABEL = { student: 'Student', vendor: 'Vendor', applicant: 'Applicant', admin: 'Admin', other: 'Other' };
const NOTIF_QSTATUS_LABEL = { queued: 'Queued', sending: 'Sending', due: 'Due' };
const NOTIF_WORKER_LABEL = { campaigns: 'Deals worker', reminders: 'Reminders worker', broadcasts: 'Broadcast worker' };
const NOTIF_AUDIENCE_LABEL = { all: 'Everyone', spendable: 'Can redeem now', lapsed: 'Stopped coming', vendor: 'One spot' };
const NOTIF_MIGRATIONS = ['047', '051', '060', '061', '062'];

let notifLoaded = false;       // false until the tab is first opened; loadAll() refreshes it after
let notifSub = 'log';          // which of Log / Queue / Student is showing
let notifFilter = { channel: '', outcome: '', kind: '', range: '7d', q: '' };
let notifRows = [];
let notifTotal = 0;
let notifLogLoaded = false;
let notifLogUnavailable = null;
// The instant the "N new" poll counts from: the newest row on screen, or the
// moment of the load when the list came back empty. Moved only by a reload, so
// the count keeps growing until the operator asks to see the rows.
let notifLogSince = null;
let notifLogSeq = 0;           // a reply that is not the newest request is dropped
let notifSearchTimer = null;
let notifFastTimer = null;
let notifPollTimer = null;
let notifFastBusy = false;
let notifPollBusy = false;
let notifQueueLoaded = false;
let notifQueueSeq = 0;
let notifQueueLast = null;     // the last queue payload, redrawn when a preview lands
let notifQueueKey = '';        // skip the redraw when nothing changed (keeps focus and scroll)
const notifPreviews = new Map();   // userId -> { state, title, body }; survives queue redraws
let notifStudentPick = null;   // { id, name, email } chosen on the Student panel
let notifStudentLast = null;   // the last /notifications/student/:id payload for the pick
let notifStudentSeq = 0;
let notifStudentHits = [];
let notifSSearchTimer = null;
let notifSSearchSeq = 0;
let notifDetailSeq = 0;
let notifSdSeq = 0;            // the Notifications section inside the student card
const notifSeen = new Map();   // id -> summary, so the popup can paint before its fetch lands

/* ----- copy: every code the API speaks, in words ----- */

function notifKindText(kind) {
  return NOTIF_KIND_LABEL[kind] || (kind ? String(kind) : 'Other');
}

function notifReasonText(reason) {
  if (!reason) return '';
  return NOTIF_REASON_LABEL[reason] || String(reason);
}

function notifOutcomeText(outcome, reason) {
  const base = NOTIF_OUTCOME_LABEL[outcome] || (outcome ? String(outcome) : 'Unknown');
  const why = notifReasonText(reason);
  return why ? `${base}: ${why}` : base;
}

// A limit read off the server's config, or the default when it is missing or
// not a usable number (a pre-config server, or a typo in the environment).
function notifConfigNum(config, key) {
  const v = Number(config?.[key]);
  return Number.isFinite(v) && v > 0 ? v : NOTIF_CONFIG_DEFAULT[key];
}

/** 240 -> "4h", 90 -> "90 min". Only a whole hour is worth saying in hours. */
function notifSpanText(minutes) {
  const m = Math.round(minutes);
  return m % 60 === 0 ? `${m / 60}h` : `${m} min`;
}

function notifBlockerText(code, config) {
  if (code === 'cooldown') return `${notifSpanText(notifConfigNum(config, 'cooldownMinutes'))} cooldown`;
  if (code === 'vendor_cooldown') return `Same spot in last ${notifSpanText(notifConfigNum(config, 'vendorCooldownHours') * 60)}`;
  if (code === 'interval') return `Reminded in last ${notifSpanText(notifConfigNum(config, 'minIntervalHours') * 60)}`;
  return NOTIF_BLOCKER_LABEL[code] || String(code);
}

/** 'migration-061' -> "Migration 061 not applied". Anything else is still a readable sentence. */
function notifUnavailableText(code) {
  const m = /^migration-(\d+)$/.exec(String(code || ''));
  return m ? `Migration ${m[1]} not applied` : 'Not available on this database yet';
}

const notifOnOff = (v) => (v === true ? 'On' : v === false ? 'Off' : 'Unknown');

/**
 * "just now", "5m ago", "2h 15m ago", "3d ago", and the future forms "in 4h".
 * `now` is a parameter so a test can pin the clock; '' for a missing or
 * unparseable instant rather than "NaN ago".
 */
function notifRel(iso, now = Date.now()) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = t - now;
  const abs = Math.abs(diff);
  if (abs < 45000) return diff > 0 ? 'in under a minute' : 'just now';
  const mins = Math.round(abs / 60000);
  let span;
  if (mins < 60) span = `${mins}m`;
  else if (mins < 24 * 60) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    span = m ? `${h}h ${m}m` : `${h}h`;
  } else span = `${Math.round(mins / 1440)}d`;
  return diff > 0 ? `in ${span}` : `${span} ago`;
}

function notifWhen(iso) {
  if (!iso) return '';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

/**
 * When a queued item can next go, in words. A null next_eligible_at means time
 * alone will not release it (opted out, no device, already sending), which is a
 * different answer from "now" and must not be printed as one.
 */
function notifNextText(row, now = Date.now()) {
  const blockers = row?.blockers || [];
  if (!row?.nextEligibleAt) {
    if (blockers.includes('sending')) return 'Sending now';
    if (blockers.includes('stuck')) return 'Stuck';
    if (blockers.includes('expires_first')) return 'Never, expires first';
    return blockers.length ? 'Not on its own' : 'Now';
  }
  const t = new Date(row.nextEligibleAt).getTime();
  if (!Number.isFinite(t)) return '';
  if (t <= now + 30000) return 'Now, next tick';
  return notifRel(row.nextEligibleAt, now);
}

function notifTitleText(n) {
  const channel = n?.channel === 'email' ? 'email' : n?.channel === 'push' ? 'push' : 'notification';
  return `${notifKindText(n?.kind)} ${channel}`;
}

/** The log's query string. Pure, so the filter-to-URL mapping is testable. */
function notifLogQuery({ offset = 0, limit = NOTIF_PAGE, after = null } = {}, f = notifFilter) {
  const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
  if (f.channel) q.set('channel', f.channel);
  if (f.outcome) q.set('outcome', f.outcome);
  if (f.kind) q.set('kind', f.kind);
  if (f.range) q.set('range', f.range);
  if (f.q) q.set('q', f.q);
  if (after) q.set('after', after);
  return q.toString();
}

// The budget comes straight off a SQL function's columns, so read either
// spelling rather than bet on which one the route hands through.
function notifBudgetVal(b, camel) {
  if (!b) return undefined;
  if (b[camel] !== undefined) return b[camel];
  return b[camel.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`)];
}

/* ----- HTML builders (every value escaped) ----- */

const notifChip = (tone, text, title) => `<span class="notif-chip is-${tone}"${title ? ` title="${escapeHtml(title)}"` : ''}>${escapeHtml(text)}</span>`;

const notifSdRow = (label, text, cls) => `<div class="sd-row${cls ? ` ${cls}` : ''}"><span class="sd-label">${escapeHtml(label)}</span><span class="sd-value">${escapeHtml(text ?? '')}</span></div>`;

const notifSection = (title, inner) => `<div class="sd-section"><p class="sd-title">${escapeHtml(title)}</p>${inner}</div>`;

const notifBanner = (text, tone = 'bad') => `<p class="notif-banner is-${tone === 'warn' ? 'warn' : 'bad'}">${escapeHtml(text)}</p>`;

function notifBlockersHtml(blockers, config) {
  if (!(blockers || []).length) return '<span class="muted notif-none">Nothing</span>';
  return blockers.map((b) => {
    const tone = NOTIF_BLOCKER_HARD.has(b) ? 'bad' : b === 'app_open' ? 'muted' : 'warn';
    return notifChip(tone, notifBlockerText(b, config));
  }).join(' ');
}

const notifOutcomeClass = (o) => (['sent', 'failed', 'refused', 'allowed'].includes(o) ? o : 'unknown');

/** A student's name as a button into the existing student card. */
function notifStudentLink(id, name, email) {
  const label = name || email || 'Student';
  if (!id) return escapeHtml(label);
  return `<button type="button" class="notif-link" data-student="${escapeHtml(id)}" data-name="${escapeHtml(name || '')}" data-email="${escapeHtml(email || '')}">${escapeHtml(label)}</button>`;
}

/** One log row: a button, so the whole row opens the popup. */
function notifRowHtml(n, now = Date.now()) {
  const who = n.recipientName || n.recipientEmail || NOTIF_RECIPIENT_LABEL[n.recipientKind] || 'Unknown recipient';
  const email = n.recipientName && n.recipientEmail ? n.recipientEmail : '';
  const devices = n.channel === 'push' && Number(n.devicesTried) > 0
    ? `${num(n.devicesAccepted)}/${num(n.devicesTried)} devices`
    : '';
  const delivery = n.deliveryStatus ? (NOTIF_DELIVERY_LABEL[n.deliveryStatus] || n.deliveryStatus) : '';
  const meta = [NOTIF_CHANNEL_LABEL[n.channel] || n.channel, n.vendorName, devices, delivery].filter(Boolean);
  return `<button type="button" class="notif-row" data-id="${escapeHtml(n.id)}">`
    + `<span class="notif-when"><span>${escapeHtml(notifWhen(n.createdAt))}</span><span class="notif-rel">${escapeHtml(notifRel(n.createdAt, now))}</span></span>`
    + '<span class="notif-main">'
    + `<span class="notif-line1"><span class="notif-kind">${escapeHtml(notifKindText(n.kind))}</span> <span class="notif-title">${escapeHtml(n.title || '(no title)')}</span></span>`
    + `<span class="notif-line2">${escapeHtml(who)}${email ? ` · ${escapeHtml(email)}` : ''}</span>`
    + `<span class="notif-line3">${meta.map((m) => escapeHtml(m)).join(' · ')}${n.source === 'backfill' ? ' <span class="notif-imported">imported</span>' : ''}</span>`
    + '</span>'
    + `<span class="notif-outcome is-${notifOutcomeClass(n.outcome)}">${escapeHtml(notifOutcomeText(n.outcome, n.reason))}</span>`
    + '</button>';
}

/**
 * Who the platform can actually reach, as a line of chips.
 *
 * Pure, like notifHealthHtml, so test/admin-notifications-client.test.js can
 * drive every state from literals.
 *
 * THE TWO NUMBERS THAT MATTER, and why they sit next to each other. "Students
 * have not come back, so they have not accepted the new Terms, so they are not
 * getting notifications" is the natural reading and it is wrong: nothing in any
 * send path reads terms_version (see the route's comment). The real blocker is
 * that a push subscription can only be created from inside the app, so whoever
 * drifted away has no endpoint. So this panel shows the stale-consent count
 * deliberately DEMOTED to a muted chip with the explanation on it, and gives the
 * prominence to "reachable by neither" (the number that actually costs
 * reach) and to "stale and emailable", which is the population migration-064
 * reaches today without anyone accepting anything.
 */
function notifReachabilityHtml(r) {
  if (!r) return '';
  if (r.available === false) {
    return notifChip('warn', 'Reachability unknown',
      `Migration 064 is not applied, so these counts cannot be read${r.reason ? `: ${r.reason}` : ''}`);
  }

  const total = Number(r.students ?? 0);
  const pct = (v) => (total > 0 ? ` (${Math.round((Number(v) / total) * 100)}%)` : '');
  const chips = [];

  chips.push(notifChip('muted', `${num(total)} student${total === 1 ? '' : 's'}`,
    'Accounts with a profile. A student who signed in and never accepted anything has no profile row and is not counted.'));

  // Push first, and 'warn' rather than 'good' when it is the minority channel:
  // on a campus where most people use the iOS app this number is structurally
  // small and that is the finding, not a glitch.
  chips.push(notifChip(
    r.pushConfigured === false ? 'bad' : (Number(r.push) > 0 ? 'good' : 'warn'),
    `${num(r.push)} reachable by push${pct(r.push)}`,
    r.pushConfigured === false
      ? 'Push is not configured on this server, so nobody is reachable by push whatever this says'
      : 'Has at least one registered device and has not turned Deal alerts off. The iOS app cannot register one at all (see docs/apns-plan.md).'));

  chips.push(notifChip(
    r.emailConfigured === false ? 'bad' : (Number(r.email) > 0 ? 'good' : 'warn'),
    `${num(r.email)} reachable by email${pct(r.email)}`,
    r.emailConfigured === false
      ? 'Email is not configured on this server, so nobody is reachable by email whatever this says'
      : 'Has a usable address, has not turned Email alerts off, and is not on the suppression list.'));

  // THE number. Nobody can be told anything, by any channel.
  const neither = Number(r.neither ?? 0);
  chips.push(notifChip(neither > 0 ? 'bad' : 'good',
    `${num(neither)} reachable by nothing${pct(neither)}`,
    neither > 0
      ? 'No device and no usable address. Nothing the platform sends can arrive for these accounts.'
      : 'Every student can be reached by at least one channel.'));

  // The headline for this release: lapsed students email reaches regardless of
  // whether they have accepted anything.
  if (Number(r.staleAndEmailable) > 0) {
    chips.push(notifChip('good', `${num(r.staleAndEmailable)} on old Terms, emailable now`,
      'On a stale consent version AND reachable by email. Consent is not checked when sending, so these students receive reminders and announcements today.'));
  }

  // Demoted on purpose: interesting, not a delivery problem.
  if (r.consentStale != null) {
    chips.push(notifChip('muted', `${num(r.consentStale)} on old Terms`,
      `Have not accepted ${r.termsVersion || 'the current version'} yet. This does NOT stop notifications: the consent gate is on the API routes, not on sending. They will see the modal next time they open the app.`));
  }

  return chips.join('');
}

function notifHealthHtml(h, now = Date.now()) {
  const chips = [];
  chips.push(h.push?.configured ? notifChip('good', 'Push on') : notifChip('bad', 'Push not configured'));
  chips.push(h.email?.configured ? notifChip('good', 'Email on') : notifChip('warn', 'Email not configured'));
  chips.push(h.webhook?.configured
    ? notifChip('good', 'Resend webhook on')
    : notifChip('warn', 'Resend webhook not set', 'Without it, delivered, bounced and spam reports never reach the log'));
  // `available` is "the table can be read"; `writing` is the server's own
  // writer, which goes false when an insert hits a missing table or column.
  // Readable but not writing is a real state (PostgREST's schema cache behind a
  // fresh paste, or 062 pasted minutes ago while the writer is still cooling
  // down), and it would otherwise read as a green "Log recording".
  if (h.log?.available === true && h.log?.writing === false) {
    chips.push(notifChip('bad', 'Log writes failing',
      `${h.log.lastError || 'The server could not write to the log'}. It retries every 5 minutes.`));
  } else if (h.log?.available === true) chips.push(notifChip('good', 'Log recording'));
  else if (h.log?.available === false) chips.push(notifChip('bad', 'Log not recording', 'Migration 062 is not applied, so sends are not being written down'));
  else chips.push(notifChip('warn', 'Log state unknown'));
  Object.keys(NOTIF_WORKER_LABEL).forEach((key) => chips.push(notifWorkerChip(key, h.workers?.[key], now)));
  NOTIF_MIGRATIONS.forEach((m) => {
    if (h.migrations?.[m] === false) chips.push(notifChip('bad', `Migration ${m} not applied`));
  });
  if (Number.isFinite(Number(h.visibleStudents)) && h.visibleStudents != null) {
    const v = Number(h.visibleStudents);
    chips.push(notifChip('muted', `${num(v)} student${v === 1 ? '' : 's'} with the app open`,
      'Pushes to these students wait until they close the app'));
  }
  // The error text itself, spelled out under the chips. A chip's title is a
  // hover tooltip, and this dashboard is mostly read on a phone, where there
  // is no hover: a red "Deals worker error 2m ago" with no way to read WHICH
  // error is an alarm with the useful half missing.
  const errs = Object.keys(NOTIF_WORKER_LABEL)
    .map((key) => [key, h.workers?.[key]])
    .filter(([, w]) => w?.configured && w.lastError && notifWorkerTone(w) === 'bad')
    .map(([key, w]) => `<p class="notif-werr">${escapeHtml(NOTIF_WORKER_LABEL[key])}: ${escapeHtml(w.lastError)}</p>`);
  return `<div class="notif-chips">${chips.join('')}</div>${errs.join('')}`;
}

function notifWorkerTone(w) {
  if (!w) return 'warn';
  if (!w.configured) return 'muted';
  if (w.rpcMissing || !w.running) return 'bad';
  const errAt = Date.parse(w.lastErrorAt || '');
  const tickAt = Date.parse(w.lastTickAt || '');
  if (Number.isFinite(errAt) && (!Number.isFinite(tickAt) || errAt > tickAt)) return 'bad';
  return 'good';
}

function notifWorkerChip(key, w, now = Date.now()) {
  const name = NOTIF_WORKER_LABEL[key] || key;
  if (!w) return notifChip('warn', `${name}: unknown`);
  if (!w.configured) return notifChip('muted', `${name} off`, 'Not configured on this server');
  if (w.rpcMissing) return notifChip('bad', `${name}: database function missing`, w.lastError || '');
  if (!w.running) return notifChip('bad', `${name} stopped`, w.lastError || '');
  const errAt = Date.parse(w.lastErrorAt || '');
  const tickAt = Date.parse(w.lastTickAt || '');
  if (Number.isFinite(errAt) && (!Number.isFinite(tickAt) || errAt > tickAt)) {
    return notifChip('bad', `${name} error ${notifRel(w.lastErrorAt, now)}`, w.lastError || '');
  }
  return notifChip('good', w.lastTickAt ? `${name}, ticked ${notifRel(w.lastTickAt, now)}` : `${name}, no tick yet`);
}

/**
 * One queue table (Deals / Broadcasts / Reminders, and a student's own queued
 * items). `sec` is the API's QueueSection; a missing or unavailable section is a
 * banner, never an empty table that reads as "nothing waiting".
 */
function notifQueueSectionHtml(title, sec, now = Date.now(), { empty = 'Nothing waiting.', config = null } = {}) {
  const total = Number(sec?.total) || 0;
  const rows = sec?.rows || [];
  let count = '';
  if (sec && sec.available !== false && !sec.unavailable) {
    count = rows.length < total ? `Showing ${num(rows.length)} of ${num(total)}` : `${num(total)} total`;
  }
  let inner;
  if (!sec) inner = notifBanner('Could not load this part of the queue.');
  else if (sec.available === false || sec.unavailable) inner = notifBanner(notifUnavailableText(sec.unavailable), 'warn');
  else if (!rows.length) inner = `<p class="muted">${escapeHtml(empty)}</p>`;
  else inner = notifQueueTableHtml(rows, now, config);
  // Reminders only: students at the front of the claim's line whom time alone
  // will never release (reminders off, no device). The route lists them after
  // the ones that will go, so say why the order is not the line's order.
  const forever = Number(sec?.blockedForever) || 0;
  if (forever > 0 && rows.length) {
    inner += `<p class="muted notif-note">${escapeHtml(num(forever))} of the students checked cannot be reminded on their own, so they are listed after the ones who can.</p>`;
  }
  return `<div class="notif-qhead"><h4>${escapeHtml(title)}</h4><span class="chart-max">${escapeHtml(count)}</span></div>${inner}`;
}

function notifQueueTableHtml(rows, now = Date.now(), config = null) {
  const body = rows.map((r) => {
    let item;
    if (r.source === 'reminder') {
      const p = notifPreviews.get(r.studentId);
      let preview = '';
      if (p?.state === 'loading') preview = '<p class="notif-preview muted">Composing…</p>';
      else if (p?.state === 'done') {
        preview = p.title || p.body
          ? `<p class="notif-preview"><strong>${escapeHtml(p.title || '')}</strong><br>${escapeHtml(p.body || '')}</p>`
          : '<p class="notif-preview muted">Nothing to remind them about right now, so nothing would be sent.</p>';
      } else if (p?.state === 'error') preview = `<p class="notif-preview notif-bad">${escapeHtml(p.text)}</p>`;
      item = `Reminder${r.position ? `, #${escapeHtml(num(r.position))} in line` : ''}`
        + (r.studentId ? ` <button type="button" class="vr-save notif-preview-btn" data-user="${escapeHtml(r.studentId)}">Preview</button>` : '')
        + preview;
    } else {
      item = `<span class="notif-qtitle">${escapeHtml(r.title || '(no title)')}</span>`
        + (r.vendorName ? `<span class="notif-qsub">${escapeHtml(r.vendorName)}</span>` : '');
    }
    const who = notifStudentLink(r.studentId, r.studentName, r.studentEmail)
      + (r.studentName && r.studentEmail ? `<span class="notif-qsub">${escapeHtml(r.studentEmail)}</span>` : '');
    const queued = r.queuedAt ? ` title="Queued ${escapeHtml(notifWhen(r.queuedAt))}"` : '';
    return `<tr><td>${who}</td><td>${item}</td>`
      + `<td${queued}>${escapeHtml(NOTIF_QSTATUS_LABEL[r.status] || r.status || '')}</td>`
      + `<td class="notif-blockers">${notifBlockersHtml(r.blockers, config)}</td>`
      + `<td>${escapeHtml(notifNextText(r, now))}</td></tr>`;
  }).join('');
  return '<div class="notif-table-wrap"><table class="notif-table"><thead><tr>'
    + '<th>Student</th><th>Item</th><th>Status</th><th>Waiting on</th><th>Next eligible</th>'
    + `</tr></thead><tbody>${body}</tbody></table></div>`;
}

function notifDevicesTableHtml(devices) {
  const body = devices.map((d) => {
    let result;
    if (d.ok) result = notifChip('good', 'Accepted');
    else if (d.pruned) result = notifChip('warn', 'Expired, removed');
    else result = notifChip('bad', 'Failed', d.error || '');
    return `<tr><td>${escapeHtml(NOTIF_SERVICE_LABEL[d.service] || d.service || 'Other')}</td>`
      + `<td>${escapeHtml(d.label || 'Unknown device')}</td>`
      + `<td>${escapeHtml(d.status == null ? '' : String(d.status))}</td>`
      + `<td>${result}${d.error && !d.ok ? `<span class="notif-qsub">${escapeHtml(d.error)}</span>` : ''}</td></tr>`;
  }).join('');
  return '<div class="notif-table-wrap"><table class="notif-table"><thead><tr>'
    + '<th>Service</th><th>Device</th><th>Status</th><th>Result</th>'
    + `</tr></thead><tbody>${body}</tbody></table></div>`;
}

/** The popup body. Works on a bare NotifSummary (painted first) and on the full detail. */
function notifDetailHtml(n, now = Date.now()) {
  const out = [];
  const ref = n.ref && typeof n.ref === 'object' ? n.ref : {};

  // what was said
  const msg = [];
  if (n.channel === 'email') {
    msg.push(notifSdRow('Subject', n.title || '(none)', 'sd-row-wrap'));
    msg.push('<p class="muted notif-note">Only the subject is kept, with any code taken out. The email body is never stored.</p>');
    if (n.template) msg.push(notifSdRow('Template', n.template));
  } else {
    msg.push(notifSdRow('Title', n.title || '(none)', 'sd-row-wrap'));
    if (n.body) msg.push(notifSdRow('Body', n.body, 'sd-row-wrap'));
    if (n.url) msg.push(notifSdRow('Opens', n.url, 'sd-row-wrap'));
    if (n.template) msg.push(notifSdRow('Tag', n.template));
  }
  // The backfill had only the deal or broadcast to go on, not the words that
  // were composed at send time (a bundle's push, an email's real subject), so
  // these rows must not pass for a verbatim record of what the student saw.
  if (n.source === 'backfill') {
    msg.push('<p class="muted notif-note notif-backfill-note">Imported: this text was rebuilt from the original deal or broadcast and may differ from what was actually shown.</p>');
  }
  out.push(notifSection('Message', msg.join('')));

  // who
  const who = [];
  const name = n.recipientName || '';
  const recipient = n.studentId
    ? notifStudentLink(n.studentId, name, n.recipientEmail)
    : escapeHtml(name || n.recipientEmail || 'Unknown');
  who.push(`<div class="sd-row"><span class="sd-label">${escapeHtml(NOTIF_RECIPIENT_LABEL[n.recipientKind] || 'Recipient')}</span><span class="sd-value">${recipient}</span></div>`);
  if (n.recipientEmail && name) who.push(notifSdRow('Email', n.recipientEmail));
  if (n.vendorName) who.push(notifSdRow('Spot', n.vendorName));
  out.push(notifSection('Recipient', who.join('')));

  // what happened
  const res = [];
  res.push(`<div class="sd-row"><span class="sd-label">Outcome</span><span class="sd-value"><span class="notif-outcome is-${notifOutcomeClass(n.outcome)}">${escapeHtml(notifOutcomeText(n.outcome, n.reason))}</span></span></div>`);
  if (n.outcome === 'allowed') {
    res.push('<p class="muted notif-note">The server allowed it and the student\'s phone shows it itself, so nobody here can see whether it appeared.</p>');
  }
  if (n.channel === 'push' && Number(n.devicesTried) > 0) {
    res.push(notifSdRow('Devices', `Accepted by ${num(n.devicesAccepted)} of ${num(n.devicesTried)}`));
  }
  if (n.channel === 'email') {
    if (n.deliveryStatus) {
      const at = n.deliveryAt ? ` ${notifWhen(n.deliveryAt)}` : '';
      res.push(notifSdRow('Delivery', `${NOTIF_DELIVERY_LABEL[n.deliveryStatus] || n.deliveryStatus}${at}`));
    } else if (n.outcome === 'sent') {
      res.push(notifSdRow('Delivery', 'No report from the email provider yet'));
    }
    if (n.providerId) res.push(notifSdRow('Provider id', n.providerId, 'sd-row-id'));
  }
  if (ref.fallback) res.push(notifSdRow('Fallback', 'Sent by email because no push could land'));
  if (ref.refunded) res.push(notifSdRow('Allowance', 'Given back to the student, so it did not count against their limits'));
  out.push(notifSection('Result', res.join('')));

  if (Array.isArray(n.devices) && n.devices.length) {
    out.push(notifSection('Per device', notifDevicesTableHtml(n.devices)));
  }

  // what it belonged to
  const linked = [];
  (n.linked?.campaigns || []).forEach((c) => {
    linked.push(notifSdRow('Deal', [c.title || '(no title)', c.vendorName].filter(Boolean).join(' · '), 'sd-row-wrap'));
  });
  if (n.linked?.broadcast) {
    const b = n.linked.broadcast;
    linked.push(notifSdRow('Broadcast', b.title || '(no title)', 'sd-row-wrap'));
    linked.push(notifSdRow('Audience', NOTIF_AUDIENCE_LABEL[b.audience] || b.audience || '', 'sd-row-sub'));
    if (b.status) linked.push(notifSdRow('Status', b.status, 'sd-row-sub'));
  }
  if (linked.length) out.push(notifSection('Part of', linked.join('')));

  // the extras the senders file in ref
  const extra = [];
  if (ref.tier) extra.push(notifSdRow('Reminder type', ref.tier));
  if (ref.vendorName && !n.vendorName) extra.push(notifSdRow('Spot', ref.vendorName));
  if (ref.rewardTitle) extra.push(notifSdRow('Reward', ref.rewardTitle));
  if (ref.reach) extra.push(notifSdRow('Reach', String(ref.reach)));
  if (Array.isArray(ref.campaignIds) && ref.campaignIds.length > 1) extra.push(notifSdRow('Deals bundled', num(ref.campaignIds.length)));
  if (ref.issuedBy) extra.push(notifSdRow('Issued by', ref.issuedBy === 'admin' ? 'An admin' : 'The vendor, self-serve'));
  if (ref.httpStatus) extra.push(notifSdRow('Provider status', String(ref.httpStatus)));
  if (ref.shownBy === 'device') extra.push(notifSdRow('Shown by', 'The student\'s device'));
  if (ref.imported || n.source === 'backfill') extra.push(notifSdRow('Source', 'Imported from older records when the log was switched on'));
  if (extra.length) out.push(notifSection('Details', extra.join('')));

  const rec = [notifSdRow('Id', n.id || '', 'sd-row-id')];
  if (n.dedupeKey) rec.push(notifSdRow('Dedupe key', n.dedupeKey, 'sd-row-id'));
  out.push(notifSection('Record', rec.join('')));
  return out.join('');
}

/** The Student panel's card: budget, devices, queued, recent. */
function notifStudentHtml(s, d, now = Date.now()) {
  const out = [];
  out.push(`<div class="notif-shead"><h4>${notifStudentLink(s.id, s.name, s.email)}</h4>${s.name && s.email ? `<span class="notif-qsub">${escapeHtml(s.email)}</span>` : ''}</div>`);

  const b = d.budget;
  if (d.budgetUnavailable) out.push(notifBanner(notifUnavailableText(d.budgetUnavailable), 'warn'));
  if (b) {
    const v = (k) => notifBudgetVal(b, k);
    const rows = [];
    if (v('hasState') === false) {
      rows.push('<p class="muted notif-note">Nothing has been sent to this student yet, so the defaults apply: everything on, nothing used.</p>');
    }
    rows.push(notifSdRow('Deal alerts', notifOnOff(v('pushOptIn'))));
    rows.push(notifSdRow('Emails', notifOnOff(v('emailOptIn'))));
    rows.push(notifSdRow('Nearby alerts', notifOnOff(v('nearbyOptIn'))));
    rows.push(notifSdRow('Reminders', notifOnOff(v('reminderOptIn'))));
    rows.push(notifSdRow('Devices', num(v('devices'))));
    const dayReset = v('dayResetsAt') ? `, resets ${notifRel(v('dayResetsAt'), now)}` : '';
    const weekReset = v('weekResetsAt') ? `, resets ${notifRel(v('weekResetsAt'), now)}` : '';
    rows.push(notifSdRow('Sent today', `${num(v('dayCount'))}${dayReset}`));
    rows.push(notifSdRow('Sent this week', `${num(v('weekCount'))}${weekReset}`));
    const cd = v('cooldownUntil');
    rows.push(notifSdRow('Cooldown', cd && Date.parse(cd) > now ? `Until ${notifWhen(cd)} (${notifRel(cd, now)})` : 'None'));
    rows.push(notifSdRow('Quiet hours', v('inQuietHours') ? `Now, ends ${notifRel(v('quietEndsAt'), now)}` : 'Not now'));
    if (v('lastPushAt')) rows.push(notifSdRow('Last push', `${notifWhen(v('lastPushAt'))} (${notifRel(v('lastPushAt'), now)})`));
    if (v('lastEmailAt')) rows.push(notifSdRow('Last email', `${notifWhen(v('lastEmailAt'))} (${notifRel(v('lastEmailAt'), now)})`));
    if (v('lastReminderAt')) rows.push(notifSdRow('Last reminder', `${notifWhen(v('lastReminderAt'))} (${notifRel(v('lastReminderAt'), now)})`));
    const blockers = v('blockers') || [];
    rows.push(notifSdRow('Next eligible', notifNextText({ nextEligibleAt: v('nextEligibleAt'), blockers }, now)));
    rows.push(`<div class="sd-row sd-row-wrap"><span class="sd-label">Waiting on</span><span class="sd-value notif-blockers">${notifBlockersHtml(blockers, d.config)}</span></div>`);
    out.push(notifSection('Allowance', rows.join('')));
  } else if (!d.budgetUnavailable) {
    out.push(notifSection('Allowance', '<p class="muted">No allowance information.</p>'));
  }

  const devices = d.devices || [];
  out.push(notifSection('Devices', devices.length
    ? devices.map((x) => notifSdRow(
      `${NOTIF_SERVICE_LABEL[x.service] || x.service || 'Other'} · ${x.label || 'Unknown device'}`,
      x.createdAt ? `added ${notifWhen(x.createdAt)}` : '')).join('')
    : '<p class="muted">No devices subscribed, so no push can reach them.</p>'));

  out.push(`<div class="sd-section">${notifQueueSectionHtml('Queued for them', { available: true, total: (d.queued || []).length, rows: d.queued || [] }, now, { empty: 'Nothing queued for this student.', config: d.config })}</div>`);

  let recent;
  if (d.recentUnavailable) recent = notifBanner(notifUnavailableText(d.recentUnavailable), 'warn');
  else if (!(d.recent || []).length) recent = '<p class="muted">Nothing sent in the last 30 days.</p>';
  else recent = `<div class="notif-list">${d.recent.map((n) => notifRowHtml(n, now)).join('')}</div>`;
  out.push(notifSection('Recent notifications', recent));
  return out.join('');
}

/** The short version inside the existing student card. */
function notifStudentCardHtml(d, now = Date.now()) {
  const parts = [];
  const b = d.budget;
  if (b) {
    const v = (k) => notifBudgetVal(b, k);
    const line = [
      `Alerts ${notifOnOff(v('pushOptIn')).toLowerCase()}`,
      `${num(v('dayCount'))} sent today`,
      `${num(v('devices'))} device${Number(v('devices')) === 1 ? '' : 's'}`,
      `next eligible: ${notifNextText({ nextEligibleAt: v('nextEligibleAt'), blockers: v('blockers') || [] }, now).toLowerCase()}`,
    ];
    parts.push(`<p class="muted notif-note">${escapeHtml(line.join(' · '))}</p>`);
  }
  if (d.recentUnavailable) parts.push(`<p class="muted">${escapeHtml(notifUnavailableText(d.recentUnavailable))}, so there is no history to show.</p>`);
  else if (!(d.recent || []).length) parts.push('<p class="muted">Nothing sent in the last 30 days.</p>');
  else parts.push(`<div class="notif-list">${d.recent.slice(0, 10).map((n) => notifRowHtml(n, now)).join('')}</div>`);
  return `<p class="sd-title">Notifications</p>${parts.join('')}`;
}

/* ----- fetching ----- */

// One GET/POST for every panel. 403 is the gate and is handled here, once;
// anything else non-2xx becomes an error each panel words for itself.
async function notifApi(path, opts) {
  const res = await authFetch(path, opts);
  if (res.status === 403) {
    await denyAccess();
    const e = new Error('denied');
    e.denied = true;
    throw e;
  }
  if (!res.ok) {
    const e = new Error(`${path} ${res.status}`);
    e.status = res.status;
    throw e;
  }
  return res.json();
}

function notifRemember(rows) {
  (rows || []).forEach((r) => { if (r?.id) notifSeen.set(r.id, r); });
}

/* ----- the tab ----- */

function openNotifications() {
  setView('notifications');
  const first = !notifLoaded;
  notifLoaded = true;
  loadNotifHealth();
  showNotifSub(notifSub, { reopen: !first });
  // setView() already ran syncNotifTimers, before notifLoaded was true; run it
  // again so a first open with the page visible starts the clock.
  syncNotifTimers();
}

/** The ↻ button (via loadAll) and nothing else: reloads whatever has been opened. */
function refreshNotifications() {
  return Promise.all([
    loadNotifHealth(),
    notifLogLoaded ? loadNotifLog({ reset: true }) : null,
    notifQueueLoaded ? loadNotifQueue() : null,
    notifStudentPick ? loadNotifStudent() : null,
  ]);
}

function setNotifSub(sub) {
  if (!['log', 'queue', 'student'].includes(sub)) return;
  notifSub = sub;
  showNotifSub(sub, { reopen: true });
}

function showNotifSub(sub, { reopen = false } = {}) {
  [...$('notif-seg').querySelectorAll('[data-sub]')]
    .forEach((b) => b.classList.toggle('is-active', b.dataset.sub === sub));
  $('notif-log-panel').hidden = sub !== 'log';
  $('notif-queue-panel').hidden = sub !== 'queue';
  $('notif-student-panel').hidden = sub !== 'student';
  if (sub === 'log') {
    // Coming back to a log already on screen asks how many are new rather than
    // reloading it: the operator may be halfway down a page of 150 rows.
    if (!notifLogLoaded) loadNotifLog({ reset: true });
    else if (reopen) pollNewNotifications();
  } else if (sub === 'queue') {
    loadNotifQueue();   // every time: it drains in the background
  } else if (sub === 'student') {
    if (notifStudentPick && reopen) loadNotifStudent();
    $('notif-sq').focus();
  }
}

async function loadNotifHealth() {
  try {
    const h = await notifApi('/api/admin/notifications/health');
    $('notif-health').innerHTML = notifHealthHtml(h);
    // Fetched together and rendered separately. Its own catch, because a missing
    // migration-064 must not blank the health strip that would tell you so --
    // the same reason each queue view carries its own banner slot.
    try {
      const r = await notifApi('/api/admin/notifications/reachability');
      $('notif-reach').innerHTML = notifReachabilityHtml(r);
    } catch (e) {
      if (!e.denied) $('notif-reach').innerHTML = '';
    }
    $('notif-health-error').hidden = true;
    $('notif-updated').textContent = `Updated ${notifWhen(h.generatedAt || new Date().toISOString())}`;
  } catch (e) {
    if (e.denied) return;
    $('notif-health-error').textContent = 'Could not check the notification system. Check your connection; it retries on its own.';
    $('notif-health-error').hidden = false;
  }
}

/* ----- log ----- */

function setNotifFilter(key, value) {
  if (notifFilter[key] === value) return;
  notifFilter = { ...notifFilter, [key]: value };
  const groups = { channel: 'notif-f-channel', outcome: 'notif-f-outcome', range: 'notif-f-range' };
  if (groups[key]) {
    [...$(groups[key]).querySelectorAll('[data-v]')]
      .forEach((b) => b.classList.toggle('is-active', (b.dataset.v || '') === value));
  }
  loadNotifLog({ reset: true });   // a different filter is a different list: start from its top
}

function onNotifSearch() {
  clearTimeout(notifSearchTimer);
  notifSearchTimer = setTimeout(() => {
    const next = $('notif-q').value.trim();
    $('notif-q-clear').hidden = !next;
    setNotifFilter('q', next);
  }, NOTIF_SEARCH_DEBOUNCE);
}

function clearNotifSearch() {
  clearTimeout(notifSearchTimer);
  $('notif-q').value = '';
  $('notif-q-clear').hidden = true;
  setNotifFilter('q', '');
  $('notif-q').focus();
}

async function loadNotifLog({ reset = false } = {}) {
  const seq = ++notifLogSeq;
  const offset = reset ? 0 : notifRows.length;
  $('notif-log-error').hidden = true;
  $('notif-log-more').disabled = true;
  try {
    const d = await notifApi(`/api/admin/notifications?${notifLogQuery({ offset })}`);
    if (seq !== notifLogSeq) return;               // a newer filter or reload already won
    notifLogLoaded = true;
    notifLogUnavailable = d.unavailable || null;
    const rows = d.rows || [];
    notifRemember(rows);
    notifRows = reset ? rows : appendPage(notifRows, rows);
    notifTotal = Number(d.total) || notifRows.length;
    if (reset) {
      notifLogSince = notifRows[0]?.createdAt || new Date().toISOString();
      $('notif-new').classList.remove('is-live');
    }
    renderNotifLog();
  } catch (e) {
    if (e.denied || seq !== notifLogSeq) return;
    $('notif-log-error').textContent = 'Could not load the notification log. Check your connection and try again.';
    $('notif-log-error').hidden = false;
  } finally {
    // A superseded request must not re-arm the button while the newer one is
    // still loading: a tap then would page on from the old filter's rows.
    if (seq === notifLogSeq) $('notif-log-more').disabled = false;
  }
}

function renderNotifLog() {
  const banner = $('notif-log-banner');
  if (notifLogUnavailable) {
    banner.textContent = `${notifUnavailableText(notifLogUnavailable)}. Nothing is being recorded until it is pasted into the Supabase SQL Editor, so this list stays empty.`;
    banner.hidden = false;
  } else banner.hidden = true;

  const filtered = Boolean(notifFilter.channel || notifFilter.outcome || notifFilter.kind || notifFilter.q);
  $('notif-log-count').textContent = notifLogUnavailable ? '' : `${num(notifTotal)} ${filtered ? 'matching' : 'total'}`;
  const now = Date.now();
  $('notif-log-list').innerHTML = notifRows.length
    ? notifRows.map((n) => notifRowHtml(n, now)).join('')
    : (notifLogUnavailable ? '' : `<p class="muted">${filtered ? 'Nothing matches these filters.' : 'Nothing sent in this period.'}</p>`);
  const left = notifTotal - notifRows.length;
  $('notif-log-more').hidden = left <= 0;
  $('notif-log-more').textContent = `Show more (${num(left)} left)`;
}

/**
 * The 30-second "N new" check: the same filters, only rows newer than the top
 * of the list, one row asked for because only the total matters. It never
 * touches the list itself.
 */
async function pollNewNotifications() {
  if (!notifShouldPoll() || !notifLogLoaded || notifLogUnavailable || !notifLogSince || notifPollBusy) return;
  notifPollBusy = true;
  const seq = notifLogSeq;
  try {
    const d = await notifApi(`/api/admin/notifications?${notifLogQuery({ limit: 1, after: notifLogSince })}`);
    if (seq !== notifLogSeq) return;               // the list was reloaded meanwhile
    const n = Number(d.total) || 0;
    const btn = $('notif-new');
    btn.textContent = n === 1 ? '1 new, show' : `${num(n)} new, show`;
    // A class, not [hidden]: the button keeps its slot in the card head while
    // invisible, so its appearing never moves the list under the reader.
    btn.classList.toggle('is-live', n > 0);
  } catch { /* a missed poll is simply the next one's job */ } finally {
    notifPollBusy = false;
  }
}

/* ----- queue ----- */

async function loadNotifQueue() {
  const seq = ++notifQueueSeq;
  notifQueueLoaded = true;
  try {
    const d = await notifApi('/api/admin/notifications/queue');
    if (seq !== notifQueueSeq) return;
    $('notif-queue-error').hidden = true;
    notifQueueLast = d;
    renderNotifQueue(d);
  } catch (e) {
    if (e.denied || seq !== notifQueueSeq) return;
    $('notif-queue-error').textContent = 'Could not load the queue. Check your connection; it retries on its own.';
    $('notif-queue-error').hidden = false;
  }
}

function renderNotifQueue(d, now = Date.now()) {
  $('notif-queue-updated').textContent = `Updated ${notifWhen(d.generatedAt || new Date(now).toISOString())}`;
  // A redraw every 15 seconds would throw away the operator's focus and the
  // tables' sideways scroll. Redraw only when the data moved, or when a minute
  // has passed and the relative times need to tick over.
  const { generatedAt, ...rest } = d;
  const key = JSON.stringify(rest) + Math.floor(now / 60000) + notifPreviewKey();
  if (key === notifQueueKey) return;
  notifQueueKey = key;

  const q = d.quietHours;
  const quiet = $('notif-quiet');
  if (q?.active) {
    quiet.textContent = `Quiet hours until ${notifWhen(q.endsAt)} (${notifRel(q.endsAt, now)}). No deal, broadcast or reminder pushes go out before then.`;
    quiet.hidden = false;
  } else quiet.hidden = true;

  $('notif-queue-deals').innerHTML = notifQueueSectionHtml('Deals', d.deals, now, { empty: 'No deal pushes waiting.', config: d.config });
  $('notif-queue-broadcasts').innerHTML = notifQueueSectionHtml('Broadcasts', d.broadcasts, now, { empty: 'No broadcast pushes waiting.', config: d.config });
  $('notif-queue-reminders').innerHTML = notifQueueSectionHtml('Reminders due next', d.reminders, now, { empty: 'No student is due a reminder.', config: d.config });
}

const notifPreviewKey = () => [...notifPreviews.entries()].map(([k, v]) => `${k}:${v.state}`).join(',');

async function notifPreviewReminder(userId) {
  notifPreviews.set(userId, { state: 'loading' });
  notifRedraw();
  try {
    const d = await notifApi(`/api/admin/notifications/reminders/preview/${encodeURIComponent(userId)}`, { method: 'POST' });
    if (d.unavailable) notifPreviews.set(userId, { state: 'error', text: notifUnavailableText(d.unavailable) });
    else notifPreviews.set(userId, { state: 'done', title: d.composed?.title || '', body: d.composed?.body || '' });
  } catch (e) {
    if (e.denied) return;
    notifPreviews.set(userId, { state: 'error', text: 'Could not build a preview. Try again.' });
  }
  notifRedraw();
}

// The preview lives inside the queue table, so it is drawn by the same renderer;
// this just asks for a redraw from whatever the last load returned.
function notifRedraw() {
  if (notifQueueLast) renderNotifQueue(notifQueueLast);
  if (notifStudentPick && notifStudentLast) renderNotifStudent();
}

/* ----- one student ----- */


function onNotifStudentSearch() {
  clearTimeout(notifSSearchTimer);
  notifSSearchTimer = setTimeout(searchNotifStudents, NOTIF_SEARCH_DEBOUNCE);
}

async function searchNotifStudents() {
  const term = $('notif-sq').value.trim();
  const seq = ++notifSSearchSeq;
  const wrap = $('notif-s-results');
  $('notif-s-error').hidden = true;
  if (!term) { notifStudentHits = []; wrap.innerHTML = ''; return; }
  try {
    // The same roster route the Students drill-in searches, so "no match"
    // means the same thing on both screens.
    const d = await notifApi(`/api/admin/students?limit=10&offset=0&q=${encodeURIComponent(term)}`);
    if (seq !== notifSSearchSeq) return;
    notifStudentHits = d.students || [];
    wrap.innerHTML = notifStudentHits.length
      ? notifStudentHits.map((s) => `<button type="button" class="student-row" data-pick="${escapeHtml(s.id)}">`
        + `<span class="student-info"><span class="student-name">${escapeHtml(s.name || s.email || 'Unnamed student')}</span>`
        + `<span class="student-meta">${escapeHtml(s.email || 'No email on file')}</span></span></button>`).join('')
      : '<p class="muted">No student matches that search.</p>';
  } catch (e) {
    if (e.denied || seq !== notifSSearchSeq) return;
    $('notif-s-error').textContent = 'Could not search students. Check your connection and try again.';
    $('notif-s-error').hidden = false;
  }
}

async function loadNotifStudent() {
  const s = notifStudentPick;
  if (!s) return;
  const seq = ++notifStudentSeq;
  $('notif-s-error').hidden = true;
  try {
    const d = await notifApi(`/api/admin/notifications/student/${encodeURIComponent(s.id)}`);
    if (seq !== notifStudentSeq) return;
    notifRemember(d.recent);
    notifStudentLast = d;
    renderNotifStudent();
  } catch (e) {
    if (e.denied || seq !== notifStudentSeq) return;
    $('notif-s-error').textContent = e.status === 404
      ? 'That student no longer exists.'
      : 'Could not load this student\'s notifications. Check your connection and try again.';
    $('notif-s-error').hidden = false;
  }
}

function renderNotifStudent() {
  if (!notifStudentPick || !notifStudentLast) return;
  $('notif-s-detail').innerHTML = notifStudentHtml(notifStudentPick, notifStudentLast);
}

/* ----- the section inside the existing student card ----- */

// openStudentDetail calls this first, so a slow answer for the student the
// operator just closed cannot land inside the card of the one they opened next.
function cancelStudentNotifSection() {
  notifSdSeq += 1;
}

async function loadStudentNotifSection(studentId) {
  const seq = ++notifSdSeq;
  let html;
  try {
    const d = await notifApi(`/api/admin/notifications/student/${encodeURIComponent(studentId)}`);
    if (seq !== notifSdSeq || $('student-modal').hidden) return;
    notifRemember(d.recent);
    html = notifStudentCardHtml(d);
  } catch (e) {
    if (e.denied || seq !== notifSdSeq || $('student-modal').hidden) return;
    html = '<p class="sd-title">Notifications</p><p class="muted">Could not load notification history.</p>';
  }
  const box = document.createElement('div');
  box.className = 'sd-section notif-sd';
  box.innerHTML = html;
  $('student-detail-body').appendChild(box);
}

/* ----- the popup ----- */

function closeNotifDetail() {
  notifDetailSeq += 1;   // an answer still in flight must not repaint a closed dialog
  $('notif-modal').hidden = true;
}

async function openNotifDetail(id) {
  if (!id) return;
  const seq = ++notifDetailSeq;
  const summary = notifSeen.get(id);
  $('notif-detail-title').textContent = summary ? notifTitleText(summary) : 'Notification';
  $('notif-detail-sub').textContent = summary
    ? `${notifWhen(summary.createdAt)} (${notifRel(summary.createdAt)})`
    : '';
  $('notif-detail-error').hidden = true;
  $('notif-detail-body').innerHTML = summary ? notifDetailHtml(summary) : '<p class="muted">Loading…</p>';
  $('notif-modal').hidden = false;
  $('notif-detail-close').focus();
  try {
    const d = await notifApi(`/api/admin/notifications/${encodeURIComponent(id)}`);
    if (seq !== notifDetailSeq) return;
    const n = d.notification || {};
    $('notif-detail-title').textContent = notifTitleText(n);
    $('notif-detail-sub').textContent = `${notifWhen(n.createdAt)} (${notifRel(n.createdAt)})`;
    $('notif-detail-body').innerHTML = notifDetailHtml(n);
  } catch (e) {
    if (e.denied || seq !== notifDetailSeq) return;
    $('notif-detail-error').textContent = e.status === 404
      ? 'This record is gone. Notifications are kept for 30 days, and a student\'s are deleted with their account.'
      : 'Could not load the full record. Check your connection and try again.';
    $('notif-detail-error').hidden = false;
  }
}

/* ----- taps: one delegated handler for every list this block draws ----- */

function onNotifTap(e) {
  const link = e.target.closest('.notif-link');
  if (link) {
    // The student card and this popup are both overlays; open one at a time
    // so Escape and the backdrop always mean the dialog on top.
    if (!$('notif-modal').hidden) closeNotifDetail();
    openStudentDetail({ id: link.dataset.student, name: link.dataset.name, email: link.dataset.email });
    return;
  }
  const pv = e.target.closest('.notif-preview-btn');
  if (pv) { notifPreviewReminder(pv.dataset.user); return; }
  const row = e.target.closest('.notif-row');
  if (row) openNotifDetail(row.dataset.id);
}

function onNotifStudentPick(e) {
  const btn = e.target.closest('[data-pick]');
  if (!btn) return;
  const s = notifStudentHits.find((x) => x.id === btn.dataset.pick);
  if (!s) return;
  notifStudentPick = { id: s.id, name: s.name || '', email: s.email || '' };
  notifStudentLast = null;
  $('notif-s-results').innerHTML = '';
  $('notif-s-detail').innerHTML = '<p class="muted">Loading…</p>';
  loadNotifStudent();
}

/* ----- auto-refresh ----- */

function notifShouldPoll() {
  return !$('dash').hidden
    && !$('view-notifications').hidden
    && document.visibilityState === 'visible';
}

/**
 * Start or stop both timers to match what is on screen. Called by setView()
 * on every view change, by visibilitychange, by openNotifications(), and by
 * loadOverview() each time the dashboard is shown again.
 * `catchUp` is the return from a hidden window: an hour-old picture should not
 * sit there for another 15 seconds, so the first refresh happens at once.
 */
function syncNotifTimers({ catchUp = false } = {}) {
  if (!notifShouldPoll()) { stopNotifTimers(); return; }
  const fresh = !notifFastTimer && !notifPollTimer;
  if (!notifFastTimer) notifFastTimer = setInterval(notifFastTick, NOTIF_FAST_MS);
  if (!notifPollTimer) notifPollTimer = setInterval(pollNewNotifications, NOTIF_POLL_MS);
  if (fresh && catchUp && notifLoaded) {
    notifFastTick();
    pollNewNotifications();
  }
}

function stopNotifTimers() {
  if (notifFastTimer) clearInterval(notifFastTimer);
  if (notifPollTimer) clearInterval(notifPollTimer);
  notifFastTimer = null;
  notifPollTimer = null;
}

async function notifFastTick() {
  // render(session) hides the dashboard for the length of one access check and
  // then shows it again without a view change. A tick in that window skips
  // rather than stopping the timers, or the tab would sit stale after it. A
  // real sign-out stops them in render(null), so nothing polls a login screen.
  if ($('dash').hidden) return;
  // Belt and braces: a tick that fires in the gap before a stop lands does
  // nothing and puts the timers away itself.
  if (!notifShouldPoll()) { stopNotifTimers(); return; }
  if (notifFastBusy || !notifLoaded) return;
  notifFastBusy = true;
  try {
    await Promise.all([loadNotifHealth(), notifSub === 'queue' ? loadNotifQueue() : null]);
  } finally {
    notifFastBusy = false;
  }
}

/* ----- dashboard tile ----- */

async function loadNotifSummary() {
  const tile = $('notif-tile');
  try {
    const d = await notifApi('/api/admin/notifications/summary');
    const t = d.today || {};
    const q = d.queued || {};
    const queued = (Number(q.deals) || 0) + (Number(q.broadcasts) || 0);
    $('notif-tile-text').textContent = `${num(t.sent)} sent, ${num(t.failed)} failed, ${num(queued)} queued`;
    const alert = Boolean(d.workerDown) || d.logAvailable === false;
    $('notif-tile-dot').hidden = !alert;
    tile.classList.toggle('is-alert', alert);
    $('notif-tile-sub').textContent = d.logAvailable === false
      ? 'Not recording: migration 062 not applied'
      : d.workerDown ? 'A send worker needs attention' : 'Tap for the log and the queue';
    tile.hidden = false;
  } catch {
    tile.hidden = true;   // see the markup: no tile beats a wrong one
  }
}

/* ----- wiring (called once from boot) ----- */

function wireNotifications() {
  $('tab-notifications').addEventListener('click', openNotifications);
  $('notif-tile').addEventListener('click', openNotifications);
  $('notif-seg').addEventListener('click', (e) => {
    const b = e.target.closest('[data-sub]');
    if (b) setNotifSub(b.dataset.sub);
  });
  [['notif-f-channel', 'channel'], ['notif-f-outcome', 'outcome'], ['notif-f-range', 'range']].forEach(([id, key]) => {
    $(id).addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) setNotifFilter(key, b.dataset.v || '');
    });
  });
  $('notif-f-kind').addEventListener('change', (e) => setNotifFilter('kind', e.target.value));
  $('notif-q').addEventListener('input', onNotifSearch);
  $('notif-q-clear').addEventListener('click', clearNotifSearch);
  $('notif-new').addEventListener('click', () => loadNotifLog({ reset: true }));
  $('notif-log-more').addEventListener('click', () => loadNotifLog());
  $('notif-sq').addEventListener('input', onNotifStudentSearch);
  $('notif-s-results').addEventListener('click', onNotifStudentPick);
  ['notif-log-list', 'notif-queue-panel', 'notif-s-detail', 'notif-detail-body', 'student-detail-body']
    .forEach((id) => $(id).addEventListener('click', onNotifTap));
  $('notif-detail-close').addEventListener('click', closeNotifDetail);
  $('notif-modal').addEventListener('click', (e) => {
    if (e.target === $('notif-modal')) closeNotifDetail();   // backdrop only, not the card
  });
  document.addEventListener('visibilitychange', () => syncNotifTimers({ catchUp: true }));
}

/* ---------- broadcast: one operator message to students (migration-061) ----------

   The only screen in this product that writes to students in WeRewards' own
   voice, so it is the only one where the UI's job is partly to slow the operator
   down. Three things do that, and all three are copied from the vendor deal
   composer rather than invented, because they already work there:

     1. A live audience count, so "Everyone" is a number before it is a decision.
     2. A two-tap arm on Send, which any edit disarms. A push cannot be recalled.
     3. Copy that says what cannot be taken back, above the fields rather than
        after them.

   What this screen deliberately does NOT do is promise delivery. The count it
   shows is the audience, not the reach: every student's own frequency budget is
   decided later, at claim time, and a student who is over it today simply does
   not get this one. Saying "Reaches 312" would be a number we cannot honour. */

let bcLoaded = false;        // false until the first open pays for the history load
let bcAudience = 'all';      // which chip is lit
let bcArmed = false;         // Send tapped once, waiting for the confirm tap
let bcArmTimer = null;
let bcToken = null;          // idempotency token, kept across a failed attempt
let bcReachSeq = 0;          // drops a reach response that a later pick outran

function openBroadcast() {
  setView('broadcast');
  // Reload every open rather than once: a queue drains in the background, so the
  // counts in the history card are stale the moment the operator looks away.
  loadBroadcasts();
  loadDealRequests();
  syncBroadcastVendors();
  refreshBroadcastReach();
}

/** The spot picker, filled from the roster already loaded for the vendors panel. */
function syncBroadcastVendors() {
  const sel = $('bc-vendor');
  const keep = sel.value;
  // Active spots only. Messaging the customers of a spot that is switched off
  // would send them to a card they can no longer open.
  const live = vendors.filter((v) => v.active !== false);
  sel.innerHTML = live
    .map((v) => `<option value="${escapeHtml(v.id)}">${escapeHtml(v.name)}</option>`)
    .join('');
  if (keep && live.some((v) => v.id === keep)) sel.value = keep;
}

function onBroadcastInput() {
  $('bc-title-count').textContent = `${$('bc-title').value.length}/60`;
  $('bc-body-count').textContent = `${$('bc-body').value.length}/140`;
  // Any edit disarms: the words that were about to go out are no longer the
  // words on screen, so the confirm tap would be confirming something else.
  disarmBroadcast();
  $('bc-error').hidden = true;
  $('bc-ok').hidden = true;
}

function onBroadcastAudiencePick(e) {
  const chip = e.target.closest('.bc-chip');
  if (!chip) return;
  bcAudience = chip.dataset.audience || 'all';
  [...$('bc-audience').querySelectorAll('.bc-chip')]
    .forEach((c) => c.classList.toggle('is-active', c === chip));
  $('bc-vendor-field').hidden = bcAudience !== 'vendor';
  disarmBroadcast();
  refreshBroadcastReach();
}

function disarmBroadcast() {
  if (!bcArmed) return;
  bcArmed = false;
  clearTimeout(bcArmTimer);
  $('bc-send').textContent = 'Send';
  $('bc-send').classList.remove('is-armed');
}

function broadcastError(msg) {
  const el = $('bc-error');
  el.textContent = msg;
  el.hidden = false;
  $('bc-ok').hidden = true;
}

/**
 * How many students the chosen audience currently matches.
 *
 * `bcReachSeq` is the whole reason this is not a plain await: picking three chips
 * quickly fires three requests whose responses can land in any order, and the
 * last ANSWER is not necessarily the last QUESTION. Only the newest sequence
 * number is allowed to write, so the number on screen always belongs to the chip
 * that is lit.
 */
async function refreshBroadcastReach() {
  const el = $('bc-reach');
  const seq = ++bcReachSeq;
  const audience = bcAudience;
  const vendorId = $('bc-vendor').value;
  if (audience === 'vendor' && !vendorId) { el.textContent = 'Pick a spot'; return; }

  el.textContent = 'Checking…';
  try {
    const q = new URLSearchParams({ audience });
    if (audience === 'vendor') q.set('vendorId', vendorId);
    const res = await authFetch(`/api/admin/broadcasts/reach?${q}`);
    if (seq !== bcReachSeq) return;                 // a later pick already won
    if (res.status === 403) { await denyAccess(); return; }
    if (!res.ok) { el.textContent = 'Audience unknown'; return; }
    const body = await res.json();
    if (seq !== bcReachSeq) return;
    const n = Number(body.reach) || 0;
    // "matches", not "reaches": see this section's header.
    el.textContent = n === 1 ? '1 student matches' : `${num(n)} students match`;
  } catch {
    if (seq === bcReachSeq) el.textContent = 'Audience unknown';
  }
}

async function onBroadcastSubmit(e) {
  e.preventDefault();
  const title = $('bc-title').value.trim();
  const body = $('bc-body').value.trim();
  const url = $('bc-url').value.trim();
  if (!title || !body) { broadcastError('Write a headline and a message first.'); return; }
  if (bcAudience === 'vendor' && !$('bc-vendor').value) { broadcastError('Pick which spot’s customers to message.'); return; }

  // Two taps, not a confirm() dialog: the audience count is on screen and the
  // armed button is next to it, so the second tap is made while looking at the
  // thing being confirmed. 6 seconds, then it forgets.
  if (!bcArmed) {
    bcArmed = true;
    bcToken = bcToken || `bc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    $('bc-send').textContent = 'Tap again to send';
    $('bc-send').classList.add('is-armed');
    clearTimeout(bcArmTimer);
    bcArmTimer = setTimeout(disarmBroadcast, 6000);
    return;
  }
  disarmBroadcast();

  $('bc-send').disabled = true;
  $('bc-error').hidden = true;
  $('bc-ok').hidden = true;
  try {
    const res = await authFetch('/api/admin/broadcasts', {
      method: 'POST',
      body: JSON.stringify({
        title,
        body,
        url: url || undefined,
        audience: bcAudience,
        vendorId: bcAudience === 'vendor' ? $('bc-vendor').value : undefined,
        requestId: bcToken,
      }),
    });
    if (res.status === 403) { await denyAccess(); return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { broadcastError(data.message || 'Couldn’t queue that broadcast.'); return; }

    const queued = Number(data.queued) || 0;
    const ok = $('bc-ok');
    ok.textContent = queued === 0
      ? 'Nobody matched that audience, so nothing went out.'
      : `Queued for ${num(queued)} student${queued === 1 ? '' : 's'}. It goes out over the next few minutes, skipping anyone who is over their limit for today.`;
    ok.hidden = false;
    // Cleared only on success, along with the token: a retry after a network
    // failure has to carry the SAME token or it queues the student body twice.
    bcToken = null;
    $('bc-title').value = '';
    $('bc-body').value = '';
    $('bc-url').value = '';
    // The counters are resynced directly rather than through onBroadcastInput,
    // which exists to react to TYPING and would hide the success line we just
    // wrote. Clearing the fields is not an edit the operator made.
    $('bc-title-count').textContent = '0/60';
    $('bc-body-count').textContent = '0/140';
    await loadBroadcasts();
  } catch {
    // Token deliberately KEPT, so tapping send again when the connection is back
    // cannot produce a second broadcast if the first request actually landed.
    broadcastError('No connection. Tap send again when you are back online.');
  } finally {
    $('bc-send').disabled = false;
  }
}

async function loadBroadcasts() {
  bcLoaded = true;
  const err = $('bc-history-error');
  try {
    const res = await authFetch('/api/admin/broadcasts');
    if (res.status === 403) { await denyAccess(); return; }
    if (!res.ok) throw new Error(String(res.status));
    const { broadcasts } = await res.json();
    err.hidden = true;
    renderBroadcasts(broadcasts ?? []);
  } catch {
    err.textContent = 'Couldn’t load recent broadcasts.';
    err.hidden = false;
  }
}

const BC_AUDIENCE_LABEL = {
  all: 'Everyone',
  spendable: 'Can redeem now',
  lapsed: 'Stopped coming',
  vendor: 'One spot',
};

/* ---------- deal requests from spots (migration-069) ----------
   A spot asked for one of its deals to reach every student. Approve is armed
   with a second tap (it addresses everybody, and a notification cannot be
   recalled); Deny opens a note under the row, which the spot receives verbatim
   in the email. The server decides under a row lock, so a second operator
   answering the same request at the same moment gets "already approved" rather
   than a second campaign or a second email. */

let drArmed = null;          // request id whose Approve is armed
let drArmTimer = null;

const DR_STATUS_LABEL = { pending: 'waiting', approved: 'approved', denied: 'denied', withdrawn: 'withdrawn' };

function runLabel(hours) {
  const h = Number(hours) || 0;
  if (h === 168) return 'a week';
  if (h > 0 && h % 24 === 0) return h === 24 ? '1 day' : `${h / 24} days`;
  return `${h} hours`;
}

async function loadDealRequests() {
  try {
    const res = await authFetch('/api/admin/deal-requests');
    if (res.status === 403) { await denyAccess(); return; }
    if (!res.ok) throw new Error(String(res.status));
    renderDealRequests(await res.json());
  } catch {
    $('dr-error').textContent = 'Couldn’t load deal requests.';
    $('dr-error').hidden = false;
  }
}

// Leaves #dr-error alone on purpose: onDealRequestTap reloads straight after
// writing the server's refusal there, and clearing it here would erase the one
// sentence that says why an Approve did not go through.
function renderDealRequests(data) {
  const badge = $('dr-badge');
  if (!data.available) {
    badge.hidden = true;
    $('dr-count').textContent = '';
    $('dr-pending').innerHTML = '<p class="muted">Deal requests need migration 069 in the database first.</p>';
    $('dr-decided').innerHTML = '';
    return;
  }
  const pending = data.pending ?? [];
  const decided = data.decided ?? [];
  badge.textContent = pending.length > 99 ? '99+' : String(pending.length);
  badge.hidden = pending.length === 0;
  $('dr-count').textContent = pending.length ? `${pending.length} waiting` : '';

  // Approve is refused server-side until the disclosing Privacy Policy is the
  // live one (src/lib/terms.js EVERYONE_DEALS_TERMS_VERSION); say so up front
  // rather than letting the operator find out from a 409.
  const policy = $('dr-policy');
  policy.textContent = 'Approving is switched off until the Privacy Policy update that discloses all-student deals is live. You can still deny.';
  policy.hidden = data.disclosed !== false;

  const audience = Number.isFinite(data.students) ? `${num(data.students)} students` : 'every student';
  // Every action, tab open and ↻ re-renders this list, so a deny note being
  // typed on ANOTHER row would be wiped. Carry the open note across.
  const openDeny = document.querySelector('#dr-pending .dr-deny:not([hidden])');
  const keep = openDeny
    ? { id: openDeny.closest('.dr-row')?.dataset.id, text: openDeny.querySelector('.dr-note')?.value ?? '' }
    : null;
  $('dr-pending').innerHTML = pending.length
    ? pending.map((r) => {
      const when = new Date(r.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
      const armed = drArmed === r.id;
      return `
      <div class="bc-row dr-row" data-id="${escapeHtml(r.id)}">
        <div class="bc-row-main">
          <p class="bc-row-title">${escapeHtml(r.title)}</p>
          <p class="bc-row-body">${escapeHtml(r.body)}</p>
          <p class="bc-row-meta">${escapeHtml(r.vendorName)}${r.vendorActive ? '' : ' (switched off)'} · runs ${runLabel(r.durationHours)} · to ${audience} · asked ${when}${r.requestedBy ? ` by ${escapeHtml(r.requestedBy)}` : ''}</p>
        </div>
        <div class="rv-actions">
          <button class="vr-save dr-approve${armed ? ' is-armed' : ''}" type="button" data-act="approve"${data.disclosed === false || !r.vendorActive ? ' disabled' : ''}>${armed ? 'Tap again to approve' : 'Approve'}</button>
          <button class="vr-cancel" type="button" data-act="deny-open">Deny</button>
        </div>
        <div class="dr-deny" hidden>
          <label class="vendor-edit-label" for="dr-note-${escapeHtml(r.id)}">Why not? <em class="nv-opt">(optional, the spot sees this)</em></label>
          <textarea id="dr-note-${escapeHtml(r.id)}" class="nv-input dr-note" maxlength="500" rows="3" placeholder="Say what would get it approved, for example a clearer offer or an end time."></textarea>
          <div class="dr-deny-actions">
            <button class="vr-cancel" type="button" data-act="deny-cancel">Cancel</button>
            <button class="vr-save" type="button" data-act="deny">Send denial</button>
          </div>
        </div>
      </div>`;
    }).join('')
    : '<p class="muted">No requests waiting.</p>';

  if (keep?.id) {
    const row = [...document.querySelectorAll('#dr-pending .dr-row')].find((el) => el.dataset.id === keep.id);
    if (row) {
      row.querySelector('.dr-deny').hidden = false;
      row.querySelector('.rv-actions').hidden = true;
      row.querySelector('.dr-note').value = keep.text;
    }
  }

  $('dr-decided').innerHTML = decided.length
    ? decided.map((r) => {
      const when = new Date(r.reviewedAt ?? r.createdAt).toLocaleDateString([], { month: 'short', day: 'numeric' });
      const live = r.status === 'approved' && r.deal?.live;
      const progress = r.status === 'approved' && r.deal
        ? ` · ${num(r.deal.sent)} of ${num(r.queued ?? 0)} sent${r.deal.cancelled ? ' · taken down' : (live ? ' · live' : ' · ended')}`
        : '';
      return `
      <div class="bc-row dr-row" data-id="${escapeHtml(r.id)}">
        <div class="bc-row-main">
          <p class="bc-row-title">${escapeHtml(r.title)}</p>
          <p class="bc-row-body">${escapeHtml(r.body)}</p>
          <p class="bc-row-meta">${escapeHtml(r.vendorName)} · <span class="bc-state is-${escapeHtml(r.status)}">${escapeHtml(DR_STATUS_LABEL[r.status] ?? r.status)}</span> ${when}${progress}</p>
          ${r.note ? `<p class="bc-row-meta">Note: ${escapeHtml(r.note)}</p>` : ''}
          ${live && !r.vendorActive ? '<p class="bc-row-meta"><span class="bc-state is-cancelled">spot switched off</span> · still sending until it ends or you take it down</p>' : ''}
        </div>
        ${live ? '<button class="vr-save" type="button" data-act="take-down">Take down</button>' : ''}
      </div>`;
    }).join('')
    : '<p class="muted">Nothing answered yet.</p>';
}

function disarmDealRequest() {
  drArmed = null;
  clearTimeout(drArmTimer);
  document.querySelectorAll('.dr-approve.is-armed').forEach((b) => {
    b.classList.remove('is-armed');
    b.textContent = 'Approve';
  });
}

function dealRequestResult(ok, msg) {
  $('dr-ok').hidden = !ok;
  $('dr-error').hidden = ok;
  (ok ? $('dr-ok') : $('dr-error')).textContent = msg;
}

/** Whether the vendor actually got the email, said plainly so a failure gets a phone call. */
function emailedLine(data) {
  return data.emailed
    ? ` The spot was emailed at ${data.emailTo}.`
    : ' The email to the spot did not go out, so let them know another way.';
}

async function onDealRequestTap(e) {
  const btn = e.target.closest('button[data-act]');
  if (!btn) return;
  const row = btn.closest('.dr-row');
  const id = row?.dataset.id;
  if (!id) return;
  const act = btn.dataset.act;

  if (act === 'deny-open' || act === 'deny-cancel') {
    disarmDealRequest();
    const open = act === 'deny-open';
    row.querySelector('.dr-deny').hidden = !open;
    row.querySelector('.rv-actions').hidden = open;
    if (open) row.querySelector('.dr-note').focus();
    return;
  }

  if (act === 'approve' && drArmed !== id) {
    disarmDealRequest();
    drArmed = id;
    btn.classList.add('is-armed');
    btn.textContent = 'Tap again to approve';
    drArmTimer = setTimeout(disarmDealRequest, 6000);
    return;
  }

  if (act === 'take-down'
      && !confirm('Take this deal down for every student?\n\nIt leaves every Deals list and nothing else is sent. Notifications already delivered stay delivered.')) return;

  const path = act === 'approve' ? 'approve' : act === 'deny' ? 'deny' : act === 'take-down' ? 'take-down' : null;
  if (!path) return;
  disarmDealRequest();
  row.querySelectorAll('button').forEach((b) => { b.disabled = true; });
  try {
    const note = act === 'deny' ? row.querySelector('.dr-note').value.trim() : undefined;
    const res = await authFetch(`/api/admin/deal-requests/${encodeURIComponent(id)}/${path}`, {
      method: 'POST',
      body: JSON.stringify(note ? { note } : {}),
    });
    if (res.status === 403) { await denyAccess(); return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      dealRequestResult(false, data.message || 'That didn’t go through.');
    } else if (act === 'approve') {
      dealRequestResult(true, `Approved. Queued for ${num(data.queued ?? 0)} students; notifications go out within each student’s limits and never overnight.${emailedLine(data)}`);
    } else if (act === 'deny') {
      dealRequestResult(true, `Denied. Nothing was sent to students.${emailedLine(data)}`);
    } else {
      dealRequestResult(true, 'Taken down. It has left every Deals list.');
    }
  } catch {
    dealRequestResult(false, 'No connection, try again.');
  } finally {
    await loadDealRequests();
  }
}

/* ---------- the Reviews tab (migration-066) ---------- */

let rvLoaded = false;   // false until the first open pays for the list
let rvReasons = ['abuse', 'spam', 'off_topic', 'personal_info', 'not_genuine'];
const RV_REASON_LABEL = {
  abuse: 'Abusive',
  spam: 'Spam',
  off_topic: 'Off-topic',
  personal_info: 'Personal information',
  not_genuine: 'Not a genuine visit',
};

function openReviewsView() {
  setView('reviews');
  loadAdminReviews();
}

async function loadAdminReviews() {
  rvLoaded = true;
  const err = $('rv-error');
  err.hidden = true;
  try {
    const q = $('rv-hidden-only').checked ? '?show=hidden' : '';
    const res = await authFetch(`/api/admin/reviews${q}`);
    if (res.status === 403) return denyAccess();
    const data = await res.json().catch(() => ({}));
    if (!res.ok) { err.textContent = data.message || 'Couldn’t load reviews.'; err.hidden = false; return; }
    if (!data.available) {
      $('rv-count').textContent = '';
      $('rv-list').innerHTML = '<p class="muted">Reviews need migration 066 in the database first.</p>';
      return;
    }
    if (Array.isArray(data.reasons) && data.reasons.length) rvReasons = data.reasons;
    renderAdminReviews(data.reviews ?? []);
  } catch {
    err.textContent = 'No connection, try again.';
    err.hidden = false;
  }
}

function renderAdminReviews(rows) {
  $('rv-count').textContent = rows.length ? `${rows.length} most recent` : '';
  if (!rows.length) {
    $('rv-list').innerHTML = `<p class="muted">${$('rv-hidden-only').checked ? 'No hidden reviews.' : 'No reviews yet.'}</p>`;
    return;
  }
  $('rv-list').innerHTML = rows.map((r) => {
    const spot = r.locationLabel ? `${r.vendorName ?? 'Unknown spot'} (${r.locationLabel})` : (r.vendorName ?? 'Unknown spot');
    const when = new Date(r.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const how = r.source === 'onsite' ? 'reviewed on site' : 'reviewed after a visit';
    const paid = r.pointsAwarded > 0 ? ` · paid ${num(r.pointsAwarded)} pts` : '';
    const hidden = r.hiddenAt
      ? `<p class="bc-row-meta"><span class="bc-state is-cancelled">hidden</span> · ${escapeHtml(RV_REASON_LABEL[r.hiddenReason] ?? r.hiddenReason ?? '')}${r.hiddenBy ? ` · by ${escapeHtml(r.hiddenBy)}` : ''}</p>`
      : '';
    const action = r.hiddenAt
      ? `<button class="vr-save rv-unhide" type="button" data-id="${escapeHtml(r.id)}">Unhide</button>`
      : `<span class="rv-actions">
          <select class="rv-reason" aria-label="Reason to hide this review">
            <option value="">Hide because…</option>
            ${rvReasons.map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(RV_REASON_LABEL[k] ?? k)}</option>`).join('')}
          </select>
          <button class="vr-save rv-hide" type="button" data-id="${escapeHtml(r.id)}">Hide</button>
        </span>`;
    return `
      <div class="bc-row${r.hiddenAt ? ' is-hidden' : ''}">
        <div class="bc-row-main">
          <p class="bc-row-title"><span class="rv-stars" aria-label="${r.rating} out of 5 stars">${'★'.repeat(r.rating)}${'☆'.repeat(5 - r.rating)}</span> ${escapeHtml(spot)}</p>
          ${r.body ? `<p class="bc-row-body rv-body">${escapeHtml(r.body)}</p>` : ''}
          <p class="bc-row-meta">${escapeHtml(r.authorName ?? 'Anonymous')} · ${escapeHtml(when)} · ${how}${paid}</p>
          ${hidden}
        </div>
        ${action}
      </div>`;
  }).join('');
}

async function onReviewListTap(e) {
  const hide = e.target.closest('.rv-hide');
  const unhide = e.target.closest('.rv-unhide');
  const btn = hide || unhide;
  if (!btn) return;
  const err = $('rv-error');
  err.hidden = true;
  let body = null;
  if (hide) {
    const reason = btn.parentElement.querySelector('.rv-reason')?.value;
    if (!reason) {
      err.textContent = 'Pick why this review breaks the rules first.';
      err.hidden = false;
      return;
    }
    body = JSON.stringify({ reason });
  }
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/reviews/${encodeURIComponent(btn.dataset.id)}/${hide ? 'hide' : 'unhide'}`, {
      method: 'POST',
      ...(body ? { body } : {}),
    });
    if (res.status === 403) { await denyAccess(); return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      err.textContent = data.message || 'Couldn’t change that review.';
      err.hidden = false;
    }
    await loadAdminReviews();
  } catch {
    err.textContent = 'No connection, try again.';
    err.hidden = false;
  } finally {
    btn.disabled = false;
  }
}

function renderBroadcasts(rows) {
  $('bc-history-count').textContent = rows.length ? `${rows.length} most recent` : '';
  if (!rows.length) {
    $('bc-history').innerHTML = '<p class="muted">Nothing sent yet.</p>';
    return;
  }
  $('bc-history').innerHTML = rows.map((b) => {
    const who = b.audience === 'vendor' && b.vendorName
      ? escapeHtml(b.vendorName)
      : (BC_AUDIENCE_LABEL[b.audience] ?? escapeHtml(b.audience));
    // "of N queued", because sent < queued is the NORMAL resting state, not a
    // failure: the difference is students whose own daily cap or quiet hours
    // kept them out, which is the system working.
    const progress = `${num(b.sent)} of ${num(b.queued)} sent`;
    const cancellable = b.status === 'queued' && b.sent < b.queued;
    return `
      <div class="bc-row">
        <div class="bc-row-main">
          <p class="bc-row-title">${escapeHtml(b.title)}</p>
          <p class="bc-row-body">${escapeHtml(b.body)}</p>
          <p class="bc-row-meta">${who} · ${progress} · <span class="bc-state is-${escapeHtml(b.status)}">${escapeHtml(b.status)}</span></p>
        </div>
        ${cancellable ? `<button class="vr-save bc-cancel" type="button" data-id="${escapeHtml(b.id)}">Stop</button>` : ''}
      </div>`;
  }).join('');
}

async function onBroadcastHistoryTap(e) {
  const btn = e.target.closest('.bc-cancel');
  if (!btn) return;
  // confirm() rather than a two-tap arm: this one is rare, and the thing worth
  // saying out loud is that stopping does not unsend.
  if (!confirm('Stop sending this broadcast?\n\nAnything already delivered stays delivered. A notification cannot be recalled.')) return;
  btn.disabled = true;
  try {
    const res = await authFetch(`/api/admin/broadcasts/${encodeURIComponent(btn.dataset.id)}/cancel`, { method: 'POST' });
    if (res.status === 403) { await denyAccess(); return; }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      $('bc-history-error').textContent = data.message || 'Couldn’t stop that broadcast.';
      $('bc-history-error').hidden = false;
    }
    await loadBroadcasts();
  } catch {
    $('bc-history-error').textContent = 'No connection, try again.';
    $('bc-history-error').hidden = false;
  } finally {
    btn.disabled = false;
  }
}
