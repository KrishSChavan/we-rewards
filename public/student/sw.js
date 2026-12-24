/* WeRewards — minimal service worker.
   Network-first with cache fallback for the app shell; API calls untouched. */

const CACHE = 'werewards-v113';   // v113: the tutorial's Earn highlight is a circle around the button (tour.js, app.js, styles.css; all precached)   // v112: the first-time tutorial. tour.js is new and precached, and index.html, app.js and styles.css changed with it, so without the bump an installed PWA's offline copy would load a page naming a script it does not have   // v111: app.js + styles.css, the iPad review fixes (App Review rejected 1.0 (2) under Guideline 4 on an iPad Air, whose window for an iPhone app is 375x667). Reward names on a spot and spot names on the Spots tab wrap to two lines before they ellipsise (app.js wraps the Spots row name in .spot-title so only the name is clamped), the spot screen's "Show in map" bar stops being sticky below 700px of height, the Rate sheet drops its decorative star there so Post review fits, and the landing's +75 pts sticker no longer sits on "YOUR FAVORITE SPOT". Both precached, so without the bump an installed PWA's offline copy keeps the cut-off names; nothing breaks either way (under a v110 styles.css the new span is plain inline text inside the old one-line .spot-name)   // v110: '/about' joins FOREIGN, and index.html changed: the hero's first sentence now says what WeRewards is, the footer gains About and Contact (/support), and the head's JSON-LD is split into top-level blocks with a WebPage node and a sameAs slot. /about is a new server-rendered page; this worker's scope is '/' and its navigation fallback is caches.match('/'), so without the FOREIGN entry an installed PWA would answer an offline or flaky load of /about with the STUDENT SHELL at that URL, the v82/v105 bug again. index.html is precached and production serves this worker verbatim, so the bump is also the only way an installed PWA's offline copy picks up the new landing copy   // v109: app.js + styles.css, the spots map on a laptop. Every OSM tile now carries referrerPolicy strict-origin-when-cross-origin, because the page's helmet no-referrer header left tile requests with no Referer and OSM answered each one with a 403 "Access blocked" tile; the map re-measures its zoom floor and pan wall when it is resized while open; and the pin sheet sits in the 34rem column on desktop widths. Both precached, so an installed PWA left on v108 keeps the blocked tiles in its offline fallback   // v108: app.js: the Spots tab's Recent filter reads the server's new 30-day `spotsRecent` flag instead of the Home row's 7-day `recent`, and its empty state says "30 days". Also the first bump since v107, so it carries every app.js/index.html/styles.css change shipped on staging since then (reviews, free items, the one-point rate, rank tiers, deal requests) to installed PWAs' offline fallback   // v107: app.js only: the native shell counts the tags it catches itself. A Universal Link never reaches the /t landing page, which is where a web tap is counted (nfc_taps, migration-065), so flushPendingTap now posts one beacon to /api/me/nfc-tap for a tag routeUniversalLink queued: after the spot resolved, and never for a ?spot= the page captured, since the page counted that one. app.js is precached and production serves this worker verbatim (serveTestSw's build-id suffix in server.js is off-production only), so this constant is the only signal an installed app gets that app.js changed; left on v106 a shell opens the spot and counts nothing, and the admin's NFC card undercounts exactly the taps that come from the app   // v106: '/t' and '/.well-known' join FOREIGN. /t and /t/<ref> are the NFC tag landing (a passive tag in a shop window holds https://we-rewards.com/t/<slug>, and the page the server renders there is what decides between the App Store, the install guide and the web app); /.well-known is Apple's app-site-association file. This worker's scope is '/' and its navigation fallback is caches.match('/'), so on a phone with the PWA installed an offline or flaky tag tap would have been answered with the STUDENT SHELL sitting at a /t/<slug> URL: the v82 and v105 bug, for a page that did not exist then, and the first navigation an Android WebAPK makes when it catches a tag is exactly that one. The bump is the load-bearing half: production serves this worker verbatim (serveTestSw's build-id suffix in server.js is off-production only), so this constant is the only signal an installed app gets that FOREIGN changed, and without it every already-installed phone keeps the old list. /tap.js, the landing's own script, is deliberately NOT foreign and is cached like any other script   // v105: '/support' joins FOREIGN. App Store Connect will not accept a build whose support URL 404s and a reviewer opens it cold, but this worker's scope is '/' and its navigation fallback is caches.match('/'), so on a phone with the PWA installed an offline or flaky load of /support was answered with the STUDENT SHELL sitting at that URL. Exactly the v82 bug, for a page that did not exist then. The bump is the load-bearing half: production serves this worker verbatim (serveTestSw's build-id suffix in server.js is off-production only), so this constant is the only signal an installed app gets that the FOREIGN rule changed, and without it every already-installed phone keeps the old list. Online installs were already fine (network-first), which is precisely why this would have shipped unnoticed and failed in review   // v104: Home's "Closest reward" card pages through the five nearest spots. app.js renders every page into the card (stacked, one shown) plus a right arrow that steps to the next spot and page dots on the kicker line; styles.css stacks the pages, draws the arrow and dots, and trims the gift circle and name size to pay for the arrow's column. Both precached: a v103 styles.css under v104 app.js would list all five pages down the screen at once   // v103: the bottom nav swaps History for Map. index.html moves #history out of #tab-track into an overlay (#history-screen) opened from a new Account row, and gives the nav a Map button (an action, no data-tab); app.js drops 'history' from TABS (Account becomes data-tab 2), opens/closes the History screen and shares the spot screen's slide and back-swipe with it, and openMaps() no longer window.open()s, which is what left an empty white page in installed apps after the maps app opened; styles.css styles the overlay, its back arrow and a neutral toast. All three precached: a v102 app.js under a v103 shell would read data-tab 2 as History and dispatch the Map button as setTab(NaN)   // v102: app.js only, a closing card's vertical borders are traded for padding before the fold (Chrome draws a 0-1px border as a whole pixel, so a folding 3px border parked at 1px and the card jumped 2px when hidden), and it is hidden on the height's transitionend instead of a timer   // v101: app.js only, the fold's end state is measured and corrected before it starts (the nearby opt-in, in block layout, folded 2px short and then jumped), and inside an overlay it folds against its own container rather than something outside (the deal opt-in measured the tab bar)   // v100: closing a card fades it, then folds its height and the gap it held so what is below slides up (collapseAway in app.js): the student email nudge, the nearby and deal-alert opt-ins, and the install banner (install-prompt.js takes it at init). app.js + install-prompt.js, both precached; a v99 install-prompt.js with a v100 app.js just keeps the old 300ms fade   // v99: styles.css only, the nudge bubble's tap area is a true 36px (it measured 33: the ::before was placed from inside the 1.5px ring), written as top/right/bottom/left longhands because esbuild ships an inset: calc() unlowered and Safari < 14.1 ignores inset   // v98: the nudge's ✕ moves from a column inside the card to a small bubble on its top-right corner (styles.css + an index.html comment), so the card keeps its one-line 59px layout on 360-375px phones instead of growing to 89px   // v97: the Home student-email nudge gets a ✕. index.html wraps it in #home-email-nudge-wrap with a sibling close button, styles.css moves the green card onto the wrapper, and app.js hides it per account (localStorage wr-email-nudge-dismissed:<user id>). A v96 shell with v97 JS would look up a wrapper that is not there and never show the nudge at all   // v96: fixes on top of the Home redesign. styles.css scopes the reward card's .hr-* rules under .home-reward (unscoped, they hard-clipped every History row) and darkens the light-theme ready green to pass contrast; app.js repaints the card bars and the reward card on a balance push, opens the reward's own redeem sheet from Home's Redeem, and words the email bonus as community points; index.html gains the checklist lead's id. All three precached, so an installed PWA left on v95 keeps the broken History rows   // v95: the Home redesign (home-redesign branch). index.html gained the student-email nudge, the rewards-ready / closest-reward card and the first-visit checklist; app.js builds them and the per-reward progress bars on the spot cards; styles.css carries the new palette. All three are precached, so without this bump an installed PWA pairs the new markup with the old app.js and the new Home sections never get wired up   // v94: sw.js only — notificationclick now has a THIRD route. A deal (/?deal=) opens the deals list and a nearby alert (/?spot=) opens that spot, as before, but a push with NEITHER — a generic reminder (migration-060) or an operator broadcast sent without a link (migration-061) — now focuses the app and opens nothing, instead of falling to the deals default. Only an ALREADY-OPEN tab showed the bug: openWindow('/') lands on Home correctly, while a focused tab was handed 'open-deals' and opened a list of vendor offers over an announcement that had nothing to do with them. Worth the bump on its own because broadcasts are the first notification an operator composes by hand, and the linkless case is the default one   // v93: app.js only — the 'balance' socket listener no longer drops a push that carries no vendorId, so an earn that belongs to no spot repaints Home immediately instead of waiting for the next reconnect or home load: pushCommunityBalance() and the email-link bonus in src/routes/student.js, the operator's Give in src/routes/admin.js, and the merge's { refresh: true }. v92 shipped the both-sides invite bonus (migration-058) that makes those pushes common, so leaving an installed PWA on v92 keeps exactly the students who invite a friend watching a counter that never moves. Offline is where a skipped bump bites: the catch below matches with ignoreSearch and Cache.match returns the first-INSERTED entry, which is the bare '/app.js' precached under v92 — and production serves this worker verbatim (serveTestSw's build-id suffix in server.js is off-production only), so this constant is the only signal there is. Online PWAs are unaffected — network-first, and versionAssets re-stamps ?v=<hash>
// v92: the invite bonus is paid to BOTH sides at signup (migration-058), so the Invite button no longer says "when they buy something" and History labels a referrer payout "A friend joined with your invite". app.js only, but an installed PWA left on v91 keeps telling students their bonus is waiting on a purchase that is no longer part of the deal — which is the one thing the change was made to stop
// v91: two things. Sign in always shows Google's account chooser (prompt=select_account), so signing out and back in can reach a DIFFERENT account on the same device instead of silently re-entering the last one; and the link-email code screen now says to check spam, which is the likeliest and quietest way that flow fails. app.js + index.html + styles.css, so skipping this bump leaves installed PWAs on the old shell — precisely where someone juggling a personal and a student account is stuck
// v87: a visit lands in the RECENT SPOTS row on the socket push that carries it, instead of waiting for the next /balances refetch — and a spot visited for the first time ever pops a "New spot unlocked" pill. app.js and styles.css (the pill's third colour), both precached: without this bump an installed PWA keeps the old handlers and never asks for the flags, and an installed PWA that somehow got the new JS would paint the new pill with no background at all
// v85: the ambassador QR sheet (migration-053). index.html gained the Account button and the sheet markup, and app.js/styles.css gained everything behind them — all three are precached, so without this bump an installed PWA keeps the old shell and an ambassador sees no button at all while the server happily answers /api/me/ambassador
// v83: the app boots on a browser with site data blocked. Reading localStorage there THROWS rather than returning null, and the theme read in boot() was the one unguarded call left — so the whole app died and told the student "Couldn't reach WeRewards. Check your connection and try again." on a perfectly good connection
// v82: the server-rendered public pages (/spots, /spots/<slug>, /how-it-works, /faq) and the two crawler files (/robots.txt, /sitemap.xml) join FOREIGN. This worker's scope is '/', so without it an installed PWA answered a navigation to any of them from cache, and an offline one with the student shell sitting at a /spots/<slug> URL. Those pages exist to be crawled and shared, so they must always come from the server
// v81: this worker stops answering for the other apps on the origin. Its scope is '/', so /terminal, /admin, /scan, /join, /legal and /unsubscribe all sat inside it, and an offline navigation to any of them was answered with the student shell
// v80: the iOS install guide's bouncing arrow moved from the middle of Safari's bottom bar to its right end — over the menu that actually holds Add to Home Screen — and the home install banner now asks for the download in as many words instead of naming the payoff
// v77: installing is a button, not a lesson — Chromium installs outright from the Home card or the Account row, iPhone gets an arrow pointing at Safari's real Share button instead of a numbered sheet, the card is permanent (dismissible for 14 days) rather than a one-off first-points nudge, and the automatic triggers now only fire where a one-tap install actually exists
// v76: the Chromium install prompt waits for the student's next tap instead of firing from a timer (Chrome refuses prompt() without a user gesture, so every automatic nudge had been a crash report that also burned a lifetime-cap slot); boot names the step when /api/public-config can't be reached, and retries it once
// v75: map pins are never translucent — the zero-balance dimming is gone and focus is a scale-up alone, so an unfocused pin is the same size and strength as its neighbours
// v74: nearby-spot notifications (migration-051) — a local showNotification when the student dwells near somewhere they've never earned, its own tag family so it can't replace an unread deal, and /?spot=<id> deep links open that spot
// v73: a printed banner's QR (/r/<code>) is passed through instead of cached, and ?qr= is stashed at boot so a signup through that poster can be credited (app.js + sw.js)
// v71: the Deal emails row only appears when the deployment can actually send mail (/api/public-config emailEnabled). A switch that cannot do anything reads as a promise.
// v68: Home's search field is gone (the Spots tab owns searching) and the heading it shared a row with is now a two-item menu — Recent spots / Recommended; addresses render title-cased with E/W/N/S for the compass words
// v66: Spots tab gained a "Pick a random spot" button under the search box — draws from shownSpots(), the same filter+search pipeline the list itself renders
// v65: the Spots filter is a sheet, not a select — the list picker now combines with cuisine and price chips (migration-042), and the chips are built from the tags the loaded spots actually carry rather than a list shipped here
// v63: the earn actions are ranked — earn code keeps a full-width row, receipt and invite share the one beneath it (receipt takes the whole row when there is no invite)
// v62: the three earn buttons are one row of icon tiles; each button's explanatory line now lives in the sheet it opens (invite's, being live state with no sheet, moved to the aria-label)
// v61: boot names the script that didn't load instead of dying on it; the boot guard recognises more engines' wording for a parse failure (app.js + boot-guard.js)
// v60: Activity filters by spot (a chip row built from the rows that arrived) and pages back 30 days at a time with "Load older"
// v59: the map entry point is a labelled "Map 🗺️" pill; a spot's screen gets a pinned "Show in map" bar that opens the map on that spot's pin
// v58: Spots tab (searchable directory + saved spots); Home carousel is Recent spots / Recommended; #vendor moved out of the tab track to an overlay so it slides in over any tab
// v51: receipt scans go through the AI reader (forgery check + extraction), tesseract as fallback
// v49: each spot shows its earn rate (card, spot screen, map pin); browser tab favicon
// v48: bundles lowered to ES2017 for old Safari; supabase-js self-hosted off the CDN; boot guard added
// v47: vendor email+password sign-in on the landing page (dual-role accounts, migration-035)
// v46: server-without-push-keys gets an honest fail note (was "reload and try again"); subscribePush guards the null key
// v45: app icons redrawn in Archivo — REWARDS in accent under the WE, thin accent border, no rule
// v44: app icons redrawn — REWARDS set under the WE
// v43: no silent enable failures (key-fetch retries, vapid-null note, sw-ready timeout, PATCH checked); load no longer re-subscribes an opted-out student
// v42: toggle-off keeps the browser subscription (unsubscribe→resubscribe race froze the switch)
// v41: a failed turn-on says why at the switch (dismissed/quieted permission prompt)
// v40: permission asked inside the gesture; switch reports only confirmed state
// v39: deals moved into the rewards hub; push subscription self-heals
// v38: push re-subscribes when the server's VAPID key has changed
// Leaflet's own images are NOT precached: the map uses divIcon pins and no layers
// control, so nothing ever requests them. The OSM tiles aren't either — they're
// cross-origin, and the fetch handler below hands those straight to the network.
// '/supabase.js' is precached now that it is served from this origin instead of
// jsDelivr (see scripts/build-client.js). It was never cacheable before: the
// fetch handler below skips cross-origin requests, so an offline launch used to
// find the shell in cache and then fail on the CDN.
// '/posthog.js' and '/analytics.js' are precached for the same reason every
// other script the shell loads is: the fetch handler below is network-first,
// so an offline launch answers from here or not at all. analytics.js is the
// load-bearing one — app.js calls Analytics.identify() and Analytics.reset()
// unguarded, exactly as it calls InstallPrompt, so that file has to be as
// reliable as install-prompt.js is. posthog.js is much the larger entry
// (~200 KB gzipped) but costs nothing extra in practice: the page requests it
// on this same load anyway, so install() is filling from the HTTP cache.
const SHELL = ['/', '/boot-guard.js', '/theme-init.js', '/no-zoom.js', '/styles.css', '/supabase.js', '/app.js', '/qrcode.js', '/jsQR.js', '/leaflet/leaflet.js', '/leaflet/leaflet.css', '/install-prompt.js', '/tour.js', '/posthog.js', '/analytics.js', '/manifest.json', '/icons/icon-192.png', '/icons/icon-512.png'];

/* Paths this worker must never answer for. It registers as '/sw.js' (app.js), so
   its scope is the WHOLE ORIGIN and every other app on we-rewards.com sits inside
   it. Online that is invisible — the fetch below is network-first, so the real page
   still arrives and the only cost is a wasted cache entry. Offline it is wrong: the
   catch falls back to caches.match('/'), which is the STUDENT shell, so a vendor
   opening the /terminal/ link in their approval email would get the student app
   sitting at a /terminal/ URL.

   /terminal, /admin and /scan each register a worker at their own, narrower scope,
   and the longest matching scope wins — but only on a device where those apps are
   installed. On a phone that has just the student app, this worker is the only one
   there is. /join, /legal, /unsubscribe and /support ship no worker at all; the
   server renders them. Passing them through costs the student nothing: none of
   them is in SHELL, and app.js only ever reaches /legal as a target="_blank"
   navigation.

   /t and /t/<ref> are the NFC tag landing (v106): a passive tag in a shop window
   holds https://we-rewards.com/t/<slug>, and the page the server renders there is
   what decides between the App Store, the install guide and the web app, so it
   must always come from the server. An installed PWA that is offline, or on a
   flaky connection, would otherwise answer a tag tap with the student shell
   sitting at a /t/<slug> URL: the v82 and v105 bug again, for a page that did
   not exist then. /.well-known is Apple's: the app-site-association file behind
   the Universal Links that send a tag tap into the native app. Apple's CDN reads
   it rather than the phone, but it is the server's file and no cached copy of it
   could ever be right. /tap.js, the landing page's own script, is deliberately
   NOT in this list: it is a script like any other and is cached like one.

   The mount itself matches as well as everything under it, because server.js answers
   both '/terminal' and '/terminal/'. That trailing (?:\/|$) is also what keeps 't'
   from matching /terminal or /tap.js. */
const FOREIGN = /^\/(?:t|terminal|admin|scan|join|legal|unsubscribe|spots|how-it-works|faq|about|support|robots\.txt|sitemap\.xml|\.well-known)(?:\/|$)/;

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      // Scope cleanup to this app's own cache family. CacheStorage is shared per
      // origin, so deleting every non-current cache would wipe the /admin PWA's
      // cache ('werewards-admin-*'), which lives here too. Only prune old
      // 'werewards-v*' versions.
      .then((keys) => Promise.all(
        keys.filter((k) => k.startsWith('werewards-v') && k !== CACHE).map((k) => caches.delete(k))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== location.origin) return;   // CDNs manage their own caching
  if (url.pathname.startsWith('/api/')) return;       // live data must never be stale
  // A poster QR resolve (migration-050). Two separate reasons, either one fatal:
  // a cached copy would stop the scan ever reaching the server, so the traffic
  // numbers would flatten out the moment a student installed the app — and the
  // response is a redirect, which for a navigation request arrives here as an
  // opaqueredirect that Cache.put rejects on, unhandled, below.
  if (url.pathname.startsWith('/r/')) return;
  if (FOREIGN.test(url.pathname)) return;         // another app's page, or the server's — see FOREIGN
  if (url.pathname.startsWith('/socket.io/')) return; // let the realtime transport pass through

  e.respondWith(
    fetch(e.request)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(e.request, copy));
        return res;
      })
      // ignoreSearch matters: server.js stamps every local .js/.css reference
      // with ?v=<content-hash>, and Cache.match compares full URLs — so without
      // it the precached bare paths above can NEVER satisfy a page request and
      // a first-visit-then-offline load finds nothing.
      // The '/' fallback is for navigations only: answering a missing script or
      // stylesheet with the HTML document gives the browser HTML bytes to parse
      // as JavaScript, which is worse than a clean failure.
      .catch(() => caches.match(e.request, { ignoreSearch: true }).then((hit) => (
        hit || (e.request.mode === 'navigate' ? caches.match('/') : Response.error())
      )))
  );
});

/* ---------- vendor deals (migration-032) ----------
   Payload: { title, body, url, icon?, tag, count }. The server has already done
   the hard part — the campaign worker guarantees a student can never be sent
   two of these close together, and bundles whatever several vendors queued at
   once into ONE payload. See src/lib/campaigns.js.

   `tag` is the belt-and-braces half of that: a notification with the same tag
   REPLACES the one already in the shade instead of stacking beside it, and
   renotify:false means the replacement is silent. So even if something ever
   did slip past the server-side throttle (a second dyno, a clock skew, a
   retried delivery), the student's phone still shows exactly one WeRewards
   notification and only the first one made a sound. */
self.addEventListener('push', (e) => {
  let d = {};
  try { d = e.data?.json() ?? {}; } catch { /* non-JSON payload — show defaults */ }
  e.waitUntil(self.registration.showNotification(d.title || 'WeRewards', {
    body: d.body || '',
    icon: d.icon || '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    tag: d.tag || 'wr-deals',
    renotify: false,
    data: { url: d.url || '/?deals=1' },
  }));
});

// Focus an open app if there is one (and route it to the deal), otherwise open
// a fresh window at the deep link.
self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/?deals=1';
  // Two kinds of notification arrive here now. A nearby-spot one (migration-051)
  // points at /?spot=<vendorId> and wants that spot's own screen; everything
  // else is a deal and wants the deals list. The message type is what tells
  // app.js which, since a focused tab is handed the target rather than being
  // navigated to it.
  // THREE kinds now, not two. A deal points at /?deal=<id> and wants the deals
  // list; a nearby alert points at /?spot=<id> and wants that spot's screen; and
  // since migration-060/061 there are notifications with NEITHER — a generic
  // reminder, and an operator broadcast the operator chose not to give a link.
  //
  // Those used to fall to the deals default, which is wrong in a way only an
  // already-open tab shows: openWindow('/') lands on Home correctly, but a
  // FOCUSED tab was handed 'open-deals' and opened the deals sheet over it. The
  // student tapped an announcement about new spots and got a list of vendor
  // offers that said nothing about it. app.js ignores a type it does not know,
  // so a neutral one focuses the app and opens nothing.
  let type = 'focus';
  try {
    const q = new URL(url, self.location.origin).searchParams;
    if (q.get('spot')) type = 'open-spot';
    else if (q.has('deal') || q.has('deals')) type = 'open-deals';
  } catch { /* unparseable target — just focus the app */ }
  e.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list) => {
      const hit = list.find((c) => new URL(c.url).origin === self.location.origin);
      if (hit) {
        // A focused tab won't re-navigate, so hand it the target instead and
        // let app.js open the right sheet.
        hit.postMessage({ type, url });
        return hit.focus();
      }
      return clients.openWindow(url);
    })
  );
});
