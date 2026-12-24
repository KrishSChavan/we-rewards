// Native push for the iOS app, straight to Apple (APNs) over HTTP/2.
//
// WHY THIS EXISTS BESIDE web-push. The App Store build is a WKWebView, and Apple
// gives a WKWebView no PushManager, so a student on the app could never receive
// a notification however many times they said yes. The app registers with iOS
// instead and hands us a DEVICE TOKEN, and only APNs can deliver to one. See
// docs/apns-plan.md.
//
// NO MIGRATION, on purpose. APNs addresses a device as
//   https://api.push.apple.com/3/device/<token>
// which is already an https endpoint, so a device is stored as exactly that in
// push_subscriptions.endpoint. The unique upsert key, the role filter, every
// `exists (push_subscriptions ...)` reachability test in the claim functions,
// and the delete-on-switch-off all keep working untouched. p256dh and auth are
// NOT NULL and mean nothing here, so they hold the word 'apns'.
//
// Optional exactly like VAPID: with no APNS_* variables apnsEnabled is false,
// nothing is sent, and the app is told not to ask for permission at all (a
// prompt for notifications nobody can send is a one-shot iOS prompt wasted).

import http2 from 'node:http2';
import { createPrivateKey, sign } from 'node:crypto';

const PRODUCTION = 'https://api.push.apple.com';
const SANDBOX = 'https://api.sandbox.push.apple.com';   // builds run from Xcode
const ENDPOINT_RE = /^(https:\/\/api\.(?:sandbox\.)?push\.apple\.com)\/3\/device\/([0-9a-f]{64,200})$/;

/** What p256dh and auth hold for a device that has neither. */
export const APNS_PLACEHOLDER = 'apns';

/**
 * The endpoint for a device token, or null when it is not one. iOS prints the
 * token in upper case and the endpoint is the upsert key, so it is folded to
 * lower case or one phone could hold two rows and buzz twice.
 */
export function apnsEndpoint(token, { sandbox = false } = {}) {
  const t = typeof token === 'string' ? token.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{64,200}$/.test(t)) return null;
  return `${sandbox ? SANDBOX : PRODUCTION}/3/device/${t}`;
}

export function isApnsEndpoint(endpoint) {
  return ENDPOINT_RE.test(String(endpoint ?? ''));
}

const byteLength = (s) => Buffer.byteLength(s, 'utf8');

/**
 * The composers build one payload for every transport ({title, body, url, tag}).
 * This is the only place that knows what Apple wants it to look like. `url`
 * rides beside `aps` so the app can open the right screen from a tap.
 */
export function toApnsMessage(payload = {}) {
  const headers = {
    'apns-push-type': 'alert',
    'apns-priority': '10',
  };
  // The same job `tag` does in sw.js: a newer notification with this id replaces
  // the older one instead of stacking. Apple rejects ids over 64 bytes.
  const tag = String(payload?.tag || 'wr-deals');
  if (byteLength(tag) <= 64) headers['apns-collapse-id'] = tag;
  return {
    headers,
    body: JSON.stringify({
      aps: {
        alert: { title: String(payload?.title || 'WeRewards'), body: String(payload?.body || '') },
        sound: 'default',
      },
      url: String(payload?.url || '/?deals=1'),
    }),
  };
}

/**
 * Is this device gone for good? 410 is Apple saying the app was deleted, and
 * BadDeviceToken is a token that can never work on this host. Nothing else
 * qualifies: a 403 is OUR key being wrong, and every other 400 is a payload or
 * topic mistake, so pruning on those would unsubscribe every working iPhone over
 * one bad config value.
 */
export function isDeadToken(status, reason) {
  return status === 410 || (status === 400 && reason === 'BadDeviceToken');
}

// Apple refuses a token older than an hour and one minted more often than every
// 20 minutes, so it is reused for most of an hour.
const JWT_TTL_MS = 50 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 10_000;
const IDLE_CLOSE_MS = 5 * 60 * 1000;

const b64url = (v) => Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)).toString('base64url');

/**
 * @param {{key: import('node:crypto').KeyObject, keyId: string, teamId: string,
 *          topic: string, connect?: Function, now?: () => number}} opts
 */
export function createApnsClient({ key, keyId, teamId, topic, connect = http2.connect, now = Date.now }) {
  let jwt = null;
  let jwtAt = 0;
  const sessions = new Map();    // origin -> live http2 session

  function bearer() {
    if (jwt && now() - jwtAt < JWT_TTL_MS) return jwt;
    const head = `${b64url({ alg: 'ES256', kid: keyId })}.${b64url({ iss: teamId, iat: Math.floor(now() / 1000) })}`;
    // ieee-p1363 is the raw r||s form JWTs use; node's default is DER, which
    // Apple answers with InvalidProviderToken.
    const sig = sign('sha256', Buffer.from(head), { key, dsaEncoding: 'ieee-p1363' }).toString('base64url');
    jwt = `${head}.${sig}`;
    jwtAt = now();
    return jwt;
  }

  // One connection per host, reused: Apple treats a connection per notification
  // as abuse. unref'd so an idle one never holds the process open at shutdown.
  function sessionFor(origin) {
    const live = sessions.get(origin);
    if (live && !live.closed && !live.destroyed) return live;
    const s = connect(origin);
    const drop = () => { if (sessions.get(origin) === s) sessions.delete(origin); };
    s.on('error', drop);      // each request reports its own failure
    s.on('goaway', drop);
    s.on('close', drop);
    s.setTimeout(IDLE_CLOSE_MS, () => { drop(); s.close(); });
    s.unref();
    s.wrInflight = 0;
    sessions.set(origin, s);
    return s;
  }

  function send(endpoint, payload) {
    const m = ENDPOINT_RE.exec(String(endpoint ?? ''));
    if (!m) return Promise.reject(new Error('not an APNs endpoint'));
    const { headers, body } = toApnsMessage(payload);
    return new Promise((resolve, reject) => {
      const session = sessionFor(m[1]);
      if (session.wrInflight++ === 0) session.ref();
      let status = null;
      let text = '';
      const req = session.request({
        ':method': 'POST',
        ':path': `/3/device/${m[2]}`,
        authorization: `bearer ${bearer()}`,
        'apns-topic': topic,
        ...headers,
      });
      req.setEncoding('utf8');
      req.setTimeout(REQUEST_TIMEOUT_MS, () => {
        // A connection that has gone quiet is dead: drop it, or every later send
        // waits out the same ten seconds on it.
        sessions.delete(m[1]);
        session.destroy();
        reject(new Error('APNs did not answer in time'));
      });
      req.on('response', (h) => { status = h[':status']; });
      req.on('data', (chunk) => { text += chunk; });
      req.on('error', reject);
      req.on('close', () => {
        if (--session.wrInflight === 0 && !session.destroyed) session.unref();
        if (status === null) { reject(new Error('APNs closed the connection')); return; }
        let reason = null;
        try { reason = JSON.parse(text)?.reason ?? null; } catch { /* 200s have no body */ }
        // Expired or rejected credentials: mint a fresh token for the next send.
        if (status === 403) jwt = null;
        resolve({ status, reason });
      });
      req.end(body);
    });
  }

  return {
    send,
    close() { for (const s of sessions.values()) s.close(); sessions.clear(); },
  };
}

function clientFromEnv(env = process.env) {
  const { APNS_KEY_ID: keyId, APNS_TEAM_ID, APPLE_TEAM_ID, APNS_KEY_P8: pem, APNS_TOPIC } = env;
  if (!keyId || !pem) return null;
  try {
    // Config vars often carry the PEM with its newlines typed as \n.
    const key = createPrivateKey(pem.replace(/\\n/g, '\n'));
    return createApnsClient({
      key,
      keyId,
      teamId: APNS_TEAM_ID || APPLE_TEAM_ID || 'UXXL68D688',   // same fallback as the AASA route in server.js
      topic: APNS_TOPIC || 'com.werewards.app',
    });
  } catch (err) {
    // Imported at boot by server.js: a mistyped key must cost iPhone pushes, not
    // the whole site. The message names no key material.
    console.warn(`[apns] APNS_KEY_P8 is not a usable key, iPhone push is OFF: ${err?.message ?? err}`);
    return null;
  }
}

const client = clientFromEnv();

export const apnsEnabled = Boolean(client);

/** Resolves {status, reason}; rejects on a network failure. */
export function sendApns(endpoint, payload) {
  if (!client) return Promise.reject(new Error('APNs is not configured'));
  return client.send(endpoint, payload);
}
