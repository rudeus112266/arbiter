"""Rebuilds backend/src/data/overruled.json from the tables of overruled Supreme
Court decisions in the Constitution Annotated (Library of Congress, published by
GPO; a US government work, 17 U.S.C. 105).

  pip install pymupdf
  python3 tools/overruled-cases.py <folder for the PDFs>

PDFs not already in the folder are downloaded from govinfo.gov. When GPO issues
a new supplement, add it to EDITIONS, rerun, and read the diff.
"""
import json
import pathlib
import re
import sys
import unicodedata
import urllib.request

import fitz  # PyMuPDF

GPO = 'https://www.govinfo.gov/content/pkg'
# `edges`: where the overruling-year, overruled-case and overruled-year columns start.
EDITIONS = [
    dict(id='2016', url=f'{GPO}/GPO-CONAN-REV-2016/pdf/GPO-CONAN-REV-2016-13.pdf', numbered=True),
    dict(id='2022', url=f'{GPO}/GPO-CONAN-2022/pdf/GPO-CONAN-2022-42.pdf', edges=(240, 300, 455)),
    dict(id='2026', url=f'{GPO}/GPO-CONAN-2026-SUPP/pdf/GPO-CONAN-2026-SUPP.pdf', edges=(180, 240, 390)),
]
AS_OF = '2026-06-30'  # title page of the 2026 supplement: "cases decided ... to June 30, 2026"
OUT = pathlib.Path(__file__).parent.parent / 'backend/src/data/overruled.json'

# Misprints in the 2016 edition, confirmed against the case archive.
MISPRINTS = {}

CITE = re.compile(r'(?P<name>[^;]+?),? (?P<vol>\d+) U\.S\. (?:\([^)]*\) )?(?P<page>\d+)(?:, [^();]{1,60})?(?: \d{4})? \((?P<year>\d{4})\)(?P<notes>(?: \([^)]*\))*)')
UNPAGED = re.compile(r'(?P<name>.+?),? (?:(?P<vol>\d+) U\.S\. _+, )?No\. [^(]*\((?:[^)]*?)(?P<year>\d{4})\)')


def text_of(words):
    lines = {}
    for w in words:
        lines.setdefault(round(w[1]), []).append(w)
    text = ' '.join(w[4] for y in sorted(lines) for w in sorted(lines[y]))
    text = unicodedata.normalize('NFKC', text)
    return re.sub(r'(\w)- (?=[a-z])', r'\1', text)


def pages(doc):
    """The table's own pages, header line removed: (words, y of the header)."""
    inside = False
    for page in doc:
        words = page.get_text('words')
        text = page.get_text()
        if 'OVERRULED BY SUBSEQUENT DECISION' in re.sub(r'\s+', ' ', text).upper():
            inside = True
        if 'HELD UNCONSTITUTIONAL IN' in re.sub(r'\s+', ' ', text):
            inside = False
        heads = [w for w, after in zip(words, words[1:]) if w[4] == 'Overruled' and after[4] in ('Case', 'Decision(s)')]
        if inside and heads and re.search(r'Overruling\s+(?:Decision|Case)\s', text):
            yield words, heads[0]


def rows(edition, doc):
    """(overruling cell, overruled cell) for each row of the table."""
    found = []
    for words, head in pages(doc):
        body = [w for w in words if w[1] > head[3] + (8 if not edition.get('numbered') else 0) and w[4] != 'continues']
        if edition.get('numbered'):
            split = head[0] - 38
            starts = [w for w in body if re.fullmatch(r'\d+\.', w[4]) and w[2] < split - 145]
            left = lambda w: w[0] < split and w not in starts and w[4] != '*'
            right = lambda w: w[0] >= split
        else:
            year, over, last = edition['edges']
            starts = [w for w in body if year <= w[0] < over and re.fullmatch(r'\d{4}', w[4])]
            left = lambda w: w[0] < year
            right = lambda w: over <= w[0] < last
        foot = max(w[3] for w in body if re.search(r'\(?\d{4}\)', w[4])) + 1
        body = [w for w in body if w[3] <= foot]
        tops = sorted(w[1] - 2 for w in starts)
        bounds = [(0, tops[0])] + list(zip(tops, tops[1:] + [9999]))
        for n, (a, b) in enumerate(bounds):
            inside = [w for w in body if a <= w[1] < b]
            cells = [text_of(filter(left, inside)), text_of(filter(right, inside))]
            if n:
                found.append(cells)
            elif any(cells):  # a row carried over from the page before
                found[-1] = [' '.join(filter(None, pair)) for pair in zip(found[-1], cells)]
    return found


def tidy(name):
    return re.sub(r'^(?:and qualifying, |\* )', '', name.lstrip(' .;,*').rstrip(' ;,*')).strip()


def read(edition, folder):
    file = folder / edition['url'].rsplit('/', 1)[1]
    if not file.exists():
        request = urllib.request.Request(edition['url'], headers={'User-Agent': 'Mozilla/5.0 (compatible)'})
        file.write_bytes(urllib.request.urlopen(request, timeout=120).read())
    for over, under in rows(edition, fitz.open(file)):
        by = CITE.match(over) or UNPAGED.match(over)
        if not by:
            sys.exit(f"{edition['id']}: cannot read the overruling case in {over!r}")
        by = by.groupdict()
        hits = list(CITE.finditer(under))
        if len(hits) != len(re.findall(r'U\.S\. (?:\([^)]*\) )?\d+', under)) or not hits:
            print(f"{edition['id']}: read {len(hits)} of {under!r}", file=sys.stderr)
        for hit in hits:
            qualified = 'and qualifying' in under[:hit.start('name') + 20]
            yield dict(
                cite=f"{hit['vol']} U.S. {hit['page']}", name=tidy(hit['name']), year=int(hit['year']),
                part=qualified or bool(re.search(r'in part|limited|substantial', hit['notes'])),
                by=dict(name=tidy(by['name']), year=int(by['year']), cite=f"{by['vol']} U.S. {by['page']}" if by.get('page') else None),
                edition=edition['id'])


def same(a, b):
    """The same overruling case, though one edition may not have its page yet."""
    if a['cite'] and b['cite']:
        return a['cite'] == b['cite']
    return a['year'] == b['year'] and a['name'].split()[0] == b['name'].split()[0]


def main(folder):
    cases = {}
    for edition in EDITIONS:
        n = 0
        for e in read(edition, folder):
            n += 1
            cite = MISPRINTS.get((edition['id'], e['cite']), e['cite'])
            case = cases.setdefault(cite, dict(names=[], by=[]))
            # Every spelling, newest first; short orders can also share a page.
            case['names'] = [e['name']] + [x for x in case['names'] if x != e['name']]
            case['year'] = e['year']
            known = next((b for b in case['by'] if same(b, e['by'])), None)
            if not known:
                known = dict(e['by'], editions=[])
                case['by'].append(known)
            elif e['by']['cite'] or not known['cite']:
                known.update(e['by'])
            # One edition may say "in part" where another says nothing.
            known['part'] = known.get('part', False) or e['part']
            if edition['id'] not in known['editions']:
                known['editions'].append(edition['id'])
        print(f"{edition['id']}: {n} overruled decisions")
    for case in cases.values():
        case['by'].sort(key=lambda b: b['year'])
    volume_page = lambda c: tuple(int(x) for x in c[0].split(' U.S. '))
    lines = [f'    {json.dumps(k)}: {json.dumps(v, ensure_ascii=False)}' for k, v in sorted(cases.items(), key=volume_page)]
    head = json.dumps(dict(asOf=AS_OF, sources={e['id']: e['url'] for e in EDITIONS}), indent=2)[1:-2]
    OUT.write_text('{' + head + ',\n  "cases": {\n' + ',\n'.join(lines) + '\n  }\n}\n')
    print(len(cases), 'cases,', sum(all(b['editions'] == ['2016'] for b in c['by']) for c in cases.values()), 'only in the 2016 edition')


if __name__ == '__main__':
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(pathlib.Path(sys.argv[1]))
