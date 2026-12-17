const mongoose = require('mongoose');

const bankSchema = new mongoose.Schema(
  {
    name: { type: String, required: true, trim: true },
    // Short code used in customer referral links (?bank=ENBD). Made from the name when a bank
    // is created without one; renaming the bank never changes it, only admin edits it.
    code: { type: String, trim: true },
    description: { type: String, trim: true },
    isActive: { type: Boolean, default: true },
    hasSpend: { type: Boolean, default: false },
    hasCpv: { type: Boolean, default: true },
    hasActivation: { type: Boolean, default: true },
    logo: { type: String },
    // Product Admin: "assign to agency products and banks". Empty/absent =
    // visible to every agency (today's default, unchanged) — only agencies
    // listed here can see the bank once it's non-empty.
    assignedAgencies: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }],
  },
  { timestamps: true }
);

// Every new bank gets a code (admin form left empty, or import scripts that create banks).
bankSchema.pre('save', async function () {
  if (this.code) return;
  const { uniqueBankCode } = require('../utils/bankCode');
  this.code = await uniqueBankCode(this.constructor, this.name, this._id);
});

module.exports = mongoose.model('Bank', bankSchema);
