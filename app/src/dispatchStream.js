/**
 * The worker's live question feed (GET /app/events, server-sent events), read
 * with fetch() rather than EventSource. EventSource hides the HTTP status, so
 * an expired login looks like a network blip, and it never notices a
 * connection that died silently while a phone was asleep.
 *
 * openStream(signal, {first}) resolves a Response, or null when continuing
 * would need the user (a wallet signature). onState gets:
 *   'connecting' | 'online' | 'reconnecting' | 'stopped' (with a reason:
 *   'offline' = stop() was called, 'login' = the user has to log in again,
 *   'refused' = the server will not accept this worker; detail has its text).
 */
const BACKOFF_MS = [1_000, 4_000, 10_000, 20_000, 30_000]; // the server allows 5 connections a minute
const IDLE_MS = 40_000; // the server writes something every 15 s
const STABLE_MS = 30_000;

export function createDispatchStream({
  openStream,
  onEvent,
  onState,
  backoff = BACKOFF_MS,
  idleMs = IDLE_MS,
  stableMs = STABLE_MS,
  now = Date.now,
}) {
  let run = null; // { controller, wake, hangUp } of the active loop

  function start() {
    if (run) return;
    const me = { controller: new AbortController(), wake: () => {}, hangUp: () => {} };
    run = me;
    onState('connecting');
    loop(me);
  }

  function finish(me, reason, detail) {
    if (run !== me) return;
    run = null;
    me.controller.abort();
    me.wake();
    me.hangUp();
    onState('stopped', reason, detail);
  }

  async function loop(me) {
    let failures = 0;
    for (let first = true; run === me; first = false) {
      let onlineSince = null;
      try {
        const res = await openStream(me.controller.signal, { first });
        if (run !== me) return;
        if (!res || res.status === 401) return finish(me, 'login');
        if (res.status >= 400 && res.status < 500 && res.status !== 429 && res.status !== 408) {
          const body = await res.json().catch(() => null);
          return finish(me, 'refused', body?.error);
        }
        if (res.ok) {
          await read(res, me, (event, data) => {
            if (event === 'connected') {
              onlineSince = now();
              onState('online');
            } else {
              onEvent(event, data);
            }
          });
        }
      } catch (err) {
        if (run !== me) return;
        // Failing to even log in the first time is the user's to see, not
        // something to retry behind their back (a declined signature, say).
        if (first && !onlineSince) return finish(me, 'refused', err);
      }
      if (run !== me) return;
      // Only a connection that lasted earns a fresh backoff; one that is
      // accepted and dropped at once must not turn into a tight loop.
      failures = onlineSince && now() - onlineSince >= stableMs ? 0 : failures;
      onState('reconnecting');
      await pause(me, backoff[Math.min(failures, backoff.length - 1)]);
      failures += 1;
    }
  }

  function pause(me, ms) {
    return new Promise((resolve) => {
      const timer = setTimeout(resolve, ms);
      me.wake = () => { clearTimeout(timer); resolve(); };
    });
  }

  async function read(res, me, emit) {
    const reader = res.body.getReader();
    me.hangUp = () => reader.cancel().catch(() => {});
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (run === me) {
        const { done, value } = await withDeadline(reader.read(), idleMs);
        if (done) return;
        buffer += decoder.decode(value, { stream: true });
        const blocks = buffer.split('\n\n');
        buffer = blocks.pop();
        for (const block of blocks) {
          const message = parseEvent(block);
          if (message && run === me) emit(message.event, message.data);
        }
      }
    } finally {
      me.hangUp(); // frees the socket after an idle timeout
    }
  }

  return {
    start,
    stop: () => run && finish(run, 'offline'),
    /** The network or the tab just came back: skip the rest of the wait. */
    nudge: () => run?.wake(),
  };
}

function withDeadline(promise, ms) {
  let timer;
  const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('stream went quiet')), ms); });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** One SSE block -> {event, data}. Null for comments (keep-alives) and
 * anything whose data isn't JSON: one bad message must not drop the feed. */
export function parseEvent(block) {
  let event = 'message';
  const data = [];
  for (const line of block.split('\n')) {
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
  }
  if (!data.length) return null;
  try {
    return { event, data: JSON.parse(data.join('\n')) };
  } catch {
    return null;
  }
}
