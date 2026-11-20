// Mirrors the backend: per agent, a payout repays min(sum of net, clawbackDue).
// rows: { agentId, net, due }[] -> { deducted, sent }
export function clawbackDeductions(rows) {
  const byAgent = new Map();
  for (const r of rows || []) {
    const key = String(r.agentId);
    const cur = byAgent.get(key) || { net: 0, due: 0 };
    cur.net += Number(r.net) || 0;
    cur.due = Math.max(cur.due, Number(r.due) || 0);
    byAgent.set(key, cur);
  }
  let total = 0;
  let deducted = 0;
  for (const { net, due } of byAgent.values()) {
    total += net;
    deducted += Math.min(net, Math.max(0, due));
  }
  return { deducted, sent: total - deducted };
}

// Payouts "SA Differ Status" tag: a clawed-back override is red, not "Pending".
export function overrideStatusTag(status) {
  if (status === 'paid') return { color: 'green', label: 'Paid' };
  if (status === 'clawed_back') return { color: 'red', label: 'Clawed back' };
  return { color: 'gold', label: 'Pending' };
}
