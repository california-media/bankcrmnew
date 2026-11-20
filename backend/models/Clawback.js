const mongoose = require('mongoose');

const { ObjectId } = mongoose.Schema.Types;

// One record per clawed-back lead: what the agency got back and who lost or owes what.
const clawbackSchema = new mongoose.Schema(
  {
    lead: { type: ObjectId, ref: 'Lead', required: true },
    agency: { type: ObjectId, ref: 'User', required: true },
    createdBy: { type: ObjectId, ref: 'User', required: true },
    reason: { type: String, required: true, trim: true },
    // Credited to the agency bucket (0 if the agency had not paid yet)
    grossRefunded: { type: Number, default: 0 },
    agent: { type: ObjectId, ref: 'User', default: null },
    // Expected reward cancelled, never paid
    agentLost: { type: Number, default: 0 },
    agentHoldCancelled: { type: Number, default: 0 },
    // What the agent had received and now owes
    agentDebt: { type: Number, default: 0 },
    overrideRecipient: { type: ObjectId, ref: 'User', default: null },
    overrideLost: { type: Number, default: 0 },
    overrideDebt: { type: Number, default: 0 },
  },
  { timestamps: true }
);

clawbackSchema.index({ lead: 1 }, { unique: true });
clawbackSchema.index({ agent: 1, createdAt: -1 });

module.exports = mongoose.model('Clawback', clawbackSchema);
