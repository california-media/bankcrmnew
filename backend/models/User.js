const mongoose = require('mongoose');
const bcrypt = require('bcryptjs');

const userSchema = new mongoose.Schema(
  {
    name: { type: String, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true },
    password: { type: String },
    phone: { type: String, trim: true },
    role: { type: String, enum: ['admin', 'agency', 'agent', 'employee', 'blog_editor'], required: true },
    avatar: { type: String, default: null },

    // Admin-only: narrows which sidebar menu a scoped admin account sees.
    // null/undefined = full/Super Admin (today's default, unrestricted).
    // Phase 1 (current): sidebar visibility only — every admin account still
    // has full backend access regardless of this tag. Phase 2 (later) will
    // add real backend enforcement keyed off this same field.
    adminScope: { type: String, enum: ['coordinator', 'product', 'leads', 'finance', null], default: null },

    // Employee-only: link back to the agency that created this employee
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    employeeId: { type: String, unique: true, sparse: true },
    // 'coordinator'/'account' are agency-wide scoped employees (see
    // middleware/auth.middleware.js's allowEmployeeTypes/resolveAgencyId) —
    // unlike cpv/sales they see the whole agency's data, not just leads
    // assigned to them personally.
    employeeType: { type: String, enum: ['cpv', 'sales', 'coordinator', 'account'] },

    // Banks this sales/cpv employee is tagged to — new leads for these banks
    // auto-route to them (see services/leadRouting.service.js). Meaningless
    // for other employeeTypes, but harmless if set.
    assignedBanks: { type: [mongoose.Schema.Types.ObjectId], ref: 'Bank', default: [] },

    // Agent-only
    holdPct: { type: Number, default: 0, min: 0, max: 100 },
    referralCode: { type: String, unique: true, sparse: true },
    referredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    leadCount: { type: Number, default: 0 },
    // No default on purpose: Mongoose would $set the default on any load-modify-save
    // of an older user doc and could overwrite a concurrent first $inc. Missing = 0
    // everywhere it is read (utils/coinsShape balanceOf); $inc creates the field.
    coinBalance: { type: Number, min: 0 },
    emiratesId: { type: String, default: null },
    nationality: { type: String, trim: true, default: null },
    uaepassSub: { type: String, sparse: true, default: null },
    uaepassUuid: { type: String, sparse: true, default: null },
    uaepassTitle: { type: String, trim: true, default: null },

    // Super Agent: a self-registered "agency" with no trade license. Stored as
    // role 'agent' + isSuperAgent so every agent screen/route keeps working.
    // Sub-agents point at them via superAgent (cleared if the super agent is
    // deactivated — they then fall back to MySilah directly).
    isSuperAgent: { type: Boolean, default: false },
    superAgentCode: { type: String, unique: true, sparse: true },
    // An agent who was made a super agent by an admin: when and by whom. Empty for one who signed up as one.
    superAgentSince: { type: Date },
    superAgentMadeBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', select: false },
    // The leads they had sent by then: these keep paying the normal agent amount, without
    // the SA Differ. Can be long, so it is only loaded when asked for.
    leadsBeforeSuperAgent: { type: [mongoose.Schema.Types.ObjectId], default: undefined, select: false },
    superAgent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Small Agency: a super agent that is a company with its own agreed amounts
    // (SmallAgencyRate). Only ever true together with isSuperAgent.
    isSmallAgency: { type: Boolean, default: false },
    // Small agency: may set what its own agents get.
    canSetAgentRates: { type: Boolean, default: false },
    // Agent: its small agency was switched off; it comes back when that is switched on again.
    returnToSmallAgency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Referral Partner Clawback Policy acceptance (agents, super agents and
    // agencies — everyone who submits leads; shown on first lead submit). Version = hash of the policy text accepted; when
    // the super admin changes the text the hash differs and it's asked again.
    clawbackAcceptedAt: { type: Date, default: null },
    clawbackAcceptedVersion: { type: String, default: null },
    deactivatedAt: { type: Date, default: null },
    // Agent self-deleted the account (DELETE /auth/account). The record and email stay as they were; the flag
    // blocks sign-in (password and UAE PASS), password reset and any new sign-up with this email, for good.
    isDeleted: { type: Boolean, default: false },
    deletedAt: { type: Date, default: null },

    // Agent bank details for payouts
    bankDetails: {
      accountHolderName: { type: String, trim: true, default: '' },
      bankName:          { type: String, trim: true, default: '' },
      accountNumber:     { type: String, trim: true, default: '' },
      iban:              { type: String, trim: true, default: '' },
      swiftCode:         { type: String, trim: true, default: '' },
      // Supporting docs (filenames in the 'bank-docs' upload folder)
      chequeCopy:        { type: String, default: null },
      bankLetter:        { type: String, default: null },
      // Agent ticked "information given by me is correct"
      confirmedCorrect:  { type: Boolean, default: false },
      // Manual verification by admin / admin coordinator
      verificationStatus: { type: String, enum: ['none', 'pending', 'approved', 'rejected'], default: 'none' },
      verifiedBy:        { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
      verifiedAt:        { type: Date, default: null },
      rejectReason:      { type: String, trim: true, default: '' },
    },

    // Agency-only: overpayment credit pool
    bucketBalance: { type: Number, default: 0 },

    // What this person owes MySilah after a clawback (agents, super agents, referral agencies).
    // Change only with $inc; payouts cover it first.
    clawbackDue: { type: Number, default: 0, min: 0 },

    // Agency-only: which commission model this agency is on.
    // 'wholesale' (default) = today's existing flow — agency is invoiced for
    // grossCommission and funds its own bucket to pay its agents. Untouched.
    // 'referral' = agency's tagged agents earn the normal agent payout, and
    // the agency itself earns the per-product agencyOverride on top — paid
    // by MySilah, not the agency's own bucket. Agency-submitted leads earn
    // the agency the full receivable commission. Admin-set only.
    agencyCommissionModel: { type: String, enum: ['wholesale', 'referral'], default: 'wholesale' },

    // Agency self-registration fields
    companyName: { type: String, trim: true },
    tradeLicense: { type: String, trim: true },
    location: { type: String, trim: true },
    registrationStatus: { type: String, enum: ['pending', 'approved', 'rejected'], default: null },

    // Invitation flow (agencies created by admin)
    inviteToken: { type: String },
    inviteTokenExpires: { type: Date },
    resetPasswordToken: { type: String },
    resetPasswordExpires: { type: Date },
    emailVerifyToken: { type: String },
    emailVerifyExpires: { type: Date },
    isActive:           { type: Boolean, default: false },
    canViewPayouts:     { type: Boolean, default: false },
    isDefaultAgency:    { type: Boolean, default: false },
  },
  { timestamps: true }
);

userSchema.pre('save', async function () {
  if (!this.isModified('password') || !this.password) return;
  this.password = await bcrypt.hash(this.password, 10);
});

userSchema.methods.comparePassword = function (candidate) {
  if (!this.password) return false;
  return bcrypt.compare(candidate, this.password);
};

module.exports = mongoose.model('User', userSchema);
