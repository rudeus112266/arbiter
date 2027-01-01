import { readFileSync } from 'node:fs';
import { logger } from './logger.js';

/**
 * Supreme Court decisions the Library of Congress lists as overruled. Built by
 * tools/overruled-cases.py; never edit the data by hand.
 *
 * A case missing from the list may still be bad law, so this can only ever
 * take money away from a citation, never put money behind one.
 */
const CITE = /^(\d+)\s*U\.\s?S\.\s*(\d+)$/;
const OLD = '2016'; // this edition's list is wider, but the newer one dropped some of it

export function readOverruled(json) {
  const { asOf, cases } = JSON.parse(json);
  const good = /^\d{4}-\d\d-\d\d$/.test(asOf) && Object.keys(cases).length > 0 && Object.entries(cases).every(([cite, c]) => CITE.test(cite)
    && c.names.length && c.names.every((n) => typeof n === 'string' && n) && c.by.length
    && c.by.every((b) => b.name && Number.isInteger(b.year) && typeof b.part === 'boolean' && b.editions.length));
  if (!good) throw new Error('the list of overruled cases is malformed');
  return { asOf, cases };
}

/** null when the list cannot be read: then no Supreme Court case is backed. */
export function loadOverruled(read = () => readFileSync(new URL('./data/overruled.json', import.meta.url), 'utf8')) {
  try {
    return readOverruled(read());
  } catch (err) {
    logger.error({ err }, 'the list of overruled cases could not be read');
    return null;
  }
}

/** The listed case for any of these citations, or null. */
export function findOverruled(list, cites) {
  for (const cite of cites) {
    const m = CITE.exec(cite);
    const key = m && `${Number(m[1])} U.S. ${Number(m[2])}`;
    if (key && Object.hasOwn(list.cases, key)) return list.cases[key];
  }
  return null;
}

const says = (b) => `verruled ${b.part ? 'in part ' : ''}by ${b.name} (${b.year})`;

/** What the lists say, in words. One overruling case is named as fact only
 * when every edition that could have listed it agrees. */
export function describeOverruled({ by }) {
  const isOld = (b) => b.editions.includes(OLD);
  const isNew = (b) => b.editions.some((e) => e !== OLD);
  const inOld = by.some(isOld);
  const agreed = by.filter((b) => isNew(b) && (isOld(b) || !inOld || b.year >= Number(OLD))); // the 2016 edition stops in January 2016
  const main = agreed.findLast((b) => !b.part) || agreed.at(-1);
  if (main) {
    const notes = by.filter((b) => b !== main && agreed.includes(b)).map((b) => `Also o${says(b)}`);
    if (!main.part) notes.push('The list does not say how much of it was overruled');
    return { headline: `O${says(main)}`, notes };
  }
  const partly = by.every((b) => b.part) ? ' in part' : '';
  if (!by.some(isNew)) {
    return {
      headline: by.length === 1 ? `Listed as o${says(by[0])}` : `Listed as overruled${partly}`,
      notes: [...(by.length === 1 ? [] : by.map((b) => `O${says(b)}`)), 'It is on the 2016 list of overruled cases but not the current one, so read both cases'],
    };
  }
  return {
    headline: `Listed as overruled${partly}`,
    notes: by.map((b) => `Constitution Annotated, ${isNew(b) ? (isOld(b) ? 'both lists' : 'current list') : '2016 list'}: o${says(b)}`),
  };
}
