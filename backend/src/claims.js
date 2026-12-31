import { readDraft, checkCitation, tooManyQuotes } from './citations.js';
import { createArchive } from './caselaw.js';
import { logger } from './logger.js';
import { config } from './config.js';
import { makeOffer } from './covers.js';
import { coverTerms } from './coverChain.js';
import { stroopsToUsdc } from './pricing.js';

export const MAX_DRAFT = 6000;
export const MAX_CITATIONS = 6;
/** What the page says when no payout stands behind it (see currentCover). */
export const COVER = Object.freeze({ amount: '50', currency: 'USD', days: 30, live: false });

const defaultArchive = createArchive();

/** With a payout behind it (test money only), the contract's own amounts. */
export async function currentCover() {
  const terms = await coverTerms();
  if (!terms) return COVER;
  const plain = (stroops) => stroopsToUsdc(stroops).replace(/\.?0+$/, '');
  return { amount: plain(terms.cover), currency: 'USD', days: terms.days, live: true, testMoney: true, contract: config.cover.contractId, fee: plain(terms.fee), reward: plain(terms.reward), bond: plain(terms.bond), judgeDays: terms.judgeDays };
}

export async function checkDraft(text, archive = defaultArchive) {
  const { cites, loose } = readDraft(text);
  const refused = tooManyQuotes(cites);
  if (refused) return refused;
  const cover = await currentCover();
  const claims = await Promise.all(cites.slice(0, MAX_CITATIONS).map(async (cite) => {
    try {
      const claim = await checkCitation(cite, archive);
      return cover.live ? { ...claim, offer: makeOffer(cite, claim) } : claim;
    } catch (err) {
      logger.warn({ err }, 'citation could not be checked');
      return { verdict: 'declined', headline: 'The case archive did not answer. Try again', citation: `${cite.volume} ${cite.reporter} ${cite.page}`, name: cite.name, year: cite.year, checks: [], quotes: [] };
    }
  }));
  return { cover, claims, skipped: Math.max(0, cites.length - MAX_CITATIONS), unattributedQuotes: loose.length };
}
