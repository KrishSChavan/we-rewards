# WeRewards

Per-vendor points rewards for local eateries. Student PWA + vendor terminal, one Express app.

## Architecture

- **`/`** — student PWA (rotating identity code, balances, redeem)
- **`/terminal`** — vendor terminal web app (one SCAN tab: the code's own shape
  routes it to award or redeem, big buttons, stats)
- **`/admin`** — operator dashboard (platform analytics + error log + vendor
  applications; `ADMIN_EMAILS`-gated)
- **`/join`** — public vendor application page; applications land in the admin
  dashboard's Applications tab for accept/reject
- **`/api/me/*`** — student endpoints (Supabase JWT auth)
- **`/api/vendor/*`** — vendor endpoints (Supabase JWT + `vendor_staff` link)
- **`/api/admin/*`** — operator endpoints (Supabase JWT + `ADMIN_EMAILS` allow-list)
- **`/api/apply`** — public vendor-application submit (unauthenticated, tightly
  rate-limited)
- **Supabase** — auth, Postgres, RLS for client reads; all writes go through
  server-side RPCs (`award_points`, `redeem_by_code`) which are atomic.

## Security model (server-enforced)

- **Service-only RPCs.** `award_points`, `create_earn_code`, `create_redeem_code`,
  and `redeem_by_code` are `SECURITY DEFINER` and have `EXECUTE` **revoked** from
  `anon`/`authenticated` (migration-007) — only the server's `service_role` key
  can call them, so a signed-in client can't mint points directly.
- **Staff PIN, server-side.** Redeem + item management require a PIN. `verify-pin`
  mints a session token stored in `vendor_pin_sessions`; the server checks it
  (`X-Vendor-Pin` header) on those routes — the gate is not just UI.
- **Rate limiting + headers.** `express-rate-limit` caps brute-force surfaces
  (the 4-digit PIN especially); `helmet` sets a strict CSP + security headers.
  On top of the per-IP limit, wrong PINs also lock the vendor **per-vendor**
  after 5 failures (migration-020), so an attacker can't rotate IPs to keep guessing.
- **Award limits.** A single award is hard-capped at **$200** server-side (no
  daily cap, no PIN bypass), and awards are **idempotent** on a client token
  (migration-019) so a retried award after a dropped response can't double-award.
- **Keys.** The browser only ever gets the public anon/publishable key (RLS
  protects reads). The `service_role`/secret key is server-only — never shipped.

**Code security model:** the student shows a 6-digit identity code
(server-generated, unique among all live codes,
~5-min TTL, refreshed client-side). Redemption codes are 4 digits, unique
among all live codes, and
single-use — consumed atomically on redeem (`redeem_by_code`) and freed for
reuse afterward, 120s expiry. The server computes points from the vendor's own
config — the terminal never sends a point value.

## Setup

1. Create a Supabase project → SQL Editor → run `supabase/schema.sql`, then
   `supabase/migration-002.sql` through `supabase/migration-021.sql` in order.
   (migration-007 locks down the RPCs and adds the PIN-session table — required;
   migration-010 adds the void/refund RPC; migration-011 lets account deletion
   anonymize a student's transactions instead of being blocked by them;
   migration-012 switches the quick-amount buttons to a fixed dollar amount;
   migration-013 adds the `error_logs` table behind the `/admin` dashboard;
   migration-014 switches earn codes to 6 numeric digits;
   migration-015 adds the vendor address + geocoded lat/lng for the map card;
   migration-016 adds the vendor logo column;
   migration-017 lets an admin hard-delete a vendor by anonymizing its
   transactions instead of being blocked by them;
   migration-018 adds `vendor_applications` (the public `/join` queue) and
   `push_subscriptions` (admin web-push alerts);
   migration-019 adds award idempotency (`transactions.client_token`) so a
   retried award can't double-award — replaces `award_points` with a 5-arg
   version, so re-run the migration-007 grants it carries;
   migration-020 adds the per-vendor staff-PIN lockout
   (`vendors.failed_pin_attempts` / `pin_locked_until` + `record_pin_result`);
   migration-021 adds error-log retention (`prune_error_logs` + a daily pg_cron
   job) — if pg_cron isn't enabled it just raises a NOTICE, so enable pg_cron and
   re-run its final `DO` block to schedule the daily prune.)
2. Enable Google sign-in (for students):
   - Google Cloud Console → create an OAuth 2.0 Client ID (Web application)
   - Authorized redirect URI: `https://YOUR_PROJECT.supabase.co/auth/v1/callback`
   - Supabase → Authentication → Providers → Google → paste Client ID + Secret
   - Supabase → Authentication → URL Configuration → set Site URL to where the app runs
     (`https://we-rewards.com` in prod, `http://localhost:3000` in dev) — OAuth
     redirects go there
3. `cp .env.example .env` and fill in the keys. Set `ADMIN_EMAILS` to the
   Google account(s) allowed into the `/admin` dashboard, and add these to
   Supabase → Authentication → URL Configuration → Redirect URLs so sign-in
   returns to the right place:
   `https://we-rewards.com/**`, `http://localhost:3000/**`.
4. `npm install && npm run dev`
5. Onboard your first vendor — either point them at the public `/join` page
   and accept the application from the `/admin` **Applications** tab, or run
   the CLI directly:
   ```
   npm run onboard -- --name "Local Eats" --slug local-eats \
     --email owner@example.com --password TempPass123! --pin 4321
   ```
6. Add that vendor's rewards rows in the Supabase table editor
   (`rewards`: vendor_id, title, cost_in_points).
7. (Optional) Web-push alerts for new vendor applications and logged errors: run
   `npx web-push generate-vapid-keys`, put the keys in `.env`
   (`VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT`), then click
   **🔔 Turn on alerts** in the `/admin` topbar and allow notifications. Once
   connected, that control becomes **🔔 Test alerts** for an end-to-end check.
   With no keys set, the dashboard reports alerts unavailable and everything
   else works.
8. (Recommended) Receipt forgery checking: get a key at
   [aistudio.google.com/apikey](https://aistudio.google.com/apikey), put it in
   `.env` as `GEMINI_API_KEY`, then verify it before you rely on it:
   ```
   npm run check:gemini                 # key + model + endpoint round trip
   npm run check:gemini -- receipt.jpg  # ...and read an actual receipt photo
   ```
   See **Receipt scanning** below for what this does and doesn't change.
9. (Optional) Product analytics: create a project at
   [posthog.com](https://posthog.com), copy the **Project API Key** (`phc_…`)
   from Settings → Project into `.env` as `POSTHOG_API_KEY`, and set
   `POSTHOG_HOST=https://eu.i.posthog.com` if the project is on EU. Then:
   ```
   npm run check:posthog          # config, then send one real test event
   npm run check:posthog -- --dry # config and payload only, send nothing
   ```
   With no key set, `client_events` still records everything and nothing else
   changes. See **Product analytics (PostHog)** below.

## Point math

- Rate: **1 point per $1 at every vendor** since migration-068. The column
  `vendors.points_per_dollar` is still what every earn path multiplies by, and a
  CHECK (`vendors_points_per_dollar_is_one`) holds it at 1. Vendors used to pick
  their own (0.5 to 1000); see **One earning rate** below.
- Quick-amount buttons (shown once the terminal's SCAN tab resolves a customer)
  award `floor(amount × ratio)`
  from a fixed dollar `amount` per button (edited in SETTINGS) — derived at request
  time.
- Exact entry awards `floor(amount × ratio)`. Always floor, never round up.
- The base award is then multiplied by the customer's **tier multiplier**
  (1x / 1.5x / 2x, see below) and floored to whole points.
- Every earn also mints **50%** of the awarded points (10% before migration-068)
  into the student's community balance, rounded down, capped at 200 a day.

## One earning rate (migration-068)

Students could not compare spots when "150 points" meant $15 of lunch at one and
$150 at the next, so every vendor now earns at $1 = 1 point and the vendor's
Settings, the operator's vendor dialog and `onboard --ratio` no longer set it.
The ITEMS form instead asks what an item **sells for** and fills "Points to
redeem" with 4× the whole-dollar price (`suggestedItemPoints`, mirrored in
`public/vendor/terminal.js`): buy it four times, the fifth is free. Whole
dollars because earning floors, so a $4.99 coffee earns 4 and 4 × 4 = 16 is what
four of them really earn. The vendor can type any point price instead; the
price is saved as `rewards.item_price_cents` and priced from nowhere else. /join
and the operator's "Add vendor" first item ask the same question.

The migration converted every vendor that was off 1, dividing by its old rate so
each student kept the same progress: item prices `round(cost / rate)` (never
below 1; free and visits-only items untouched), balances `ceil(earned / rate)`,
except points a student had **moved in from community points**, which stay 1:1
because community points were not rescaled. History keeps its old numbers.
Shared purses were **rebased**: `pool_leave` and `pool_settlement` read history
since `pool_joined_at`, so each location's share was recomputed once, converted,
written as one `pool_moves` 'join' row, and `pool_joined_at` moved to the
conversion (the operator's pool view now says "joined" with that date). Every
changed value is in `rate_conversion_068`. Apply it **before** deploying the
server that ships with it, while the tills are quiet.

## Engagement tiers (earn multipliers)

`src/lib/tiers.js` scores each student's last 30 days of earn transactions
0–1000 from three balanced parts — breadth (% of vendors visited), depth
(vendors they revisit + visit frequency), and spend (capped volume +
meal-sized tickets). A linear blend keeps a floor for one-dimensional
customers; a geometric blend only pays out when all three are strong, so
looping through vendors beats whaling one. Anti-farming: visits count once
per vendor per day, and each visit credits at most $30 of spend.

The tier is a **rank**, not a fixed score (since 2026-10-18; it used to be
350 → 1.5x and 700 → 2x). Breadth and the revisit target both grow with the
vendor list, so a fixed bar got harder with every spot that joined:

- Top 50% of students → **1.5x**
- Top 10% → **2x**
- Everyone else, and anyone with a score of 0 → **1x** (1 point per $1)

"Students" means every profile, including the ones who have never scanned,
so while few students are active, one visit puts you in the top 10%. That
was chosen knowingly. Ranks round up (with 87 students the top 10% is 9
places) and ties go up. A score of 0 is never ranked: with every signup in
the pool and ties going up, every zero would otherwise tie into 2x. The rule
is `rankTier()` in `src/lib/tiers.js`.

Each student's own score is computed live per request (no cron): the home
screen shows the rank as the tier bar (`GET /api/me/tier`), the terminal shows
the customer's multiplier on scan, and `/api/vendor/award` applies it
server-side (`base × multiplier`, tier computed before the purchase lands so a
transaction can't bump its own multiplier). The scores it is ranked against
come from `tierRankingCache` (2 minutes), which re-reads every earn of the
last 30 days. The cutoffs and score targets are constants at the top of
`src/lib/tiers.js`.

All source data lives in the `transactions` table (what happened, dollar
amount, points, the student, the vendor, the date). Each computed score is
also snapshotted to `user_scores` (score, tier, multiplier, B/L/S
components, visit + spend aggregates) so analytics can read scores straight
from the DB. `profiles.revisits` is a lifetime counter: +1 the first time a
student earns at a vendor on a new day after a previous visit — incremented
inside `award_points` atomically, backfilled by migration-005.

## Recommended spots (migration-048)

Home's carousel has two modes. **Recent spots** is anywhere the student has been
in the last seven days; **Recommended** is the fallback when there is nothing
recent, which is every new signup and anyone back from a break — and it is what
the heading's menu switches to on demand.

Recommended answers *"where should I go next"*, so it is built from three rules,
and the first one is the reason the rest exist:

1. **Nowhere they have already been.** Everywhere the student has ever bought,
   redeemed, or scanned a visit is out before anything is picked. Handing a
   regular the five spots they visit most, under a heading that promises
   something new, is the failure mode this exists to avoid.
2. **The visit ranking leads.** What is left is ordered by
   `top_vendors_by_visits()` — distinct `(student, day)` pairs over 30 days, so a
   regular who buys coffee three times on Tuesday contributes one visit, not
   three. The server caches a pool of the top 25 (`RECOMMENDED_LIMIT`) rather
   than exactly five, because a student who has been to four of the top five
   would otherwise be left with a row of one.
3. **Newer spots trickle in.** Up to two of the five cards are reserved for spots
   that would not otherwise make the row, won by a per-spot dice whose odds
   **halve every 14 days** and reach zero at 60. A place that opened today is
   certain; one from last month is a long shot. Winners take the 2nd and 4th
   cards, so the row still opens on a proven spot.

The dice is `hash01(student, spot, day)`, not `Math.random()`. Three consequences,
all deliberate: the row cannot reshuffle between socket pushes while a student is
looking at it; different students see different newcomers on the same morning, so
a new spot is spread across the student body rather than spiked at it; and the
draw is redone at midnight, so a spot that missed today gets another go tomorrow.

**Five is a hard cap and the row is allowed to be shorter.** A student with two
spots left untried sees two — padding it with places they already go would undo
rule 1. Only when they have visited *everything* does it fall back to the plain
ranking, because a row of nothing is worse than a re-run of the classics.

The Spots tab's **Top** filter is deliberately *not* this list. It is the same
ranking for everybody, a student's own regulars included — a fact about the town
rather than advice to one person.

`student_visited_vendor_ids()` is a SQL function rather than a query in Node for
one specific reason: "ever been" is the only all-time per-student read in the app,
and `config.toml` caps PostgREST at `max_rows = 1000`. An unpaginated all-time
pull over `transactions` truncates there silently, and a heavy student's oldest
spots would read back as never-visited and be recommended to them forever. It
unions `transactions` (`earn`/`redeem`; a `community_transfer` happens in-app, not
at a counter) with `punch_cards` **existence** — not `punches > 0`, because
redeeming a visits-priced reward assigns that counter back to zero.

Without the migration applied the endpoint still answers: `visited` falls back to
the punch cards and recent transactions already in hand, which under-claims, so
the worst case is recommending somewhere they last went months ago.

## Receipt scanning

`POST /api/me/receipt` takes a photo of a paper receipt and awards the same
points a counter award would. Everything the claim depends on — which vendor,
how much, when — is decided **server-side**; nothing the client sends is
trusted, or the endpoint would be a points printer for anyone with `curl`.

Two readers, tried in order:

| | Reader | Reads text | Detects forgery |
|---|---|---|---|
| 1 | **Gemini** (`src/lib/gemini-receipt.js`), when `GEMINI_API_KEY` is set | ✅ structured fields + a transcription | ✅ |
| 2 | **tesseract** (`src/lib/ocr.js`), in-process wasm | ✅ transcription only | ❌ |

Reader 2 runs **only** when reader 1 couldn't be reached at all: no key, quota
exhausted (`429`), timeout, network error, or a response that didn't parse.
Those all resolve to `null`, which is the route's cue to fall through.

A **forgery verdict is not a failure** and is never retried through tesseract —
that would launder the rejection, since tesseract cannot tell a photographed
receipt from a photographed screen and would simply pay out. It rejects with
`RECEIPT_NOT_GENUINE`, and only above a confidence threshold
(`RECEIPT_FAKE_MIN_CONFIDENCE`, 0.7): real receipts are creased, faded, and
badly lit, and calling an honest student a forger is the worse error.

Field by field, the route takes Gemini's structured value and falls back to
regexing its transcription (`src/lib/receipt.js`) for anything it left null — so
a model that reads four fields and fluffs the fifth still lands the claim.
**The vendor is the exception**: Gemini's `vendor_name` is only ever a hint fed
into `matchVendor()` against the active-vendor table, so a hallucinated or
attacker-planted name can fail to match but can never mint a match.

Two failure modes worth knowing about, because both are otherwise invisible:

- **A bad key or model id fails silently.** Receipts keep scanning via
  tesseract; the only thing lost is the forgery check. Run
  `npm run check:gemini` to confirm the round trip, and watch the boot log line
  that names the active reader.
- **Exhausted quota would cost every upload the full timeout** before falling
  back, so a `429` opens a 5-minute circuit breaker and later scans skip
  straight to tesseract. Breaker transitions log `[gemini] pausing…` — never the
  image or the text.

The whole request is budgeted under Heroku's 30s H12 cutoff
(`RECEIPT_DEADLINE_MS`): whatever the AI pass doesn't spend is handed to
tesseract as its job timeout, so a slow AI call plus a fallback still answers.

Privacy: the photo is held in memory for one request and never written to disk,
the DB, or a log. With a key set it is POSTed to Google for that request —
disclosed in Privacy Policy §2.10 and §4.

## Vendor analytics

`GET /api/vendor/analytics` (PIN-gated) aggregates the vendor's last 30 days of
transactions server-side into today / 7-day / 30-day totals (points awarded &
redeemed, revenue, redemptions, unique + returning customers), a 14-day daily
series, and top redeemed rewards. The terminal's **STATS** tab renders it. It's
computed from `transactions` (the source of truth), not the `user_scores` cache.

## Void / refund

Cashiers fat-finger amounts and redeem the wrong item. `POST /api/vendor/reverse`
(PIN-gated) calls the atomic `reverse_transaction` RPC (migration-010): it writes
a **compensating** transaction that negates the original's points and dollar
amount — never deletes — adjusts the balance (clamped at 0, so clawing back
already-spent points can't go negative), and refuses to double-reverse or reverse
a reversal. The original and its correction are linked (`reversed_by` / `reverses`).
The terminal's **STATS → Recent activity** list has a two-tap **Undo** on each real
award/redeem, and the **SCAN** tab carries a quick **Undo last** button
(two-tap, PIN-gated) for fixing a mistake mid-shift. Undo is only allowed within
**1 minute** of the transaction — enforced in the RPC, not just the UI — so a
vendor can fix an immediate slip but can't quietly claw points back from a customer
later. Analytics sums are signed, so a voided transaction nets back out.

## Vendor self-service settings

`GET`/`PATCH /api/vendor/settings` (PIN-gated) let a vendor tune their own
economics from the terminal's **SETTINGS** tab (the earning rate is not one of
them since migration-068: 1 point per $1 everywhere): the exact-entry toggle, the quick-amount buttons (label + fixed dollar amount each),
and the staff PIN. The quick-amount buttons render as tap-to-award buttons on the
award pad the SCAN tab opens. A PIN change is re-hashed with bcrypt and **invalidates every
existing PIN session** for that vendor, so the terminal re-asks for the new PIN.

## Student data export + deletion

Privacy baseline in the student app's **Account** tab:
- `GET /api/me/export` — the student's profile, balances, full transaction
  history, and latest score snapshot, as a JSON download.
- `POST /api/me/delete` — deletes the auth user. `on delete cascade` removes the
  profile, balances, live codes, and score; transaction rows are **kept but
  anonymized** (`user_id → null`, migration-011) so vendors' revenue totals don't
  silently change.

## Operator admin dashboard

`/admin` is a separate, operator-only page (Google sign-in; the account's email
must be in the `ADMIN_EMAILS` env allow-list — enforced server-side by
`requireAdmin`, so the static page is public but its data is not):

> The allow-list is not the whole gate. `requireAdmin` also requires the account
> to carry a **Google identity** and a **confirmed email**, because the public
> GoTrue signup endpoint will otherwise hand a confirmed session to anyone who
> registers an operator address that doesn't exist yet — which would turn the
> Supabase `mailer_autoconfirm` dashboard setting into a load-bearing security
> control. Both checks deny only on a *positive* signal (`providers: ['email']`,
> `emailVerified: false`); missing identity data is treated as unknown and
> allowed, so the gate cannot lock you out of your own dashboard. Denials for an
> allow-listed address are logged as `[admin] denied <email> — <reason>`; that
> line is how you'd diagnose one. See `adminRejection` in
> `src/middleware/auth.js` and `test/admin-gate.test.js`.

- `GET /api/admin/overview` — platform analytics: lifetime totals (vendors,
  students, transactions), today / 7-day / 30-day activity (awards, redemptions,
  points, revenue, active + new customers), a 14-day revenue series, and top
  vendors by revenue.
- `GET /api/admin/vendors` + `PATCH /api/admin/vendors/:id` — the vendor control
  panel: flip a vendor's `active` kill-switch (off = hidden from students and its
  terminal blocked, but all data kept, so it's reversible), set its street
  address, rename it, retune its rate, tag what it sells, or replace its `logo`
  (the same base64 data-URL the vendor's own terminal Settings writes — validated
  once for all four doors in `src/lib/logo.js`; `null` clears it, and `has_logo`
  is a generated column so it follows automatically). `GET
  /api/admin/vendors/:id/logo` reads the current artwork back for the editor —
  the public `/api/vendor-logo/:id` can't be used for that, since it withholds
  the image for an inactive vendor and is cached for an hour.
  `DELETE /api/admin/vendors/:id` **hard-deletes** a vendor — cascades
  away its rewards / balances / staff links and clears the logo, while
  transactions are kept but anonymized (`vendor_id → null`, migration-017) so a
  student's history renders the gone vendor as a generic "Vendor". It also
  removes each linked login account, but only one left staffing no other vendor
  (a multi-location owner keeps theirs). Irreversible, unlike the toggle.
- `GET /api/admin/errors` — the unified **error log**: unexpected server 500s
  (captured in the central error handler) plus client-side crashes from the
  student PWA and vendor terminal, which post uncaught errors +
  unhandled rejections to `POST /api/client-error` (unauthenticated,
  size-capped, rate-limited). Rows carry a `source` (`server` / `student` /
  `vendor` / `admin`), message, stack, path, and best-effort user id. Stored in
  `error_logs` (migration-013), server-only writes, no client read path. Read a
  page at a time (`?source=&limit=&offset=`, newest first) and answered as
  `{ errors, total, offset, limit }`, where `total` counts the log under the same
  `source` filter — the same envelope `/students`, `/referrals` and `/grants`
  return, so the dashboard can say how much it is not showing.
- `GET/POST /api/admin/ambassadors` + `PATCH`/`DELETE /api/admin/ambassadors/:id`
  — the **Ambassadors** tab (migration-053): people recruiting for the app, each
  with a code they chose, a QR to hand out, and a community-points rate paid to
  them per signup. A 409 on a duplicate code, a duplicate email, or an email with
  **no student account behind it** carries a `field` so the dialog can put its red
  text under the offending input; a delete on a code with traffic is refused
  unless `?force=1`. See "Ambassadors" below.

## Operator terminal login (act as any vendor)

Set `TERMINAL_ADMIN_EMAIL` + `TERMINAL_ADMIN_PASSWORD` and the store menu at the
top left of `/terminal` — the one a multi-location owner already uses to switch
between their own shops — lists **every vendor on the platform** for that one
account. Pick any of them and the terminal is theirs: scan, award, redeem, items,
deals, stats and settings, with the staff PIN not asked for. It is the same app a
vendor sees, which is the point — the operator is looking at what the vendor is
looking at.

**Both vars, or nothing.** Unset either one and the account is never created, the
branch in `requireVendor` cannot fire, and the feature does not exist. That is
the entire switch; there is no separate enable flag. Boot says which state it is
in, next to the Resend / PostHog / Gemini lines, because it otherwise fails
silently — an unprovisioned account just refuses the sign-in, which looks exactly
like a typo. A password under 16 characters switches the feature **off** with a
warning rather than being accepted (`MIN_PASSWORD_LENGTH` in
`src/lib/terminal-admin.js`).

> **This is a different grant from `ADMIN_EMAILS`, and they are deliberately not
> the same setting.** That list is Google-gated and read-mostly; this is one
> password with write access to every shop on the platform. Use a **dedicated
> address that is not in `ADMIN_EMAILS`** — reusing one gives that Google account
> an email+password identity too, so guessing this string would also open
> `/admin`. Boot warns if you do. Sign-in goes to Supabase GoTrue rather than to
> this app, so none of the `express-rate-limit` ceilings in `server.js` apply to
> guessing it; GoTrue's own limits are the brake. Generate the value, don't
> invent it.

**How it works.** A *real* Supabase account, provisioned from the env vars at
boot by `ensureTerminalAdmin` and re-synced on every boot so the config var stays
the source of truth (rotate = change the value and restart). Real, rather than a
token we mint ourselves, because the terminal is a Supabase client end to end and
`vendor_pin_sessions.user_id` carries a foreign key to `auth.users`
(migration-007) — so nothing downstream has to learn a new identity shape, and
`error_logs` records the operator as the actor rather than the vendor.

**It fails closed, and that is load-bearing.** The account is stamped at
creation with `app_metadata.wr_terminal_admin = true`, and that flag does two
jobs. It is how boot tells *our* account from a real person's — the obvious
alternative ("no `profiles` row and no `vendor_staff` link, so it must be ours")
is a guess, and it is wrong for the address most likely to be typed here by
mistake, since an `/admin` operator's Google account has neither. If the address
turns out to be somebody else's, boot refuses to reset their password **and
switches the whole feature off for that dyno**, because refusing to *provision*
has to also mean refusing to *authorise*: their own password still works, so an
env-only check would hand them every till. Provisioning that can't finish at all
(a Supabase hiccup, a failed ownership lookup) latches off the same way and the
boot line says `restart to retry` — for one credential with write access to
every shop, guessing is not a defensible default. The latch is set *before* the
first `await`, in the same tick as `server.listen()`, so there is no window where
a request is served while the answer is still pending. A process that never ran
boot (the unit tests, any `import { app }` harness) falls back to the env alone,
which is how those drive the feature without a Supabase.

The flag's second job is **migration-054**. `prune_unconsented_signups` deletes
`auth.users` rows with no profile, no `vendor_staff` link and no consent record —
which is precisely the shape of this account, so without the exemption the
operator login would be created at boot and swept at 04:43 UTC the following
night: working the day you set it up, gone the next morning, with nothing in the
app to explain why. The sweep now skips accounts carrying the flag. Matched on
the flag rather than on the address, so nothing in SQL has to be kept in step
with a config var and the credential can be rotated freely. `ADMIN_FLAG` in
`src/lib/terminal-admin.js` and the string in that migration are one name and
must be changed together. Note `updateUserById` replaces `app_metadata`
wholesale, so the re-sync path re-stamps it every boot.

- `requireVendor` branches on `isTerminalAdmin(req.user.email)` **before** the
  `vendor_staff` lookup and resolves `X-Vendor-Id` against the whole `vendors`
  table. The ordering is load-bearing: `chooseVendorLink` has a "this account
  runs exactly one shop, so the header is redundant" case, and reaching it as an
  operator would silently ring every sale up at that one shop while the header
  named another. The header is shape-checked (`chooseAdminVendorId`) and **never
  defaulted** — no vendor id is guessed out of a roster of strangers, so an
  operator with nothing chosen is answered `ADMIN_PICK_VENDOR` and shown a picker.
- **No `active` check.** The kill-switch stops a *vendor* selling; the operator is
  the one who threw it, and a spot they can't open is a spot they can't fix. The
  menu still marks it `OFF` and the banner says `SWITCHED OFF`.
- **`requirePin` is skipped.** `pin_hash` is bcrypt, so there is nothing to look
  a PIN up from, and every route this feature exists to reach sits behind that
  gate. Making the operator *type* one would be worse than useless: a wrong guess
  calls `record_pin_result`, which locks the **vendor** after five failures
  (migration-020), so five idle taps would take a real shop's redemptions offline.
- **The terminal says so, loudly** — a crimson `ADMIN — acting as JOE'S PIZZA`
  strip and a tinted topbar (the same crimson a test deployment tints its PWA
  with). Every control under that bar moves real points for real customers of a
  business that isn't yours, and "I thought I was on staging" is the mistake the
  banner exists to make impossible.
- **The Settings "Login password" card is hidden** for this session. It calls
  `sb.auth.updateUser`, which changes *whoever is signed in* — the operator's own
  env-var account, not the vendor's — so it would not do what the card says, and
  the next deploy would revert it anyway. To reset a vendor's password, mint a
  code in `/admin`.
- The store menu grows a **search box** at 8+ entries (`STORE_FILTER_FROM`),
  matching on name, location label and address; Enter opens the vendor when the
  filter has narrowed to one.

One behaviour is unchanged and worth knowing before you edit someone's
Settings, because it is the vendor's own rule and the operator inherits it:
changing the **staff PIN** deletes that vendor's `vendor_pin_sessions`, signing
every one of their live terminals out mid-shift. (The other used to be the earn
rate fanning out across a pool; there is one rate since migration-068.)

Covered by `test/terminal-admin.test.js` (the pure decisions — the unconfigured
cases are the load-bearing ones, since a false positive there hands out every
till in the app). The fallback POS at `/scan` is **not** included: it is a
separate client with its own GoTrue session, and it was not part of this change.

## Nearby spot alerts (migration-051)

A student walking past somewhere they have never earned at gets one
notification about it. Lives in **Account → Notifications → Nearby spots**, a
third switch beside Deal alerts and Deal emails, on by default.

### The web cannot do background geolocation, and this does not pretend to

There is no API for this on any platform. `navigator.geolocation` does not exist
in a service worker, the Geofencing API was withdrawn from Chrome in 2018 and
shipped nowhere else, and Periodic Background Sync cannot read a position even
where it runs. **The only moment a proximity test is possible is while the page
is open**, so that is when this runs, and the switch's own description says so.
Do not "fix" this later by reaching for a background API; there isn't one.

### The phone decides where; the server decides whether

`GET /api/me/balances` already ships every vendor's `latitude`/`longitude` and a
per-vendor `visited` flag (migration-048), so the distance maths needs no server
round trip and **no coordinates ever leave the device**. The client watches
position while the app is foregrounded, requires a **150m radius held for 30
seconds** (both tunable via `NEARBY_RADIUS_METERS` / `NEARBY_DWELL_SECONDS` and
served through `/api/public-config`), throws away any fix accurate to worse than
100m, and uses a wider exit radius so boundary jitter cannot reset the timer.

It then asks `POST /api/me/nearby/claim { vendorId }` — **a spot id and nothing
else** — and shows the notification itself via `registration.showNotification()`.
Nothing is pushed, so this works with no VAPID keys and on browsers with no web
push at all.

⚠ **The quota is SHARED with deal alerts, not parallel.**
`claim_nearby_notification` reads and writes the same
`student_notify_state.last_push_at / day_count / week_count` that
`claim_campaign_pushes` does, so a nearby alert spends a deal-alert slot and vice
versa. Two per day is the total number of times WeRewards interrupts a student,
whatever the reason. A second independent budget would have doubled the real
rate at exactly the moment the app started buzzing people in the street — and
the Block that follows takes the deal alerts down with it, since they share one
permission.

⚠ **Once per spot, ever.** `nearby_notifications`' primary key
`(user_id, vendor_id)` is the guard, and rows are **not** pruned when the student
later earns there — that is what stops the app introducing someone to the same
shop twice. A refused claim writes no row, so cooldown and quiet-hours refusals
leave the spot claimable tomorrow.

⚠ **Two permissions, not one.** Geolocation says where they are; notifications
are what let anything be shown. The enable path asks for notifications *first*,
because that is the one needing a user gesture (`askNotificationPermission`).

⚠ **Apply migration-048 first.** The claim delegates the "have they been here"
question to `student_visited_vendor_ids()`. Without it migration-051 does not
compile — a deliberate hard failure, because the app's silent fallback for that
function is a 7-day window, and interrupting someone to recommend the place they
had lunch at last month is the whole failure this feature must not have.

### Turning it off, and turning it back on

The switch writes itself **off** when the device says location is denied or
unavailable during the initial ask, and when a student revokes the permission
later (watched via `navigator.permissions`). A *timeout* deliberately does not
turn it off — a student in a basement must not silently lose a feature they
never touched.

A browser that has recorded a denial cannot be re-prompted; `getCurrentPosition`
fails instantly or never calls back. So touching the switch in that state opens
**#nearby-help**, a sheet of per-device instructions (installed iOS app, iOS
Safari, installed Android app, Android Chrome, desktop) for finding the setting.

## Trackable QR codes (migration-050)

Banners and posters get their own QR codes, so the operator can see which
placements people actually scan — and pay community points to the ones that
bring in accounts. Lives in **/admin → QR poster**, in its own card beneath the
scan-here poster uploader. The two are unrelated: that one is a single artwork
file every vendor terminal downloads, this one is a list of individually tracked
codes.

Each code carries a name, an optional placement note, a community-points award,
and a pause switch. The QR encodes `https://<origin>/r/<code>`, downloadable as
a print-ready **PNG or SVG** rendered in the browser from the vendored
`qrcode-generator` build — a third-party QR service would mean handing someone
else a link that pays out points.

### The award is attached to signing up, not to scanning

A printed code is photographable. The first student to scan a banner can text
the link to everyone they know, and nothing server-side can tell that apart from
a crowd standing in front of the poster. So the award is attached to the one
thing that cannot be shared: **creating an account**.

A scan alone never pays. When a new account is created after a scan, the payout
goes through `grant_community_points()` (migration-039) with
`ref_id = user_id, kind = 'tracked_qr'`, so 039's `unique (ref_id, kind)` index
makes it **once per account, ever** — the same shape as the signup bonus. There
is no new SQL that moves points, and therefore no new way to move them wrongly.

⚠ **The ten-minute window is load-bearing.** `POST /api/me/accept-terms` is not
"a new account"; every existing student re-POSTs it whenever `TERMS_VERSION` is
bumped. `maybeAwardTrackedQr` therefore requires `profiles.created_at` to be
essentially *now* — created by the very upsert calling it. Without that check, a
terms revision would pay the whole campus for posters they were never recruited
by. `src/lib/signup-bonus.js` solves the same problem with its program's date
window; a banner has none, so the test here is tighter.

⚠ **No incentives row, so no shared budget ceiling.** A poster award could have
been incentive kind #3, but `idx_incentives_one_active_per_kind` means every
banner would share one row and one budget, and an operator would have had to
create that deal before any banner could pay. The guards instead are the
per-banner cap (5000, matching the signup bonus) and `grant_community_points`'
own 100000 typo stop. To add a campus-wide cap later: widen
`incentives_kind_check` the way migration-040 did, and pass `p_incentive_id`.

### How a scan is counted

`GET /r/<code>` counts the scan, sets an httpOnly `SameSite=Lax` cookie, and
302s to `/?qr=<code>`. Three things it has to get right:

- **302, never 301**, and `Cache-Control: no-store`. Cloudflare fronts the dyno,
  and a cached redirect would make every later scan invisible.
- **The service worker is told to skip it** (`public/student/sw.js`). It
  intercepts every same-origin GET, so an installed PWA would otherwise serve a
  cached copy and never reach the server — and `Cache.put` rejects on the
  opaqueredirect a navigation fetch produces.
- **Link previews are not people.** iMessage, Slack, Discord and WhatsApp all
  fetch a pasted URL to build a preview card. Those user-agents are filtered out
  before a row is written, or the banners that got shared most would look like
  the ones that performed best.

Attribution rides on *both* the cookie and a `localStorage` stash of `?qr=`,
because a browser that refuses one usually accepts the other. Neither is
trusted — the server decides what is owed, and the once-per-account index caps
it however many codes a client sends.

Scan rows hold **no IP address and no account**: `visitor_hash` is the SHA-256
of a nonce this server minted into the visitor's own cookie, which counts a
returning phone without naming it. That is what the "people" column counts, as
opposed to raw scans.

### What the operator sees

Per code: scans, unique people, signups, points paid, first and last scan, a
30-day bar chart and a time-of-day histogram (bucketed in the **campus**
timezone — UTC would put the lunch rush at breakfast). Both a summary CSV and a
per-code raw scan log export.

Deleting a code that has traffic is refused — pausing keeps the history and the
banner on the wall keeps resolving. `active = false` stops the payout only;
scans still count, because the poster is still up.

## Ambassadors (migration-053)

People, rather than walls. An operator adds someone in **/admin → Ambassadors**
with their name, email, an optional phone number, and a **short code they chose
themselves** (3-10 letters or numbers, unique, stored uppercase). The row hands
back a code to copy and a QR to show, and reads back how many people scanned it
and how many of those signed up.

### The ambassador is paid, into their own account

Each row carries a **community points per signup** rate. When somebody creates an
account through that code, the ambassador is credited that many points — through
`grant_community_points()` (migration-039), so no new SQL moves points and the
migration-025 write guard, the ledger and the idempotency index all apply
unchanged. `0` is a real setting: measure somebody and pay them nothing.

⚠ **Which is why they must already have an account.** `grant_community_points`
raises `GRANT_STUDENT_UNKNOWN` for a user with no `profiles` row, and the
evaluator swallows that — it has to, since a payout may never cost a student
their consent. So an ambassador created against an address nobody has signed up
with would recruit people, show signups climbing, and never be paid, with the
only trace a line on stderr. The admin form therefore resolves the account from
the email **at create time** and refuses if there isn't one, with the message
under the email box. `ambassadors.user_id` pins the resolved account; it is a
real FK rather than a repeated email lookup because `profiles.email` is neither
unique nor `not null`.

Changing an ambassador's email **re-resolves the payee** — the stored `user_id`
belonged to the old address, and leaving it would keep paying the previous
person from an edit that looks cosmetic. The check is against the row's current
email, not merely "was an email sent", so an ambassador whose student account
has since been deleted can still be renamed or switched off.

**The idempotency key is the recruit, not the ambassador.** The grant is written
with `ref_id = the new student` and `kind = 'ambassador'`, so 039's
`unique (ref_id, kind)` index means one ambassador payout per account created,
ever. That is what pays one ambassador a hundred times (once per distinct
recruit) while making a second payout for the same recruit impossible. A recruit
can still separately be worth a poster award, because the `kind` differs.

⚠ **No incentives row, so no shared budget ceiling, and no lifetime cap.** Same
trade migration-050 made: incentives carry a one-active-deal-per-kind index, so
every ambassador would have shared one row and one budget. The guards are the
per-ambassador rate cap (5000, matching the signup bonus) and
`grant_community_points`' own 100000 typo stop. **A 5000-point rate times a
thousand recruits is five million points and nothing stops it** — raising a rate
to 100 or more is confirmed in the dialog for that reason, since
`community_grants` has no reversal path. To add a real ceiling: widen
`incentives_kind_check` the way 040 did and pass `p_incentive_id`.

If an ambassador later deletes their student account, `user_id` goes null
(`on delete set null`), their code keeps working, and their row shows a red
**No account** tag — flagged only when they have a non-zero rate, since a 0-rate
ambassador with no account has nothing going wrong. Re-saving the row re-links
them once they have signed up again.

### It shares the `/r/` rail with the printed banners

The QR encodes the same `https://<origin>/r/<code>` a poster does.
`src/routes/tracked-qr.js` tries a **banner** code first and falls through to an
**ambassador** one. One printed-URL rail means one rate limiter, one `no-store`
header, one service-worker exemption and one `URIError` guard — each of which was
learned the hard way in that file and none of which would be got right twice. The
redirect hands back the same `?qr=` parameter either way, because the client never
interprets the code: it stashes it and posts it to `accept-terms`, where two
evaluators each ignore what is not theirs. `public/student/app.js` needed no change.

⚠ **The second arm widened what `/r/` will look up.** A banner code is 8
characters of a restricted alphabet, so almost every junk path was refused by a
regex and cost nothing. An ambassador code is *any* 3-10 alphanumerics, so
`/r/hello` now costs one indexed lookup. That is inherent — a code that short
cannot be ruled out without asking — and the controls are the lookup being a
unique-index hit and the 600-per-quarter-hour-per-IP limiter in `server.js`. It
also means a test probe that used to touch no database may now touch one; see the
note atop `test/tracked-qr.test.js`, where exactly that happened and turned a
4ms test into a 31-second one.

### Three rules that do NOT carry over from the banners

| | Trackable QR (050) | Ambassador (053) |
|---|---|---|
| the code | 8 random characters, minted | 3-10, **typed by the operator** |
| `active = false` | pauses the **payout**; the URL keeps resolving and counting | stops the **link**; `/r/` redirects home and records nothing |
| identity | a name only | name + **unique** email + optional phone |
| who gets paid | the **new student** who signed up | the **ambassador**, into their own account |
| `kind` | `tracked_qr` | `ambassador` |

The middle row is the one to keep straight. A banner is bolted to a wall and
cannot be recalled, so pausing it could only ever mean "stop paying". A person
can simply be told they are finished, so turning them off stops their link —
and keeps their history, which is what the button promises.

⚠ **The two code namespaces can collide, and the guard is in Node.** An
8-character ambassador code lowercases into a legal banner code (`SARAHXYZ` →
`sarahxyz`), and the database will hold both happily. Because the resolver tries
banners first, such an ambassador would never be reached — so
`ambassadorConflict()` in `src/routes/admin.js` refuses the create. Only that
direction is guarded: a *minted* banner code landing on an existing ambassador's
is 1 in 31⁸. `behavior-053.sql` asserts the hazard is real so nobody deletes the
guard as redundant.

### Uniqueness is a promise the schema keeps

The dialog promises "SARAH7 is already Sarah Chen's code" and "that email is
already an ambassador", with the red text under the offending input rather than
at the top — the API sends a `field` with each 409 for exactly that. That rests
on two column CHECKs: `code = upper(code)` and `email = lower(email)`. Without
them, plain `UNIQUE` stops being a case-insensitive check and `SARAH7`/`sarah7`
become two rows the resolver picks between arbitrarily.

One attribution per account is a unique index on `ambassador_signups.user_id`,
belt and braces with the ledger index above — that one stops the money moving
twice, this one stops a second ambassador claiming a recruit when the rate was
**zero**, since a 0-rate ambassador writes no grant for the ledger index to see.
`ambassador_signups.points` records what each recruit was worth **at the time**,
so raising the rate never rewrites what past recruits earned.

The same ten-minute new-account window as the banners applies, for the same
reason: `accept-terms` is re-POSTed by every existing student on a
`TERMS_VERSION` bump. Now that money is involved there is also a **self-signup
guard** — an ambassador who deletes their account and signs up again through
their own code is a genuinely new account inside that window, and without the
check that would be a renewable payout.

## Double points weekend (migration-063)

**/admin → Incentives → Double points weekend.** The operator picks a start and
an end and a multiplier; while it runs, every award at every active spot is
multiplied — at the counter and on scanned receipts alike — and a student's own
tier multiplier still stacks on top, up to a cap.

It is **incentive kind #3**, and the whole of it is one new value in
`incentives_kind_check` plus an evaluator (`src/lib/bonus-window.js`), exactly
the shape migration-040 established. `award_points` is **not touched**: both
earn paths already compute `floor(basePoints × multiplier)` in JavaScript and
hand an integer to the RPC, so a bonus window is a change to one multiplication
in two places. The community mint (50% since migration-068) scales along with it
for free, the same way it already does for a tier multiplier.

### ⚠ This is the one kind that spends the VENDORS' points

Every other incentive pays out of the community pool, and migration-039's header
says exactly why: community points are "the only balance the **platform** can
hand out without a vendor giving away product for a promise they never made."
A bonus window does the thing that sentence rules out. It scales the balance a
student spends **at the shop**, at **every active shop**, and **no vendor opts
in**. That was a deliberate product call — it is the promotion students
recognise — and the guard rails are thin, so they are worth knowing:

- the window is created **switched off**, like every incentive; going live is a
  second deliberate act, and its confirm names the multiplier, the dates and
  whose points they are;
- **both dates are required** (`validIncentive`, refused with a 400). This is the
  important one: an open-ended window is a permanent platform-wide discount
  reachable by leaving a field blank, and both dates are *optional* on the other
  two forms, so habit points the wrong way;
- **`config.maxMultiplier` caps the combined multiplier**, so a tier-3 student on
  a 2× weekend earns 3×, not 4×;
- **`bonus_window_credits`** is the per-award record of what the promotion added,
  with a per-vendor breakdown — because a vendor *will* ask what it cost them.

Per-vendor opt-in is a later migration if they push back: a join table on
`(incentive_id, vendor_id)` and one extra condition in the evaluator. Nothing
forecloses it.

### No budget, and the field is refused rather than ignored

`incentives.budget_points` / `.spent_points` are a **community-point rail** —
only `grant_community_points` moves `spent_points`, and nothing in this kind
calls it. So a budget typed into this form would be a cap that can never fire
sitting next to a spend of `0` that never moves. The route refuses it and says
where the real number is. The same asymmetry is why "can this be deleted?" is a
server-computed `locked` flag now instead of the dashboard's old
`spent_points > 0` test: that test would have offered **Delete** on a window
that had multiplied every sale on campus for a weekend.

### Half steps only, and that is a float bug not a style rule

The multiplier is restricted to multiples of `0.5` between 1.5 and 5. Both award
paths finish with `Math.floor(basePoints * applied)`, which `src/lib/tiers.js`
gets away with *only* because 1, 1.5 and 2 are exact in binary — it says so. A
window multiplier of 1.1 would end that: the product would land fractionally low
on some amounts and the floor would pay the customer one point less than the
rate they were promised, at the counter. `test/bonus-window.test.js` asserts the
exactness over every allowed multiplier × tier × cap combination rather than
trusting the argument.

### The cap flattens the top tiers, on purpose

`min(tier × window, cap)`. At 2× capped to 3×, a tier-2 student (1.5×) and a
tier-3 student (2×) both land on exactly 3×, and the tier-3 student's extra
loyalty buys nothing that weekend. That is inherent to capping a product, which
is why the admin panel **draws** the effective multiplier for all three tiers
beside the form instead of leaving the operator to work it out.

### It announces itself, exactly once, through the broadcast rail

Within a minute of a window going live, every student gets **one** push. It is
built by `announceCopy()` from the window's own numbers and queued through
`create_admin_broadcast` (migration-061) — not through a second notification
path — so it inherits `push_opt_in`, quiet hours and the shared two-a-day cap
that Privacy Policy §7.4 promises. `config.announce` is a per-window switch,
**on by default**, so a test or a deliberately quiet window needs no code change.

**Exactly-once is the database's job, not the timer's.** `runBonusWindowAnnounceTick`
runs every 60s on every dyno forever, so "have we announced this one?" cannot be
a variable. migration-061 already put a unique index on
`(created_by, client_token)` and made `create_admin_broadcast` return the *first*
broadcast for a repeated token instead of erroring — so a fixed `created_by`
(the nil UUID, meaning "WeRewards on a timer") plus a token derived from the
window's id makes every later tick resolve to the row the first one wrote. Two
dynos racing, a deploy mid-window, a restart loop, or the operator toggling the
window off and on again all produce no second push. ⚠ That `created_by` must not
be null: a unique index treats NULLs as distinct, so `(null, token)` would
collide with nothing and every tick would queue the student body again.

Two smaller things the rail could not have known by itself:

- **The deadline is rendered in campus time** (`punchTimezone()`). A dyno runs in
  UTC, so "11:59 PM Sunday" would otherwise go out as "3:59 AM Monday" — a day
  and an hour that are wrong for everyone reading it.
- **The broadcast expires with the window**, not at migration-061's default 48
  hours. A student whose cooldown kept them out of the queue would otherwise be
  told "2× points until Sunday" on Tuesday.

The headline quotes the **window's** multiplier, not any one student's: one push
goes to everybody and their tiers differ, so it promises the floor and the app
pays more. The reverse would be a lie to most of the audience. The manual
**Broadcast** handoff stays in the panel for a second push in your own words.

### What a student sees

A banner at the top of Home, and the tier row's "N× at every spot" switches to
the **combined** multiplier (the chips keep showing the tier, because they are
labelled "tier" and a weekend does not change anybody's tier).

The banner is **one ellipsised line and a chevron**, because the operator's
program name plus a deadline does not fit at phone width and the banner is on
screen for a whole weekend — letting it wrap would push the home stack down for
days. Tapping it opens a card on a dimmed backdrop (the same `wireInfo`
machinery as the tier and community explainers, so tap-outside and Escape come
for free; this one also closes on a tap anywhere, since it is read-only text
with nothing to aim at).

**The card's real job is its last line.** A student was pushed "2× points until
Sunday" and their own banner says 3×, and nothing else anywhere explains the
difference. The card is the only surface with room to say which number is which,
and it says a different thing in each of the three cases — tier lifting them
above the base rate, the cap flattening their tier back down to it, or tier 1
with everything still to climb. Telling a maxed-out student to "climb your tier"
would be worse than saying nothing.

### `bonus_window_credits` is a report, not a ledger

The points were already moved atomically by `award_points`, and `transactions`
is their record. This table is written **afterwards and best-effort**, because
the alternative is a cashier's award failing for the sake of a reporting row —
and 039's rule is that nothing a cashier does can ever fail because of the
incentives system. **So if that insert fails, the report undercounts**, and it is
deliberately not the number anything reconciles against.

It still carries a unique index on `(vendor_id, client_token)`, because the risk
is not a lost write but a **double count**: a terminal that retries an award
reuses its token, `award_points` returns early crediting nothing, and the server
cannot tell the retry from the original.

## Vendor deals (campaigns)

The terminal's **DEALS** tab lets a vendor write an offer and send it to their
own customers. Students get it as a web-push notification and, always, as an
entry in the app's Deals list. Migration-032; delivery worker in
`src/lib/campaigns.js`.

**The problem this is shaped around.** A vendor's top 100 is not a private
audience. The tier model pays for breadth (`scoreProfile`'s synergy term is
`cbrt(B·L·S)`, so a one-spot student scores near zero), which means the students
who rank top-100 anywhere rank top-100 nearly everywhere. Five vendors posting a
Friday deal do not reach five separate groups — they reach the same core, and the
network's most valuable students get five notifications in a minute. Browser
permission is one-shot: after `Block`, `requestPermission()` no-ops forever. A
storm doesn't annoy the best users, it deletes them from the channel.

So vendors never send. They **enqueue**, and a worker decides what each student
receives:

| Fence | Default | Override |
| --- | --- | --- |
| Coalescing hold before release | 5 min | `CAMPAIGN_COALESCE_MINUTES` |
| Minimum gap between notifications | 4 h | `CAMPAIGN_COOLDOWN_MINUTES` |
| Per student per day / week | 2 / 5 | `CAMPAIGN_DAILY_CAP`, `CAMPAIGN_WEEKLY_CAP` |
| Same vendor to same student | 20 h | `CAMPAIGN_VENDOR_COOLDOWN_HOURS` |
| Vendors named in one digest | 4 | `CAMPAIGN_BUNDLE_MAX` |
| Quiet hours (campus-local) | 22:00–09:00 | `CAMPAIGN_QUIET_START/_END`, `CAMPAIGN_TIMEZONE` |
| Sends per vendor per week | 2 | `CAMPAIGN_VENDOR_WEEKLY_SENDS` |

The cooldown is the hard guarantee — whatever any number of vendors do, two
notifications to one student can never land closer together than it, enforced
under a `FOR UPDATE SKIP LOCKED` row lock in `claim_campaign_pushes()`. The hold
is what keeps that guarantee from being a silent tax on vendors 2..5: everything
due for a student travels in one claim, and two or more render as a single digest
("3 spots have something on") that opens the in-app list. A student with the app
in the foreground is skipped entirely — the socket already told them, so their
quota isn't spent on it.

Suppression never loses a message. `campaign_recipients` is written in full at
creation time and is what the Deals list reads, so a throttled, blocked, or
undeliverable notification only removes the interruption.

Vendors see counts, never students: the audience (`top` / `lapsed` / `close`) is
expanded server-side by `campaign_audience()`. Students opt out under **Account →
Notifications**, one switch per channel; the Privacy Policy §7.4 states the caps
above, so moving those defaults means moving that document (a unit test asserts
the pair).

Set the same `VAPID_*` keys as the admin alerts to enable push. With no keys the
worker never starts, campaigns still queue, and every deal still shows in-app.

### Email as the second channel (migration-047)

Web push does not exist on iOS outside an installed PWA, so before this the
largest single group of students could not be reached at all — `claim_campaign_pushes()`
skipped anyone without an endpoint, by design, and that is most of them.

Email now fills that gap, and **only** that gap. Push is tried first wherever it
is available; the email goes only if no endpoint accepted, so no student is told
twice about one deal. The claim reports which channels are open for each student
in `out_reach` (`push` / `email` / `both`), decided under the same row lock that
spends the quota.

The important consequence is that **email adds no throttling of its own**. It
rides the same claim, so every fence in the table above already applies to it:
the four-hour cooldown, the daily and weekly caps, the per-vendor fence, the
coalescing hold, and quiet hours. There is nothing new to tune and nothing that
can drift out of step with push.

`push_opt_in` and `email_opt_in` are **independent** — turning off *Deal alerts*
means no push, not silence — and every deal email carries RFC 8058 one-click
unsubscribe, handled at `/unsubscribe`.

## Email (Resend)

`src/lib/email.js` is the only mail transport, modelled on `src/lib/push.js`:
optional, never throws, and a silent no-op with no `RESEND_API_KEY`. Templates
are pure functions in `src/lib/email-templates.js`.

| When | Template | Class |
| --- | --- | --- |
| A `/join` application lands | `applicationReceived` | transactional |
| The operator accepts it | `applicationAccepted` | transactional |
| A reset code is minted (either door) | `vendorResetCode` | transactional |
| A deal could not be pushed | `dealDigest` | marketing |
| A points reminder could not be pushed | `pointsReminder` | marketing |
| An operator announcement could not be pushed | `announcement` | marketing |

**Transactional vs marketing is load-bearing, not a label.** Marketing is sent
only to a live opt-in, always carries `List-Unsubscribe`, and is refused for any
suppressed address. Transactional ignores a marketing opt-out entirely, because
"stop telling me my password changed" is not an option we offer.

**The suppression list** (`email_suppressions`) is the counterpart of the
404/410 endpoint prune in `push.js`. Resend's webhook posts to
`/api/webhooks/resend` (Svix-signed; unsigned requests are refused, since a
forged bounce could suppress a vendor's login and break their recovery). A
permanent bounce or a spam complaint suppresses at `all` and stops the student
being *claimed* at all — not merely stops the send, or their quota would be
spent every four hours on a message nothing can deliver. Transient bounces are
ignored: guessing wrong there locks a real vendor out of password recovery.

Run `npm run check:resend` before trusting any of it, and
`npm run check:resend -- you@example.com` to send one of each template to a real
inbox. A misconfigured key fails invisibly — nothing 500s, and four things just
quietly stop happening.

### Deliverability (DNS)

**None of this is in the repo and none of it is an env var**, which is exactly
why it is written down here: whether mail lands in an inbox or a spam folder is
decided almost entirely by four DNS records on `we-rewards.com`, and the sender's
local part has essentially nothing to do with it. A `noreply@` From does not help
(see `.env.example` on why it mildly hurts), and neither does anything in
`email.js`.

What Resend needs, and what should be there:

| Record | Value | Why |
| --- | --- | --- |
| `send.we-rewards.com` TXT | `v=spf1 include:amazonses.com ~all` | Authorises Resend's senders for the Return-Path |
| `send.we-rewards.com` MX | `feedback-smtp.*.amazonses.com` | Where bounces go, so the webhook can suppress them |
| `resend._domainkey.we-rewards.com` TXT | the DKIM public key | Signs as `d=we-rewards.com`, which is what aligns |
| `_dmarc.we-rewards.com` TXT | see below | Tells receivers what to do when the above fail |

**The one that bites: DMARC alignment mode.** Resend's Return-Path is on the
`send.` SUBDOMAIN while the From is on the bare domain. DMARC's `aspf=s` (strict)
requires those to be *identical*, so a subdomain does not align and **SPF fails
DMARC on every message**. Mail still gets through on the DKIM leg alone, which
is why this is invisible — until a forwarder, a mailing list or a selector
rotation breaks that one leg, at which point `p=reject` means the message is
*rejected*, password resets included.

Relaxed alignment is the DMARC default and is what you want here, so the fix is
to leave both alignment tags off:

```
v=DMARC1; p=reject; sp=reject; rua=mailto:dmarc@we-rewards.com;
```

Always include `rua=`. Without a reporting address nobody ever finds out that
SPF has been failing alignment, which is how a record like this survives.

Check the live state any time, no credentials needed:

```sh
dig +short TXT _dmarc.we-rewards.com
dig +short TXT send.we-rewards.com
dig +short TXT resend._domainkey.we-rewards.com
```

## Product analytics (PostHog)

`src/lib/posthog.js` mirrors the `client_events` table (migration-024) out to
PostHog. Modelled on `src/lib/email.js`: optional, never throws, and a silent
no-op with no `POSTHOG_API_KEY`. `client_events` stays the system of record —
PostHog is a copy, and losing it loses nothing.

`logEvent()` calls `capture()`, which is a synchronous enqueue. Events are
batched (20, or every 10s) and POSTed to `{POSTHOG_HOST}/batch/`, so no
third-party network hop ever lands on a path a student is waiting on. The queue
is flushed on SIGTERM, which is the shutdown Heroku announces on every deploy.

**Pre-login events have no person.** `pwa_launched` and most of the install
funnel fire before sign-in, and this module does not read the browser's
anonymous id, so they go with `$process_person_profile: false`. They are
queryable as counts and breakdowns but cannot be stitched into a true PostHog
funnel. Signed-in events carry the Supabase user id and behave normally.
Bucketing anonymous traffic under one shared id would have bought a funnel at
the cost of inventing a single hyperactive "user" and corrupting every person
metric in the project, which is not a trade worth making.

Failures split the way `push.js` prunes endpoints — keep what might still land,
drop what provably won't. A 5xx / 429 / network error re-queues; a 4xx is
dropped and logged once, because a bad project key fails identically forever.
A 1000-event ceiling keeps an unreachable vendor from becoming an OOM.

Verify before trusting it:

```bash
npm run check:posthog          # config, then send one real test event
npm run check:posthog -- --dry # config and payload only, send nothing
```

Region matters: a US key posted to the EU host is rejected and vice versa.
`POSTHOG_HOST` defaults to `https://us.i.posthog.com`; EU projects must set
`https://eu.i.posthog.com` explicitly.

### Session replay

The same `POSTHOG_API_KEY` also turns on **session replay** in the browser, on
the student app (`/`), the vendor terminal (`/terminal`) and `/join`. Not
`/admin` (an operator tool nobody needs to watch) and not `/scan` (it targets
`safari12`, on a device already too old for the main terminal). Find a
student's recordings by filtering PostHog's replay list on their person — the
Supabase user id, the same id the server-side mirror above sends — or on the
`app` property: `student` / `vendor` / `join`.

Three pieces:

| File | Role |
| --- | --- |
| `scripts/build-client.js` | vendors `posthog-js` out of `node_modules` and fans it out to the three apps as `posthog.js`, minified and lowered like everything else |
| `public/shared/analytics.js` | one source, fanned out beside it as `analytics.js`; calls `posthog.init()` and exposes `window.Analytics` |
| `server.js` (`serveShell`) | stamps the project key into each shell as `<meta name="posthog-key">` |

**Which posthog-js build, and why it is not the obvious one.** The default
`dist/array.js` is less than half the size because it *lazy-loads the recorder*
from `us-assets.i.posthog.com` when recording starts. Under this app's CSP that
fetch is blocked, so recording never begins — with no console error and no
failed request the page reports. We ship `dist/array.full.no-external.js`, which
has rrweb compiled in and no remote loading at all.

Measured in a real browser against a deliberately-broken build, because the
detection below depends on the exact signature:

| | `sessionRecording.status` | `sessionRecordingStarted()` | `POST /s/` |
| --- | --- | --- | --- |
| `array.full.no-external.js` | `active` | `true` | yes |
| a lazy-loading build | `lazy_loading` (forever) | `false` | none |
| Do Not Track | `disabled` (+ `has_opted_out_capturing()`) | — | none |

Events keep flowing in the broken case, which is what makes it so easy to miss:
PostHog looks alive, and only the replay list is empty.

**Three layers now stop that shipping**, because a comment would not:

1. `assertRecorderBundle()` in `scripts/build-client.js` **fails the build**
   unless the lowered bytes can actually record. `scripts/check-client.js` runs
   it too, so it gates a deploy *before* the push, not just at dyno boot.
   Note what it does **not** look for: the strings `rrweb` and `$snapshot`
   appear in every posthog-js build including the ones that cannot record (7
   and 2 occurrences), so the obvious check passes and catches nothing. It
   looks for `MutationObserver` and `IncrementalSnapshot` — rrweb's
   implementation rather than posthog's intentions — which are exactly 0 in
   every lazy-loading build.
2. **Boot** asks PostHog whether replay is on in the project and prints a
   second, corrected line (`describeReplayProject()`). Not awaited: a
   third-party fetch never sits between a dyno starting and it serving.
3. **Runtime.** `analytics.js` waits 30s and, if recording never reached
   `active`, posts once to `/api/client-error` naming the status and the
   likely cause. This is the only layer that runs where failures actually
   happen, so it catches the ones no pre-deploy check can see — the project
   switch flipped later, a blocked request, an exhausted recording quota.
   Rate-limited to **once per browser per day**: if replay is off
   project-wide then every session is a failing session, and per-session
   reporting would replace a silent failure with a useless one. Do Not Track
   and project sampling are excluded — those are the system working.

**The key is in the HTML.** It is the PostHog *project* key (`phc_…`), a
write-only ingestion token, published exactly as PostHog's own install snippet
publishes it. It arrives as a `<meta>` tag rather than an inline `<script>`
because `script-src` is `'self'` with no `'unsafe-inline'` — the same reason
`theme-init.js` is a file. A *personal* key (`phx_`/`phs_`) can read, and
`check:posthog` refuses one outright.

**What the CSP gained:** the ingestion host in `connect-src`, and nothing else.
`script-src` stays `'self'`, because the SDK is served from this origin. The
`-assets` sibling is allowed too — posthog-js fetches its remote *config* (not
code) from `/array/<token>/config`, verified in a real browser.

**Privacy.** Every input is masked before the recording leaves the device
(passwords always), request headers and bodies are never captured, and
`data-ph-mask` masks arbitrary text — currently `#account-email`.
`respect_dnt: true` is set, because the Privacy Policy (§2.14) promises Do Not
Track switches recording off. Anonymous visitors are recorded but mint no person
(`person_profiles: 'identified_only'`), matching the server-side rule. Shipping
this bumped `TERMS_VERSION`: §2.8 previously said the app used "no third-party
analytics", which is the kind of change `src/lib/terms.js` re-prompts for.

**Load order is load-bearing.** `posthog.js` → `analytics.js` → the app's own
script, all plain `<script>` tags at the end of `<body>`. Deferring either one
would run it *after* `app.js`, so `window.Analytics` would not exist at the
moment `app.js` restores a session and identifies the student.

**Two switches, and only one is in this repo.** The browser has to ship the
recorder (`POSTHOG_API_KEY` set, `POSTHOG_SESSION_REPLAY` not turned off) *and*
replay has to be enabled in the PostHog project. `npm run check:posthog` asks
PostHog directly before a deploy, boot asks again on every dyno start, and the
runtime check catches it if the switch is flipped afterwards. All three read the
same `fetchReplayConfig()`, so they cannot check a different URL from the one
the browser uses to decide whether to record.

**Emergency stop:** the project switch in PostHog, not the env var. It takes
effect on every device at once; `POSTHOG_SESSION_REPLAY=off` needs a deploy
*and* a `sw.js` `CACHE` bump before an already-installed PWA picks it up.

## Vendor password recovery

Vendors sign in with a password rather than Google, so Supabase's own recovery
email never reaches them. Two doors mint the same kind of code (30 minutes, five
guesses, single use, `vendor_password_resets`):

- **Self-serve** — the terminal's *Forgot password?* screen has **Email me a
  code**, which posts to `/api/vendor/recover/request`. The everyday path.
- **Operator** — `/admin` mints one and shows it, and it is now also emailed.
  This stays because it is the only thing that works for a vendor who has lost
  the mailbox as well as the password.

The self-serve endpoint answers an identical `200` for every outcome — unknown
address, a student account at that address, still inside the cooldown, mail API
down — because a public endpoint that distinguishes them is a directory of which
addresses are vendor logins. The per-login cooldown is not mainly an
anti-mailbomb measure: minting supersedes any outstanding code, so without it
anyone who knows a vendor's address could invalidate their live code on repeat.

## Linking a student email (migration-057)

Penn State federates with Google, so the address a student taps at the account
picker is often their personal Gmail rather than the `psu.edu` one that
qualifies for the signup bonus. Before this, that was unfixable — `signup-bonus.js`
said so in its own header: *"there is no way for them to fix it after the fact
short of deleting the account."* **Account → Student email** is the fix, and it
has two very different outcomes:

- **Link** — the address has no account of its own. We record the claim and pay
  the signup bonus their sign-in missed. Reversible (unlink), though the bonus
  is not re-payable.
- **Merge** — the address already has its own account. Everything it holds moves
  into the account they are signed into, and it is closed. **Permanent.**

Ownership is proved by a six-digit code mailed to the address (15 minutes, five
guesses, single use, `student_email_codes` — the same shape as the vendor reset
codes above). Not a second Google sign-in: in a PWA the OAuth redirect swaps the
session to the account we were about to absorb, and it proves nothing for a
`psu.edu` address that is not Google-federated.

**`POST /start` answers identically whether or not the address has an account.**
Any signed-in student can type any address, so a response that differed would be
an enumeration oracle for the whole university. The fact that a merge is coming
is disclosed in the *email* (only the inbox holder reads it) and in the answer to
`/verify` (only a correct code reaches it). A merge is then a two-phase confirm:
`/verify` marks the code proved and returns `preview_student_merge()` — a
read-only dry run of what would move — and `/merge` spends it. The proved address
lives in the code row, never in the request body, so "merge any account into
mine" is not a parameter.

`merge_student_accounts()` does the whole move in one transaction, locking both
profiles in uuid order. Three details are load-bearing:

- **Transactions are re-pointed before the profile is deleted.** The FK is
  `ON DELETE SET NULL` (migration-011), so the other order would silently
  anonymize exactly the history being merged.
- **Visit counters are summed net of shared nights.** `punch_cards` has been a
  per-spot counter since migration-029 and migration-045 made it spendable;
  where both accounts were punched at the same spot on the same night that is
  one visit recorded twice, discounted before the sum.
- **A self-referral is unwound.** Two accounts owned by one person, one
  "referring" the other, is the loophole `idx_referrals_one_per_friend` cannot
  see. The referral is voided and the referrer's payout clawed back off the
  combined balance; the friend's leg stands. Ambassador and tracked-QR credits
  are left paid and noted in `account_merges.notes` instead — clawing back from
  a third party who did nothing wrong is worse than an inflated count.

**A dual-role account merges like any other, and keeps its terminal login.** A
vendor owner who also uses the student app with a personal address is the
likeliest first user of this feature, and an early cut refused them outright.
The refusal was solving the wrong problem: deleting the losing *auth user* costs
them the terminal, but `merge_student_accounts()` only ever deletes the losing
*profile*, and `vendor_staff` references `auth.users` rather than `profiles`. So
the student side merges away and the counter still signs in tomorrow — exactly
the split `POST /api/me/delete` has always made for a dual-role account
(migration-035). The function returns `loserIsVendor` and the route skips the
auth-user delete on it.

An address whose auth user has **no profile** (a vendor-only login, or someone
who closed the consent modal) is likewise not refused — there is nothing to
merge, so it finishes as a plain link and that account is left untouched. The
one surviving refusal is an address already linked to a *different* student's
account.

`student_email_claims` holds one row per address **forever**, and is the fence
that makes unlink safe: `bonus_points` on it survives the unlink, so relinking
pays nothing. It is keyed on the address with any `+tag` folded out, because
`abc123+a@` and `abc123+b@` are one mailbox. It is also how a later sign-in with
a merged-away address is recognised — `GET /api/me/consent` returns
`linkedElsewhere` and `accept-terms` refuses, so the student is told to sign in
with their other account instead of landing in a blank one and concluding their
points are gone.

## Search discoverability (SEO)

Five apps share this origin and only three are meant to be found: the landing
page at `/`, the vendor pitch at `/join`, and the server-rendered public pages
below. `/terminal`, `/admin` and `/scan` are login walls, and a crawler that
indexes one turns a search for the brand into a result that reads like an
internal tool.

**Where it lives.** `src/lib/seo.js` (robots.txt, the sitemap, the canonical
origin), `src/lib/page-shell.js` (the shared document shell and the Organization
/ WebSite structured data), `src/lib/spots-page.js` (`/spots`), and
`src/lib/content-pages.js` (`/how-it-works`, `/faq`, `/about`) and
`src/lib/support-page.js` (`/support`, the contact route). The five hand-authored
shells under `public/` keep their own head tags in place; the absolute URLs in
both have to agree, which is why every one of them is built from
`CANONICAL_ORIGIN`.

**`CANONICAL_ORIGIN` is not `APP_ORIGIN`, and merging them breaks the site's
canonicals.** `APP_ORIGIN` is where THIS deployment is reached, which is what an
email link or a printed QR needs, and on staging that is correctly the herokuapp
address. `CANONICAL_ORIGIN` is where the site is officially published, the same
string on every deployment. Build a `rel=canonical` from `APP_ORIGIN` and the
staging dyno starts declaring itself the canonical copy of the whole site.

**Two deployments, two different jobs.**

| | production | staging (`APP_ENV` != production) |
|---|---|---|
| `robots.txt` | crawl allowed, staff mounts disallowed | crawl **allowed** |
| `X-Robots-Tag` | absent on public pages | `noindex, nofollow` on everything |

Staging is deliberately crawlable. `Disallow: /` is the tempting wrong answer:
robots.txt governs the FETCH, and the `noindex` header lives inside the response
that fetch would have returned, so blocking the crawl means the instruction is
never read while a pasted staging URL stays eligible for indexing as a bare
address.

**Public pages and their content sources.**

| Route | Source | Notes |
|---|---|---|
| `/spots` | `loadVendorCatalogue()` | alphabetical, `ItemList` structured data |
| `/spots/<slug>` | same cached read | `Restaurant`/`LocalBusiness` + `PostalAddress` |
| `/how-it-works` | constants in `content-pages.js` | `HowTo` |
| `/faq` | one `FAQ` array | rendered AND marked up from the same array, so they cannot drift |
| `/about` | constants in `content-pages.js` | who runs it, since when, where, contact; every claim sourced in the file |
| `/support` | `support-page.js` | the App Store support URL, and the footer's Contact link |
| `/robots.txt`, `/sitemap.xml` | `seo.js` | sitemap lists only indexable spots, each with a real `<lastmod>` |
| `/<INDEXNOW_KEY>.txt` | `seo.js` | only while `INDEXNOW_KEY` is set; IndexNow's ownership check |

**Every indexable page carries a WebPage node and a real date.** `layout()`
emits a `WebPage` (headline, author/publisher = the Organization, datePublished,
dateModified) ahead of each page's own structured data. The dates, and the
sitemap's `<lastmod>`, are never the deploy time: static pages read
`PAGE_DATES` in `seo.js`, which is hand-kept, so **changing what a visitor
reads on a static page means bumping its `modified` there in the same commit**.
Spot pages read `vendors.page_updated_at` (migration-070, kept by triggers on
vendors, rewards and vendor_reviews), with a created_at fallback until 070 is
applied, floored at the spot template's own date.

**Titles 30 to 60 characters, descriptions 110 to 160.** Spot pages build
both from candidates (`spotTitle`, `spotDescription`) that drop words, never cut
them; two locations of one business are titled by their location label or
street so they do not share a title.

**Three rules the spot pages follow, each for a reason that is not obvious.**

1. **No vendor logos.** `legal/vendor-standard-agreement.html` licenses the logo
   "solely for identifying the Vendor within the WeRewards app". A page built to
   be indexed is not obviously inside that grant. Names, addresses and reward
   menus are not made confidential by either agreement, so those ship. Restoring
   logos is a licence change first and a code change second.
2. **A spot with no active reward is `noindex, follow`, not a 404.** Thin pages
   drag the whole section down, but a 404 would break a real URL for a real
   business mid-setup. `isIndexable()` is the bar, and the sitemap uses it too.
3. **A failed catalogue read is 503 with `Retry-After`, never 500 and never an
   empty 200.** A crawler keeps a 503'd URL and drops a repeatedly-500'd one, and
   a truthful-looking empty directory would replace a good page in the index over
   a transient Supabase blip.

**The service worker must not shadow these.** `public/student/sw.js` registers at
`/` so its scope is the whole origin. Every server-rendered path is listed in its
`FOREIGN` regex; miss one and an installed PWA answers that navigation from
cache, offline serving the student shell at a `/spots/<slug>` URL. Adding a
public route means adding it to `FOREIGN` and bumping `CACHE`.

**`#landing` must never carry `hidden` again.** `[hidden]` is
`display: none !important`, so the whole marketing page was invisible to any
crawler that does not execute JavaScript. It is visually inert to remove because
`#splash` covers the viewport from the first frame until `app.js` has settled
which screen the visitor belongs on.

**Structured data note.** The `<script type="application/ld+json">` blocks are
data, never executed, so helmet's `script-src 'self'` does not block them
(verified against the live policy). They carry vendor-authored text, so
`page-shell.js` escapes `<`, `>` and `&` to `\u00xx` before embedding: a business
name containing `</script>` would otherwise close the block and have the rest of
its name parsed as markup.

**Off-site work the code cannot do.** Google Search Console and Bing Webmaster
Tools verification, sitemap submission, social profiles feeding `SOCIAL_PROFILES`
(the `sameAs` array, on every server page AND the landing page via
`stampSameAs`), setting `INDEXNOW_KEY` on the dyno and running
`npm run indexnow` after a deploy, applying migration-070, and confirming
Cloudflare is neither replacing `/robots.txt` nor challenging Bingbot and
Applebot.

## Tests

`node:test`, no extra runtime deps. `npm test` runs everything; `npm run test:unit`
is the always-on, DB-free subset.

### Migration tests (Docker, no local Supabase)

`test/sql/run.ps1` builds a throwaway `postgres:16` from `schema.sql` + every
migration in order, seeds a realistic pre-migration world, applies the migration
under test, and asserts its runtime behaviour. Docker is on the **PowerShell**
PATH, not Git Bash.

`npm run test:sql` runs it on either laptop — it goes through
`scripts/run-ps.mjs`, which picks `pwsh` on macOS and `pwsh`-or-`powershell` on
Windows (see "Two laptops" in `mds/staging-setup.md`). To call it directly:

```powershell
powershell -File test/sql/run.ps1                        # migration-029 (the default pair)
powershell -File test/sql/run.ps1 -Migration migration-032.sql `
           -Seed seed-032.sql -Behavior behavior-032.sql # vendor campaigns
powershell -File test/sql/run.ps1 -Migration migration-050.sql `
           -Seed seed-050.sql -Behavior behavior-050.sql # trackable QR codes
powershell -File test/sql/run.ps1 -Migration migration-051.sql `
           -Seed seed-051.sql -Behavior behavior-051.sql # nearby spot alerts
powershell -File test/sql/run.ps1 -Migration migration-053.sql `
           -Seed seed-053.sql -Behavior behavior-053.sql # ambassadors
powershell -File test/sql/run.ps1 -Migration migration-063.sql `
           -Seed seed-063.sql -Behavior behavior-063.sql # double points weekend
powershell -File test/sql/run.ps1 -Migration migration-065.sql `
           -Seed seed-065.sql -Behavior behavior-065.sql # NFC tag traffic
powershell -File test/sql/run.ps1 -Migration migration-068.sql `
           -Seed seed-068.sql -Behavior behavior-068.sql # $1 = 1 point conversion
```

Each migration brings its own `-Seed` / `-Behavior` pair, because a seed written
for one migration is dismantled by later ones (030 drops the columns 029's seed
writes). Every seed that creates vendors ends by putting them on 1 point per $1:
migration-068 would otherwise convert that seed's balances and prices before its
own assertions run. `behavior-032.sql` stages the five-vendors-one-student storm and asserts
the student receives exactly one bundle.

### Running the DB tests locally

The integration + security suites need a real Supabase stack and are **opt-in**
(they skip unless `TEST_SUPABASE_URL` is set). Never point them at your pilot DB —
they create and delete users/vendors. With Docker running:

```bash
npx supabase init                 # once — creates supabase/config.toml
npx supabase start                # boots local Postgres + auth + REST; prints keys
```

Apply the schema + every migration to the local DB (they aren't in the CLI's
`migrations/` layout, so pipe them in order), then run the suite against the URL
+ keys `supabase start` printed:

```bash
# schema first, then migration-002 … migration-013, e.g. via:
#   docker exec -i supabase_db_<project> psql -U postgres -d postgres < supabase/schema.sql
# (local-only: also GRANT table privileges to anon/authenticated/service_role,
#  which hosted Supabase does automatically)

TEST_SUPABASE_URL=http://127.0.0.1:54321 \
TEST_SUPABASE_ANON_KEY=<local anon key> \
TEST_SUPABASE_SERVICE_ROLE_KEY=<local service_role key> \
npm run test:integration
```

- **Unit** (`test/*.test.js`) — the pure engagement-scoring math and its
  anti-farming caps (`scoreProfile`), and the `requirePin` gate's no-DB branches.
- **Integration + security** (`test/integration/*.test.js`) — the atomic money
  RPCs (award, single-use redeem, insufficient-balance rollback, expired code,
  void/refund) and the security regressions (anon/authenticated can't execute the
  money RPCs; a PIN route with no `X-Vendor-Pin` returns `PIN_REQUIRED`). These
  are **opt-in**: they skip unless `TEST_SUPABASE_URL` (+ `TEST_SUPABASE_ANON_KEY`,
  `TEST_SUPABASE_SERVICE_ROLE_KEY`) point at a **disposable** project with the
  schema + migrations applied — never your pilot DB. CI runs the unit tests on
  every push/PR (`.github/workflows/ci.yml`); wire the `TEST_SUPABASE_*` secrets
  to run the DB suite there too.

## What's next

The four items previously tracked in [`next-steps.md`](next-steps.md) — tests + CI,
void/refund, vendor self-service settings, and student data export/deletion — are
all implemented (see the sections above).
