import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { findCitations, readDraft, locateQuote, checkCitation } from '../src/citations.js';
import { checkDraft, MAX_CITATIONS } from '../src/claims.js';
import { createArchive } from '../src/caselaw.js';

const roe = {
  name: 'ROE et al. v. WADE, DISTRICT ATTORNEY', name_abbreviation: 'Roe v. Wade', decision_date: '1973-01-22', first_page: '113', last_page: '178', file_name: '0113-01',
  citations: [{ cite: '412 U.S. 113' }, { cite: '93 S. Ct. 705' }], court: { name: 'Supreme Court' },
};
const board = { ...roe, name: 'SMITHSON v. BOARD OF EDUCATION', name_abbreviation: 'Smithson v. Bd. of Educ.', first_page: '200', last_page: '210', file_name: '0200-01', citations: [] };
const opinion = {
  casebody: {
    head_matter: 'Syllabus: the statute sweeps too broadly to stand.',
    opinions: [
      { type: 'majority', author: 'Justice A', text: 'We hold the rule is uncon-\nstitutional on its face. A search is not reasonable without a warrant. The State may, within narrow and settled limits, protect the public. It allowed 15 days for an appeal.' },
      { type: 'dissent', author: 'Me. Justice B,', text: 'The majority invents a right found nowhere in the text.' },
    ],
  },
};
const archive = {
  volume: async (slug, vol) => (slug === 'us' && vol === '412' ? [roe, board] : null),
  opinion: async () => opinion,
  link: () => 'https://example.test/case',
};
const judge = async (text) => (await checkDraft(text, archive)).claims[0];
const quoting = (q, tail = '') => judge(`"${q}" Roe v. Wade, 412 U.S. 113 (1973)${tail}.`);

describe('reading citations', () => {
  const one = (t) => findCitations(t)[0];
  test('name, volume, reporter, page, pin and year', () => {
    const c = one('See Roe v. Wade, 412 U. S. 113, 120-21 (1973).');
    assert.deepEqual([c.name, c.volume, c.slugs[0], c.page, c.pin, c.year], ['Roe v. Wade', '412', 'us', '113', '120', '1973']);
  });
  test('prose before the name is left out', () => {
    for (const lead of ['As the Court held in ', 'It is tolled by a stay. ', 'In ', 'But see ', 'Under the rule of ']) {
      assert.equal(one(`${lead}Roe v. Wade, 412 U.S. 113 (1973)`).name, 'Roe v. Wade', lead);
    }
  });
  test('long reporters, courts and single-party names', () => {
    assert.equal(one('A v. B, 300 F. Supp. 3d 12 (S.D.N.Y. 2018)').slugs[0], 'f-supp-3d');
    assert.equal(one('A v. B Co., 925 F.3d 1339 (11th Cir. 2019)').year, '2019');
    assert.equal(one('Gilmer v. Interstate/Johnson Lane Corp., 500 U.S. 20 (1991)').name, 'Gilmer v. Interstate/Johnson Lane Corp.');
    assert.equal(one('In re Gault, 387 U.S. 1 (1967)').name, 'In re Gault');
  });
  test('dates, statutes and sums are not citations', () => {
    assert.deepEqual(findCitations('On 5 May 2020 he paid 300 Dollars 20 under 42 U.S.C. 1983.'), []);
  });
  test('a parallel citation is the same case, not a second one', () => {
    const all = findCitations('Roe v. Wade, 412 U.S. 113, 93 S. Ct. 705 (1973)');
    assert.equal(all.length, 1);
    assert.deepEqual([all[0].pin, all[0].year, all[0].parallels], [null, '1973', ['93 S. Ct. 705']]);
  });
});

describe('which case a quotation belongs to', () => {
  const owners = (t) => readDraft(t).cites.map((c) => c.quotes);
  test('before its citation, or after it in the same sentence', () => {
    assert.deepEqual(owners('"one two." A v. B, 1 U.S. 1 (1800). In C v. D, 2 U.S. 2 (1801), the Court said "three four."'), [['one two.'], ['three four.']]);
  });
  test('Id. and short forms point back, not to the next case', () => {
    assert.deepEqual(owners('A v. B, 1 U.S. 1 (1800). It said "one two." Id. at 4. C v. D, 2 U.S. 2 (1801).'), [['one two.'], []]);
    assert.deepEqual(owners('A v. B, 1 U.S. 1 (1800). It said "one two." B, 1 U.S. at 4. C v. D, 2 U.S. 2 (1801).'), [['one two.'], []]);
  });
});

describe('money goes behind it only when everything matches', () => {
  test('real case, exact words', async () => {
    const r = await quoting('The State may, within narrow and settled limits, protect the public.');
    assert.equal(r.verdict, 'backed');
    assert.match(r.quotes[0].passage.words, /^The State may/);
  });
  test('line-break hyphens, curly quotes, ellipses and brackets are ridden out', async () => {
    for (const q of ['the rule is unconstitutional on its face', '[T]he State may . . . protect the public', 'The State may … protect the [people]']) {
      assert.equal((await quoting(q)).verdict, 'backed', q);
    }
  });
  test('no quotation: the case itself is backed', async () => assert.equal((await judge('Roe v. Wade, 412 U.S. 113 (1973)')).verdict, 'backed'));

  const never = {
    'half a word that flips the meaning': 'constitutional on its face',
    'words cut off right after "not"': 'reasonable without a warrant',
    'a changed number': 'It allowed 5 days for an appeal',
    'a dropped word': 'A search is reasonable without a warrant',
    'pieces from far apart in the wrong order': 'protect the public … A search is not reasonable',
    'words from the summary': 'the statute sweeps too broadly to stand',
    'words from a dissent': 'The majority invents a right found nowhere in the text',
    'invented words': 'Penumbras alone decide questions of federal bankruptcy tolling',
    'nothing but an ellipsis': '...',
  };
  for (const [what, q] of Object.entries(never)) test(`never: ${what}`, async () => assert.notEqual((await quoting(q)).verdict, 'backed'));

  const drafts = {
    'a different year': 'Roe v. Wade, 412 U.S. 113 (1975)',
    'a page outside the opinion': 'Roe v. Wade, 412 U.S. 113, 900 (1973)',
    'one wrong party': 'Roe v. Texas, 412 U.S. 113 (1973)',
    'a longer surname': 'Smith v. Board of Education, 412 U.S. 200 (1973)',
    'a similar institution': 'Smithson v. Board of Trustees, 412 U.S. 200 (1973)',
    'the same party twice': 'Wade v. Wade, 412 U.S. 113 (1973)',
    'no name': 'see 412 U.S. 113 (1973)',
    'an unlisted parallel citation': 'Roe v. Wade, 412 U.S. 113, 94 S. Ct. 1 (1973)',
    'a volume we do not hold': 'Roe v. Wade, 411 U.S. 113 (1973)',
    'a reporter we do not hold': 'Roe v. Wade, 12 F.4th 113 (9th Cir. 2021)',
    'an empty stretch of the volume': 'Roe v. Wade, 412 U.S. 190 (1973)',
  };
  for (const [what, t] of Object.entries(drafts)) test(`never: ${what}`, async () => assert.equal((await judge(t)).verdict, 'declined'));
});

describe('calling it broken', () => {
  test('an invented case, and what is really on that page', async () => {
    const r = await judge('Varghese v. China Southern Airlines Co., 412 U.S. 150 (1973)');
    assert.equal(r.verdict, 'broken');
    assert.equal(r.actual.name, 'Roe v. Wade');
  });
  test('someone else’s citation', async () => assert.equal((await judge('Doe v. Acme, 412 U.S. 113 (1973)')).verdict, 'broken'));
  test('a dissent passed off as the court, unless the draft says so', async () => {
    const q = 'The majority invents a right found nowhere in the text.';
    const r = await quoting(q);
    assert.equal(r.verdict, 'broken');
    assert.match(r.quotes[0].note, /a dissent by Mr\. Justice B\./);
    assert.equal((await quoting(q, ' (B, J., dissenting)')).verdict, 'backed');
  });
  test('a near miss is shown, not called false', async () => {
    const r = await quoting('A search is reasonable without a warrant');
    assert.equal(r.verdict, 'declined');
    assert.match(r.quotes[0].passage.words, /not reasonable/);
  });
});

test('an archive outage is a refusal to back, never a verdict on the case', async () => {
  const down = { ...archive, volume: async () => { throw new Error('down'); } };
  const { claims } = await checkDraft('Roe v. Wade, 412 U.S. 113 (1973)', down);
  assert.equal(claims[0].verdict, 'declined');
  assert.match(claims[0].headline, /did not answer/);
});

test('long lists are cut off and say so; hostile text stays quick', async () => {
  const many = await checkDraft('Roe v. Wade, 412 U.S. 113 (1973). '.repeat(MAX_CITATIONS + 3), archive);
  assert.deepEqual([many.claims.length, many.skipped], [MAX_CITATIONS, 3]);
  for (const t of ['A v. '.repeat(1200), '1 A '.repeat(1500), '"a … '.repeat(1200), 'In re '.repeat(1000), `A${' '.repeat(5900)}v.`]) {
    const t0 = Date.now();
    await checkDraft(t.slice(0, 6000), archive);
    assert.ok(Date.now() - t0 < 1000, `${t.slice(0, 8)} took ${Date.now() - t0}ms`);
  }
  const t0 = Date.now();
  locateQuote(Array(900).fill('a').join('…'), 'a b '.repeat(20000));
  assert.ok(Date.now() - t0 < 1000);
});

test('the archive client: 404 is "not held", failures are not remembered, repeats share a download', async () => {
  let calls = 0;
  let fail = true;
  const fetchFn = async (url) => {
    calls += 1;
    if (url.includes('/999/')) return new Response('', { status: 404 });
    if (fail) return new Response('', { status: 400 });
    return Response.json([roe]);
  };
  const a = createArchive({ base: 'http://x', fetchFn });
  assert.equal(await a.volume('us', '999'), null);
  await assert.rejects(a.volume('us', '412'));
  fail = false;
  calls = 0;
  await Promise.all([a.volume('us', '412'), a.volume('us', '0412')]);
  assert.equal(calls, 1);
});
