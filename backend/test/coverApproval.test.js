import test from 'node:test';
import assert from 'node:assert/strict';
import { Keypair, StrKey } from '@stellar/stellar-sdk';
import { signApproval } from '../src/coverApproval.js';

// The contract's test accepts_a_signature_made_by_the_server verifies these
// same bytes. If this has to change, so does the contract.
test('the approval is the one the contract accepts', () => {
  const sig = signApproval(Keypair.fromRawEd25519Seed(Buffer.alloc(32, 1)), {
    networkPassphrase: 'Test SDF Network ; September 2015',
    contractId: StrKey.encodeContract(Buffer.alloc(32, 7)),
    buyer: Keypair.fromRawEd25519Seed(Buffer.alloc(32, 2)).publicKey(),
    coverId: '18446744073709551615',
    claimHash: 'ab'.repeat(32),
    validUntil: 1_800_000_000,
  });
  assert.equal(sig.toString('hex'), '2b41fc968f8b9954d210c284275ef68d2a83e1979c29d7508c58670cf6eb27f96cbbdf1f4195d4013d4d400295b61253230f9845cc7e6a5e01582030daa72508');
});
