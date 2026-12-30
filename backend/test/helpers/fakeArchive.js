import { createServer } from 'node:http';

/** One opinion on this machine in place of the case archive. Resolves
 * { url, stop }; pass the url to a server as CASELAW_BASE_URL. */
export async function startArchive() {
  const server = createServer((req, res) => {
    const body = req.url.endsWith('CasesMetadata.json')
      ? [{ name: 'BROWN v. BOARD OF EDUCATION', name_abbreviation: 'Brown v. Board of Education', decision_date: '1954-05-17', first_page: '483', last_page: '496', file_name: '1', citations: [], court: {} }]
      : { casebody: { opinions: [{ type: 'majority', text: 'Separate educational facilities are inherently unequal.' }] } };
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(body));
  }).listen(0, '127.0.0.1');
  await new Promise((r) => { server.once('listening', r); });
  return { url: `http://127.0.0.1:${server.address().port}`, stop: () => { server.closeAllConnections(); server.close(); } };
}
