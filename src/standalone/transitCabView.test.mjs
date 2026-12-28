import assert from 'node:assert/strict';
import test from 'node:test';
import {
  cockpitSubjectCandidate,
  cockpitSubjectFrame,
  cockpitSubjectHudView,
  cockpitSubjectProviders,
} from '../cockpitSubjectProviders.js';
import { setGroundPlace } from '../ui/groundPlaceStore.js';
import { cabViewFrame, createTransitCabView } from './transitCabView.js';

const bus = (more = {}) => ({
  key: 'feed:SF:8012',
  id: 'SF:8012',
  label: '8012',
  routeLabel: '5',
  mode: 'bus',
  selectedAtMs: 5,
  position: { latitude: 37.77, longitude: -122.41, groundHeightM: 12 },
  motion: {
    courseDeg: 90,
    reportedSpeedMps: 10,
    reportAgeMs: 20_000,
    shownBehindMs: 40_000,
    word: 'EN ROUTE',
    derivedSpeedMps: 9,
    feedStale: false,
  },
  provenance: { positionSource: 'gps' },
  feed: { name: 'Bay Area transit', attribution: '511.org' },
  ...more,
});

function fixture(vehicle = bus()) {
  let held = null;
  let selected = vehicle;
  const layer = {
    getSelectedVehicle: () => selected,
    getCockpitSubject: () => held,
    setCockpitSubject(key) {
      if (key === null) held = null;
      else if (selected?.key === key) held = selected;
      else return false;
      return true;
    },
  };
  const warnings = [];
  const [provider] = cockpitSubjectProviders(
    [createTransitCabView(() => layer)],
    { warn: (message) => warnings.push(message) },
  );
  return {
    provider,
    warnings,
    held: () => held,
    deselect: () => (selected = null),
  };
}

test('the Cockpit accepts the provider as written', () => {
  const { provider, warnings } = fixture();
  assert.deepEqual(warnings, []);
  assert.equal(provider.kind, 'transit-cab');
  assert.equal(provider.layerId, 'transit');
});

test('the selected vehicle can be entered, held, read and let go', () => {
  const { provider, held } = fixture();
  const candidate = cockpitSubjectCandidate(provider.candidate());
  assert.equal(candidate.id, 'feed:SF:8012');
  assert.equal(candidate.name, 'Bus 5 · 8012');
  assert.equal(provider.isEntryAllowed(candidate), true);
  assert.equal(provider.hold(candidate.id), true);
  const frame = cockpitSubjectFrame(provider.read(0, {}), candidate.id);
  assert.equal(frame.headingDeg, 90);
  assert.equal(frame.heightM, 12);
  assert.equal(frame.anchor, 'exact');
  // A ride starts from the roof view, looking a little down the street.
  assert.ok(frame.eye.upM > 10 && frame.eye.pitchDeg < 0);
  provider.release(candidate.id, { restore: true });
  assert.equal(held(), null);
  // Releasing again, or something it never held, changes nothing.
  provider.release(candidate.id, { restore: false });
  provider.release('other', { restore: false });
});

test('with nothing selected there is nothing to enter', () => {
  const { provider, deselect } = fixture();
  deselect();
  assert.equal(provider.candidate(), null);
  assert.equal(provider.hold('feed:SF:8012'), false);
  assert.equal(provider.read(0, {}), null);
});

test('the display names the vehicle and how fresh its position is', () => {
  const { provider } = fixture();
  provider.hold('feed:SF:8012');
  const hud = cockpitSubjectHudView(provider.hud());
  assert.equal(hud.title, 'Bus 5 · 8012');
  assert.equal(hud.meta.text, 'Reported 20 s ago');
  assert.ok(hud.speed.value > 0);
  assert.equal(hud.sources[0].text, '511.org');
  assert.equal(hud.banner, null);
});

test('an estimated train is said to be one', () => {
  const { provider } = fixture(
    bus({
      key: 'bart:1',
      mode: 'subway',
      routeLabel: 'Yellow Line',
      label: 'Estimated: to Antioch',
      provenance: { positionSource: 'schedule' },
      motion: { courseDeg: 10, derivedSpeedMps: 20, word: 'EN ROUTE' },
    }),
  );
  provider.hold('bart:1');
  const hud = cockpitSubjectHudView(provider.hud());
  assert.equal(hud.title, 'Metro Yellow Line');
  assert.equal(hud.meta.text, 'Estimated from predictions');
  assert.equal(hud.meta.tone, 'estimate');
  assert.equal(hud.speed.tag, 'EST');
  assert.equal(hud.readouts.find((row) => row.id === 'bound').value, 'Antioch');
});

test('a silent feed is said to be silent', () => {
  const { provider } = fixture(
    bus({ motion: { courseDeg: 90, feedStale: true } }),
  );
  provider.hold('feed:SF:8012');
  assert.equal(
    cockpitSubjectFrame(provider.read(0, {}), 'feed:SF:8012').stale,
    true,
  );
  assert.equal(cockpitSubjectHudView(provider.hud()).banner.tone, 'warning');
});

test('a stopped vehicle keeps the way it was facing, and reads zero', () => {
  let vehicle = bus();
  let held = null;
  const zones = [];
  const layer = {
    getSelectedVehicle: () => vehicle,
    getCockpitSubject: () => held,
    setCockpitSubject(key) {
      held = key === null ? null : vehicle;
      return true;
    },
  };
  const traffic = { setQuietZone: (zone) => zones.push(zone) };
  const [provider] = cockpitSubjectProviders([
    createTransitCabView(() => layer, { trafficLayer: () => traffic }),
  ]);
  provider.hold(vehicle.key);
  assert.equal(provider.read(0, {}).headingDeg, 90);
  // It stops, and its feed now reports north, as many do for a standing bus.
  vehicle = held = bus({
    motion: { courseDeg: 0, reportedSpeedMps: 4, word: 'STOPPED' },
  });
  const frame = provider.read(0, {});
  assert.equal(frame.headingDeg, 90);
  assert.equal(frame.speedMps, 0);
  assert.equal(cockpitSubjectHudView(provider.hud()).speed.value, 0);
  // The simulated cars are kept away while riding, and let back on leaving.
  assert.equal(zones.at(-1).radiusM, 250);
  provider.release(vehicle.key, { restore: true });
  assert.equal(zones.at(-1), null);
});

test('the driver seat is at driver height, level with the street', () => {
  const frame = cabViewFrame(bus(), null, 0);
  assert.ok(frame.eye.upM > 1 && frame.eye.upM < 4);
  assert.equal(frame.eye.pitchDeg, 0);
});

test('the display names the street the briefing found for this vehicle', () => {
  const { provider } = fixture();
  provider.hold('feed:SF:8012');
  setGroundPlace({
    id: 'feed:SF:8012',
    road: 'McAllister Street',
    neighbourhood: 'Civic Center',
  });
  const on = cockpitSubjectHudView(provider.hud()).readouts.find(
    (row) => row.id === 'street',
  );
  assert.equal(on.value, 'McAllister Street');
  assert.equal(on.detail, 'Civic Center');
  // Another vehicle's street is not this one's.
  setGroundPlace({ id: 'other', road: 'Elsewhere' });
  assert.equal(
    cockpitSubjectHudView(provider.hud()).readouts.some(
      (row) => row.id === 'street',
    ),
    false,
  );
  setGroundPlace(null);
});
