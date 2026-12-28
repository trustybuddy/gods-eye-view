import assert from 'node:assert/strict';
import test from 'node:test';
import { ROAD_MAX_VIA, createRoadPaths } from './transitRoadPaths.js';

/** An L: 1.1 km north up a street, then 0.9 km east along another. */
const pack = {
  version: 1,
  feedId: 'test',
  shapes: [[37.0, -122.0, 37.01, -122.0, 37.01, -121.99]],
  dist: [[0, 1113.2, 2002.3]],
  trips: { T: 0 },
  routes: { R: [0] },
};
const bus = (lat, lon, timestamp, more = {}) => ({
  id: 'bus',
  lat,
  lon,
  timestamp,
  tripId: 'T',
  routeId: 'R',
  ...more,
});

test('a bus that turned a corner between reports is given the corner', () => {
  const roads = createRoadPaths(pack);
  const [first] = roads.annotate([bus(37.008, -122.0, 1000)]);
  assert.equal(first.via, undefined, 'nothing to join the first report to');
  const [second] = roads.annotate([bus(37.01, -121.997, 1060)]);
  assert.equal(second.viaFrom, 1000);
  assert.deepEqual(
    second.via.map(([lat, lon]) => [lat, lon]),
    [[37.01, -122]],
  );
  const [, , at] = second.via[0];
  assert.ok(at > 1000 && at < 1060);
});

test('a bus off its route, gone backwards or jumped moves straight', () => {
  const start = bus(37.008, -122.0, 1000);
  const cases = {
    'off its route': bus(37.012, -121.997, 1060),
    backwards: bus(37.004, -122.0, 1060),
    'too fast': bus(37.01, -121.991, 1010),
    'too long after': bus(37.01, -121.997, 1000 + 600),
    'the same report again': bus(37.008, -122.0, 1000),
  };
  for (const [name, next] of Object.entries(cases)) {
    const roads = createRoadPaths(pack);
    roads.annotate([start]);
    assert.equal(roads.annotate([next])[0].via, undefined, name);
  }
});

test('a vehicle on no trip is matched through its route, or not at all', () => {
  const roads = createRoadPaths(pack);
  roads.annotate([bus(37.008, -122.0, 1000, { tripId: null })]);
  const [byRoute] = roads.annotate([
    bus(37.01, -121.997, 1060, { tripId: null }),
  ]);
  assert.equal(byRoute.via.length, 1);
  const none = createRoadPaths(pack);
  none.annotate([bus(37.008, -122.0, 1000, { tripId: null, routeId: null })]);
  const [unmatched] = none.annotate([
    bus(37.01, -121.997, 1060, { tripId: null, routeId: null }),
  ]);
  assert.equal(unmatched.via, undefined);
});

test('a long move is handed over as a bounded number of points', () => {
  const coords = [];
  const dist = [];
  for (let i = 0; i <= 100; i++) {
    coords.push(37 + i * 0.0001, -122);
    dist.push(i * 11.132);
  }
  const roads = createRoadPaths({ ...pack, shapes: [coords], dist: [dist] });
  roads.annotate([bus(37.0005, -122, 1000)]);
  const [moved] = roads.annotate([bus(37.009, -122, 1060)]);
  assert.equal(moved.via.length, ROAD_MAX_VIA);
  const times = moved.via.map((point) => point[2]);
  assert.deepEqual(
    times,
    [...times].sort((a, b) => a - b),
  );
});

test('a vehicle that leaves the feed is forgotten', () => {
  const roads = createRoadPaths(pack);
  roads.annotate([bus(37.008, -122.0, 1000)]);
  assert.equal(roads.size(), 1);
  roads.annotate([]);
  assert.equal(roads.size(), 0);
});
