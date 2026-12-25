import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { parseTrustProxy } from '../src/config.js';

test('unset or blank TRUST_PROXY trusts no proxy', () => {
  assert.equal(parseTrustProxy(undefined), 0);
  assert.equal(parseTrustProxy(''), 0);
  assert.equal(parseTrustProxy('  '), 0);
});

test('a small whole number of hops is accepted', () => {
  assert.equal(parseTrustProxy('1'), 1);
  assert.equal(parseTrustProxy('2'), 2);
});

test('anything else fails loudly at startup instead of trusting every hop', () => {
  for (const bad of ['true', 'yes', '-1', '1.5', '99', 'loopback']) {
    assert.throws(() => parseTrustProxy(bad), /TRUST_PROXY/, bad);
  }
});

async function ipSeenWith(trust, xff) {
  const app = express();
  if (trust > 0) app.set('trust proxy', trust);
  app.get('/ip', (req, res) => res.json({ ip: req.ip }));
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const res = await fetch(`http://127.0.0.1:${port}/ip`, { headers: xff ? { 'X-Forwarded-For': xff } : {} });
    return (await res.json()).ip;
  } finally {
    server.close();
  }
}

test('with 1 hop, the client IP is the one the proxy appended, not a spoofed first entry', async () => {
  // A client sends "X-Forwarded-For: 6.6.6.6"; the proxy appends the real IP.
  assert.equal(await ipSeenWith(1, '6.6.6.6, 203.0.113.7'), '203.0.113.7');
});

test('with no trust, X-Forwarded-For is ignored entirely', async () => {
  const ip = await ipSeenWith(0, '203.0.113.7');
  assert.notEqual(ip, '203.0.113.7');
});
