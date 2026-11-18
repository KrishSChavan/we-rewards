/**
 * The PUBLIC, server-rendered partner pages: `/spots` and `/spots/<slug>`.
 *
 * WHY THESE EXIST. Until now every word on this site a search engine could read
 * lived on two pages: the landing hero at `/` and the vendor pitch at `/join`.
 * Everything else sits behind a Google sign-in, which a crawler cannot pass.
 * That is a hard ceiling on what the site can ever rank for: with no page that
 * names a single local business, it cannot answer "does <the coffee place on
 * Pugh> have a rewards card", which is the question a student actually types.
 * These pages give every partner a real URL carrying its real name, its address
 * and what its points buy.
 *
 * WHY RENDERED HERE AND NOT IN THE PWA. Googlebot runs JavaScript but will not
 * sign in, so anything the student app draws after `/api/me/balances` is
 * invisible to it forever. These are plain documents built on the server from
 * the SAME cached catalogue the app reads, so they need no session and add no
 * second source of truth.
 *
 * WHAT IS PUBLISHED. Business name, address, cuisine tags, and the reward menu.
 * Every one of those is already shown to any student who opens the app, and a
 * partner signs up precisely in order to be found. No contact details, no owner
 * name, no per-vendor numbers.
 *
 * AND DELIBERATELY NOT THE VENDOR'S LOGO. legal/vendor-standard-agreement.html
 * grants a licence to display it "solely for identifying the Vendor within the
 * WeRewards app", and the founding agreement says "within the WeRewards app and
 * platform". A page built to be indexed by Google and unfurled in a group chat
 * is not obviously inside either grant, and a logo is the one field here that is
 * somebody else's intellectual property rather than a fact about their business.
 * Names, addresses and reward menus are not made confidential by either
 * agreement, so those ship. Putting logos back is a licence question first and a
 * code change second: widen the grant at the next agreement revision, or add an
 * opt-in column, and only then restore the <img> and the ImageObject.
 *
 * `contact_name` and `phone` are likewise never rendered. They are not even in
 * the catalogue's select list (migration-049 marks both operator-facing only),
 * which is the structural guard rather than this comment.
 *
 * COPY RULE: no em dashes in anything a visitor reads. Comments are exempt.
 */

import { loadVendorCatalogue, createCache } from './cache.js';
import { CUISINES } from './cuisines.js';
import { isUuid } from './ids.js';
import { supabaseAdmin } from './supabase.js';
import { CANONICAL_ORIGIN, absoluteUrl, PAGE_DATES, latestDay } from './seo.js';
import {
  layout, escapeHtml, organizationJsonLd, breadcrumbJsonLd, LOCALITY, REGION, COUNTRY,
} from './page-shell.js';

/** cuisine slug -> the label the pickers show. An unknown tag renders as-is. */
const CUISINE_LABEL = new Map(CUISINES.map((c) => [c.value, c.label]));
export function cuisineLabel(value) {
  return CUISINE_LABEL.get(value) || String(value ?? '').replace(/-/g, ' ');
}

/**
 * Cuisines whose label keeps its capital inside a sentence: the ones named
 * after a place, and BBQ. Everything else reads lower case ("a coffee spot").
 */
const PROPER_CUISINES = new Set([
  'chinese', 'japanese', 'korean', 'thai', 'indian', 'mexican', 'mediterranean', 'italian', 'bbq',
]);

/** "a" or "an" for the word that follows. By first letter, which is right for every cuisine label. */
export function aOrAn(word) {
  return /^[aeiou]/i.test(String(word ?? '').trim()) ? 'an' : 'a';
}

/**
 * The length windows the audit holds every page to, as rendered characters.
 * Under 30 a title says nothing and over 60 it is cut off in results; under 110
 * a description leaves room for the engine to substitute its own, and over 160
 * it is truncated mid-sentence.
 */
export const TITLE_RANGE = [30, 60];
export const DESCRIPTION_RANGE = [110, 160];

/**
 * The first candidate whose length is inside [min, max].
 *
 * Candidates go from most to least informative, so this keeps as much as fits.
 * When none fits it NEVER cuts text: it takes the longest candidate under the
 * cap, and if every one is over (a business name that is itself too long) the
 * shortest one, whole. A title truncated mid-name misnames a real business.
 */
export function firstThatFits(candidates, [min, max]) {
  const fit = candidates.find((c) => c.length >= min && c.length <= max);
  if (fit) return fit;
  const under = candidates.filter((c) => c.length <= max).sort((a, b) => b.length - a.length);
  if (under.length) return under[0];
  return [...candidates].sort((a, b) => a.length - b.length)[0];
}

/**
 * Strip a trailing town/state/zip from a vendor-typed address.
 *
 * The form asks for a street address and the student card shows one, but people
 * type what they like, so a fair share arrive as "129 S Pugh St, State College,
 * PA 16801". Left alone that duplicates the locality this module is about to
 * add, and a PostalAddress whose streetAddress repeats the city reads as a
 * different place to a parser. Anything that does not match is returned
 * untouched, which is the safe direction to fail.
 */
export function streetOnly(address) {
  const text = String(address ?? '').trim();
  if (!text) return '';
  const trimmed = text
    .replace(/,?\s*state\s+college\s*,?\s*(pa|pennsylvania)?\s*,?\s*\d{0,5}(-\d{4})?\s*$/i, '')
    .replace(/,\s*$/, '')
    .trim();
  return trimmed || text;
}

/**
 * Cuisine tags as a phrase a sentence can contain: "coffee spot",
 * "sandwiches and coffee spot", "pizza, wings and subs spot".
 *
 * Worth the few lines. The description these feed is the snippet under a search
 * result, and "a sandwiches, coffee in State College" is the kind of sentence
 * that reads as machine-generated to a person deciding which result to click.
 */
export function cuisinePhrase(cuisines, { properNouns = false } = {}) {
  const labels = cuisines.map((c) => (
    properNouns && PROPER_CUISINES.has(c) ? cuisineLabel(c) : cuisineLabel(c).toLowerCase()
  ));
  if (!labels.length) return 'local spot';
  if (labels.length === 1) return `${labels[0]} spot`;
  return `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]} spot`;
}

/** "250 points" / "8 visits" / "Free", the way the app prices a reward. */
export function rewardCost(reward) {
  if (reward.cost_in_visits > 0) {
    return `${reward.cost_in_visits} ${reward.cost_in_visits === 1 ? 'visit' : 'visits'}`;
  }
  // 0 points is a free item (migration-067). A free item never has a visit
  // price, so it always reaches this line.
  if (reward.cost_in_points === 0) return 'Free';
  const pts = reward.cost_in_points ?? 0;
  return `${pts} ${pts === 1 ? 'point' : 'points'}`;
}

/**
 * Active spots in the shape these pages render.
 *
 * Alphabetical rather than the catalogue's newest-first: a directory is read by
 * eye, and "which of these do I know" is answered faster by name than by signup
 * date. A vendor with no slug is skipped rather than linked, because a page that
 * 404s from its own index is a worse failure than a spot missing for one cache
 * turn (the column is `not null unique`, so this should never fire).
 */
export async function publicSpots() {
  const vendors = await loadVendorCatalogue();
  const spots = vendors
    .filter((v) => v && v.slug && v.name)
    .map((v) => ({
      id: v.id,
      name: v.name,
      slug: v.slug,
      createdAt: v.created_at ?? null,
      // migration-043: which branch of a multi-location business this row is.
      locationLabel: (v.location_label ?? '').trim() || null,
      address: streetOnly(v.address),
      latitude: v.latitude,
      longitude: v.longitude,
      hasLogo: Boolean(v.has_logo),
      cuisine: Array.isArray(v.cuisine) ? v.cuisine : [],
      priceLevel: v.price_level ?? null,
      punchEnabled: Boolean(v.punch_enabled),
      rewards: (Array.isArray(v.rewards) ? v.rewards : [])
        .filter((r) => r && r.active && r.title)
        .sort((a, b) => (a.cost_in_points ?? 0) - (b.cost_in_points ?? 0)),
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'en'));

  // Locations of one business share its name (migration-043), and two pages
  // under one title compete for the same search. Flag them here, where the
  // whole list is in hand, so the page can title itself by its location.
  const nameCount = new Map();
  for (const s of spots) {
    const key = s.name.trim().toLowerCase();
    nameCount.set(key, (nameCount.get(key) ?? 0) + 1);
  }
  for (const s of spots) s.sharesName = nameCount.get(s.name.trim().toLowerCase()) > 1;
  return spots;
}

/**
 * What tells this location apart from another spot with the same name: its
 * own label ("Downtown") if the vendor set one, else its street. Empty for a
 * spot whose name is unique, or for a location with neither (nothing to say).
 */
export function locationAngle(spot) {
  if (!spot.sharesName) return '';
  return spot.locationLabel || spot.address || '';
}

/**
 * When this spot's page last changed, per record: the vendor row's
 * page_updated_at (migration-070, kept by triggers on vendors, rewards and
 * vendor_reviews), or before 070 is applied, the newest of the vendor's and its
 * rewards' created_at and its reviews' updated_at. Either way it is a date the
 * DATABASE recorded, never the deploy time.
 *
 * Keyed by vendor id. Cached ten minutes: a crawler needs a date that moves
 * within the hour, not within the second, and this keeps a sitemap fetch from
 * costing more than one cheap read per cache turn.
 */
const spotDatesCache = createCache({ name: 'spot-dates', ttlMs: 10 * 60_000, staleMs: 60 * 60_000 });

// A missing column or relation: migration-070 (or 066) is not applied here yet.
const MISSING_SCHEMA = new Set(['42P01', 'PGRST205', '42703', 'PGRST204']);

export function loadSpotDates() {
  return spotDatesCache.get('all', async () => {
    const dates = new Map();
    const { data, error } = await supabaseAdmin
      .from('vendors')
      .select('id, created_at, page_updated_at')
      .eq('active', true);
    if (!error) {
      for (const v of data ?? []) dates.set(v.id, latestDay(v.created_at, v.page_updated_at));
      return dates;
    }
    if (!MISSING_SCHEMA.has(String(error.code ?? ''))) throw error;

    // Before migration-070: rebuild the same date from the columns that exist.
    // It misses edits to an existing row (a reward repriced in place leaves no
    // trace), which is exactly what 070 adds, so this is a floor, not a guess.
    const [vendors, rewards, reviews] = await Promise.all([
      supabaseAdmin.from('vendors').select('id, created_at').eq('active', true),
      supabaseAdmin.from('rewards').select('vendor_id, created_at'),
      supabaseAdmin.from('vendor_reviews').select('vendor_id, updated_at'),
    ]);
    if (vendors.error) throw vendors.error;
    if (rewards.error) throw rewards.error;
    for (const v of vendors.data ?? []) dates.set(v.id, latestDay(v.created_at));
    const bump = (id, when) => { if (dates.has(id)) dates.set(id, latestDay(dates.get(id), when)); };
    for (const r of rewards.data ?? []) bump(r.vendor_id, r.created_at);
    // Reviews are optional: a database without migration-066 has none to date.
    for (const r of (reviews.error ? [] : reviews.data ?? [])) bump(r.vendor_id, r.updated_at);
    return dates;
  });
}

/** loadSpotDates(), or an empty map if it fails. A missing date must never cost a page. */
export async function spotDatesOrEmpty() {
  try {
    return await loadSpotDates();
  } catch {
    return new Map();
  }
}

/**
 * The day this spot's page last changed: its record's date, but never earlier
 * than the day the spot page TEMPLATE last changed, because a rewritten page is
 * a modified page whatever the database says. Bump PAGE_DATES['/spots'] in
 * seo.js when the copy below changes.
 */
export function spotLastmod(spot, dates) {
  return latestDay(spot.createdAt, dates?.get(spot.id), PAGE_DATES['/spots'].modified);
}

/** One spot by slug, or null. Off the same cached catalogue as the index. */
export async function publicSpot(slug) {
  const spots = await publicSpots();
  return spots.find((s) => s.slug === slug) || null;
}

/**
 * One spot by id OR slug, or null, for the NFC tag landing (src/routes/tap.js).
 *
 * A tag is programmed once and then lives on a counter for years, so it may
 * carry whichever the person writing it had to hand: the vendor's uuid is what
 * the admin screens show, the slug is what a human can read off a tag that
 * will not scan. Same cached catalogue as everything else, so a tap costs no
 * query the student home screen is not already paying for.
 */
export async function publicSpotByRef(ref) {
  const spots = await publicSpots();
  const byId = isUuid(ref);
  return spots.find((s) => (byId ? s.id === ref : s.slug === ref)) || null;
}

/**
 * What /t/<ref> may carry, normalised, or null for anything a tag would never
 * hold. Strict on purpose: a uuid or one slug-shaped word is the whole
 * alphabet, so junk paths are refused before the catalogue is read and the
 * only thing that can travel on into a page is a string of this shape.
 * Lower-cased because slugs are stored that way and a phone keyboard
 * capitalises the first letter of anything typed by hand.
 */
export function normalizeTapRef(raw) {
  if (typeof raw !== 'string') return null;
  const ref = raw.trim().toLowerCase();
  if (!ref) return null;
  if (isUuid(ref) || /^[a-z0-9][a-z0-9-]{0,63}$/.test(ref)) return ref;
  return null;
}

/**
 * One spot as a LocalBusiness.
 *
 * `Restaurant` when the vendor has tagged a cuisine, `LocalBusiness` otherwise.
 * Every partner is an eatery by the product's own definition, but a Restaurant
 * node with no `servesCuisine` says less than a correctly typed generic one, and
 * a wrong specific type is the kind of thing that gets structured data ignored
 * wholesale.
 */
function spotJsonLd(spot) {
  const isRestaurant = spot.cuisine.length > 0;
  const node = {
    '@context': 'https://schema.org',
    '@type': isRestaurant ? 'Restaurant' : 'LocalBusiness',
    '@id': `${CANONICAL_ORIGIN}/spots/${spot.slug}#business`,
    name: spot.name,
    url: absoluteUrl(`/spots/${spot.slug}`),
  };
  if (spot.address) {
    node.address = {
      '@type': 'PostalAddress',
      streetAddress: spot.address,
      addressLocality: LOCALITY,
      addressRegion: REGION,
      addressCountry: COUNTRY,
    };
  }
  if (typeof spot.latitude === 'number' && typeof spot.longitude === 'number') {
    node.geo = { '@type': 'GeoCoordinates', latitude: spot.latitude, longitude: spot.longitude };
  }
  if (isRestaurant) node.servesCuisine = spot.cuisine.map(cuisineLabel);
  if (spot.priceLevel > 0) node.priceRange = '$'.repeat(Math.min(4, spot.priceLevel));
  // The reward menu is the one thing this page knows that no other listing of
  // this business does. Offers is the honest schema for it: each is something a
  // customer can obtain here, priced in points rather than dollars.
  if (spot.rewards.length) {
    node.makesOffer = spot.rewards.map((r) => ({
      '@type': 'Offer',
      name: r.title,
      description: rewardCost(r),
    }));
  }
  return node;
}

function spotCard(spot) {
  const tags = spot.cuisine.length
    ? `<ul class="tags">${spot.cuisine.map((c) => `<li>${escapeHtml(cuisineLabel(c))}</li>`).join('')}</ul>`
    : '';
  // "Rewards from Free" reads as a typo, so a free cheapest item gets its own line.
  const cheapest = spot.rewards.length ? rewardCost(spot.rewards[0]) : null;
  const reward = cheapest === 'Free'
    ? '<p>Has a free reward</p>'
    : cheapest
      ? `<p>Rewards from ${escapeHtml(cheapest)}</p>`
      : '';
  return `      <li class="card">
        <h3><a href="/spots/${escapeHtml(spot.slug)}">${escapeHtml(spot.name)}</a></h3>
        ${spot.address ? `<p>${escapeHtml(spot.address)}, ${LOCALITY}, ${REGION}</p>` : ''}
        ${reward}
        ${tags}
      </li>`;
}

/**
 * The /spots description: the sentence, the count, and as many spot names as
 * still fit under 160 characters. Names are whole or absent, never cut.
 */
export function spotsIndexDescription(spots) {
  const count = spots.length;
  if (!count) {
    return 'The local spots around Penn State where you can earn WeRewards points and redeem them for free food. Free for Penn State students.';
  }
  const base = `Every spot around Penn State where you earn WeRewards points and redeem them for free food. ${count} ${count === 1 ? 'spot' : 'spots'} in State College`;
  const list = (names) => (names.length > 1
    ? `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
    : names[0]);
  const candidates = [];
  for (let n = Math.min(spots.length, 6); n >= 1; n -= 1) {
    candidates.push(`${base}, including ${list(spots.slice(0, n).map((s) => s.name))}.`);
  }
  candidates.push(`${base}.`);
  return firstThatFits(candidates, DESCRIPTION_RANGE);
}

/** GET /spots. `lastmod` is the newest spot's date (see spotLastmod), for dateModified. */
export function spotsIndexHtml(spots, { lastmod = null } = {}) {
  const count = spots.length;
  const description = spotsIndexDescription(spots);

  const body = count
    ? `    <h1>Spots that reward you in State College</h1>
    <p class="lede">These are the local restaurants, cafes and food spots around Penn State where your We Rewards points add up. Earning is free.</p>
    <ul class="grid">
${spots.map(spotCard).join('\n')}
    </ul>
    <a class="cta" href="/">Start earning points</a>`
    : `    <h1>Spots that reward you in State College</h1>
    <p class="lede">The first partner spots are being set up right now. Check back shortly, or tell your favorite place about us.</p>
    <a class="cta" href="/join">Partner with us</a>`;

  return layout({
    path: '/spots',
    title: count
      ? `${count} local spots on WeRewards near Penn State`
      : 'Local spots on WeRewards near Penn State',
    heading: 'Spots that reward you in State College',
    description,
    dates: { published: PAGE_DATES['/spots'].published, modified: latestDay(PAGE_DATES['/spots'].modified, lastmod) },
    body,
    jsonLd: [
      organizationJsonLd(),
      breadcrumbJsonLd([{ name: 'Home', path: '/' }, { name: 'Spots', path: '/spots' }]),
      {
        '@context': 'https://schema.org',
        '@type': 'ItemList',
        name: 'WeRewards partner spots in State College, PA',
        numberOfItems: count,
        itemListElement: spots.map((s, i) => ({
          '@type': 'ListItem',
          position: i + 1,
          url: absoluteUrl(`/spots/${s.slug}`),
          name: s.name,
        })),
      },
    ],
  });
}

/**
 * Is this page worth being in the index at all?
 *
 * A page whose whole content is a name and a street is thin content, and a
 * directory that publishes dozens of them gets the WHOLE section discounted, not
 * just the empty pages. The bar is one active reward, because that is the thing
 * a searcher came for and the only field here no other listing of this business
 * carries.
 *
 * Deliberately NOT gated on `address`: it is optional at /join
 * (src/routes/apply.js writes `address: address || null` and the form labels it
 * optional), so gating on it would hide real, fully set up vendors.
 *
 * Below the bar the page is still SERVED and still linked, just `noindex,
 * follow`: the app deep link has to keep working, and `follow` means the crawler
 * still walks back out to /spots. A 404 would break a real URL for a real
 * business that simply has not finished setting up.
 */
export function isIndexable(spot) {
  return spot.rewards.length > 0;
}

/** GET /spots/:slug */
const starText = (rating) => '\u2605'.repeat(rating) + '\u2606'.repeat(5 - rating);

/**
 * The "What students say" section (migration-066), or '' when reviews are not
 * available. `info` is { avg, count, reviews } from server.js.
 *
 * TWO THINGS DELIBERATELY ABSENT. No AggregateRating or Review JSON-LD: Google
 * treats reviews a site hosts about the businesses it lists as "self-serving"
 * for LocalBusiness rich results, and these were paid for in points, which its
 * review-snippet guidelines also exclude. Marking them up would at best be
 * ignored and at worst read as spam on pages we want indexed. And no reviewer
 * beyond the "First L." the student chose to post under.
 *
 * THE DISCLOSURE IS NOT OPTIONAL. Every review here earned its writer points,
 * whatever the rating, and the FTC's endorsement guides expect a reader to be
 * told when a reviewer was compensated. It sits above the list, not in a footer.
 */
function reviewsSection(spot, info) {
  if (!info) return '';
  const name = escapeHtml(spot.name);
  if (!info.count) {
    return `    <h2>What students say about ${name}</h2>
    <p class="lede">No reviews yet. Students can rate ${name} in the app after a visit.</p>`;
  }
  const avg = info.avg == null ? '' : `${Number(info.avg).toFixed(1)} out of 5, `;
  const items = (info.reviews ?? [])
    .map((r) => `      <li><span class="stars" aria-label="${r.rating} out of 5 stars">${starText(r.rating)}</span><span class="who">${escapeHtml(r.authorName ?? 'WeRewards member')}${r.edited ? ', edited' : ''}</span>${r.body ? `<p>${escapeHtml(r.body)}</p>` : ''}</li>`)
    .join('\n');
  return `    <h2>What students say about ${name}</h2>
    <p class="lede">${avg}from ${info.count} student ${info.count === 1 ? 'review' : 'reviews'}.</p>
    <p class="fineprint">Students get WeRewards points for their first review of a spot, whatever rating they give.</p>
${items ? `    <ul class="reviews">\n${items}\n    </ul>` : ''}`;
}

/**
 * The spot's <title>, 30 to 60 characters as rendered.
 *
 * The long form is "<name> rewards in State College | WeRewards", and every
 * spot whose name leaves room keeps exactly that. A longer name drops the town,
 * then the word "rewards", then the brand suffix, in that order, so the
 * business name always leads and is never cut.
 *
 * A spot that shares its name with another location (migration-043) is titled
 * by its location instead: "Sher Halal Gyro and Grill, 137 Pugh St |
 * WeRewards". Two pages under one title split one search between them, and the
 * street is the honest difference between them.
 *
 * A name too long to fit even bare is returned whole and logged once, so it is
 * fixed at the source rather than silently cut here.
 */
const longTitleWarned = new Set();
export function spotTitle(spot) {
  const name = spot.name;
  const angle = locationAngle(spot);
  const candidates = angle
    ? [`${name}, ${angle} | WeRewards`, `${name}, ${angle}`]
    : [`${name} rewards in State College | WeRewards`, `${name} rewards | WeRewards`, `${name} | WeRewards`, name];
  const title = firstThatFits(candidates, TITLE_RANGE);
  if (title.length > TITLE_RANGE[1] && !longTitleWarned.has(spot.slug)) {
    longTitleWarned.add(spot.slug);
    console.warn(`[seo] /spots/${spot.slug} title is ${title.length} characters even with nothing left to drop: "${title}"`);
  }
  return title;
}

/**
 * The spot's meta description, 110 to 160 characters: what the page gives a
 * student (points here, free food, free to join), longest version that fits.
 */
export function spotDescription(spot) {
  const kind = cuisinePhrase(spot.cuisine);
  const angle = locationAngle(spot);
  const at = angle ? `${spot.name} (${angle})` : spot.name;
  return firstThatFits([
    `Earn points at ${at}, ${aOrAn(kind)} ${kind} in State College, PA, and redeem them for free food with WeRewards. Free for Penn State students.`,
    `Earn points at ${at} in State College, PA, and redeem them for free food with WeRewards. Free for Penn State students.`,
    `Earn points at ${at} in State College and redeem them for free food with WeRewards.`,
  ], DESCRIPTION_RANGE);
}

/**
 * The opening sentence: what this place IS, in the "X is a Y" shape a search
 * engine or a model can lift whole. Name, kind and street, then what a student
 * gets here.
 */
export function spotDefinition(spot) {
  const kind = cuisinePhrase(spot.cuisine, { properNouns: true });
  const street = spot.address ? ` at ${spot.address}` : '';
  return `${spot.name} is ${aOrAn(kind)} ${kind}${street} in State College, PA. Earn WeRewards points every time you buy here, then trade them for free food. Free for Penn State students.`;
}

/** GET /spots/:slug. `lastmod` is spotLastmod(spot, ...), for dateModified. */
export function spotPageHtml(spot, reviewInfo = null, { lastmod = null } = {}) {
  const where = spot.address ? `${spot.address}, ${LOCALITY}, ${REGION}` : `${LOCALITY}, ${REGION}`;
  const cuisines = spot.cuisine.map(cuisineLabel);

  const rewards = spot.rewards.length
    ? `    <h2>What your points get you here</h2>
    <ul class="rewards">
${spot.rewards
  .map(
    (r) => `      <li><span>${r.emoji ? `${escapeHtml(r.emoji)} ` : ''}${escapeHtml(r.title)}</span><span class="cost">${escapeHtml(rewardCost(r))}</span></li>`,
  )
  .join('\n')}
    </ul>`
    : `    <h2>Rewards</h2>
    <p class="lede">This spot is setting its rewards up now. Your points keep adding up in the meantime.</p>`;

  const body = `    <p class="crumbs"><a href="/">Home</a> / <a href="/spots">Spots</a></p>
    <h1>${escapeHtml(spot.name)}</h1>
    <p class="lede">${escapeHtml(spotDefinition(spot))}</p>
    <p><strong>Address:</strong> ${escapeHtml(where)}</p>
    ${cuisines.length ? `<ul class="tags">${cuisines.map((c) => `<li>${escapeHtml(c)}</li>`).join('')}</ul>` : ''}
${rewards}
${reviewsSection(spot, reviewInfo)}
    <h2>How it works at ${escapeHtml(spot.name)}</h2>
    <p>Sign in once and a personal QR code appears. Show it when you pay, ${escapeHtml(spot.name)} scans it, and your points land right away. Once you have enough, show the redeem code and say what you are claiming.</p>
    <a class="cta" href="/">Start earning at ${escapeHtml(spot.name)}</a>
    <p class="crumbs"><a href="/spots">See every spot on We Rewards</a></p>`;

  return layout({
    path: `/spots/${spot.slug}`,
    noindex: !isIndexable(spot),
    title: spotTitle(spot),
    heading: spot.name,
    description: spotDescription(spot),
    dates: { published: spot.createdAt, modified: lastmod ?? spotLastmod(spot, null) },
    body,
    jsonLd: [
      spotJsonLd(spot),
      breadcrumbJsonLd([
        { name: 'Home', path: '/' },
        { name: 'Spots', path: '/spots' },
        { name: spot.name, path: `/spots/${spot.slug}` },
      ]),
    ],
  });
}
