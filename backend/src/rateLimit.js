import { isIPv6 } from 'node:net';
import { store } from './store.js';

/** Who a request counts against. An IPv6 customer is given a whole /64 to
 * pick addresses from, so that network, not the address, is the visitor. */
export function clientKey(ip) {
  if (!ip) return 'unknown';
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip);
  if (mapped) return mapped[1];
  if (!isIPv6(ip)) return ip;
  const [head, tail] = ip.split('%')[0].split('::');
  const groups = (part) => (part ? part.split(':') : []);
  const left = groups(head);
  const missing = tail === undefined ? 0 : 8 - left.length - groups(tail).length;
  const all = [...left, ...Array(Math.max(missing, 0)).fill('0'), ...groups(tail)];
  return `${all.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')}::/64`;
}

/**
 * Generic fixed-window rate limiter backed by the shared store — atomic and
 * globally-shared when Redis is configured, per-process-only when it isn't
 * (same tradeoff as everything else routed through store.js).
 *
 * Applied to every endpoint that either costs the platform money to serve
 * (the /sponsor/* fee-bump relays each spend a real network fee) or writes
 * unbounded state (POST /oracle stashes a new pending question per call).
 */
export async function checkRateLimit(key, max, windowMs) {
  const count = await store.incr(`ratelimit:${key}`, windowMs);
  return count <= max;
}
