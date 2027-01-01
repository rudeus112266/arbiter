import test from 'node:test';
import assert from 'node:assert/strict';

import { resolveBackendUrl, BACKEND_URL } from './backendUrl.js';

test('explicit URL wins and loses trailing slashes', () => {
  assert.equal(resolveBackendUrl('https://api.example.com/', false), 'https://api.example.com');
  assert.equal(resolveBackendUrl('  https://api.example.com  ', true), 'https://api.example.com');
});

test('production build with no URL uses its own origin (relative paths)', () => {
  assert.equal(resolveBackendUrl('', false), '');
  assert.equal(resolveBackendUrl(undefined, false), '');
});

test('dev server with no URL talks to a local backend', () => {
  assert.equal(resolveBackendUrl('', true), 'http://localhost:4000');
});

test('importing outside Vite does not throw and falls back to same-origin', () => {
  assert.equal(BACKEND_URL, '');
});
