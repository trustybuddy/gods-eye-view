import assert from 'node:assert/strict';
import test from 'node:test';
import { getTransitFeed } from '../data/transitFeeds.js';
import { estimateVehicles, delaysByTrip } from '../data/transitEstimates.js';
import { createEstimateModel } from '../data/transitEstimates.js';
import { createTransitService } from './transitService.js';

const feed = getTransitFeed('bart-estimated');
const DAY = '2026-12-27';
// Noon minus 12 h in America/Los_Angeles (PST) on DAY, as epoch ms.
const ORIGIN = Date.parse(`${DAY}T08:00:00Z`);
const at = (sec) => ORIGIN + sec * 1000;

/** One run, A to B to C, a straight line north, leaving at 10:00. */
const rawSchedule = {
  version: 1,
  feedId: feed.id,
  builtAt: 'b',
  pathsBuiltAt: 'p',
  timezone: 'America/Los_Angeles',
  window: { from: DAY, to: DAY },
  routes: { 1: { type: 1, short: 'Yellow-S' } },
  stops: [
    { id: 'A', name: 'A', lat: 37.0, lon: -122 },
    { id: 'B', name: 'B', lat: 37.1, lon: -122 },
    { id: 'C', name: 'C', lat: 37.2, lon: -122 },
  ],
  patterns: [
    { shape: null, stops: [0, 1, 2], seq: [0, 1, 2], dist: [0, 1, 2] },
  ],
  profiles: [[0, 0, 600, 600, 1200, 1200]],
  services: { s: [DAY] },
  trips: {
    T1: {
      pattern: 0,
      profile: 0,
      startSec: 36000,
      route: '1',
      service: 's',
      headsign: 'C',
    },
    T2: { pattern: 0, profile: 0, startSec: 36000, route: '1', service: 's' },
  },
};

test('a predicted train is placed between its stations by the clock', () => {
  const model = createEstimateModel(rawSchedule, null);
  const delays = delaysByTrip([{ tripId: 'T1', relationship: 'SCHEDULED' }]);
  const [train, ...rest] = estimateVehicles(feed, model, delays, at(36300));
  assert.equal(rest.length, 0, 'T2 has no prediction and is not drawn');
  assert.equal(train.id, 'bart-estimated:T1');
  assert.ok(Math.abs(train.lat - 37.05) < 1e-4);
  assert.equal(train.estimated, true);
  assert.match(train.label, /^Estimated/);
  assert.equal(train.stopId, 'B');
});

test('a late prediction holds the train back', () => {
  const model = createEstimateModel(rawSchedule, null);
  const delays = delaysByTrip([
    { tripId: 'T1', relationship: 'SCHEDULED', delaySec: 300 },
  ]);
  const [train] = estimateVehicles(feed, model, delays, at(36300));
  assert.ok(train.lat < 37.01);
});

test('with no predictions nothing is drawn from the timetable', () => {
  const model = createEstimateModel(rawSchedule, null);
  assert.deepEqual(estimateVehicles(feed, model, {}, at(36300)), []);
});

test('an estimated feed without its packs is unavailable, not guessed', async () => {
  const warn = console.warn;
  console.warn = () => {};
  try {
    let asked = 0;
    const service = createTransitService({
      fetchImpl: async () => {
        asked += 1;
        return new Response(new Uint8Array());
      },
      loadEstimatePacks: async () => null,
    });
    const response = await service.handle({
      url: 'http://localhost/api/transit/vehicles/bart-estimated',
      method: 'GET',
    });
    assert.equal(response.status, 503);
    assert.equal(asked, 0);
    service.close();
  } finally {
    console.warn = warn;
  }
});

test('the service answers an estimated feed in the vehicle snapshot shape', async () => {
  const service = createTransitService({
    // An empty FeedMessage: no predictions, so no trains, but a real answer.
    fetchImpl: async () => new Response(new Uint8Array()),
    loadEstimatePacks: async () => ({
      stamp: '1',
      schedule: async () => ({
        ...rawSchedule,
        window: { from: DAY, to: '2999-01-01' },
        services: { s: [DAY, '2999-01-01'] },
      }),
      paths: async () => null,
    }),
  });
  const response = await service.handle({
    url: 'http://localhost/api/transit/vehicles/bart-estimated',
    method: 'GET',
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.feedId, 'bart-estimated');
  assert.equal(body.estimated, true);
  assert.deepEqual(body.vehicles, []);
  service.close();
});

test('an estimated feed serves its path pack, and no other feed does', async () => {
  const pack = { version: 1, feedId: 'bart-estimated', shapes: [], dist: [] };
  const service = createTransitService({
    fetchImpl: async () => new Response(new Uint8Array()),
    loadEstimatePacks: async () => ({
      stamp: '1',
      schedule: async () => rawSchedule,
      paths: async () => pack,
    }),
  });
  const ask = (path) =>
    service.handle({
      url: `http://localhost/api/transit/${path}`,
      method: 'GET',
    });
  const got = await ask('paths/bart-estimated');
  assert.equal(got.status, 200);
  assert.deepEqual(await got.json(), pack);
  assert.equal((await ask('paths/scmetro-santa-cruz')).status, 404);
  service.close();
});

test('an estimated feed serves its stations, one per name', async () => {
  const service = createTransitService({
    fetchImpl: async () => new Response(new Uint8Array()),
    loadEstimatePacks: async () => ({
      stamp: '1',
      schedule: async () => ({
        stops: [
          { id: 'A-1', name: 'Ashby', lat: 37.85, lon: -122.27 },
          { id: 'A-2', name: 'Ashby', lat: 37.87, lon: -122.27 },
          { id: 'B', name: 'Bay Fair', lat: 37.7, lon: -122.13 },
          { id: 'X', name: '', lat: 1, lon: 1 },
        ],
      }),
      paths: async () => null,
    }),
  });
  const got = await service.handle({
    url: 'http://localhost/api/transit/stations/bart-estimated',
    method: 'GET',
  });
  assert.equal(got.status, 200);
  assert.deepEqual((await got.json()).stations, [
    { name: 'Ashby', lat: 37.86, lon: -122.27 },
    { name: 'Bay Fair', lat: 37.7, lon: -122.13 },
  ]);
  service.close();
});
