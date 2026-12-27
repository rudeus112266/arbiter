import './helpers/chainEnv.js';

import test from 'node:test';
import assert from 'node:assert/strict';
import { xdr } from '@stellar/stellar-sdk';
import { EXPECTED_INTERFACE, interfaceMismatches, checkContractInterface } from '../src/contractCheck.js';
import { spawnServer } from './helpers/spawnServer.js';

const T = xdr.ScSpecTypeDef;
const TYPES = {
  Address: T.scSpecTypeAddress(),
  U64: T.scSpecTypeU64(),
  I128: T.scSpecTypeI128(),
  'Vec<Address>': T.scSpecTypeVec(new xdr.ScSpecTypeVec({ elementType: T.scSpecTypeAddress() })),
};

/** A wasm file holding nothing but a contract spec, as `stellar contract build` embeds it. */
function wasmWith(functions) {
  const spec = Buffer.concat(Object.entries(functions).map(([name, args]) => xdr.ScSpecEntry.scSpecEntryFunctionV0(new xdr.ScSpecFunctionV0({
    doc: '',
    name,
    inputs: args.split(', ').map((t, i) => new xdr.ScSpecFunctionInputV0({ doc: '', name: `a${i}`, type: TYPES[t] })),
    outputs: [],
  })).toXDR()));
  const leb = (n) => { const out = []; do { out.push((n & 127) | (n > 127 ? 128 : 0)); n >>= 7; } while (n); return Buffer.from(out); };
  const name = Buffer.from('contractspecv0');
  const body = Buffer.concat([leb(name.length), name, spec]);
  return Buffer.concat([Buffer.from([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 0]), leb(body.length), body]);
}

function recorder() {
  const lines = [];
  const at = (level) => (fields, msg) => lines.push({ level, ...fields, msg });
  return { lines, error: at('error'), warn: at('warn'), info: at('info') };
}

test('the contract this code was written for matches; extra functions are fine', () => {
  assert.deepEqual(interfaceMismatches(wasmWith(EXPECTED_INTERFACE)), []);
  assert.deepEqual(interfaceMismatches(wasmWith({ ...EXPECTED_INTERFACE, brand_new: 'U64' })), []);
});

test('an older contract is an error that names what differs', async () => {
  const { withdraw_to: _gone, ...older } = { ...EXPECTED_INTERFACE, withdraw: 'Address' };
  const log = recorder();
  assert.equal(await checkContractInterface({ fetchWasm: async () => wasmWith(older), log }), 'mismatch');
  assert.equal(log.lines.length, 1);
  assert.equal(log.lines[0].level, 'error');
  assert.deepEqual(log.lines[0].mismatches, [
    'withdraw takes (Address), this backend sends (Address, I128)',
    'withdraw_to(Address, Address, I128) does not exist',
  ]);
  assert.match(log.lines[0].msg, /CONTRACT MISMATCH/);
});

test('not being able to read the contract, or make sense of it, is only a warning', async () => {
  for (const fetchWasm of [async () => { throw Object.assign(new Error('rpc'), { status: 400 }); }, async () => Buffer.from('not wasm')]) {
    const log = recorder();
    assert.equal(await checkContractInterface({ fetchWasm, log }), 'unknown');
    assert.deepEqual(log.lines.map((l) => l.level), ['warn']);
  }
});

test('the server starts and serves while the check cannot reach the network', async () => {
  const server = await spawnServer({}, { preload: 'chainServer.js' });
  try {
    assert.equal((await fetch(`${server.base}/health`)).status, 200);
    await new Promise((r) => setTimeout(r, 200));
    assert.match(server.output, /could not read the contract to check/);
    assert.equal(server.child.exitCode, null);
  } finally {
    await server.stop();
  }
});
