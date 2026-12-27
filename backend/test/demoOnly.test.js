import test from 'node:test';
import assert from 'node:assert/strict';
import { isDemoRoute } from '../src/demoOnly.js';

test('demo mode allows only the sandbox routes', () => {
  for (const [m, p] of [['GET', '/health'], ['GET', '/stats'], ['GET', '/config'], ['POST', '/oracle/sandbox'], ['GET', '/oracle/123']]) {
    assert.equal(isDemoRoute(m, p), true, `${m} ${p}`);
  }
  for (const [m, p] of [['POST', '/oracle'], ['POST', '/oracle/'], ['POST', '/config'], ['POST', '/sponsor/pay'], ['POST', '/workers/x/session'],
    ['GET', '/admin/treasury'], ['POST', '/billing/webhook'], ['POST', '/oracle/123'], ['GET', '/oracle/sandbox']]) {
    assert.equal(isDemoRoute(m, p), false, `${m} ${p}`);
  }
});
