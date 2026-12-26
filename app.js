'use strict';

const VERSION = '1.3.2'; // bump together with the cache name in sw.js (see README)
const API = 'https://acartia.io/api/v1/sightings/current'; // last 7 days, no key needed
// Address of the alerts service (see cloudflare/ and the README). Empty hides the Alerts button.
const ALERTS_URL = 'https://whale-alerts.fewsimple9.workers.dev';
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
const homeMarker = L.marker([home.lat, home.lng], { title: 'Your spot', icon: homeIcon, draggable: true })
  .addTo(map).bindPopup('Distances are measured from here. Drag the pin to move it.');
// A computer often can't work out where it is, so the pin can be dragged to your spot instead.
homeMarker.on('dragend', () => {
  const spot = homeMarker.getLatLng();
  setHome({ lat: spot.lat, lng: spot.lng }, false);
});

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
  } catch (error) {
    console.warn(error);
    failed = true;
  }
  render();
}

function setHome(spot, recenter = true) {
  home = spot;
  store.set('home', spot);
  homeMarker.setLatLng([spot.lat, spot.lng]);
  if (recenter) map.setView([spot.lat, spot.lng], 10);
  render();
  updateAlerts();
}

// Alerts are push notifications, so they arrive with the app closed. The alerts service
// is told where to send them, and the distance and spot that count as nearby.
async function alertsService(path, body) {
  const response = await fetch(`${ALERTS_URL}/${path}`, body && {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json();
}

const pushManager = async () => (await navigator.serviceWorker.ready).pushManager;

const register = (subscription) => alertsService('subscribe', {
  subscription, miles: Number($('radius').value),
  // Rounded to about half a mile: the service does not need to know exactly where you are.
  lat: Math.round(home.lat * 100) / 100, lng: Math.round(home.lng * 100) / 100,
});

async function turnAlertsOn() {
  const { publicKey } = await alertsService('key');
  const manager = await pushManager();
  const applicationServerKey = Uint8Array.from(atob(publicKey.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
  await (await manager.getSubscription())?.unsubscribe(); // it may belong to an older service
  const subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey });
  await register(subscription.toJSON());
}

async function turnAlertsOff() {
  const subscription = await (await pushManager()).getSubscription();
  if (!subscription) return;
  await subscription.unsubscribe(); // enough on its own: the service drops addresses that stop working
  await alertsService('unsubscribe', { endpoint: subscription.endpoint }).catch(console.warn);
}

// Tells the service about a new distance or spot.
async function updateAlerts() {
  if (!ALERTS_URL || !alertsOn) return;
  try {
    const subscription = await (await pushManager()).getSubscription();
    if (subscription) await register(subscription.toJSON());
    else alertsOn = false;
  } catch (error) {
    console.warn(error);
  }
  showAlertState();
}

function showAlertState() {
  $('alerts').textContent = alertsOn ? 'Alerts on' : 'Alerts off';
  $('alerts').setAttribute('aria-pressed', String(alertsOn));
}

for (const id of ['hours', 'radius']) {
  $(id).value = store.get(id, $(id).value);
  $(id).addEventListener('change', () => { store.set(id, $(id).value); render(); });
}
$('radius').addEventListener('change', updateAlerts);

$('refresh').addEventListener('click', load);

// Says why location failed, so it is clear whether to change a setting or just move the pin.
function locationProblem(error) {
  const pin = 'Distances are still measured from the pin, and you can drag the pin to your spot.';
  if (error?.code === 1) return `Location is blocked for this site. Allow Location from the icon next to the address bar, then try again. ${pin}`;
  if (error?.code === 3) return `Finding your location took too long. Try again. ${pin}`;
  return `This browser couldn't work out where you are. On a computer that is usually a browser or Windows location setting. ${pin}`;
}

$('locate').addEventListener('click', () => {
  if (!navigator.geolocation) return alert(`This device does not offer location. ${locationProblem()}`);
  navigator.geolocation.getCurrentPosition(
    (pos) => setHome({ lat: pos.coords.latitude, lng: pos.coords.longitude }),
    (error) => alert(locationProblem(error)),
    { timeout: 15000, maximumAge: 300000 },
  );
});

$('alerts').addEventListener('click', async () => {
  if (!('PushManager' in window) || !('Notification' in window)) {
    return alert('To get alerts on iPhone, open this app in Safari, tap Share, then Add to Home Screen, and open it from there.');
  }
  // Ask first: iPhone only allows this straight from a tap.
  if (!alertsOn && (await Notification.requestPermission()) !== 'granted') {
    return alert('Notifications are blocked. Allow them for this app in your settings.');
  }
  $('alerts').disabled = true;
  try {
    if (alertsOn) await turnAlertsOff();
    else await turnAlertsOn();
    alertsOn = !alertsOn;
    store.set('alerts', alertsOn);
  } catch (error) {
    console.warn(error);
    alert("Couldn't change alerts. Check your connection and try again.");
  }
  $('alerts').disabled = false;
  showAlertState();
});

document.addEventListener('visibilitychange', () => { if (!document.hidden) load(); });
window.addEventListener('online', load);
setInterval(load, REFRESH_MS);
$('version').textContent = `Version ${VERSION}`;
showAlertState();
$('alerts').hidden = !ALERTS_URL;
updateAlerts();
if (fromSaved) render();
load();

if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(console.warn);
