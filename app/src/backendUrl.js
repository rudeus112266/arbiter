/**
 * Where the API lives. An explicit VITE_BACKEND_URL wins. Otherwise the dev
 * server talks to a local backend, and a production build calls its own
 * origin — the backend serves this app, so the phone app and the API share
 * one URL and no CORS configuration is needed.
 */
export function resolveBackendUrl(envUrl, isDev) {
  const explicit = typeof envUrl === 'string' ? envUrl.trim().replace(/\/+$/, '') : '';
  if (explicit) return explicit;
  return isDev ? 'http://localhost:4000' : '';
}

// import.meta.env exists only under Vite; `|| {}` keeps this importable in node tests.
const env = import.meta.env || {};
export const BACKEND_URL = resolveBackendUrl(env.VITE_BACKEND_URL, env.DEV);
