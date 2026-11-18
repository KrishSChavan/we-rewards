// Announce the live site's URLs to IndexNow after a production deploy.
//
//   npm run indexnow                 # POST every URL in the live sitemap
//   npm run indexnow -- --dry-run    # print what would be sent, send nothing
//
// IndexNow is how Bing (and Yandex, Seznam, Naver) hear about a changed page
// without waiting to recrawl it. Google does not take part; it reads the
// sitemap's <lastmod>, which src/lib/seo.js now fills with real dates.
//
// TWO PLACES NEED THE SAME KEY. The protocol proves the site owns the URLs by
// fetching https://we-rewards.com/<key>.txt and expecting the key as the body,
// and server.js only answers that path while INDEXNOW_KEY is set ON THE DYNO.
// So: set it on production (Heroku config var), deploy, then put the same value
// in your .env and run this. The key is public by design, not a secret. Make
// one with:  node -e "console.log(crypto.randomUUID())"
//
// This script checks the key file is live BEFORE posting, and stops with a
// plain message if it is not, rather than sending a request IndexNow rejects.
//
// Nothing runs this automatically. It talks to an outside service, so it runs
// when a person decides to run it.

import 'dotenv/config';
import { CANONICAL_ORIGIN, indexNowKey } from '../src/lib/seo.js';

const ENDPOINT = 'https://api.indexnow.org/indexnow';
const dryRun = process.argv.includes('--dry-run');

const key = indexNowKey();
if (!key) {
  console.error('INDEXNOW_KEY is not set, or is not 8 to 128 letters, digits and dashes.');
  console.error('Make one with: node -e "console.log(crypto.randomUUID())"');
  process.exit(1);
}

const keyLocation = `${CANONICAL_ORIGIN}/${key}.txt`;
const keyRes = await fetch(keyLocation);
const served = keyRes.ok ? (await keyRes.text()).trim() : '';
if (served !== key) {
  console.error(`${keyLocation} answered ${keyRes.status}${keyRes.ok ? ' with a different body' : ''}.`);
  console.error('Set the same INDEXNOW_KEY on the production dyno and deploy, then run this again.');
  process.exit(1);
}

const sitemapUrl = `${CANONICAL_ORIGIN}/sitemap.xml`;
const sm = await fetch(sitemapUrl);
if (!sm.ok) {
  console.error(`${sitemapUrl} answered ${sm.status}; nothing sent.`);
  process.exit(1);
}
const unescapeXml = (s) => s
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&amp;/g, '&');
const urlList = [...(await sm.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => unescapeXml(m[1]));
if (!urlList.length) {
  console.error(`${sitemapUrl} listed no URLs; nothing sent.`);
  process.exit(1);
}

const payload = { host: new URL(CANONICAL_ORIGIN).host, key, keyLocation, urlList };
if (dryRun) {
  console.log(JSON.stringify(payload, null, 2));
  console.log(`\nDry run: ${urlList.length} URLs, nothing sent.`);
  process.exit(0);
}

const res = await fetch(ENDPOINT, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json; charset=utf-8' },
  body: JSON.stringify(payload),
});
// 200 = accepted, 202 = accepted while the key is still being verified.
// Anything else (400 bad request, 403 key not valid, 422 URLs not on this
// host, 429 too many requests) is a failure worth reading.
if (res.status === 200 || res.status === 202) {
  console.log(`IndexNow accepted ${urlList.length} URLs (HTTP ${res.status}).`);
} else {
  console.error(`IndexNow answered HTTP ${res.status}: ${(await res.text()).slice(0, 500)}`);
  process.exit(1);
}
