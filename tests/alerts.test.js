'use strict';

const test = require('node:test');
const assert = require('node:assert');
const alerts = require('../alerts/check.js');

const NOW = Date.UTC(2026, 2, 4, 12);
const stamp = (hoursOld) => new Date(NOW - hoursOld * 3600000).toISOString().slice(0, 19).replace('T', ' ');
const raw = (id, hoursOld = 1, extra = {}) => ({
  entry_id: id, created: stamp(hoursOld), latitude: '47.26', longitude: '-122.44', type: 'Orca', ...extra,
});
const SEATTLE = { latitude: '47.6062', longitude: '-122.3321' };
const ENV = { NTFY_TOPIC: 'secret-topic' };

// Stands in for Acartia and ntfy, remembering what was published.
function network(sightings, { historyStatus = 200 } = {}) {
  const published = [];
  global.fetch = async (url, options = {}) => {
    if (options.method === 'POST') {
      published.push(JSON.parse(options.body));
      return new Response('{}');
    }
    if (url.includes('acartia')) return Response.json(sightings);
    return new Response(published.map((m) => JSON.stringify(m)).join('\n'), { status: historyStatus });
  };
  return published;
}

const realFetch = global.fetch;
test.afterEach(() => { global.fetch = realFetch; });

test('alerts once for a new report nearby', async () => {
  const published = network([raw('near'), raw('old', 4), raw('far', 1, SEATTLE)]);
  assert.strictEqual(await alerts.run(ENV, NOW), 'Checked 3 reports. Sent 1 alert.');
  assert.strictEqual(await alerts.run(ENV, NOW), 'Checked 3 reports. Sent 0 alerts.');
  assert.strictEqual(published.length, 1);
  assert.strictEqual(published[0].topic, 'secret-topic');
  assert.strictEqual(published[0].title, 'Orca 0.5 mi away');
  assert.match(published[0].click, /#report=near$/);
  assert.match(published[0].message, /^60 min ago\..*\nSource: Unknown via Acartia \(CC BY 4\.0\)$/s);
});

test('sends at most three at a time, newest last', async () => {
  const published = network([raw('a', 0.4), raw('b', 0.1), raw('c', 0.3), raw('d', 0.2)]);
  await alerts.run(ENV, NOW);
  assert.deepStrictEqual(published.map((m) => m.click.split('=')[1]), ['c', 'd', 'b']);
});

test('uses 10 miles of Tacoma unless told otherwise', async () => {
  assert.deepStrictEqual(alerts.settings({ ALERT_MILES: '', ALERT_LAT: '' }).home, { lat: 47.2529, lng: -122.4443 });
  assert.strictEqual(alerts.settings({}).miles, 10);
  const published = network([raw('far', 1, SEATTLE)]);
  await alerts.run({ ...ENV, ALERT_MILES: '50' }, NOW);
  assert.strictEqual(published.length, 1);
  assert.throws(() => alerts.settings({ ALERT_MILES: 'ten' }), /ALERT_MILES is not a number/);
});

test('does nothing until a topic is set', async () => {
  global.fetch = () => assert.fail('should not use the network');
  assert.match(await alerts.run({}, NOW), /not set up/);
});

test('can send a test alert', async () => {
  const published = network([]);
  await alerts.run({ ...ENV, ALERT_TEST: 'true' }, NOW);
  assert.strictEqual(published[0].title, 'Whale alerts are working');
});

test('sends nothing, and hides the topic, when the sent list cannot be read', async () => {
  const published = network([raw('near')], { historyStatus: 429 });
  await assert.rejects(alerts.run(ENV, NOW), (error) => /HTTP 429/.test(error.message) && !error.message.includes('secret-topic'));
  assert.strictEqual(published.length, 0);
});
