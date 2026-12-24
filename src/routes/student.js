import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { supabaseAdmin } from '../lib/supabase.js';
import { computeTierProfile, persistTierSnapshot } from '../lib/tiers.js';
import { requireUser, requireConsent } from '../middleware/auth.js';
import { emitBalance, emitPunch } from '../lib/realtime.js';
import { ocrBusy, recognizeReceipt } from '../lib/ocr.js';
import { geminiReady, readReceiptWithGemini } from '../lib/gemini-receipt.js';
import { matchVendor, extractTotal, extractDateTime, parseIsoDateTime } from '../lib/receipt.js';
// The one definition of floor(dollars * points_per_dollar) — imported, never
// re-derived here. A second copy of that sum in floats would pay a different
// number of points for a receipt than the terminal pays for the same spend; see
// the doc comment on pointsFor() for the amounts where it actually bites.
import { pointsFor } from '../lib/rewards.js';
import { TERMS_VERSION, TERMS_DOCUMENTS } from '../lib/terms.js';
import { isUuid } from '../lib/ids.js';
import { getVapidPublicKey } from '../lib/push.js';
import { apnsEnabled, apnsEndpoint, APNS_PLACEHOLDER } from '../lib/apns.js';
import { claimNearby } from '../lib/nearby.js';
import { logNotification, deviceLabelFromUA, notificationLogState } from '../lib/notification-log.js';
import { verifyPunchToken, punchBindingHash, punchTimezone, PUNCH_BINDING_COOKIE } from '../lib/punch.js';
import { attributeReferral, activeReferralProgram, REFERRAL_DEFAULTS } from '../lib/referrals.js';
// The bonus window (migration-063). A receipt claim ends in award_points just
// as a counter award does, so it has to multiply by the same thing — a window
// that applied at the till and not to the paper receipt for the same purchase
// is the kind of inconsistency a student notices and reports.
import { bonusBoost, logBonusWindowCredit, studentBonusWindow } from '../lib/bonus-window.js';
import { maybeAwardSignupBonus } from '../lib/signup-bonus.js';
import {
  anagramJamReady, activeGameProgram, claimDailyGame, dayIsClaimable, launchToken, launchUrl,
  playerIdFor, boardName, studentDailyGame, utcDay, TOKEN_SECONDS,
} from '../lib/anagram-jam.js';
import { emailEnabled } from '../lib/email.js';
import {
  normalizeStudentEmail,
  linkDomains,
  isStudentAddress,
  studentEmailState,
  accountIdForEmail,
  claimFor,
  issueLinkCode,
  checkLinkCode,
  payLinkBonus,
  recordClaim,
  claimHeldByOther,
  CODE_TTL_MINUTES,
} from '../lib/student-email.js';
import {
  maybeAwardTrackedQr,
  readVisitorCookie,
  findByCode as findTrackedQrByCode,
  normalizeCode as normalizeTrackedQrCode,
  TRACKED_QR_COOKIE,
} from '../lib/tracked-qr.js';
import {
  attributeSignup as attributeAmbassadorSignup,
  findByUserId as findAmbassadorByUserId,
  findByCode as findAmbassadorByCode,
  normalizeCode as normalizeAmbassadorCode,
  readAmbassadorCookie,
  AMBASSADOR_COOKIE,
} from '../lib/ambassadors.js';
import { loadVendorCatalogue, loadRecommendedVendorIds } from '../lib/cache.js';
// The installed app's half of NFC tap counting (migration-065): the same ref
// normaliser and catalogue lookup the landing page uses, under the same cap,
// so a tap counts the same whichever door it came in by.
import { publicSpotByRef, normalizeTapRef } from '../lib/spots-page.js';
import { recordNfcTap, hashVisitor, withTimeout, CATALOGUE_WAIT_MS } from '../lib/nfc-taps.js';
// Where a vendor's points live (migration-044). Nothing in this file re-derives
// that rule inline: a second copy of it that disagreed with the SQL functions
// would show a customer one balance and charge them from another.
import { readPurses, balanceFor, poolVendorIds, poolVendorIdsById } from '../lib/pools.js';
// Spot reviews (migration-066). The Google rule that shapes this feature is
// written up at the top of that file; read it before changing what pays.
import {
  REVIEW_CONFIG,
  REVIEWS_UNAVAILABLE,
  isReviewsSchemaMissing,
  parseReviewInput,
  reviewAuthorName,
  checkOnsite,
  hadRecentVisit,
  loadReviewSummaries,
  reviewSummariesOrEmpty,
  invalidateReviewSummaries,
  listSpotReviews,
  publicReview,
  readReviewSettings,
} from '../lib/reviews.js';

const router = Router();

/**
 * How far back "Recent spots" looks. Any activity inside this window — a
 * purchase, a redemption, a receipt claim (which writes an 'earn'), or a
 * scanned visit — puts a spot on the Home carousel.
 *
 * Seven days is a week of habit rather than a month of history: the row is
 * meant to answer "where have I been lately", and at a 30-day window a student
 * who tried somewhere once in week one would still be looking at it in week
 * four. Students with nothing in the window get the Recommended list instead,
 * so a short window never leaves the carousel empty.
 */
const RECENT_WINDOW_DAYS = 7;

/**
 * How far back the Spots tab's "Recent" filter looks, as `spotsRecent`.
 *
 * Longer than the Home row on purpose. The row is ambient and has to stay a
 * week of habit (see above); the filter is something a student opens to find
 * "that place I went a few weeks ago", and a 7-day lens hid exactly that spot.
 * Separate from RECENT_WINDOW_DAYS for the same reason NEW_VENDOR_WINDOW_DAYS
 * is: tuning one should never silently move the other.
 */
const SPOTS_RECENT_WINDOW_DAYS = 30;

/**
 * How long a spot counts as newly joined, for the NEW strip at the top of the
 * Spots tab.
 *
 * Deliberately a SEPARATE constant from RECENT_WINDOW_DAYS even though both are
 * currently 7. They measure different things — one is the age of the vendor,
 * the other is the freshness of this student's own activity — and tuning one
 * should never silently move the other.
 */
const NEW_VENDOR_WINDOW_DAYS = 7;

// Every route here needs a valid session.
router.use(requireUser);

// ============================================================
// Consent + exit rights — reachable WITHOUT current consent.
//
// A student who hasn't agreed (or who declines a revision) can still get their
// data out and delete their account. Making export/delete conditional on
// accepting new terms would hold someone's own data hostage to their agreement,
// which is exactly backwards, and the Privacy Policy promises export "at any
// time." Everything below the requireConsent line is the actual service.
// ============================================================

/**
 * GET /api/me/consent
 * What the app asks right after sign-in to decide whether to show the modal.
 * `accepted: false` means: never agreed, or agreed to a superseded version.
 */
router.get('/consent', async (req, res, next) => {
  try {
    const { data: profile, error } = await supabaseAdmin
      .from('profiles')
      .select('terms_accepted_at, terms_version, is_vendor')
      .eq('user_id', req.user.id)
      .maybeSingle();
    if (error) throw error;

    const accepted = Boolean(profile?.terms_accepted_at) && profile.terms_version === TERMS_VERSION;

    // Someone signing in with an address that is already PART of an account
    // (migration-057) — almost always their own, months after they linked it.
    // Surfaced here so the app can explain instead of showing a consent modal
    // that accept-terms is about to refuse. Only asked for an account that does
    // not exist yet; an existing student is never in this case.
    const linkedElsewhere = profile ? null : await claimHeldByOther(req.user.email, req.user.id);

    res.json({
      accepted,
      linkedElsewhere,
      // True when they previously agreed to an older version — the modal says
      // "our terms have changed" rather than greeting them as a new user.
      isRevision: Boolean(profile?.terms_accepted_at) && !accepted,
      // Dual-role flag (migration-035): this student account also runs a vendor.
      isVendor: Boolean(profile?.is_vendor),
      termsVersion: TERMS_VERSION,
      documents: TERMS_DOCUMENTS,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * Decide which stashed code belongs to ONE of the two attribution features that
 * run at accept-terms, given what the client posted and what that feature's own
 * cookie holds.
 *
 * ⚠ WHY THIS IS NOT `req.body?.trackedQr ?? cookieCode`. It was, for both
 * features, and `??` only falls through on null/undefined — so ANY non-null
 * string the client posted suppressed the cookie for BOTH of them. That is not a
 * theoretical shape problem: the client keeps exactly ONE stash (wr-pending-qr,
 * overwritten on every /?qr= landing) and GET /r/:code hands the same ?qr=
 * parameter to banner codes AND ambassador codes, so whenever the last scan
 * belonged to the OTHER feature the body arrives carrying a code this one cannot
 * resolve. maybeAwardTrackedQr would reject a 6-character ambassador code in
 * normalizeCode (banner codes are exactly 8) and return null without ever
 * reading wrw_qr — losing the banner's award and its tracked_qr_signups row; in
 * the other order a banner code uppercases into a perfectly valid ambassador
 * shape, findByCode misses, and an ambassador loses the recruit and the payout.
 * Both cookies were sitting there naming the right code.
 *
 * So each feature picks for itself. The body still wins where it can (it is the
 * stash that survives a cleared cookie, and the cookie the one that survives a
 * cleared localStorage or a private tab), but only while it actually names one of
 * THIS feature's codes:
 *   - wrong shape for this feature → the cookie, which used to go unread.
 *   - right shape but unknown here, while the cookie names something else → the
 *     cookie. Shape alone cannot separate the two features, because a banner code
 *     is 8 characters of a lowercase alphabet and uppercases straight into the
 *     ambassador 3-10 [A-Z0-9] shape, so the only honest test left is whether
 *     this feature can resolve it. That costs ONE extra select, and only on the
 *     mixed-stash path where the two codes actually disagree.
 *
 * A failed lookup keeps the body code: the evaluator is about to run the same
 * query and is best-effort about it either way, and moving credit from one code
 * to another on the strength of a dropped connection is the one outcome here
 * that would be worse than the bug this replaces.
 *
 * @param normalize the feature's own normalizeCode. Handed strings ONLY — see
 *   codeOf below, and why that is this frame's job rather than the normalizer's.
 * @param resolve the feature's own findByCode — it THROWS on a query failure,
 *   which is why the call is wrapped.
 */
async function attributionCodeFor({ bodyCode, cookieCode, normalize, resolve, label }) {
  /* ⚠ THE TYPE GATE LIVES HERE TOO, not only inside the normalizers, and that
     redundancy is the point. bodyCode is raw JSON off the request body, and this
     function is called as an ARGUMENT EXPRESSION in accept-terms below — that is,
     outside maybeAwardTrackedQr / attributeSignup, whose own try/catch used to
     swallow everything a junk code could do. A normalizer that COERCES instead of
     gating (`String(raw ?? '')`, which is what src/lib/tracked-qr.js had) does not
     return null for `{ "trackedQr": { "toString": 1 } }` — String() on an object
     with no usable toString throws TypeError. That escaped to server.js's global
     handler, which has no branch for it: an error_logs row plus a web push to
     EVERY subscribed operator, and a 500 for a student whose profile upsert had
     already committed. tracked-qr's normalizeCode now gates the type itself, the
     way src/lib/ambassadors.js and src/lib/referrals.js always did, so all three
     features finally agree — but this line is why the route no longer DEPENDS on
     that, and a fourth feature wired in here cannot reopen the hole.

     Totality only. Nothing about which code wins changes: a non-string was never
     a code under any of the three normalizers. */
  const codeOf = (raw) => (typeof raw === 'string' ? normalize(raw) : null);

  const body = codeOf(bodyCode);
  // Not one of this feature's codes at all — wrong shape for it, or not a string
  // at all. Whatever the cookie holds is the only candidate left, and passing it
  // on is the whole fix. This is also the branch that keeps a non-string out of
  // the evaluators entirely: every other return below hands back bodyCode, and
  // none of them is reachable until `body` has proved bodyCode was a string.
  if (!body) return cookieCode;

  const cookie = codeOf(cookieCode);
  // Nothing usable in the cookie for this feature, or it names the very same
  // code: no question to answer, and no lookup worth paying for. The cookie is
  // normally written by GET /r/:code only after that code resolved, but a request
  // can carry any cookie value it likes, so "usable" is checked rather than
  // assumed.
  if (!cookie || cookie === body) return bodyCode;

  // Two different codes, both plausible here. Only a lookup can say whether the
  // posted one is ours.
  try {
    if (await resolve(bodyCode)) return bodyCode;
  } catch (err) {
    console.warn(`[${label}] code lookup failed while choosing an attribution code: ${err?.message ?? err}`);
    return bodyCode;
  }
  return cookieCode;
}

/**
 * POST /api/me/accept-terms  { agreedToTerms }
 *
 * Creates the profile — this is where a WeRewards account actually begins.
 * Before migration-022 a DB trigger did it at OAuth time; now nothing exists
 * until this call succeeds, so declining leaves no account behind.
 *
 * One flag, matching the modal's single checkbox. Accepting the Terms carries
 * the 18+ representation with it (ToS §2), so age isn't collected separately.
 */
router.post('/accept-terms', async (req, res, next) => {
  try {
    const { agreedToTerms } = req.body ?? {};
    if (agreedToTerms !== true) {
      return res.status(400).json({
        error: 'CONSENT_INCOMPLETE',
        message: 'You must agree to the Terms and Privacy Policy to continue.',
      });
    }

    const now = new Date().toISOString();
    // Identity comes from the verified token, never the request body — a client
    // must not be able to name someone else's account or spoof a display name.
    const { id: userId, email } = req.user;
    const name = req.user.name ?? (email ? email.split('@')[0] : null);

    // ⚠ THE RETURNING MERGED-AWAY ADDRESS (migration-057). This address may
    // already be PART of somebody's account — theirs, most likely, from the day
    // they linked it — and Google will happily mint a brand-new auth user for
    // it anyway. Letting the upsert below run would build an empty profile on
    // top of a merged identity, and the student would read that as their points
    // having vanished.
    //
    // Only blocks a genuinely NEW account. Someone who already has a profile is
    // re-accepting a revised TERMS_VERSION and must never be stopped: that path
    // is how an existing student keeps using the app at all.
    const { data: existing, error: exErr } = await supabaseAdmin
      .from('profiles').select('user_id').eq('user_id', userId).maybeSingle();
    if (exErr) throw exErr;

    if (!existing) {
      const held = await claimHeldByOther(email, userId);
      if (held) {
        return res.status(409).json({
          error: 'EMAIL_LINKED_ELSEWHERE',
          message: held.signInWith
            ? `This email is already part of your WeRewards account. Sign in with ${held.signInWith} instead — your points and visits are all there.`
            : 'This email is already part of another WeRewards account. Sign in with that one instead.',
          signInWith: held.signInWith,
        });
      }
    }

    // Upsert, not insert: re-accepting after a terms revision hits an existing
    // row, and a double-submit (double-tap, retry) must not 500.
    const { data: profile, error: upsertErr } = await supabaseAdmin
      .from('profiles')
      .upsert(
        { user_id: userId, email, name, terms_accepted_at: now, terms_version: TERMS_VERSION },
        { onConflict: 'user_id' }
      )
      // created_at decides whether a signup bonus applies: it is the signup
      // moment, since this upsert is what creates the profile (migration-022).
      .select('created_at')
      .single();
    if (upsertErr) throw upsertErr;

    // Append-only evidence trail. Best-effort: if this insert fails we do NOT
    // fail the request — the student has consented and blocking them on an audit
    // write would be worse than a gap. The failure surfaces in error_logs.
    const { error: logErr } = await supabaseAdmin.from('terms_acceptances').insert({
      user_id: userId,
      terms_version: TERMS_VERSION,
      ip: req.ip ?? null,
      user_agent: (req.get('user-agent') ?? '').slice(0, 500) || null,
    });
    if (logErr) console.error('terms_acceptances insert failed:', logErr.message);

    // Signup bonus (migration-040). This is the signup moment, so it is where
    // the bonus is decided. maybeAwardSignupBonus never throws — consent must
    // succeed whether or not a bonus does — and is idempotent per account, so a
    // student re-accepting a revised TERMS_VERSION is not paid a second time.
    const signupBonus = await maybeAwardSignupBonus({
      userId,
      email,
      profileCreatedAt: profile?.created_at,
    });

    // Poster/banner QR attribution (migration-050). Same contract as the signup
    // bonus above and for the same reason: this is the signup moment, and a
    // payout that fails must not cost the student their consent.
    //
    // TWO SOURCES, because either one alone loses real students. The body is
    // what app.js stashed out of ?qr= at boot, which survives a cleared cookie;
    // the httpOnly cookie was set by GET /r/<code> itself, which survives a
    // cleared localStorage and a private-mode tab. attributionCodeFor() is what
    // picks between them, and its note explains why a plain `??` here quietly
    // threw one of the two away. Neither source is trusted for anything but
    // naming a banner — the money is decided server-side, and migration-039's
    // UNIQUE (ref_id, kind) index caps it at once per account however many codes
    // a client sends.
    const qrFromCookie = readVisitorCookie(req)?.code ?? null;
    const qrBonus = await maybeAwardTrackedQr({
      userId,
      rawCode: await attributionCodeFor({
        bodyCode: req.body?.trackedQr,
        cookieCode: qrFromCookie,
        normalize: normalizeTrackedQrCode,
        resolve: findTrackedQrByCode,
        label: 'tracked-qr',
      }),
      profileCreatedAt: profile?.created_at,
    });
    // Consumed. Clearing is belt and braces over the ten-minute new-account
    // window in the evaluator, and the path MUST match the one it was set with.
    if (qrBonus) res.clearCookie(TRACKED_QR_COOKIE, { path: '/' });

    // Ambassador attribution (migration-053). Same two sources as the banner
    // above and the same never-throws contract, but NO MONEY MOVES HERE — this
    // writes one row saying who recruited this account and nothing else. It is
    // therefore not reported back to the client: there is no bonus to announce,
    // and a key in this response that the student app renders nothing for is a
    // key somebody later mistakes for one.
    //
    // ⚠ BOTH EVALUATORS RUN, and that is correct rather than an oversight. A
    // student who genuinely scanned a banner AND an ambassador's code is credited
    // to both, which is what two separate programs should do — there is no double
    // spend to prevent, because this half spends nothing.
    //
    // But they must be handed a code EACH, not the same string twice. The `?qr=`
    // handoff is shared between the two features while the client's stash is not,
    // so one of the two codes in play arrives in the body and the other only in
    // its cookie; attributionCodeFor() decides which belongs to this half, and
    // the note on it spells out what the old shared `??` expression lost.
    const ambFromCookie = readAmbassadorCookie(req)?.code ?? null;
    const ambassador = await attributeAmbassadorSignup({
      userId,
      rawCode: await attributionCodeFor({
        bodyCode: req.body?.trackedQr,
        cookieCode: ambFromCookie,
        normalize: normalizeAmbassadorCode,
        resolve: findAmbassadorByCode,
        label: 'ambassadors',
      }),
      profileCreatedAt: profile?.created_at,
    });
    if (ambassador) res.clearCookie(AMBASSADOR_COOKIE, { path: '/' });

    res.json({ ok: true, termsVersion: TERMS_VERSION, acceptedAt: now, signupBonus, qrBonus });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/decline
 * The student read the terms and said no. Deletes the auth user, which is all
 * that exists for a first-time signup — no profile was ever created.
 *
 * For someone who HAD accepted and is declining a revision, this is a real
 * account deletion, so the client must confirm before calling it. Same
 * underlying operation as /delete; kept separate so the two intents are
 * distinguishable in logs and so the client can word each one properly.
 *
 * Dual-role guard (migration-035): if this login is ALSO vendor staff (a
 * vendor exploring the student side and saying no thanks), deleting the auth
 * user would cascade vendor_staff away and destroy their terminal login.
 * Instead, remove only the student side: the profiles row if one exists.
 *
 * FORGETS THE PUSH ENDPOINTS FIRST, exactly as /delete does — the two do the
 * same deletion and had drifted. push_subscriptions carries no foreign key on
 * user_id (see forgetPushSubscriptions at the foot of this file), so nothing
 * about deleting the auth user or the profile reaches it, and the rows would
 * have outlived the account they belong to. That matters most for the very case
 * this route exists to serve on the revision path: someone declining new terms
 * has been USING the app, so they are the student most likely to have a live
 * subscription — the first-time decliner this was written for has none.
 */
router.post('/decline', async (req, res, next) => {
  try {
    await forgetPushSubscriptions(req.user.id);

    const { count, error: staffErr } = await supabaseAdmin
      .from('vendor_staff')
      .select('vendor_id', { count: 'exact', head: true })
      .eq('user_id', req.user.id);
    if (staffErr) throw staffErr;

    if (count) {
      const { error } = await supabaseAdmin
        .from('profiles')
        .delete()
        .eq('user_id', req.user.id);
      if (error) throw error;
      return res.json({ ok: true, keptVendorLogin: true });
    }

    const { error } = await supabaseAdmin.auth.admin.deleteUser(req.user.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/nfc-tap  { ref }
 * The installed iOS app reporting a counter tag it handled itself. That tap
 * never reaches GET /t: the app claims /t/* as a Universal Link (the
 * apple-app-site-association file server.js serves), so iOS opens the app
 * straight away and the landing page, which is where a web tap is counted,
 * is never served. Without this the spots with the most installed customers
 * would show the FEWEST taps in /admin, which is the opposite of the truth.
 * src/lib/nfc-taps.js carries the rest of the reasoning.
 *
 * NO CONSENT GATE, deliberately, which is why it sits above the line rather
 * than with the service: the tap happened whether or not this account has
 * agreed to the current terms, and a count is not a service rendered to the
 * student. requireUser still applies (router-wide), so the row is tied to a
 * real account and the visitor hash is derived from the account id instead of
 * a cookie, which the app does not share with Safari anyway.
 *
 * Always 204. The client fires this and forgets it (public/student/app.js),
 * so no status could change anything, and a tap must never be made to look
 * like a failure to the person holding the phone. 400 only when there is no
 * ref at all, which is a client bug rather than a tap.
 *
 * Only the installed app calls this. A tag opened in the browser is counted
 * by the landing page, and the client never reports a ?spot= it took off a
 * URL, so a web tap is not counted twice.
 */
router.post('/nfc-tap', async (req, res, next) => {
  try {
    const raw = req.body?.ref;
    if (typeof raw !== 'string') {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'ref is required.' });
    }
    const ref = normalizeTapRef(raw);
    if (!ref) console.warn(`[nfc-tap] malformed ref from the app: ${raw.slice(0, 40)}`);

    // Same lookup and the same cap as the landing page. A catalogue blip must
    // not hold the app's request open, and an unresolved ref still counts: it
    // is recorded against the ref alone, which is how a stale slug on a tag
    // becomes visible to the operator.
    let spot = null;
    if (ref) {
      try {
        spot = await withTimeout(publicSpotByRef(ref), CATALOGUE_WAIT_MS);
      } catch (err) {
        console.warn(`[nfc-tap] catalogue read failed for ${ref} (app): ${err?.message ?? err}`);
      }
    }

    // Awaited rather than fired and forgotten: the write is bounded (see
    // WRITE_TIMEOUT_MS there), it never throws, and a 204 that means "counted"
    // is worth more to a test than one that means "received".
    await recordNfcTap({
      ref: ref || 'generic',
      vendorId: spot?.id ?? null,
      known: Boolean(spot),
      source: 'app',
      visitorHash: hashVisitor(`u:${req.user.id}`),
      userId: req.user.id,
      userAgent: req.headers['user-agent'],
    });
    res.status(204).end();
  } catch (err) {
    next(err);
  }
});

// ============================================================
// The service itself. Every route below carries requireConsent: using
// WeRewards — earning, redeeming, browsing — requires current agreement.
// ============================================================

/**
 * Every vendor this student has ever transacted with or scanned a visit at
 * (migration-048). Drives the `visited` flag below, which is how the
 * Recommended row knows not to recommend somewhere they already go.
 *
 * Returns `null` — NOT an empty array — when the RPC is unavailable, because
 * the two mean opposite things to the caller: an empty array is "this student
 * has been nowhere", which is a real and common state (every new signup), while
 * null is "we could not find out". Answering the second with the first would
 * hand a five-year regular a row of the five spots they visit most.
 *
 * Warns at most hourly, THROTTLED RATHER THAN LATCHED. This runs on the hottest
 * read in the app — every home open, every socket push — so an unthrottled warn
 * would fill the log with the same line thousands of times an hour and bury
 * everything else. But a once-per-process latch is worse than it looks: a single
 * gateway blip would burn the one warning the process will ever emit, and every
 * real failure after that — the function dropped, the grant lost — would be
 * completely silent. An hourly window gives up almost all of the noise and none
 * of the signal.
 *
 * (That blip is now also less likely to get this far: this RPC is declared
 * `stable`, so it is in READ_ONLY_RPCS and src/lib/supabase.js retries it once
 * despite PostgREST mounting it as a POST. The throttle stands on its own
 * reasoning regardless — the failures worth hearing about are the permanent
 * ones, which no retry fixes.)
 */
const VISITED_WARN_INTERVAL_MS = 60 * 60_000;
let visitedRpcWarnedAt = 0;
async function visitedVendorIds(userId) {
  const { data, error } = await supabaseAdmin.rpc('student_visited_vendor_ids', {
    p_user_id: userId,
  });
  if (error) {
    const now = Date.now();
    if (now - visitedRpcWarnedAt >= VISITED_WARN_INTERVAL_MS) {
      visitedRpcWarnedAt = now;
      console.warn(
        `[balances] student_visited_vendor_ids unavailable, falling back (run migration-048?): ${error.message}`
      );
    }
    return null;
  }
  return (data ?? []).map((r) => r.vendor_id);
}

/**
 * The once-per-student free items (migration-067), and which of them this
 * student has already had: a redeem row that was not undone.
 *
 * NEVER THROWS, and falls back to "no once-only items" — the same footing as
 * reviewSummariesOrEmpty, for the same reason: this is the read behind every
 * home screen, and a missing column (067 not applied yet) or a blip must not
 * take that down. The fallback only shows a used item as still on offer, and
 * create_redeem_code refuses it with ONE_TIME_ITEM_USED when tapped.
 *
 * Kept OUT of the cached catalogue on purpose. Naming once_per_student in that
 * select would make the whole home screen depend on the migration having run.
 */
const ONE_TIME_WARN_INTERVAL_MS = 60 * 60_000;
let oneTimeWarnedAt = 0;
async function oneTimeRewardState(userId) {
  const none = { once: new Set(), used: new Set() };
  try {
    const { data: onceRows, error } = await supabaseAdmin
      .from('rewards').select('id').eq('once_per_student', true).eq('active', true);
    if (error) throw error;
    const ids = (onceRows ?? []).map((r) => r.id);
    if (!ids.length) return none;
    const { data: usedRows, error: usedErr } = await supabaseAdmin
      .from('transactions')
      .select('reward_id')
      .eq('user_id', userId)
      .eq('type', 'redeem')
      .in('reward_id', ids)
      .is('reverses', null)
      .is('reversed_by', null);
    if (usedErr) throw usedErr;
    return { once: new Set(ids), used: new Set((usedRows ?? []).map((t) => t.reward_id)) };
  } catch (err) {
    const now = Date.now();
    if (now - oneTimeWarnedAt >= ONE_TIME_WARN_INTERVAL_MS) {
      oneTimeWarnedAt = now;
      console.warn(`[balances] once-only items unavailable, showing none (run migration-067?): ${err?.message ?? err}`);
    }
    return none;
  }
}

/**
 * GET /api/me/balances
 * All vendors + this student's balance at each (0 if never visited),
 * plus each vendor's active rewards so the app can show "1 punch away" style progress.
 *
 * "Balance at each" means the PURSE the vendor spends from (migration-044): its
 * own point_balances row, or its pool's if it is in one. A pooled spot the
 * student has never walked into therefore shows the chain's balance rather than
 * a zero, which is the entire point of a pool.
 */
router.get('/balances', requireConsent, async (req, res, next) => {
  try {
    // Compared as epoch ms, not as strings: Postgres hands timestamptz back as
    // '…+00:00' while toISOString() produces '…Z', so a lexicographic compare of
    // the two would be wrong in a way that only shows up at certain times of day.
    const recentSinceMs = Date.now() - RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    const spotsRecentSinceMs = Date.now() - SPOTS_RECENT_WINDOW_DAYS * 24 * 60 * 60 * 1000;
    // One read serves both recent windows: the wider is fetched and each set is
    // cut out of it below, rather than a second pair of activity queries.
    const activitySince = new Date(Math.min(recentSinceMs, spotsRecentSinceMs)).toISOString();
    const newSinceMs = Date.now() - NEW_VENDOR_WINDOW_DAYS * 24 * 60 * 60 * 1000;

    const [
      vendors,
      purses,
      { data: cards, error: cErr },
      { data: favorites, error: fErr },
      { data: recentTxns, error: rErr },
      { data: recentPunches, error: pErr },
      recommended,
      visited,
      reviewSummaries,
      oneTime,
    ] = await Promise.all([
      // The catalogue half of this payload is IDENTICAL for every student, and
      // `vendors` has no index beyond its primary key — so filtering on `active`
      // and sorting by `created_at` is a sequential scan plus a sort. Uncached,
      // that ran once per student per home open, per socket reconnect, and on
      // every back-out of a vendor screen. See src/lib/cache.js; the per-student
      // reads below are deliberately NOT cached.
      loadVendorCatalogue(),
      // Every purse this student holds, not just their per-vendor rows: since
      // migration-044 a pooled spot spends from pool_balances instead, and a
      // read of point_balances alone would show a 0 on a card whose chain is
      // holding the student's points. Two user-keyed queries whatever the
      // catalogue size (see src/lib/pools.js), so this stays one extra lookup
      // rather than one per card.
      readPurses(req.user.id),
      // Visit counters (migration-029): exactly one row per (student, vendor).
      supabaseAdmin.from('punch_cards').select('vendor_id, punches').eq('user_id', req.user.id),
      // Saved spots (migration-041) — the heart on each Spots row. PK-prefixed
      // on user_id, so this is an index scan bounded by how many the student saved.
      supabaseAdmin.from('vendor_favorites').select('vendor_id').eq('user_id', req.user.id),
      // "Recent spots" part 1: anything bought or redeemed in the window. Uses
      // idx_tx_user_vendor_time (user_id leading), so it is a prefix scan.
      // `community_transfer` is excluded on purpose — moving pooled points into
      // a vendor happens inside the app, not at a counter, so it is not a visit.
      supabaseAdmin
        .from('transactions')
        .select('vendor_id, created_at')
        .eq('user_id', req.user.id)
        .in('type', ['earn', 'redeem'])
        .gte('created_at', activitySince),
      // "Recent spots" part 2: a scanned visit with no purchase attached. A
      // punch is the one kind of activity that writes no transaction row, so
      // without this a student who only ever punches would have no recent spots.
      supabaseAdmin
        .from('punches')
        .select('vendor_id, created_at')
        .eq('user_id', req.user.id)
        .gte('created_at', activitySince),
      // The Recommended fallback for a student with no recent activity. Global
      // rather than per-student, so it is cached like the catalogue.
      loadRecommendedVendorIds(),
      // Everywhere this student has EVER been, so the Recommended row can leave
      // those out (migration-048). Per-student and all-time, which is why it is
      // an RPC and not a .select(): supabase/config.toml caps PostgREST at
      // max_rows = 1000 and an all-time transactions pull would truncate there
      // in silence. Never throws upward — see visitedVendorIds().
      visitedVendorIds(req.user.id),
      // Star rating and review points per spot (migration-066). Cached and
      // global like the catalogue, and NEVER throws: a reviews outage, or the
      // migration not being applied yet, leaves the cards without stars rather
      // than taking the home screen down.
      reviewSummariesOrEmpty(),
      // Once-only free items, and which this student has used (migration-067).
      // Never throws; see oneTimeRewardState.
      oneTimeRewardState(req.user.id),
    ]);
    // readPurses throws its own Supabase errors, so it needs no line here.
    if (cErr) throw cErr;
    if (fErr) throw fErr;
    if (rErr) throw rErr;
    if (pErr) throw pErr;

    // How many ACTIVE spots share each pool, counted off the catalogue that is
    // already in memory. The catalogue IS the active-vendor list, so this is a
    // group-by over rows we have rather than a poolFacts() round trip per card
    // — at 200 vendors that would be 400 extra queries on the busiest read in
    // the app. Same definition of "size" as poolFacts(): active members only,
    // because the number exists to be read out to a customer and a location the
    // operator switched off is not somewhere they can go.
    const poolSizes = new Map();
    for (const v of vendors ?? []) {
      if (v.pool_id) poolSizes.set(v.pool_id, (poolSizes.get(v.pool_id) ?? 0) + 1);
    }
    const visitMap = Object.fromEntries((cards ?? []).map((c) => [c.vendor_id, c.punches ?? 0]));
    const favoriteSet = new Set((favorites ?? []).map((f) => f.vendor_id));
    // Both feeds collapse to the same question — "was I here lately?" — so they
    // merge into one set rather than being ranked. The client orders the Recent
    // row itself; the server only says which spots qualify.
    const since = (rows, ms) => (rows ?? [])
      .filter((r) => new Date(r.created_at).getTime() >= ms)
      .map((r) => r.vendor_id);
    const recentSet = new Set([...since(recentTxns, recentSinceMs), ...since(recentPunches, recentSinceMs)]);
    const spotsRecentSet = new Set([
      ...since(recentTxns, spotsRecentSinceMs),
      ...since(recentPunches, spotsRecentSinceMs),
    ]);
    // Position in the top-N list, so the client can keep the ranking. A vendor
    // that has since been deactivated is already absent from `vendors`, so it
    // simply never gets read back out. This is a CANDIDATE POOL now, not the
    // row itself (src/lib/cache.js → RECOMMENDED_LIMIT): the client drops the
    // spots this student has already been to and then takes five.
    const recommendedRank = new Map(recommended.map((id, i) => [id, i]));
    // Everywhere they have been, all-time (migration-048). `null` back from the
    // RPC means "could not find out" rather than "nowhere", so fall back to the
    // two per-student reads already in hand instead of telling the client this
    // student is brand new. That fallback is NARROWER than the function on
    // purpose — a punch card, or a transaction inside the 7-day recent window —
    // so the worst it does is recommend somewhere they last went months ago,
    // never the reverse.
    const visitedSet = new Set(
      visited ?? [
        ...(cards ?? []).map((c) => c.vendor_id),
        ...since(recentTxns, recentSinceMs),
      ]
    );
    // Is `visited` below an ANSWER or a guess? True only when the RPC replied;
    // false means the fallback above is standing in for it, which knows about a
    // punch card or a purchase in the last week and nothing older.
    //
    // It exists because the two callers want opposite things from a doubt. The
    // Recommended row can live with the guess — the worst it does is suggest
    // somewhere they went two months ago. The app's "new spot unlocked" toast
    // cannot: it makes a CLAIM about a student's whole history out loud, and on
    // the fallback it would make that claim about the regular haunt of anyone
    // whose spot has visits switched off. So the toast reads this and stays
    // quiet rather than saying something false, and lights up on its own the
    // day migration-048 is applied (see the runbook in mds/).
    //
    // Per row because this payload is a bare array with nowhere to hang a
    // top-level field, and adding an envelope would break every reader. It is
    // the same value on every row; the client reads it once. gzip charges
    // almost nothing for the repetition.
    const visitedKnown = visited != null;
    res.json(
      (vendors ?? []).map((v) => {
        return {
          vendorId: v.id,
          name: v.name,
          slug: v.slug,
          address: v.address ?? null,
          latitude: v.latitude ?? null,
          longitude: v.longitude ?? null,
          hasLogo: Boolean(v.has_logo),
          // The purse, not the per-vendor row: for a pooled spot this is the
          // chain's shared balance, for every other spot it is the same
          // point_balances number it has always been (see src/lib/pools.js).
          balance: purses.of(v),
          // Where that number lives (migration-044). All three are null for an
          // unpooled spot, which is every spot today, so a card that gets them
          // renders exactly as it did before. When they are set the app can say
          // whose purse it is instead of leaving a customer to wonder why a
          // balance they never earned here is showing on this card.
          //
          // Additive, deliberately: `balance` keeps its name and meaning, so no
          // existing reader of this payload has to change to keep working.
          poolId: v.pool_id ?? null,
          poolLabel: v.point_pools?.label ?? null,
          poolSize: v.pool_id ? (poolSizes.get(v.pool_id) ?? 0) : null,
          // Earn rate (vendors.points_per_dollar, numeric(6,2) not null default
          // 10), so the app can tell a student what a dollar is worth here
          // instead of leaving them to infer it from a balance. Number() matches
          // how the vendor API hands the same column out (src/routes/vendor.js).
          pointsPerDollar: Number(v.points_per_dollar),
          // Feeds the Move-points picker (community-points.md step 5). Advisory
          // only — the transfer RPC re-checks eligibility server-side.
          acceptsCommunity: Boolean(v.accepts_community_points),
          // A once-only free item this student has already had is left out
          // entirely, so nothing on the home screen offers it again. The rest
          // carry once_per_student so the item sheet can say "one per student".
          rewards: (v.rewards ?? [])
            .filter((r) => r.active && !oneTime.used.has(r.id))
            .map((r) => (oneTime.once.has(r.id) ? { ...r, once_per_student: true } : r)),
          // Visits (migration-029): `enabled` drives the counter + scan button
          // and gates the visits price on every reward row. Each reward carries
          // its own cost_in_visits; there is no vendor-level card any more.
          punch: {
            enabled: Boolean(v.punch_enabled),
            visits: visitMap[v.id] ?? 0,
          },
          // ---- what the Spots tab and the Recent row are built from ----
          // What the place SELLS (migration-042) — the only two facts here that
          // describe the spot rather than this student's history with it, and
          // the whole basis of the filter sheet's cuisine and price rows.
          //
          // An empty array and a null are meaningfully different from an absent
          // key: they mean "this vendor has not said", which the sheet treats as
          // "excluded from a cuisine/price filter" rather than as a match. Sent
          // for every vendor so the client never has to distinguish untagged
          // from unloaded.
          cuisine: Array.isArray(v.cuisine) ? v.cuisine : [],
          priceLevel: v.price_level ?? null,
          // The heart's state (migration-041).
          favorite: favoriteSet.has(v.id),
          // Any activity in the last RECENT_WINDOW_DAYS: bought, redeemed, or
          // scanned a visit. Drives the Home carousel's "Recent spots" row.
          recent: recentSet.has(v.id),
          // The same activity over SPOTS_RECENT_WINDOW_DAYS, for the Spots
          // tab's Recent filter. Always true wherever `recent` is.
          spotsRecent: spotsRecentSet.has(v.id),
          // Rank in the most-visited list, or null. Only read when the student
          // has no recent spots at all, where the carousel shows these instead
          // under a "Recommended" heading rather than opening empty.
          recommendedRank: recommendedRank.has(v.id) ? recommendedRank.get(v.id) : null,
          // Has this student EVER been here — bought, redeemed, or scanned a
          // visit (migration-048)? Separate from `recent`, which is a 7-day
          // window and answers a different question: `recent` is "have I been
          // lately", this is "do I know this place at all". The Recommended row
          // shows only spots where this is false, so it stays an answer to
          // "where should I go next" rather than a list of the student's own
          // habits handed back to them.
          visited: visitedSet.has(v.id),
          // Whether the line above is all-time truth or the 7-day-plus-punches
          // stand-in. Same on every row — see visitedKnown.
          visitedKnown,
          // Joined in the last NEW_VENDOR_WINDOW_DAYS — drives the NEW strip at
          // the top of the Spots tab. `createdAt` rides along so the client can
          // order those newest-first without re-deriving the window: the server
          // owns "how new counts as new", the client owns the ordering.
          isNew: new Date(v.created_at).getTime() >= newSinceMs,
          createdAt: v.created_at,
          // Public star rating ({ avg, count }, avg null until the first
          // review) and what a FIRST review here pays. Both null when reviews
          // are not available, which the app reads as "no reviews section".
          rating: reviewSummaries.available
            ? { avg: reviewSummaries.byVendor.get(v.id)?.avg ?? null, count: reviewSummaries.byVendor.get(v.id)?.count ?? 0 }
            : null,
          reviewPoints: reviewSummaries.available ? (reviewSummaries.byVendor.get(v.id)?.points ?? 0) : null,
        };
      })
    );
  } catch (err) {
    next(err);
  }
});

/* ============================================================
 * Saved spots — the heart on each row of the Spots tab (migration-041).
 *
 * PUT and DELETE rather than one toggle endpoint, and both IDEMPOTENT: the
 * client sends the state it wants, not a flip. A heart is exactly the control
 * that gets double-tapped, and a toggle would turn a duplicate tap (or a retry
 * after a dropped response) into the opposite of what the student saw. Sending
 * the desired state means the same request twice is the same outcome.
 *
 * Both return the full saved list, so the client never has to guess what the
 * server now believes — one response repaints every heart on screen.
 * ============================================================ */

/** The student's saved vendor ids. Shared by both handlers below. */
async function favoriteIds(userId) {
  const { data, error } = await supabaseAdmin
    .from('vendor_favorites')
    .select('vendor_id')
    .eq('user_id', userId);
  if (error) throw error;
  return (data ?? []).map((r) => r.vendor_id);
}

/** PUT /api/me/favorites/:vendorId — save a spot. Idempotent. */
router.put('/favorites/:vendorId', requireConsent, async (req, res, next) => {
  try {
    const vendorId = req.params.vendorId;
    if (!isUuid(vendorId)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Spot not found.' });
    }

    // Only an ACTIVE vendor may be saved. Read from the cached catalogue rather
    // than issuing a lookup: it is the same list the client just rendered from,
    // so a vendor that isn't in it is one the student could not have seen.
    const catalogue = await loadVendorCatalogue();
    if (!catalogue.some((v) => v.id === vendorId)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Spot not found.' });
    }

    // `ignoreDuplicates` makes this ON CONFLICT DO NOTHING against the (user_id,
    // vendor_id) primary key, so saving twice is a no-op rather than a 409.
    const { error } = await supabaseAdmin
      .from('vendor_favorites')
      .upsert({ user_id: req.user.id, vendor_id: vendorId }, { onConflict: 'user_id,vendor_id', ignoreDuplicates: true });
    if (error) throw error;

    res.json({ favorites: await favoriteIds(req.user.id) });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/me/favorites/:vendorId — un-save a spot. Idempotent.
 *
 * No existence check on the vendor: un-saving must keep working for a spot that
 * has since been deactivated, or a student would be stuck with a saved row they
 * can no longer remove. Deleting something that isn't there is a no-op anyway.
 */
router.delete('/favorites/:vendorId', requireConsent, async (req, res, next) => {
  try {
    const vendorId = req.params.vendorId;
    if (!isUuid(vendorId)) {
      return res.status(404).json({ error: 'NOT_FOUND', message: 'Spot not found.' });
    }

    const { error } = await supabaseAdmin
      .from('vendor_favorites')
      .delete()
      .eq('user_id', req.user.id)
      .eq('vendor_id', vendorId);
    if (error) throw error;

    res.json({ favorites: await favoriteIds(req.user.id) });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/punch  { token }  or  { holdId }
 * Claim a punch. `token` is the rotating QR payload scanned in-app (verified
 * here: HMAC + freshness); `holdId` is the camera-scan handoff minted by
 * POST /api/punch/hold before sign-in, which only counts alongside the
 * httpOnly binding cookie from that same browser.
 *
 * ONE RPC call does everything: consuming the hold, deriving the business
 * night from the scanned slot, and applying the once-per-night + card-lifecycle
 * rules — all in a single transaction, so a transient failure rolls the hold's
 * consumption back instead of stranding a student who just signed in.
 * Identity always comes from the verified session, never the request body.
 */
router.post('/punch', requireConsent, async (req, res, next) => {
  try {
    const { token, holdId } = req.body ?? {};
    const args = {
      p_user_id: req.user.id,
      p_vendor_id: null,
      p_token_window: null,
      p_hold_id: null,
      p_binding_hash: null,
      p_timezone: punchTimezone(),
    };

    if (holdId != null) {
      if (!isUuid(String(holdId))) throw new Error('HOLD_INVALID');
      args.p_hold_id = holdId;
      // The vendor and the slot come out of the hold row itself, so a caller
      // can't pair someone else's holdId with a vendor of their choosing.
      args.p_binding_hash = punchBindingHash(req);
    } else {
      const parsed = verifyPunchToken(token);
      if (!parsed) throw new Error('PUNCH_INVALID');
      args.p_vendor_id = parsed.vendorId;
      args.p_token_window = parsed.windowIndex;
    }

    const { data, error } = await supabaseAdmin.rpc('punch_in', args);
    if (error) throw error;
    if (!data?.length) throw new Error('PUNCH_INVALID');

    const row = data[0];
    const vendorId = row.vendor_id;
    // The hold is spent; the cookie has nothing left to authorize.
    if (args.p_hold_id) res.clearCookie(PUNCH_BINDING_COOKIE, { path: '/' });

    // `visit: true` because that is literally what a punch is — punch_in wrote
    // a `punches` row, which is the second half of what GET /balances counts as
    // recent activity, so the Recent row can take this spot on the event.
    const payload = { vendorId, visits: row.new_punches, visit: true };
    // Other devices this student has open re-sync their visit counter. No
    // `redeemed` flag: that one is the vendor's redemption push, which toasts.
    emitPunch(req.user.id, payload);

    const { data: vendorRow } = await supabaseAdmin.from('vendors').select('name').eq('id', vendorId).maybeSingle();
    res.json({ ...payload, vendorName: vendorRow?.name ?? 'this spot' });
  } catch (err) {
    next(err);
  }
});

// ---- Receipt scanning (migration-038) ----
// The photo arrives as a base64 data-URL in JSON (house style — vendor logos
// travel the same way) and is gone when this request ends: never written to
// disk, the DB, or a log line. Everything the claim depends on (vendor, total,
// printed time) is decided server-side — a client-supplied value would be
// minted points for anyone with curl.
//
// Two readers, in order:
//   1. lib/gemini-receipt.js (Google Gemini) when GEMINI_API_KEY is set. It
//      both judges whether the photo is a genuine printed receipt and returns
//      the fields directly. This is the ONLY forgery check in the system.
//   2. lib/ocr.js (tesseract, in-process) when that call couldn't be made or
//      couldn't complete for reasons NOTHING ABOUT THIS IMAGE CHOSE — no key,
//      quota gone, the breaker open, a socket error, a non-2xx, a timeout. Text
//      only, no authenticity judgement.
// A fraud verdict from (1) is final and never retried through (2) — tesseract
// would happily read a photographed screen and pay out on it. Neither is a LOST
// verdict from (1) (`{ unreadable: true }`: truncated output, a safety block, no
// verdict in otherwise valid JSON): the image itself can provoke all three, so
// sending it on to a reader with no authenticity check would let a forger pick
// the reader that cannot catch them. That answers RECEIPT_UNREADABLE — retake
// the photo.
//
// A TIMEOUT counts as an outage, not a lost verdict, even though a slow image
// can provoke one. The 9s ceiling is tight and a hanging Gemini is a real
// outage; classing it as unreadable would mean it never opened the breaker, so
// the tesseract fallback would stay switched off for the whole incident and
// every student would be told to retake a photo that was fine. Availability of
// the feature wins over one bypass the breaker was built to absorb.
//
// PRIVACY: with a key set, the image is POSTed to Google for the life of this
// request (Privacy Policy §4). It is still never persisted by us, and the
// transcription is never logged.
const RECEIPT_DATA_URL = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/;
const RECEIPT_MAX_CHARS = 6_000_000; // ~4.5MB decoded; the client sends ~0.3-1MB
const RECEIPT_MAX_DOLLARS = 200;     // mirror of MAX_AWARD_DOLLARS (routes/vendor.js)
// Whole-request budget, kept under Heroku's 30s H12 cutoff so a slow AI call
// followed by a tesseract fallback still answers the student instead of dying
// mid-connection. Whatever the AI pass doesn't spend, tesseract gets.
const RECEIPT_DEADLINE_MS = 27_000;
// Only reject as fake when the model is actually sure. Below this a "false"
// verdict is treated as "couldn't tell" and the claim proceeds on its merits:
// a creased, badly-lit, genuine receipt must not be called a forgery, and the
// $200 cap plus the (vendor, time, total) dedup key still bound the damage.
const RECEIPT_FAKE_MIN_CONFIDENCE = 0.7;

/**
 * POST /api/me/receipt  { image }
 * Claim points for a paper receipt. claim_receipt() is one atomic transaction:
 * freshness window, 3/day cap, the counter double-dip check, the UNIQUE
 * (vendor, printed time, total) insert — first scanner wins — and the award
 * itself via award_points (same tier math as a terminal award).
 */
router.post('/receipt', requireConsent, async (req, res, next) => {
  try {
    const startedAt = Date.now();
    // Saturation first: 503 before decoding a single byte of base64. Only when
    // tesseract is the primary reader, though — with the AI reader up, the wasm
    // worker is the fallback, and 503-ing a scan because IT is busy would
    // refuse a request that was never going to touch it.
    if (!geminiReady() && ocrBusy()) throw new Error('RECEIPT_BUSY');

    const image = req.body?.image;
    const m = (typeof image === 'string' && image.length <= RECEIPT_MAX_CHARS)
      ? RECEIPT_DATA_URL.exec(image)
      : null;
    if (!m) throw new Error('RECEIPT_IMAGE_INVALID');
    const [, mimeType, base64] = m;

    // Reader 1. Three outcomes, kept apart here exactly as the contract at the
    // head of src/lib/gemini-receipt.js states them:
    //   null                  the call could not be made or completed for reasons
    //                         nothing about this image chose (no key, breaker
    //                         open, quota gone, socket error, non-2xx, timeout)
    //                         → reader 2.
    //   { unreadable: true }  the reader WAS reached and its verdict was lost.
    //   anything else         a verdict, genuine or not.
    const ai = await readReceiptWithGemini(base64, mimeType);

    // A LOST VERDICT IS NOT AN OUTAGE, and this line is the reason the
    // distinction exists. Output truncated at the token ceiling, an interaction
    // that came back not-'completed' (a safety block), and valid JSON carrying
    // no verdict at all: all three are steerable by the uploaded bytes, so
    // treating them like a Gemini outage would let someone with a crafted image
    // CHOOSE tesseract — the reader that has no authenticity check at all — and
    // then be paid on whatever text it finds. Worse, three of them in a row used
    // to open the 60s breaker, which skipped the forgery gate for every other
    // student scanning at the time (fixed in gemini-receipt.js: these no longer
    // count toward the streak).
    //
    // So the claim stops and asks for another photo. For the innocent case that
    // dominates this path — a folded, dim, half-framed receipt whose
    // transcription blew the output budget — a retake is also simply the right
    // answer. RECEIPT_UNREADABLE is already the 400 that says so (server.js).
    if (ai?.unreadable) throw new Error('RECEIPT_UNREADABLE');

    // A confident forgery verdict ends the claim here. Note what is NOT done:
    // no retry through tesseract, which cannot see a screen bezel or a cloned
    // total and would simply pay out.
    if (ai && !ai.isReceipt && ai.confidence >= RECEIPT_FAKE_MIN_CONFIDENCE) {
      throw new Error('RECEIPT_NOT_GENUINE');
    }

    // Reader 2, only if reader 1 was never reachable at all (the null above — a
    // lost verdict already threw). It gets whatever is left of the request
    // budget, since the AI attempt already spent some of it.
    let text = ai?.rawText ?? '';
    if (!ai) {
      const buf = Buffer.from(base64, 'base64');
      try {
        text = await recognizeReceipt(buf, RECEIPT_DEADLINE_MS - (Date.now() - startedAt));
      } finally {
        buf.fill(0); // the image's only server-side copy dies with this request
      }
      if (!text || text.trim().length < 12) throw new Error('RECEIPT_UNREADABLE');
    }
    // The AI answered but read nothing off the image (out of focus, thumb over
    // the header). Say "unreadable" rather than letting an empty transcription
    // fall through to the vendor matcher and come back as "no such spot".
    if (ai && !ai.vendorName && ai.total == null && text.trim().length < 12) {
      throw new Error('RECEIPT_UNREADABLE');
    }

    const { data: vendors, error: vErr } = await supabaseAdmin
      .from('vendors')
      // pool_id rides along so the push after a successful claim can name every
      // sibling card the shared balance just moved on (migration-044). Selecting
      // it here rather than re-fetching the matched vendor keeps the receipt
      // path at the same number of queries it has always had.
      .select('id, name, points_per_dollar, pool_id')
      .eq('active', true);
    if (vErr) throw vErr;

    // The AI's vendor_name is a HINT, never an identity: the vendor id still
    // comes from matchVendor against the active-vendor table, so a hallucinated
    // or attacker-planted name can only fail to match — it can't mint one.
    let hit = ai?.vendorName ? matchVendor(ai.vendorName, vendors ?? []) : null;
    if (!hit) hit = matchVendor(text, vendors ?? []);
    if (!hit) throw new Error('RECEIPT_VENDOR_UNKNOWN');

    // Per field: take the AI's structured value, else parse the transcription.
    // A model that reads four fields and fluffs the fifth still gets the claim
    // through, instead of costing the student a retake.
    let total = Number.isFinite(ai?.total) ? ai.total : extractTotal(text);
    if (total == null || total <= 0) throw new Error('RECEIPT_TOTAL_MISSING');
    total = Math.round(total * 100) / 100; // cents, not float dust
    if (total > RECEIPT_MAX_DOLLARS) throw new Error('RECEIPT_TOTAL_TOO_LARGE');

    const dt = (ai ? parseIsoDateTime(ai.date, ai.time) : null) ?? extractDateTime(text);
    if (!dt) throw new Error('RECEIPT_DATETIME_MISSING');
    // Impossible calendar dates (an OCR'd "02/31") map to a clean error here;
    // the SQL timestamp cast would turn them into a 500 instead.
    const probe = new Date(dt.y, dt.m - 1, dt.d);
    if (probe.getMonth() !== dt.m - 1 || probe.getDate() !== dt.d) {
      throw new Error('RECEIPT_DATETIME_MISSING');
    }

    // Same formula as POST /api/vendor/award: ratio → floor, then the tier
    // multiplier (computed BEFORE this award lands) → floor.
    //
    // And the same pointsFor() helper, NEVER `Math.floor(total * ratio)`. Both
    // inputs are decimal money and doubles are binary, so the naive product lands
    // a hair below the whole number for many ordinary amounts and the floor then
    // eats a whole point (1.16 * 25 === 28.999999999999996). Rounding `total` to
    // cents on the line above does not help — it is the multiply that loses it.
    // Sharing the helper is what stops a $18.45 receipt and a $18.45 counter
    // award paying different amounts, which is the version of this bug a student
    // would actually notice and report.
    const basePoints = pointsFor(total, hit.vendor.points_per_dollar);
    if (basePoints < 1) throw new Error('RECEIPT_TOTAL_MISSING');
    const tierProfile = await computeTierProfile(req.user.id);
    // A live bonus window multiplies on top of the tier, capped — and
    // `boost.applied` is the tier's own multiplier when none is running, so
    // this path has no branch in it either. Same call, same order, as
    // POST /api/vendor/award.
    const boost = await bonusBoost(tierProfile.multiplier);
    // Still a plain float multiply, exactly as routes/vendor.js does it, and that
    // is safe rather than an oversight: basePoints is already a whole number and
    // every multiplier in src/lib/tiers.js is 1, 1.5 or 2 — all exact in binary,
    // so there is no dust for the floor to eat. A window multiplier is held to
    // half steps for precisely this reason (see MULTIPLIER_STEP in
    // src/lib/bonus-window.js), so the product stays exact too.
    const points = Math.floor(basePoints * boost.applied);

    const pad = (n) => String(n).padStart(2, '0');
    const receiptLocal = `${dt.y}-${pad(dt.m)}-${pad(dt.d)} ${pad(dt.hh)}:${pad(dt.mm)}:00`;

    const { data, error } = await supabaseAdmin.rpc('claim_receipt', {
      p_user_id: req.user.id,
      p_vendor_id: hit.vendor.id,
      p_receipt_local: receiptLocal,
      p_timezone: punchTimezone(),
      p_total: total,
      p_points: points,
    });
    if (error) throw error;

    const row = data?.[0] ?? {};
    // Same live push as a terminal award — an open app updates its card,
    // meter, tier, and history without a reload.
    emitBalance(req.user.id, {
      vendorId: hit.vendor.id,
      balance: row.new_balance,
      community: row.new_community,
      // Same contract as the terminal's award push: ONE event naming every card
      // it repaints. A receipt claimed at one location of a pooled chain moves
      // the balance on all of them, and an event that named only this vendor
      // would leave the customer's other cards showing the pre-claim number
      // until their next poll.
      poolVendorIds: await poolVendorIds(hit.vendor),
      // claim_receipt() ends in award_points(), so this writes the same 'earn'
      // row a terminal award does and counts as a visit for the same reason.
      visit: true,
    });
    persistTierSnapshot(req.user.id, tierProfile).catch(() => {});
    // What the window cost, for the operator's report — off the critical path
    // and non-fatal, exactly as on the counter award. No client token on this
    // path: a receipt is already once-per-receipt by the UNIQUE insert inside
    // claim_receipt, so there is no retry for the index to catch.
    logBonusWindowCredit({
      boost, userId: req.user.id, vendorId: hit.vendor.id, basePoints, awarded: points,
      source: 'receipt',
    }).catch(() => {});

    res.json({
      awarded: points,
      basePoints,
      bonusPoints: points - basePoints,
      tier: tierProfile.tier,
      multiplier: tierProfile.multiplier,
      // Additive, same contract as the award route's.
      appliedMultiplier: boost.applied,
      windowMultiplier: boost.windowMultiplier,
      windowName: boost.window?.name ?? null,
      vendorId: hit.vendor.id,
      vendorName: hit.vendor.name,
      total,
      receiptAt: receiptLocal,
      newBalance: row.new_balance,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/earn-code
 * The 6-digit identity code the student shows to earn points. The RPC
 * reuses the student's live code (stable across the app's periodic refresh) and
 * guarantees it's unique across all live codes. Client refreshes every ~2 min.
 *
 * THE HIGHEST-FREQUENCY WRITE IN THE APP, and it is worth knowing why before
 * changing anything here. startMyCode() in public/student/app.js calls this at
 * sign-in and then on a 120s interval for the life of the tab — it is the only
 * periodic network call the student app makes — so every signed-in student is
 * ~30 of these an hour whether or not they are anywhere near a counter. That
 * volume is why this endpoint is the first thing to catch any Supabase blip, and
 * on 2026-09-12 at 20:07:06Z it caught one: a gateway 504, surfaced as an
 * unparseable error body, logged as a 500 against code that was working.
 *
 * It is now retried at the transport (IDEMPOTENT_WRITE_RPCS in
 * src/lib/supabase.js), which is only safe because create_earn_code serialises
 * per student and returns the live code rather than minting a second one — see
 * migration-056, and test/sql/behavior-056.sql for the assertions that keep it
 * true. Anything added to this route that is NOT idempotent breaks that, so it
 * stays a single RPC call and nothing else.
 */
router.post('/earn-code', requireConsent, async (req, res, next) => {
  try {
    const { data, error } = await supabaseAdmin.rpc('create_earn_code', {
      p_user_id: req.user.id,
      p_ttl_seconds: 300,
    });
    if (error) throw error;
    res.json({ code: data, ttlSeconds: 300 });
  } catch (err) {
    next(err);
  }
});

/**
 * How long a minted redemption code stays good.
 *
 * Five minutes, matching the earn code above, and the reason is the queue. The
 * old 120s was measured from the tap, not from reaching the counter, so a
 * student who hit Redeem while still in line watched it die in front of them —
 * and the sheet had no way to mint another, so the only exit was to close it
 * and start over. The window now outlasts a normal queue, and showRedemptionCode
 * offers a fresh code when it does lapse, so expiry is recoverable either way.
 *
 * create_redeem_code takes this as a parameter and still defaults to 120, so a
 * database that has not been re-migrated is unaffected by this number moving.
 * It deletes any live code for the pair before inserting, which is what makes
 * re-minting safe rather than a way to leave two codes at one counter.
 */
const REDEEM_TTL_SECONDS = 300;

/**
 * POST /api/me/redeem-code  { vendorId, rewardId, paidWith }
 * Pre-checks affordability so the student gets a clear error before showing a
 * code, then mints a unique 4-digit redemption code (one live code per student
 * per vendor, across BOTH currencies — tapping the other button replaces it).
 * The final atomic check + single-use consumption happens in redeem_by_code.
 *
 * `paidWith` is 'points' or 'visits'. These checks are advisory only:
 * create_redeem_code re-verifies against the DB, which is the authority.
 */
router.post('/redeem-code', requireConsent, async (req, res, next) => {
  try {
    const { vendorId, rewardId, paidWith = 'points' } = req.body ?? {};
    // Validate the shape up front: a malformed id would otherwise hit a uuid
    // column and error (here it's swallowed into a misleading VENDOR_UNAVAILABLE).
    if (!isUuid(vendorId) || !isUuid(rewardId)) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'vendorId and rewardId required.' });
    }
    if (paidWith !== 'points' && paidWith !== 'visits') {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'Choose points or visits.' });
    }

    const [{ data: vendorRow }, { data: reward }, { data: card }] = await Promise.all([
      // pool_id is not decoration here: it is what says WHICH TABLE this
      // student's points for this vendor are in (migration-044). Select this row
      // without it and purseOf() reads point_balances for a pooled spot, and a
      // student whose points are sitting in the chain's purse is told they
      // cannot afford a reward they can — with the reward visibly in reach on
      // the card they just tapped. `id` rides along for the same reason:
      // purseOf() builds the UNPOOLED filter out of vendor.id, so a row carrying
      // pool_id but no id resolves to point_balances with a null vendor and
      // answers 0 for everyone. Both columns, or neither is any use.
      supabaseAdmin.from('vendors').select('id, active, punch_enabled, pool_id').eq('id', vendorId).maybeSingle(),
      supabaseAdmin.from('rewards').select('cost_in_points, cost_in_visits, active').eq('id', rewardId).eq('vendor_id', vendorId).maybeSingle(),
      supabaseAdmin.from('punch_cards').select('punches').eq('user_id', req.user.id).eq('vendor_id', vendorId).maybeSingle(),
    ]);

    // Belt-and-suspenders for a stale client: a vendor disabled by the operator
    // between page-load and redeem is cut off here too, not just hidden on the
    // next refresh. (The terminal is already blocked, so the code couldn't be
    // used anyway — this just gives a clear error instead of a dead code.)
    if (!vendorRow?.active) throw new Error('VENDOR_UNAVAILABLE');
    if (!reward?.active) throw new Error('REWARD_NOT_FOUND');

    // Both prices are nullable since migration-029, so every comparison has to
    // be currency-explicit. A bare `balance < reward.cost_in_points` against a
    // NULL cost is `false` in JS, which would silently mint a code that then
    // dies at the counter with the student standing in front of the cashier.
    if (paidWith === 'points') {
      if (reward.cost_in_points == null) throw new Error('REWARD_NOT_POINTS_PRICED');
      // Read here rather than up in the Promise.all because it CANNOT go there:
      // which table holds this balance is a property of the vendors row that
      // batch is still fetching. One extra round trip on the points path, none
      // at all on the visits path, which never looks at points.
      const balance = await balanceFor(req.user.id, vendorRow);
      if (balance < reward.cost_in_points) throw new Error('INSUFFICIENT_POINTS');
    } else {
      if (!vendorRow.punch_enabled) throw new Error('PUNCH_DISABLED');
      if (reward.cost_in_visits == null) throw new Error('REWARD_NOT_VISITS_PRICED');
      if ((card?.punches ?? 0) < reward.cost_in_visits) throw new Error('INSUFFICIENT_VISITS');
    }

    const { data, error } = await supabaseAdmin.rpc('create_redeem_code', {
      p_user_id: req.user.id,
      p_vendor_id: vendorId,
      p_reward_id: rewardId,
      p_paid_with: paidWith,
      p_ttl_seconds: REDEEM_TTL_SECONDS,
    });
    if (error) throw error;
    res.json({ code: data, ttlSeconds: REDEEM_TTL_SECONDS, paidWith });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/me/tier
 * 30-day engagement score + current earn multiplier for the home tier bar.
 *
 * `bonusWindow` rides along (migration-063) rather than getting an endpoint of
 * its own: the home screen already polls this for the multiplier chip, and the
 * two numbers have to be painted together or the chip and the banner disagree
 * about what the student earns. Same reasoning as publicSignupBonus on
 * /api/public-config — one field on a call that was already being made.
 *
 * It is computed against THIS student's tier, so `bonusWindow.multiplier` is
 * what they personally earn right now, cap already applied.
 */
router.get('/tier', requireConsent, async (req, res, next) => {
  try {
    const tierProfile = await computeTierProfile(req.user.id);
    // Never fails this response: studentBonusWindow resolves to null on any
    // read failure (see src/lib/bonus-window.js), and a missing banner is
    // survivable where a 500 on the home screen is not.
    //
    // `dailyGame` rides along the same way (migration-071): Home's Daily Jam
    // card, or null when there is no game on. Read from our own rows only, for
    // the day the app says it is where the student is (?day=), so opening Home
    // never waits on Anagram Jam. Also null on any failure.
    const [bonusWindow, dailyGame] = await Promise.all([
      studentBonusWindow(tierProfile.multiplier),
      studentDailyGame(req.user.id, dayIsClaimable(req.query.day) ? req.query.day : utcDay()),
    ]);
    res.json({ ...tierProfile, bonusWindow, dailyGame });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/me/community — the cross-vendor pool (community-points.md step 4).
 * Not keyed to a vendor: one row per student, minted at 50% of every earn (10% before 068).
 * A student who has never earned has no row, which is a 0 balance, not an error.
 */
router.get('/community', requireConsent, async (req, res, next) => {
  try {
    const { data, error } = await supabaseAdmin
      .from('community_balances')
      .select('balance, lifetime_earned')
      .eq('user_id', req.user.id)
      .maybeSingle();
    if (error) throw error;
    res.json({ balance: data?.balance ?? 0, lifetimeEarned: data?.lifetime_earned ?? 0 });
  } catch (err) {
    next(err);
  }
});

/* ---------- the Daily Jam (migration-071, src/lib/anagram-jam.js) ----------
   Anagram Jam's daily word game, played inside the app. Two calls: launch
   (a 10-minute token for the frame) and claim (ask Anagram Jam's server how the
   day went, and pay for it). Neither trusts anything the game's page says. */

// One student's budget for both calls: an open game asks for a token every 10
// minutes and claims after each word and on close, so a few a minute is normal
// and 60 in 15 minutes is a script. Each claim is a call to Anagram Jam, which
// is what this protects.
const gameLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 60,
  keyGenerator: (req) => `u:${req.user?.id ?? req.ip}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many tries at once, wait a few minutes and try again.' },
});

const GAME_UNAVAILABLE = { error: 'GAME_UNAVAILABLE', message: 'The Daily Jam isn’t available right now.' };
const GAME_OFF = { error: 'GAME_OFF', message: 'The Daily Jam isn’t on right now.' };

/**
 * POST /api/me/games/anagram-jam/launch
 * → { url, token, expiresIn }: the frame's address with a fresh launch token
 * after the '#', and the token on its own, which the app hands to an open frame
 * whose token has run out. The token names the student by their stand-in id and
 * first name only (see the header of src/lib/anagram-jam.js).
 */
router.post('/games/anagram-jam/launch', requireConsent, gameLimiter, async (req, res, next) => {
  try {
    if (!anagramJamReady()) return res.status(503).json(GAME_UNAVAILABLE);
    if (!(await activeGameProgram())) return res.status(409).json(GAME_OFF);
    const token = launchToken({
      playerId: playerIdFor(req.user.id),
      name: boardName({ name: req.profile?.name, email: req.profile?.email }),
      // The page the student is on, which is this origin (the API is same-origin
      // with the app, in a browser and in the iOS app alike): where the frame
      // sends its messages.
      origin: `${req.protocol}://${req.get('host')}`,
    });
    res.set('Cache-Control', 'no-store');
    res.json({ url: launchUrl(token), token, expiresIn: TOKEN_SECONDS });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/games/anagram-jam/claim  { day: 'YYYY-MM-DD' }
 * Asks Anagram Jam's server how the student did on `day` (their own date) and
 * pays every word owed that has not been paid. Safe to call any number of times.
 * → { awarded, day, number, paid, points, words, streak, paused, community }
 * Refusals: GAME_DAY_INVALID (not yesterday, today or tomorrow by the server's
 * date), GAME_OFF, GAME_UNAVAILABLE, and GAME_UNREACHABLE when Anagram Jam does
 * not answer within 3 seconds — nothing is lost, the next claim pays it.
 */
router.post('/games/anagram-jam/claim', requireConsent, gameLimiter, async (req, res, next) => {
  try {
    const day = req.body?.day;
    if (!dayIsClaimable(day)) {
      return res.status(400).json({ error: 'GAME_DAY_INVALID', message: 'That Daily Jam is over. Today’s is still on.' });
    }
    if (!anagramJamReady()) return res.status(503).json(GAME_UNAVAILABLE);
    const program = await activeGameProgram();
    if (!program) return res.status(409).json(GAME_OFF);

    let claim;
    try {
      claim = await claimDailyGame({ userId: req.user.id, day, program });
    } catch (err) {
      if (err?.code !== 'GAME_UNREACHABLE') throw err;
      console.warn(`[anagram-jam] claim for ${req.user.id} on ${day} failed: ${err.message}`);
      return res.status(503).json({
        error: 'GAME_UNREACHABLE',
        message: 'Couldn’t check your words with the Daily Jam just now. They’re saved, so try again in a minute.',
      });
    }
    // Switched off between the read above and paying (award_game_word checks
    // again at the moment it pays): say so rather than report a claim of 0.
    if (claim.off) return res.status(409).json(GAME_OFF);

    const { data: wallet, error } = await supabaseAdmin
      .from('community_balances')
      .select('balance')
      .eq('user_id', req.user.id)
      .maybeSingle();
    if (error) throw error;
    const { off, ...out } = claim;
    res.set('Cache-Control', 'no-store');
    res.json({ ...out, community: wallet?.balance ?? 0 });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/community-transfer  { vendorId, amount, requestId? }
 * Move community points into one vendor's balance — one-way, final
 * (community-points.md step 5). The amount is the student's choice; whether
 * they have it, and whether the vendor is eligible / under its monthly inbound
 * cap, is decided inside the atomic transfer_community_points RPC. `requestId`
 * is the same client-generated idempotency token /api/vendor/award uses, so a
 * network retry of a confirmed move can't move the points twice.
 */
router.post('/community-transfer', requireConsent, async (req, res, next) => {
  try {
    const { vendorId, amount, requestId } = req.body ?? {};
    if (!isUuid(vendorId)) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'vendorId required.' });
    }
    const amt = Number(amount);
    // Whole points only, bounded well above any real balance (the RPC's
    // balance >= amount guard is the true ceiling — this just keeps a junk
    // value from reaching an integer column as a cast error).
    if (!Number.isInteger(amt) || amt < 1 || amt > 1_000_000) {
      return res.status(400).json({ error: 'AMOUNT_INVALID', message: 'Enter a valid number of points to move.' });
    }
    const clientToken = (typeof requestId === 'string' && /^[\w-]{8,64}$/.test(requestId))
      ? requestId
      : null;

    const { data, error } = await supabaseAdmin.rpc('transfer_community_points', {
      p_user_id: req.user.id,
      p_vendor_id: vendorId,
      p_amount: amt,
      p_client_token: clientToken,
    });
    if (error) throw error;

    const newCommunity = data?.[0]?.new_community ?? 0;
    const newBalance = data?.[0]?.new_vendor_balance ?? 0;
    // Same event the award path pushes, so every open tab's vendor card and
    // community counter move together (public/student/app.js reads both fields).
    // Moving community points INTO a pooled spot lands them in the shared purse,
    // so the push has to name every sibling: the tab that submitted the move
    // patches its own cards locally, but another open tab or a second device
    // only ever sees this event.
    //
    // No `visit` flag (see emitBalance): a move happens on the student's phone,
    // not at the spot's counter, which is why 'community_transfer' is left out
    // of the recent-activity query in GET /balances above. Sending one here
    // would put a spot the student has never walked into at the top of their
    // Recent row, and take it back out again on their next refresh.
    emitBalance(req.user.id, {
      vendorId,
      balance: newBalance,
      community: newCommunity,
      poolVendorIds: await poolVendorIdsById(vendorId),
    });

    res.json({ newCommunity, newBalance });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/me/referral — this student's share code and how it is doing.
 * `program` is null when no referral program is running, which the card uses to
 * hide itself rather than advertise a bonus nobody will be paid.
 */
// ============================================================
// Linking a student email (migration-057).
//
// Five endpoints, and the split between them is a security boundary rather
// than a UI convenience:
//
//   GET    /student-email          what the Account screen should show
//   POST   /student-email/start    mail a code. Answers IDENTICALLY whether or
//                                  not the address has an account — otherwise
//                                  it is an enumeration oracle for a whole
//                                  university's address space.
//   POST   /student-email/verify   spend a guess. Only a CORRECT code learns
//                                  that a merge is coming, and only the inbox
//                                  holder can produce one.
//   POST   /student-email/merge    the confirm. Reads which address was proved
//                                  from the server-side code row, never from
//                                  the client — see student_email_code_pending.
//   DELETE /student-email          unlink. Refused after a merge, because there
//                                  is nothing to unlink back to.
// ============================================================

/** The linked-address columns requireConsent does not select. */
async function linkProfile(userId) {
  const { data, error } = await supabaseAdmin
    .from('profiles')
    .select('linked_email, linked_email_at')
    .eq('user_id', userId)
    .maybeSingle();
  if (error) throw error;
  return data ?? null;
}

/**
 * What the account behind a proved address actually is, which decides what
 * happens to it. Three shapes, and NONE of them is a refusal:
 *
 *   no profile   — an auth user that never finished signing up in the student
 *                  app (a vendor-only login, or someone who closed the consent
 *                  modal). There is nothing to merge, so this finishes as a
 *                  plain LINK and the auth user is left completely alone.
 *   vendor staff — a dual-role account. Merge the student side, but KEEP the
 *                  auth user: vendor_staff references auth.users, not profiles
 *                  (schema.sql), so deleting the profile takes the student side
 *                  and leaves the terminal login signing in tomorrow. Exactly
 *                  the split POST /api/me/delete has always made.
 *   plain        — merge, and delete the auth user.
 *
 * ⚠ AN EARLIER CUT REFUSED THE FIRST TWO with one opaque "that email is already
 * in use". That was wrong in the most expensive way available: a vendor owner
 * linking their own university address — the single most likely first user of
 * this feature — was told their own email could not be merged. Mailbox control
 * is the authority here, and it has already been proved by the time anything
 * calls this.
 */
async function otherAccount(userId) {
  const [{ count: staff, error: sErr }, { data: prof, error: pErr }] = await Promise.all([
    supabaseAdmin.from('vendor_staff').select('vendor_id', { count: 'exact', head: true }).eq('user_id', userId),
    supabaseAdmin.from('profiles').select('user_id').eq('user_id', userId).maybeSingle(),
  ]);
  if (sErr) throw sErr;
  if (pErr) throw pErr;
  return { hasProfile: Boolean(prof), isVendor: Boolean(staff) };
}

router.get('/student-email', requireConsent, async (req, res, next) => {
  try {
    res.json(await studentEmailState(req.user, await linkProfile(req.user.id)));
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/student-email/start — mail a one-time code.
 *
 * ⚠ THE UNIFORM ANSWER. Everything below either rejects on a fact the CALLER
 * already knows (their own address, the wrong domain, an address this account
 * has already linked) or succeeds. It must never branch on whether the address
 * has an account of its own, and it must never report that the per-account
 * cooldown swallowed the send — both would answer a question the caller has no
 * right to ask, about a mailbox they may not hold.
 */
router.post('/student-email/start', requireConsent, async (req, res, next) => {
  try {
    const parsed = normalizeStudentEmail(req.body?.email);
    if (parsed.error) return res.status(400).json({ error: 'BAD_EMAIL', message: parsed.error });
    const { email, norm } = parsed;

    if (!emailEnabled) {
      return res.status(503).json({
        error: 'EMAIL_OFF',
        message: 'We can’t send email right now, so this can’t be verified. Try again later.',
      });
    }

    const domains = await linkDomains();
    if (!isStudentAddress(email, domains)) {
      return res.status(400).json({
        error: 'NOT_STUDENT_EMAIL',
        message: `That needs to be a ${domains.map((d) => `@${d}`).join(' or ')} address.`,
      });
    }

    // Their own sign-in address. Nothing to link, and the merge would be an
    // account absorbing itself.
    if (email === String(req.user.email ?? '').trim().toLowerCase()) {
      return res.status(400).json({
        error: 'SAME_EMAIL',
        message: 'That’s the email you already sign in with.',
      });
    }

    const profile = await linkProfile(req.user.id);
    if (profile?.linked_email && profile.linked_email !== email) {
      return res.status(409).json({
        error: 'ALREADY_LINKED',
        message: `You’ve already linked ${profile.linked_email}. Unlink it first to use a different one.`,
      });
    }

    // Held by a LIVE claim on another account — the ONE case that is still a
    // refusal, and the only one that ever should have been. Someone else has
    // already proved they hold this mailbox and attached it to their account;
    // mailing a code here would mint a credential that cannot be redeemed.
    // Safe to disclose, because the address is genuinely spoken for.
    const claim = await claimFor(norm);
    if (claim && !claim.released_at && claim.user_id && claim.user_id !== req.user.id) {
      return res.status(409).json({
        error: 'ADDRESS_IN_USE',
        message: 'That email is already linked to a different WeRewards account. Get in touch and we’ll sort it out.',
      });
    }

    // The one thing the email itself is allowed to say, because the only reader
    // is whoever holds the inbox. Deliberately NOT in the response.
    const otherId = await accountIdForEmail(email);
    const willMerge = Boolean(otherId) && otherId !== req.user.id;

    const sent = await issueLinkCode({
      userId: req.user.id,
      email,
      norm,
      signedInAs: req.user.email,
      willMerge,
    });

    // THE ONE FAILURE THE UNIFORM ANSWER ABOVE DOES NOT COVER.
    //
    // The code row is already stored by this point, and until now a send that
    // never left the building still answered 200 "we sent a code": Resend down,
    // the request timing out, the key revoked. The student then waits for an
    // email that does not exist, and after the 60s cooldown gets the same 200
    // again, so the flow is a dead end with no symptom — the only trace is a
    // console.warn in the dyno log.
    //
    // A 503 here is safe ONLY because issueLinkCode has already separated the
    // two kinds of failure for us (see classifySendFailure() in
    // src/lib/student-email.js). 'transport' is provider-side only — a 5xx, a
    // timeout, a dead network, a missing key — so it answers a question about OUR
    // mail plumbing, not about this mailbox. Note a 4xx from Resend is NOT
    // transport: it can be about the recipient (a 422 naming the `to` field, or a
    // test-mode key refusing every address but its owner's), so it is classed
    // 'address' and keeps the uniform 200.
    // A 'address' class — suppressed, or invalid — keeps the uniform 200,
    // because reporting it would say "we have mailed this address before", which
    // is the enumeration oracle the ⚠ note on this route forbids. The cooldown
    // path sets no class at all and so also stays 200, deliberately.
    //
    // Same body as the !emailEnabled branch above, so the client needs no new
    // case: it already handles EMAIL_OFF.
    if (sent.sent === false && sent.sendFailureClass === 'transport') {
      return res.status(503).json({
        error: 'EMAIL_OFF',
        message: 'We can’t send email right now, so this can’t be verified. Try again later.',
      });
    }

    res.json({
      ok: true,
      sentTo: sent.sentTo,
      expiresInMinutes: CODE_TTL_MINUTES,
      // Echoed so the next screen can title itself without re-reading state.
      email,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/student-email/verify — spend one guess.
 *
 * Two outcomes on success. Where the address has no account of its own the job
 * is finished here: the claim is recorded and the bonus paid. Where it does,
 * NOTHING is done — the code is marked proved and stays live while the student
 * reads what a merge would move and decides. See the verified_at column.
 */
router.post('/student-email/verify', requireConsent, async (req, res, next) => {
  try {
    const check = await checkLinkCode({ userId: req.user.id, code: req.body?.code });
    if (!check.ok) {
      return res.status(400).json({
        error: check.burned ? 'CODE_BURNED' : 'BAD_CODE',
        message: check.burned
          ? 'That code has had too many wrong tries. Send a new one.'
          : 'That code isn’t right. Check the email and try again.',
      });
    }

    const { id: codeId, email, norm } = check;
    const otherId = await accountIdForEmail(email);
    const other = otherId && otherId !== req.user.id ? await otherAccount(otherId) : null;

    // ---- the simple half: there is no student account to merge ----
    // Either no auth user at all, their own, or an auth user that never
    // finished signing up in the student app. The last one is the case that
    // used to be refused: a vendor-only login holds the address but has no
    // student side, so there is nothing to move and nothing to close. Link it
    // and leave that auth user completely alone.
    if (!other || !other.hasProfile) {
      await supabaseAdmin.rpc('student_email_code_consume', { p_id: codeId });

      const bonus = await payLinkBonus({ userId: req.user.id, email, norm });
      await recordClaim({ userId: req.user.id, email, norm, bonusPoints: bonus });

      if (bonus > 0) {
        const { data } = await supabaseAdmin
          .from('community_balances').select('balance').eq('user_id', req.user.id).maybeSingle();
        emitBalance(req.user.id, { community: data?.balance ?? 0 });
      }
      return res.json({ ok: true, linked: { email }, bonus });
    }

    // ---- the other half: it has a real student account ----
    // Including a vendor's. Merging that is fine and is what a dual-role owner
    // wants; only the auth-user delete is skipped later. See otherAccount().
    await supabaseAdmin.rpc('student_email_code_verify', { p_id: codeId });

    const { data: preview, error } = await supabaseAdmin.rpc('preview_student_merge', {
      p_winner: req.user.id,
      p_loser: otherId,
    });
    if (error) throw error;

    // Reviews move too (migration-066's merge trigger), except at spots this
    // account already reviewed. Counted here because preview_student_merge
    // predates them; the Privacy Policy promises the student sees what moves.
    const reviewsMoving = await countReviewsMoving(req.user.id, otherId);
    res.json({ ok: true, needsMerge: true, email, preview: { ...(preview ?? {}), reviews: reviewsMoving } });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/student-email/merge — the confirm, and the irreversible bit.
 *
 * ORDER MATTERS. The SQL function moves everything and deletes the losing
 * PROFILE in one transaction; the auth user goes afterwards, in a separate API
 * call that can fail. That direction is the safe one: a husk auth user with no
 * profile signs in to a blank account, which the claim row then recognises. The
 * reverse — delete the auth user first — would cascade the profile away and
 * ANONYMISE the transactions being merged (migration-011), silently, before
 * anything had moved.
 */
router.post('/student-email/merge', requireConsent, async (req, res, next) => {
  try {
    const { data: pendingRows, error: pErr } = await supabaseAdmin
      .rpc('student_email_code_pending', { p_user_id: req.user.id });
    if (pErr) throw pErr;

    const pending = pendingRows?.[0];
    if (!pending) {
      return res.status(400).json({
        error: 'NO_PROOF',
        message: 'That took too long. Send yourself a new code and try again.',
      });
    }

    const email = pending.code_email;
    const norm = pending.code_email_norm;
    const otherId = await accountIdForEmail(email);
    const other = otherId && otherId !== req.user.id ? await otherAccount(otherId) : null;

    // Nothing to merge: the account disappeared between the proof and the
    // confirm, or it never had a student side at all. Finish as a plain link
    // rather than failing a student who did everything right.
    if (!other || !other.hasProfile) {
      await supabaseAdmin.rpc('student_email_code_consume', { p_id: pending.code_id });
      const bonus = await payLinkBonus({ userId: req.user.id, email, norm });
      await recordClaim({ userId: req.user.id, email, norm, bonusPoints: bonus });
      return res.json({ ok: true, linked: { email }, bonus, merged: null });
    }

    const { data: result, error: mErr } = await supabaseAdmin.rpc('merge_student_accounts', {
      p_winner: req.user.id,
      p_loser: otherId,
      p_loser_email: email,
    });
    if (mErr) throw mErr;

    // Spent. Done before the auth delete so a crash in there cannot leave a
    // live code that would run the whole merge a second time.
    await supabaseAdmin.rpc('student_email_code_consume', { p_id: pending.code_id });

    // ⚠ THE DUAL-ROLE SPLIT. The SQL function has already deleted the losing
    // PROFILE, which is the whole student side. Deleting its AUTH USER as well
    // would take a vendor's terminal login with it — so for a vendor-staff
    // account we stop here, exactly as POST /api/me/delete does. The leftover
    // auth user is not a loose end: it has no profile, and a later sign-in with
    // it is recognised by the claim row and sent to the surviving account.
    //
    // The flag comes back from the transaction that did the work rather than
    // from a fresh query, so the two cannot disagree about what was just done.
    const loserIsVendor = result?.loserIsVendor ?? other.isVendor;
    if (!loserIsVendor) {
      // Best effort, and loud when it fails. The data is already merged.
      const { error: dErr } = await supabaseAdmin.auth.admin.deleteUser(otherId);
      if (dErr) {
        console.error(`[student-email] merged ${otherId} into ${req.user.id} but could not delete `
          + `the auth user: ${dErr.message}`);
      }
    } else {
      console.warn(`[student-email] merged vendor-linked ${otherId} into ${req.user.id}; `
        + 'auth user KEPT so the terminal login survives');
    }

    const bonus = await payLinkBonus({ userId: req.user.id, email, norm });
    await recordClaim({ userId: req.user.id, email, norm, bonusPoints: bonus, mergedFrom: otherId });

    // The snapshot the merge deleted. Recomputed here rather than left to the
    // next award, because tier drives the multiplier the student is shown the
    // moment this screen closes. Never fatal — persistTierSnapshot logs and
    // returns on its own failures.
    try {
      await persistTierSnapshot(req.user.id, await computeTierProfile(req.user.id));
    } catch (err) {
      console.warn(`[student-email] tier recompute failed for ${req.user.id}: ${err?.message ?? err}`);
    }

    const { data: community } = await supabaseAdmin
      .from('community_balances').select('balance').eq('user_id', req.user.id).maybeSingle();
    emitBalance(req.user.id, { community: community?.balance ?? 0, refresh: true });

    res.json({ ok: true, linked: { email }, merged: result, bonus });
  } catch (err) {
    next(err);
  }
});

/**
 * DELETE /api/me/student-email — unlink.
 *
 * Only ever reaches a plain link. A merge has no undo: the two balances were
 * summed and the other account is gone, so "unlink" would be a button that
 * quietly does nothing to the thing the student means by it.
 *
 * The claims row is RELEASED, never deleted. bonus_points on it is the fence
 * that stops the address being linked to a second account for a second payout.
 */
router.delete('/student-email', requireConsent, async (req, res, next) => {
  try {
    const profile = await linkProfile(req.user.id);
    if (!profile?.linked_email) return res.json({ ok: true });

    const parsed = normalizeStudentEmail(profile.linked_email);
    const claim = parsed.norm ? await claimFor(parsed.norm) : null;

    if (claim?.merged_from) {
      return res.status(409).json({
        error: 'CANNOT_UNLINK_MERGED',
        message: 'That email was merged in with its own account, so it can’t be unlinked.',
      });
    }

    if (claim) {
      const { error } = await supabaseAdmin
        .from('student_email_claims')
        .update({ user_id: null, released_at: new Date().toISOString() })
        .eq('email_norm', claim.email_norm);
      if (error) throw error;
    }

    const { error: pErr } = await supabaseAdmin
      .from('profiles')
      .update({ linked_email: null, linked_email_at: null })
      .eq('user_id', req.user.id);
    if (pErr) throw pErr;

    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * Push one student's community balance down their socket, if they have one.
 * Read-then-emit, because the grant happened inside a SQL function and this
 * side never saw the resulting number.
 *
 * Its own function because a referral now pays TWO people in one request
 * (migration-058) and the second of them is not req.user — which is the one
 * detail that makes copying the three-line version wrong rather than verbose.
 * A failed read is swallowed: a stale counter is a refresh away, and it must
 * never turn a successful payout into a 500.
 */
async function pushCommunityBalance(userId) {
  try {
    const { data } = await supabaseAdmin
      .from('community_balances')
      .select('balance')
      .eq('user_id', userId)
      .maybeSingle();
    emitBalance(userId, { community: data?.balance ?? 0 });
  } catch (err) {
    console.warn(`[referrals] balance push failed for ${userId}: ${err?.message ?? err}`);
  }
}

router.get('/referral', requireConsent, async (req, res, next) => {
  try {
    const [{ data: profile, error: pErr }, program] = await Promise.all([
      supabaseAdmin.from('profiles').select('referral_code').eq('user_id', req.user.id).maybeSingle(),
      activeReferralProgram(),
    ]);
    if (pErr) throw pErr;

    // Every profile gets a code from a trigger at signup (migration-039), so a
    // missing one means a row that predates the migration's backfill somehow.
    // Report it as "no code" rather than 500 — the rest of the card still works.
    const code = profile?.referral_code ?? null;
    const origin = process.env.APP_ORIGIN || `${req.protocol}://${req.get('host')}`;

    const { data: mine, error: mErr } = await supabaseAdmin
      .from('referrals')
      .select('status, referrer_points')
      .eq('referrer_id', req.user.id);
    if (mErr) throw mErr;

    const rows = mine ?? [];
    const cfg = { ...REFERRAL_DEFAULTS, ...(program?.config ?? {}) };

    res.json({
      code,
      shareUrl: code ? `${origin}/?ref=${code}` : null,
      joined: rows.length,
      // Since migration-058 both bonuses are paid at signup, so this is no
      // longer "the friend hasn't bought anything yet" — it is a payout that was
      // REFUSED, which in practice means the program ran out of budget. Rare,
      // and an operator can fix it, but it is still the honest word for a
      // student who has been promised points that are not in their balance.
      waiting: rows.filter((r) => r.status === 'pending').length,
      earned: rows.filter((r) => r.status === 'paid').reduce((n, r) => n + r.referrer_points, 0),
      program: program
        ? { referrerPoints: cfg.referrerPoints, friendPoints: cfg.friendPoints }
        : null,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/referral  { code }
 * Claim a friend's code. Called once, by the app, right after a signed-in
 * student is seen to be carrying a `?ref=` code (see public/student/app.js) —
 * the code survives the OAuth round trip in localStorage, because the redirect
 * back from Google drops the query string.
 *
 * Everything that decides whether this is allowed lives in attributeReferral,
 * and the one rule that must never bend — a student is referred once, ever —
 * is a UNIQUE index underneath it.
 */
router.post('/referral', requireConsent, async (req, res, next) => {
  try {
    const result = await attributeReferral(req.user.id, req.body?.code);
    // The friend's signup bonus lands immediately, so push it the same way an
    // award does and their counter moves while they're still on the screen.
    if (result.friendPoints > 0) {
      await pushCommunityBalance(req.user.id);
    }
    // And since migration-058 so does the REFERRER's, to someone who is very
    // often holding their phone at that exact moment — they just sent the link.
    // Their socket may not be connected, which is fine: emitBalance is a no-op
    // then, and the next /api/me/community read gets the same number.
    if (result.referrerPoints > 0 && result.referrerId) {
      await pushCommunityBalance(result.referrerId);
    }
    res.status(201).json(result);
  } catch (err) {
    next(err);
  }
});


/* ---------- ambassador (migration-053) ---------- */

/**
 * GET /api/me/ambassador — "am I an ambassador, and what is my code?"
 *
 * The student app calls this once per sign-in and shows a button in Account
 * only when the answer is yes. A recruit scans the QR it opens, which is the
 * SAME /r/<code> URL the operator printed in /admin — one rail, so a person who
 * shows the screen and a person who scans the printed card are counted the same
 * way and there is no second thing to keep in step.
 *
 * ⚠ NEVER 500s, AND THAT IS THE POINT rather than defensive habit. Almost
 * nobody is an ambassador, this runs on every sign-in for all of them, and the
 * tables it reads are migration-053's — which is not applied on every
 * deployment yet. A throw here would be an error toast, an error_logs row and a
 * PostHog event for every student on a database that simply has no ambassadors
 * table. Failure is therefore reported as "you are not an ambassador", which is
 * true for everyone it will reach, and logged so that the one case where it
 * isn't leaves a trail.
 *
 * ⚠ WHAT IS DELIBERATELY NOT IN THE RESPONSE: email, phone, created_by, and the
 * row id. The app needs a code, a link and something honest to say underneath;
 * the rest is the operator's copy of a person's contact details and has no
 * business crossing to a client just because the same view holds it.
 */
router.get('/ambassador', requireConsent, async (req, res, next) => {
  try {
    const amb = await findAmbassadorByUserId(req.user.id);
    if (!amb) return res.json({ ambassador: null });

    // The printed rail, built the way /api/me/referral builds its own share
    // link: APP_ORIGIN when the deployment names one, and the request's own
    // origin otherwise, so this is right on localhost and on a staging dyno
    // without either being configured.
    const origin = process.env.APP_ORIGIN || `${req.protocol}://${req.get('host')}`;

    res.json({
      ambassador: {
        code: amb.code,
        name: amb.name,
        shareUrl: `${origin}/r/${encodeURIComponent(amb.code)}`,
        // What ONE signup through this code pays them. 0 is a real setting
        // (migration-053) and the client says nothing about points when it is.
        points: amb.points ?? 0,
        // Scans are the roll-up's `uniques`, not its `scans`: total counts the
        // ambassador's own test scan every time they check their QR still
        // works, and a number that goes up when you look at it is not a number
        // anybody can use.
        scans: amb.uniques ?? 0,
        signups: amb.signups ?? 0,
        pointsEarned: amb.points_awarded ?? 0,
      },
    });
  } catch (err) {
    // See the header: a student who is not an ambassador and a database with no
    // ambassadors table are the same answer, and neither is worth an error.
    console.warn(`[ambassadors] lookup failed for ${req.user.id}: ${err?.message ?? err}`);
    res.json({ ambassador: null });
  }
});
/* ---------- history ---------- */

// The default window, the ceiling "Load older" walks out to one step at a time,
// and the row caps each source is read under. HISTORY_DAYS_MAX is a whole number
// of steps so the last tap lands on it exactly rather than on a stubby 5-day
// remainder.
const HISTORY_DAYS = 30;
const HISTORY_DAYS_MAX = 360;
const HISTORY_ROWS = 200;
const HISTORY_GRANTS = 50;

/**
 * The window `?days=` is asking for, clamped to [HISTORY_DAYS, HISTORY_DAYS_MAX].
 *
 * Junk coerces to the default instead of 400ing. This parameter only ever
 * WIDENS a view that already has a correct answer, and the client throws on
 * `!res.ok` — so a 400 here would blank the whole Activity tab over a typo in a
 * query string. Same posture as GET /api/vendor/visit-impact, not the one the
 * body validators above take.
 *
 * The `|| HISTORY_DAYS` sits INSIDE the clamp because Express's qs parser hands
 * `?days=30&days=60` over as an array and `?days[]=60` as an object. Number()
 * makes both NaN, and NaN has to land on the default rather than propagate
 * through Math.max.
 */
export function historyWindowDays(raw) {
  return Math.min(HISTORY_DAYS_MAX, Math.max(HISTORY_DAYS, Number(raw) || HISTORY_DAYS));
}

/**
 * Merge the two sources into the one day-ordered feed the client renders.
 *
 * `truncated` says the feed came back short — either the merge overflowed the
 * cap, or one of the two queries is sitting exactly on its own DB limit. It is
 * reported rather than swallowed for the same reason the admin rollups report
 * theirs: a silently short list reads as a complete one. It is also what stops
 * "Load older" being offered a wider window it could not show — once a page is
 * full, widening returns the same newest HISTORY_ROWS rows.
 */
export function mergeHistory(transactions, grants, { max = HISTORY_ROWS, grantMax = HISTORY_GRANTS, reviews = [], reviewMax = HISTORY_GRANTS } = {}) {
  const tx = transactions ?? [];
  const gr = grants ?? [];
  const rv = reviews ?? [];
  // type 'grant' is a CLIENT-SIDE label, not a transactions.type — nothing
  // here is written back, and transactions_type_check knows nothing about it.
  // points carries the amount so the row's chip works unchanged; grant_kind
  // is what the client uses to choose the wording.
  const asRows = gr.map((g) => ({
    id: g.id,
    type: 'grant',
    grant_kind: g.kind,
    reason: g.reason,
    points: 0,                    // no vendor balance moved
    community_points: g.points,
    vendor_id: null,
    created_at: g.created_at,
  }));

  // Paid reviews (migration-066): vendor points that came from no purchase, so
  // without a row of their own the balance would jump with nothing to explain
  // it. Also a client-side label only; vendor_reviews is the ledger.
  const reviewRows = rv.map((r) => ({
    id: r.id,
    type: 'review',
    points: r.points_awarded ?? 0,
    community_points: 0,
    vendor_id: r.vendor_id,
    vendors: r.vendors ?? null,
    created_at: r.created_at,
  }));

  const all = [...tx, ...asRows, ...reviewRows]
    .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

  return {
    items: all.slice(0, max),
    // `>=`, not `>`: a merge landing exactly on the cap has already filled the
    // page, so widening the window cannot surface a single row the student
    // can't already see. Reporting it as complete would buy them one tap that
    // provably changes nothing. The transactions query's own limit needs no
    // clause of its own — those rows are all in `all`, so a query sitting on it
    // has already put the merge over the cap. Grants do need one: their limit is
    // far below `max`, so they can saturate while the feed is half empty.
    truncated: all.length >= max || gr.length >= grantMax || rv.length >= reviewMax,
  };
}

/**
 * GET /api/me/history[?days=30] — the student's recent activity.
 *
 * Two sources merged, because community points arrive two different ways: the
 * 50% that rides on an `earn` row (migration-026; 10% before 068), and an incentive payout,
 * which has no vendor and therefore cannot be a transaction at all
 * (community_grants, migration-039). A referral bonus that never appeared here
 * would look to a student like points from nowhere.
 *
 * Grants are shaped into the same envelope the client's historyRow() already
 * reads rather than shipped as a second list: the tab groups strictly by day,
 * so two lists would have to be interleaved on the client anyway.
 *
 * `days` widens the window behind the tab's "Load older" button. limit/offset
 * is the house paging convention (GET /api/admin/students), but it cannot work
 * here: the two sources carry their own limits and are re-sliced AFTER the
 * merge, so an offset applied to transactions alone would skip rows the merge
 * reorders and would re-read every grant on every page. Widening the window and
 * taking the newest page of it is the shape that survives a merged feed.
 *
 * TWO RESPONSE SHAPES, deliberately. A request with no `days` gets the bare
 * array it has always got: a PWA cached before this change reads `items.length`
 * straight off the body, so handing it an envelope would render "No activity"
 * with nothing thrown and nothing in the console. Any request that names a
 * window is new enough to know about the envelope. Collapse the two once no
 * installed client predates this.
 */
router.get('/history', requireConsent, async (req, res, next) => {
  try {
    const days = historyWindowDays(req.query.days);
    const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
    const legacy = req.query.days === undefined;

    // The last two are existence probes — one row older than the window from
    // either source is what makes "Load older" worth offering at all. Asking is
    // cheaper than making the student tap a button that returns the same list,
    // and they are skipped entirely for a legacy caller that has no button.
    const probes = legacy ? [] : [
      supabaseAdmin
        .from('transactions')
        .select('id')
        .eq('user_id', req.user.id)
        .lt('created_at', since)
        .limit(1),
      supabaseAdmin
        .from('community_grants')
        .select('id')
        .eq('user_id', req.user.id)
        .lt('created_at', since)
        .limit(1),
      supabaseAdmin
        .from('vendor_reviews')
        .select('id')
        .eq('user_id', req.user.id)
        .gt('points_awarded', 0)
        .lt('created_at', since)
        .limit(1),
    ];

    const [txRes, grantRes, reviewRes, olderTx, olderGrant, olderReview] = await Promise.all([
      supabaseAdmin
        .from('transactions')
        // community_points rides on the earn's own row, so the History tab can
        // show "+150 pts · +15 community" without a second query. paid_with /
        // visits_spent do the same job for a visits redemption, which is points=0
        // and would otherwise render as a meaningless "-0 pts".
        // `reverses` marks a compensating row, which carries the original's type
        // with every number negated and would otherwise render as a duplicate.
        .select('id, vendor_id, type, points, dollar_amount, community_points, paid_with, visits_spent, reverses, created_at, vendors(name), rewards(title)')
        .eq('user_id', req.user.id)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(HISTORY_ROWS),
      supabaseAdmin
        .from('community_grants')
        .select('id, points, kind, reason, created_at')
        .eq('user_id', req.user.id)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(HISTORY_GRANTS),
      // Paid reviews (migration-066). Optional like every 066 read: a database
      // without the migration answers an error here, and the feed simply has
      // no review rows rather than failing the whole Activity tab.
      supabaseAdmin
        .from('vendor_reviews')
        .select('id, vendor_id, points_awarded, created_at, vendors(name)')
        .eq('user_id', req.user.id)
        .gt('points_awarded', 0)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(HISTORY_GRANTS),
      ...probes,
    ]);
    for (const r of [txRes, grantRes, olderTx, olderGrant]) {
      if (r?.error) throw r.error;
    }
    const reviewRows = reviewRes?.error ? [] : (reviewRes?.data ?? []);
    if (reviewRes?.error && !isReviewsSchemaMissing(reviewRes.error)) {
      console.warn(`[history] review rows unavailable: ${reviewRes.error.message}`);
    }

    // Not for a legacy caller (no ?days): that is an app cached from before
    // reviews, which has no 'review' branch and would draw the row as a
    // redemption. Same reason the probe above is skipped for it.
    const { items, truncated } = mergeHistory(txRes.data, grantRes.data, { reviews: legacy ? [] : reviewRows });
    if (legacy) return res.json(items);

    const older = (olderTx.data?.length ?? 0) > 0 || (olderGrant.data?.length ?? 0) > 0
      || (!olderReview?.error && (olderReview?.data?.length ?? 0) > 0);
    res.json({
      items,
      days,
      truncated,
      // Nothing older to reach, or a full page already (a wider window returns
      // the same newest rows), or the ceiling.
      hasMore: older && !truncated && days < HISTORY_DAYS_MAX,
    });
  } catch (err) {
    next(err);
  }
});

/* ============================================================
 * Deals: vendor campaigns targeted at this student (migration-032).
 *
 * The list is the source of truth, NOT the notification. Every campaign a
 * student is targeted by lands here the moment it is created, whether or not a
 * push was ever allowed, delivered, or throttled away. That is what makes the
 * delivery throttle safe to be as aggressive as it is: suppressing a
 * notification removes an interruption, never a message.
 * ============================================================ */

/** GET /api/me/deals — live deals for this student, newest first. */
router.get('/deals', requireConsent, async (req, res, next) => {
  try {
    const nowIso = new Date().toISOString();
    const [{ data, error }, { data: state }, { count: subCount }] = await Promise.all([
      supabaseAdmin
        .from('campaign_recipients')
        .select('campaign_id, read_at, opened_at, vendor_campaigns!inner(title, body, kind, expires_at, created_at, vendor_id, vendors!inner(name, has_logo, active))')
        .eq('user_id', req.user.id)
        .gt('vendor_campaigns.expires_at', nowIso)
        .limit(50),
      supabaseAdmin
        .from('student_notify_state')
        .select('push_opt_in, email_opt_in, nearby_opt_in, reminder_opt_in')
        .eq('user_id', req.user.id)
        .maybeSingle(),
      // Do we actually hold somewhere to send to? claim_campaign_pushes will not
      // claim a student without one (migration-032), so with zero rows here the
      // student is unreachable no matter what their switch says — and that is
      // invisible from the browser, where permission can read 'granted' over a
      // subscribe that never completed or an endpoint we pruned as dead.
      supabaseAdmin
        .from('push_subscriptions')
        .select('endpoint', { count: 'exact', head: true })
        .eq('user_id', req.user.id)
        .eq('role', 'student'),
    ]);
    if (error) throw error;

    // Sorting and the active-vendor filter are done here rather than in the
    // query: the list is at most a handful of rows, and filtering across two
    // levels of embedding is the sort of PostgREST syntax that breaks quietly
    // on a client upgrade.
    const deals = (data ?? [])
      .filter((r) => r.vendor_campaigns?.vendors?.active)
      .map((r) => ({
        id: r.campaign_id,
        vendorId: r.vendor_campaigns.vendor_id,
        vendor: r.vendor_campaigns.vendors.name,
        hasLogo: Boolean(r.vendor_campaigns.vendors.has_logo),
        title: r.vendor_campaigns.title,
        body: r.vendor_campaigns.body,
        kind: r.vendor_campaigns.kind,
        expiresAt: r.vendor_campaigns.expires_at,
        createdAt: r.vendor_campaigns.created_at,
        read: Boolean(r.read_at),
      }))
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

    res.json({
      deals,
      unread: deals.filter((d) => !d.read).length,
      // `push_opt_in` defaults on; the row only exists once they have been
      // targeted or have changed the setting.
      dealAlerts: state?.push_opt_in ?? true,
      // The second channel (migration-047), also defaulting on and independent
      // of dealAlerts. This is the one that reaches a student whose browser
      // cannot do web push at all, which is most of iOS.
      dealEmails: state?.email_opt_in ?? true,
      // "Can this student be reached at all", as distinct from "did they say
      // yes". The client re-subscribes when this is false and permission is
      // granted, which is what repairs the otherwise-permanent silent state.
      pushReady: (subCount ?? 0) > 0,
      // The third switch (migration-051), also defaulting on. There is no
      // `nearbyReady` peer to it: unlike the two above, this feature needs no
      // subscription and no endpoint the server could check — it needs a
      // GEOLOCATION permission only the browser can see. So the client is the
      // only thing that can tell whether it is truly working, and it writes the
      // answer back here (PATCH /api/me/notify) rather than being asked.
      nearbyAlerts: state?.nearby_opt_in ?? true,
      // migration-060. Defaults true like the other three: a student who has
      // never had a row has opted out of nothing.
      reminders: state?.reminder_opt_in ?? true,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/deals/read  { id? }
 * Marks one deal read, or all of them when `id` is absent (which is what
 * opening the list does).
 */
router.post('/deals/read', requireConsent, async (req, res, next) => {
  try {
    const id = req.body?.id;
    if (id !== undefined && !isUuid(String(id))) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'Unknown deal.' });
    }
    let q = supabaseAdmin
      .from('campaign_recipients')
      .update({ read_at: new Date().toISOString() })
      .eq('user_id', req.user.id)
      .is('read_at', null);
    if (id !== undefined) q = q.eq('campaign_id', String(id));
    const { error } = await q;
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/deals/open  { id }
 * Click-through attribution: the vendor's DEALS tab shows how many of the
 * students it reached actually tapped in. Idempotent (first tap wins).
 */
router.post('/deals/open', requireConsent, async (req, res, next) => {
  try {
    const id = String(req.body?.id ?? '');
    if (!isUuid(id)) return res.status(400).json({ error: 'BAD_REQUEST', message: 'Unknown deal.' });
    const now = new Date().toISOString();
    const { error } = await supabaseAdmin
      .from('campaign_recipients')
      .update({ opened_at: now, read_at: now })
      .eq('user_id', req.user.id)
      .eq('campaign_id', id)
      .is('opened_at', null);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/* ---------- push subscriptions + the student's own switch ---------- */

/**
 * GET /api/me/push/public-key — null when the server has no VAPID keys.
 * `ios` says whether we can reach the App Store app (APNs). The app asks before
 * raising iOS's permission prompt, which iOS only ever shows once.
 */
router.get('/push/public-key', requireConsent, (req, res) => {
  res.json({ publicKey: getVapidPublicKey(), ios: apnsEnabled });
});

// How long to stop asking for push_subscriptions.device_label after the
// database said the column is not there. A window rather than a permanent flag
// because the operator pastes migration-062 into a RUNNING production database:
// a flag would leave labels uncaptured until the next dyno restart, while asking
// on every subscribe would cost a failed write per page load until the paste.
const DEVICE_LABEL_RETRY_MS = 15 * 60 * 1000;
let deviceLabelMissingUntil = 0;

function isMissingDeviceLabel(error) {
  if (!error) return false;
  const code = String(error.code ?? '');
  // Both conditions, not either: a missing-column code naming some OTHER
  // column, or a different failure (a constraint, say) that merely mentions
  // device_label, is a real error the caller must see, not one to retry away.
  return (code === '42703' || code === 'PGRST204') && /device_label/i.test(String(error.message ?? ''));
}

/**
 * Upsert one student push subscription, labelled "iPhone Safari" etc. from the
 * user agent so /admin's notification log can say WHICH device a push was
 * tried on (migration-062). The label is a convenience; the subscription is the
 * point. A database without the column (migration-062 not applied yet) gets the
 * pre-062 write instead, because failing here would make turning on alerts fail
 * for every student, and with no subscription row the campaign worker treats a
 * student as unreachable.
 *
 * Resolves to `{ error }` like a supabase-js call; the caller decides to throw.
 */
export async function upsertStudentPushSubscription({ endpoint, p256dh, auth, userId, userAgent, deviceLabel = null }) {
  const row = { endpoint, p256dh, auth, user_id: userId, role: 'student' };
  const write = (r) => supabaseAdmin.from('push_subscriptions').upsert(r, { onConflict: 'endpoint' });
  // No label (no or unrecognised UA) means the column is left out of the
  // upsert, so a re-subscribe from the same endpoint keeps the label it had
  // instead of overwriting it with null.
  const label = deviceLabel ?? deviceLabelFromUA(userAgent);
  if (!label || Date.now() < deviceLabelMissingUntil) return write(row);
  const result = await write({ ...row, device_label: label });
  if (!isMissingDeviceLabel(result?.error)) return result;
  deviceLabelMissingUntil = Date.now() + DEVICE_LABEL_RETRY_MS;
  console.warn(`[push] push_subscriptions.device_label is missing (apply migration-062): ${result.error.message}`);
  return write(row);
}

/** @internal test seam: forget that device_label was missing. */
export function _resetDeviceLabelProbeForTests() {
  deviceLabelMissingUntil = 0;
}

/**
 * POST /api/me/push/subscribe  { endpoint, keys: { p256dh, auth } }
 * Upserted on endpoint, so re-posting on every load just keeps it fresh.
 * role='student' is what keeps operator alerts (notifyAdmins) off this device.
 */
router.post('/push/subscribe', requireConsent, async (req, res, next) => {
  try {
    const b = req.body ?? {};
    const endpoint = typeof b.endpoint === 'string' ? b.endpoint : '';
    const p256dh = typeof b.keys?.p256dh === 'string' ? b.keys.p256dh : '';
    const auth = typeof b.keys?.auth === 'string' ? b.keys.auth : '';
    if (!/^https:\/\//.test(endpoint) || endpoint.length > 1000 || !p256dh || !auth
        || p256dh.length > 300 || auth.length > 100) {
      return res.status(400).json({ error: 'BAD_SUBSCRIPTION', message: 'That push subscription looks invalid.' });
    }
    const { error } = await upsertStudentPushSubscription({
      endpoint, p256dh, auth, userId: req.user.id, userAgent: req.get('user-agent'),
    });
    if (error) throw error;
    // Turning notifications on is also an opt-in: a student who switched deal
    // alerts off and later re-granted permission means it.
    await supabaseAdmin
      .from('student_notify_state')
      .upsert({ user_id: req.user.id, push_opt_in: true, updated_at: new Date().toISOString() },
              { onConflict: 'user_id' });
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/push/subscribe-ios  { token, sandbox? }
 * The App Store app's half of the route above: iOS gives it a device token, not
 * a web push subscription. Stored in the same table as the APNs URL for that
 * device (src/lib/apns.js), re-posted on every launch because Apple can change
 * the token whenever it likes. `sandbox` is a build run from Xcode.
 */
router.post('/push/subscribe-ios', requireConsent, async (req, res, next) => {
  try {
    const endpoint = apnsEndpoint(req.body?.token, { sandbox: req.body?.sandbox === true });
    if (!endpoint) {
      return res.status(400).json({ error: 'BAD_SUBSCRIPTION', message: 'That device token looks invalid.' });
    }
    const { error } = await upsertStudentPushSubscription({
      endpoint,
      p256dh: APNS_PLACEHOLDER,
      auth: APNS_PLACEHOLDER,
      userId: req.user.id,
      deviceLabel: 'iPhone app',   // the WebView's user agent would read "iPhone Safari"
    });
    if (error) throw error;
    const { error: stateErr } = await supabaseAdmin
      .from('student_notify_state')
      .upsert({ user_id: req.user.id, push_opt_in: true, updated_at: new Date().toISOString() },
              { onConflict: 'user_id' });
    if (stateErr) throw stateErr;
    // The phone keeps this so it can take itself back off (/push/unsubscribe)
    // when notifications are switched off in iOS Settings.
    res.json({ ok: true, endpoint });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/push/unsubscribe  { endpoint? }
 * Drops this device's endpoint (or all of them). Used when the student turns
 * deal alerts off, so we stop paying to push at a device that will ignore it.
 */
router.post('/push/unsubscribe', requireConsent, async (req, res, next) => {
  try {
    const endpoint = typeof req.body?.endpoint === 'string' ? req.body.endpoint : null;
    let q = supabaseAdmin
      .from('push_subscriptions')
      .delete()
      .eq('user_id', req.user.id)
      .eq('role', 'student');
    if (endpoint) q = q.eq('endpoint', endpoint);
    const { error } = await q;
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * PATCH /api/me/notify  { dealAlerts?: boolean, dealEmails?: boolean }
 *
 * The opt-out the Privacy Policy promises, one switch per channel. Neither
 * touches the in-app deals list, because turning off interruptions is not the
 * same as refusing to be told anything.
 *
 * TWO INDEPENDENT SWITCHES since migration-047, which is what their labels in
 * the Account screen say and therefore what they have to do. Turning off deal
 * alerts means no push; it does NOT imply silence on email, and the reverse
 * holds too. Turning off both is what means silence.
 *
 * Either key may be sent alone, so the two switches never overwrite each other
 * from a stale page — a body with neither is the only bad request.
 */
router.patch('/notify', requireConsent, async (req, res, next) => {
  try {
    const push = req.body?.dealAlerts;
    const mail = req.body?.dealEmails;
    const near = req.body?.nearbyAlerts;
    const remind = req.body?.reminders;
    const hasPush = typeof push === 'boolean';
    const hasMail = typeof mail === 'boolean';
    const hasNear = typeof near === 'boolean';
    const hasRemind = typeof remind === 'boolean';
    if (!hasPush && !hasMail && !hasNear && !hasRemind) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'Deal alerts must be on or off.' });
    }

    const patch = { user_id: req.user.id, updated_at: new Date().toISOString() };
    if (hasPush) patch.push_opt_in = push;
    if (hasMail) patch.email_opt_in = mail;
    if (hasNear) patch.nearby_opt_in = near;
    if (hasRemind) patch.reminder_opt_in = remind;

    const { error } = await supabaseAdmin
      .from('student_notify_state')
      .upsert(patch, { onConflict: 'user_id' });
    if (error) throw error;

    // Turning push OFF drops every stored endpoint: an endpoint nobody holds
    // cannot be pushed to, which is what makes the switch true rather than
    // merely recorded. There is no email equivalent — we cannot "delete" an
    // address the student still needs for password resets and receipts — so the
    // email half is the flag alone, which is why the claim in migration-047
    // re-reads it rather than trusting reachability.
    if (hasPush && !push) {
      await supabaseAdmin
        .from('push_subscriptions')
        .delete()
        .eq('user_id', req.user.id)
        .eq('role', 'student');
    }

    // A student turning deal emails back ON is undoing an unsubscribe, which
    // may also have written a 'marketing' row on the suppression list (a
    // one-click unsubscribe from a mail client does exactly that). Clear it, or
    // the switch reads on and nothing ever arrives.
    if (hasMail && mail && req.user.email) {
      await supabaseAdmin
        .from('email_suppressions')
        .delete()
        .eq('email', String(req.user.email).trim().toLowerCase())
        .eq('scope', 'marketing');
    }

    const body = {};
    if (hasPush) body.dealAlerts = push;
    if (hasMail) body.dealEmails = mail;
    if (hasNear) body.nearbyAlerts = near;
    if (hasRemind) body.reminders = remind;
    res.json(body);
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/nearby/claim  { vendorId }
 *
 * "I am standing next to this spot and I have never been in — may I show myself
 * a notification about it?" (migration-051).
 *
 * THE ODD ONE OUT, and the shape is deliberate. Every other notification in
 * this codebase is delivered BY the server; this one is rendered by the
 * student's own page, because there is no background geolocation on the web and
 * therefore no moment other than "the page is open" at which proximity can be
 * known at all. See src/lib/nearby.js.
 *
 * So this endpoint grants permission rather than doing anything. It carries a
 * vendor id and NO COORDINATES — the distance maths already happened on the
 * phone, against a catalogue it was holding anyway.
 *
 * Everything that could say no lives in the database function, under a row lock
 * on the student, sharing the deal-alert budget. Nothing is re-decided here,
 * including the things the client already checked: a client can be stale, and
 * in this feature's worst case it is stale in the one direction that matters —
 * a student who earned points at the counter thirty seconds ago is still inside
 * the radius of the shop they are standing in.
 *
 * requireConsent, like every other /api/me route: a student who has not
 * accepted the terms has no profile row, and the claim's foreign keys would
 * fail on one anyway.
 */
router.post('/nearby/claim', requireConsent, async (req, res, next) => {
  try {
    const vendorId = req.body?.vendorId;
    if (!isUuid(String(vendorId ?? ''))) {
      return res.status(400).json({ error: 'BAD_REQUEST', message: 'That spot could not be identified.' });
    }
    // 200 either way. A refusal is not an error — it is the ordinary, expected
    // answer several times a day for anyone who walks past the same street
    // twice — and a 4xx here would fill the client error log with normal
    // behaviour and bury the failures that matter.
    const { allowed } = await claimNearbyAndLog(req.user.id, vendorId);
    res.json({ allowed });
  } catch (err) {
    next(err);
  }
});

/**
 * claimNearby(), plus the notification log row when it says yes.
 *
 * The log write is started, never awaited (`logged` is that promise, for
 * tests): the log is an observer, and a student standing in the street should
 * not wait on a vendors read to see the alert.
 *
 * Refusals are NOT logged. The claim does not say why it refused, and a row per
 * refusal would be a second, denser record of where a student walked.
 *
 * @returns {Promise<{ allowed: boolean, logged: Promise<void>|null }>}
 */
export async function claimNearbyAndLog(userId, vendorId) {
  const allowed = await claimNearby(userId, vendorId);
  return { allowed, logged: allowed ? logNearbyAllowed(userId, vendorId) : null };
}

/**
 * Record an allowed nearby claim in the notification log (migration-062).
 *
 * 'allowed', never 'sent': the server granted permission and the student's own
 * page renders the notification (see src/lib/nearby.js). Whether it actually
 * appeared is something only the phone knows.
 *
 * The dedupe key matches migration-062's backfill of nearby_notifications, and
 * the claim is once-ever per (student, spot), so a re-paste of the migration and
 * a live row can never both land.
 *
 * Never rejects. Resolves once the row is handed to logNotification (tests then
 * flushNotificationLog()).
 */
export async function logNearbyAllowed(userId, vendorId) {
  try {
    // The table is known to be missing: skip the vendors read too, not just the
    // write. logNotification would drop the row anyway.
    const { disabledUntil } = notificationLogState();
    if (disabledUntil !== null && Date.now() < disabledUntil) return;
    let vendorName = null;
    try {
      const { data, error } = await supabaseAdmin
        .from('vendors')
        .select('name')
        .eq('id', vendorId)
        .abortSignal(AbortSignal.timeout(5_000))
        .maybeSingle();
      if (!error) vendorName = data?.name ?? null;
    } catch {
      // The row is still worth having without the name.
    }
    logNotification({
      channel: 'push',
      kind: 'nearby',
      outcome: 'allowed',
      recipientKind: 'student',
      studentId: userId,
      vendorId,
      title: vendorName ? `You're near ${vendorName}` : null,
      url: `/?spot=${vendorId}`,
      ref: { shownBy: 'device' },
      dedupeKey: `nearby:${userId}:${vendorId}`,
    });
  } catch (err) {
    console.warn(`[nearby] could not log an allowed claim: ${err?.message ?? err}`);
  }
}

/* ---------- spot reviews (migration-066) ----------
   Points pay for the review WE hold; the Google link after it pays nothing
   and is offered at every rating. See src/lib/reviews.js for why both halves
   of that sentence are load-bearing. */

/** An active spot from the cached catalogue, or null. */
async function activeSpot(vendorId) {
  if (!isUuid(vendorId)) return null;
  const catalogue = await loadVendorCatalogue();
  return catalogue.find((v) => v.id === vendorId) ?? null;
}

const SPOT_GONE = { error: 'REVIEW_SPOT_UNAVAILABLE', message: 'That spot isn’t on WeRewards right now.' };
const OWN_SPOT = { error: 'REVIEW_OWN_SPOT', message: 'You can’t review a spot you run.' };

/**
 * Does this account run the spot, or any spot sharing its purse? The Terms
 * (4.8) forbid reviewing a business you own or work for, and an owner with a
 * dual-role account standing at their own counter passes the onsite check
 * every time. Pool siblings count: a chain's purse is one business's money.
 */
async function runsSpot(userId, spot) {
  const { data, error } = await supabaseAdmin.from('vendor_staff').select('vendor_id').eq('user_id', userId);
  if (error) throw error;
  const staffed = new Set((data ?? []).map((r) => r.vendor_id));
  if (!staffed.size) return false;
  if (staffed.has(spot.id)) return true;
  if (!spot.pool_id) return false;
  const catalogue = await loadVendorCatalogue();
  return catalogue.some((v) => v.pool_id === spot.pool_id && staffed.has(v.id));
}

// One STUDENT's write budget (the IP-wide one in server.js is sized for a
// building on one address). Keyed on the account, so it can only be mounted
// after requireUser, which router.use() above guarantees.
const reviewWriteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 30,
  keyGenerator: (req) => `u:${req.user?.id ?? req.ip}`,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'RATE_LIMITED', message: 'Too many reviews at once, wait a few minutes and try again.' },
});

/**
 * How many of `loserId`'s reviews a merge into `winnerId` would carry across:
 * the ones at spots the winner has not reviewed (see migration-066's
 * carry_reviews_through_merge). Never throws; 0 when it cannot tell.
 */
async function countReviewsMoving(winnerId, loserId) {
  try {
    const [loser, winner] = await Promise.all([
      supabaseAdmin.from('vendor_reviews').select('vendor_id').eq('user_id', loserId),
      supabaseAdmin.from('vendor_reviews').select('vendor_id').eq('user_id', winnerId),
    ]);
    if (loser.error || winner.error) return 0;
    const mine = new Set((winner.data ?? []).map((r) => r.vendor_id));
    return (loser.data ?? []).filter((r) => !mine.has(r.vendor_id)).length;
  } catch {
    return 0;
  }
}

/**
 * GET /api/me/reviews/:vendorId
 * Everything the spot screen's REVIEWS section and the review sheet need, in
 * one read: the public list, this student's own review, what a first review
 * here pays, the Google link, whether they were just there (so the app knows
 * whether it needs their location), and the exact name they would post under.
 * { available: false } when migration-066 is not applied.
 */
router.get('/reviews/:vendorId', requireConsent, async (req, res, next) => {
  try {
    const spot = await activeSpot(req.params.vendorId);
    if (!spot) return res.status(404).json(SPOT_GONE);

    const summaries = await loadReviewSummaries();
    if (!summaries.available) return res.json({ available: false });
    const summary = summaries.byVendor.get(spot.id) ?? { count: 0, avg: null };

    const [list, mine, recentVisit, settings, ownSpot] = await Promise.all([
      listSpotReviews(spot.id, 20),
      supabaseAdmin
        .from('vendor_reviews')
        .select('id, rating, body, author_name, points_awarded, hidden_at, created_at, updated_at')
        .eq('user_id', req.user.id)
        .eq('vendor_id', spot.id)
        .maybeSingle(),
      hadRecentVisit(req.user.id, spot.id),
      // Live, not cached: this is the number the sheet promises (see readReviewSettings).
      readReviewSettings(spot.id),
      runsSpot(req.user.id, spot),
    ]);
    if (isReviewsSchemaMissing(list.error) || isReviewsSchemaMissing(mine.error) || !settings.available) {
      return res.json({ available: false });
    }
    if (list.error) throw list.error;
    if (mine.error) throw mine.error;

    const m = mine.data;
    res.json({
      available: true,
      vendorId: spot.id,
      summary: { count: summary.count, avg: summary.avg },
      reviewPoints: settings.points,
      googleReviewUrl: settings.googleReviewUrl,
      // Staff of this spot (or of a spot sharing its purse) cannot review it.
      ownSpot,
      reviews: (list.data ?? []).map((r) => ({ ...publicReview(r), mine: r.user_id === req.user.id })),
      mine: m
        ? {
            rating: m.rating,
            body: m.body ?? null,
            anonymous: m.author_name == null,
            pointsAwarded: m.points_awarded ?? 0,
            hidden: m.hidden_at != null,
            createdAt: m.created_at,
          }
        : null,
      recentVisit,
      // Whether an on-the-spot review is possible at all: a spot with no
      // geocoded address can only be reviewed after a visit.
      mapped: spot.latitude != null && spot.longitude != null,
      radiusMeters: REVIEW_CONFIG.radiusMeters,
      appearAs: reviewAuthorName(req.profile ?? {}),
    });
  } catch (err) {
    next(err);
  }
});

/**
 * POST /api/me/reviews/:vendorId  { rating, body?, anonymous?, location?: { lat, lng, accuracy } }
 *
 * Writes this student's review of one location, or edits it. The FIRST review
 * needs presence — a visit here in the last 24h, or `location` within the
 * radius — and pays vendors.review_points into the purse they spend here.
 * Edits need no presence and pay nothing. `location` is compared and dropped:
 * never stored, never logged (src/lib/errors.js reduces an object to a count).
 */
router.post('/reviews/:vendorId', requireConsent, reviewWriteLimiter, async (req, res, next) => {
  try {
    const input = parseReviewInput(req.body);
    if (input.error) return res.status(400).json({ error: input.code, message: input.error });

    const spot = await activeSpot(req.params.vendorId);
    if (!spot) return res.status(404).json(SPOT_GONE);
    if (await runsSpot(req.user.id, spot)) return res.status(403).json(OWN_SPOT);

    const { data: existing, error: eErr } = await supabaseAdmin
      .from('vendor_reviews')
      .select('id')
      .eq('user_id', req.user.id)
      .eq('vendor_id', spot.id)
      .maybeSingle();
    if (isReviewsSchemaMissing(eErr)) return res.status(503).json(REVIEWS_UNAVAILABLE);
    if (eErr) throw eErr;

    // Presence is checked for a FIRST review only. A race where two first
    // submits both pass it is harmless: submit_review lets exactly one insert
    // win and pay, and the other lands as an edit.
    let source = 'visit';
    if (!existing) {
      if (!(await hadRecentVisit(req.user.id, spot.id))) {
        const where = checkOnsite(spot, input.location);
        if (!where.ok) return res.status(where.status).json({ error: where.code, message: where.message });
        source = 'onsite';
      }
    }

    const authorName = input.anonymous ? null : reviewAuthorName(req.profile ?? {});
    const { data, error } = await supabaseAdmin.rpc('submit_review', {
      p_user_id: req.user.id,
      p_vendor_id: spot.id,
      p_rating: input.rating,
      p_body: input.body,
      p_author_name: authorName,
      p_source: source,
    });
    if (isReviewsSchemaMissing(error)) return res.status(503).json(REVIEWS_UNAVAILABLE);
    // REVIEW_RATING_INVALID / REVIEW_SPOT_UNAVAILABLE map in server.js.
    if (error) throw error;
    const row = data?.[0] ?? {};

    invalidateReviewSummaries();

    const pointsAwarded = row.created ? (row.points_awarded ?? 0) : 0;
    if (pointsAwarded > 0 && row.new_balance != null) {
      // No `visit` flag: a review is not somebody turning up at a counter, and
      // the app keys its review prompt and its Recent row on that flag.
      // `review` tells the app this gain is not a purchase, so it does not
      // spend a once-only install-nudge trigger on it (over the thank-you sheet).
      emitBalance(req.user.id, {
        vendorId: spot.id,
        balance: row.new_balance,
        poolVendorIds: await poolVendorIds(spot),
        review: true,
      });
    }

    // Live, like the GET: an operator may have just set or cleared the link.
    const settings = await readReviewSettings(spot.id).catch(() => ({ googleReviewUrl: null }));
    res.json({
      ok: true,
      created: Boolean(row.created),
      pointsAwarded,
      newBalance: row.new_balance ?? null,
      vendorId: spot.id,
      vendorName: spot.name,
      // Offered after EVERY review, whatever the rating. See the file header.
      googleReviewUrl: settings.googleReviewUrl ?? null,
      authorName,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * GET /api/me/export
 * Everything WeRewards holds about the signed-in student, as a JSON download:
 * profile (Google identity we store), per-vendor balances and any shared-pool
 * balances (migration-044), full transaction
 * history, and the latest engagement-score snapshot. A privacy baseline.
 */
router.get('/export', async (req, res, next) => {
  try {
    const uid = req.user.id;
    const [profile, balances, poolBalances, community, transactions, scores, deals, notify, grants, invitesSent, inviteUsed, nearby, linkedEmail, merges, notificationLog, reviews] = await Promise.all([
      supabaseAdmin.from('profiles').select('user_id, name, email, revisits, created_at, referral_code, linked_email, linked_email_at').eq('user_id', uid).maybeSingle(),
      supabaseAdmin.from('point_balances').select('vendor_id, balance, updated_at').eq('user_id', uid),
      // The shared purses (migration-044). Points a student holds in a pool are
      // still their points, and they are NOT in point_balances above: an export
      // that read only that table would under-report someone whose spots are
      // pooled by exactly the balance they can actually spend. The pool's label
      // is embedded so the file says whose purse it is instead of printing a
      // bare uuid at a person trying to read their own data.
      supabaseAdmin.from('pool_balances').select('pool_id, balance, updated_at, point_pools(label)').eq('user_id', uid),
      // The community pool is a balance we hold, so the export promises it too.
      supabaseAdmin.from('community_balances').select('balance, lifetime_earned, updated_at').eq('user_id', uid).maybeSingle(),
      supabaseAdmin
        .from('transactions')
        // paid_with / visits_spent too: a visits redemption stores points = 0, so
        // without them the export would claim the student spent nothing.
        .select('id, vendor_id, type, points, dollar_amount, community_points, paid_with, visits_spent, reward_id, created_at, vendors(name), rewards(title)')
        .eq('user_id', uid)
        .order('created_at', { ascending: false }),
      supabaseAdmin.from('user_scores').select('*').eq('user_id', uid).maybeSingle(),
      // Which vendor deals we targeted this student with, and what we did with
      // each one. "Everything we hold" now includes the marketing record.
      supabaseAdmin
        .from('campaign_recipients')
        .select('campaign_id, status, pushed_at, read_at, opened_at, vendor_campaigns(title, body, kind, created_at, vendors(name))')
        .eq('user_id', uid),
      supabaseAdmin.from('student_notify_state').select('push_opt_in, email_opt_in, nearby_opt_in, reminder_opt_in, last_push_at, last_email_at, last_reminder_at').eq('user_id', uid).maybeSingle(),
      // Community points we GAVE them and why (migration-039/040). Not a
      // transaction, so the history above misses it entirely — and "points that
      // appeared from nowhere" is exactly what an export exists to explain.
      supabaseAdmin
        .from('community_grants')
        .select('id, points, kind, reason, created_at')
        .eq('user_id', uid)
        .order('created_at', { ascending: false }),
      // Both sides of the referral link. Deliberately two reads rather than an
      // OR: referrals has two FKs to profiles, and keeping them apart is what
      // lets the payload label who invited whom without the reader guessing.
      // NOTE the absence of friend_id. An export must return the requester's
      // data, not another data subject's, and the referrer never held that
      // identifier: the app only ever shows them counts. "You invited someone
      // on this date, they qualified, you were paid N" is the whole of their
      // own record. (The reverse read below does keep `code`, because that is
      // a value the student typed in themselves.)
      supabaseAdmin
        .from('referrals')
        .select('id, status, referrer_points, qualified_at, paid_at, created_at')
        .eq('referrer_id', uid)
        .order('created_at', { ascending: false }),
      supabaseAdmin
        .from('referrals')
        .select('id, code, status, friend_points, created_at')
        .eq('friend_id', uid)
        .maybeSingle(),
      // Which spots we have told this student they were walking past
      // (migration-051). In the export for two reasons rather than one: it is a
      // record we hold about them like any other, AND every row is a coarse
      // location fix — "you were near this shop at this time" — which makes it
      // the most sensitive thing in this file. An export that quietly omitted
      // it would be the one place the Privacy Policy's account of §2.9 stopped
      // being checkable by the person it is about.
      supabaseAdmin
        .from('nearby_notifications')
        .select('vendor_id, notified_at, vendors(name)')
        .eq('user_id', uid)
        .order('notified_at', { ascending: false }),
      // A linked student email and any account we folded into this one
      // (migration-057). Both are things we hold ABOUT them that nothing else
      // in this file would reveal — and the merge row in particular is the only
      // remaining trace of an account that no longer exists, which makes it
      // exactly the kind of record an export exists to surface. The merge row
      // is deliberately selected without loser_id: that is an identifier for a
      // deleted account, and the same rule that keeps friend_id out of the
      // referral block above applies to it.
      supabaseAdmin
        .from('student_email_claims')
        .select('email, verified_at, bonus_points, merged_from, released_at')
        .eq('user_id', uid)
        .maybeSingle(),
      supabaseAdmin
        .from('account_merges')
        .select('loser_email, points_moved, community_moved, punches_moved, duplicate_nights, spots_gained, transactions_moved, created_at')
        .eq('winner_id', uid)
        .order('created_at', { ascending: false }),
      // Never rejects (an empty list when migration-062 is not applied), so it
      // cannot fail the download the way the required reads above can.
      exportNotificationRows(uid),
      // Every review they have written (migration-066), hidden ones included —
      // a review an operator hid is still something we hold about them — and
      // whether it went out under their name.
      supabaseAdmin
        .from('vendor_reviews')
        .select('vendor_id, rating, body, author_name, source, points_awarded, hidden_at, hidden_reason, created_at, updated_at, vendors(name)')
        .eq('user_id', uid)
        .order('created_at', { ascending: false }),
    ]);
    for (const r of [profile, balances, poolBalances, community, transactions, scores, deals, notify, grants, invitesSent, inviteUsed, nearby]) {
      if (r.error) throw r.error;
    }
    // The two migration-057 reads are DELIBERATELY not in that list. This route
    // worked before those tables existed, and export is a right the Privacy
    // Policy promises "at any time" — failing the whole download because one
    // optional section is missing would be a worse answer than omitting it.
    // The realistic case is a deploy that reached the dyno before the migration
    // reached the database, which this repo has seen more than once.
    for (const r of [linkedEmail, merges]) {
      if (r.error) console.warn(`[export] student-email section unavailable: ${r.error.message} (migration-057 applied?)`);
    }
    // Optional for the same reason: the server can ship before migration-066.
    if (reviews.error) console.warn(`[export] reviews section unavailable: ${reviews.error.message} (migration-066 applied?)`);
    // And before migration-071. Never rejects.
    const dailyJam = await exportDailyJam(uid);

    res.setHeader('Content-Disposition', 'attachment; filename="werewards-data.json"');
    res.json({
      exportedAt: new Date().toISOString(),
      account: { id: uid, email: req.user.email },
      profile: profile.data,
      balances: balances.data ?? [],
      // Kept as its own key rather than merged into `balances`: a pool balance
      // is not held at one vendor, so folding it in would force a fake vendor_id
      // onto it and make the two kinds of row indistinguishable. Flattened to
      // pool_label so a reader is not asked to unwrap an embed. Empty for every
      // student today, and for anyone whose spots are not pooled.
      poolBalances: (poolBalances.data ?? []).map((r) => ({
        pool_id: r.pool_id,
        pool_label: r.point_pools?.label ?? null,
        balance: r.balance,
        updated_at: r.updated_at,
      })),
      community: community.data ?? { balance: 0, lifetime_earned: 0 },
      transactions: transactions.data ?? [],
      scores: scores.data,
      deals: deals.data ?? [],
      notifications: notify.data ?? { push_opt_in: true, email_opt_in: true, nearby_opt_in: true, reminder_opt_in: true, last_push_at: null, last_email_at: null, last_reminder_at: null },
      // Every notification and email we sent this student or tried to (the
      // last 30 days; migration-062 deletes older rows). A new key rather than
      // a new meaning for `notifications`, which anyone parsing an older
      // download already reads as the switches above.
      notificationLog,
      // Flattened to a spot name for the same reason poolBalances is: a person
      // reading their own data should not be handed a bare uuid and asked to
      // resolve it. Empty for every student who has never had one fire.
      nearbySpotsNotified: (nearby.data ?? []).map((r) => ({
        vendor_id: r.vendor_id,
        vendor_name: r.vendors?.name ?? null,
        notified_at: r.notified_at,
      })),
      // Bonus points from an incentive or an operator, and the referral links
      // we hold about this student.
      bonusPoints: grants.data ?? [],
      // The student email linked to this account, and every account folded into
      // it (migration-057). Both are null/empty for almost everyone. The merge
      // rows carry no loser_id on purpose — that identifies a deleted account,
      // and the same rule that keeps friend_id out of the referral block below
      // applies to it.
      studentEmail: linkedEmail.data && !linkedEmail.error
        ? {
            email: linkedEmail.data.email,
            linkedAt: linkedEmail.data.verified_at,
            bonusPaid: linkedEmail.data.bonus_points,
            wasMerge: Boolean(linkedEmail.data.merged_from),
            unlinkedAt: linkedEmail.data.released_at,
          }
        : null,
      accountsMerged: merges.error ? [] : (merges.data ?? []),
      // Flattened to a spot name like nearbySpotsNotified. `postedAs` is the
      // public signature ("Krish C."), null when they posted anonymously.
      reviews: reviews.error ? [] : (reviews.data ?? []).map((r) => ({
        vendor_id: r.vendor_id,
        vendor_name: r.vendors?.name ?? null,
        rating: r.rating,
        body: r.body,
        postedAs: r.author_name,
        how_we_knew_you_were_there: r.source,
        points_awarded: r.points_awarded,
        hidden_at: r.hidden_at,
        hidden_reason: r.hidden_reason,
        created_at: r.created_at,
        updated_at: r.updated_at,
      })),
      referrals: {
        code: profile.data?.referral_code ?? null,
        invitesSent: invitesSent.data ?? [],
        inviteUsed: inviteUsed.data ?? null,
      },
      // The Daily Jam (migration-071): the words we paid for, and the stand-in
      // id the game knows them by, which is what they would quote to Anagram
      // Jam to ask about what it holds.
      dailyJam,
    });
  } catch (err) {
    next(err);
  }
});

/**
 * The Daily Jam section of "Download my data": { playerId, awards }. playerId
 * is null when the game is not set up on this server. Never rejects, for the
 * reason exportNotificationRows gives.
 */
export async function exportDailyJam(uid) {
  let playerId = null;
  try {
    if (anagramJamReady()) playerId = playerIdFor(uid);
  } catch {
    // no key, no id
  }
  try {
    const { data, error } = await supabaseAdmin
      .from('game_awards')
      .select('day, level, points, created_at')
      .eq('user_id', uid)
      .order('day', { ascending: false });
    if (error) {
      console.warn(`[export] Daily Jam section unavailable: ${error.message} (migration-071 applied?)`);
      return { playerId, awards: [] };
    }
    return { playerId, awards: data ?? [] };
  } catch (err) {
    console.warn(`[export] Daily Jam section unavailable: ${err?.message ?? err}`);
    return { playerId, awards: [] };
  }
}

/**
 * The student's own notification_log rows for "Download my data", newest first.
 *
 * Everything the Privacy Policy (2.6) says a record holds: what the message
 * was, why it was not sent, the address it went to (for a link code that can
 * be an address that appears nowhere else in this file) and what each device's
 * push service answered. Left out on purpose: the subscription id, provider
 * message id, dedupe key and ref, which are our pipeline's bookkeeping and
 * would only hand the student opaque ids to puzzle over.
 *
 * Never rejects. Any error, including the table not existing yet, is an empty
 * list: export is a right the Privacy Policy promises at any time, and one
 * optional section must not be able to take the whole download down.
 */
export async function exportNotificationRows(uid) {
  try {
    const { data, error } = await supabaseAdmin
      .from('notification_log')
      .select('created_at, channel, kind, outcome, reason, title, body, url, recipient_email, delivery_status, devices')
      .eq('student_id', uid)
      .order('created_at', { ascending: false });
    if (error) {
      console.warn(`[export] notification records unavailable: ${error.message} (migration-062 applied?)`);
      return [];
    }
    return (data ?? []).map((r) => ({
      createdAt: r.created_at,
      channel: r.channel,
      kind: r.kind,
      outcome: r.outcome,
      reason: r.reason ?? null,
      title: r.title ?? null,
      body: r.body ?? null,
      url: r.url ?? null,
      recipientEmail: r.recipient_email ?? null,
      deliveryStatus: r.delivery_status ?? null,
      // Picked field by field so whatever else a device result carries (subId,
      // the push service's error text) never rides along.
      devices: (Array.isArray(r.devices) ? r.devices : []).map((d) => ({
        label: d?.label ?? null,
        service: d?.service ?? null,
        ok: d?.ok === true,
        status: d?.status ?? null,
      })),
    }));
  } catch (err) {
    console.warn(`[export] notification records unavailable: ${err?.message ?? err}`);
    return [];
  }
}

/**
 * POST /api/me/delete
 * Deletes the signed-in student's auth user. `on delete cascade` removes the
 * profile, balances, live codes, score snapshot and (through the profile, since
 * migration-062) their notification_log rows; transaction rows are kept
 * but anonymized (user_id → null, migration-011) so vendors' revenue totals
 * don't silently change. Irreversible.
 *
 * Dual-role guard (migration-035): a vendor-linked account keeps its auth user
 * (and with it the terminal login) — only the student side goes. Deleting the
 * profiles row directly triggers the same cascades the auth-user delete would
 * (balances, codes, snapshots; transactions anonymize), minus vendor_staff.
 */
router.post('/delete', async (req, res, next) => {
  try {
    await forgetPushSubscriptions(req.user.id);

    const { count, error: staffErr } = await supabaseAdmin
      .from('vendor_staff')
      .select('vendor_id', { count: 'exact', head: true })
      .eq('user_id', req.user.id);
    if (staffErr) throw staffErr;

    if (count) {
      const { error } = await supabaseAdmin
        .from('profiles')
        .delete()
        .eq('user_id', req.user.id);
      if (error) throw error;
      return res.json({ ok: true, keptVendorLogin: true });
    }

    const { error } = await supabaseAdmin.auth.admin.deleteUser(req.user.id);
    if (error) throw error;
    res.json({ ok: true });
  } catch (err) {
    next(err);
  }
});

/**
 * push_subscriptions has NO foreign key on user_id (the error_logs convention,
 * migration-018), so the profile cascade that clears campaign_recipients and
 * student_notify_state does NOT reach it. Left alone, a deleted account's push
 * endpoints would outlive the account — and the Privacy Policy says they are
 * deleted with it. Done BEFORE the auth user goes, so a failure here surfaces
 * as a failed deletion rather than silently orphaning them.
 *
 * email_suppressions is DELIBERATELY not cleaned up here, and is the one piece
 * of a deleted account's data that stays. It is keyed by address rather than by
 * user id, and it is the record of someone asking us to stop — so removing it on
 * deletion would mean a student who unsubscribed, or who reported us as spam,
 * starts receiving mail again the moment they sign up afresh with the same
 * address. That is the opposite of honouring the request, and it is why the
 * Privacy Policy's retention table calls the exception out by name.
 */
async function forgetPushSubscriptions(userId) {
  const { error } = await supabaseAdmin
    .from('push_subscriptions')
    .delete()
    .eq('user_id', userId)
    .eq('role', 'student');
  if (error) throw error;
}

export default router;
