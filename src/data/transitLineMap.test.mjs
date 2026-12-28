import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LINE_MAP_MAX_SPACING_M,
  LINE_MAP_MIN_SPACING_M,
  buildTransitLineMap,
  lineMapSpacingM,
  transitLineMapCoords,
} from './transitLineMap.js';
import { getTransitFeed, transitRouteColor } from './transitFeeds.js';

/** Two lines share a north-south track for 0.1 degrees; B then turns east. */
const pack = {
  shapes: [
    [37.0, -122, 37.2, -122],
    [37.0, -122, 37.1, -122, 37.1, -121.9],
  ],
  routes: { a: [0], b: [1] },
};
const lineOf = (routeId) =>
  routeId === 'a'
    ? { key: 'A', color: '#ff0000' }
    : routeId === 'b'
      ? { key: 'B', color: '#0000ff' }
      : null;
const M_PER_DEG_LON = 111_320 * Math.cos((37.1 * Math.PI) / 180);

test('lines that share a track are laid side by side, a spacing apart', () => {
  const map = buildTransitLineMap(pack, lineOf, ['A', 'B']);
  const [a, b] = transitLineMapCoords(map, 100);
  assert.equal(a.key, 'A');
  assert.equal(b.key, 'B');
  // Mid shared track (lat 37.05): the two are 100 m apart, either side of it.
  const lonAt = (run, lat) => {
    let best = 0;
    for (let i = 0; i < run.coords.length; i += 2)
      if (Math.abs(run.coords[i] - lat) < Math.abs(run.coords[best] - lat))
        best = i;
    return run.coords[best + 1];
  };
  const gap = (lonAt(a, 37.05) - lonAt(b, 37.05)) * M_PER_DEG_LON;
  assert.ok(Math.abs(Math.abs(gap) - 100) < 2, `gap ${gap}`);
  const middle =
    ((lonAt(a, 37.05) + lonAt(b, 37.05)) / 2 + 122) * M_PER_DEG_LON;
  assert.ok(Math.abs(middle) < 2, `middle ${middle}`);
});

test('a line alone on its track is drawn on the track', () => {
  const map = buildTransitLineMap(pack, lineOf, ['A', 'B']);
  const [a] = transitLineMapCoords(map, 100);
  const last = a.coords.length - 2;
  assert.ok(Math.abs(a.coords[last] - 37.2) < 1e-6);
  assert.ok(Math.abs((a.coords[last + 1] + 122) * M_PER_DEG_LON) < 1);
});

test('a route with no line is left off the map', () => {
  const map = buildTransitLineMap(pack, (id) =>
    id === 'a' ? lineOf(id) : null,
  );
  assert.deepEqual(
    map.lines.map((line) => line.key),
    ['A'],
  );
  const [a] = transitLineMapCoords(map, 100);
  assert.ok(Math.abs((a.coords[1] + 122) * M_PER_DEG_LON) < 1);
});

test('the spacing follows the camera, in steps, within its bounds', () => {
  assert.equal(lineMapSpacingM(100), LINE_MAP_MIN_SPACING_M);
  assert.equal(lineMapSpacingM(Infinity), LINE_MAP_MIN_SPACING_M);
  assert.equal(lineMapSpacingM(1e9), LINE_MAP_MAX_SPACING_M);
  assert.ok(lineMapSpacingM(40_000) > lineMapSpacingM(10_000));
  assert.equal(lineMapSpacingM(20_000), lineMapSpacingM(20_500));
});

test('BART names its lines and their colours; other feeds name none', () => {
  const bart = getTransitFeed('bart-estimated');
  assert.equal(transitRouteColor(bart, '1'), '#FFFF33');
  assert.equal(transitRouteColor(bart, '2'), '#FFFF33');
  assert.equal(transitRouteColor(bart, '12'), '#0099CC');
  assert.equal(transitRouteColor(bart, 'BB-A'), null);
  assert.equal(
    transitRouteColor(getTransitFeed('scmetro-santa-cruz'), '1'),
    null,
  );
});
