/**
 * Everything this site tells a SEARCH ENGINE about itself, in one module.
 *
 * WHY IT EXISTS AT ALL. Five apps share one origin here, and only two of them
 * are meant to be found: the student landing page at `/` and the vendor pitch at
 * `/join`. The other three (`/terminal`, `/admin`, `/scan`) are login walls that
 * a crawler can reach, index, and then show to somebody searching for the brand
 * — "WeRewards Admin" as the first result is worse than no result. So the rules
 * about who may crawl what are a real piece of application behaviour, not a
 * static file somebody drops in a folder, and they belong next to the code that
 * knows which mounts exist.
 *
 * THE OTHER HALF IS THE STAGING DYNO. `we-rewards-staging-….herokuapp.com` runs
 * byte-identical code from the same repo and is publicly reachable. Indexed, it
 * is a duplicate of the whole site under a URL nobody should ever land on, and
 * Google gets to pick which copy is canonical. The fix is NOT `Disallow: /`
 * there, which is the tempting wrong answer: robots.txt governs the FETCH, and
 * the `X-Robots-Tag: noindex` header server.js sets on that deployment lives
 * inside the response the fetch would have returned. Block the crawl and the
 * instruction is never read, while a staging URL somebody pasted stays eligible
 * for indexing anyway and gets listed as a bare address. So robotsTxt() takes
 * the deployment as an argument and lets crawlers IN on staging, precisely so
 * they can read the header that tells them to keep nothing.
 *
 * ORIGIN. Everything a crawler consumes has to be an ABSOLUTE url (sitemaps
 * require it, `og:image` requires it, and a `rel=canonical` that is relative is
 * legal but pointless — it would resolve against whatever host served it, which
 * is exactly the staging-duplicate problem again). CANONICAL_ORIGIN is that host,
 * and it defaults to production rather than to the request's own host on
 * purpose: a canonical tag served BY staging that points AT production is the
 * correct answer, and deriving it from the request would instead have staging
 * declare itself canonical.
 */

/**
 * The one true public origin, no trailing slash.
 *
 * NOT `APP_ORIGIN`, and the two must never be merged. APP_ORIGIN is "the origin
 * THIS deployment is reached at", which is what email links and printed QR codes
 * need, and on the staging dyno it is correctly set to the herokuapp address.
 * This one is "the origin the site is canonically published at", which is the
 * same string on every deployment by definition. Point the canonical tags at
 * APP_ORIGIN and staging starts declaring itself the canonical copy of every
 * page, which is the exact duplicate-content problem this module exists to
 * prevent. Different meanings, different variables.
 *
 * Overridable by env so a fork, a rename, or a pre-launch preview can set its
 * own without editing code. Anything malformed falls back rather than throwing:
 * a typo'd env var must not take the site down at boot, it must only cost the
 * canonical tags.
 */
const DEFAULT_ORIGIN = 'https://we-rewards.com';
export const CANONICAL_ORIGIN = (() => {
  const raw = (process.env.CANONICAL_ORIGIN || '').trim();
  if (!raw) return DEFAULT_ORIGIN;
  try {
    const u = new URL(raw);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return DEFAULT_ORIGIN;
    return u.origin;
  } catch {
    return DEFAULT_ORIGIN;
  }
})();

/** Absolute URL for a site-root-relative path. `absoluteUrl('/join')`. */
export function absoluteUrl(pathname = '/') {
  const p = String(pathname || '/');
  return `${CANONICAL_ORIGIN}${p.startsWith('/') ? p : `/${p}`}`;
}

/**
 * The paths a crawler must never spend its budget on.
 *
 * `/r/` is not a privacy matter like the others: those are the tracked poster
 * QR codes, and every fetch of one is RECORDED AS A SCAN (src/routes/tracked-qr.js).
 * A crawler walking them would write bot traffic into the numbers a vendor uses
 * to decide whether their poster is working.
 */
const DISALLOWED = [
  '/admin',
  '/terminal',
  '/scan',
  '/api/',
  '/r/',
  // '/t/' is the NFC tag landing (src/routes/tap.js): a crawler walking tags
  // would count as taps, and the page is noindex anyway. Trailing slash, or it
  // would also match /terminal.
  '/t/',
  '/unsubscribe',
];

/**
 * robots.txt, as a string.
 *
 * One `User-agent: *` group and nothing else, deliberately. A per-crawler group
 * (an `Applebot:` section, say) REPLACES the wildcard for that crawler rather
 * than adding to it, so every such block has to restate the whole disallow list
 * and is one edit away from silently letting Applebot into /admin. Applebot,
 * Bingbot, DuckDuckBot and the AI crawlers all honour the wildcard, and every
 * one of them is welcome on the two public pages.
 *
 * @param {object} opts
 * @param {boolean} opts.isTestEnv  true on any deployment that is not production
 */
export function robotsTxt({ isTestEnv = false } = {}) {
  if (isTestEnv) {
    // A test deployment stays CRAWLABLE, which looks backwards and is not.
    //
    // `Disallow: /` stops the FETCH, and the `X-Robots-Tag: noindex` header
    // server.js sets on this deployment is inside the response that fetch would
    // have returned. Block the crawl and the instruction never gets read, while
    // a URL somebody has linked or pasted stays eligible for indexing anyway,
    // listed as a bare address with no title and no description. That is the
    // exact outcome this is trying to avoid, arrived at by the more obvious
    // looking route.
    //
    // So: let the crawler in, and let it read the header that tells it to keep
    // nothing. No `Sitemap:` line, because there is nothing here to submit.
    return [
      '# Test deployment. The real site is https://we-rewards.com',
      '# Crawlable on purpose: every response here carries X-Robots-Tag: noindex,',
      '# and a crawler has to be allowed in to read it.',
      'User-agent: *',
      'Allow: /',
      '',
    ].join('\n');
  }

  return [
    '# WeRewards (We Rewards) - points at local spots around Penn State.',
    `# ${CANONICAL_ORIGIN}`,
    '',
    'User-agent: *',
    'Allow: /',
    ...DISALLOWED.map((p) => `Disallow: ${p}`),
    '',
    `Sitemap: ${absoluteUrl('/sitemap.xml')}`,
    '',
  ].join('\n');
}

/** XML text escaping. Sitemaps carry vendor-authored names; those are not trusted. */
export function escapeXml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * A date as `YYYY-MM-DD`, or null for anything that is not a real date.
 *
 * Day precision on purpose. It is a valid W3C datetime for both `<lastmod>` and
 * schema.org's dateModified, it reads the same whether the source was a
 * hand-kept string or a timestamptz, and nothing here changes often enough for
 * the hour to matter.
 */
export function isoDay(value) {
  if (value == null || value === '') return null;
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? null : d.toISOString().slice(0, 10);
}

/** The latest of several dates as `YYYY-MM-DD`, ignoring missing ones. Null if none. */
export function latestDay(...values) {
  const days = values.map(isoDay).filter(Boolean).sort();
  return days.length ? days[days.length - 1] : null;
}

/**
 * A urlset sitemap. Each entry is a site-root-relative path, or
 * `{ path, lastmod }`.
 *
 * `<lastmod>` only where the date is REAL: a record's own modification time
 * (spot pages, see spotLastmod in spots-page.js) or the hand-kept copy date in
 * PAGE_DATES below. Never the deploy or build time. That is the lastmod Google
 * learns to distrust, because every URL changes at once whether its content did
 * or not, and once it decides the signal is noise it discards it for the whole
 * sitemap. An entry with no honest date gets no `<lastmod>` at all.
 *
 * Still no `<changefreq>` or `<priority>`: Google ignores both outright.
 */
export function sitemapXml(entries) {
  const urls = entries
    .map((e) => {
      const { path, lastmod } = typeof e === 'string' ? { path: e, lastmod: null } : e;
      const day = isoDay(lastmod);
      return `  <url><loc>${escapeXml(absoluteUrl(path))}</loc>${day ? `<lastmod>${day}</lastmod>` : ''}</url>`;
    })
    .join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>
`;
}

/**
 * The pages that exist regardless of how many vendors have signed up.
 *
 * `/legal/*` is included on purpose even though nobody searches for a terms of
 * service: they are real, permanent, publicly reachable pages, and an
 * "organisation that publishes its terms" is one of the small signals that
 * separates a real business from a parked domain. `/about` and `/support` are
 * here for the same reason: a site with no visible owner and no way to write to
 * it reads as anonymous.
 */
export const STATIC_SITEMAP_PATHS = [
  '/',
  '/how-it-works',
  '/faq',
  '/spots',
  '/join',
  '/about',
  '/support',
  '/legal/student-terms-of-service.html',
  '/legal/student-privacy-policy.html',
];

/**
 * When each static page was first committed and when its visible copy last
 * changed, as `YYYY-MM-DD`. Feeds the sitemap's `<lastmod>` and every page's
 * WebPage datePublished / dateModified.
 *
 * HAND-KEPT, because that is the only honest source. These pages are files in
 * the slug, and the only dates a dyno could compute for them are the build time
 * and file mtimes (which a Heroku build resets to checkout), both of which are
 * the deploy-time stamp the sitemap comment above refuses. So the date lives
 * here and moves with the copy: CHANGE WHAT A VISITOR READS ON ONE OF THESE
 * PAGES, BUMP ITS `modified` IN THE SAME COMMIT. A footer link or a style tweak
 * is not a modification; a reworded paragraph is.
 *
 * `published` is the day the page was first committed (git history), except the
 * legal pages, which carry their own Effective Date. `/spots` is the floor for
 * the index: the route takes the later of this and its newest spot.
 */
export const PAGE_DATES = {
  '/': { published: '2026-07-09', modified: '2026-10-21' },
  '/how-it-works': { published: '2026-09-02', modified: '2026-10-21' },
  '/faq': { published: '2026-09-02', modified: '2026-10-21' },
  '/spots': { published: '2026-09-02', modified: '2026-10-21' },
  '/join': { published: '2026-07-18', modified: '2026-10-21' },
  '/about': { published: '2026-10-21', modified: '2026-10-21' },
  '/support': { published: '2026-10-06', modified: '2026-10-21' },
  // Both carry "Effective Date: July 29, 2026 · Last Updated: October 18, 2026"
  // at the top of the document. Bump these when that line changes.
  '/legal/student-terms-of-service.html': { published: '2026-07-29', modified: '2026-10-18' },
  '/legal/student-privacy-policy.html': { published: '2026-07-29', modified: '2026-10-18' },
};

/** The static sitemap entries, each with its hand-kept lastmod. */
export function staticSitemapEntries() {
  return STATIC_SITEMAP_PATHS.map((path) => ({ path, lastmod: PAGE_DATES[path]?.modified ?? null }));
}

/**
 * The company profiles the Organization node names in `sameAs`, from
 * SOCIAL_PROFILES (comma separated). Empty until the accounts exist.
 *
 * sameAs is the property that tells a search engine "this site and that
 * profile are one entity", so a wrong URL is worse than none: only list
 * profiles the company actually owns. Anything that does not parse as an
 * absolute http(s) URL is dropped rather than published.
 */
export function socialProfiles() {
  return (process.env.SOCIAL_PROFILES || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => {
      try {
        const u = new URL(s);
        return u.protocol === 'https:' || u.protocol === 'http:';
      } catch {
        return false;
      }
    });
}

/**
 * The landing page's sameAs slot.
 *
 * public/student/index.html is a hand-authored static shell, so its
 * Organization node cannot call socialProfiles() itself. It carries this exact
 * string instead, and serveShell (server.js) swaps it for the configured list on
 * the way out. Left unconfigured, the empty array is still valid JSON-LD, so a
 * shell served without the stamp is never broken, only unlinked.
 */
export const SAMEAS_SLOT = '"sameAs": []';

/** `html` with the sameAs slot filled from `profiles`, escaped for a <script> block. */
export function stampSameAs(html, profiles = socialProfiles()) {
  if (!profiles.length) return html;
  const json = JSON.stringify(profiles)
    .replace(/</g, '\\u003c')
    .replace(/>/g, '\\u003e')
    .replace(/&/g, '\\u0026');
  return html.replace(SAMEAS_SLOT, `"sameAs": ${json}`);
}

/**
 * The IndexNow key from INDEXNOW_KEY, or null when unset or malformed.
 *
 * IndexNow (Bing, Yandex, Seznam, Naver; Google does not take part) lets a site
 * announce changed URLs instead of waiting to be recrawled. The protocol proves
 * ownership by fetching `/<key>.txt` from this origin and expecting the key as
 * the body, so the key is public by design and is not a secret. The format is
 * the spec's: 8 to 128 characters of a-z, A-Z, 0-9 and dashes, which is also
 * what makes it safe to match against a request path.
 *
 * scripts/indexnow-ping.js does the announcing, by hand after a deploy.
 */
export function indexNowKey() {
  const key = (process.env.INDEXNOW_KEY || '').trim();
  return /^[A-Za-z0-9-]{8,128}$/.test(key) ? key : null;
}
