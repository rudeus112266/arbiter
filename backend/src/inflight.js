/** Background work that must not be cut off half-way: questions between
 * payment and settlement. Lets shutdown wait for exactly that. */
const running = new Set();

export function trackWork(promise) {
  running.add(promise);
  const done = () => running.delete(promise);
  promise.then(done, done);
  return promise;
}

export const inflightCount = () => running.size;

/** Resolves once nothing is running, including work started while waiting. */
export async function whenIdle() {
  while (running.size > 0) await Promise.allSettled([...running]);
}
