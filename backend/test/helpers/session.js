import { TransactionBuilder } from '@stellar/stellar-sdk';
import { postJson } from './spawnServer.js';

export const PASSPHRASE = 'Test SDF Network ; September 2015';

export function signXdr(xdr, keypair) {
  const tx = TransactionBuilder.fromXDR(xdr, PASSPHRASE);
  tx.sign(keypair);
  return tx.toXDR();
}

/** Logs in over HTTP exactly like the app does; returns the session token. */
export async function login(base, keypair, kind = 'payers') {
  const url = `${base}/${kind}/${keypair.publicKey()}/session`;
  const { xdr } = await (await postJson(`${url}/challenge`, {})).json();
  return (await (await postJson(url, { signedXdr: signXdr(xdr, keypair) })).json()).token;
}
