const mongoose = require('mongoose');

const bucketRequestSchema = new mongoose.Schema(
  {
    agency:          { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    amount:          { type: Number, required: true },
    note:            { type: String, trim: true },
    receiptFile:     { type: String, trim: true },
    status:          { type: String, enum: ['pending', 'approved', 'rejected'], default: 'pending' },
    reviewedBy:      { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    reviewedAt:      { type: Date },
    rejectionReason: { type: String, trim: true },
    // Part of the approved amount that repaid the agency's clawback debt
    // (clawbackDue) instead of going into the wallet, and its history note
    clawbackRepaid:  { type: Number, default: 0 },
    walletNote:      { type: String, trim: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('BucketRequest', bucketRequestSchema);
