import { randomBytes } from 'node:crypto';
import { store } from './store.js';
import { config } from './config.js';

const PREFIX = 'pending:';

/**
 * 64 random bits: the contract's question_id type. Random rather than
 * sequential so that ids never collide between processes, with or without
 * Redis, and so that knowing one id says nothing about anyone else's. In the
 * practically impossible case of a repeat, the contract refuses the second
 * submit() with QuestionAlreadyExists before any money moves.
 */
export async function nextQuestionId() {
  return randomBytes(8).readBigUInt64BE();
}

export async function stashQuestion(questionId, data) {
  await store.set(PREFIX + questionId.toString(), data, config.pendingQuestionTtlMs);
}

export async function getStashedQuestion(questionId) {
  return store.get(PREFIX + questionId.toString());
}

export async function dropStashedQuestion(questionId) {
  await store.delete(PREFIX + questionId.toString());
}
