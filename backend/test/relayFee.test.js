import './helpers/chainEnv.js';

import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, Account, Address, Contract, TransactionBuilder, SorobanDataBuilder, nativeToScVal } from '@stellar/stellar-sdk';
import { chain } from './helpers/fakeChain.js';
import { feeBumpSubmitPayment } from '../src/sponsor.js';
import { config } from '../src/config.js';

beforeEach(() => chain.reset());

function signedSubmit(resourceFee) {
  const payer = Keypair.random();
  const tx = new TransactionBuilder(new Account(payer.publicKey(), '1'), { fee: '100', networkPassphrase: config.networkPassphrase })
    .addOperation(new Contract(config.contractId).call('submit', new Address(payer.publicKey()).toScVal(),
      nativeToScVal(7n, { type: 'u64' }), nativeToScVal(100n, { type: 'i128' })))
    .setSorobanData(new SorobanDataBuilder().setResourceFee(resourceFee).build())
    .setTimeout(60).build();
  tx.sign(payer);
  return { xdr: tx.toXDR(), payer: payer.publicKey() };
}

test('a relayed call with an ordinary resource fee goes through', async () => {
  const { xdr, payer } = signedSubmit('1000000');
  await feeBumpSubmitPayment(xdr, payer, '7', '100');
  assert.equal(chain.count('submit'), 1);
});

test('a relayed call may not commit the platform to an unusually large fee', async () => {
  const { xdr, payer } = signedSubmit('900000000');
  await assert.rejects(() => feeBumpSubmitPayment(xdr, payer, '7', '100'), /fee/);
  assert.equal(chain.calls.length, 0, 'nothing was submitted');
});

test('a relayed call that landed is a success even when every reply was lost', async () => {
  const { xdr, payer } = signedSubmit('1000000');
  chain.behave.submit = ['late', 'drop', 'drop'];
  const { hash } = await feeBumpSubmitPayment(xdr, payer, '7', '100');
  assert.match(hash, /^[0-9a-f]{64}$/);
  assert.equal(chain.count('submit'), 1);
});

test('a relayed call nobody can confirm is reported as unconfirmed, not as refused', async () => {
  const { xdr, payer } = signedSubmit('1000000');
  chain.behave.submit = ['drop', 'drop', 'drop'];
  await assert.rejects(() => feeBumpSubmitPayment(xdr, payer, '7', '100'), (err) => err.unconfirmed === true);
});
