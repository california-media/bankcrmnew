const mongoose = require('mongoose');
const User = require('../models/User');
const PayoutCorrection = require('../models/PayoutCorrection');
const { splitPayout } = require('../services/clawback.service');
const { createAndEmit } = require('../utils/notify');

const ALREADY = 'This correction was already paid';
const people = [
  { path: 'user', select: 'name email companyName isSuperAgent isSmallAgency clawbackDue bankDetails' },
  { path: 'lead', select: 'leadNumber customerName productType' },
  { path: 'paidBy', select: 'name' },
];

/** GET /api/payout-corrections  (admin): newest first. */
exports.list = async (req, res) => {
  try {
    res.json(await PayoutCorrection.find({}).populate(people).sort({ createdAt: -1 }).limit(500).lean());
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/payout-corrections/:id/pay  (admin)
 * Like every payout it first repays what the person still owes. The debt and
 * the correction are saved together or not at all; a second press gets 400.
 */
exports.pay = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'Correction not found' });
    const row = await PayoutCorrection.findById(req.params.id).lean();
    if (!row) return res.status(404).json({ message: 'Correction not found' });
    if (row.status !== 'pending') return res.status(400).json({ message: ALREADY });

    let paid = null;
    await mongoose.connection.transaction(async (session) => {
      paid = null;
      const person = await User.findById(row.user).select('clawbackDue').session(session).lean();
      const { deducted, sent } = splitPayout(row.amount, person?.clawbackDue);
      const claim = await PayoutCorrection.updateOne(
        { _id: row._id, status: 'pending' },
        { $set: { status: 'paid', clawbackDeducted: deducted, amountSent: sent, paidAt: new Date(), paidBy: req.user._id } },
        { session },
      );
      if (!claim.matchedCount) return;
      if (deducted > 0) {
        const r = await User.updateOne({ _id: row.user, clawbackDue: { $gte: deducted } }, { $inc: { clawbackDue: -deducted } }, { session });
        if (!r.matchedCount) throw new Error('The debt changed at the same moment, please try again');
      }
      paid = { deducted, sent };
    });
    if (!paid) return res.status(400).json({ message: ALREADY });

    try {
      await createAndEmit(
        [String(row.user)],
        {
          type: 'commission_paid',
          title: 'Correction Paid',
          body: `AED ${paid.sent.toLocaleString()} paid. ${row.reason}${paid.deducted > 0 ? ` · AED ${paid.deducted.toLocaleString()} clawback recovered` : ''}`,
          noCoordinatorCopy: true,
        },
        req.user._id,
      );
    } catch (_) {}
    res.json(await PayoutCorrection.findById(row._id).populate(people).lean());
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
