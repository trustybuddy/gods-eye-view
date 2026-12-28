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
import { hexColor } from '../../render/color.js';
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
    const entry = { status: 'loading', map: null, set: null, spacing: 0 };
    maps.set(feed.id, entry);
    Promise.resolve()
      .then(() => source.getPaths(feed.id))
      .then((raw) => {
        if (maps.get(feed.id) !== entry) return;
        entry.map = buildTransitLineMap(raw, feed.lineOf, feed.lineOrder);
        entry.status = 'ready';
        sync();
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
    const spacing = lineMapSpacingM(parts.viewport.getCameraAltitude());
    for (const [feedId, entry] of maps) {
      if (entry.status !== 'ready') continue;
      const show = state._enabled && state._activeFeeds.has(feedId);
      if (show && entry.spacing !== spacing)
        changed = layOut(feedId, entry, spacing) || changed;
      if (entry.set && entry.set.show !== show) {
        entry.set.show = show;
        changed = true;
      }
    }
    if (changed) services.render.governorRequestRender('transit-line-map');
  }

  /** Remove every line: the layer is being destroyed. */
  function dispose() {
    for (const entry of maps.values()) entry.set?.dispose();
    maps.clear();
  }

  return { sync, dispose };
}
