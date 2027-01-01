import test from 'node:test';
import assert from 'node:assert/strict';
import { clientKey } from '../src/rateLimit.js';

test('one IPv6 network is one visitor, IPv4 addresses are separate', () => {
  assert.equal(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:2:ffff:1:2:3'));
  assert.notEqual(clientKey('2001:db8:1:2::1'), clientKey('2001:db8:1:3::1'));
  assert.equal(clientKey('2001:db8::1'), clientKey('2001:0db8:0:0:5::'));
  assert.notEqual(clientKey('203.0.113.1'), clientKey('203.0.113.2'));
  assert.equal(clientKey('::ffff:203.0.113.1'), clientKey('203.0.113.1'));
  assert.equal(clientKey(undefined), 'unknown');
});
