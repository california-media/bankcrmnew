const mongoose = require('mongoose');

// History of a small agency's agreed amounts and slabs: who changed what and when.
// These are negotiated amounts, so an entry is never edited or deleted.
const smallAgencyChangeSchema = new mongoose.Schema(
  {
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required() { return !this.common; } },
    common: { type: Boolean }, // the common slabs: in the history of every small agency
    kind: { type: String, enum: ['rate', 'permission', 'slab'], required: true },
    productType: { type: String },
    product: { type: mongoose.Schema.Types.ObjectId },
    productName: { type: String }, // as it was called then
    changes: [
      {
        field: { type: String, required: true }, // total, agentAmount, canSetAgentRates, slabs
        minimumSalary: { type: Number },
        from: { type: mongoose.Schema.Types.Mixed, default: null }, // null = the default amount; slabs: { fromMonth, useCommon, countFrom, slabs }
        to: { type: mongoose.Schema.Types.Mixed, default: null },
        _id: false,
      },
    ],
    by: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    byName: { type: String },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

smallAgencyChangeSchema.index({ agency: 1, createdAt: -1 });
smallAgencyChangeSchema.index({ common: 1 }, { sparse: true });

module.exports = mongoose.model('SmallAgencyChange', smallAgencyChangeSchema);
