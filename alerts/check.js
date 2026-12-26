'use strict';

// Sends a phone notification through ntfy for each new whale report nearby.
// Runs on a schedule (.github/workflows/alerts.yml), or anywhere with Node 22.
// The topic and location come from the environment, never from this public repository.

const API = 'https://acartia.io/api/v1/sightings/current';
const APP = 'https://fewsimple9.github.io/whale-tracker/';
const TACOMA = { lat: 47.2529, lng: -122.4443 };
const MILES = 10;
const MAX_AGE_MS = 3 * 3600000; // the same "new" window as the app
const HISTORY = '12h'; // how long ntfy.sh keeps messages, so must be longer than MAX_AGE_MS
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

// Empty settings mean "use the default". A radius of 0 means any distance.
function settings(env) {
  const number = (name, fallback) => {
    const text = (env[name] || '').trim();
    if (!text) return fallback;
    const value = Number(text);
    if (!Number.isFinite(value)) throw new Error(`${name} is not a number`);
    return value;
  };
  return {
    topic: (env.NTFY_TOPIC || '').trim(),
    server: (env.NTFY_SERVER || '').trim().replace(/\/+$/, '') || 'https://ntfy.sh',
    home: { lat: number('ALERT_LAT', TACOMA.lat), lng: number('ALERT_LNG', TACOMA.lng) },
    miles: number('ALERT_MILES', MILES),
    test: env.ALERT_TEST === 'true',
  };
}

// The link on each alert names its report, which is how a later run knows it was sent.
const linkFor = (s) => `${APP}#report=${encodeURIComponent(s.id)}`;

function newReports(reports, sent, { home, miles }, now) {
  return reports
    .filter((s) => now - s.time <= MAX_AGE_MS && !sent.has(linkFor(s)))
    .filter((s) => !miles || milesBetween(home, s) <= miles)
    .sort((a, b) => b.time - a.time)
    .slice(0, MAX_PER_RUN);
}

function message(s, { home }, now) {
  const title = s.count ? `${s.type} × ${s.count}` : s.type;
  const minutes = Math.max(0, Math.round((now - s.time) / 60000));
  return {
    title: `${title} ${milesBetween(home, s).toFixed(1)} mi away`,
    message: `${minutes} min ago. ${s.note.slice(0, 500)}\nSource: ${s.provider} via Acartia (CC BY 4.0)`,
    click: linkFor(s),
    tags: ['whale'],
  };
}

async function request(what, url, options) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(`${what} failed with HTTP ${response.status}`); // never log the URL: it holds the topic
  return response;
}

async function run(env, now = Date.now()) {
  const config = settings(env);
  if (!config.topic) return 'Alerts are not set up: add the NTFY_TOPIC secret. See README.md.';

  const publish = (body) => request('Sending the alert', config.server, {
    method: 'POST', body: JSON.stringify({ topic: config.topic, ...body }),
  });

  if (config.test) {
    await publish({ title: 'Whale alerts are working', message: 'This is a test.', click: APP, tags: ['whale'] });
    return 'Sent a test alert.';
  }

  const data = await (await request('Loading sightings', API)).json();
  const reports = data.map(parse).filter(Boolean);

  // If this fails the run stops, because sending without it could repeat alerts.
  const history = await (await request('Reading sent alerts', `${config.server}/${encodeURIComponent(config.topic)}/json?poll=1&since=${HISTORY}`)).text();
  const sent = new Set(history.split('\n').filter(Boolean).map((line) => JSON.parse(line).click));

  const fresh = newReports(reports, sent, config, now);
  for (const s of fresh.reverse()) await publish(message(s, config, now)); // newest arrives last, on top
  return `Checked ${reports.length} reports. Sent ${fresh.length} alert${fresh.length === 1 ? '' : 's'}.`;
}

module.exports = { parse, milesBetween, settings, newReports, message, linkFor, run };

if (require.main === module) {
  run(process.env).then(console.log, (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
