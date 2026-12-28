/**
 * Server side of the Transit layer's ESTIMATED feeds
 * (src/data/transitEstimates.js): reads the operator's predictions, keeps
 * them for a short while, and answers each request with where every predicted
 * train is estimated to be at that moment.
 *
 * The predictions are asked for at most once per the feed's `refreshMs`; the
 * positions are worked out again from the clock on every request, so trains
 * move between two reads of the feed. Predictions that could not be renewed
 * are used for a few minutes (they are times, and stay true) and then
 * dropped: a feed that has gone silent is not drawn from memory.
 *
 * No file access here: the host injects `loadPacks`.
 */

import { readResponseBytesCapped } from './httpBody.js';
import { decodeTripUpdates } from '../data/railTripUpdates.js';
import { GTFS_INCREMENTALITY_FULL_DATASET } from '../data/gtfsRealtime.js';
import { schedulePackEndMs } from '../data/railSchedule.js';
import {
  TRANSIT_PROXY_MAX_BODY_BYTES,
  TRANSIT_PROXY_TIMEOUT_MS,
  transitFeedTtlMs,
} from '../data/transitProxy.js';
import {
  buildEstimateSnapshot,
  createEstimateModel,
  delaysByTrip,
  estimateVehicles,
} from '../data/transitEstimates.js';

/** Predictions older than this are not used (ms). */
export const ESTIMATE_PREDICTIONS_MAX_AGE_MS = 3 * 60_000;

/**
 * @param {{
 *   fetchFeed: (feed: object, signal: AbortSignal) =>
 *     Promise<{response: Response, finalUrl: string}>,
 *   loadPacks: (feedId: string) => Promise<{stamp: string,
 *     schedule: () => Promise<object>, paths: () => Promise<object|null>}|null>,
 * }} options
 * @returns {{snapshot: (feed: object, nowMs: number) =>
 *   Promise<{snapshot: object, host: string, contactedAt: number}>}}
 */
export function createTransitEstimator({ fetchFeed, loadPacks }) {
  /** @type {Map<string, {stamp: string, model: object, endMs: number|null}>} */
  const models = new Map();
  /** @type {Map<string, {at: number, attemptAt: number, delays: object,
   *   predicted: number, feedTimestamp: number|null, host: string,
   *   pending: Promise<void>|null}>} */
  const predictions = new Map();

  async function modelFor(feed) {
    const noTimetable = `no timetable built: run node scripts/build-rail-paths.mjs --feed ${feed.id}`;
    const packs = await loadPacks(feed.id);
    if (!packs) throw new Error(noTimetable);
    const held = models.get(feed.id);
    if (held && held.stamp === packs.stamp) return held;
    const rawSchedule = await packs.schedule();
    if (!rawSchedule) throw new Error(noTimetable);
    const entry = {
      stamp: packs.stamp,
      model: createEstimateModel(rawSchedule, await packs.paths()),
      endMs: schedulePackEndMs(rawSchedule),
    };
    models.set(feed.id, entry);
    return entry;
  }

  async function readPredictions(feed, state, nowMs) {
    const controller = new AbortController();
    const timeout = setTimeout(
      () => controller.abort(),
      TRANSIT_PROXY_TIMEOUT_MS,
    );
    try {
      const { response, finalUrl } = await fetchFeed(feed, controller.signal);
      if (!response.ok) throw new Error(`upstream HTTP ${response.status}`);
      const bytes = await readResponseBytesCapped(
        response,
        TRANSIT_PROXY_MAX_BODY_BYTES,
      );
      const decoded = decodeTripUpdates(bytes);
      if (decoded.incrementality !== GTFS_INCREMENTALITY_FULL_DATASET)
        throw new Error('feed is differential');
      state.delays = delaysByTrip(decoded.trips);
      state.predicted = decoded.trips.length;
      state.feedTimestamp = decoded.timestamp;
      state.host = new URL(finalUrl).hostname;
      state.at = nowMs;
    } finally {
      clearTimeout(timeout);
    }
  }

  async function predictionsFor(feed, nowMs) {
    let state = predictions.get(feed.id);
    if (!state) {
      state = {
        at: -Infinity,
        attemptAt: -Infinity,
        delays: {},
        predicted: 0,
        feedTimestamp: null,
        host: '',
        pending: null,
        error: null,
      };
      predictions.set(feed.id, state);
    }
    const ttl = transitFeedTtlMs(feed);
    if (!state.pending && nowMs - state.attemptAt >= ttl) {
      state.attemptAt = nowMs;
      state.pending = readPredictions(feed, state, nowMs)
        .then(() => {
          state.error = null;
        })
        .catch((error) => {
          state.error = error;
          console.warn(
            `[transit-estimate] ${feed.id} predictions unavailable: ${error?.message || error}`,
          );
        })
        .finally(() => {
          state.pending = null;
        });
    }
    // The first read is waited for; after that a request never waits on one.
    if (state.pending && state.at === -Infinity) await state.pending;
    if (nowMs - state.at > ESTIMATE_PREDICTIONS_MAX_AGE_MS)
      throw new Error(
        `no current predictions${state.error ? `: ${state.error.message}` : ''}`,
      );
    return state;
  }

  async function snapshot(feed, nowMs) {
    const { model, endMs } = await modelFor(feed);
    if (Number.isFinite(endMs) && nowMs > endMs)
      throw new Error(
        `timetable ended: run node scripts/build-rail-paths.mjs --feed ${feed.id} --force`,
      );
    const state = await predictionsFor(feed, nowMs);
    const vehicles = estimateVehicles(feed, model, state.delays, nowMs);
    return {
      snapshot: buildEstimateSnapshot(feed, vehicles, {
        nowMs,
        feedTimestamp: state.feedTimestamp,
        predicted: state.predicted,
      }),
      host: state.host,
      contactedAt: state.at,
    };
  }

  return { snapshot };
}
