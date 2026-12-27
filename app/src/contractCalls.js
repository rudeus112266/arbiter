import { Contract, TransactionBuilder, Address, nativeToScVal, rpc } from '@stellar/stellar-sdk';
import { BACKEND_URL } from './backendUrl.js';

const SOROBAN_RPC_URL = import.meta.env.VITE_SOROBAN_RPC_URL || 'https://soroban-testnet.stellar.org';
const NETWORK_PASSPHRASE = import.meta.env.VITE_NETWORK_PASSPHRASE || 'Test SDF Network ; September 2015';
const BUILD_CONTRACT_ID = import.meta.env.VITE_ORACLE_CONTRACT_ID || '';

let contractIdPromise = null;
/** The escrow contract: fixed at build time if set, otherwise whatever the
 * backend serving this page is configured with. A failed lookup is retried on
 * the next call instead of being remembered. */
export function getContractId() {
  if (BUILD_CONTRACT_ID) return Promise.resolve(BUILD_CONTRACT_ID);
  if (!contractIdPromise) {
    contractIdPromise = fetch(`${BACKEND_URL}/config`)
      .then((res) => (res.ok ? res.json() : {}))
      .then(({ contractId }) => {
        if (!contractId) throw new Error('payments are not set up on this server');
        return contractId;
      });
    contractIdPromise.catch(() => { contractIdPromise = null; });
  }
  return contractIdPromise;
}

let server = null;
function getServer() {
  if (!server) server = new rpc.Server(SOROBAN_RPC_URL, { allowHttp: SOROBAN_RPC_URL.startsWith('http://') });
  return server;
}

/** Builds a simulated+assembled (but unsigned) contract-call transaction
 * for `sourceAddress` to sign with their own wallet. Uses a nominal fee —
 * the worker never actually pays it, since these calls are always relayed
 * through a /sponsor/* fee-bump endpoint so a zero-XLM worker can stake and
 * withdraw just like they can answer questions. */
async function buildUnsignedCallXdr(sourceAddress, method, args) {
  const srv = getServer();
  const account = await srv.getAccount(sourceAddress);
  const contract = new Contract(await getContractId());
  const tx = new TransactionBuilder(account, { fee: '100', networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(contract.call(method, ...args))
    .setTimeout(60)
    .build();
  const prepared = await srv.prepareTransaction(tx);
  return prepared.toXDR();
}

export async function buildStakeXdr(workerAddress, amountStroops) {
  return buildUnsignedCallXdr(workerAddress, 'stake', [
    new Address(workerAddress).toScVal(),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

/** The payer's own escrow payment for one question, at the quoted price. */
export async function buildSubmitXdr(payerAddress, questionId, amountStroops) {
  return buildUnsignedCallXdr(payerAddress, 'submit', [
    new Address(payerAddress).toScVal(),
    nativeToScVal(BigInt(questionId), { type: 'u64' }),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

export async function buildWithdrawXdr(workerAddress, amountStroops) {
  return buildUnsignedCallXdr(workerAddress, 'withdraw', [
    new Address(workerAddress).toScVal(),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

/** Same withdrawal, routed to `beneficiaryAddress` instead of the signing
 * key — `workerAddress` still signs and still owns the balance drawn down. */
export async function buildWithdrawToXdr(workerAddress, beneficiaryAddress, amountStroops) {
  return buildUnsignedCallXdr(workerAddress, 'withdraw_to', [
    new Address(workerAddress).toScVal(),
    new Address(beneficiaryAddress).toScVal(),
    nativeToScVal(BigInt(amountStroops), { type: 'i128' }),
  ]);
}

export { NETWORK_PASSPHRASE };
