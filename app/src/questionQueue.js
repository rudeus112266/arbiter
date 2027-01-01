/**
 * Questions waiting for this worker. The one on screen stays there until it
 * is answered or its time runs out, so a new arrival can't wipe a half-typed
 * answer; the rest wait, soonest deadline first.
 */
export function createQuestionQueue({ now = Date.now } = {}) {
  let current = null;
  let waiting = [];

  function advance() {
    waiting = waiting.filter((q) => q.deadlineAt > now()).sort((a, b) => a.deadlineAt - b.deadlineAt);
    current = waiting.shift() ?? null;
  }

  return {
    current: () => current,
    waitingCount: () => waiting.filter((q) => q.deadlineAt > now()).length,
    /** Returns false for a repeat of a question already here. */
    add({ questionId, question, expiresInMs }) {
      if ([current, ...waiting].some((q) => q?.questionId === questionId)) return false;
      waiting.push({ questionId, question, totalMs: expiresInMs, deadlineAt: now() + expiresInMs });
      if (!current) advance();
      return true;
    },
    /** Drops a question (answered, refused, timed out) and moves on. */
    finish(questionId) {
      if (current?.questionId === questionId) advance();
      else waiting = waiting.filter((q) => q.questionId !== questionId);
    },
    /** 1 = just arrived, 0 = out of time. */
    remaining: () => (current ? Math.max(0, Math.min(1, (current.deadlineAt - now()) / current.totalMs)) : 0),
    clear() {
      current = null;
      waiting = [];
    },
  };
}
