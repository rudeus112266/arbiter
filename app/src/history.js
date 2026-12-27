/**
 * The badge for one question in the buyer's history. Only 'refunded' may say
 * the money is back: other settled outcomes mean the result is not known yet.
 */
export function describeStatus({ status, outcome, reconciliationMethod }) {
  if (status !== 'settled') return { label: 'in progress', cls: 'badge-pending' };
  switch (outcome) {
    case 'resolved':
      return { label: reconciliationMethod === 'llm-draft' ? 'AI draft' : 'answered', cls: 'badge-resolved' };
    case 'refunded':
    case 'lost_race_to_timeout_refund':
      return { label: 'refunded', cls: 'badge-refunded' };
    case 'refund_pending_timeout':
      return { label: 'refund not completed yet', cls: 'badge-pending' };
    default: // settlement_unconfirmed, or an outcome newer than this page
      return { label: 'being confirmed', cls: 'badge-pending' };
  }
}

/** The small print under a question. */
export function describeDetails(q, formatAmount) {
  const parts = [q.tier, q.amount ? `${formatAmount(q.amount)} USDC` : null];
  // Missing when the result was recovered from the chain instead of a live run.
  if (q.outcome === 'resolved' && typeof q.confidence === 'number') parts.push(`${Math.round(q.confidence * 100)}% confidence`);
  return parts.filter(Boolean).join(' · ');
}
