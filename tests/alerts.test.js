'use strict';

const test = require('node:test');
const assert = require('node:assert');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const alerts = require('../alerts/check.js');

const NOW = Date.UTC(2026, 2, 4, 12);
const stamp = (hoursOld) => new Date(NOW - hoursOld * 3600000).toISOString().slice(0, 19).replace('T', ' ');
const raw = (id, hoursOld = 1, extra = {}) => ({
  entry_id: id, created: stamp(hoursOld), latitude: '47.26', longitude: '-122.44', type: 'Orca', ...extra,
});
const SEATTLE = { latitude: '47.6062', longitude: '-122.3321' };
const ENDPOINT = 'https://push.example/secret-address';

// A stand-in phone and a matching setup code, built the way a browser would.
const phone = crypto.createECDH('prime256v1');
phone.generateKeys();
const auth = crypto.randomBytes(16);
const signer = crypto.createECDH('prime256v1');
signer.generateKeys();
const code = (extra) => JSON.stringify({
  subscription: { endpoint: ENDPOINT, keys: { p256dh: phone.getPublicKey('base64url'), auth: auth.toString('base64url') } },
  publicKey: signer.getPublicKey('base64url'),
  privateKey: signer.getPrivateKey('base64url'),
  ...extra,
});

// What the phone does with a push message (RFC 8291).
function decrypt(body) {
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
function network(sightings, { pushStatus = 201 } = {}) {
  const pushed = [];
  global.fetch = async (url, options = {}) => {
    if (options.method !== 'POST') return Response.json(sightings);
    if (pushStatus < 300) pushed.push({ url, headers: options.headers, note: decrypt(options.body) });
    return new Response(null, { status: pushStatus });
  };
  return pushed;
}

const realFetch = global.fetch;
let folder;
test.beforeEach(() => { folder = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-')); });
test.afterEach(() => { global.fetch = realFetch; fs.rmSync(folder, { recursive: true }); });
const env = (extra, codeExtra) => ({ PUSH_SETUP: code(codeExtra), SENT_FILE: path.join(folder, 'sent.json'), ...extra });

test('alerts once for a new report nearby', async () => {
  const pushed = network([raw('near'), raw('old', 4), raw('far', 1, SEATTLE)]);
  assert.strictEqual(await alerts.run(env(), NOW), 'Checked 3 reports. Sent 1 alert.');
  assert.strictEqual(await alerts.run(env(), NOW), 'Checked 3 reports. Sent 0 alerts.');
  assert.strictEqual(pushed.length, 1);
  assert.strictEqual(pushed[0].url, ENDPOINT);
  assert.strictEqual(pushed[0].note.title, 'Orca 0.5 mi away');
  assert.strictEqual(pushed[0].note.tag, 'near');
  assert.match(pushed[0].note.body, /^60 min ago\..*\nSource: Unknown via Acartia \(CC BY 4\.0\)$/s);
});

test('signs for the push service with the key the phone was given', async () => {
  const pushed = network([raw('near')]);
  await alerts.run(env(), NOW);
  const [, token, key] = pushed[0].headers.Authorization.match(/^vapid t=(.+), k=(.+)$/);
  assert.strictEqual(key, signer.getPublicKey('base64url'));
  const [head, claims, signature] = token.split('.');
  const point = signer.getPublicKey();
  const publicKey = crypto.createPublicKey({
    format: 'jwk',
    key: { kty: 'EC', crv: 'P-256', x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url') },
  });
  assert.ok(crypto.verify('sha256', Buffer.from(`${head}.${claims}`), { key: publicKey, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url')));
  const { aud, exp } = JSON.parse(Buffer.from(claims, 'base64url'));
  assert.deepStrictEqual([aud, exp - NOW / 1000], ['https://push.example', 12 * 3600]);
});

test('sends at most three at a time, newest last', async () => {
  const pushed = network([raw('a', 0.4), raw('b', 0.1), raw('c', 0.3), raw('d', 0.2)]);
  await alerts.run(env(), NOW);
  assert.deepStrictEqual(pushed.map((p) => p.note.tag), ['c', 'd', 'b']);
});

test('uses the distance and spot from the setup code, else 10 miles of Tacoma', async () => {
  assert.strictEqual(alerts.settings(env()).miles, 10);
  assert.deepStrictEqual(alerts.settings(env()).home, { lat: 47.2529, lng: -122.4443 });
  const pushed = network([raw('far', 1, SEATTLE)]);
  await alerts.run(env({}, { miles: 50 }), NOW);
  assert.strictEqual(pushed.length, 1);
});

test('does nothing until there is a setup code', async () => {
  global.fetch = () => assert.fail('should not use the network');
  assert.match(await alerts.run({}, NOW), /not set up/);
});

test('rejects a cut-off setup code without repeating it', () => {
  assert.throws(() => alerts.settings({ PUSH_SETUP: code().slice(0, 80) }),
    (error) => /not a whole setup code/.test(error.message) && !error.message.includes('secret-address'));
});

test('can send a test alert', async () => {
  const pushed = network([]);
  await alerts.run(env({ ALERT_TEST: 'true' }), NOW);
  assert.strictEqual(pushed[0].note.title, 'Whale alerts are working');
});

test('says when the phone stops accepting alerts, and keeps the report unsent', async () => {
  network([raw('near')], { pushStatus: 410 });
  await assert.rejects(alerts.run(env(), NOW), /no longer accepts alerts/);
  const pushed = network([raw('near')]);
  await alerts.run(env(), NOW);
  assert.strictEqual(pushed.length, 1);
});
