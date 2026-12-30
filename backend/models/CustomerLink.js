const mongoose = require('mongoose');

const LINK_DAYS = 7;
const KEEP_EXPIRED_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

// A prefilled application an agent sends to a customer, for a product that is on the referral form.
// It is not a lead: a lead is created only when the customer submits, so nothing here is ever counted,
// listed or paid as one. `token` is the only way in and is what the link carries.
const customerLinkSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true },
    agent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    productType: { type: String, enum: ['credit_card', 'loan'], required: true },
    cardProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'CardProduct' },
    loanProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'LoanProduct' },
    // Names as they were when the link was made, for the agent's waiting list.
    productName: { type: String, trim: true },
    bankName: { type: String, trim: true },
    loanAmount: { type: Number, min: 0 },
    loanType: { type: String },
    customerName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    email: { type: String, trim: true },
    salary: { type: Number, min: 0 },
    nationality: { type: String, trim: true },
    city: { type: String, trim: true },
    visaType: { type: String, trim: true },
    companyName: { type: String, trim: true },
    jobTitle: { type: String, trim: true },
    yearsOfExperience: { type: Number, min: 0 },
    // The agent's note for the agency. Never shown to the customer.
    notes: { type: String, trim: true },
    expiresAt: { type: Date, required: true },
    // Set when the customer submits: a link makes one lead only.
    usedAt: { type: Date, default: null },
    lead: { type: mongoose.Schema.Types.ObjectId, ref: 'Lead' },
    redirectUrl: { type: String },
  },
  { timestamps: true }
);

// The customer's details are not kept for ever: the database removes a link 30 days after it expires.
customerLinkSchema.index({ expiresAt: 1 }, { expireAfterSeconds: KEEP_EXPIRED_DAYS * 24 * 60 * 60 });

customerLinkSchema.statics.newExpiry = () => new Date(Date.now() + LINK_DAYS * DAY_MS);

module.exports = mongoose.model('CustomerLink', customerLinkSchema);
