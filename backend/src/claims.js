import { readDraft, checkCitation, tooManyQuotes } from './citations.js';
import { createArchive } from './caselaw.js';
import { logger } from './logger.js';

export const MAX_DRAFT = 6000;
export const MAX_CITATIONS = 6;
/** What a backed citation would pay if proven wrong. Demo: nothing is escrowed. */
export const COVER = Object.freeze({ amount: '50', currency: 'USD', days: 30, live: false });

const defaultArchive = createArchive();

export async function checkDraft(text, archive = defaultArchive) {
  const { cites, loose } = readDraft(text);
  const refused = tooManyQuotes(cites);
  if (refused) return refused;
  const claims = await Promise.all(cites.slice(0, MAX_CITATIONS).map(async (cite) => {
    try {
      return await checkCitation(cite, archive);
    } catch (err) {
      logger.warn({ err }, 'citation could not be checked');
      return { verdict: 'declined', headline: 'The case archive did not answer. Try again', citation: `${cite.volume} ${cite.reporter} ${cite.page}`, name: cite.name, year: cite.year, checks: [], quotes: [] };
    }
  }));
  return { cover: COVER, claims, skipped: Math.max(0, cites.length - MAX_CITATIONS), unattributedQuotes: loose.length };
}
