import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createCoverClient } from './coverClient.js';

const json = (body, status = 200) => new Response(JSON.stringify(body), { status });
const offer = { token: 'sealed', claim: {} };

/** `replies`: path -> a function of the call count, giving a Response or throwing. */
function setup(replies, account = {}) {
  const sent = [];
  let address = null;
  const session = {
    getAddress: () => address,
    restore: async () => null,
    quickStart: async () => { address = 'GME'; return { address }; },
    withSession: (send) => send('tok'),
    signTransaction: async (xdr) => ({ signedTxXdr: `signed ${xdr}` }),
  };
  const client = createCoverClient({
    session,
    sleep: async () => {},
    loadAccount: async () => ({ load: async () => ({ ready: true, balance: '5' }), ...account }),
    fetchFn: async (path, init) => {
      sent.push([path, init?.body && JSON.parse(init.body)]);
      return replies[path](sent.filter(([p]) => p === path).length);
    },
  });
  return { client, sent, count: (path) => sent.filter(([p]) => p === path).length };
}
const lost = () => { throw new TypeError('Failed to fetch'); };

test('taking cover signs what the server prepared and sends it once', async () => {
  const { client, sent } = setup({ '/covers': () => json({ id: '7', xdr: 'x' }), '/covers/7/pay': () => json({ id: '7', status: 'active' }) });
  assert.equal((await client.takeCover(offer, { fee: '1' })).status, 'active');
  assert.deepEqual(sent, [['/covers', { offer: 'sealed', agreed: true, address: 'GME', token: 'tok' }], ['/covers/7/pay', { xdr: 'signed x' }]]);
});

test('a lost, failed or uncertain reply is looked up, never paid again', async () => {
  for (const reply of [lost, () => json({}, 502), () => json({ status: 'unpaid', pending: true })]) {
    const { client, count } = setup({
      '/covers': () => json({ id: '7', xdr: 'x' }), '/covers/7/pay': reply,
      '/covers/7': (n) => (n < 3 ? json({ status: 'unpaid' }) : json({ id: '7', status: 'active' })),
    });
    assert.equal((await client.takeCover(offer, { fee: '1' })).status, 'active');
    assert.equal(count('/covers/7/pay'), 1);
  }
});

test('when it stays uncertain the buyer is told to look before trying again', async () => {
  const { client } = setup({ '/covers': () => json({ id: '7', xdr: 'x' }), '/covers/7/pay': lost, '/covers/7': () => json({ status: 'unpaid' }) });
  await assert.rejects(client.takeCover(offer, { fee: '1' }), /before trying again/);
});

test('a refusal is shown in the server\'s words and nothing is signed', async () => {
  const { client, count } = setup({ '/covers': () => json({ error: 'you already have as many covers as one person may hold' }, 409), '/covers/7/pay': () => json({}) });
  await assert.rejects(client.takeCover(offer, { fee: '1' }), /as many covers/);
  assert.equal(count('/covers/7/pay'), 0);
});

test('a new person is set up and given test money first; one who spent it is told', async () => {
  const steps = [];
  let balance = 0;
  const account = (claimed) => ({
    load: async () => ({ ready: steps.includes('setUp'), balance }),
    setUp: async () => { steps.push('setUp'); },
    claimTestUsdc: async () => { steps.push('faucet'); balance = claimed ? 0 : 5; return claimed ? { alreadyClaimed: true } : { amount: '5' }; },
    waitForFunds: async () => true,
  });
  const replies = { '/covers': () => json({ id: '7', xdr: 'x' }), '/covers/7/pay': () => json({ status: 'active' }) };
  await setup(replies, account(false)).client.takeCover(offer, { fee: '1' });
  assert.deepEqual(steps, ['setUp', 'faucet']);
  balance = 0;
  const spent = setup(replies, account(true));
  await assert.rejects(spent.client.takeCover(offer, { fee: '1' }), /not enough left/);
  assert.equal(spent.sent.length, 0);
});

test('a challenge with a lost reply is looked up under the hunter\'s own', async () => {
  const { client, count } = setup({
    '/covers/7/challenge': () => json({ evidence: 'e', xdr: 'x' }), '/covers/7/challenge/e/pay': lost,
    '/covers/mine': (n) => json({ covers: [], hunts: n < 2 ? [] : [{ id: '7', result: 'open' }] }),
  });
  await client.challenge('7', { ground: 'no_case' }, { bond: '2' });
  assert.equal(count('/covers/7/challenge/e/pay'), 1);
});
