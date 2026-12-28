/**
 * @module transitLineMap
 * @description A line map for a Transit feed, from its path pack
 * (scripts/build-rail-paths.mjs): each of the operator's lines as its own
 * coloured run along the operator's track shapes, and, where several lines
 * share a track, side by side as parallel stripes instead of one over the
 * other.
 *
 * Built in two steps. `buildTransitLineMap` reads the pack once: it walks
 * each line's shapes at a fixed step, keeps the track a line has not already
 * covered, and gives every point a `slot`, its place among the lines on that
 * stretch of track (0 on a track of its own; -0.5 and +0.5 where two share
 * one; and so on), to the right of the track's own direction, eased over a
 * short distance so a line slides into its place where another joins. `transitLineMapCoords` then lays the stripes
 * out at a spacing in metres, which the layer chooses from how far the
 * camera is: a few pixels apart at every zoom.
 *
 * Pure: no Cesium, no DOM, no I/O.
 */

const M_PER_DEG = 111_320;
/** Distance between points along a line (m). */
const STEP_M = 40;
/** Grid cell for "the same track" (m): wider than a station's platforms. */
const CELL_M = 60;
/** A stretch of new track shorter than this is not a run of its own (m). */
const MIN_RUN_M = 300;
/** Two lines share a track where they run alongside for this many points. */
const SHARED_MIN_POINTS = 25;
/** ...within this cosine of the same direction, either way. */
const SHARED_MIN_COS = 0.8;
/** A slot change is eased over this many points either side. */
const EASE_POINTS = 8;

/** Narrowest and widest the stripes are ever laid out (m). */
export const LINE_MAP_MIN_SPACING_M = 6;
export const LINE_MAP_MAX_SPACING_M = 1_500;
/** Camera altitude (m) per metre of stripe spacing: ~4 px apart on screen. */
const ALTITUDE_PER_SPACING_M = 220;
/** Spacings are snapped to steps of this ratio, so a slow zoom rebuilds rarely. */
const SPACING_STEP = 1.5;

/**
 * The stripe spacing for a camera altitude, snapped to a step.
 * @param {number} altitudeM
 * @returns {number} Metres.
 */
export function lineMapSpacingM(altitudeM) {
  if (!Number.isFinite(altitudeM) || altitudeM <= 0)
    return LINE_MAP_MIN_SPACING_M;
  const wanted = altitudeM / ALTITUDE_PER_SPACING_M;
  const steps = Math.round(
    Math.log(wanted / LINE_MAP_MIN_SPACING_M) / Math.log(SPACING_STEP),
  );
  const snapped = LINE_MAP_MIN_SPACING_M * SPACING_STEP ** Math.max(0, steps);
  return Math.min(LINE_MAP_MAX_SPACING_M, snapped);
}

/** Walk a flat `[lat, lon, ...]` shape at STEP_M in the local frame. */
function walkShape(coords, frame) {
  const xs = [];
  const ys = [];
  let px = NaN;
  let py = NaN;
  for (let i = 0; i + 1 < coords.length; i += 2) {
    const x = (coords[i + 1] - frame.lon0) * frame.kx;
    const y = (coords[i] - frame.lat0) * M_PER_DEG;
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (Number.isNaN(px)) {
      xs.push(x);
      ys.push(y);
    } else {
      const gap = Math.hypot(x - px, y - py);
      const pieces = Math.max(1, Math.ceil(gap / STEP_M));
      for (let k = 1; k <= pieces; k++) {
        xs.push(px + ((x - px) * k) / pieces);
        ys.push(py + ((y - py) * k) / pieces);
      }
    }
    px = x;
    py = y;
  }
  return { xs, ys };
}

const cellOf = (x, y) => `${Math.floor(x / CELL_M)}:${Math.floor(y / CELL_M)}`;

/** The value stored at a point's cell or one of the eight around it. */
function near(grid, x, y) {
  const cx = Math.floor(x / CELL_M);
  const cy = Math.floor(y / CELL_M);
  const own = grid.get(`${cx}:${cy}`);
  if (own) return own;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      if (!dx && !dy) continue;
      const hit = grid.get(`${cx + dx}:${cy + dy}`);
      if (hit) return hit;
    }
  return null;
}

/**
 * The track direction stored at a point's cell or around it that runs along
 * (either way) the given direction, or null: a crossing track is not it.
 */
function alongTrack(track, x, y, tx, ty) {
  const cx = Math.floor(x / CELL_M);
  const cy = Math.floor(y / CELL_M);
  let best = null;
  let bestCos = SHARED_MIN_COS;
  for (let dx = -1; dx <= 1; dx++)
    for (let dy = -1; dy <= 1; dy++) {
      const hit = track.get(`${cx + dx}:${cy + dy}`);
      if (!hit) continue;
      const cos = Math.abs(tx * hit.tx + ty * hit.ty);
      if (cos > bestCos) {
        best = hit;
        bestCos = cos;
      }
    }
  return best;
}

/** Unit tangents along a run, by central difference. */
function tangents(xs, ys) {
  const n = xs.length;
  const tx = new Float64Array(n);
  const ty = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1);
    const b = Math.min(n - 1, i + 1);
    const dx = xs[b] - xs[a];
    const dy = ys[b] - ys[a];
    const length = Math.hypot(dx, dy) || 1;
    tx[i] = dx / length;
    ty[i] = dy / length;
  }
  return { tx, ty };
}

/**
 * Read a path pack into a line map.
 * @param {object} raw A path pack (`shapes`, `routes`).
 * @param {(routeId: string) => {key: string, color: string}|null} lineOf
 *   Route → its line, or null for a route the map leaves out.
 * @param {readonly string[]} [order] Line keys, in the order they sit across
 *   a shared track; a line not listed comes after, by key.
 * @returns {{frame: object, lines: {key: string, color: string,
 *   runs: {xs: Float64Array, ys: Float64Array, ox: Float64Array,
 *   oy: Float64Array}[]}[]}} `ox`, `oy`: each point's offset from the track,
 *   in stripe spacings.
 */
export function buildTransitLineMap(raw, lineOf, order = []) {
  const shapes = Array.isArray(raw?.shapes) ? raw.shapes : [];
  const routes =
    raw?.routes && typeof raw.routes === 'object' ? raw.routes : {};
  /** line key → {key, color, shapes: Set<number>} */
  const byKey = new Map();
  let minLat = Infinity;
  let maxLat = -Infinity;
  let lon0 = NaN;
  for (const [routeId, list] of Object.entries(routes)) {
    const line = lineOf(routeId);
    if (!line?.key || !Array.isArray(list)) continue;
    if (!byKey.has(line.key))
      byKey.set(line.key, {
        key: line.key,
        color: line.color,
        shapes: new Set(),
      });
    for (const index of list) {
      const coords = shapes[index];
      if (!(coords?.length >= 4)) continue;
      byKey.get(line.key).shapes.add(index);
      for (let i = 0; i + 1 < coords.length; i += 2) {
        if (coords[i] < minLat) minLat = coords[i];
        if (coords[i] > maxLat) maxLat = coords[i];
      }
      if (Number.isNaN(lon0)) lon0 = coords[1];
    }
  }
  const lat0 = Number.isFinite(minLat) ? (minLat + maxLat) / 2 : 0;
  const frame = {
    lat0,
    lon0: Number.isNaN(lon0) ? 0 : lon0,
    kx: M_PER_DEG * Math.cos((lat0 * Math.PI) / 180),
  };
  const rank = (key) => {
    const at = order.indexOf(key);
    return at < 0 ? order.length : at;
  };
  const keys = [...byKey.keys()].sort(
    (a, b) => rank(a) - rank(b) || (a < b ? -1 : a > b ? 1 : 0),
  );

  /** line key → cell → the line's direction of travel there. */
  const grids = new Map();
  /** cell → the direction "along the track" there, the same for every line. */
  const track = new Map();
  const lines = [];
  for (const key of keys) {
    const entry = byKey.get(key);
    const grid = new Map();
    const runs = [];
    // Longest shape first: the branches and the other direction add only
    // the track it has not covered.
    const walks = [...entry.shapes]
      .map((index) => walkShape(shapes[index], frame))
      .sort((a, b) => b.xs.length - a.xs.length);
    for (const walk of walks) {
      let start = -1;
      const close = (end) => {
        if (start < 0) return;
        // One point of covered track either side, so runs meet.
        const a = Math.max(0, start - 1);
        const b = Math.min(walk.xs.length, end + 1);
        if ((b - a - 1) * STEP_M >= MIN_RUN_M)
          runs.push({ xs: walk.xs.slice(a, b), ys: walk.ys.slice(a, b) });
        start = -1;
      };
      const fresh = walk.xs.map((x, i) => !near(grid, x, walk.ys[i]));
      for (let i = 0; i < fresh.length; i++) {
        if (fresh[i] && start < 0) start = i;
        else if (!fresh[i]) close(i);
      }
      close(fresh.length);
      const { tx, ty } = tangents(walk.xs, walk.ys);
      for (let i = 0; i < walk.xs.length; i++) {
        const cell = cellOf(walk.xs[i], walk.ys[i]);
        if (!grid.has(cell)) grid.set(cell, { tx: tx[i], ty: ty[i] });
      }
    }
    // The grid other lines read: where this line runs, and which way.
    const oriented = new Map();
    for (const run of runs) {
      const { tx, ty } = tangents(run.xs, run.ys);
      for (let i = 0; i < run.xs.length; i++) {
        const cell = cellOf(run.xs[i], run.ys[i]);
        if (!oriented.has(cell)) oriented.set(cell, { tx: tx[i], ty: ty[i] });
        // The track's own direction, set by the first line to run on it: the
        // lines after it are laid out either side of that, whichever way
        // they travel themselves.
        if (!alongTrack(track, run.xs[i], run.ys[i], tx[i], ty[i]))
          if (!track.has(cell)) track.set(cell, { tx: tx[i], ty: ty[i] });
      }
    }
    grids.set(key, oriented);
    lines.push({ key, color: entry.color, runs });
  }

  // Slots: a line's place among the lines on its track, then eased.
  for (const line of lines) {
    line.runs = line.runs.map((run) => {
      const n = run.xs.length;
      const xs = Float64Array.from(run.xs);
      const ys = Float64Array.from(run.ys);
      const { tx, ty } = tangents(xs, ys);
      const before = new Float64Array(n);
      const present = new Float64Array(n).fill(1);
      for (const key of keys) {
        if (key === line.key) continue;
        const grid = grids.get(key);
        const earlier = keys.indexOf(key) < keys.indexOf(line.key) ? 1 : 0;
        // Sharing a track means running along it: a line that only crosses,
        // or meets this one at a station, does not move it aside.
        const along = (i) => {
          const other = near(grid, xs[i], ys[i]);
          return (
            other !== null &&
            Math.abs(tx[i] * other.tx + ty[i] * other.ty) > SHARED_MIN_COS
          );
        };
        for (let i = 0; i < n;) {
          if (!along(i)) {
            i += 1;
            continue;
          }
          let end = i;
          while (end < n && along(end)) end += 1;
          if (end - i >= SHARED_MIN_POINTS)
            for (let k = i; k < end; k++) {
              present[k] += 1;
              before[k] += earlier;
            }
          i = end;
        }
      }
      // Offset, in stripe spacings: the slot, to the right of the track's
      // direction. Eased as a vector, so a line slides across where its slot
      // or the track's direction changes (a junction).
      const rawX = new Float64Array(n);
      const rawY = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const slot = before[i] - (present[i] - 1) / 2;
        const along = alongTrack(track, xs[i], ys[i], tx[i], ty[i]) || {
          tx: tx[i],
          ty: ty[i],
        };
        rawX[i] = along.ty * slot;
        rawY[i] = -along.tx * slot;
      }
      const ox = new Float64Array(n);
      const oy = new Float64Array(n);
      for (let i = 0; i < n; i++) {
        const a = Math.max(0, i - EASE_POINTS);
        const b = Math.min(n - 1, i + EASE_POINTS);
        let sx = 0;
        let sy = 0;
        for (let k = a; k <= b; k++) {
          sx += rawX[k];
          sy += rawY[k];
        }
        ox[i] = sx / (b - a + 1);
        oy[i] = sy / (b - a + 1);
      }
      return { xs, ys, ox, oy };
    });
  }
  return { frame, lines };
}

/**
 * Lay a line map out at a stripe spacing.
 * @param {ReturnType<typeof buildTransitLineMap>} map
 * @param {number} spacingM Metres between neighbouring stripes.
 * @returns {{key: string, color: string, coords: Float64Array}[]} One entry
 *   per run, `coords` a flat `[lat, lon, ...]`.
 */
export function transitLineMapCoords(map, spacingM) {
  const out = [];
  const { lat0, lon0, kx } = map.frame;
  for (const line of map.lines)
    for (const run of line.runs) {
      const n = run.xs.length;
      const coords = new Float64Array(n * 2);
      for (let i = 0; i < n; i++) {
        coords[2 * i] = lat0 + (run.ys[i] + run.oy[i] * spacingM) / M_PER_DEG;
        coords[2 * i + 1] = lon0 + (run.xs[i] + run.ox[i] * spacingM) / kx;
      }
      out.push({ key: line.key, color: line.color, coords });
    }
  return out;
}
