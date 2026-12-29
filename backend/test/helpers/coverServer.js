// Preload for spawnServer(): the real server, with cover on, over the
// in-memory chain, and one opinion in the archive.
import './coverEnv.js';
import './fakeChain.js';
import './fakeCover.js';
import { createServer } from 'node:http';

const archive = createServer((req, res) => {
  const body = req.url.endsWith('CasesMetadata.json')
    ? [{ name: 'BROWN v. BOARD OF EDUCATION', name_abbreviation: 'Brown v. Board of Education', decision_date: '1954-05-17', first_page: '483', last_page: '496', file_name: '1', citations: [], court: {} }]
    : { casebody: { opinions: [{ type: 'majority', text: 'Separate educational facilities are inherently unequal.' }] } };
  res.setHeader('content-type', 'application/json');
  res.end(JSON.stringify(body));
}).listen(0, '127.0.0.1');
await new Promise((r) => { archive.once('listening', r); });
archive.unref();
process.env.CASELAW_BASE_URL = `http://127.0.0.1:${archive.address().port}`;
