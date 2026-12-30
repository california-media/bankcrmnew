const mongoose = require('mongoose');

// A small agency's own amounts for one product, per salary level. AED for cards
// and accounts, % for loans. null = not set: the default is used (see
// services/smallAgency.service). Kept out of the product documents because
// those are sent to every partner.
const smallAgencyRateSchema = new mongoose.Schema(
  {
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    productType: { type: String, enum: ['credit_card', 'loan', 'account'], required: true },
    product: { type: mongoose.Schema.Types.ObjectId, required: true },
    brackets: [
      {
        level: { type: String, required: true }, // the salary level's id on the product
        minimumSalary: { type: Number }, // its salary when the amount was set, for the history
        total: { type: Number, min: 0, default: null }, // what MySilah pays the agency for a lead
        agentAmount: { type: Number, min: 0, default: null }, // the part of it for its agent's own lead
        _id: false,
      },
    ],
  },
  // Two people saving the same product at the same moment: the second one is refused.
  { timestamps: true, optimisticConcurrency: true }
);

smallAgencyRateSchema.index({ agency: 1, productType: 1, product: 1 }, { unique: true });

module.exports = mongoose.model('SmallAgencyRate', smallAgencyRateSchema);
