const mongoose = require('mongoose');
const Lead = require('../models/Lead');

/** Money has two decimals, a commission in % can have more. */
const toFils = (n) => Math.round(n * 100) / 100;

const NOTHING_PAID_MESSAGE = 'These leads were paid or clawed back meanwhile — nothing was paid';

/**
 * Marks leads as paid by their agency, for one new AgencyPayout. A lead that was
 * paid by another request or clawed back since it was read is left alone, so the
 * caller must charge only `paidLeads`.
 */
async function markLeadsPaid(leads, changes) {
  const payoutId = new mongoose.Types.ObjectId();
  const ids = leads.map((l) => l._id);
  const unchanged = leads.map((l) => ({ _id: l._id, agencyPaymentStatus: l.agencyPaymentStatus, agencyPayout: l.agencyPayout ?? null }));
  const result = await Lead.updateMany(
    { _id: { $in: ids }, clawedBackAt: null, $or: unchanged },
    { ...changes, agencyPayout: payoutId },
  );
  if ((result?.matchedCount ?? leads.length) >= leads.length) return { payoutId, paidLeads: leads };

  const marked = await Lead.find({ _id: { $in: ids }, agencyPayout: payoutId }).select('_id').lean();
  const markedIds = new Set(marked.map((l) => String(l._id)));
  return { payoutId, paidLeads: leads.filter((l) => markedIds.has(String(l._id))) };
}

module.exports = { markLeadsPaid, toFils, NOTHING_PAID_MESSAGE };
