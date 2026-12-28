/**
 * The street a ridden ground subject is on, as the Cockpit's briefing last
 * read it (cockpitBriefing.js, refreshGroundPlace): kept here so the subject's
 * own display can show it without asking for it a second time.
 * No DOM, no requests.
 * @module ui/groundPlaceStore
 */

let held = null;

/**
 * @param {{id: string, road?: string, neighbourhood?: string,
 *   city?: string}|null} place The subject's id and its place, or null.
 */
export function setGroundPlace(place) {
  held = place && typeof place.id === 'string' ? { ...place } : null;
}

/**
 * The place of the subject `id`, or null when none is known for it.
 * @param {string} id
 */
export function groundPlaceOf(id) {
  return held && held.id === id ? held : null;
}
