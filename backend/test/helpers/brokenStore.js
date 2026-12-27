// Preload for spawnServer(): every store call fails, as when Redis drops.
import { store } from '../../src/store.js';

for (const method of ['get', 'set', 'delete', 'incr', 'setNX', 'hsetnx', 'hgetall', 'incrBy', 'decrIfAtLeast']) {
  store[method] = async () => {
    throw new Error('store down: redis://user:hunter2@internal');
  };
}
