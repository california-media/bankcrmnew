const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// One record per clawed-back lead: what the agency got back and who lost or owes what.
const clawbackSchema = new mongoose.Schema(
  {
    lead: { type: ObjectId, ref: 'Lead', required: true },
    agency: { type: ObjectId, ref: 'User', required: true },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    reason: { type: String, required: true, trim: true },
    // Credited to the agency bucket (0 if the agency had not paid yet). What it
    // already owed from earlier clawbacks is repaid from it first.
    grossRefunded: { type: Number, default: 0 },
    // The part of grossRefunded that repaid what the agency already owed from
    // earlier clawbacks (its clawbackDue) instead of going into its wallet
    agencyRefundToDebt: { type: Number, default: 0 },
    // Had the agency paid MySilah for the lead before the clawback (a paid
    // invoice holding the lead counts as paid)
    agencyPaid: { type: Boolean, default: false },
    // Kept from the agency's refund to cover a reward the agency itself had
    // received (own-lead reward + override, combined)
    agencyNetted: { type: Number, default: 0 },
    // What the agency owed on this lead after the refund/netting, taken from its
    // wallet (bucketBalance) at the clawback; the rest went to its clawbackDue
    agencyTakenFromWallet: { type: Number, default: 0 },
    agent: { type: ObjectId, ref: 'User', default: null },
    // Expected reward cancelled, never paid
    agentLost: { type: Number, default: 0 },
    agentHoldCancelled: { type: Number, default: 0 },
    // What the agent had received and now owes
    agentDebt: { type: Number, default: 0 },
    overrideRecipient: { type: ObjectId, ref: 'User', default: null },
    overrideLost: { type: Number, default: 0 },
    overrideDebt: { type: Number, default: 0 },
    // A referral agency (override recipient, not the clawing agency): what of
    // overrideDebt was taken from its wallet at the clawback; the rest went to
    // its clawbackDue. Super agents / agents: always 0 (repaid from payouts).
    overrideTakenFromWallet: { type: Number, default: 0 },
  },
  { timestamps: true }
);

clawbackSchema.index({ lead: 1 }, { unique: true });
clawbackSchema.index({ agent: 1, createdAt: -1 });

module.exports = mongoose.model('Clawback', clawbackSchema);
