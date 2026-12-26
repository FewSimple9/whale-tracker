'use strict';

const VERSION = '1.3'; // bump together with the cache name in sw.js (see README)
const API = 'https://acartia.io/api/v1/sightings/current'; // last 7 days, no key needed
const TACOMA = { lat: 47.2529, lng: -122.4443 };
const REFRESH_MS = 5 * 60 * 1000;
const COLORS = { srkw: '#c2338f', orca: '#1668c7', gray: '#6f7d86', humpback: '#23875a', other: '#d97706' };

const $ = (id) => document.getElementById(id);

// Settings are remembered on this device; storage can be blocked, so fail quietly.
const store = {
  get(key, fallback) {
    try { return JSON.parse(localStorage.getItem(key)) ?? fallback; } catch { return fallback; }
  },
  set(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* ignore */ }
  },
};

let home = store.get('home', TACOMA);
let sightings = [];
let seen = null; // ids already loaded, so alerts only fire for new reports
let alertsOn = store.get('alerts', false) && 'Notification' in window && Notification.permission === 'granted';
let lastLoaded = null;
let failed = false;
let fromSaved = false; // showing the copy saved on this device, not a fresh load

// Start with the last good load, so there is something to see with a weak signal or none.
const saved = store.get('last', null);
if (saved?.sightings?.length) {
  sightings = saved.sightings.map((s) => ({ ...s, time: new Date(s.time) }));
  lastLoaded = new Date(saved.at);
  fromSaved = true;
}

const map = L.map('map', { zoomControl: false, attributionControl: false }).setView([home.lat, home.lng], 10);
L.control.attribution({ position: 'topright' }).addTo(map); // the legend sits at the bottom
L.control.zoom({ position: 'topleft' }).addTo(map);
L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
  maxZoom: 18,
  attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
}).addTo(map);
const markers = L.layerGroup().addTo(map);
const homeIcon = L.divIcon({ className: 'here', iconSize: [16, 16] });
const homeMarker = L.marker([home.lat, home.lng], { title: 'Your spot', icon: homeIcon }).addTo(map).bindPopup('Distances are measured from here');

function kindOf(type) {
  const t = type.toLowerCase();
  if (t.includes('southern resident')) return 'srkw';
  if (t.includes('orca') || t.includes('killer')) return 'orca';
  if (t.includes('gray') || t.includes('grey')) return 'gray';
  if (t.includes('humpback')) return 'humpback';
  return 'other';
}

function milesBetween(a, b) {
  const rad = Math.PI / 180;
  const h = Math.sin((b.lat - a.lat) * rad / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin((b.lng - a.lng) * rad / 2) ** 2;
  return 7917.6 * Math.asin(Math.sqrt(h));
}

function parse(raw) {
  // "created" is UTC, written as "YYYY-MM-DD HH:MM:SS"
  const time = new Date(String(raw.created).replace(' ', 'T') + 'Z');
  const lat = Number(raw.latitude);
  const lng = Number(raw.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Number.isNaN(time.getTime())) return null;
  const note = String(raw.data_source_comments || '');
  let type = String(raw.type || 'Unspecified');
  // Some reports leave the species blank even though the witness names it.
  if (type === 'Unspecified' && /\borcas?\b/i.test(note)) type = 'Orca';
  return {
    id: String(raw.entry_id || raw.ssemmi_id),
    time, lat, lng, type,
    kind: kindOf(type),
    count: Number(raw.no_sighted) || null,
    note,
    provider: String(raw.data_source_entity || raw.data_source_name || 'Unknown'),
    ref: String(raw.ssemmi_id || ''),
  };
}

function ago(time) {
  const mins = Math.max(0, Math.round((Date.now() - time) / 60000));
  if (mins < 60) return `${mins} min ago`;
  if (mins < 1440) return `${Math.floor(mins / 60)} hr ${mins % 60} min ago`;
  const days = Math.floor(mins / 1440);
  return `${days} day${days > 1 ? 's' : ''} ago`;
}

const when = (time) => time.toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' });
const title = (s) => (s.count ? `${s.type} × ${s.count}` : s.type);
const distanceText = (s) => `${milesBetween(home, s).toFixed(1)} mi away`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text) node.textContent = text; // report text is never treated as HTML
  if (className) node.className = className;
  return node;
}

function link(text, href) {
  const a = el('a', text);
  Object.assign(a, { href, target: '_blank', rel: 'noopener' });
  return a;
}

// The sightings are CC BY 4.0, which asks for a credit and a link to the license.
function credit(s) {
  const line = el('small', `Source: ${s.provider} via `);
  line.append(link('Acartia', 'https://acartia.io'), ', ', link('CC BY 4.0', 'https://creativecommons.org/licenses/by/4.0/'));
  if (s.ref) line.append(` (${s.ref})`);
  return line;
}

function popupFor(s) {
  const box = el('div', '', 'popup');
  box.append(
    el('strong', title(s)),
    el('div', `${when(s.time)} · ${ago(s.time)} · ${distanceText(s)}`),
    el('div', s.note),
    credit(s),
  );
  return box;
}

function filterReports(list, hours, radius, from, now) {
  return list
    .filter((s) => now - s.time <= hours * 3600000)
    .filter((s) => !radius || milesBetween(from, s) <= radius)
    .sort((a, b) => b.time - a.time);
}

function render() {
  const hours = Number($('hours').value);
  const radius = Number($('radius').value);
  const shown = filterReports(sightings, hours, radius, home, Date.now());

  markers.clearLayers();
  $('list').replaceChildren();

  // Draw oldest first so the newest reports sit on top.
  const byId = new Map();
  for (const s of [...shown].reverse()) {
    const age = (Date.now() - s.time) / (hours * 3600000);
    const marker = L.circleMarker([s.lat, s.lng], {
      className: Date.now() - s.time < 3 * 3600000 ? 'fresh' : '',
      radius: 9, color: '#fff', weight: 2, opacity: Math.max(0.4, 1 - age),
      fillColor: COLORS[s.kind], fillOpacity: Math.max(0.3, 1 - age),
    }).bindPopup(popupFor(s), { maxWidth: 240 }).addTo(markers);
    byId.set(s.id, marker);
  }

  for (const s of shown) {
    const button = el('button', '', `card ${s.kind}`);
    button.type = 'button';

    const name = el('strong', s.type);
    if (Date.now() - s.time < 3 * 3600000) name.append(el('span', 'New', 'new'));
    const row = el('span', '', 'row');
    row.append(name, el('span', `${milesBetween(home, s).toFixed(1)} mi`, 'distance'));

    const body = el('span');
    body.append(
      row,
      el('span', `${ago(s.time)} · ${when(s.time)}`, 'meta'),
      el('span', s.note, 'note'),
    );
    // The square shows how many whales were reported.
    const badge = el('span', String(s.count ?? '?'), 'badge');
    badge.title = s.count ? `${s.count} reported` : 'Number not reported';
    button.append(badge, body);

    button.addEventListener('click', () => {
      map.setView([s.lat, s.lng], 12, { animate: false }); // so the popup can pan into view
      byId.get(s.id).openPopup();
    });
    const item = el('li');
    item.append(button);
    $('list').append(item);
  }
  if (!shown.length && lastLoaded) {
    $('list').append(el('li', 'No reports match. Try a longer time or a wider distance.', 'empty'));
  }

  const latest = shown[0] ? ` Latest ${ago(shown[0].time)}.` : '';
  const updated = lastLoaded ? loadedText(lastLoaded) : null;
  if (failed) {
    const problem = navigator.onLine ? "Couldn't refresh." : 'You are offline.';
    $('status').textContent = updated
      ? `${problem} Showing reports loaded ${updated}.`
      : "Couldn't load sightings. Check your connection and tap Refresh.";
  } else if (fromSaved) {
    $('status').textContent = `Showing reports loaded ${updated}. Checking for new ones…`;
  } else if (updated) {
    $('status').textContent = `${shown.length} report${shown.length === 1 ? '' : 's'}.${latest} Updated ${updated}.`;
  }
}

// The time alone for today, with the date for anything older.
function loadedText(time) {
  const clock = { hour: 'numeric', minute: '2-digit' };
  return time.toDateString() === new Date().toDateString()
    ? `at ${time.toLocaleTimeString([], clock)}`
    : `on ${time.toLocaleString([], { weekday: 'short', month: 'short', day: 'numeric', ...clock })}`;
}

async function notify(s) {
  const heading = `${title(s)} ${distanceText(s)}`;
  const options = { body: `${ago(s.time)}. ${s.note}`, icon: 'icon-180.png', tag: s.id };
  const worker = await navigator.serviceWorker?.getRegistration();
  if (worker) worker.showNotification(heading, options); // required on Android
  else new Notification(heading, options);
}

async function load() {
  try {
    const response = await fetch(API, { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    sightings = data.map(parse).filter(Boolean);
    lastLoaded = new Date();
    failed = false;
    fromSaved = false;
    store.set('last', { at: lastLoaded.getTime(), sightings });

    if (alertsOn && seen) {
      const radius = Number($('radius').value);
      sightings
        .filter((s) => !seen.has(s.id) && Date.now() - s.time < 3 * 3600000)
        .filter((s) => !radius || milesBetween(home, s) <= radius)
        .sort((a, b) => b.time - a.time)
        .slice(0, 3)
        .forEach((s) => notify(s).catch(console.warn));
    }
    seen = new Set(sightings.map((s) => s.id));
  } catch (error) {
    console.warn(error);
    failed = true;
  }
  render();
}

function setHome(spot) {
  home = spot;
  store.set('home', spot);
  homeMarker.setLatLng([spot.lat, spot.lng]);
  map.setView([spot.lat, spot.lng], 10);
  render();
}

function showAlertState() {
  $('alerts').textContent = alertsOn ? 'Alerts on' : 'Alerts off';
  $('alerts').setAttribute('aria-pressed', String(alertsOn));
}

// Alerts while the app is closed. The phone makes its own signing key and hands it, with
// its push address, to the scheduled job through a code pasted into a GitHub secret.
const toBase64url = (buffer) => btoa(String.fromCharCode(...new Uint8Array(buffer)))
  .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function makeSetupCode() {
  const worker = await navigator.serviceWorker.ready;
  const keys = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign']);
  const publicKey = await crypto.subtle.exportKey('raw', keys.publicKey);
  const { d } = await crypto.subtle.exportKey('jwk', keys.privateKey);
  await (await worker.pushManager.getSubscription())?.unsubscribe(); // it is tied to the old key
  const subscription = await worker.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: publicKey });
  return JSON.stringify({
    subscription, publicKey: toBase64url(publicKey), privateKey: d,
    lat: home.lat, lng: home.lng, miles: Number($('radius').value),
  });
}

$('closed-alerts').addEventListener('click', () => {
  $('setup-result').hidden = true;
  $('setup-error').textContent = '';
  $('setup').showModal();
});

$('make-code').addEventListener('click', async () => {
  $('setup-error').textContent = '';
  if (!('PushManager' in window) || !('Notification' in window)) {
    $('setup-error').textContent = 'This browser cannot do it. On iPhone, open the app in Safari, choose Share, then Add to Home Screen, and open it from there.';
    return;
  }
  try {
    if ((await Notification.requestPermission()) !== 'granted') {
      $('setup-error').textContent = 'Notifications are blocked. Allow them for this app in your settings.';
      return;
    }
    $('code').value = await makeSetupCode();
    $('setup-result').hidden = false;
    $('copy-code').textContent = 'Copy code';
    alertsOn = true; // alerts while open too
    store.set('alerts', true);
    showAlertState();
  } catch (error) {
    console.warn(error);
    $('setup-error').textContent = "Couldn't set up alerts. Check your connection and try again.";
  }
});

$('copy-code').addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('code').value);
    $('copy-code').textContent = 'Copied';
  } catch {
    $('code').select(); // copy by hand
  }
});

for (const id of ['hours', 'radius']) {
  $(id).value = store.get(id, $(id).value);
  $(id).addEventListener('change', () => { store.set(id, $(id).value); render(); });
}

$('refresh').addEventListener('click', load);

$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) return alert('This device does not offer location.');
  navigator.geolocation.getCurrentPosition(
    (pos) => setHome({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
    () => alert("Couldn't get your location. Distances are still measured from the pin."),
  );
});

$('alerts').addEventListener('click', async () => {
  if (!('Notification' in window)) {
    return alert('Alerts are not available in this browser. On iPhone, add the app to your Home Screen first.');
  }
  if (!alertsOn && (await Notification.requestPermission()) !== 'granted') {
    return alert('Notifications are blocked for this site in your browser settings.');
  }
  alertsOn = !alertsOn;
  store.set('alerts', alertsOn);
  showAlertState();
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
window.addEventListener('online', load);
setInterval(load, REFRESH_MS);
$('version').textContent = `Version ${VERSION}`;
showAlertState();
if (fromSaved) render();
load();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.warn);
