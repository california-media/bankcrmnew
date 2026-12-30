const mongoose = require('mongoose');

// The monthly slab bonus of small agencies, per product type and from a month on.
// `agency` null = the common set for everyone. An own set replaces the common one
// until a newer own set says `useCommon`.
const smallAgencySlabSchema = new mongoose.Schema(
  {
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    productType: { type: String, enum: ['credit_card', 'loan', 'account'], required: true },
    fromMonth: { type: String, required: true }, // YYYY-MM, Dubai
    useCommon: { type: Boolean, default: false },
    // first = every lead gets the extra of the slab reached, slab = only the leads inside a slab get its extra
    countFrom: { type: String, enum: ['first', 'slab'], default: 'first' },
    // from: number of leads (cards, accounts) or AED of loans. extra: AED, or % for loans.
    slabs: [{ from: { type: Number, required: true }, extra: { type: Number, required: true }, _id: false }],
  },
  // Two people saving the same slabs at the same moment: the second one is refused.
  { timestamps: true, optimisticConcurrency: true }
);

smallAgencySlabSchema.index({ agency: 1, productType: 1, fromMonth: 1 }, { unique: true });

module.exports = mongoose.model('SmallAgencySlab', smallAgencySlabSchema);
