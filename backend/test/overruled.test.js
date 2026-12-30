import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { findCitations, checkCitation } from '../src/citations.js';
import { readOverruled, loadOverruled, findOverruled, describeOverruled } from '../src/overruled.js';

const raw = readFileSync(new URL('../src/data/overruled.json', import.meta.url), 'utf8');
const list = readOverruled(raw);
const said = (cite) => describeOverruled(findOverruled(list, [cite]));

// A stand-in archive holding just the cases these tests cite.
const held = [
  ['us', '163', '537', '564', 'Plessy v. Ferguson', '1896', ['16 S. Ct. 1138']],
  ['us', '410', '113', '178', 'Roe v. Wade', '1973', ['93 S. Ct. 705']],
  ['us', '347', '483', '496', 'Brown v. Board of Education', '1954', ['74 S. Ct. 686']],
  ['us', '467', '837', '866', 'Chevron U.S.A. Inc. v. Natural Resources Defense Council, Inc.', '1984', []],
  ['us', '329', '675', '675', 'Cook v. Fortson', '1946', []],
  ['us', '329', '675', '675', 'Baker v. Unrelated', '1946', []],
  ['l-ed-2d', '180', '60', '90', 'Sykes v. United States', '2011', ['564 U.S. 1']],
  ['f3d', '300', '10', '20', 'Able v. Baker', '2002', []],
].map(([slug, vol, first_page, last_page, name, year, other]) => ({ slug, vol, name, name_abbreviation: name, decision_date: `${year}-01-01`, first_page, last_page, citations: other.map((cite) => ({ cite })) }));
const archive = {
  volume: async (slug, vol) => held.filter((c) => c.slug === slug && c.vol === vol),
  opinion: async () => ({ casebody: { opinions: [{ type: 'majority', text: 'We think the enforced separation of the two races is valid.' }, { type: 'dissent', author: 'Mr. Justice Harlan', text: 'Our Constitution is color-blind, in the eye of the law.' }] } }),
  link: () => 'https://example.test/case',
};
const judge = (text, use = list) => checkCitation({ quotes: [], ...findCitations(text)[0] }, archive, use);

describe('the data', () => {
  test('well-known overruled cases, as each edition of the Constitution Annotated lists them', () => {
    const expected = {
      '410 U.S. 113': /^Overruled by Dobbs v\. Jackson Women’s Health Organization \(2022\)$/,
      '478 U.S. 186': /^Overruled by Lawrence v\. Texas \(2003\)$/,
      '467 U.S. 837': /^Overruled by Loper Bright Enterprises v\. Raimondo \(2024\)$/,
      '295 U.S. 602': /^Overruled by Trump v\. Slaughter \(2026\)$/,
      '323 U.S. 214': /^Overruled by Trump v\. Hawaii \(2018\)$/,
      '316 U.S. 455': /^Overruled by Gideon v\. Wainwright \(1963\)$/,
      '386 U.S. 753': /^Overruled by South Dakota v\. Wayfair \(2018\)$/,
      '489 U.S. 288': /^Overruled in part by Edwards v\. Vannoy \(2021\)$/,
      '365 U.S. 167': /^Overruled in part by Monell v\./,
    };
    for (const [cite, words] of Object.entries(expected)) assert.match(said(cite).headline, words, cite);
  });
  test('where the editions disagree, nobody is named as the one that did it', () => {
    const plessy = said('163 U.S. 537');
    assert.equal(plessy.headline, 'Listed as overruled');
    assert.match(plessy.notes.join(), /2016 list: overruled by Gayle v\. Browder \(1956\).*current list: overruled by Bob Jones University/);
  });
  test('a case only on the older list is "listed as", with a warning', () => {
    const austin = said('494 U.S. 652');
    assert.match(austin.headline, /^Listed as overruled by Citizens United v\./);
    assert.match(austin.notes.join(), /not the current one/);
  });
  test('an overruling with no stated limits says the extent is unknown', () => assert.match(said('410 U.S. 113').notes.join(), /does not say how much/));
  test('cases that still stand are not on it', () => {
    for (const cite of ['347 U.S. 483', '384 U.S. 436', '5 U.S. 137', '576 U.S. 644']) assert.equal(findOverruled(list, [cite]), null, cite);
  });
  test('the page gives the same date as the data', () => {
    const page = readFileSync(new URL('../../app/check.html', import.meta.url), 'utf8');
    const day = new Date(list.asOf).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
    assert.ok(page.includes(day), day);
  });
});

describe('money never goes behind a listed case', () => {
  const drafts = [
    'Roe v. Wade, 410 U.S. 113 (1973)', 'Roe v. Wade, 410 U. S. 113, 120 (1973)', 'Roe v. Wade, 410 U.S. 113, 93 S. Ct. 705 (1973)', 'Wade v. Roe, 410 U.S. 113 (1973)',
    'Plessy v. Ferguson, 163 U.S. 537 (1896)', 'Chevron U.S.A., Inc. v. NRDC, Inc., 467 U.S. 837 (1984)', 'Sykes v. United States, 180 L. Ed. 2d 60 (2011)',
  ];
  for (const d of drafts) test(d, async () => {
    const r = await judge(d);
    assert.equal(r.verdict, 'declined');
    assert.match(r.headline, /verruled/);
    assert.equal(r.overruled, true);
  });
  test('a real quotation does not rescue it, and a false one is still called false', async () => {
    const cite = findCitations('Plessy v. Ferguson, 163 U.S. 537 (1896)')[0];
    const real = await checkCitation({ ...cite, quotes: ['the enforced separation of the two races is valid'] }, archive, list);
    assert.deepEqual([real.verdict, real.headline, real.quotes[0].status], ['declined', 'Listed as overruled', 'ok']);
    const dissent = await checkCitation({ ...cite, quotes: ['Our Constitution is color-blind'] }, archive, list);
    assert.deepEqual([dissent.verdict, dissent.overruled], ['broken', true]);
    assert.match(dissent.headline, /did not say this/);
    assert.ok(dissent.checks.some((c) => !c.ok && c.text === 'Listed as overruled'));
  });
  test('two short orders on one page: the listed one is caught, the other is only doubted', async () => {
    assert.match((await judge('Cook v. Fortson, 329 U.S. 675 (1946)')).headline, /verruled by Gray v\. Sanders/);
    const other = await judge('Baker v. Unrelated, 329 U.S. 675 (1946)');
    assert.deepEqual([other.verdict, other.overruled], ['declined', false]);
    assert.match(other.headline, /cannot tell the two apart/);
  });
});

test('a case that is not listed is still backed, without being called good law', async () => {
  const brown = await judge('Brown v. Board of Education, 347 U.S. 483 (1954)');
  assert.equal(brown.verdict, 'backed');
  assert.ok(brown.checks.some((c) => /does not prove it is still good law/.test(c.text)));
  const lower = await judge('Able v. Baker, 300 F.3d 10 (9th Cir. 2002)');
  assert.equal(lower.verdict, 'backed');
  assert.doesNotMatch(JSON.stringify(lower.checks), /overruled/);
});

describe('a draft that says so itself', () => {
  const cite = 'Plessy v. Ferguson, 163 U.S. 537 (1896)';
  const yes = [`${cite}, overruled by Brown v. Board of Education, 347 U.S. 483 (1954)`, `${cite} (overruled 1954)`, `${cite}, was later overruled.`, `${cite}, is no longer good law`, `The Court ended this by overruling ${cite}`, 'Plessy v. Ferguson, 163 U.S. 537, 16 S. Ct. 1138 (1896), overruled by Brown'];
  const no = [cite, `${cite}, has never been overruled`, `${cite}, was not overruled`, `The Court declined, without overruling ${cite}`, `${cite}. Lochner was overruled.`, `${cite}, and Roe v. Wade, 410 U.S. 113 (1973), overruled by Dobbs`];
  for (const t of yes) test(`yes: ${t}`, async () => {
    const r = await judge(t);
    assert.equal(r.verdict, 'declined');
    assert.ok(r.checks.some((c) => c.ok && /Your draft says it was overruled/.test(c.text)));
  });
  for (const t of no) test(`no: ${t}`, async () => {
    const r = await judge(t);
    assert.equal(r.verdict, 'declined');
    assert.doesNotMatch(JSON.stringify(r.checks), /Your draft says/);
  });
});

test('a list that cannot be read backs no Supreme Court case, and says why', async () => {
  const entry = (over) => JSON.stringify({ asOf: '2026-06-30', cases: { '1 U.S. 1': { names: ['A v. B'], year: 1800, by: [{ name: 'C v. D', year: 1900, part: false, editions: ['2022'] }], ...over } } });
  assert.ok(loadOverruled(() => entry({})));
  for (const bad of ['', '{', '{}', '{"asOf":"2026-06-30","cases":{}}', entry({ names: [] }), entry({ by: [] }), entry({ by: [{ name: 'C v. D', year: '1900' }] }), raw.replace('"asOf"', '"as"'), raw.replace('410 U.S. 113', '410 US 113x')]) {
    assert.equal(loadOverruled(() => bad), null, bad.slice(0, 60));
  }
  assert.equal(loadOverruled(() => { throw new Error('missing'); }), null);
  const r = await judge('Brown v. Board of Education, 347 U.S. 483 (1954)', null);
  assert.equal(r.verdict, 'declined');
  assert.match(r.headline, /could not read our list/);
  assert.equal((await judge('Able v. Baker, 300 F.3d 10 (9th Cir. 2002)', null)).verdict, 'backed');
});
