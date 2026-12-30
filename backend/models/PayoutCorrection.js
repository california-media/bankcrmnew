const mongoose = require('mongoose');

// Money taken back from a person that later turned out to be due after all,
// when the debt it made was already repaid: admin pays it like any other payout.
const payoutCorrectionSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' },
    amount: { type: Number, required: true, min: 0 },
    reason: { type: String, trim: true, default: '' },
    status: { type: String, enum: ['pending', 'paid'], default: 'pending', index: true },
    clawbackDeducted: { type: Number, default: 0 },
    amountSent: { type: Number, default: 0 },
    paidAt: { type: Date },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PayoutCorrection', payoutCorrectionSchema);
