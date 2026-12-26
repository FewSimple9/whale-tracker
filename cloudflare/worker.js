// The alerts service: a free Cloudflare Worker that remembers which phones asked for
// alerts, checks Acartia every few minutes and sends Web Push. It needs no secrets to
// set up, because it makes its own signing key and keeps it in its own storage.

const API = 'https://acartia.io/api/v1/sightings/current';
const APP = 'https://fewsimple9.github.io/whale-tracker/';
const ORIGIN = new URL(APP).origin;
const CHECK_MS = 3 * 60000;
const MAX_AGE_MS = 3 * 3600000; // the same "new" window as the app
const MAX_PER_CHECK = 3;
const MAX_PHONES = 200;
const BATCH = 5; // pushes per wake-up, about 1 ms of CPU each, to stay inside the free plan's smallest limit
const NEXT_BATCH_MS = 2000;
const MAX_SIGNUPS = 10; // new phones per internet address per hour
const MAX_BODY = 2000;
const STALE_MS = 365 * 86400000; // a phone whose app has not been opened for this long is dropped
// Two decimals is about half a mile: close enough for distances, without saying where someone lives.
export const round = (degrees) => Math.round(degrees * 100) / 100;
// The address is public, so only send to real push services.
const PUSH_HOSTS = /(^|\.)(push\.apple\.com|fcm\.googleapis\.com|push\.services\.mozilla\.com|notify\.windows\.com)$/;

export function parse(raw) {
  // "created" is UTC, written as "YYYY-MM-DD HH:MM:SS"
  const time = new Date(String(raw.created).replace(' ', 'T') + 'Z').getTime();
  const lat = Number(raw.latitude);
  const lng = Number(raw.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Number.isNaN(time)) return null;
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

export function milesBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(h));
}

// Reports this phone has not had yet, made since it turned alerts on. A radius of 0 means any distance.
export function newReports(reports, phone, now) {
  return reports
    .filter((s) => now - s.time <= MAX_AGE_MS && s.time >= phone.since && !phone.sent.includes(s.id))
    .filter((s) => !phone.miles || milesBetween(phone, s) <= phone.miles)
    .sort((a, b) => b.time - a.time)
    .slice(0, MAX_PER_CHECK);
}

function message(s, phone, now) {
  const title = s.count ? `${s.type} × ${s.count}` : s.type;
  const minutes = Math.max(0, Math.round((now - s.time) / 60000));
  return {
    title: `${title} ${milesBetween(phone, s).toFixed(1)} mi away`,
    body: `${minutes} min ago. ${s.note.slice(0, 500)}\nSource: ${s.provider} via Acartia (CC BY 4.0)`,
    tag: s.id,
  };
}

const utf8 = (text) => new TextEncoder().encode(text);
const join = (...parts) => new Uint8Array(parts.flatMap((part) => [...new Uint8Array(part)]));
const toBase64url = (bytes) => btoa(String.fromCharCode(...new Uint8Array(bytes)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromBase64url = (text) => Uint8Array.from(atob(text.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

async function hkdf(secret, salt, info, length) {
  const key = await crypto.subtle.importKey('raw', secret, 'HKDF', false, ['deriveBits']);
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt, info }, key, length * 8));
}

// Web Push message encryption (RFC 8291), so only this phone can read the alert.
export async function encrypt(text, { p256dh, auth }) {
  const curve = { name: 'ECDH', namedCurve: 'P-256' };
  const phoneKey = fromBase64url(p256dh);
  const own = await crypto.subtle.generateKey(curve, true, ['deriveBits']);
  const ownPublic = new Uint8Array(await crypto.subtle.exportKey('raw', own.publicKey));
  const theirs = await crypto.subtle.importKey('raw', phoneKey, curve, false, []);
  const shared = await crypto.subtle.deriveBits({ name: 'ECDH', public: theirs }, own.privateKey, 256);
  const secret = await hkdf(shared, fromBase64url(auth), join(utf8('WebPush: info\0'), phoneKey, ownPublic), 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const key = await crypto.subtle.importKey('raw', await hkdf(secret, salt, utf8('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['encrypt']);
  const iv = await hkdf(secret, salt, utf8('Content-Encoding: nonce\0'), 12);
  const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, join(utf8(text), [2]));
  return join(salt, [0, 0, 16, 0], [ownPublic.length], ownPublic, sealed); // 4096-byte record size
}

// Proves to the push service that the sender holds the key the phone subscribed with (RFC 8292).
export async function authorization(endpoint, keys, now) {
  const encode = (value) => toBase64url(utf8(JSON.stringify(value)));
  const claims = { aud: new URL(endpoint).origin, exp: Math.floor(now / 1000) + 12 * 3600, sub: APP };
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode(claims)}`;
  const algorithm = { name: 'ECDSA', namedCurve: 'P-256' };
  const key = await crypto.subtle.importKey('jwk', keys.privateKey, algorithm, false, ['sign']);
  const signature = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, utf8(unsigned));
  return `vapid t=${unsigned}.${toBase64url(signature)}, k=${keys.publicKey}`;
}

async function push(phone, keys, note) {
  const { endpoint } = phone.subscription;
  return fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: await authorization(endpoint, keys, Date.now()),
      'Content-Encoding': 'aes128gcm',
      TTL: String(MAX_AGE_MS / 1000),
      Urgency: 'high',
    },
    body: await encrypt(JSON.stringify(note), phone.subscription.keys),
    signal: AbortSignal.timeout(20000),
  });
}

// What the app sends, checked. Returns null for anything else.
export function readPhone(body) {
  const { subscription, lat, lng, miles } = body || {};
  let url;
  try { url = new URL(subscription.endpoint); } catch { return null; }
  if (url.protocol !== 'https:' || !PUSH_HOSTS.test(url.hostname)) return null;
  const { p256dh, auth } = subscription.keys || {};
  if (typeof p256dh !== 'string' || typeof auth !== 'string' || p256dh.length > 100 || auth.length > 40) return null;
  if (![lat, lng, miles].every(Number.isFinite) || miles < 0) return null;
  return { subscription: { endpoint: url.href, keys: { p256dh, auth } }, lat: round(lat), lng: round(lng), miles };
}

async function phoneId(endpoint) {
  return `phone:${toBase64url(await crypto.subtle.digest('SHA-256', utf8(endpoint)))}`;
}

// One Durable Object holds everything and wakes itself with an alarm.
export class Alerts {
  constructor(state) {
    this.storage = state.storage;
    this.lock = (work) => state.blockConcurrencyWhile(work);
    this.signups = new Map(); // kept in memory only, so no addresses are stored
  }

  tooMany(address) {
    const now = Date.now();
    for (const [key, times] of this.signups) if (now - times.at(-1) > 3600000) this.signups.delete(key);
    const recent = (this.signups.get(address) || []).filter((time) => now - time < 3600000);
    if (recent.length >= MAX_SIGNUPS) return true;
    this.signups.set(address, [...recent, now]);
    return false;
  }

  keys() {
    return this.lock(async () => {
      let keys = await this.storage.get('keys');
      if (!keys) {
        const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
        keys = {
          publicKey: toBase64url(await crypto.subtle.exportKey('raw', pair.publicKey)),
          privateKey: await crypto.subtle.exportKey('jwk', pair.privateKey),
        };
        await this.storage.put('keys', keys);
      }
      return keys;
    });
  }

  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method === 'GET' && pathname === '/key') {
      return Response.json({ publicKey: (await this.keys()).publicKey });
    }
    if (request.method !== 'POST') return new Response('Not found', { status: 404 });
    const text = await request.text();
    if (text.length > MAX_BODY) return new Response('Too large', { status: 413 });
    let body = null;
    try { body = JSON.parse(text); } catch { /* refused below */ }

    if (pathname === '/unsubscribe') {
      await this.storage.delete(await phoneId(String(body?.endpoint)));
      return Response.json({ ok: true });
    }
    if (pathname !== '/subscribe') return new Response('Not found', { status: 404 });

    const phone = readPhone(body);
    if (!phone) return new Response('Bad subscription', { status: 400 });
    const id = await phoneId(phone.subscription.endpoint);
    const known = await this.storage.get(id);
    if (!known && (await this.storage.list({ prefix: 'phone:' })).size >= MAX_PHONES) {
      return new Response('Too many phones', { status: 429 });
    }
    if (!known) {
      if (this.tooMany(request.headers.get('CF-Connecting-IP'))) return new Response('Try again later', { status: 429 });
      // A first notification right away shows that alerts work.
      const miles = phone.miles ? `within ${phone.miles} miles` : 'at any distance';
      const hello = await push(phone, await this.keys(), {
        title: 'Whale alerts are on', body: `You'll hear about new reports ${miles}.`, tag: 'hello',
      }).catch(() => null);
      if (!hello?.ok) return new Response('The push service refused', { status: 502 });
    }
    await this.storage.put(id, { ...phone, since: known?.since ?? Date.now(), sent: known?.sent ?? [], opened: Date.now() });
    if ((await this.storage.getAlarm()) === null) await this.storage.setAlarm(Date.now() + CHECK_MS);
    return Response.json({ ok: true });
  }

  async alarm() {
    const phones = await this.storage.list({ prefix: 'phone:' });
    if (!phones.size) return; // nobody is listening, so stop until someone subscribes
    await this.storage.setAlarm(Date.now() + CHECK_MS); // first, so a failed check doesn't end the loop

    const response = await fetch(API, { signal: AbortSignal.timeout(20000) });
    if (!response.ok) throw new Error(`Loading sightings failed with HTTP ${response.status}`);
    const reports = (await response.json()).map(parse).filter(Boolean);
    const keys = await this.keys();

    let tries = 0;
    let delivered = 0;
    let waiting = false;
    for (const [id, phone] of phones) {
      if (Date.now() - phone.opened > STALE_MS) {
        await this.storage.delete(id);
        continue;
      }
      for (const s of newReports(reports, phone, Date.now()).reverse()) { // newest arrives last, on top
        if (tries === BATCH) { waiting = true; break; }
        tries += 1;
        const sent = await push(phone, keys, message(s, phone, Date.now())).catch(() => null);
        if (sent?.status === 404 || sent?.status === 410) {
          await this.storage.delete(id); // the subscription has expired or alerts were turned off
          break;
        }
        // A busy or unreachable push service is tried again at the next check. Any other refusal is final.
        if (!sent || sent.status === 429 || sent.status >= 500) break;
        if (sent.ok) delivered += 1;
        // Read again: the settings may have changed, or alerts been turned off, during this check.
        const latest = await this.storage.get(id);
        if (latest) await this.storage.put(id, { ...latest, sent: [...latest.sent, s.id].slice(-100) });
      }
    }
    // More to send than one wake-up allows: carry on shortly, as long as sending is working.
    if (waiting && delivered) await this.storage.setAlarm(Date.now() + NEXT_BATCH_MS);
  }
}

export default {
  async fetch(request, env) {
    const cors = {
      'Access-Control-Allow-Origin': ORIGIN,
      'Access-Control-Allow-Methods': 'GET, POST',
      'Access-Control-Allow-Headers': 'Content-Type',
    };
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors });
    const answer = await env.ALERTS.get(env.ALERTS.idFromName('alerts')).fetch(request);
    const response = new Response(answer.body, answer);
    for (const [name, value] of Object.entries(cors)) response.headers.set(name, value);
    return response;
  },
};
