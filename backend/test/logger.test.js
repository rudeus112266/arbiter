import test from 'node:test';
import assert from 'node:assert/strict';
import pino from 'pino';
import { REDACT_CONFIG, scrubUrl, scrubReq } from '../src/logger.js';

// Regression coverage: pino-http's default req serializer logs the full
// request headers object, including Authorization — every admin bearer
// token, ak_live_ API key, and session token would otherwise land verbatim
// in every request log line. Constructs a real pino instance with the
// app's exact exported redact config, writing to a synchronous in-memory
// stream, so this proves the actual mechanism rather than just asserting
// on the config shape.
function captureLogger() {
  const lines = [];
  const stream = { write: (chunk) => lines.push(chunk) };
  return { logger: pino({ redact: REDACT_CONFIG }, stream), lines };
}

test('the Authorization header is redacted, not logged verbatim', () => {
  const { logger, lines } = captureLogger();
  logger.info({ req: { headers: { authorization: 'Bearer super-secret-admin-token' } } }, 'request');

  const logged = lines.join('');
  assert.ok(!logged.includes('super-secret-admin-token'), 'the raw secret must never appear in the log output');
  assert.ok(logged.includes('[redacted]'));
});

test('an API key sent via Authorization is redacted the same way', () => {
  const { logger, lines } = captureLogger();
  logger.info({ req: { headers: { authorization: 'Bearer ak_live_abcdef0123456789' } } }, 'request');

  assert.ok(!lines.join('').includes('ak_live_abcdef0123456789'));
});

test('other headers are logged normally — redaction is scoped, not blanket', () => {
  const { logger, lines } = captureLogger();
  logger.info({ req: { headers: { authorization: 'Bearer secret', 'content-type': 'application/json' } } }, 'request');

  assert.ok(lines.join('').includes('application/json'));
});

test('session tokens and claim secrets in the query string are scrubbed from logged urls', () => {
  const url = '/app/events?worker=GABC&token=eyJhbGciOi.secretsig&categories=a,b';
  const out = scrubUrl(url);
  assert.ok(!out.includes('secretsig'));
  assert.ok(out.includes('worker=GABC'));
  assert.ok(out.includes('token=%5Bredacted%5D'));
  assert.ok(!scrubUrl('/?session_id=cs_test_1&claim=deadbeef').includes('deadbeef'));
  assert.ok(!scrubUrl('/?session_id=cs_test_1&claim=deadbeef').includes('cs_test_1'));
});

test('urls without secret params are returned unchanged', () => {
  assert.equal(scrubUrl('/health'), '/health');
  assert.equal(scrubUrl('/oracle/abc?x=1'), '/oracle/abc?x=1');
  assert.equal(scrubUrl(undefined), undefined);
});

test('param names are matched case-insensitively', () => {
  assert.ok(!scrubUrl('/x?Token=abc123').includes('abc123'));
});

test('the real http logger never writes a query-string token', async () => {
  const express = (await import('express')).default;
  const pinoHttp = (await import('pino-http')).default;
  const lines = [];
  const app = express();
  app.use(pinoHttp({ logger: pino({ redact: REDACT_CONFIG }, { write: (c) => lines.push(c) }), serializers: { req: scrubReq } }));
  app.get('/app/events', (req, res) => res.json({ ok: req.query.token === 'tok-SECRET' }));
  const server = app.listen(0);
  try {
    const { port } = server.address();
    const body = await (await fetch(`http://127.0.0.1:${port}/app/events?worker=G1&token=tok-SECRET`)).json();
    assert.equal(body.ok, true, 'the handler still sees the real token');
    await new Promise((r) => setTimeout(r, 50));
    const logged = lines.join('');
    assert.ok(logged.includes('/app/events'), 'the request was logged');
    assert.ok(!logged.includes('tok-SECRET'), 'the token must not appear in the log');
  } finally {
    server.close();
  }
});

test('secrets in the Referer header are scrubbed without touching the live request headers', () => {
  const headers = { referer: 'https://x.test/?session_id=cs_test_1&claim=deadbeef', host: 'x.test' };
  const out = scrubReq({ url: '/health', headers });
  assert.ok(!out.headers.referer.includes('deadbeef') && !out.headers.referer.includes('cs_test_1'));
  assert.equal(out.headers.host, 'x.test');
  assert.ok(headers.referer.includes('deadbeef'));
});
