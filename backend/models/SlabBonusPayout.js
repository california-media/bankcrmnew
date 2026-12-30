const mongoose = require('mongoose');

// A paid monthly slab bonus, frozen as it was paid. What was taken back since is
// on the leads (Lead.slabBonus). The unique index makes a second payment impossible.
const slabBonusPayoutSchema = new mongoose.Schema(
  {
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    month: { type: String, required: true }, // YYYY-MM, Dubai
    productType: { type: String, enum: ['credit_card', 'loan', 'account'], required: true },
    count: { type: Number, required: true },
    loanTotal: { type: Number, default: 0 },
    countFrom: { type: String, enum: ['first', 'slab'], required: true },
    slabs: [{ from: { type: Number }, extra: { type: Number }, _id: false }],
    items: [{ lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' }, amount: { type: Number }, extra: { type: Number }, _id: false }],
    total: { type: Number, required: true },
    clawbackDeducted: { type: Number, default: 0 },
    amountSent: { type: Number, default: 0 },
    paidAt: { type: Date, required: true },
    paidBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

slabBonusPayoutSchema.index({ agency: 1, month: 1, productType: 1 }, { unique: true });

module.exports = mongoose.model('SlabBonusPayout', slabBonusPayoutSchema);
