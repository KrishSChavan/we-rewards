// What this site tells a search engine about itself: robots.txt, the sitemap,
// and the server-rendered public pages (src/lib/seo.js, page-shell.js,
// spots-page.js, content-pages.js).
//
// WHAT IS WORTH LOCKING IN HERE, and it is not "the tags exist". Three things
// can silently destroy search visibility, and none of them shows up in a browser:
//
//   • a `noindex` that escapes onto production, or fails to appear on staging.
//     Both are one typo away and both are invisible until traffic disappears.
//   • a canonical URL built from the request's host, which would have the
//     staging dyno declare itself the canonical copy of every page.
//   • a JSON-LD block broken by the data inside it. Vendor names are
//     user-authored and land inside a <script> element, where a literal
//     `</script` ends the block early and turns the rest into markup. That is
//     both a broken rich result and an XSS.
//
// Runs in the default suite (no DB): everything below is either a pure function
// or a route whose Supabase read is allowed to fail.
import { test, describe, after } from 'node:test';
import assert from 'node:assert/strict';

import {
  robotsTxt, sitemapXml, absoluteUrl, CANONICAL_ORIGIN, STATIC_SITEMAP_PATHS, PAGE_DATES,
  staticSitemapEntries, isoDay, latestDay, socialProfiles, stampSameAs, SAMEAS_SLOT, indexNowKey,
} from '../src/lib/seo.js';
import { layout, organizationJsonLd, webSiteJsonLd } from '../src/lib/page-shell.js';
import {
  spotsIndexHtml, spotPageHtml, streetOnly, cuisinePhrase, rewardCost, isIndexable,
  spotTitle, spotDescription, spotDefinition, spotsIndexDescription, spotLastmod, aOrAn,
  TITLE_RANGE, DESCRIPTION_RANGE,
} from '../src/lib/spots-page.js';
import { howItWorksHtml, faqHtml, aboutHtml, _FAQ } from '../src/lib/content-pages.js';
import { supportHtml } from '../src/lib/support-page.js';
import { app } from '../server.js';

/**
 * ONE listener for the whole file, drained on the way out.
 *
 * This file makes more real HTTP requests than any other in the suite (the
 * crawler routes, the noindex headers, the spot pages), and it used to open a
 * fresh `app.listen(0)` per request and call `listener.close()` in a finally.
 * Two things are wrong with that, and the second is why this helper exists:
 *
 *   • `listener.address()` is null until the 'listening' event, so reading
 *     `.port` straight after listen() is a race that happens to win on most
 *     runs;
 *   • `close()` stops the server ACCEPTING, it does not hang up the connections
 *     already open — and fetch() keeps its socket alive. So every request left
 *     a live socket pinning a closed server, and the process could only exit
 *     once each of them idled out. This file was intermittently taking a minute
 *     to exit rather than five seconds, which `node --test` reports as the whole
 *     FILE hanging with no failing test to point at.
 *
 * One listener, awaited properly, with closeAllConnections() at the end makes
 * the teardown deterministic instead of dependent on keep-alive timers.
 */
const server = (() => {
  let ready = null;
  return {
    async port() {
      if (!ready) {
        ready = new Promise((resolve, reject) => {
          const l = app.listen(0);
          l.once('listening', () => resolve(l));
          l.once('error', reject);
        });
      }
      return (await ready).address().port;
    },
    async close() {
      if (!ready) return;
      const l = await ready;
      ready = null;
      l.closeAllConnections();
      await new Promise((resolve) => l.close(resolve));
    },
  };
})();
after(() => server.close());

/** One request against that listener. */
async function fetchApp(pathname, init) {
  const port = await server.port();
  return fetch(`http://127.0.0.1:${port}${pathname}`, init);
}

/** Every application/ld+json block on a page, parsed. Throws if one is broken. */
function jsonLdBlocks(html) {
  return [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)]
    .map((m) => JSON.parse(m[1]));
}

/** The spot's own Restaurant / LocalBusiness node, wherever it sits among the blocks. */
function businessNode(html) {
  return jsonLdBlocks(html).find((b) => b['@type'] === 'Restaurant' || b['@type'] === 'LocalBusiness');
}

/** Undo escapeHtml, so lengths are measured as a reader (and an auditor) sees them. */
const unescapeHtml = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'")
  .replace(/&amp;/g, '&');
const titleOf = (html) => unescapeHtml(html.match(/<title>([^<]*)<\/title>/)[1]);
const descriptionOf = (html) => unescapeHtml(html.match(/<meta name="description" content="([^"]*)"/)[1]);
const within = (text, [min, max]) => text.length >= min && text.length <= max;

/** Run `fn` with env vars set (undefined deletes), then put them back. */
async function withEnv(vars, fn) {
  const before = Object.fromEntries(Object.keys(vars).map((k) => [k, process.env[k]]));
  for (const [k, v] of Object.entries(vars)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  try {
    return await fn();
  } finally {
    for (const [k, v] of Object.entries(before)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

/** A spot in the shape publicSpots() produces. */
function fixtureSpot(over = {}) {
  return {
    id: '11111111-1111-1111-1111-111111111111',
    name: 'Irvings',
    slug: 'irvings',
    address: '110 E College Ave',
    latitude: 40.7959,
    longitude: -77.8608,
    hasLogo: true,
    cuisine: ['sandwiches', 'coffee'],
    priceLevel: 2,
    punchEnabled: true,
    rewards: [
      { title: 'Free bagel', cost_in_points: 120, emoji: '🥯', active: true },
      { title: 'Free coffee', cost_in_visits: 8, active: true },
    ],
    ...over,
  };
}

/* ================= robots.txt ================= */

describe('robots.txt', () => {
  test('production invites crawlers in and keeps them out of the staff apps', () => {
    const txt = robotsTxt({ isTestEnv: false });
    assert.match(txt, /^User-agent: \*$/m);
    assert.match(txt, /^Allow: \/$/m);
    for (const closed of ['/admin', '/terminal', '/scan', '/api/', '/r/', '/t/', '/unsubscribe']) {
      assert.match(txt, new RegExp(`^Disallow: ${closed.replace(/\//g, '\\/')}$`, 'm'), `must close ${closed}`);
    }
    // /api/ is closed with no exceptions. There was a carve-out for
    // /api/vendor-logo/ while the spot pages showed vendor artwork; they no
    // longer do (see the licence note in src/lib/spots-page.js), so it is gone.
    assert.ok(!/vendor-logo/.test(txt), 'nothing public needs to reach /api any more');
    // The trailing slash on '/t/' is load-bearing: a robots rule matches by
    // prefix, so a bare 'Disallow: /t' is really "everything under /t",
    // /terminal included, and nothing in the file would say so.
    assert.ok(!/^Disallow: \/t$/m.test(txt), 'a bare Disallow: /t would also match /terminal');
    assert.match(txt, /^Sitemap: https:\/\/we-rewards\.com\/sitemap\.xml$/m);
    // The whole point of the production file is that it does NOT say this.
    assert.ok(!/^Disallow: \/$/m.test(txt), 'production must never disallow the whole site');
  });

  test('a test deployment stays crawlable so its noindex header can be read', () => {
    // Deliberately NOT `Disallow: /`. That would stop the fetch, and the
    // X-Robots-Tag: noindex header is inside the response the fetch would have
    // returned, so a linked staging URL would end up indexed as a bare address
    // instead of not indexed at all.
    const txt = robotsTxt({ isTestEnv: true });
    assert.match(txt, /^Allow: \/$/m);
    assert.ok(!/^Disallow: \/$/m.test(txt), 'blocking the crawl hides the noindex header');
    assert.ok(!/Sitemap:/.test(txt), 'there is nothing on a test deployment to submit');
  });
});

/* ================= sitemap ================= */

describe('sitemap.xml', () => {
  test('is a well-formed urlset of absolute production URLs', () => {
    const xml = sitemapXml(STATIC_SITEMAP_PATHS);
    assert.match(xml, /^<\?xml version="1\.0" encoding="UTF-8"\?>/);
    // The namespace is load-bearing: a urlset on any other one is ignored.
    assert.match(xml, /xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9"/);
    for (const p of STATIC_SITEMAP_PATHS) {
      assert.ok(xml.includes(`<loc>https://we-rewards.com${p}</loc>`), `must list ${p}`);
    }
    // Relative locs are invalid, and a host that is not production would hand
    // the sitemap to the wrong site entirely.
    assert.ok(!/<loc>\/[^<]*<\/loc>/.test(xml), 'every loc must be absolute');
    assert.ok(!/herokuapp/.test(xml));
  });

  test('a slug carrying XML metacharacters cannot break the document', () => {
    const xml = sitemapXml(['/spots/a&b<c>']);
    assert.ok(xml.includes('&amp;'), 'ampersand must be escaped');
    assert.ok(!/<loc>[^<]*<c>/.test(xml), 'a raw < must never reach the document');
  });

  test('a dated entry carries <lastmod>, and an undated or junk one carries none', () => {
    // The rule is "a real date or no date": a made-up one (the deploy time)
    // is what gets lastmod ignored for the whole sitemap.
    const xml = sitemapXml(staticSitemapEntries());
    for (const p of STATIC_SITEMAP_PATHS) {
      const day = PAGE_DATES[p].modified;
      assert.ok(xml.includes(`<loc>https://we-rewards.com${p}</loc><lastmod>${day}</lastmod>`), `${p} must carry ${day}`);
    }
    assert.ok(!sitemapXml(['/x']).includes('<lastmod>'), 'a bare path has no date to give');
    assert.ok(!sitemapXml([{ path: '/x', lastmod: 'not a date' }]).includes('<lastmod>'));
    assert.match(sitemapXml([{ path: '/x', lastmod: '2026-10-19T14:03:22.512+00:00' }]), /<lastmod>2026-10-19<\/lastmod>/);
  });

  test('every static page has a real, hand-kept date that is not in the future', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const p of STATIC_SITEMAP_PATHS) {
      const d = PAGE_DATES[p];
      assert.ok(d, `${p} is in the sitemap with no PAGE_DATES entry`);
      assert.equal(isoDay(d.modified), d.modified, `${p} modified must be YYYY-MM-DD`);
      assert.equal(isoDay(d.published), d.published, `${p} published must be YYYY-MM-DD`);
      assert.ok(d.published <= d.modified, `${p} was modified before it was published`);
      assert.ok(d.modified <= today, `${p} claims a modification in the future`);
    }
  });

  test('the About and Support pages are in the sitemap', () => {
    // A site with no visible owner and no way to write to it reads as
    // anonymous, and a page not in the sitemap is a page an auditor never sees.
    assert.ok(STATIC_SITEMAP_PATHS.includes('/about'));
    assert.ok(STATIC_SITEMAP_PATHS.includes('/support'));
  });

  test('latestDay takes the newest real date and ignores the rest', () => {
    assert.equal(latestDay('2026-08-01', null, '2026-10-01T05:00:00Z', 'junk', undefined), '2026-10-01');
    assert.equal(latestDay(null, ''), null);
  });

  test('every static path in the sitemap is a route this app actually serves', async () => {
    // A sitemap advertising a 404 is worse than one that omits the page: it is
    // the single clearest "this site is unmaintained" signal Search Console
    // reports. Legal docs are skipped, they are files on disk.
    for (const p of STATIC_SITEMAP_PATHS.filter((x) => !x.startsWith('/legal/') && x !== '/spots')) {
      const res = await fetchApp(p);
      assert.equal(res.status, 200, `${p} is in the sitemap but answered ${res.status}`);
    }
  });
});

/* ================= the served crawler routes ================= */

describe('crawler routes', () => {
  async function get(pathname) {
    const res = await fetchApp(pathname);
    return { status: res.status, headers: res.headers, body: await res.text() };
  }

  test('/robots.txt is served as plain text', async () => {
    const res = await get('/robots.txt');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /text\/plain/);
    assert.match(res.body, /^User-agent: \*$/m);
  });

  test('the IndexNow key file answers only at its exact path, and only while the key is set', async () => {
    await withEnv({ INDEXNOW_KEY: undefined }, () => assert.equal(indexNowKey(), null));
    await withEnv({ INDEXNOW_KEY: 'abc' }, () => assert.equal(indexNowKey(), null, 'shorter than 8 is not a key'));
    await withEnv({ INDEXNOW_KEY: 'has a space/../x' }, () => assert.equal(indexNowKey(), null, 'only the spec alphabet'));
    await withEnv({ INDEXNOW_KEY: 'test-key-12345' }, async () => {
      const hit = await get('/test-key-12345.txt');
      assert.equal(hit.status, 200);
      assert.equal(hit.body, 'test-key-12345');
      assert.match(hit.headers.get('content-type'), /text\/plain/);
      const miss = await get('/other-key-12345.txt');
      assert.notEqual(miss.body, 'test-key-12345', 'a different .txt must fall through');
    });
    await withEnv({ INDEXNOW_KEY: undefined }, async () => {
      assert.notEqual((await get('/test-key-12345.txt')).status, 200, 'no key set, no key file');
    });
  });

  test('/sitemap.xml answers 200 even when the vendor read fails', async () => {
    // There is no database in this suite, so the vendor section cannot load.
    // That must degrade to the static list, never to a 500: an error here is
    // the one response that makes Google drop the sitemap entirely.
    const res = await get('/sitemap.xml');
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-type'), /application\/xml/);
    assert.ok(res.body.includes('<loc>https://we-rewards.com/</loc>'));
  });

  test('the staff apps carry a noindex header and the public pages do not', async () => {
    // PINNED TO PRODUCTION, exactly as the next test pins itself to staging.
    // The header middleware reads APP_ENV per request, so this assertion is
    // about the PRODUCTION rule and inherits whatever the developer's own .env
    // happens to say otherwise — and a checkout carrying APP_ENV=staging (which
    // is what a laptop pointed at the test deployment has) failed here with
    // "/ must stay indexable" for no reason connected to the code. Restored the
    // same way, so the two tests cannot leak into each other whatever order
    // they run in.
    const before = process.env.APP_ENV;
    process.env.APP_ENV = 'production';
    try {
      for (const staff of ['/terminal', '/admin', '/scan', '/t']) {
        const res = await get(staff);
        assert.match(res.headers.get('x-robots-tag') || '', /noindex/, `${staff} must be noindex`);
      }
      for (const open of ['/', '/join', '/faq', '/how-it-works']) {
        const res = await get(open);
        assert.equal(res.headers.get('x-robots-tag'), null, `${open} must stay indexable`);
      }
    } finally {
      if (before == null) delete process.env.APP_ENV;
      else process.env.APP_ENV = before;
    }
  });

  test('a test deployment marks EVERY response noindex, the landing page included', async () => {
    // The header middleware reads APP_ENV per request precisely so this is
    // testable without a second process.
    const before = process.env.APP_ENV;
    process.env.APP_ENV = 'staging';
    try {
      const res = await get('/');
      assert.match(res.headers.get('x-robots-tag') || '', /noindex/);
    } finally {
      if (before == null) delete process.env.APP_ENV;
      else process.env.APP_ENV = before;
    }
  });

  test('the spot pages answer 503, not 500, when the catalogue cannot be read', async () => {
    // There is no database in this suite, so this exercises the failure path.
    // 503 plus Retry-After tells a crawler the site is briefly unwell and the
    // URL should be kept; a 500 on an indexed page counts against the site and
    // eventually drops it. A 200 with an empty list would be worse still, since
    // a truthful-looking empty directory would replace a good page in the index.
    for (const p of ['/spots', '/spots/definitely-not-a-real-vendor']) {
      const res = await get(p);
      assert.equal(res.status, 503, `${p} must be 503 while the catalogue is down`);
      assert.equal(res.headers.get('retry-after'), '120');
      assert.match(res.headers.get('cache-control'), /no-store/);
    }
  });
});

/* ================= the page shell ================= */

describe('page shell', () => {
  test('canonical and og:url agree, are absolute, and point at production', () => {
    const html = layout({ path: '/faq', title: 'T', description: 'D', body: '<p>x</p>', jsonLd: null });
    assert.ok(html.includes('<link rel="canonical" href="https://we-rewards.com/faq" />'));
    assert.ok(html.includes('<meta property="og:url" content="https://we-rewards.com/faq" />'));
    assert.equal(CANONICAL_ORIGIN, 'https://we-rewards.com');
    assert.equal(absoluteUrl('/faq'), 'https://we-rewards.com/faq');
    assert.equal(absoluteUrl('faq'), 'https://we-rewards.com/faq', 'a missing leading slash must not produce a bad URL');
  });

  test('a public page carries no robots meta, and noindex is opt-in', () => {
    const open = layout({ path: '/x', title: 'T', description: 'D', body: '', jsonLd: null });
    assert.ok(!/name="robots"/.test(open), 'a page that should rank must not ship a robots meta');
    const closed = layout({ path: '/x', title: 'T', description: 'D', body: '', jsonLd: null, noindex: true });
    assert.match(closed, /<meta name="robots" content="noindex, follow" \/>/);
  });

  test('the share card is declared with its real dimensions', () => {
    const html = layout({ path: '/', title: 'T', description: 'D', body: '', jsonLd: null });
    assert.ok(html.includes('content="https://we-rewards.com/icons/og-image.png"'));
    assert.ok(html.includes('<meta property="og:image:width" content="1200" />'));
    assert.ok(html.includes('<meta name="twitter:card" content="summary_large_image" />'));
  });

  test('the organization node claims every spelling of the brand', () => {
    // This is the single most load-bearing assertion in the file. The brand is
    // written as one word everywhere and searched for as two, and this node is
    // the only thing that says they are the same entity.
    const org = organizationJsonLd();
    assert.equal(org.name, 'WeRewards');
    assert.ok(org.alternateName.includes('We Rewards'), 'the two-word spelling is the query to win');
    assert.ok(org.alternateName.includes('we-rewards'));
    assert.equal(org.url, 'https://we-rewards.com/');
    assert.ok(Array.isArray(org.sameAs), 'sameAs must be an array even when no profiles are configured');
    assert.equal(webSiteJsonLd().publisher['@id'], org['@id'], 'the site must point at the org node');
  });

  test('sameAs lists only the configured profiles that are real URLs', async () => {
    await withEnv({ SOCIAL_PROFILES: ' https://www.instagram.com/x , not a url,, javascript:alert(1), https://www.linkedin.com/company/x ' }, () => {
      assert.deepEqual(socialProfiles(), ['https://www.instagram.com/x', 'https://www.linkedin.com/company/x']);
      assert.deepEqual(organizationJsonLd().sameAs, socialProfiles());
    });
    await withEnv({ SOCIAL_PROFILES: undefined }, () => {
      assert.deepEqual(organizationJsonLd().sameAs, [], 'no profiles configured means an empty list, never a guess');
    });
  });

  test('every indexable page leads with a WebPage node carrying its dates', () => {
    const html = layout({
      path: '/faq', title: 'T', heading: 'H', description: 'D', body: '',
      dates: { published: '2026-09-02', modified: '2026-10-21T08:00:00Z' }, jsonLd: [organizationJsonLd()],
    });
    const [page] = jsonLdBlocks(html);
    assert.equal(page['@type'], 'WebPage', 'WebPage, not Article: nothing here is an article');
    assert.equal(page['@id'], 'https://we-rewards.com/faq#webpage');
    assert.equal(page.headline, 'H');
    assert.equal(page.datePublished, '2026-09-02');
    assert.equal(page.dateModified, '2026-10-21');
    assert.equal(page.author['@id'], organizationJsonLd()['@id'], 'the author is the company, not a made-up person');
    // A noindex page gets no structured data at all (the tag landing promises
    // /tap.js is its only <script>).
    const closed = layout({ path: '/x', title: 'T', description: 'D', body: '', noindex: true, jsonLd: null });
    assert.ok(!closed.includes('application/ld+json'));
  });

  test('the footer says who runs the site and how to write to them', () => {
    const html = layout({ path: '/x', title: 'T', description: 'D', body: '', jsonLd: null });
    const footer = html.slice(html.indexOf('<footer'));
    assert.ok(footer.includes('<a href="/about">About</a>'));
    assert.ok(footer.includes('<a href="/support">Contact</a>'));
    assert.ok(footer.includes('href="mailto:contactwerewards@gmail.com"'));
  });
});

/* ================= vendor-authored data in a crawler document ================= */

describe('untrusted vendor text', () => {
  const hostile = fixtureSpot({
    name: '</script><img src=x onerror=alert(1)> & "Co"',
    slug: 'hostile',
    rewards: [{ title: '</script> free <b>fries</b>', cost_in_points: 50, active: true }],
  });

  test('a business name cannot close the JSON-LD block it sits in', () => {
    for (const html of [spotsIndexHtml([hostile]), spotPageHtml(hostile)]) {
      assert.ok(!html.includes('</script><img'), 'the ld+json block was broken out of');
      // And it must still be VALID structured data, not merely safe.
      const blocks = jsonLdBlocks(html);
      assert.ok(blocks.length > 0);
      const found = JSON.stringify(blocks);
      assert.ok(found.includes('onerror'), 'the name should survive as data, just not as markup');
    }
  });

  test('a business name cannot inject markup into the visible page', () => {
    const html = spotPageHtml(hostile);
    assert.ok(!/<img src=x onerror/.test(html), 'raw markup reached the document');
    assert.ok(html.includes('&lt;/script&gt;'), 'the name must appear escaped');
  });

  test('the title and meta description are attribute-safe', () => {
    const html = spotPageHtml(fixtureSpot({ name: 'Ye "Olde" <Cafe>' }));
    const desc = html.match(/name="description" content="([^"]*)"/);
    assert.ok(desc, 'the description attribute was terminated early by a quote in the name');
    assert.ok(!desc[1].includes('"'));
  });
});

/* ================= the spot pages ================= */

describe('spot pages', () => {
  test('a spot page carries a LocalBusiness with a real postal address', () => {
    const business = businessNode(spotPageHtml(fixtureSpot()));
    assert.equal(business['@type'], 'Restaurant', 'a vendor with cuisine tags is a Restaurant');
    assert.equal(business.name, 'Irvings');
    assert.equal(business.address['@type'], 'PostalAddress');
    assert.equal(business.address.addressLocality, 'State College');
    assert.equal(business.address.addressRegion, 'PA');
    assert.deepEqual(business.geo, { '@type': 'GeoCoordinates', latitude: 40.7959, longitude: -77.8608 });
    assert.deepEqual(business.servesCuisine, ['Sandwiches', 'Coffee']);
    assert.equal(business.priceRange, '$$');
    assert.equal(business.makesOffer.length, 2);
    assert.equal(business.makesOffer[0].description, '120 points');
  });

  test('a vendor logo is never published, in the markup or the structured data', () => {
    // legal/vendor-standard-agreement.html licenses the logo "solely for
    // identifying the Vendor within the WeRewards app". These pages are built to
    // be indexed and unfurled, which is not obviously inside that grant, so the
    // artwork stays in the app. Restoring it is a licence change first.
    const spot = fixtureSpot({ hasLogo: true });
    for (const html of [spotsIndexHtml([spot]), spotPageHtml(spot)]) {
      assert.ok(!html.includes('/api/vendor-logo/'), 'a vendor logo URL reached a public page');
    }
    const business = businessNode(spotPageHtml(spot));
    assert.ok(!('image' in business), 'the logo must not ride along as an ImageObject either');
  });

  test('a spot with no rewards yet is served but kept out of the index', () => {
    // Thin content drags the whole /spots section down, but a 404 would break a
    // real URL for a real business mid-setup. noindex, follow is the middle.
    const bare = fixtureSpot({ rewards: [] });
    assert.equal(isIndexable(bare), false);
    assert.equal(isIndexable(fixtureSpot()), true);
    assert.match(spotPageHtml(bare), /<meta name="robots" content="noindex, follow" \/>/);
    assert.ok(!/name="robots"/.test(spotPageHtml(fixtureSpot())), 'a complete spot must stay indexable');
  });

  test('a vendor with no cuisine is a LocalBusiness and claims no cuisine', () => {
    const business = businessNode(spotPageHtml(fixtureSpot({ cuisine: [], priceLevel: null })));
    assert.equal(business['@type'], 'LocalBusiness');
    assert.ok(!('servesCuisine' in business));
    assert.ok(!('priceRange' in business));
  });

  test('a spot with no address claims no address rather than an empty one', () => {
    const business = businessNode(spotPageHtml(fixtureSpot({ address: '', latitude: null, longitude: null })));
    assert.ok(!('address' in business), 'an empty PostalAddress is worse than none');
    assert.ok(!('geo' in business));
  });

  test('the index links every spot and counts them honestly', () => {
    const spots = [fixtureSpot(), fixtureSpot({ name: 'Bagel Crust', slug: 'bagel-crust', id: '2' })];
    const html = spotsIndexHtml(spots);
    assert.match(html, /<title>2 local spots on WeRewards near Penn State<\/title>/);
    for (const s of spots) assert.ok(html.includes(`href="/spots/${s.slug}"`), `must link ${s.slug}`);
    const list = jsonLdBlocks(html).find((b) => b['@type'] === 'ItemList');
    assert.equal(list.numberOfItems, 2);
    // The renderer preserves the order it is handed and does not re-sort;
    // publicSpots() is the one place that decides the order (alphabetical).
    assert.deepEqual(
      list.itemListElement.map((e) => e.url),
      ['https://we-rewards.com/spots/irvings', 'https://we-rewards.com/spots/bagel-crust'],
    );
    assert.deepEqual(list.itemListElement.map((e) => e.position), [1, 2]);
  });

  test('an empty directory says so instead of rendering a bare heading', () => {
    const html = spotsIndexHtml([]);
    assert.ok(html.includes('being set up right now'));
    assert.ok(html.includes('href="/join"'));
    assert.equal(jsonLdBlocks(html).find((b) => b['@type'] === 'ItemList').numberOfItems, 0);
  });

  test('a duplicated town is stripped out of the street address', () => {
    assert.equal(streetOnly('110 E College Ave, State College, PA 16801'), '110 E College Ave');
    assert.equal(streetOnly('129 S Pugh St, State College PA'), '129 S Pugh St');
    assert.equal(streetOnly('129 S Pugh St'), '129 S Pugh St', 'a plain street address is untouched');
    assert.equal(streetOnly('State College, PA'), 'State College, PA', 'stripping everything returns the original');
    assert.equal(streetOnly(null), '');
  });

  test('cuisine tags read as a sentence, not a list dump', () => {
    assert.equal(cuisinePhrase([]), 'local spot');
    assert.equal(cuisinePhrase(['coffee']), 'coffee spot');
    assert.equal(cuisinePhrase(['sandwiches', 'coffee']), 'sandwiches and coffee spot');
    assert.equal(cuisinePhrase(['pizza', 'burgers', 'coffee']), 'pizza, burgers and coffee spot');
  });

  test('a reward is priced in whichever currency it uses, singular included', () => {
    assert.equal(rewardCost({ cost_in_points: 1 }), '1 point');
    assert.equal(rewardCost({ cost_in_points: 250 }), '250 points');
    assert.equal(rewardCost({ cost_in_visits: 1 }), '1 visit');
    assert.equal(rewardCost({ cost_in_visits: 8, cost_in_points: 99 }), '8 visits', 'visits win when both are set');
  });

  // The names and cuisines below are the live spots the 2026-10-17 audit
  // flagged: three titles over 60 characters, six descriptions over 160, and
  // one title shared by two locations.
  const LONG = [
    fixtureSpot({ name: 'Happy Valley Polish Water Ice', slug: 'hv', cuisine: ['burgers', 'desserts', 'ice-cream'], address: '127 West College Ave' }),
    fixtureSpot({ name: 'Webster’s Bookstore Cafe', slug: 'wb', cuisine: ['coffee', 'sandwiches', 'vegan'], address: '133 E Beaver Ave' }),
    fixtureSpot({ name: 'Yallah Underground Chicken', slug: 'yu', cuisine: ['sandwiches', 'burgers', 'chicken'], address: '217 E Calder Way' }),
    fixtureSpot({ name: 'Fava Kitchen', slug: 'fk', cuisine: ['mediterranean', 'chicken', 'vegetarian'], address: '334 E Calder Way' }),
    fixtureSpot({ name: 'Pasti Bella', slug: 'pb', cuisine: ['sandwiches', 'italian', 'deli'], address: '116 S Allen St' }),
    fixtureSpot({ name: 'Fresh bite pizza', slug: 'fb', cuisine: ['pizza', 'desserts', 'wings'], address: '300 s pugh street' }),
  ];

  test('every title is 30 to 60 characters, and a name that fits keeps the long form', () => {
    assert.equal(spotTitle(fixtureSpot()), 'Irvings rewards in State College | WeRewards', 'a passing title must not churn');
    assert.equal(spotTitle(LONG[0]), 'Happy Valley Polish Water Ice rewards | WeRewards');
    for (const s of [fixtureSpot(), fixtureSpot({ name: 'Ki' }), ...LONG]) {
      const t = titleOf(spotPageHtml(s));
      assert.ok(within(t, TITLE_RANGE), `"${t}" is ${t.length} characters`);
      assert.ok(t.startsWith(s.name), 'the business name leads, whole');
    }
  });

  test('a name too long for any title is kept whole, never cut', () => {
    const name = 'The Extremely Long Named Original State College Sandwich Company';
    const t = spotTitle(fixtureSpot({ name, slug: 'too-long' }));
    assert.equal(t, name, 'nothing left to drop, so the bare name, uncut');
  });

  test('two locations of one business get their own titles and descriptions', () => {
    const a = fixtureSpot({ name: 'Sher Halal Gyro and Grill', slug: 'sher', address: '137 Pugh street', cuisine: ['mediterranean'], sharesName: true });
    const b = fixtureSpot({ name: 'Sher Halal Gyro and Grill', slug: 'sher-2', address: '200 w beaver Ave', cuisine: ['mediterranean'], sharesName: true });
    assert.equal(spotTitle(a), 'Sher Halal Gyro and Grill, 137 Pugh street | WeRewards');
    assert.notEqual(spotTitle(a), spotTitle(b));
    assert.notEqual(spotDescription(a), spotDescription(b));
    // The vendor's own label wins over the street when it set one.
    assert.equal(spotTitle({ ...a, locationLabel: 'Downtown' }), 'Sher Halal Gyro and Grill, Downtown | WeRewards');
    for (const s of [a, b]) {
      assert.ok(within(spotTitle(s), TITLE_RANGE));
      assert.ok(within(spotDescription(s), DESCRIPTION_RANGE));
    }
    // A unique name is never decorated with its street.
    assert.ok(!spotTitle(fixtureSpot()).includes('110 E College'));
  });

  test('every description is 110 to 160 characters, and a passing one does not churn', () => {
    assert.equal(
      spotDescription(fixtureSpot({ name: 'Penn kebab', cuisine: ['mediterranean'] })),
      'Earn points at Penn kebab, a mediterranean spot in State College, PA, and redeem them for free food with WeRewards. Free for Penn State students.',
    );
    for (const s of [fixtureSpot(), fixtureSpot({ name: 'Ki', cuisine: [] }), ...LONG]) {
      const d = descriptionOf(spotPageHtml(s));
      assert.ok(within(d, DESCRIPTION_RANGE), `"${d}" is ${d.length} characters`);
    }
  });

  test('a vowel takes "an": an Italian spot, an ice cream spot', () => {
    assert.equal(aOrAn('italian spot'), 'an');
    assert.equal(aOrAn('ice cream spot'), 'an');
    assert.equal(aOrAn('pizza spot'), 'a');
    assert.ok(spotDescription(fixtureSpot({ name: 'Ki', cuisine: ['indian'] })).includes('Ki, an indian spot'));
  });

  test('the page opens by saying what the spot is', () => {
    // "X is a Y" is the sentence search engines and AI answers quote whole.
    const html = spotPageHtml(fixtureSpot());
    assert.ok(html.includes('<p class="lede">Irvings is a sandwiches and coffee spot at 110 E College Ave in State College, PA. '));
    assert.equal(
      spotDefinition(fixtureSpot({ name: 'Pasti Bella', cuisine: ['italian', 'deli'], address: '' })),
      'Pasti Bella is an Italian and deli spot in State College, PA. Earn WeRewards points every time you buy here, then trade them for free food. Free for Penn State students.',
      'place-named cuisines keep their capital, and no address means no "at"',
    );
  });

  test('a spot page is dated by its record, never earlier than its template', () => {
    const floor = PAGE_DATES['/spots'].modified;
    const spot = fixtureSpot({ createdAt: '2026-08-01T00:00:00Z' });
    assert.equal(spotLastmod(spot, new Map()), floor, 'an old record still changed when the page was rewritten');
    assert.equal(spotLastmod(spot, new Map([[spot.id, '2099-01-01']])), '2099-01-01', 'a newer record date wins');
    const page = jsonLdBlocks(spotPageHtml(spot, null, { lastmod: '2026-10-25' }))[0];
    assert.equal(page['@type'], 'WebPage');
    assert.equal(page.datePublished, '2026-08-01');
    assert.equal(page.dateModified, '2026-10-25');
  });

  test('the /spots description fits, naming as many spots as it can, whole', () => {
    const live = ['Fava Kitchen', 'Fresh bite pizza', 'Happy Valley Polish Water Ice', 'Pasti Bella', 'Penn kebab',
      'Penn Steaks', 'Rebelz', 'Sharkies', 'Sher Halal Gyro and Grill', 'Sher Halal Gyro and Grill', 'Tasty K',
      'Webster’s Bookstore Cafe', 'Yallah Taco', 'Yallah Taco 2', 'Yallah Underground Chicken']
      .map((name, i) => fixtureSpot({ name, slug: `s${i}` }));
    for (const spots of [live, live.slice(0, 1), [], live.slice(2, 3)]) {
      const d = spotsIndexDescription(spots);
      assert.ok(within(d, DESCRIPTION_RANGE), `${spots.length} spots: "${d}" is ${d.length} characters`);
    }
    assert.match(spotsIndexDescription(live), /15 spots in State College, including Fava Kitchen/);
    assert.equal(descriptionOf(spotsIndexHtml(live)), spotsIndexDescription(live));
  });
});

/* ================= the evergreen pages ================= */

describe('content pages', () => {
  test('how-it-works is a complete, self-describing document', () => {
    const html = howItWorksHtml();
    assert.match(html, /<title>How WeRewards works \| Earn points at Penn State spots<\/title>/);
    assert.ok(html.includes('<link rel="canonical" href="https://we-rewards.com/how-it-works" />'));
    const types = jsonLdBlocks(html).map((b) => b['@type']);
    assert.ok(types.includes('HowTo'));
    assert.ok(types.includes('Organization'));
    // The pages that exist only to be found must link to the pages that convert.
    assert.ok(html.includes('href="/spots"') && html.includes('href="/join"'));
  });

  test('every FAQ answer in the markup is answered on the visible page', () => {
    // Google requires the structured data to match what a visitor can read, and
    // building both from one array is the only way to guarantee that stays true.
    const html = faqHtml();
    const faq = jsonLdBlocks(html).find((b) => b['@type'] === 'FAQPage');
    assert.equal(faq.mainEntity.length, _FAQ.length);
    for (const entry of faq.mainEntity) {
      assert.equal(entry['@type'], 'Question');
      assert.ok(entry.acceptedAnswer.text.length > 40, 'a one-line answer is not worth marking up');
      // The visible copy is HTML-escaped, so compare on a distinctive slice.
      const probe = entry.acceptedAnswer.text.slice(0, 30);
      assert.ok(html.includes(probe), `the answer to "${entry.name}" is marked up but not shown`);
    }
  });

  test('the FAQ answers the brand question in the words people type', () => {
    const html = faqHtml();
    assert.ok(html.includes('We Rewards'), 'the two-word spelling must appear in readable copy');
    assert.ok(/Penn State/.test(html) && /State College/.test(html));
  });

  test('every evergreen page has a 30-60 title, a 110-160 description and its dates', () => {
    for (const [path, html] of [
      ['/how-it-works', howItWorksHtml()], ['/faq', faqHtml()], ['/about', aboutHtml()], ['/support', supportHtml()],
    ]) {
      assert.ok(within(titleOf(html), TITLE_RANGE), `${path} title "${titleOf(html)}" is ${titleOf(html).length}`);
      assert.ok(within(descriptionOf(html), DESCRIPTION_RANGE), `${path} description is ${descriptionOf(html).length}`);
      const page = jsonLdBlocks(html).find((b) => b['@type'] === 'WebPage');
      assert.ok(page, `${path} has no WebPage node`);
      assert.equal(page.dateModified, PAGE_DATES[path].modified, `${path} dateModified must match the sitemap`);
    }
  });

  test('the About page says who runs it, since when, where, and how to write to them', () => {
    const html = aboutHtml();
    const lede = html.match(/<p class="lede">([^<]*)<\/p>/)[1];
    assert.ok(lede.startsWith('WeRewards (often typed as We Rewards) is a free rewards program'), 'open with the definition');
    assert.ok(lede.includes('State College') && lede.includes('since July 2026'));
    assert.ok(html.includes('not affiliated with'), 'the Terms say it is independent of Penn State; so does this page');
    assert.ok(html.includes('href="mailto:contactwerewards@gmail.com"') && html.includes('href="/support"'));
    // The Terms name the operator as an individual, so no legal-entity claim.
    assert.ok(!/\bLLC\b/.test(html));
    assert.ok(!html.includes('—'), 'COPY RULE: no em dashes in visitor copy');
  });

  test('the Support page opens by saying what it is, with no hyphen in what a visitor reads', () => {
    const html = supportHtml();
    assert.match(html, /<p class="sup-lede">WeRewards Support is how you reach the people who run WeRewards\./);
    // support-page.js's stricter COPY RULE: no hyphens at all in visible text.
    const visible = html.replace(/<style>[\s\S]*?<\/style>/, '').replace(/<script[\s\S]*?<\/script>/g, '')
      .replace(/<[^>]+>/g, ' ');
    assert.ok(!/[-–—]/.test(visible), 'a hyphen or dash reached the visible support copy');
  });
});

/* ================= the hand-authored shells ================= */

describe('the static app shells', () => {
  // These four files are edited by hand, so the assertions are about the tags
  // being present and consistent rather than about how they were produced.
  const read = async (p) => (await import('node:fs')).readFileSync(new URL(`../public/${p}`, import.meta.url), 'utf8');

  test('the landing page is indexable, canonical, and shareable', async () => {
    const html = await read('student/index.html');
    assert.ok(html.includes('<link rel="canonical" href="https://we-rewards.com/" />'));
    assert.ok(html.includes('property="og:image" content="https://we-rewards.com/icons/og-image.png"'));
    // The rule is not "no robots meta", it is "never noindex". The tag that IS
    // here opts into a large image preview and an uncapped snippet.
    assert.ok(!/noindex/.test(html), 'the landing page must never be noindex');
    assert.match(html, /name="robots" content="index, follow, max-image-preview:large, max-snippet:-1"/);
    // One top-level block per node: simpler parsers do not read a @graph.
    const blocks = jsonLdBlocks(html);
    assert.ok(blocks.every((b) => !b['@graph']));
    const org = blocks.find((n) => n['@type'] === 'Organization');
    assert.ok(org.alternateName.includes('We Rewards'));
    assert.deepEqual(org.sameAs, [], 'the sameAs slot ships empty and is filled at serve time');
    assert.equal(html.split(SAMEAS_SLOT).length, 2, 'exactly one sameAs slot, spelled exactly');
    const page = blocks.find((n) => n['@type'] === 'WebPage');
    assert.equal(page.datePublished, PAGE_DATES['/'].published, 'must match PAGE_DATES, which feeds the sitemap');
    assert.equal(page.dateModified, PAGE_DATES['/'].modified, 'must match PAGE_DATES, which feeds the sitemap');
  });

  test('the landing page opens by saying what WeRewards is, and links About and Contact', async () => {
    const html = await read('student/index.html');
    const sub = html.match(/<p class="hero-sub">\s*([\s\S]*?)\s*<\/p>/)[1].replace(/\s+/g, ' ');
    assert.ok(sub.startsWith('WeRewards is a free student rewards program'), `hero opens with: ${sub.slice(0, 60)}`);
    const footer = html.slice(html.indexOf('<footer class="footer">'));
    assert.ok(footer.includes('<a href="/about">About</a>') && footer.includes('<a href="/support">Contact</a>'));
  });

  test('stampSameAs fills the landing slot with configured profiles, escaped', () => {
    const shell = `<script type="application/ld+json">{"@type": "Organization", ${SAMEAS_SLOT}}</script>`;
    assert.equal(stampSameAs(shell, []), shell, 'nothing configured: the slot stays a valid empty list');
    const out = stampSameAs(shell, ['https://www.instagram.com/x', 'https://e.com/</script>']);
    assert.ok(!out.includes('</script>"'), 'a profile URL must not be able to close the block');
    const json = JSON.parse(out.match(/>([^<]*)<\/script>$/)[1]);
    assert.deepEqual(json.sameAs, ['https://www.instagram.com/x', 'https://e.com/</script>']);
  });

  test('the vendor pitch page links About and Contact', async () => {
    const html = await read('join/index.html');
    assert.ok(html.includes('<a href="/about">About</a>') && html.includes('<a href="/support">Contact</a>'));
  });

  test('the staff apps are all marked noindex in the markup too', async () => {
    for (const p of ['vendor/index.html', 'admin/index.html', 'scan/index.html']) {
      const html = await read(p);
      assert.match(html, /<meta name="robots" content="noindex, nofollow" \/>/, `${p} must be noindex`);
    }
  });

  test('the vendor pitch page is indexable and canonical', async () => {
    const html = await read('join/index.html');
    assert.ok(html.includes('<link rel="canonical" href="https://we-rewards.com/join" />'));
    assert.ok(!/noindex/.test(html), 'the vendor pitch page must never be noindex');
    assert.match(html, /name="robots" content="index, follow, max-image-preview:large, max-snippet:-1"/);
    assert.doesNotThrow(() => jsonLdBlocks(html), 'the ld+json block must parse');
  });

  test('the share card exists at the size the tags promise', async () => {
    const fs = await import('node:fs');
    const file = new URL('../public/student/icons/og-image.png', import.meta.url);
    assert.ok(fs.existsSync(file), 'og-image.png is referenced by every page and must exist');
    // PNG header: width and height are big-endian uint32 at bytes 16 and 20.
    const buf = fs.readFileSync(file);
    assert.equal(buf.readUInt32BE(16), 1200);
    assert.equal(buf.readUInt32BE(20), 630);
  });
});
