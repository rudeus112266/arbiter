import { currentCover } from './claims.js';
import { requireAdmin } from './adminAuth.js';
import { requiresAuth, verifySessionToken } from './workerAuth.js';
import { CoverError } from './coverChain.js';
import { GROUNDS, judge, listChallenges, listCovers, listMine, payChallenge, payCover, readCover, startChallenge, startCover } from './covers.js';

/** Only the errors written for people leave with their own words. */
const answer = (handler) => async (req, res) => {
  try {
    res.json(await handler(req));
  } catch (err) {
    if (!(err instanceof CoverError)) throw err;
    res.status(err.status).json({ error: err.message });
  }
};

/** The signed-in address. Nobody can act or look things up as someone else. */
function signedIn({ address, token } = {}) {
  if (!requiresAuth(address) || verifySessionToken(token) !== address) throw new CoverError(401, 'please sign in again');
  return address;
}

const signedXdr = (body) => {
  if (typeof body?.xdr !== 'string') throw new CoverError(400, 'body.xdr (string) is required');
  return body.xdr;
};

export function registerCoverRoutes(app, { rateLimited, byIp }) {
  const writes = rateLimited('sponsor', byIp); // each spends a network fee of ours
  const reads = rateLimited('read', byIp);

  app.get('/covers', reads, answer(async () => ({ cover: await currentCover(), grounds: GROUNDS, covers: await listCovers() })));
  app.get('/covers/:id', reads, answer((req) => readCover(req.params.id)));
  app.post('/covers/mine', reads, answer((req) => listMine(signedIn(req.body))));

  app.post('/covers', writes, answer((req) => {
    const buyer = signedIn(req.body);
    // The page shows what becomes public; this records that it was asked.
    if (req.body.agreed !== true) throw new CoverError(400, 'agree to what becomes public first');
    return startCover(buyer, req.body.offer);
  }));
  app.post('/covers/:id/pay', writes, answer((req) => payCover(req.params.id, signedXdr(req.body))));

  app.post('/covers/:id/challenge', writes, answer((req) => startChallenge(req.params.id, signedIn(req.body), req.body)));
  app.post('/covers/:id/challenge/:evidence/pay', writes, answer((req) => payChallenge(req.params.id, req.params.evidence, signedXdr(req.body))));

  app.get('/admin/covers', requireAdmin, answer(async () => ({ challenges: await listChallenges() })));
  app.post('/admin/covers/:id/decision', requireAdmin, answer((req) => judge(req.params.id, req.body?.decision, String(req.body?.evidence))));
}
