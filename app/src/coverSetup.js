import { BACKEND_URL } from './backendUrl.js';
import { createSession } from './session.js';
import { createAccount, usdcAsset } from './account.js';
import { serverConfig } from './serverConfig.js';
import { createCoverClient } from './coverClient.js';

export const session = createSession({ backendUrl: BACKEND_URL });

export const covers = createCoverClient({
  session,
  backendUrl: BACKEND_URL,
  loadAccount: async () => createAccount({
    session,
    backendUrl: BACKEND_URL,
    asset: usdcAsset(await serverConfig.loadConfig()),
    horizonUrl: import.meta.env.VITE_HORIZON_URL || undefined,
  }),
});

export function el(tag, className, ...children) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  node.append(...children);
  return node;
}

export const day = (secs) => new Date(secs * 1000).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });

/** Exactly what is public about a cover, on every page that shows one. */
export function claimBlock({ citation, name, year, quotes }) {
  return el('div', 'public-claim', el('strong', '', name), el('p', 'cite small', `${citation} (${year})`), ...quotes.map((q) => el('blockquote', '', `“${q}”`)));
}
