import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import * as lw from './localWallet.js';

const KEY = 'arbiter_local_wallet_secret';
beforeEach(() => {
  const m = new Map();
  globalThis.localStorage = {
    getItem: (k) => m.get(k) ?? null,
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
});

test('quick start creates one key and keeps it', () => {
  assert.equal(lw.savedAddress(), null);
  const { address } = lw.createOrLoadLocalWallet();
  assert.equal(lw.createOrLoadLocalWallet().address, address);
  assert.equal(lw.isBackedUp(), false);
  lw.markBackedUp();
  assert.equal(lw.isBackedUp(), true);
});

test('restoring a key logs in as that key and counts as backed up', () => {
  const kp = Keypair.random();
  assert.equal(lw.importLocalWallet(`  ${kp.secret()}\n`).address, kp.publicKey());
  assert.equal(lw.isBackedUp(), true);
});

test('a bad key is refused without echoing it or touching storage', () => {
  const kp = Keypair.random();
  const typo = `${kp.secret().slice(0, -1)}${kp.secret().endsWith('A') ? 'B' : 'A'}`;
  for (const bad of ['', 'hello', typo, null]) {
    assert.throws(() => lw.importLocalWallet(bad), (e) => /not a valid secret key/.test(e.message) && !(bad && e.message.includes(bad)));
  }
  assert.throws(() => lw.importLocalWallet(kp.publicKey()), /public address/);
  assert.equal(localStorage.getItem(KEY), null);
});

test('a different existing key is only replaced after confirmation', () => {
  const first = lw.createOrLoadLocalWallet();
  const other = Keypair.random();
  assert.throws(() => lw.importLocalWallet(other.secret()), (e) => e.code === 'WOULD_REPLACE' && e.message.includes(first.address) && !e.message.includes(other.secret()));
  assert.equal(lw.savedAddress(), first.address);
  assert.equal(lw.importLocalWallet(other.secret(), { replace: true }).address, other.publicKey());
});

test('restoring the key already here needs no confirmation', () => {
  lw.createOrLoadLocalWallet();
  assert.doesNotThrow(() => lw.importLocalWallet(lw.getLocalWalletSecret()));
});

test('a damaged saved key is reported, never silently replaced', () => {
  localStorage.setItem(KEY, 'garbage');
  assert.throws(() => lw.createOrLoadLocalWallet(), /damaged/);
  assert.equal(localStorage.getItem(KEY), 'garbage');
  const kp = Keypair.random();
  assert.throws(() => lw.importLocalWallet(kp.secret()), { code: 'WOULD_REPLACE' });
  assert.equal(lw.importLocalWallet(kp.secret(), { replace: true }).address, kp.publicKey());
});

test('a backup mark never carries over to a new key', () => {
  lw.createOrLoadLocalWallet();
  lw.markBackedUp();
  lw.removeLocalWallet();
  assert.equal(lw.savedAddress(), null);
  lw.createOrLoadLocalWallet();
  assert.equal(lw.isBackedUp(), false);
});
