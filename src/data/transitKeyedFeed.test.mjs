import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeVehiclePositions } from './gtfsRealtime.js';
import { transitRequestUrl } from './transitProxy.js';
import {
  getTransitFeed,
  publicTransitCatalog,
  transitModeFor,
  transitRouteLabel,
} from './transitFeeds.js';

const feed = getTransitFeed('bay511-sf-bay-area');

test('a keyed feed gets its key from the environment, on the request only', () => {
  assert.ok(!feed.url.includes('api_key'));
  assert.equal(
    transitRequestUrl(feed, { BAY511_API_KEY: ' secret ' }),
    'https://api.511.org/Transit/VehiclePositions?agency=RG&api_key=secret',
  );
  assert.ok(!JSON.stringify(publicTransitCatalog()).includes('api.511.org'));
});

test('a keyed feed with no key is not asked for', () => {
  assert.throws(() => transitRequestUrl(feed, {}), /BAY511_API_KEY is not set/);
  assert.throws(() => transitRequestUrl(feed, { BAY511_API_KEY: '  ' }));
});

test('a keyless feed is asked for at its registered address', () => {
  const metro = getTransitFeed('scmetro-santa-cruz');
  assert.equal(transitRequestUrl(metro, {}), metro.url);
});

test('511 stays inside 60 requests an hour', () => {
  assert.ok(feed.refreshMs >= 60_000);
});

test('511 vehicles are named by operator, and unrouted ones are dropped', () => {
  const at = { lat: 37.7, lon: -122.4 };
  assert.equal(
    feed.vehicleKey({ id: '1524', routeId: 'AC:51A', ...at }),
    'AC:1524',
  );
  assert.equal(
    feed.vehicleKey({ id: '1524', routeId: 'CC:314', ...at }),
    'CC:1524',
  );
  assert.equal(feed.vehicleKey({ id: '1524', routeId: null, ...at }), null);
});

test('511 routes carry their mode and the label a rider reads', () => {
  assert.equal(transitModeFor(feed, 'SF:38R'), 'bus');
  assert.equal(transitModeFor(feed, 'SF:N'), 'tram');
  assert.equal(transitModeFor(feed, 'SF:PH'), 'cable_tram');
  assert.equal(transitModeFor(feed, 'SC:Blue Line'), 'tram');
  assert.equal(transitModeFor(feed, 'CT:Local Weekend'), 'rail');
  assert.equal(transitModeFor(feed, 'SB:OA'), 'ferry');
  assert.equal(transitRouteLabel(feed, 'SF:38R'), '38R');
});

test('decoding without a vehicle key is unchanged', () => {
  const empty = decodeVehiclePositions(new Uint8Array());
  assert.deepEqual(empty.vehicles, []);
});
