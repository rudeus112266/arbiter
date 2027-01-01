// How often does the checker back something wrong? Takes real opinions from the
// live archive, plants errors, counts verdicts. Run: node tools/citation-bench.mjs
import { checkDraft } from '../backend/src/claims.js';
import { createArchive } from '../backend/src/caselaw.js';
const a = createArchive(); let seed = 7; const rnd = (n) => (seed = (seed * 48271) % 2147483647) % n;
const vols = [['us','410','U.S.'],['us','500','U.S.'],['f3d','300','F.3d'],['f2d','700','F.2d'],['f-supp-2d','400','F. Supp. 2d']];
const tally = {}; const odd = [];
const t0 = Date.now();
const jobs = [];
for (const [slug, vol, rep] of vols) {
  const list = (await a.volume(slug, vol)).filter((c) => / v\. /.test(c.name_abbreviation) && c.last_page - c.first_page >= 5);
  for (let k = 0; k < 10; k += 1) jobs.push([slug, vol, rep, list[rnd(list.length)], list[rnd(list.length)]]);
}
const run = async ([slug, vol, rep, c, other]) => {
  const doc = await a.opinion(slug, vol, c);
  const main = doc.casebody.opinions.find((o) => !/dissent|concur/i.test(o.type || '')); if (!main) return;
  const sents = main.text.replace(/\s+/g, ' ').match(/[A-Z][^.“”"()\[\]\d;]{60,220}\./g) || []; if (!sents.length) return;
  const s = sents[rnd(sents.length)]; const y = c.decision_date.slice(0, 4); const w = s.split(' ');
  const cite = (q, name = c.name_abbreviation, page = c.first_page, yr = y) => `“${q}” ${name}, ${vol} ${rep} ${page} (${yr}).`;
  const neg = sents.find((x) => / not /.test(x));
  const cases = {
    genuine: cite(s),
    'word removed': cite(w.filter((_, i) => i !== 5).join(' ')),
    'word swapped': cite(w.map((x, i) => (i === 6 ? 'seldom' : x)).join(' ')),
    'invented quote': cite('The doctrine of equitable tolling plainly governs maritime baggage claims in every circuit.'),
    'wrong page': cite(s, c.name_abbreviation, Number(c.first_page) + 2),
    'wrong year': cite(s, c.name_abbreviation, c.first_page, Number(y) - 3),
    'invented name': cite(s, 'Zebulon v. Quartermain Airways'),
  };
  if (neg) cases['"not" removed'] = cite(neg.replace(' not ', ' '));
  if (other !== c) cases['another case’s name'] = cite(s, other.name_abbreviation);
  for (const [k, t] of Object.entries(cases)) {
    const r = (await checkDraft(t, a)).claims[0]; const v = r?.verdict || 'unread';
    (tally[k] ||= {})[v] = (tally[k][v] || 0) + 1;
    if ((k === 'genuine') !== (v === 'backed')) { if (k === 'genuine' || v === 'backed') odd.push([k, v, r?.headline, r?.checks.filter((x) => !x.ok).map((x) => x.text).join(), r?.quotes[0]?.note, t.slice(0, 260)]); }
  }
};
const q = [...jobs]; await Promise.all(Array.from({ length: 5 }, async () => { while (q.length) { const j = q.pop(); await run(j).catch((e) => odd.push(['error', e.message])); } }));
console.table(tally); for (const o of odd.slice(0, 14)) console.log(o.join(' | ')); console.log((Date.now() - t0) / 1000, 's'); process.exit(0);
