const mongoose = require('mongoose');

const LEAD_STATUSES = [
  'draft',
  'submitted',
  'under_review',
  'assigned',
  'approved',
  'rejected',
  'disbursed',
];

const COMMISSION_STATUSES = ['none', 'pending', 'payable', 'paid', 'clawed_back'];

// Agent-managed conversation/engagement state with the customer. Independent of
// the agency-side lifecycle in `status`. Default `new_lead` when the lead is
// first created.
const ENGAGEMENT_STATUSES = [
  'new_lead',
  'no_answer',
  'follow_up',
  'focused_follow_up',
  'meeting_scheduled',
  'not_interested',
  'junk',
  'pool',
  'closed_deal',
];

const smallAgencyRateSchema = new mongoose.Schema(
  {
    product: { type: mongoose.Schema.Types.ObjectId },
    brackets: [{ minimumSalary: { type: Number }, total: { type: Number }, agentAmount: { type: Number }, _id: false }],
  },
  { _id: false }
);

const leadSchema = new mongoose.Schema(
  {
    leadNumber: { type: String, unique: true, sparse: true },
    referenceNo: { type: String, trim: true },
    customerName: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    isReferral: { type: Boolean, default: false },
    productType: { type: String, enum: ['credit_card', 'loan', 'account'] },
    bank: { type: mongoose.Schema.Types.ObjectId, ref: 'Bank' },
    // Card or loan product selected at lead creation
    cardProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'CardProduct' },
    loanProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'LoanProduct' },
    accountProduct: { type: mongoose.Schema.Types.ObjectId, ref: 'AccountProduct' },
    accountType: { type: String, enum: ['business_account', 'current_account', 'savings_account', null], default: null },
    loanAmount: { type: Number, min: 0 },
    loanType: { type: String, enum: ['buyout', 'pdc', 'new_stl_loan', 'business_loan', 'sme_new_loan', 'sme_buyout_loan', 'pos_loan_non_bank', 'pos_loan', 'auto_loan', 'mortgage_new', 'mortgage_buyout', null], default: null },
    customerSalary: { type: Number, min: 0 },
    email: { type: String, trim: true },
    visaType: { type: String, trim: true },
    nationality: { type: String, trim: true },
    city: { type: String, trim: true },
    companyName: { type: String, trim: true },
    jobTitle: { type: String, trim: true },
    yearsOfExperience: { type: Number, min: 0 },
    status: { type: String, enum: LEAD_STATUSES, default: 'draft' },
    agent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: false },
    source: { type: String, enum: ['manual', 'referral', 'web_apply'], default: 'manual' },
    agency: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // grossCommission = raw commission from card/loan product (admin keeps this)
    grossCommission: { type: Number, default: 0 },
    // commission = agent's portion (set by admin, shown in agent ledger)
    commission: { type: Number, default: 0 },
    commissionStatus: { type: String, enum: COMMISSION_STATUSES, default: 'none' },
    commissionPaidAt: { type: Date },
    // Hold amount (credit card only) — portion of commission withheld until clawback period expires
    holdAmount: { type: Number, default: 0 },
    holdReleased: { type: Boolean, default: false },
    holdReleasedAt: { type: Date },
    clawbackUntil: { type: Date },
    // Clawback (bank took the commission back; see services/clawback.service)
    clawedBackAt: { type: Date },
    clawbackReason: { type: String, trim: true },
    clawedBackBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Clawback debt recovered out of a hold release / override payout on this lead
    holdClawbackDeducted: { type: Number, default: 0 },
    agencyOverrideClawbackDeducted: { type: Number, default: 0 },
    // Admin-set agent commission split
    agentCommissionType: { type: String, enum: ['percentage', 'fixed'], default: 'fixed' },
    agentCommissionValue: { type: Number, default: 0 },
    assignedEmployee: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    assignedCpvEmployee: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    assignedSalesEmployee: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    // Locked at approval/disbursement exactly like grossCommission/commission —
    // the extra AED the submitting agent's tagging agency earns, if any.
    // Super agent attached to the submitting agent at submit time. Locked on
    // the lead so later deactivation of the super agent doesn't affect it.
    superAgent: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Small agency this lead belongs to (its own lead or its agent's), and its
    // amounts per salary level on the day the lead was submitted. The lead is paid
    // by these, not by the rates of later. See services/smallAgency.service.
    smallAgency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    smallAgencyRate: { type: smallAgencyRateSchema, default: undefined },
    // False when the small agency was switched off at the approval: the lead never
    // counts for its monthly slab bonus.
    slabCounts: { type: Boolean },
    // Its extra in a PAID slab bonus: amount = the loan amount it was paid for,
    // takenBack = see services/leadMoney.service.
    slabBonus: {
      payout: { type: mongoose.Schema.Types.ObjectId, ref: 'SlabBonusPayout' },
      month: { type: String },
      extra: { type: Number },
      amount: { type: Number },
      takenBack: { type: Number },
    },
    agencyOverrideAmount: { type: Number, default: 0 },
    agencyOverrideAgency: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
    // Payout lifecycle for the agency override amount — separate from
    // commissionStatus (the agent's own payout), since MySilah pays these
    // out independently. Mirrors commissionStatus's none/pending/paid states.
    agencyOverrideStatus: { type: String, enum: ['none', 'pending', 'paid', 'clawed_back'], default: 'none' },
    agencyOverridePaidAt: { type: Date },
    // Of a PAID commission / share: how much was taken back since (rejected lead,
    // lower loan amount). See services/leadMoney.service.
    commissionTakenBack: { type: Number, default: 0 },
    agencyOverrideTakenBack: { type: Number, default: 0 },
    // The loan amount each of them was paid for. Set when it changes after the payment.
    commissionLoanAmount: { type: Number },
    agencyOverrideLoanAmount: { type: Number },
    // Commission rules this lead is calculated with (see commission.service).
    // Missing = 1 (leads created before super-agent own-lead bonus / loan SA Differ %).
    commissionRuleVersion: { type: Number },
    engagementStatus: { type: String, enum: ENGAGEMENT_STATUSES, default: 'new_lead' },
    employeeStatus: { type: mongoose.Schema.Types.ObjectId, ref: 'EmployeeStatus' },
    consentStatus:  { type: mongoose.Schema.Types.ObjectId, ref: 'EmployeeStatus' },
    loanStatus:     { type: mongoose.Schema.Types.ObjectId, ref: 'EmployeeStatus' },
    notes: { type: String, trim: true },
    remarks: { type: String, trim: true },
    cpvDone: { type: Boolean, default: false },
    cpvNote: { type: String, trim: true },
    activateDone: { type: Boolean, default: false },
    activateNote: { type: String, trim: true },
    spendDone: { type: Boolean, default: false },
    spendNote: { type: String, trim: true },
    // PDC loan milestone
    pdcChqDone: { type: Boolean, default: false },
    pdcChqNote: { type: String, trim: true },
    // New STL Fresh loan milestones (either satisfies the flow)
    freshAccountOpenDone: { type: Boolean, default: false },
    freshAccountOpenNote: { type: String, trim: true },
    freshStlDone: { type: Boolean, default: false },
    freshStlNote: { type: String, trim: true },
    // Buyout loan milestones (sequential after the first alternative pair)
    buyoutAccountOpenDone: { type: Boolean, default: false },
    buyoutAccountOpenNote: { type: String, trim: true },
    buyoutLlReceivedDone: { type: Boolean, default: false },
    buyoutLlReceivedNote: { type: String, trim: true },
    buyoutMcSubmittedDone: { type: Boolean, default: false },
    buyoutMcSubmittedNote: { type: String, trim: true },
    buyoutClReceivedDone: { type: Boolean, default: false },
    buyoutClReceivedNote: { type: String, trim: true },
    buyoutStlDone: { type: Boolean, default: false },
    buyoutStlNote: { type: String, trim: true },
    // SME New Loan milestone
    smeAccountOpenDone: { type: Boolean, default: false },
    smeAccountOpenNote: { type: String, trim: true },
    // SME Buyout Loan milestones (sequential)
    smeBuyoutAccountOpenDone: { type: Boolean, default: false },
    smeBuyoutAccountOpenNote: { type: String, trim: true },
    smeBuyoutLlDone: { type: Boolean, default: false },
    smeBuyoutLlNote: { type: String, trim: true },
    smeBuyoutMcDone: { type: Boolean, default: false },
    smeBuyoutMcNote: { type: String, trim: true },
    smeBuyoutClDone: { type: Boolean, default: false },
    smeBuyoutClNote: { type: String, trim: true },
    // POS Loan / Non Bank milestones (both required, either order)
    posPdcDone: { type: Boolean, default: false },
    posPdcNote: { type: String, trim: true },
    posDdaDone: { type: Boolean, default: false },
    posDdaNote: { type: String, trim: true },
    // POS Loan milestone (new — distinct from pos_loan_non_bank above)
    posLoanAccountOpenDone: { type: Boolean, default: false },
    posLoanAccountOpenNote: { type: String, trim: true },
    // Car Loan milestone
    carLoanRegistrationDone: { type: Boolean, default: false },
    carLoanRegistrationNote: { type: String, trim: true },
    // Mortgage New Loan milestones (sequential)
    mortgageNewDocsDone: { type: Boolean, default: false },
    mortgageNewDocsNote: { type: String, trim: true },
    mortgageNewEvaluationDone: { type: Boolean, default: false },
    mortgageNewEvaluationNote: { type: String, trim: true },
    mortgageNewRegistrationDone: { type: Boolean, default: false },
    mortgageNewRegistrationNote: { type: String, trim: true },
    // Mortgage Buyout Loan milestones (sequential, distinct from the generic buyout fields above)
    mortgageBuyoutDocsDone: { type: Boolean, default: false },
    mortgageBuyoutDocsNote: { type: String, trim: true },
    mortgageBuyoutEvaluationDone: { type: Boolean, default: false },
    mortgageBuyoutEvaluationNote: { type: String, trim: true },
    mortgageBuyoutLlDone: { type: Boolean, default: false },
    mortgageBuyoutLlNote: { type: String, trim: true },
    mortgageBuyoutMcDone: { type: Boolean, default: false },
    mortgageBuyoutMcNote: { type: String, trim: true },
    mortgageBuyoutClDone: { type: Boolean, default: false },
    mortgageBuyoutClNote: { type: String, trim: true },
    mortgageBuyoutRegistrationDone: { type: Boolean, default: false },
    mortgageBuyoutRegistrationNote: { type: String, trim: true },
    // Business Account milestones (either order)
    businessAccountOpenDone: { type: Boolean, default: false },
    businessAccountOpenNote: { type: String, trim: true },
    businessAccountFundCreditedDone: { type: Boolean, default: false },
    businessAccountFundCreditedNote: { type: String, trim: true },
    // Current Account milestones (either order)
    currentAccountOpenDone: { type: Boolean, default: false },
    currentAccountOpenNote: { type: String, trim: true },
    currentAccountSalaryCreditedDone: { type: Boolean, default: false },
    currentAccountSalaryCreditedNote: { type: String, trim: true },
    // Saving Account milestones (sequential)
    savingsAccountOpenDone: { type: Boolean, default: false },
    savingsAccountOpenNote: { type: String, trim: true },
    savingsFundCreditedDone: { type: Boolean, default: false },
    savingsFundCreditedNote: { type: String, trim: true },
    // 'refunded' = paid, then credited back to the agency bucket by a clawback;
    // 'cancelled' = never paid, taken off the bill by a clawback.
    agencyPaymentStatus: { type: String, enum: ['pending', 'agency_paid', 'received', 'refunded', 'cancelled'], default: 'pending' },
    agencyPaymentReceivedAt: { type: Date },
    agencyPaymentNote: { type: String, trim: true },
    // The payment that marked the lead paid (services/agencyPayment.service.js).
    agencyPayout: { type: mongoose.Schema.Types.ObjectId, ref: 'AgencyPayout' },
    disbursementReceipt: { type: String, trim: true },
    disbursementReceiptFile: { type: String, trim: true },
    disbursementReceiptAt: { type: Date },
    documents: [
      {
        filename: { type: String, trim: true },
        originalName: { type: String, trim: true },
        label: { type: String, trim: true },
        uploadedAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],
    statusHistory: [
      {
        status: { type: String },
        note: { type: String, trim: true },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        changedAt: { type: Date, default: Date.now },
        // true on an approval put back by Undo Rejection (not a new approval)
        restored: { type: Boolean },
        _id: false,
      },
    ],
    productHistory: [
      {
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        changedAt: { type: Date, default: Date.now },
        fromBankName: { type: String },
        fromProductName: { type: String },
        toBankName: { type: String },
        toProductName: { type: String },
        _id: false,
      },
    ],
    // Edits to the Customer box after submission (name, email, reference no.,
    // nationality, city, visa type, company, job title, experience) — one
    // entry per changed field. changedByName is a snapshot so the entry still
    // reads right on responses that don't populate changedBy.
    customerDetailsHistory: [
      {
        field: { type: String },
        from: { type: String },
        to: { type: String },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        changedByName: { type: String },
        changedAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],
    consentStatusHistory: [
      {
        consentStatus: { type: mongoose.Schema.Types.ObjectId, ref: 'EmployeeStatus' },
        changedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        changedAt: { type: Date, default: Date.now },
        _id: false,
      },
    ],
    payoutHistory: [
      {
        amount: { type: Number, required: true },
        sentAt: { type: Date, default: Date.now },
        sentBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
        month: { type: String },
        note: { type: String, trim: true },
        // Part of the payout taken to repay the recipient's clawback debt
        clawbackDeducted: { type: Number, default: 0 },
        _id: false,
      },
    ],
    leadNotes: [
      {
        text: { type: String, required: true, trim: true },
        author: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
        authorRole: { type: String, required: true },
        createdAt: { type: Date, default: Date.now },
      },
    ],
  },
  { timestamps: true }
);

leadSchema.statics.STATUSES = LEAD_STATUSES;
leadSchema.statics.COMMISSION_STATUSES = COMMISSION_STATUSES;
leadSchema.statics.ENGAGEMENT_STATUSES = ENGAGEMENT_STATUSES;

// Auto-route to a tagged sales/cpv employee exactly once, at the moment a
// lead's status transitions into 'submitted' (isModified('status') is only
// true on that transition, not on later unrelated saves — so this never
// retroactively assigns an already-submitted lead just because someone
// edited an unrelated field later). Never overwrites an existing manual
// assignment. Leaves fields untouched (lead stays unassigned) when no
// employee is tagged for that bank.
// Async pre-hooks take no `next` — Mongoose runs it as a promise and never
// passes a callback, so calling one here would throw "next is not a function".
// New leads use the current commission rules; existing leads keep theirs.
leadSchema.pre('validate', function () {
  if (this.isNew && this.commissionRuleVersion == null) this.commissionRuleVersion = 2;
});

// A lead that comes in as a New Lead gets the "New Lead" stage label, however
// it was created (website apply form, referral form, draft submitted, import).
// Without it the lead never shows under the "New Lead" stage filter. Looked up
// even when the label is switched off in settings. Only on arrival, so a label
// cleared by hand later is not put back.
leadSchema.pre('save', async function () {
  if (this.employeeStatus || this.status !== 'submitted' || !(this.isNew || this.isModified('status'))) return;
  try {
    const EmployeeStatus = require('./EmployeeStatus');
    const lbl = await EmployeeStatus.findOne({ statusType: 'lead_label', label: /^new lead$/i }, null, { sort: { isActive: -1 } });
    if (lbl) this.employeeStatus = lbl._id;
  } catch (err) {
    // The label is a convenience — it must never stop a lead from saving.
    console.error('[lead] New Lead label lookup failed:', err.message);
  }
});

leadSchema.pre('save', async function () {
  try {
    if (
      this.isModified('status') &&
      this.status === 'submitted' &&
      !this.assignedSalesEmployee &&
      !this.assignedCpvEmployee &&
      this.agency &&
      this.bank &&
      !this.$locals.skipAutoRoute
    ) {
      const { computeAutoAssignment } = require('../services/leadRouting.service');
      const assignment = await computeAutoAssignment(this.agency, this.bank);
      if (assignment.assignedSalesEmployee) this.assignedSalesEmployee = assignment.assignedSalesEmployee;
      if (assignment.assignedCpvEmployee) this.assignedCpvEmployee = assignment.assignedCpvEmployee;
      if (assignment.assignedSalesEmployee || assignment.assignedCpvEmployee) {
        this.statusHistory.push({ status: 'submitted', note: 'Auto-assigned based on bank tag', changedAt: new Date() });
      }
    }
  } catch (err) {
    // Auto-routing must never block a lead from saving — log and leave the
    // lead unassigned (falls back to manual coordinator assignment).
    console.error('[leadRouting] auto-assign failed:', err.message);
  }
});

// Per-agent month counts (stats, challenges) and month-wide status scans (leaderboard, promotions).
leadSchema.index({ agent: 1, createdAt: 1 });
leadSchema.index({ status: 1, createdAt: 1 });
leadSchema.index({ smallAgency: 1, productType: 1 }, { partialFilterExpression: { smallAgency: { $type: 'objectId' } } });

module.exports = mongoose.model('Lead', leadSchema);
