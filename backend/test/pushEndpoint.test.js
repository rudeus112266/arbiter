import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanSubscription } from '../src/push.js';

const sub = (endpoint, extra = {}) => ({ endpoint, keys: { p256dh: 'a', auth: 'b' }, ...extra });

test('only public https push services are accepted', () => {
  for (const bad of ['http://push.example.com/x', 'https://localhost/x', 'https://127.0.0.1/x', 'https://2130706433/x', 'https://[::1]/x', 'https://redis/x',
    'https://api.railway.internal/x', 'https://printer.local/x', 'https://redis./x', 'https://push.example.com:6379/x', 'https://u:p@push.example.com/x', 'nonsense', 7, `https://push.example.com/${'x'.repeat(3000)}`]) {
    assert.equal(cleanSubscription(sub(bad)), null, String(bad).slice(0, 60));
  }
  for (const ok of ['https://fcm.googleapis.com/fcm/send/abc', 'https://updates.push.services.mozilla.com/wpush/v2/abc', 'https://web.push.apple.com/abc']) assert.ok(cleanSubscription(sub(ok)), ok);
});

test('only the fields a push needs are kept', () => {
  assert.deepEqual(cleanSubscription(sub('https://push.example.com/x', { junk: 'x'.repeat(50_000) })), sub('https://push.example.com/x'));
  assert.equal(cleanSubscription({ endpoint: 'https://push.example.com/x', keys: { p256dh: 'x'.repeat(5000), auth: 'b' } }), null);
  assert.equal(cleanSubscription({ endpoint: 'https://push.example.com/x' }), null);
});
