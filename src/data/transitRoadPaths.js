/**
 * @module transitRoadPaths
 * @description The street between two reports of a vehicle, from its feed's
 * path pack (scripts/build-rail-paths.mjs): where a vehicle's last report and
 * its new one both lie on its trip's shape, and it has moved forward along it
 * by a believable distance, the points of the shape between the two, each
 * with the time the vehicle would have passed it at an even speed.
 *
 * The Transit layer plays those points back ahead of the new report, so a bus
 * that reports once a minute goes round the corner instead of across the
 * block. They are the operator's published route, not where the bus was seen:
 * a vehicle off its route, on no trip, gone backwards or jumped gets none and
 * moves in a straight line, as it does without a pack.
 *
 * Pure: no I/O. One instance keeps each vehicle's last report between calls.
 */

import { createRailPathPack, pointAtS, projectOnPath } from './railPaths.js';
import { approxDistanceM } from './approxDistance.js';

/** A report this far from a shape is not on it (m). */
export const ROAD_MAX_OFFSET_M = 35;
/** Reports further apart than this are not joined (s). */
export const ROAD_MAX_GAP_S = 180;
/** A move shorter than this needs no street (m). */
const ROAD_MIN_MOVE_M = 25;
/** Fastest a vehicle is taken to go along its shape (m/s): 126 km/h. */
const ROAD_MAX_SPEED_MPS = 35;
/** Most points handed over for one move. */
export const ROAD_MAX_VIA = 16;
/** Shapes tried for a vehicle with a route and no known trip. */
const ROAD_MAX_ROUTE_SHAPES = 16;

/**
 * @param {object} rawPack A path pack (the JSON body).
 * @returns {{annotate: (vehicles: object[]) => object[], size: () => number}}
 */
export function createRoadPaths(rawPack) {
  const pack = createRailPathPack(rawPack);
  /** vehicle id → {lat, lon, t, shape, s} */
  let last = new Map();
  const scratchA = {};
  const scratchB = {};

  function shapesFor(vehicle) {
    const own = pack.shapeForTrip(vehicle.tripId);
    if (own !== null) return [own];
    return pack.shapesForRoute(vehicle.routeId).slice(0, ROAD_MAX_ROUTE_SHAPES);
  }

  /** The vehicle's place on the shape that fits its move from `prev` best. */
  function place(vehicle, prev) {
    let best = null;
    const dt = prev ? vehicle.timestamp - prev.t : NaN;
    const joinable = prev && dt > 0 && dt <= ROAD_MAX_GAP_S;
    const reach = joinable ? dt * ROAD_MAX_SPEED_MPS + 200 : 0;
    for (const shape of shapesFor(vehicle)) {
      const path = pack.pathAt(shape);
      if (!path) continue;
      // The same shape as last time: look ahead of where it was, so a route
      // that passes the same street twice is not matched to the wrong pass.
      const hinted = joinable && prev.shape === shape;
      const now = hinted
        ? projectOnPath(
            path,
            vehicle.lat,
            vehicle.lon,
            prev.s + reach / 2,
            reach,
            scratchA,
          )
        : projectOnPath(
            path,
            vehicle.lat,
            vehicle.lon,
            undefined,
            undefined,
            scratchA,
          );
      if (!now || now.offsetM > ROAD_MAX_OFFSET_M) continue;
      let from = null;
      if (joinable) {
        if (hinted) from = { s: prev.s, offsetM: 0 };
        else {
          const before = projectOnPath(
            path,
            prev.lat,
            prev.lon,
            now.s - reach / 2,
            reach,
            scratchB,
          );
          if (before && before.offsetM <= ROAD_MAX_OFFSET_M)
            from = { s: before.s, offsetM: before.offsetM };
        }
      }
      const cost = now.offsetM + (from ? from.offsetM : ROAD_MAX_OFFSET_M * 2);
      if (!best || cost < best.cost)
        best = { shape, path, s: now.s, from, cost };
    }
    return best;
  }

  function viaOf(vehicle, prev, placed) {
    if (!placed?.from) return null;
    const dt = vehicle.timestamp - prev.t;
    const along = placed.s - placed.from.s;
    if (along < ROAD_MIN_MOVE_M || along > dt * ROAD_MAX_SPEED_MPS) return null;
    // A shape that wanders far more than the vehicle moved is a loop the
    // vehicle did not drive.
    const straight = approxDistanceM(prev, vehicle);
    if (along > straight * 3 + 200) return null;
    const { path } = placed;
    // The shape's own vertices strictly between the two places.
    const inside = [];
    for (let i = 0; i < path.n; i++) {
      if (path.s[i] <= placed.from.s + 1) continue;
      if (path.s[i] >= placed.s - 1) break;
      inside.push(path.s[i]);
    }
    if (!inside.length) return null;
    let picks = inside;
    if (inside.length > ROAD_MAX_VIA) {
      picks = [];
      for (let k = 1; k <= ROAD_MAX_VIA; k++)
        picks.push(placed.from.s + (along * k) / (ROAD_MAX_VIA + 1));
    }
    const via = [];
    const point = {};
    for (const s of picks) {
      if (!pointAtS(path, s, point)) continue;
      via.push([
        Number(point.lat.toFixed(6)),
        Number(point.lon.toFixed(6)),
        Number((prev.t + ((s - placed.from.s) / along) * dt).toFixed(1)),
      ]);
    }
    return via.length ? via : null;
  }

  /**
   * Add `via` (`[[lat, lon, timeS], ...]`) and `viaFrom` (the time of the
   * report they start from, s) to each vehicle that has a street to follow.
   * Vehicles not in `vehicles` are forgotten.
   * @param {object[]} vehicles Snapshot records, `timestamp` in seconds.
   * @returns {object[]} The records, those with a street copied with it.
   */
  function annotate(vehicles) {
    const next = new Map();
    const out = vehicles.map((vehicle) => {
      const prev = last.get(vehicle.id) ?? null;
      if (!Number.isFinite(vehicle.timestamp)) return vehicle;
      // The same report again: nothing new to join, and it stays "last".
      if (prev && vehicle.timestamp <= prev.t) {
        next.set(vehicle.id, prev);
        return vehicle;
      }
      const placed = place(vehicle, prev);
      next.set(vehicle.id, {
        lat: vehicle.lat,
        lon: vehicle.lon,
        t: vehicle.timestamp,
        shape: placed ? placed.shape : null,
        s: placed ? placed.s : NaN,
      });
      const via = prev ? viaOf(vehicle, prev, placed) : null;
      return via ? { ...vehicle, via, viaFrom: prev.t } : vehicle;
    });
    last = next;
    return out;
  }

  return { annotate, size: () => last.size };
}
