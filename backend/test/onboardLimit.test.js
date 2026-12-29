import './helpers/chainEnv.js';
import './helpers/onboardLimitEnv.js';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair } from '@stellar/stellar-sdk';
import { chain } from './helpers/fakeChain.js';
import { signXdr } from './helpers/session.js';
import { buildSponsoredOnboardTx, finalizeSponsoredOnboardTx, OnboardLimitError } from '../src/sponsor.js';

const onboard = async (kp) => finalizeSponsoredOnboardTx(signXdr((await buildSponsoredOnboardTx(kp.publicKey())).xdr, kp));

test('sponsored signups stop at the daily limit, and failed ones do not count', async () => {
  chain.behave = { onboard: ['drop', 'drop'] }; // both tries of the first signup
  await assert.rejects(() => onboard(Keypair.random()));

  // Built before the limit is reached, submitted after.
  const late = Keypair.random();
  await onboard(Keypair.random());
  const lateXdr = signXdr((await buildSponsoredOnboardTx(late.publicKey())).xdr, late);
  await onboard(Keypair.random());

  await assert.rejects(() => buildSponsoredOnboardTx(Keypair.random().publicKey()), OnboardLimitError);
  await assert.rejects(() => finalizeSponsoredOnboardTx(lateXdr), OnboardLimitError);
  assert.equal(chain.count('onboard'), 2);
});

test('a wallet that is already set up is still told so at the limit', async () => {
  const address = Keypair.random().publicKey();
  chain.accounts.set(address, { usdc: 1 });
  assert.deepEqual(await buildSponsoredOnboardTx(address), { alreadyOnboarded: true });
});
