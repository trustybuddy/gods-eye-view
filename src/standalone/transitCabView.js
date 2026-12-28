/**
 * @module standalone/transitCabView
 * @description The Cockpit's cab view for the Transit layer: a subject
 * provider (src/cockpitSubjectProviders.js) that rides the selected bus,
 * tram, train or ferry.
 *
 * The Transit layer already does the vehicle's side of it
 * (src/layers/transit/cockpitSubject.js): it names the selected vehicle,
 * holds one for a first-person view and reads it back as a snapshot each
 * frame. This only passes that on in the Cockpit's words: who can be
 * entered, where the eye is, and what the heads-up display says. It moves
 * nothing itself, so the view is exactly as smooth as the layer's playback
 * of that vehicle, and as late: the layer shows a vehicle a little behind
 * its newest report so it never has to guess ahead.
 *
 * A position the server estimated (BART) is said to be one, on the display
 * as on the globe.
 */

import { groundPlaceOf } from '../ui/groundPlaceStore.js';

const KIND = 'transit-cab';

/**
 * The roof view: Google's 3D city is built from the air and is a blur of
 * lumps from a driver's seat, so the view opens from above the vehicle,
 * looking a little down the street, where the blocks ahead can be told
 * apart. R, or the button, drops to the driver's seat and back.
 */
const ROOF_EYE = Object.freeze({ upM: 14, forwardM: 0, pitchDeg: -9 });
/** Moving between the two seats takes this long (ms). */
const SEAT_CHANGE_MS = 700;

/** Where the eye sits, by mode: metres above the floor and ahead of centre. */
const EYE = Object.freeze({
  bus: { upM: 2.4, forwardM: 4 },
  trolleybus: { upM: 2.4, forwardM: 4 },
  tram: { upM: 2.8, forwardM: 6 },
  cable_tram: { upM: 2.2, forwardM: 2 },
  subway: { upM: 3, forwardM: 8 },
  monorail: { upM: 3, forwardM: 8 },
  rail: { upM: 3.4, forwardM: 8 },
  funicular: { upM: 2.6, forwardM: 3 },
  aerial_lift: { upM: 2, forwardM: 0 },
  ferry: { upM: 8, forwardM: 6 },
});
const DEFAULT_EYE = Object.freeze({ upM: 2.6, forwardM: 3 });

const MODE_NAME = Object.freeze({
  bus: 'Bus',
  trolleybus: 'Trolleybus',
  tram: 'Tram',
  cable_tram: 'Cable car',
  subway: 'Metro',
  monorail: 'Monorail',
  rail: 'Train',
  funicular: 'Funicular',
  aerial_lift: 'Aerial lift',
  ferry: 'Ferry',
});
const MODE_ICON = Object.freeze({
  bus: 'directions_bus',
  trolleybus: 'directions_bus',
  tram: 'tram',
  cable_tram: 'tram',
  subway: 'subway',
  monorail: 'subway',
  rail: 'train',
  ferry: 'directions_boat',
});

/** Miles an hour where the page reads US English, else kilometres. */
function speedUnit() {
  const language = globalThis.document?.documentElement?.lang || '';
  return /^en-US\b/i.test(language || globalThis.navigator?.language || '')
    ? { unit: 'mph', perMps: 2.236936 }
    : { unit: 'km/h', perMps: 3.6 };
}

const estimated = (vehicle) =>
  vehicle?.provenance?.positionSource === 'schedule';

/** What the vehicle is called: its route, else its kind, then its number. */
export function cabViewTitle(vehicle) {
  const kind = MODE_NAME[vehicle.mode] || 'Vehicle';
  const route = vehicle.routeLabel ? `${kind} ${vehicle.routeLabel}` : kind;
  // The fleet number: a merged feed's id leads with its operator (`GG:1908`).
  const number = estimated(vehicle)
    ? ''
    : String(vehicle.label || vehicle.id || '').replace(/^[^:]+:/, '');
  return number && number !== vehicle.routeLabel
    ? `${route} · ${number}`
    : route;
}

/** Whether the layer is moving the vehicle now (its word for it). */
const enRoute = (vehicle) => vehicle?.motion?.word === 'EN ROUTE';

/**
 * How fast the vehicle is going as the view shows it. The layer plays a
 * vehicle back a little behind its reports, so the speed of the stretch it
 * is drawing is the one that agrees with the picture; a report's own speed
 * may be a minute newer, or older. Stopped or waiting, it is not moving.
 */
function speedOf(vehicle) {
  const motion = vehicle.motion ?? {};
  if (!enRoute(vehicle)) return { mps: motion.word ? 0 : null, tag: '' };
  if (Number.isFinite(motion.derivedSpeedMps))
    return { mps: motion.derivedSpeedMps, tag: 'EST' };
  if (Number.isFinite(motion.reportedSpeedMps))
    return { mps: motion.reportedSpeedMps, tag: '' };
  return { mps: null, tag: '' };
}

/** Simulated cars are kept this far from the cab (m). */
export const CAB_VIEW_QUIET_RADIUS_M = 250;

function ageText(vehicle) {
  if (estimated(vehicle)) return 'Estimated from predictions';
  const ageMs = vehicle.motion?.reportAgeMs;
  if (!Number.isFinite(ageMs)) return 'No report time';
  const seconds = Math.round(ageMs / 1000);
  return seconds < 90
    ? `Reported ${seconds} s ago`
    : `Reported ${Math.floor(seconds / 60)} min ago`;
}

/**
 * The frame the camera is placed from, or null when the vehicle has gone.
 * @param {object|null} vehicle A Transit layer snapshot.
 */
export function cabViewFrame(vehicle, heldHeading = null, roof = 0) {
  if (!vehicle?.position) return null;
  const motion = vehicle.motion ?? {};
  // The way it is travelling as drawn, which follows its street; a vehicle
  // standing still keeps the way it was facing (`heldHeading`), since many
  // feeds report north for one that is not moving.
  const moving =
    motion.segmentCourseDeg ?? motion.courseDeg ?? motion.reportedBearingDeg;
  const heading =
    !enRoute(vehicle) && Number.isFinite(heldHeading) ? heldHeading : moving;
  const eye = EYE[vehicle.mode] ?? DEFAULT_EYE;
  return {
    id: vehicle.key,
    name: cabViewTitle(vehicle),
    latitude: vehicle.position.latitude,
    longitude: vehicle.position.longitude,
    // Null while the floor under it is not known: the eye then stands on
    // the Cockpit's own floor.
    heightM: vehicle.position.groundHeightM,
    headingDeg: heading,
    courseDeg: heading,
    speedMps: speedOf(vehicle).mps,
    stale: motion.feedStale === true,
    groundClamp: true,
    // The layer already moves the vehicle smoothly between reports; the
    // camera sits on it and does not run ahead on its own.
    anchor: 'exact',
    // `roof` runs from 0, the driver's seat, to 1, the roof view.
    eye: {
      upM: eye.upM + (ROOF_EYE.upM - eye.upM) * roof,
      forwardM: eye.forwardM + (ROOF_EYE.forwardM - eye.forwardM) * roof,
      pitchDeg: ROOF_EYE.pitchDeg * roof || 0,
      minClearanceM: 1.5,
    },
  };
}

/**
 * The heads-up display's view model.
 * @param {object|null} vehicle A Transit layer snapshot.
 */
export function cabViewHud(vehicle) {
  if (!vehicle) return null;
  const { unit, perMps } = speedUnit();
  const speed = speedOf(vehicle);
  const guess = estimated(vehicle);
  const readouts = [];
  if (vehicle.routeLabel)
    readouts.push({ id: 'route', label: 'Route', value: vehicle.routeLabel });
  // The street it is on, as the briefing's place line last read it.
  const place = groundPlaceOf(vehicle.key);
  if (place?.road || place?.neighbourhood)
    readouts.push({
      id: 'street',
      label: 'On',
      value: place.road || place.neighbourhood,
      detail: place.road ? place.neighbourhood || '' : '',
    });
  // An estimated train's label is where it is bound.
  if (guess && vehicle.label)
    readouts.push({
      id: 'bound',
      label: 'Bound',
      value: vehicle.label.replace(/^Estimated: to /, ''),
    });
  if (vehicle.motion?.word)
    readouts.push({ id: 'state', label: 'Now', value: vehicle.motion.word });
  const behind = vehicle.motion?.shownBehindMs;
  if (Number.isFinite(behind) && !guess)
    readouts.push({
      id: 'behind',
      label: 'Shown',
      value: `${Math.round(behind / 1000)} s behind`,
      tone: 'muted',
    });
  return {
    kicker: 'Cab view',
    title: cabViewTitle(vehicle),
    meta: { text: ageText(vehicle), tone: guess ? 'estimate' : 'normal' },
    speed: {
      value: speed.mps === null ? null : Math.round(speed.mps * perMps),
      unit,
      tag: guess ? 'EST' : speed.tag,
      tone: guess || speed.tag ? 'estimate' : 'live',
    },
    readouts,
    sources: vehicle.feed
      ? [
          {
            id: 'feed',
            label: 'Source',
            text: vehicle.feed.attribution || vehicle.feed.name || '',
            tone: 'muted',
          },
        ]
      : [],
    banner:
      vehicle.motion?.feedStale === true
        ? {
            title: 'Feed not answering',
            detail: 'The view holds the last position it was given.',
            tone: 'warning',
          }
        : null,
  };
}

/**
 * @param {() => object|null|undefined} transitLayer The Transit layer, read
 *   when needed: it is made after the controls that register this provider.
 * @returns {object} A Cockpit subject provider.
 */
export function createTransitCabView(transitLayer, { trafficLayer } = {}) {
  const read = (source) => {
    try {
      return source?.() ?? null;
    } catch {
      return null;
    }
  };
  const layer = () => read(transitLayer);
  /** The way the held vehicle last faced while it was moving. */
  let heldHeading = null;
  /** The seat: the roof view (true) or the driver's, and when it changed. */
  let onRoof = true;
  let seatChangedAt = -Infinity;
  let seatControls = null;
  /** 0 at the driver's seat, 1 on the roof, eased while changing. */
  const roofNow = () => {
    const t = Math.min(1, (performance.now() - seatChangedAt) / SEAT_CHANGE_MS);
    const eased = t * t * (3 - 2 * t);
    return onRoof ? eased : 1 - eased;
  };
  const changeSeat = () => {
    onRoof = !onRoof;
    seatChangedAt = performance.now();
    if (seatControls) seatControls.label(onRoof);
  };
  /** R and a button change seats while a vehicle is ridden. */
  const showSeatControls = () => {
    const doc = globalThis.document;
    if (!doc?.body || seatControls) return;
    const onKey = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || event.repeat)
        return;
      if (event.target?.matches?.('select, input, textarea')) return;
      if (event.key.toLowerCase() !== 'r') return;
      event.preventDefault();
      changeSeat();
    };
    const button = doc.createElement('button');
    button.type = 'button';
    button.id = 'cab-view-seat';
    button.style.cssText =
      // Beside the Cockpit's own Reset and Exit buttons, clear of the HUD.
      'position:fixed;left:calc(50% + 96px);bottom:46px;z-index:60;' +
      'padding:8px 14px;white-space:nowrap;' +
      'border-radius:999px;border:1px solid rgba(120,220,255,.45);' +
      'background:rgba(8,14,20,.82);color:#cfefff;cursor:pointer;' +
      'font:600 11px/1 ui-monospace,SFMono-Regular,Menlo,monospace;' +
      'letter-spacing:.14em;text-transform:uppercase';
    const label = (roof) => {
      button.textContent = roof ? 'Driver seat (R)' : 'Roof view (R)';
      button.setAttribute(
        'aria-label',
        roof ? 'Move to the driver seat' : 'Move to the roof view',
      );
    };
    label(onRoof);
    button.addEventListener('click', changeSeat);
    doc.addEventListener('keydown', onKey, true);
    doc.body.appendChild(button);
    seatControls = {
      label,
      remove() {
        doc.removeEventListener('keydown', onKey, true);
        button.remove();
      },
    };
  };
  const hideSeatControls = () => {
    seatControls?.remove();
    seatControls = null;
  };
  /** Keep the simulated cars away from the cab, or let them back (null). */
  const quiet = (frame) => {
    try {
      read(trafficLayer)?.setQuietZone?.(
        frame
          ? {
              latitude: frame.latitude,
              longitude: frame.longitude,
              radiusM: CAB_VIEW_QUIET_RADIUS_M,
            }
          : null,
      );
    } catch {
      // The traffic layer's own trouble never ends a cab view.
    }
  };
  const faceOf = (vehicle) => ({
    icon: MODE_ICON[vehicle?.mode] || 'directions_bus',
    label: 'Cab view',
  });
  return {
    kind: KIND,
    layerId: 'transit',
    priority: 0,
    entryFace: { icon: 'directions_bus', label: 'Cab view' },
    labels: {
      view: 'Cab view',
      exit: 'Leave the cab view',
      exitText: 'Exit cab',
      kicker: 'Cab view',
    },
    look: { restPitchDeg: -3, aheadLabel: 'Look ahead' },
    candidate() {
      const vehicle = layer()?.getSelectedVehicle?.();
      if (!vehicle) return null;
      return {
        id: vehicle.key,
        name: cabViewTitle(vehicle),
        face: faceOf(vehicle),
        selectedAt: vehicle.selectedAtMs,
      };
    },
    isEntryAllowed(candidate) {
      // Only a vehicle the user has selected; a held one is already ridden.
      const vehicle = layer()?.getSelectedVehicle?.();
      return Boolean(vehicle && vehicle.key === candidate?.id);
    },
    hold(id) {
      heldHeading = null;
      const held = layer()?.setCockpitSubject?.(id) === true;
      if (held) {
        // Every ride starts from the roof view.
        onRoof = true;
        seatChangedAt = -Infinity;
        showSeatControls();
      }
      return held;
    },
    read() {
      const vehicle = layer()?.getCockpitSubject?.() ?? null;
      const frame = cabViewFrame(vehicle, heldHeading, roofNow());
      if (frame && enRoute(vehicle) && Number.isFinite(frame.headingDeg))
        heldHeading = frame.headingDeg;
      quiet(frame);
      return frame;
    },
    hud() {
      return cabViewHud(layer()?.getCockpitSubject?.() ?? null);
    },
    release(id) {
      hideSeatControls();
      quiet(null);
      heldHeading = null;
      const transit = layer();
      // Harmless for a vehicle it does not hold, as the Cockpit requires.
      if (transit?.getCockpitSubject?.()?.key === id)
        transit.setCockpitSubject(null);
    },
  };
}
