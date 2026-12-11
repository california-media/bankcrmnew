const mongoose = require('mongoose');

const agencyPayoutSchema = new mongoose.Schema(
  {
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    leads: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Lead' }],
    totalSelected: { type: Number, required: true },
    amountPaid: { type: Number, required: true },
    bucketUsed: { type: Number, default: 0 },
    bucketAdded: { type: Number, default: 0 },
    // Part of the overage that repaid the agency's clawback debt (clawbackDue)
    // instead of going into the bucket (bucketAdded is what went in), and its note
    clawbackRepaid: { type: Number, default: 0 },
    walletNote: { type: String, trim: true },
    receiptNote: { type: String, trim: true },
    receiptFile: { type: String, trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('AgencyPayout', agencyPayoutSchema);
