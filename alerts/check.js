'use strict';

// Sends a push notification to the Whale Tracker app for each new report nearby.
// Runs on a schedule (.github/workflows/alerts.yml), or anywhere with Node 22.
// The phone's address, key and location come from the setup code the app makes,
// kept in a secret. Nothing private is in this public repository or its logs.

const crypto = require('node:crypto');
const fs = require('node:fs');

const API = 'https://acartia.io/api/v1/sightings/current';
const APP = 'https://fewsimple9.github.io/whale-tracker/';
const TACOMA = { lat: 47.2529, lng: -122.4443 };
const MILES = 10;
const MAX_AGE_MS = 3 * 3600000; // the same "new" window as the app
const REMEMBER = 200; // ids of sent reports, far more than MAX_AGE_MS ever holds
const MAX_PER_RUN = 3;

function parse(raw) {
  // "created" is UTC, written as "YYYY-MM-DD HH:MM:SS"
  const time = new Date(String(raw.created).replace(' ', 'T') + 'Z');
  const lat = Number(raw.latitude);
  const lng = Number(raw.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Number.isNaN(time.getTime())) return null;
  const note = String(raw.data_source_comments || '');
  let type = String(raw.type || 'Unspecified');
  if (type === 'Unspecified' && /\borcas?\b/i.test(note)) type = 'Orca';
  return {
    id: String(raw.entry_id || raw.ssemmi_id),
    time, lat, lng, type,
    count: Number(raw.no_sighted) || null,
    note,
    provider: String(raw.data_source_entity || raw.data_source_name || 'Unknown'),
  };
}

function milesBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(h));
}

// Reads the setup code from the app: where to push, the key to sign with, and what counts as nearby.
function settings(env) {
  const text = (env.PUSH_SETUP || '').trim();
  if (!text) return null;
  let code;
  try { code = JSON.parse(text); } catch { code = null; } // the parse error would quote the secret
  const { subscription: to, publicKey, privateKey } = code || {};
  if (!to?.endpoint?.startsWith('https://') || !to.keys?.p256dh || !to.keys?.auth || !publicKey || !privateKey) {
    throw new Error('PUSH_SETUP is not a whole setup code. Copy a new one from the app.');
  }
  const finite = (value, fallback) => (Number.isFinite(value) ? value : fallback);
  return {
    subscription: to,
    publicKey,
    privateKey,
    home: { lat: finite(code.lat, TACOMA.lat), lng: finite(code.lng, TACOMA.lng) },
    miles: finite(code.miles, MILES), // 0 means any distance
  };
}

const bytes = (text) => Buffer.from(text, 'base64url');
const hkdf = (key, salt, info, length) => Buffer.from(crypto.hkdfSync('sha256', key, salt, info, length));

// Web Push message encryption (RFC 8291), so only this phone can read the alert.
function encrypt(text, { p256dh, auth }) {
  const phone = bytes(p256dh);
  const server = crypto.createECDH('prime256v1');
  const serverKey = server.generateKeys();
  const salt = crypto.randomBytes(16);
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), phone, serverKey]);
  const secret = hkdf(server.computeSecret(phone), bytes(auth), info, 32);
  const cipher = crypto.createCipheriv(
    'aes-128-gcm',
    hkdf(secret, salt, 'Content-Encoding: aes128gcm\0', 16),
    hkdf(secret, salt, 'Content-Encoding: nonce\0', 12),
  );
  const body = Buffer.concat([cipher.update(text), cipher.update(Buffer.from([2])), cipher.final(), cipher.getAuthTag()]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(4096);
  return Buffer.concat([salt, size, Buffer.from([serverKey.length]), serverKey, body]);
}

// Proves to the push service that the sender holds the key the phone subscribed with (RFC 8292).
function authorization({ subscription, publicKey, privateKey }, now) {
  const point = bytes(publicKey);
  const key = crypto.createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC', crv: 'P-256', d: privateKey,
      x: point.subarray(1, 33).toString('base64url'), y: point.subarray(33).toString('base64url'),
    },
  });
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const claims = { aud: new URL(subscription.endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: APP };
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const signature = crypto.sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' });
  return `vapid t=${unsigned}.${signature.toString('base64url')}, k=${publicKey}`;
}

async function push(config, note, now) {
  const response = await fetch(config.subscription.endpoint, {
    method: 'POST',
    headers: {
      Authorization: authorization(config, now),
      'Content-Encoding': 'aes128gcm',
      TTL: String(MAX_AGE_MS / 1000),
      Urgency: 'high',
    },
    body: encrypt(JSON.stringify(note), config.subscription.keys),
    signal: AbortSignal.timeout(20000),
  });
  // A failed run makes GitHub send an email, which is how an expired setup gets noticed.
  if (response.status === 404 || response.status === 410) {
    throw new Error('The phone no longer accepts alerts. Copy a new setup code from the app.');
  }
  if (!response.ok) throw new Error(`Sending the alert failed with HTTP ${response.status}`); // never log the address
}

function newReports(reports, sent, { home, miles }, now) {
  return reports
    .filter((s) => now - s.time <= MAX_AGE_MS && !sent.has(s.id))
    .filter((s) => !miles || milesBetween(home, s) <= miles)
    .sort((a, b) => b.time - a.time)
    .slice(0, MAX_PER_RUN);
}

function message(s, { home }, now) {
  const title = s.count ? `${s.type} × ${s.count}` : s.type;
  const minutes = Math.max(0, Math.round((now - s.time) / 60000));
  return {
    title: `${title} ${milesBetween(home, s).toFixed(1)} mi away`,
    body: `${minutes} min ago. ${s.note.slice(0, 500)}\nSource: ${s.provider} via Acartia (CC BY 4.0)`,
    tag: s.id, // the same tag the open app uses, so one report shows once
  };
}

// The ids already sent, kept between runs. A missing or damaged file starts over.
function readSent(file) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; }
}

async function run(env, now = Date.now()) {
  const config = settings(env);
  if (!config) return 'Alerts are not set up: add the PUSH_SETUP secret. See README.md.';

  if (env.ALERT_TEST === 'true') {
    await push(config, { title: 'Whale alerts are working', body: 'This is a test.', tag: 'test' }, now);
    return 'Sent a test alert.';
  }

  const response = await fetch(API, { signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`Loading sightings failed with HTTP ${response.status}`);
  const reports = (await response.json()).map(parse).filter(Boolean);

  const file = env.SENT_FILE || '.whale-sent.json';
  const sent = readSent(file);
  const fresh = newReports(reports, new Set(sent), config, now);
  for (const s of fresh.reverse()) { // newest arrives last, on top
    await push(config, message(s, config, now), now);
    sent.push(s.id);
    fs.writeFileSync(file, JSON.stringify(sent.slice(-REMEMBER))); // after each one, in case the next fails
    if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, 'changed=true\n');
  }
  return `Checked ${reports.length} reports. Sent ${fresh.length} alert${fresh.length === 1 ? '' : 's'}.`;
}

module.exports = { parse, milesBetween, settings, encrypt, authorization, newReports, message, run };

if (require.main === module) {
  run(process.env).then(console.log, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
