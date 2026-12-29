// Import FIRST: chainEnv.js plus cover switched on.
import { StrKey } from '@stellar/stellar-sdk';
import './chainEnv.js';

process.env.COVER_ENABLED ??= 'true';
process.env.COVER_CONTRACT_ID = StrKey.encodeContract(Buffer.alloc(32, 8));
process.env.SESSION_SECRET ||= 'test-only-session-secret';
