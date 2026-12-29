import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

const root = new URL('../', import.meta.url);
const read = (dir, re) => readdirSync(new URL(dir, root)).filter((f) => re.test(f)).map((f) => [dir + f, readFileSync(new URL(dir + f, root), 'utf8')]);

// This origin stores a wallet key, so markup must never be built from strings.
test('no source file builds HTML from strings or evaluates code', () => {
  for (const [name, text] of read('src/', /(?<!\.test)\.js$/)) {
    assert.doesNotMatch(text, /\b(innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment)\b\s*(\(|\+?=)|\beval\(|new Function\(/, name);
  }
});

// The site is served with a strict Content-Security-Policy.
test('no page has inline scripts, inline styles or on* handlers', () => {
  const pages = [...read('./', /\.html$/), ...read('partials/', /\.html$/), ...read('public/', /\.html$/)];
  assert.ok(pages.length >= 6);
  for (const [name, html] of pages) {
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)|<style|\sstyle=|\son[a-z]+=|javascript:/i, name);
  }
});

test('every field on a page has a label', () => {
  for (const [name, html] of [...read('./', /\.html$/), ...read('partials/', /\.html$/)]) {
    for (const [tag] of html.matchAll(/<(input|select|textarea)\b[^>]*>/g)) {
      if (/type="checkbox"/.test(tag)) continue; // wrapped in its label
      const id = tag.match(/\bid="([^"]+)"/)?.[1];
      assert.ok(id && html.includes(`for="${id}"`), `${name}: ${tag}`);
    }
  }
});
