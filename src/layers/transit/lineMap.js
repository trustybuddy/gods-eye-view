/**
 * @module layers/transit/lineMap
 * @description The line map of a Transit feed that has one: the operator's
 * lines in their own colours along its track, side by side where they share
 * it (src/data/transitLineMap.js). Drawn while the feed is active, draped on
 * the surface, never picked.
 *
 * A feed has a line map when its registry entry names its lines (`lineOf`)
 * and the server has its path pack (`/api/transit/paths/<feedId>`); a feed
 * without a pack simply has no lines. The pack is read once per feed. The
 * stripes are laid out again only when the camera's altitude moves the
 * spacing a step, so they stay a few pixels apart at every zoom.
 */

import { drawOf } from '../../render/rendererOf.js';
import { cssColor, hexColor } from '../../render/color.js';
import { TRAIL_DRAW_ORDER } from '../../data/spriteOrder.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import {
  buildTransitLineMap,
  lineMapSpacingM,
  transitLineMapCoords,
} from '../../data/transitLineMap.js';

/** A line's width on screen (px) and its opacity. */
const LINE_WIDTH_PX = 3;
const LINE_ALPHA = 0.9;
/** A station's dot (px) and colours: white, rimmed dark. */
const STATION_DOT_PX = 7;
const STATION_COLOR = Object.freeze(hexColor('#FFFFFF', 0.95));
const STATION_OUTLINE = Object.freeze(cssColor('rgba(10, 14, 20, 0.9)'));
/** Station names are shown with the camera below this (m). */
const STATION_NAMES_BELOW_M = 60_000;
const STATION_OVERLAY_OPTIONS = Object.freeze({
  cohortLimit: 80,
  collisionCapacity: 30,
  maxVisible: 30,
});
/** A pack that could not be read is asked for again after this long (ms). */
const RETRY_MS = 5 * 60_000;

let instances = 0;

export function createLineMap({ state, services, parts, source }) {
  const instance = (instances += 1);
  /** feedId → {status, map, set, spacing, retryAt} */
  const maps = new Map();

  function draw() {
    const viewer = state._viewer;
    return viewer && !viewer.isDestroyed?.() ? drawOf(viewer) : null;
  }

  function load(feed) {
    const entry = {
      status: 'loading',
      map: null,
      set: null,
      spacing: 0,
      stations: [],
      dots: null,
      named: false,
    };
    maps.set(feed.id, entry);
    Promise.resolve()
      .then(() => source.getPaths(feed.id))
      .then((raw) => {
        if (maps.get(feed.id) !== entry) return;
        entry.map = buildTransitLineMap(raw, feed.lineOf, feed.lineOrder);
        entry.status = 'ready';
        sync();
        // The stations follow; the lines do not wait for them.
        return typeof source.getStations === 'function'
          ? source.getStations(feed.id).then((stations) => {
              if (maps.get(feed.id) !== entry) return;
              entry.stations = stations.filter(
                (s) => Number.isFinite(s?.lat) && Number.isFinite(s?.lon),
              );
              sync();
            })
          : null;
      })
      .catch((error) => {
        if (maps.get(feed.id) !== entry) return;
        entry.status = 'failed';
        entry.retryAt = Date.now() + RETRY_MS;
        console.warn(
          `[Data:Transit] no line map for ${feed.id}:`,
          error?.message || error,
        );
      });
  }

  function layOut(feedId, entry, spacing) {
    const port = draw();
    if (!port) return false;
    const items = [];
    for (const run of transitLineMapCoords(entry.map, spacing)) {
      const positions = [];
      for (let i = 0; i + 1 < run.coords.length; i += 2)
        positions.push(fromDegrees(run.coords[i + 1], run.coords[i], 0));
      if (positions.length < 2) continue;
      items.push({
        id: String(items.length),
        positions,
        widthPx: LINE_WIDTH_PX,
        mode: 'draped',
        style: { kind: 'solid', color: hexColor(run.color, LINE_ALPHA) },
        pickable: false,
      });
    }
    entry.set ||= port.lines({
      id: `transit:${instance}:lines:${feedId}`,
      pickable: false,
      show: false,
      drawOrder: TRAIL_DRAW_ORDER,
    });
    if (!entry.set) return false;
    entry.set.set(items);
    entry.spacing = spacing;
    return true;
  }

  const overlayId = (feedId) => `transit-stations:${instance}:${feedId}`;

  /** A feed's station dots, made once its stations are known. */
  function showDots(feedId, entry, show) {
    const port = draw();
    if (!entry.dots && show && port && entry.stations.length) {
      entry.dots = port.points({
        id: `transit:${instance}:stations:${feedId}`,
        blend: 'translucent',
        pickable: false,
      });
      entry.dots?.set(
        entry.stations.map((station, index) => ({
          id: String(index),
          pos: fromDegrees(station.lon, station.lat, 0),
          pixelSize: STATION_DOT_PX,
          color: STATION_COLOR,
          outlineColor: STATION_OUTLINE,
          outlineWidth: 1.5,
          disableDepthTest: Infinity,
          show: true,
        })),
      );
    }
    if (!entry.dots || entry.dots.show === show) return false;
    entry.dots.show = show;
    return true;
  }

  /** A feed's station names, through the shared label host. */
  function showNames(feedId, entry, show) {
    if (entry.named === show || (show && !entry.stations.length)) return;
    entry.named = show;
    services.overlays.setOverlayEntries(
      overlayId(feedId),
      show
        ? entry.stations.map((station, index) => ({
            id: `${feedId}:station:${index}`,
            variant: 'track',
            title: station.name,
            details: [],
            priority: 1,
            collisionGroup: 'ambient-label',
            yieldToCollisionGroup: 'ambient-card',
            paintLane: 'ambient-track',
            position: fromDegrees(station.lon, station.lat, 0),
            gapPx: 8,
            verticalOnly: true,
            placement: 'above',
            horizonCull: true,
            edgeFade: 'keyhole',
            interactive: false,
          }))
        : [],
      STATION_OVERLAY_OPTIONS,
    );
  }

  /** Bring the lines in step with the active feeds and the camera. */
  function sync() {
    if (typeof source?.getPaths !== 'function') return;
    let changed = false;
    if (state._enabled)
      for (const feed of state._activeFeeds.values()) {
        if (typeof feed.lineOf !== 'function') continue;
        const held = maps.get(feed.id);
        if (!held || (held.status === 'failed' && Date.now() >= held.retryAt))
          load(feed);
      }
    const altitude = parts.viewport.getCameraAltitude();
    const spacing = lineMapSpacingM(altitude);
    for (const [feedId, entry] of maps) {
      if (entry.status !== 'ready') continue;
      const show = state._enabled && state._activeFeeds.has(feedId);
      if (show && entry.spacing !== spacing)
        changed = layOut(feedId, entry, spacing) || changed;
      if (entry.set && entry.set.show !== show) {
        entry.set.show = show;
        changed = true;
      }
      changed = showDots(feedId, entry, show) || changed;
      showNames(feedId, entry, show && altitude < STATION_NAMES_BELOW_M);
    }
    if (changed) services.render.governorRequestRender('transit-line-map');
  }

  /** Remove every line: the layer is being destroyed. */
  function dispose() {
    for (const [feedId, entry] of maps) {
      entry.set?.dispose();
      entry.dots?.dispose();
      services.overlays.clearOverlaySource?.(overlayId(feedId));
    }
    maps.clear();
  }

  return { sync, dispose };
}
