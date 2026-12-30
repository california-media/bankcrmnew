import { matchesSearch } from './search.js';

// Clawback views: the agent's Paid rows (what was actually sent), and the
// filter and totals for the admin / agency Clawbacks tabs.

const num = (n) => Number(n) || 0;
const time = (d) => new Date(d || 0).getTime();

/**
 * Agent "Paid" rows: one payout row per paid lead (+ a row per released hold),
 * newest first. Amounts are what was sent: a clawback debt taken from a payout
 * is in `_clawbackDeducted` (same rule as the app's commissions ledger).
 */
export function agentPaidRows(paidLeads) {
  const rows = [];
  (paidLeads || []).forEach((l) => {
    const holdAmt = num(l.holdAmount);
    const sent = Array.isArray(l.payoutHistory) ? l.payoutHistory : [];
    rows.push({
      ...l,
      _rowKey: `${l._id}_pay`,
      _type: 'payout',
      _amount: sent.length ? sent.reduce((s, p) => s + num(p.amount), 0) : num(l.commission) - holdAmt,
      _clawbackDeducted: sent.reduce((s, p) => s + num(p.clawbackDeducted), 0),
      _date: l.commissionPaidAt,
    });
    if (holdAmt > 0 && l.holdReleased) {
      const taken = num(l.holdClawbackDeducted);
      rows.push({
        ...l,
        _rowKey: `${l._id}_hold`,
        _type: 'hold_release',
        _amount: holdAmt - taken,
        _clawbackDeducted: taken,
        _date: l.holdReleasedAt,
      });
    }
  });
  return rows.sort((a, b) => time(b._date) - time(a._date));
}

const dayStart = (d) => { const x = new Date(d.valueOf()); x.setHours(0, 0, 0, 0); return x.getTime(); };
const dayEnd = (d) => { const x = new Date(d.valueOf()); x.setHours(23, 59, 59, 999); return x.getTime(); };

/**
 * Clawbacks tab filter. `search` matches lead number, customer, agency, agent,
 * super agent and reason; `range` is a [from, to] pair (Date or dayjs), whole
 * days, both ends included. Empty search / no range → no filtering.
 */
export function filterClawbacks(rows, { search, range } = {}) {
  const [from, to] = Array.isArray(range) ? range : [];
  return (rows || []).filter((c) => {
    if (!matchesSearch(search, c.reason, c.lead?.leadNumber, c.lead?.customerName,
      c.agency?.name, c.agent?.name, c.agent?.companyName, c.overrideRecipient?.name, c.overrideRecipient?.companyName)) return false;
    const at = time(c.createdAt);
    if (from && at < dayStart(from)) return false;
    if (to && at > dayEnd(to)) return false;
    return true;
  });
}

/**
 * Totals for the Clawbacks tab: how many, refunded to agencies, reward lost
 * (never paid: agent + held + super agent) and owed back (agent + super agent).
 */
export function clawbackTotals(rows) {
  return (rows || []).reduce((t, c) => ({
    count: t.count + 1,
    refunded: t.refunded + num(c.grossRefunded),
    lost: t.lost + num(c.agentLost) + num(c.agentHoldCancelled) + num(c.overrideLost),
    owes: t.owes + num(c.agentDebt) + num(c.overrideDebt),
  }), { count: 0, refunded: 0, lost: 0, owes: 0 });
}

const idOf = (u) => (u?._id ? String(u._id) : null);

/**
 * Admin Clawbacks row: what wallets covered at the clawback, per column.
 * agentDebt and overrideDebt are the full debts (they include what was taken).
 * agencyTakenFromWallet is what the clawing agency's wallet covered of its own
 * debt on the lead: its reward as the agent (agentDebt, on its own lead) first,
 * then an override it had been paid itself (when it is the override recipient).
 * overrideTakenFromWallet: what a referral agency's wallet covered of overrideDebt.
 * → { agentTaken, agentOwes, overrideTaken, overrideOwes, agencyRest }
 *   *Owes = still owed after the wallet; agencyRest = agency wallet take matched
 *   to neither column (0 in practice).
 */
export function clawbackWalletSplit(c) {
  const agencyId = idOf(c?.agency);
  const agentDebt = num(c?.agentDebt);
  const overrideDebt = num(c?.overrideDebt);
  let left = num(c?.agencyTakenFromWallet);
  const agentTaken = agencyId && idOf(c?.agent) === agencyId ? Math.min(left, agentDebt) : 0;
  left -= agentTaken;
  const selfOverride = agencyId && idOf(c?.overrideRecipient) === agencyId ? Math.min(left, overrideDebt) : 0;
  left -= selfOverride;
  const overrideTaken = selfOverride + num(c?.overrideTakenFromWallet);
  return {
    agentTaken,
    agentOwes: Math.max(0, agentDebt - agentTaken),
    overrideTaken,
    overrideOwes: Math.max(0, overrideDebt - overrideTaken),
    agencyRest: left,
  };
}
