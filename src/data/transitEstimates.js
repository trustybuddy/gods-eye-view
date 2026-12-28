/**
 * @module transitEstimates
 * @description ESTIMATED vehicle positions for a Transit feed whose operator
 * publishes predictions (GTFS-RT TripUpdates) and no positions.
 *
 * A train with a live prediction is placed along the operator's own track
 * shape, between the station it last left and the one it is next due at,
 * by the clock: the timetable engine the Rail layer uses to name a live
 * train's run (src/data/railSchedule.js), here asked where the run is. The
 * result is an estimate and every record says so (`estimated: true`, and its
 * label); a train the operator predicts nothing for is not drawn at all, so
 * nothing on the globe comes from the timetable alone.
 *
 * Pure: no I/O. The server reads the packs and the feed
 * (src/sources/transitEstimateService.js).
 */

import { activeTrips, createSchedule } from './railSchedule.js';
import { createRailPathPack } from './railPaths.js';
import { scheduledRunPoint } from '../layers/rail/schedules.js';

/** A train is drawn from this long before its predicted departure (ms). */
const ESTIMATE_BEFORE_MS = 2 * 60_000;
/** ...to this long after its predicted arrival at the terminus (ms). */
const ESTIMATE_AFTER_MS = 60_000;

/**
 * Index a feed's packs for estimating.
 * @param {object} rawSchedule `<feedId>.schedule.json`.
 * @param {object|null} rawPaths `<feedId>.json`, when built.
 * @returns {{schedule: object, pack: object|null}}
 */
export function createEstimateModel(rawSchedule, rawPaths) {
  return {
    schedule: createSchedule(rawSchedule),
    pack: rawPaths ? createRailPathPack(rawPaths) : null,
  };
}

/**
 * Trip-update records (src/data/railTripUpdates.js) by trip id, the shape the
 * timetable engine reads delays in.
 * @param {object[]} trips
 * @returns {Record<string, object>}
 */
export function delaysByTrip(trips) {
  const out = Object.create(null);
  for (const trip of trips || []) if (trip?.tripId) out[trip.tripId] = trip;
  return out;
}

/**
 * Where each predicted train is estimated to be at `nowMs`.
 * @param {object} feed Registry entry.
 * @param {{schedule: object, pack: object|null}} model From createEstimateModel.
 * @param {Record<string, object>} delays From delaysByTrip.
 * @param {number} nowMs
 * @returns {object[]} Records in the Transit layer's vehicle shape.
 */
export function estimateVehicles(feed, model, delays, nowMs) {
  const runs = activeTrips(model.schedule, nowMs, {
    delays,
    beforeMs: ESTIMATE_BEFORE_MS,
    afterMs: ESTIMATE_AFTER_MS,
  });
  const vehicles = [];
  const seen = new Set();
  for (const run of runs) {
    // Only a train the operator is predicting now: never the timetable alone.
    if (!Object.hasOwn(delays, run.tripId) || seen.has(run.tripId)) continue;
    const point = scheduledRunPoint(
      model.schedule,
      run,
      nowMs,
      delays,
      model.pack,
    );
    if (!point || !Number.isFinite(point.lat) || !Number.isFinite(point.lon))
      continue;
    seen.add(run.tripId);
    vehicles.push({
      id: `${feed.id}:${run.tripId}`,
      lat: Number(point.lat.toFixed(6)),
      lon: Number(point.lon.toFixed(6)),
      bearing: Number.isFinite(point.bearingDeg) ? point.bearingDeg : null,
      speedMps: null,
      timestamp: Math.floor(nowMs / 1000),
      routeId: run.routeId ?? null,
      tripId: run.tripId,
      directionId: Number.isInteger(run.direction) ? run.direction : null,
      label: run.headsign
        ? `Estimated: to ${run.headsign}`
        : 'Estimated position',
      stopId: point.nextStopId ?? point.prevStopId ?? null,
      status: point.dwell ? 'STOPPED_AT' : 'IN_TRANSIT_TO',
      occupancy: null,
      estimated: true,
      // The layer's own word for a position a server placed: drawn ringed
      // and dimmed, and its card says so.
      positionSource: 'schedule',
      delaySec: Number.isFinite(point.delaySec) ? point.delaySec : null,
    });
  }
  return vehicles;
}

/**
 * A feed's stations, for its line map: one per station name, where its
 * platforms are (a schedule pack lists each platform as a stop of its own).
 * @param {object} rawSchedule `<feedId>.schedule.json`.
 * @returns {{name: string, lat: number, lon: number}[]}
 */
export function stationsOfSchedule(rawSchedule) {
  const byName = new Map();
  for (const stop of Array.isArray(rawSchedule?.stops)
    ? rawSchedule.stops
    : []) {
    const name = typeof stop?.name === 'string' ? stop.name.trim() : '';
    if (!name || !Number.isFinite(stop.lat) || !Number.isFinite(stop.lon))
      continue;
    const held = byName.get(name) ?? { lat: 0, lon: 0, n: 0 };
    held.lat += stop.lat;
    held.lon += stop.lon;
    held.n += 1;
    byName.set(name, held);
  }
  return [...byName]
    .map(([name, sum]) => ({
      name,
      lat: Number((sum.lat / sum.n).toFixed(6)),
      lon: Number((sum.lon / sum.n).toFixed(6)),
    }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/**
 * The snapshot the browser reads, in the shape of a reported feed's.
 * @param {object} feed Registry entry.
 * @param {object[]} vehicles From estimateVehicles.
 * @param {{nowMs: number, feedTimestamp?: number|null, predicted?: number}} info
 * @returns {object}
 */
export function buildEstimateSnapshot(feed, vehicles, info) {
  return {
    feedId: feed.id,
    name: feed.name,
    fetchedAt: info.nowMs,
    feedTimestamp: info.feedTimestamp ?? null,
    version: null,
    entityCount: info.predicted ?? vehicles.length,
    truncated: false,
    estimated: true,
    count: vehicles.length,
    vehicles,
  };
}
