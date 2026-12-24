// Native iPhone push (src/lib/apns.js). The sender is run against a real local
// HTTP/2 server rather than a mock, because the parts worth testing are the
// parts HTTP/2 owns: the pseudo headers, one reused connection, and what a
// dropped connection or a refused one turns into.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import http2 from 'node:http2';
import { generateKeyPairSync, verify } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import {
  apnsEnabled, apnsEndpoint, isApnsEndpoint, toApnsMessage, isDeadToken, createApnsClient, sendApns,
} from '../src/lib/apns.js';
import { serviceOf } from '../src/lib/notification-log.js';

const TOKEN = 'AB12'.repeat(16);
const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });

const closers = [];
after(() => closers.forEach((c) => c()));

/** A stand-in for api.push.apple.com. `answer(req)` returns {status, body}. */
async function fakeApple(answer) {
  const seen = [];
  let connections = 0;
  const server = http2.createServer();
  server.on('session', () => { connections += 1; });
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', (c) => { body += c; });
    stream.on('end', () => {
      seen.push({ headers, body: JSON.parse(body) });
      const a = answer(headers);
      if (a === 'drop') { stream.session.destroy(); return; }
      stream.respond({ ':status': a.status });
      stream.end(a.body ? JSON.stringify(a.body) : '');
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const url = `http://127.0.0.1:${server.address().port}`;
  let clock = 1_800_000_000_000;
  const client = createApnsClient({
    key: privateKey, keyId: 'KEY1234567', teamId: 'TEAM123456', topic: 'com.werewards.app',
    connect: () => http2.connect(url), now: () => clock,
  });
  closers.push(() => { client.close(); server.close(); });
  return { client, seen, connections: () => connections, tick: (ms) => { clock += ms; } };
}

test('unconfigured, it is off and refuses without touching the network', async () => {
  assert.equal(apnsEnabled, false, 'the test env must not carry a real APNs key');
  await assert.rejects(sendApns(apnsEndpoint(TOKEN), { title: 'x' }), /not configured/);
});

test('a token becomes one stable endpoint, and anything else becomes null', () => {
  const ep = apnsEndpoint(TOKEN);
  assert.equal(ep, `https://api.push.apple.com/3/device/${TOKEN.toLowerCase()}`);
  assert.equal(apnsEndpoint(TOKEN.toLowerCase()), ep, 'case must not make a second row for one phone');
  assert.match(apnsEndpoint(TOKEN, { sandbox: true }), /^https:\/\/api\.sandbox\.push\.apple\.com\//);
  for (const bad of [null, undefined, '', 'abc', 'zz'.repeat(32), `${TOKEN}/../x`, {}, 'a'.repeat(201)]) {
    assert.equal(apnsEndpoint(bad), null, String(bad));
  }
  assert.equal(serviceOf(ep), 'apple');
});

test('only our own APNs URLs are APNs: Safari web push stays web push', () => {
  assert.equal(isApnsEndpoint(apnsEndpoint(TOKEN)), true);
  assert.equal(isApnsEndpoint('https://web.push.apple.com/QGx'), false);
  assert.equal(isApnsEndpoint(`https://api.push.apple.com.evil.test/3/device/${'a'.repeat(64)}`), false);
  assert.equal(isApnsEndpoint(undefined), false);
});

test('the shared payload maps to what iOS shows, with the deep link beside it', () => {
  const { headers, body } = toApnsMessage({ title: 'Free taco', body: 'Tonight', url: '/?deal=1', tag: 'wr-deals', count: 2 });
  assert.deepEqual(JSON.parse(body), {
    aps: { alert: { title: 'Free taco', body: 'Tonight' }, sound: 'default' }, url: '/?deal=1',
  });
  assert.equal(headers['apns-collapse-id'], 'wr-deals');
  assert.equal('apns-collapse-id' in toApnsMessage({ tag: 'x'.repeat(65) }).headers, false);
});

test('a send is signed the way Apple checks, and connection and JWT are reused', async () => {
  const apple = await fakeApple(() => ({ status: 200 }));
  const ep = apnsEndpoint(TOKEN);
  assert.deepEqual(await apple.client.send(ep, { title: 'a' }), { status: 200, reason: null });
  await Promise.all([apple.client.send(ep, { title: 'b' }), apple.client.send(ep, { title: 'c' })]);

  const { headers } = apple.seen[0];
  assert.equal(headers[':method'], 'POST');
  assert.equal(headers[':path'], `/3/device/${TOKEN.toLowerCase()}`);
  assert.equal(headers['apns-topic'], 'com.werewards.app');
  assert.equal(headers['apns-push-type'], 'alert');
  const [h, p, s] = headers.authorization.replace('bearer ', '').split('.');
  assert.deepEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'ES256', kid: 'KEY1234567' });
  assert.deepEqual(JSON.parse(Buffer.from(p, 'base64url')), { iss: 'TEAM123456', iat: 1_800_000_000 });
  assert.ok(verify('sha256', Buffer.from(`${h}.${p}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url')));

  assert.equal(apple.connections(), 1);
  assert.equal(new Set(apple.seen.map((x) => x.headers.authorization)).size, 1);
  apple.tick(51 * 60 * 1000);
  await apple.client.send(ep, {});
  assert.notEqual(apple.seen.at(-1).headers.authorization, headers.authorization, 'an hour-old JWT must be replaced');
});

test('refusals come back as a status and reason, and a dropped connection recovers', async () => {
  const answers = [{ status: 410, body: { reason: 'Unregistered' } }, 'drop', { status: 200 }];
  const apple = await fakeApple(() => answers.shift());
  const ep = apnsEndpoint(TOKEN);
  assert.deepEqual(await apple.client.send(ep, {}), { status: 410, reason: 'Unregistered' });
  await assert.rejects(apple.client.send(ep, {}));
  assert.equal((await apple.client.send(ep, {})).status, 200);
});

test('nothing listening is a rejection, not a crash', async () => {
  const client = createApnsClient({
    key: privateKey, keyId: 'k', teamId: 't', topic: 'x', connect: () => http2.connect('http://127.0.0.1:1'),
  });
  await assert.rejects(client.send(apnsEndpoint(TOKEN), {}));
});

test('only a dead DEVICE is pruned, never one refused over our own config', () => {
  assert.equal(isDeadToken(410, 'Unregistered'), true);
  assert.equal(isDeadToken(400, 'BadDeviceToken'), true);
  for (const [status, reason] of [
    [403, 'InvalidProviderToken'], [403, 'ExpiredProviderToken'], [400, 'DeviceTokenNotForTopic'],
    [400, 'BadTopic'], [429, 'TooManyRequests'], [500, 'InternalServerError'], [503, null],
  ]) assert.equal(isDeadToken(status, reason), false, reason);
});

/* The real wiring (env -> client -> push.js -> prune) needs import-time state, so
   it runs in a child, like test/push.test.js. The child patches http2.connect. */
test('push.js routes an iPhone to APNs and prunes only the dead one', () => {
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const src = `
    import http2 from 'node:http2';
    const deletes = [];
    globalThis.fetch = async (u, i = {}) => {
      if (i.method === 'DELETE') deletes.push(decodeURIComponent(String(u)));
      return new Response('[]', { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    console.warn = () => {};
    const server = http2.createServer();
    server.on('stream', (st, h) => {
      const dead = h[':path'].endsWith('d');
      const ours = h[':path'].endsWith('e');
      st.respond({ ':status': dead ? 410 : ours ? 403 : 200 });
      st.end(dead ? '{"reason":"Unregistered"}' : ours ? '{"reason":"InvalidProviderToken"}' : '');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const real = http2.connect;
    http2.connect = () => real('http://127.0.0.1:' + server.address().port);
    const push = await import(${JSON.stringify(pathToFileURL(path.resolve('src/lib/push.js')).href)});
    const ep = (c) => ({ id: c, endpoint: 'https://api.push.apple.com/3/device/' + c.repeat(64), p256dh: 'apns', auth: 'apns', device_label: 'iPhone app' });
    const out = await push.sendToSubscriptionsDetailed(
      [ep('a'), ep('d'), ep('e'), { id: 'web', endpoint: 'https://fcm.googleapis.com/x', p256dh: 'p', auth: 'a' }], { title: 'Hi' });
    process.stdout.write(JSON.stringify({ enabled: push.pushEnabled, vapid: push.getVapidPublicKey(), out, deletes }));
    process.exit(0);
  `;
  const env = {
    ...process.env, VAPID_PUBLIC_KEY: '', VAPID_PRIVATE_KEY: '',
    APNS_KEY_ID: 'KEY1234567', APNS_KEY_P8: pem.replace(/\n/g, '\\n'),   // the escaped form a config var holds
  };
  const r = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', src], { env, encoding: 'utf8' }));
  assert.equal(r.enabled, true, 'APNs alone must switch the workers on');
  assert.equal(r.vapid, null, 'but a browser must not be handed an empty key');
  assert.deepEqual(r.out.devices.map((d) => [d.subId, d.ok, d.status, d.pruned, d.error]), [
    ['a', true, 200, false, null],
    ['d', false, 410, true, 'Unregistered'],
    ['e', false, 403, false, 'InvalidProviderToken'],
    ['web', false, null, false, 'web push is not configured'],
  ]);
  assert.equal(r.out.accepted, 1);
  assert.equal(r.deletes.length, 1);
  assert.match(r.deletes[0], /d{64}/);
});

test('a mistyped key turns iPhone push off instead of taking the site down', () => {
  const src = `const m = await import(${JSON.stringify(pathToFileURL(path.resolve('src/lib/apns.js')).href)});
    process.stdout.write(String(m.apnsEnabled));`;
  const out = execFileSync(process.execPath, ['--input-type=module', '-e', src], {
    env: { ...process.env, APNS_KEY_ID: 'K', APNS_KEY_P8: 'not a key' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'],
  });
  assert.equal(out, 'false');
});

test('POST /push/subscribe-ios stores the phone as a student, and refuses junk before the database', async () => {
  const { default: router } = await import('../src/routes/student.js');
  const layer = router.stack.find((l) => l.route?.path === '/push/subscribe-ios');
  assert.equal(layer.route.stack.length, 2, 'the consent gate must sit in front of it');
  const handler = layer.route.stack[1].handle;
  const real = globalThis.fetch;
  const writes = [];
  globalThis.fetch = async (u, i = {}) => {
    writes.push([new URL(String(u?.url ?? u)).pathname, JSON.parse(i.body)]);
    return new Response(null, { status: 201 });
  };
  const call = async (body) => {
    const out = { status: 200 };
    const res = { status(s) { out.status = s; return this; }, json(b) { out.body = b; } };
    await handler({ body, user: { id: 'student-1' }, get: () => 'iPhone' }, res, (e) => { throw e; });
    return out;
  };
  try {
    assert.equal((await call({ token: 'nope' })).status, 400);
    assert.equal((await call(undefined)).status, 400);
    assert.equal(writes.length, 0);
    const ok = await call({ token: TOKEN });
    assert.deepEqual(ok, { status: 200, body: { ok: true, endpoint: apnsEndpoint(TOKEN) } });
  } finally {
    globalThis.fetch = real;
  }
  assert.deepEqual(writes[0], ['/rest/v1/push_subscriptions', {
    endpoint: apnsEndpoint(TOKEN), p256dh: 'apns', auth: 'apns', user_id: 'student-1', role: 'student', device_label: 'iPhone app',
  }]);
  assert.equal(writes[1][0], '/rest/v1/student_notify_state');
  assert.equal(writes[1][1].push_opt_in, true);
});
