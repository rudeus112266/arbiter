import { BACKEND_URL } from './backendUrl.js';

/**
 * What the backend says about itself (GET /config), asked once per page.
 * check() resolves { state, config }:
 *   'ok'   - usable. `config` is {} on a backend too old to have /config.
 *   'demo' - free sandbox only, no logins or payments.
 *   'down' - nothing usable answered. Not cached, so check() can be retried.
 */
export function createServerConfig({ base = '', fetchFn = (...a) => fetch(...a), timeoutMs = 20_000 } = {}) {
  let cached = null;

  async function getJson(path) {
    const res = await fetchFn(`${base}${path}`, { signal: AbortSignal.timeout(timeoutMs) });
    // An HTML page from a static host is not our API, whatever its status.
    return { status: res.status, body: await res.json().catch(() => null) };
  }

  async function probe() {
    try {
      const { status, body } = await getJson('/config');
      if (status === 200 && body) return { state: body.demoOnly ? 'demo' : 'ok', config: body };
      if (status === 503 && /demo only/i.test(body?.error || '')) return { state: 'demo', config: {} };
      if (status === 404 || status === 200) {
        // No /config: an older backend, or a host with no backend behind it.
        const health = await getJson('/health');
        if (health.status === 200 && health.body?.ok === true) return { state: 'ok', config: {} };
      }
    } catch {
      // unreachable or timed out
    }
    return { state: 'down', config: {} };
  }

  function check() {
    if (!cached) {
      const mine = probe().then((result) => {
        if (result.state === 'down' && cached === mine) cached = null;
        return result;
      });
      cached = mine;
    }
    return cached;
  }

  return { check, loadConfig: async () => (await check()).config };
}

/** The page's shared instance: `await serverConfig.loadConfig()`. */
export const serverConfig = createServerConfig({ base: BACKEND_URL });
