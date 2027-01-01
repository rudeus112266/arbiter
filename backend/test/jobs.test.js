import test from 'node:test';
import assert from 'node:assert/strict';
import { createJob, getKnownJobIds } from '../src/jobs.js';

test('questions paid at the same moment are all indexed, so recovery can find each one', async () => {
  const ids = Array.from({ length: 20 }, (_, i) => `same-moment-${i}`);
  await Promise.all(ids.map((id) => createJob(id, {})));
  const known = await getKnownJobIds();
  assert.deepEqual(ids.filter((id) => !known.includes(id)), []);
});

test('free sandbox jobs take no place in the index of paid questions', async () => {
  await createJob('free', { sandbox: true });
  assert.equal((await getKnownJobIds()).includes('free'), false);
});
