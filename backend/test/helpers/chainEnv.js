// Import FIRST (see sponsor-test-env.js for why): a throwaway platform key
// that is also the test USDC issuer, and closed ports instead of a network.
import { Keypair, StrKey } from '@stellar/stellar-sdk';

const set = (name, value) => {
  process.env[name] = value;
};
const platform = Keypair.random();
set('PLATFORM_SECRET', platform.secret());
set('PLATFORM_ADDRESS', platform.publicKey());
set('USDC_ASSET_CODE', 'USDC');
set('USDC_ASSET_ISSUER', platform.publicKey());
set('ORACLE_CONTRACT_ID', StrKey.encodeContract(Buffer.alloc(32, 7)));
set('NETWORK_PASSPHRASE', 'Test SDF Network ; September 2015');
set('HORIZON_URL', 'http://127.0.0.1:9');
set('SOROBAN_RPC_URL', 'http://127.0.0.1:9');
set('ANTHROPIC_API_KEY', '');
set('REDIS_URL', '');
set('SETTLEMENT_RECHECK_MS', process.env.FAKE_RECHECK_MS || '5');
