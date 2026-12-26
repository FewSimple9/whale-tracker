'use strict';

// Loads the real app.js with a stand-in page and map, so no build step or packages are needed.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = (file) => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');

// Accepts any property access or call, which is enough for the Leaflet and DOM setup code.
function anything() {
  const stub = new Proxy(function () {}, {
    get: (target, key) => {
      if (key === 'then') return undefined;
      if (key === Symbol.toPrimitive) return () => '';
      if (!(key in target) || key === 'name') target[key] = anything();
      return target[key];
    },
    set: (target, key, value) => { Reflect.defineProperty(target, key, { value, writable: true, configurable: true }); return true; },
    apply: () => anything(),
  });
  return stub;
}

const elements = {};
const app = vm.createContext({
  L: anything(),
  document: {
    getElementById: (id) => (elements[id] ??= anything()),
    createElement: () => anything(),
    addEventListener: () => {},
  },
  window: { addEventListener: () => {} },
  navigator: {},
  localStorage: { getItem: () => null, setItem: () => {} },
  fetch: () => new Promise(() => {}), // never answers, so tests stay offline
  setInterval: () => {},
  console,
});
vm.runInContext(read('app.js'), app);

const TACOMA = { lat: 47.2529, lng: -122.4443 };
const SEATTLE = { lat: 47.6062, lng: -122.3321 };
const raw = (extra) => ({
  entry_id: 'a1', created: '2026-03-04 05:06:07', latitude: '47.3', longitude: '-122.4', type: 'Orca', ...extra,
});

test('reads a report and treats its time as UTC', () => {
  const s = app.parse(raw({ no_sighted: '4', data_source_entity: 'Orca Network', ssemmi_id: 'x.9' }));
  assert.strictEqual(s.time.toISOString(), '2026-03-04T05:06:07.000Z');
  assert.deepStrictEqual(
    [s.id, s.lat, s.lng, s.count, s.kind, s.provider, s.ref],
    ['a1', 47.3, -122.4, 4, 'orca', 'Orca Network', 'x.9'],
  );
});

test('skips reports with a bad time or position', () => {
  assert.strictEqual(app.parse(raw({ created: 'yesterday' })), null);
  assert.strictEqual(app.parse(raw({ latitude: 'north' })), null);
});

test('names an unspecified report as orca when the note does', () => {
  assert.strictEqual(app.parse(raw({ type: 'Unspecified', data_source_comments: 'Two orcas heading north' })).type, 'Orca');
  assert.strictEqual(app.parse(raw({ type: 'Unspecified', data_source_comments: 'A spout' })).type, 'Unspecified');
});

test('groups species', () => {
  const cases = {
    'Southern Resident Killer Whale': 'srkw', 'Killer Whale': 'orca', Orca: 'orca',
    'Gray Whale': 'gray', 'Grey whale': 'gray', Humpback: 'humpback', 'Minke Whale': 'other',
  };
  for (const [type, kind] of Object.entries(cases)) assert.strictEqual(app.kindOf(type), kind, type);
});

test('measures distance in miles', () => {
  assert.strictEqual(app.milesBetween(TACOMA, TACOMA), 0);
  const miles = app.milesBetween(TACOMA, SEATTLE);
  assert.ok(miles > 24.5 && miles < 25.5, `Tacoma to Seattle was ${miles}`);
});

test('filters by age and distance, newest first', () => {
  const now = Date.UTC(2026, 2, 4, 12);
  const report = (id, hoursOld, spot) => ({ id, time: new Date(now - hoursOld * 3600000), ...spot });
  const list = [report('old', 25, TACOMA), report('far', 1, SEATTLE), report('edge', 24, TACOMA), report('new', 2, TACOMA)];
  const ids = (hours, radius) => Array.from(app.filterReports(list, hours, radius, TACOMA, now), (s) => s.id);
  assert.deepStrictEqual(ids(24, 10), ['new', 'edge']);
  assert.deepStrictEqual(ids(24, 50), ['far', 'new', 'edge']);
  assert.deepStrictEqual(ids(168, 0), ['far', 'new', 'edge', 'old']); // 0 means any distance
});

test('shows the version on the page and keeps the cache name in step', () => {
  const version = vm.runInContext('VERSION', app);
  assert.match(version, /^\d+\.\d+(\.\d+)?$/);
  assert.strictEqual(elements.version.textContent, `Version ${version}`);
  assert.match(read('index.html'), /id="version"/);
  assert.ok(read('sw.js').includes(`'whale-tracker-v${version}'`), 'sw.js cache name does not match VERSION');
});

test('has no Alerts button until an alerts service is set', () => {
  assert.strictEqual(elements.alerts.hidden, !vm.runInContext('ALERTS_URL', app));
});
