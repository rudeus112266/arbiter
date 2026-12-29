import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, TransactionBuilder, Account, Operation } from '@stellar/stellar-sdk';
import { createSession, safeStorage, NETWORK_PASSPHRASE } from './session.js';

function memoryStorage() {
  const m = new Map();
  return {
    m,
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => m.set(k, String(v)),
    removeItem: (k) => m.delete(k),
  };
}

const json = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Behaves like the backend's challenge/session routes, signature check included. */
function fakeServer({ ttlMs = 3_600_000 } = {}) {
  const s = { challenges: 0, sessions: 0, valid: new Set(), failNextSessions: 0, beforeSession: null };
  s.fetchFn = async (url, opts) => {
    const [, address, tail] = url.match(/\/workers\/(G\w+)\/(session.*)$/);
    if (tail === 'session/challenge') {
      s.challenges += 1;
      const tx = new TransactionBuilder(new Account(address, '0'), { fee: '100', networkPassphrase: NETWORK_PASSPHRASE })
        .addOperation(Operation.manageData({ name: 'arbiter-auth', value: `n${s.challenges}` }))
        .setTimeout(300)
        .build();
      return json(200, { xdr: tx.toXDR() });
    }
    await s.beforeSession?.();
    if (s.failNextSessions > 0) {
      s.failNextSessions -= 1;
      return json(401, { error: 'challenge verification failed' });
    }
    const tx = TransactionBuilder.fromXDR(JSON.parse(opts.body).signedXdr, NETWORK_PASSPHRASE);
    if (!Keypair.fromPublicKey(address).verify(tx.hash(), tx.signatures[0].signature())) return json(401, { error: 'bad signature' });
    s.sessions += 1;
    const token = `t${s.sessions}`;
    s.valid.add(token);
    return json(200, { token, expiresAt: Date.now() + ttlMs });
  };
  return s;
}

function signer(kp) {
  return async (xdr, { networkPassphrase }) => {
    const tx = TransactionBuilder.fromXDR(xdr, networkPassphrase);
    tx.sign(kp);
    return { signedTxXdr: tx.toXDR() };
  };
}

function fakeKit(kp, { pick = { id: 'freighter' }, getAddress, signTransaction } = {}) {
  const kit = { prompts: 0, walletId: null };
  kit.openModal = async ({ onWalletSelected, onClosed }) => {
    if (pick) onWalletSelected(pick);
    else onClosed({ code: -1, message: 'closed' });
  };
  kit.setWallet = (id) => { kit.walletId = id; };
  kit.getAddress = getAddress || (async () => ({ address: kp.publicKey() }));
  kit.signTransaction = async (...a) => { kit.prompts += 1; return (signTransaction || signer(kp))(...a); };
  return kit;
}

/** One browser: storage outlives "pages" (sessions) created on it. */
function browser({ server = fakeServer(), kit, kp = Keypair.random() } = {}) {
  const local = memoryStorage();
  const tab = memoryStorage();
  const wallet = { address: kp.publicKey(), signTransaction: signer(kp) };
  let hasKey = false;
  const page = (extra = {}) => createSession({
    fetchFn: server.fetchFn,
    local,
    tab,
    loadKit: async () => kit,
    loadLocalWallet: async () => ({
      createOrLoadLocalWallet: () => { hasKey = true; return wallet; },
      loadLocalWallet: () => (hasKey ? wallet : null),
    }),
    ...extra,
  });
  return { server, local, tab, page, kp, forgetKey: () => { hasKey = false; } };
}

test('quick start logs in, and a refresh restores it with the same token', async () => {
  const b = browser();
  const first = b.page();
  assert.deepEqual(await first.quickStart(), { address: b.kp.publicKey(), type: 'local' });
  const token = await first.ensureSession();

  const second = b.page();
  assert.deepEqual(await second.restore(), { address: b.kp.publicKey(), type: 'local' });
  assert.equal(await second.ensureSession(), token);
  assert.equal(b.server.sessions, 1);
});

test('restore with nothing saved, or a corrupted entry, stays logged out and creates no wallet', async () => {
  const b = browser();
  assert.equal(await b.page().restore(), null);
  b.local.setItem('arbiter_last_wallet', '{oops');
  assert.equal(await b.page().restore(), null);
  b.local.setItem('arbiter_last_wallet', JSON.stringify({ type: 'local', address: b.kp.publicKey() }));
  assert.equal(await b.page().restore(), null, 'key was cleared');
  assert.equal(b.page().getAddress(), null);
});

test('an extension user is restored without a pop-up; silent never prompts', async () => {
  const kp = Keypair.random();
  const kit = fakeKit(kp);
  const b = browser({ kit });
  await b.page().connectExtension();
  kit.walletId = null;

  const s = b.page();
  assert.deepEqual(await s.restore(), { address: kp.publicKey(), type: 'extension' });
  assert.equal(await s.ensureSession({ silent: true }), null);
  assert.equal(await s.withSession(() => assert.fail('must not send'), { silent: true }), null);
  assert.equal(kit.prompts, 0);

  assert.equal(await s.ensureSession(), 't1');
  assert.equal(kit.prompts, 1);
  assert.equal(kit.walletId, 'freighter', 'kit pointed back at the chosen wallet');
  assert.equal(await b.page().restore().then(() => 'ok'), 'ok');
});

test('closing the wallet picker resolves null and leaves the user logged out', async () => {
  const b = browser({ kit: fakeKit(Keypair.random(), { pick: null }) });
  const s = b.page();
  assert.equal(await s.connectExtension(), null);
  assert.equal(s.getAddress(), null);
  assert.equal(b.local.m.size, 0);
});

test('a wallet that errors or never answers rejects instead of hanging', async () => {
  const bad = browser({ kit: fakeKit(null, { getAddress: async () => { throw { code: -3, message: 'locked' }; } }) });
  await assert.rejects(bad.page().connectExtension(), { message: 'locked' });
  const mute = browser({ kit: fakeKit(null, { getAddress: () => new Promise(() => {}) }) });
  await assert.rejects(mute.page({ walletTimeoutMs: 10 }).connectExtension(), /did not respond/);
});

test('concurrent ensureSession calls share one login', async () => {
  const b = browser();
  const s = b.page();
  await s.quickStart();
  assert.deepEqual(await Promise.all([s.ensureSession(), s.ensureSession()]), ['t1', 't1']);
  assert.equal(b.server.challenges, 1);
});

test('a rejected signature surfaces and the next attempt works', async () => {
  const kp = Keypair.random();
  let refuse = true;
  const kit = fakeKit(kp, { signTransaction: async (...a) => { if (refuse) throw { code: -4, message: 'no' }; return signer(kp)(...a); } });
  const s = browser({ kit }).page();
  await s.connectExtension();
  await assert.rejects(s.ensureSession(), { code: -4 });
  refuse = false;
  assert.equal(await s.ensureSession(), 't1');
});

test('withSession re-authenticates once on 401 and resends', async () => {
  const b = browser();
  const s = b.page();
  await s.quickStart();
  await s.ensureSession();
  b.server.valid.clear(); // server restarted with a new secret
  const sent = [];
  const res = await s.withSession(async (t) => { sent.push(t); return new Response(null, { status: b.server.valid.has(t) ? 200 : 401 }); });
  assert.equal(res.status, 200);
  assert.deepEqual(sent, ['t1', 't2']);
});

test('withSession gives up after a second 401', async () => {
  const s = browser().page();
  await s.quickStart();
  let calls = 0;
  const res = await s.withSession(async () => { calls += 1; return new Response(null, { status: 401 }); });
  assert.equal(res.status, 401);
  assert.equal(calls, 2);
});

test('an expired token is not reused', async () => {
  const b = browser({ server: fakeServer({ ttlMs: 30_000 }) }); // inside the safety margin
  const s = b.page();
  await s.quickStart();
  await s.ensureSession();
  assert.equal(await s.ensureSession(), 't2');
});

test('a token for another address is never used', async () => {
  const b = browser();
  b.tab.setItem('arbiter_session', JSON.stringify({ address: Keypair.random().publicKey(), token: 'theirs', expiresAt: Date.now() + 1e7 }));
  const s = b.page();
  await s.quickStart();
  assert.equal(await s.ensureSession(), 't1');
});

test('logout clears the login; logging out mid-login leaves no token behind', async () => {
  const b = browser();
  const s = b.page();
  await s.quickStart();
  b.server.beforeSession = async () => s.logout();
  await assert.rejects(s.ensureSession(), /logged out/);
  assert.equal(b.tab.m.size, 0);
  assert.equal(b.local.m.size, 0);
  await assert.rejects(s.ensureSession(), /log in first/);
  await assert.rejects(s.signTransaction('x'), /log in first/);
});

test('a lost challenge race is retried for quick start but not for an extension', async () => {
  const b = browser();
  const s = b.page();
  await s.quickStart();
  b.server.failNextSessions = 1;
  assert.equal(await s.ensureSession(), 't1');

  const kp = Keypair.random();
  const kit = fakeKit(kp);
  const e = browser({ kit });
  const es = e.page();
  await es.connectExtension();
  e.server.failNextSessions = 1;
  await assert.rejects(es.ensureSession(), /challenge verification failed/);
  assert.equal(kit.prompts, 1);
});

test('signing with a different extension account is explained', async () => {
  const kit = fakeKit(Keypair.random(), { signTransaction: async () => ({ signedTxXdr: 'x', signerAddress: 'GOTHER' }) });
  const s = browser({ kit }).page();
  await s.connectExtension();
  await assert.rejects(s.signTransaction('x'), /different account/);
});

test('blocked browser storage falls back to memory', () => {
  const s = safeStorage(() => { throw new Error('SecurityError'); });
  s.setItem('a', '1');
  assert.equal(s.getItem('a'), '1');
  s.removeItem('a');
  assert.equal(s.getItem('a'), null);
});
