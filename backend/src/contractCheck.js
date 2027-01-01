import { contract, StrKey } from '@stellar/stellar-sdk';
import { config } from './config.js';
import { getServer } from './stellarClient.js';
import { withRetry } from './retry.js';
import { logger } from './logger.js';

/**
 * The contract functions this backend and its web app call, with the
 * argument types they send. A deployment pointed at an older build of the
 * contract otherwise looks healthy until the first user tries the one
 * function that changed — with their money already in it.
 */
export const EXPECTED_INTERFACE = Object.freeze({
  submit: 'Address, U64, I128',
  deposit: 'Address, I128',
  withdraw_balance: 'Address, I128',
  get_balance: 'Address',
  charge: 'Address, U64, I128',
  resolve: 'U64, Vec<Address>, Vec<Address>',
  refund: 'U64',
  refund_timeout: 'U64',
  get_question: 'U64',
  stake: 'Address, I128',
  get_stake: 'Address',
  withdraw: 'Address, I128',
  withdraw_to: 'Address, Address, I128',
  get_owed: 'Address',
  touch: 'Address',
});

function typeName(type) {
  const name = type.switch().name.replace('scSpecType', '');
  return name === 'Vec' ? `Vec<${typeName(type.vec().elementType())}>` : name;
}

/** Human-readable differences between a contract's wasm and what we call. */
export function interfaceMismatches(wasm, expected = EXPECTED_INTERFACE) {
  const actual = new Map(
    contract.Spec.fromWasm(wasm).funcs().map((fn) => [fn.name().toString(), fn.inputs().map((i) => typeName(i.type())).join(', ')]),
  );
  return Object.entries(expected).flatMap(([name, args]) => {
    if (!actual.has(name)) return [`${name}(${args}) does not exist`];
    return actual.get(name) === args ? [] : [`${name} takes (${actual.get(name)}), this backend sends (${args})`];
  });
}

/**
 * Startup check, never awaited by startup: logs an error if the configured
 * contract isn't the one this code was written for, and only a warning if
 * that couldn't be found out. Never throws.
 */
export async function checkContractInterface({ fetchWasm = (id) => getServer().getContractWasmByContractId(id), log = logger } = {}) {
  const { contractId } = config;
  if (!StrKey.isValidContract(contractId)) {
    log.error({ contractId }, 'ORACLE_CONTRACT_ID is not a contract address — every payment will fail');
    return 'mismatch';
  }
  let mismatches;
  try {
    mismatches = interfaceMismatches(await withRetry(() => fetchWasm(contractId), { attempts: 3, timeoutMs: 15_000, baseDelayMs: 500, label: 'read contract interface' }));
  } catch (err) {
    log.warn({ err, contractId }, 'could not read the contract to check that its version matches this backend');
    return 'unknown';
  }
  if (mismatches.length > 0) {
    log.error({ contractId, mismatches }, `CONTRACT MISMATCH: ORACLE_CONTRACT_ID points at a different version than this backend expects — ${mismatches.join('; ')}. Deploy the current contract and update ORACLE_CONTRACT_ID`);
    return 'mismatch';
  }
  log.info({ contractId }, 'contract interface matches this backend');
  return 'ok';
}
