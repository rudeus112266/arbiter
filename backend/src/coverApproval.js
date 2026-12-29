import { hash, nativeToScVal, xdr, Address } from '@stellar/stellar-sdk';

/**
 * The server's word that its own check backed this exact claim. The contract
 * rebuilds these bytes itself (approval_message in contracts/claim-cover) and
 * refuses cover without a matching signature. Both sides are tested against
 * the same fixed example.
 */
export function approvalMessage({ networkPassphrase, contractId, buyer, coverId, claimHash, validUntil }) {
  const bytes = (b) => xdr.ScVal.scvBytes(Buffer.from(b));
  return xdr.ScVal.scvVec([
    xdr.ScVal.scvSymbol('arbiter_cover_v1'),
    bytes(hash(Buffer.from(networkPassphrase))),
    new Address(contractId).toScVal(),
    new Address(buyer).toScVal(),
    nativeToScVal(BigInt(coverId), { type: 'u64' }),
    bytes(Buffer.from(claimHash, 'hex')),
    nativeToScVal(BigInt(validUntil), { type: 'u64' }),
  ]).toXDR();
}

export const signApproval = (keypair, fields) => keypair.sign(approvalMessage(fields));
