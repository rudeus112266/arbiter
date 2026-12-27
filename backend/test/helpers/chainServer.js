// Preload for spawnServer(): the real server on top of fakeChain. Seed
// accounts with FAKE_ACCOUNTS='{"G...":{"usdc":null}}' and transaction
// behaviours with FAKE_BEHAVE='{"payment":["late"]}'. Every transaction the
// network sees is printed as "CHAIN <method>".
import './chainEnv.js';
import { chain } from './fakeChain.js';

for (const [address, account] of Object.entries(JSON.parse(process.env.FAKE_ACCOUNTS || '{}'))) chain.accounts.set(address, account);
chain.behave = JSON.parse(process.env.FAKE_BEHAVE || '{}');

const push = chain.applied.push.bind(chain.applied);
chain.applied.push = (entry) => {
  console.log(`CHAIN ${entry[0]}`);
  return push(entry);
};
