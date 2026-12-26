'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');

let worker;
test.before(async () => { worker = await import('../cloudflare/worker.js'); });
const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

// A stand-in phone.
const phone = crypto.createECDH('prime256v1');
phone.generateKeys();
const auth = crypto.randomBytes(16);
const ENDPOINT = 'https://web.push.apple.com/secret-address';
const TACOMA = { lat: 47.2529, lng: -122.4443 };
const signup = (extra) => ({
  subscription: { endpoint: ENDPOINT, keys: { p256dh: phone.getPublicKey('base64url'), auth: auth.toString('base64url') } },
  ...TACOMA, miles: 10, ...extra,
});

// What the phone does with a push message (RFC 8291), using Node's own crypto.
function decrypt(data) {
  const body = Buffer.from(data);
  const hkdf = (key, salt, info, length) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, length));
  const salt = body.subarray(0, 16);
  const serverKey = body.subarray(21, 21 + body[20]);
  const sealed = body.subarray(21 + body[20]);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone.getPublicKey(), serverKey]);
  const secret = hkdf(phone.computeSecret(serverKey), auth, info, 32);
  const decipher = crypto.createDecipheriv(
    'aes-128-gcm',
    hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16),
    hkdf(secret, salt, 'Content-Encoding: nonce\0', 12),
  );
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  return JSON.parse(plain.subarray(0, -1)); // drop the end marker
}

// Stands in for Acartia and the push service.
function network(state = { sightings: [], status: 201 }) {
  state.pushed = [];
  global.fetch = async (url, options = {}) => {
    if (options.method !== 'POST') return Response.json(state.sightings);
    if (state.status < 300) state.pushed.push({ url, headers: options.headers, note: decrypt(options.body) });
    return new Response(null, { status: state.status });
  };
  return state;
}

// Stands in for the Durable Object's storage.
function service() {
  const data = new Map();
  let alarm = null;
  const storage = {
    get: async (key) => structuredClone(data.get(key)),
    put: async (key, value) => { data.set(key, structuredClone(value)); },
    delete: async (key) => data.delete(key),
    list: async ({ prefix }) => new Map([...data].filter(([key]) => key.startsWith(prefix)).map(([k, v]) => [k, structuredClone(v)])),
    getAlarm: async () => alarm,
    setAlarm: async (time) => { alarm = time; },
  };
  const alerts = new worker.Alerts({ storage, blockConcurrencyWhile: (work) => work() });
  const call = (path, body, address = 'one') => alerts.fetch(new Request(`https://alerts.example/${path}`,
    body && { method: 'POST', headers: { 'CF-Connecting-IP': address }, body: JSON.stringify(body) }));
  return {
    alerts, call, data,
    phones: () => [...data.keys()].filter((key) => key.startsWith('phone:')),
    wake: async () => { alarm = null; await alerts.alarm(); return alarm; },
  };
}

const report = (id, minutesFromNow = 0, extra = {}) => ({
  entry_id: id, created: new Date(Date.now() + minutesFromNow * 60000 + 1000).toISOString().slice(0, 19).replace('T', ' '),
  latitude: '47.26', longitude: '-122.44', type: 'Orca', ...extra,
});
const SEATTLE = { latitude: '47.6062', longitude: '-122.3321' };

test('confirms at once when a phone turns alerts on, only the first time', async () => {
  const net = network();
  const s = service();
  assert.strictEqual((await s.call('subscribe', signup())).status, 200);
  assert.strictEqual((await s.call('subscribe', signup({ miles: 25 }))).status, 200);
  assert.strictEqual(net.pushed.length, 1);
  assert.strictEqual(net.pushed[0].note.title, 'Whale alerts are on');
  assert.strictEqual(s.phones().length, 1);
  assert.strictEqual(s.data.get(s.phones()[0]).miles, 25);
});

test('signs with the key it gave the phone', async () => {
  const net = network();
  const s = service();
  const { publicKey } = await (await s.call('key')).json();
  await s.call('subscribe', signup());
  const [, token, key] = net.pushed[0].headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
  assert.strictEqual(key, publicKey);
  const [head, claims, signature] = token.split('.');
  const point = Buffer.from(publicKey, 'base64url');
  const verifier = crypto.createPublicKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: verifier, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  assert.strictEqual(JSON.parse(Buffer.from(claims, 'base64url')).aud, 'https://web.push.apple.com');
});

test('sends each new report nearby once, then keeps checking', async () => {
  const net = network();
  const s = service();
  await s.call('subscribe', signup());
  net.sightings = [report('near'), report('before', -30), report('far', 0, SEATTLE)];
  assert.ok(await s.wake() > Date.now());
  await s.wake();
  assert.deepStrictEqual(net.pushed.slice(1).map((p) => [p.note.tag, p.note.title]), [['near', 'Orca 0.7 mi away']]);
  assert.match(net.pushed[1].note.body, /Source: Unknown via Acartia \(CC BY 4\.0\)$/);
});

test('picks the three newest, within the distance, from the last 3 hours', () => {
  const now = Date.UTC(2026, 2, 4, 12);
  const at = (id, hoursOld, spot = TACOMA) => ({ id, time: now - hoursOld * 3600000, ...spot });
  const list = [at('a', 0.4), at('b', 0.1), at('old', 4), at('c', 0.3), at('d', 0.2), at('far', 0, { lat: 47.6062, lng: -122.3321 })];
  const ids = (extra) => worker.newReports(list, { ...TACOMA, miles: 10, since: 0, sent: [], ...extra }, now).map((r) => r.id);
  assert.deepStrictEqual(ids(), ['b', 'd', 'c']);
  assert.deepStrictEqual(ids({ miles: 0, sent: ['b'] }), ['far', 'd', 'c']);
});

test('forgets a phone that turns alerts off, and stops checking', async () => {
  const net = network();
  const s = service();
  await s.call('subscribe', signup());
  await s.call('unsubscribe', { endpoint: ENDPOINT });
  assert.strictEqual(s.phones().length, 0);
  assert.strictEqual(await s.wake(), null);

  await s.call('subscribe', signup());
  Object.assign(net, { sightings: [report('near')], status: 410 });
  await s.wake();
  assert.strictEqual(s.phones().length, 0);
});

test('keeps a rough spot only', () => {
  const stored = worker.readPhone(signup({ lat: 47.25291234, lng: -122.44431234 }));
  assert.deepStrictEqual([stored.lat, stored.lng], [47.25, -122.44]);
});

test('serves many phones in batches, each with its own distance', async () => {
  const net = network();
  const s = service();
  const many = (i, extra) => signup({ subscription: { ...signup().subscription, endpoint: `${ENDPOINT}-${i}` }, ...extra });
  for (let i = 0; i < 8; i += 1) await s.call('subscribe', many(i), `address-${i}`);
  await s.call('subscribe', many('elsewhere', { lat: 47.61, lng: -122.33 }), 'elsewhere');
  net.pushed.length = 0;
  net.sightings = [report('near')];
  assert.ok(await s.wake() - Date.now() <= 2000, 'carries on shortly');
  assert.strictEqual(net.pushed.length, 5);
  assert.ok(await s.wake() - Date.now() > 60000, 'then waits for the next check');
  assert.strictEqual(net.pushed.length, 8);
});

test('limits how fast one address can sign up, and the size of a request', async () => {
  network();
  const s = service();
  const statuses = [];
  for (let i = 0; i < 11; i += 1) {
    statuses.push((await s.call('subscribe', signup({ subscription: { ...signup().subscription, endpoint: `${ENDPOINT}-${i}` } }))).status);
  }
  assert.deepStrictEqual(statuses, [...Array(10).fill(200), 429]);
  assert.strictEqual((await s.call('subscribe', signup({ padding: 'x'.repeat(3000) }))).status, 413);
});

test('drops a phone whose app has not been opened for a year', async () => {
  const net = network();
  const s = service();
  await s.call('subscribe', signup());
  const [id] = s.phones();
  s.data.get(id).opened -= 366 * 86400000;
  await s.wake();
  assert.strictEqual(s.phones().length, 0);
});

test('refuses addresses that are not push services, and phones it cannot reach', async () => {
  const net = network();
  for (const endpoint of ['https://example.com/x', 'http://web.push.apple.com/x', 'https://push.apple.com.example.com/x', 'nonsense']) {
    assert.strictEqual(worker.readPhone(signup({ subscription: { ...signup().subscription, endpoint } })), null, endpoint);
  }
  net.status = 403;
  const s = service();
  assert.strictEqual((await s.call('subscribe', signup())).status, 502);
  assert.strictEqual(s.phones().length, 0);
});
