// First import of sponsorOnboard.test.js: a real (random, test-only) platform
// key, so finalizeSponsoredOnboardTx gets past getAdminKeypair() and the
// shape check itself is what's under test. See sponsor-test-env.js for why
// this has to be its own module.
import { Keypair, StrKey } from '@stellar/stellar-sdk';

process.env.ORACLE_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 7));
process.env.PLATFORM_SECRET = Keypair.random().secret();
// Nothing listens here: any test that reached Horizon would fail loudly.
process.env.HORIZON_URL = 'http://127.0.0.1:9';
