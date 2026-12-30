import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { findUkCitations, readUkDraft, compareNames, checkUkDraft, MAX_CASES } from '../src/ukCitations.js';
import { createUkCases, readXml, readTribunalPage } from '../src/ukCases.js';

const xml = (name, cite, paras) => `<x><FRBRname value="${name}"/><uk:cite>${cite}</uk:cite><judgmentBody>${paras.map(([n, t]) => `<paragraph><num>${n}.</num><content><p>${t}</p></content></paragraph>`).join('')}</judgmentBody></x>`;
const page = (title, h1, text) => `<h1>${h1}</h1><span class="label">Case title:</span> <span property="name">${title}</span><div class="decision-inner">${text}</div>`;
const site = {
  'https://a/ewhc/admin/2020/2435/data.xml': xml('Arts Ltd, R (On the Application Of) v Manchester Magistrates&apos; Court', '[2020] EWHC 2435 (Admin)', [['1', 'This is about business rates.']]),
  'https://a/uksc/2016/60/data.xml': xml('Hesham Ali v Secretary of State for the Home Department', '[2016] UKSC 60', [['1', 'This appeal raises two issues.'], ['46', 'The rules are not a complete code &#8220;for all purposes&#8221; in this field.']]),
  'https://a/ewca/civ/2020/1176/data.xml': xml('HA (Iraq) v Secretary of State for the Home Department', '[2020] EWCA Civ 1176', [['2', 'The test is an elevated one.']]),
  'https://t/utiac/2018-ukut-00274-iac': page('Mansur (Immigration adviser’s failings, Article 8)', '[2018] UKUT 274', 'Poor advice cannot give a<br/>stronger form of private life.'),
  'https://t/utiac/2022-ukut-00041': page('Wrong (number)', '[2022] UKUT 419', 'x'),
};
const cases = createUkCases({ archiveUrl: 'https://a', tribunalUrl: 'https://t', fetchFn: async (u) => new Response(site[u] ?? '', { status: site[u] ? 200 : 404 }) });
const one = async (t) => (await checkUkDraft(t, cases)).cases[0];
const ALI = 'Hesham Ali v SSHD [2016] UKSC 60';

describe('reading UK citations', () => {
  test('names, with prose left out', () => {
    for (const [t, name] of [
      ['As the Court held in R (on the application of El Gendi) v Camden LBC [2020] EWHC 2435 (Admin), x', 'R (on the application of El Gendi) v Camden LBC'],
      ['It is settled. See HA (Iraq) v SSHD [2020] EWCA Civ 1176', 'HA (Iraq) v SSHD'],
      ['relying on MY (refusal of human rights claim) Pakistan [2020] UKUT 89 (IAC)', 'MY (refusal of human rights claim) Pakistan'],
      ['the Upper Tribunal in Niaz (NIAA 2002 s 104) [2019] UKUT 399 (IAC)', 'Niaz (NIAA 2002 s 104)'],
      ['The decision in Re B (Children) [2008] UKHL 35', 'Re B (Children)'],
    ]) assert.equal(findUkCitations(t)[0].name, name);
  });
  test('law reports beside a neutral citation are the same case; alone, they are listed as unchecked', () => {
    const [a, b, ...rest] = findUkCitations(`${ALI}, [2016] 1 WLR 4799 and Council of Civil Service Unions v Minister [1985] AC 374.`);
    assert.deepEqual([a.also, a.number, rest.length], [['[2016] 1 WLR 4799'], 60, 0]);
    assert.match(b.why, /law reports/);
    const [c] = findUkCitations('Smith v Jones [2016] 1 WLR 4799, [2016] UKSC 60');
    assert.deepEqual([c.name, c.path, c.also], ['Smith v Jones', 'uksc', ['[2016] 1 WLR 4799']]);
  });
  test('quotations: double or single marks, apostrophes, and paragraph references', () => {
    const { cites } = readUkDraft(`${ALI} at [46]: ‘the claimant’s rules are complete’. “the test is elevated” HA (Iraq) v SSHD [2020] EWCA Civ 1176.`);
    assert.deepEqual(cites.map((c) => c.quotes), [['the claimant’s rules are complete'], ['the test is elevated']]);
    assert.equal(cites[0].pin, '46');
  });
});

describe('names', () => {
  const T = 'Mansur (Immigration adviser’s failings, Article 8)';
  for (const [draft, known, want] of [
    ["Mansur (immigration adviser's failings: Article 8) Bangladesh", T, 'yes'],
    ['HA (Iraq) v SSHD', 'HA (Iraq) v Secretary of State for the Home Department', 'yes'],
    ['HA (Nigeria) v SSHD', 'HA (Iraq) v Secretary of State for the Home Department', 'part'],
    ['Smith v SSHD', 'Hesham Ali v Secretary of State for the Home Department', 'part'],
    ['R (Ali) v Home Secretary', 'Ali, R (On the Application Of) v Secretary of State', 'part'],
    ['R (on the application of El Gendi) v Camden LBC', 'Arts Ltd, R (On the Application Of) v Manchester Magistrates’ Court', 'no'],
  ]) test(`${draft} / ${known}: ${want}`, () => assert.equal(compareNames(draft, [known]), want));
});

describe('answers', () => {
  test('a name we misread is a doubt, not an accusation', async () => {
    const r = await one('Mansur, as the panel put it when dealing with Bangladesh [2018] UKUT 274 (IAC)');
    assert.equal(r.status, 'unknown');
  });

  test('a real number under an invented name', async () => {
    const r = await one('R (on the application of El Gendi) v Camden LBC [2020] EWHC 2435 (Admin)');
    assert.equal(r.status, 'mismatch');
    assert.match(r.headline, /different case: Arts Ltd/);
  });
  test('case and words found, with the paragraph', async () => {
    const r = await one(`“not a complete code ‘for all purposes’” ${ALI} at [46]`);
    assert.equal(r.quotes[0]?.para, '46');
    assert.equal(r.status, 'match');
  });
  test('tribunal decisions come from the tribunal', async () => {
    const r = await one('“Poor advice cannot give a stronger form of private life” Mansur (adviser) Bangladesh [2018] UKUT 274 (IAC)');
    assert.equal(r.status, 'match');
    assert.match(r.source.url, /2018-ukut-00274-iac/);
  });
  const unsure = {
    'a case the archive lacks is never called fake': 'Smith v Jones [2020] EWCA Civ 9999',
    'a page for another number is not used': 'Wrong [2022] UKUT 41 (IAC)',
    'House of Lords': 'Huang v SSHD [2007] UKHL 11',
    'no division': 'Smith v Jones [2020] EWHC 2435',
    'no name': '[2016] UKSC 60',
    'only the Home Office matches': 'Smith v SSHD [2016] UKSC 60',
    'the wrong paragraph': `“This appeal raises two issues” ${ALI} at [46]`,
    'a paragraph that is not there': `${ALI} at [900]`,
    'cut off after "not"': `“a complete code for all purposes” ${ALI}`,
    'one word changed': `“The rules are not a perfect code for all purposes in this field” ${ALI}`,
  };
  for (const [what, t] of Object.entries(unsure)) test(`cannot confirm: ${what}`, async () => assert.equal((await one(t)).status, 'unknown'));
  test('invented words', async () => assert.equal((await one(`“Every appellant enjoys automatic leave during homelessness reviews” ${ALI}`)).status, 'mismatch'));
  test('an outage is not an answer about the case', async () => {
    const down = { find: async () => { throw new Error('down'); } };
    const r = (await checkUkDraft(ALI, down)).cases[0];
    assert.equal(r.status, 'unknown');
    assert.match(r.headline, /did not answer/);
  });
});

test('the record is dated, long lists say what was left out, and hostile text stays quick', async () => {
  const r = await checkUkDraft(`${ALI}. `.repeat(MAX_CASES + 2), cases, new Date('2026-12-30T10:00:00Z'));
  assert.deepEqual([r.checkedAt, r.cases.length, r.skipped], ['2026-12-30T10:00:00.000Z', MAX_CASES, 2]);
  for (const t of ['[2020] '.repeat(800), "'a ".repeat(2000), 'A v B '.repeat(900), '(a'.repeat(2900), '“a … '.repeat(1200), `R ${'('.repeat(5000)} [2016] UKSC 60`]) {
    const t0 = Date.now();
    await checkUkDraft(t.slice(0, 6000), cases);
    assert.ok(Date.now() - t0 < 1000, `${t.slice(0, 8)}: ${Date.now() - t0}ms`);
  }
});

test('readers survive pages they do not understand', () => {
  for (const s of ['', '<html>', '<num>1.</num>', '&#99999999999;']) { readXml(s); readTribunalPage(s); }
});
