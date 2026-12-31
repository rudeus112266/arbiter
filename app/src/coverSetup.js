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
export function claimBlock({ citation, name, year, quotes, source }) {
  const block = el('div', 'public-claim', el('strong', '', name), el('p', 'cite small', !year || citation.includes(year) ? citation : `${citation} (${year})`), ...quotes.map((q) => el('blockquote', '', `“${q}”`)));
  if (source) block.append(outLink('Open the case', source));
  return block;
}

export function outLink(text, href) {
  const link = el('a', 'source small', text);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

/** Where anyone can see that the money is really there. */
export const moneyLink = ({ contract }) => outLink('See the money held on Stellar’s public test network', `https://stellar.expert/explorer/testnet/contract/${contract}`);
