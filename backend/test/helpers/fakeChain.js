// An in-memory ledger behind the same two SDK clients the backend uses
// (Soroban RPC and Horizon), so the real settlement, relay, onboarding and
// faucet code runs unchanged. Import chainEnv.js before this one.
import { Account, Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { getServer } from '../../src/stellarClient.js';
import { getHorizon } from '../../src/sponsor.js';

export const chain = {
  seq: 100n, // platform account's current sequence
  questions: new Map(), // id -> { payer, amount, status }
  accounts: new Map(), // address -> { usdc: number | null } (null = no trustline)
  applied: [], // every applied call, in order: ['resolve', '1', ...]
  calls: [], // every attempt, applied or not
  // method -> list of behaviours consumed one per attempt:
  //  'drop'  the network never saw it
  //  'late'  it was applied, but we only ever hear a timeout
  //  'fail'  definite on-chain failure
  behave: {},
  readsFail: 0, // how many get_question reads to fail (Infinity = all)
  reads: 0,
  others: new Map(), // further contracts (see fakeCover.js): id -> { apply(method, args, dryRun), view(method, args) }
  staleAccountReads: 0, // how many RPC account reads hit a server that is behind
  reset() {
    this.seq = 100n;
    this.questions.clear();
    this.accounts.clear();
    this.applied.length = 0;
    this.calls.length = 0;
    this.behave = {};
    this.readsFail = 0;
    this.reads = 0;
    this.staleAccountReads = 0;
    results.clear();
    relayed.clear();
    relayedInner.clear();
  },
  count(method) {
    return this.applied.filter(([m]) => m === method).length;
  },
};

const results = new Map(); // hash -> 'SUCCESS' | 'FAILED'
const relayed = new Set(); // hashes of relayed calls that landed
const relayedInner = new Set(); // the calls themselves: each sequence number works once
const hashOf = (tx) => tx.hash().toString('hex');

function decodeInvocation(tx) {
  const call = tx.operations[0].func.invokeContract();
  return { method: call.functionName().toString(), args: call.args().map(scValToNative), contract: Address.fromScAddress(call.contractAddress()).toString() };
}

function assertPending(id) {
  if (chain.questions.get(id)?.status !== 'Pending') throw new Error('HostError: Error(Contract, #6)');
}

function applyInvocation({ method, args, contract }, { dryRun = false } = {}) {
  const other = chain.others.get(contract);
  if (other) {
    other.apply(method, args, dryRun);
    if (!dryRun) chain.applied.push([method, ...args]);
    return;
  }
  const id = String(method === 'submit' || method === 'charge' ? args[1] : args[0]);
  if (method === 'submit' || method === 'charge') {
    if (chain.questions.has(id)) throw new Error('HostError: Error(Contract, #4)');
    if (!dryRun) chain.questions.set(id, { payer: args[0], amount: args[2], status: 'Pending' });
  } else if (method === 'resolve' || method === 'refund') {
    assertPending(id);
    if (!dryRun) chain.questions.get(id).status = method === 'resolve' ? 'Resolved' : 'Refunded';
  }
  if (!dryRun) chain.applied.push([method, id, ...args.slice(1)]);
}

const describeTx = (tx) => (tx.operations[0].type === 'invokeHostFunction' ? decodeInvocation(tx).method : tx.operations[0].type);

function applyPayment(tx) {
  const op = tx.operations[0];
  const account = chain.accounts.get(op.destination);
  if (!account || account.usdc === null) return false;
  account.usdc += Number(op.amount);
  chain.applied.push(['payment', op.destination, op.amount]);
  return true;
}

const rpcServer = getServer();
rpcServer.getAccount = async (address) => {
  if (chain.staleAccountReads > 0) {
    chain.staleAccountReads -= 1;
    throw new Error(`Account not found: ${address}`);
  }
  return new Account(address, String(chain.seq));
};
rpcServer.prepareTransaction = async (tx) => {
  applyInvocation(decodeInvocation(tx), { dryRun: true });
  return tx;
};
rpcServer.sendTransaction = async (tx) => {
  const name = describeTx(tx);
  const behaviour = chain.behave[name]?.shift();
  chain.calls.push(name);
  if (behaviour === 'drop') throw new Error('socket hang up');
  if (BigInt(tx.sequence) !== chain.seq + 1n) return { status: 'ERROR', errorResult: 'txBadSeq', hash: hashOf(tx) };
  chain.seq += 1n;
  if (behaviour === 'fail') {
    results.set(hashOf(tx), 'FAILED');
  } else {
    const ok = name === 'payment' ? applyPayment(tx) : (applyInvocation(decodeInvocation(tx)), true);
    if (behaviour !== 'late') results.set(hashOf(tx), ok ? 'SUCCESS' : 'FAILED');
  }
  return { status: 'PENDING', hash: hashOf(tx) };
};
rpcServer.getContractWasmByContractId = async () => {
  throw Object.assign(new Error('no wasm on the fake chain'), { status: 400 });
};
rpcServer.pollTransaction = async (hash) => ({ status: results.get(hash) ?? 'NOT_FOUND' });
rpcServer.simulateTransaction = async (tx) => {
  const { method, args, contract } = decodeInvocation(tx);
  if (chain.others.has(contract)) return chain.others.get(contract).view(method, args);
  if (method !== 'get_question') return { result: { retval: nativeToScVal(0n, { type: 'i128' }) } };
  chain.reads += 1;
  if (chain.readsFail > 0) {
    chain.readsFail -= 1;
    throw Object.assign(new Error('rpc down'), { status: 400 }); // 400: not retried, keeps tests fast
  }
  const q = chain.questions.get(String(args[0]));
  if (!q) return { error: 'HostError: Error(Contract, #5)' };
  const field = (key, val) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  return {
    result: {
      retval: xdr.ScVal.scvMap([
        field('amount', nativeToScVal(BigInt(q.amount), { type: 'i128' })),
        field('created_at', nativeToScVal(1, { type: 'u32' })),
        field('payer', new Address(q.payer).toScVal()),
        field('status', xdr.ScVal.scvVec([xdr.ScVal.scvSymbol(q.status)])),
      ]),
    },
  };
};

export function horizonError(status, transaction, operations) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    response: { status, data: { status, extras: { result_codes: { transaction, operations } } } },
  });
}

const horizon = getHorizon();
horizon.loadAccount = async (address) => {
  if (address === process.env.PLATFORM_ADDRESS) return Object.assign(new Account(address, String(chain.seq)), { balances: [] });
  const account = chain.accounts.get(address);
  if (!account) throw horizonError(404);
  const balances = [{ asset_type: 'native', balance: '0' }];
  if (account.usdc !== null) {
    balances.push({ asset_type: 'credit_alphanum4', asset_code: process.env.USDC_ASSET_CODE, asset_issuer: process.env.USDC_ASSET_ISSUER, balance: String(account.usdc) });
  }
  return Object.assign(new Account(address, '1'), { balances });
};
horizon.submitTransaction = async (tx) => {
  const inner = tx.innerTransaction ?? tx;
  const name = tx.innerTransaction ? describeTx(inner) : 'onboard';
  chain.calls.push(name);
  const behaviour = chain.behave[name]?.shift();
  if (behaviour === 'drop') throw horizonError(504);
  if (tx.innerTransaction) {
    if (relayedInner.has(hashOf(inner))) throw horizonError(400, 'tx_bad_seq');
    try {
      applyInvocation(decodeInvocation(inner)); // fee bumps don't use the platform's sequence
    } catch {
      throw horizonError(400, 'tx_failed');
    }
    relayedInner.add(hashOf(inner));
    relayed.add(hashOf(tx));
    if (behaviour === 'late') throw horizonError(504);
    return { hash: hashOf(tx) };
  }
  if (BigInt(tx.sequence) !== chain.seq + 1n) throw horizonError(400, 'tx_bad_seq');
  chain.seq += 1n;
  const creates = tx.operations.some((op) => op.type === 'createAccount');
  const worker = tx.operations[0].sponsoredId;
  if (creates && chain.accounts.has(worker)) throw horizonError(400, 'tx_failed', ['op_success', 'op_already_exists']);
  chain.accounts.set(worker, { usdc: 0 });
  chain.applied.push(['onboard', worker, creates]);
  return { hash: hashOf(tx) };
};
horizon.transactions = () => ({
  transaction: (hash) => ({
    call: async () => {
      if (!relayed.has(hash)) throw horizonError(404);
      return { hash, successful: true };
    },
  }),
});
