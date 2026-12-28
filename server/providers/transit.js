import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTransitService } from '../../src/sources/transitService.js';
export { fetchTransitFeed } from '../../src/sources/transitService.js';

/** Where scripts/build-rail-paths.mjs writes packs when RAIL_PATHS_DIR is unset. */
const DEFAULT_PACKS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../.cache/rail-paths',
);

/**
 * Read an estimated feed's packs from the build output. `stamp` changes when
 * either file is rebuilt, so the service indexes them again only then.
 * @param {string} dir
 * @returns {(feedId: string) => Promise<object|null>}
 */
function estimatePackLoader(dir) {
  const json = async (file) => JSON.parse(await readFile(file, 'utf8'));
  return async (feedId) => {
    const schedule = path.join(dir, `${feedId}.schedule.json`);
    const paths = path.join(dir, `${feedId}.json`);
    const scheduleInfo = await stat(schedule).catch(() => null);
    const pathsInfo = await stat(paths).catch(() => null);
    // An estimated feed has both; a feed that only follows its streets has
    // the path pack alone.
    if (!scheduleInfo && !pathsInfo) return null;
    return {
      stamp: `${scheduleInfo?.mtimeMs ?? 0}:${scheduleInfo?.size ?? 0}:${pathsInfo?.mtimeMs ?? 0}`,
      schedule: () => (scheduleInfo ? json(schedule) : null),
      paths: () => (pathsInfo ? json(paths) : null),
    };
  };
}

/** Connect the reusable transit request service to development and preview. */
export function transitProxy(options = {}) {
  const service = createTransitService({
    loadEstimatePacks: estimatePackLoader(
      options.pathsDir || process.env.RAIL_PATHS_DIR || DEFAULT_PACKS_DIR,
    ),
    ...options,
  });
  function install(server) {
    server.middlewares.use('/api/transit', async (req, res) => {
      const response = await service.handle({
        url: `http://localhost/api/transit${req.url || '/'}`,
        method: req.method,
      });
      res.writeHead(response.status, Object.fromEntries(response.headers));
      res.end(await response.text());
    });
    server.httpServer?.once('close', service.close);
  }
  return {
    name: 'transit-proxy',
    closeBundle: service.close,
    configureServer: install,
    configurePreviewServer: install,
  };
}
