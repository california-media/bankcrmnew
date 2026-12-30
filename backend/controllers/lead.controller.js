const Lead = require('../models/Lead');
const Bank = require('../models/Bank');
const User = require('../models/User');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const EmployeeStatus = require('../models/EmployeeStatus');
const AgencyPayout = require('../models/AgencyPayout');
const LeadDeletionLog = require('../models/LeadDeletionLog');
const { resolveAgencyId } = require('../middleware/auth.middleware');
const commissionService = require('../services/commission.service');
const { resolvePartner } = require('../utils/superAgent');
const { settlePartner, refreshRate, isSmallAgencyLead } = require('../services/smallAgency.service');
const { redactForSuperAgent } = require('./superAgent.controller');
const { createAndEmit, getAdminIds, formatStatus } = require('../utils/notify');
const waba = require('../services/waba.service');
const { getFilename } = require('../middleware/upload.middleware');
const { normalizePhone, isValidUAEPhone } = require('../utils/uaePhone');
const XLSX = require('xlsx');
const CoinTransaction = require('../models/CoinTransaction');
const { dubaiMonthRange, EARNED_COINS_MATCH } = require('../utils/coins');
const { maskName, displayName } = require('../utils/coinsShape');
const { loanTypeFor } = require('../utils/loanTypes');
const Clawback = require('../models/Clawback');
const {
  clawbackWindow, planClawback, isClawedBack, CLAWED_BACK_MESSAGE, payOnLead,
  AWAITING_CONFIRMATION_MESSAGE, PERIOD_ENDED_MESSAGE, walletCover, paidInvoiceLeadIds,
  creditWallet, NOT_ENOUGH_IN_WALLET, isSaveMiss,
} = require('../services/clawback.service');
const {
  PAID_PART_MESSAGE, JUST_CHANGED_MESSAGE, hasPaidPart, isBankMoneyIn, applyAmounts, restorePaid, watchMoney, saveLeadMoney,
} = require('../services/leadMoney.service');
const { markLeadsPaid, toFils, NOTHING_PAID_MESSAGE } = require('../services/agencyPayment.service');

// A payout or a clawback landed on the lead between our read and our save: runs
// the handler again on a fresh read, three times at most, then says so.
// Returns false when `err` is something else.
const readAgain = async (err, handler, req, res) => {
  if (!isSaveMiss(err)) return false;
  req.moneyTries = (req.moneyTries || 1) + 1;
  if (req.moneyTries > 3) res.status(409).json({ message: JUST_CHANGED_MESSAGE });
  else await handler(req, res);
  return true;
};

// Gives an agency back what a bucket payment took but did not spend (leads
// skipped or a write that failed): its own money, so a plain credit that never
// repays clawback debt. Returns the wallet after it.
const giveBackToWallet = (agencyId, amount) => creditWallet(agencyId, amount, { repayDebt: false });

const POPULATE_FIELDS = [
  { path: 'bank', select: 'name code hasSpend hasCpv hasActivation' },
  { path: 'agency', select: 'name email' },
  { path: 'agent', select: 'name email' },
  { path: 'agencyOverrideAgency', select: 'name email' },
  { path: 'cardProduct', select: 'name cardType commissionBrackets cashbackCategories cardImage benefits feesEligibility keyFeatures additionalBenefits', populate: { path: 'cashbackCategories.category', select: 'name' } },
  { path: 'loanProduct', select: 'name productImage loanCategory commissionBrackets benefits feesEligibility minSalary maxLoanAmount maxTenure interestRateRange' },
  { path: 'accountProduct', select: 'name productImage accountCategory commissionBrackets benefits feesEligibility' },
  { path: 'employeeStatus', select: 'label color' },
  { path: 'consentStatus',  select: 'label color' },
  { path: 'loanStatus',     select: 'label color' },
  { path: 'assignedCpvEmployee', select: 'name email employeeType' },
  { path: 'assignedSalesEmployee', select: 'name email employeeType' },
];
exports.POPULATE_FIELDS = POPULATE_FIELDS;

// The lead link for a notification to `recipientId`, only when they can open the
// lead (getOne): its agency, its agent or its super agent. A referral agency
// earning the override on another agency's lead would get "Lead not found".
const leadLinkFor = (lead, recipientId) => {
  if (!lead || !recipientId) return undefined;
  const id = String(recipientId._id || recipientId);
  const canOpen = [lead.agency, lead.agent, lead.superAgent].some((x) => x && String(x._id || x) === id);
  return canOpen ? lead._id : undefined;
};
exports.leadLinkFor = leadLinkFor;

// Money that was paid and is taken back (or given back again) moves without the
// person doing anything, so they are told how much and why. Never blocks the change.
const tellMovedDebts = async (lead, actorId) => {
  for (const { userId, amount, reason } of lead.$locals.movedDebts || []) {
    try {
      const money = `AED ${Math.abs(amount).toLocaleString('en-US')}`;
      const { role } = (await User.findById(userId).select('role').lean()) || {};
      const how = role === 'agency' ? 'It is taken from your wallet or kept from your next payouts.' : 'It is kept from your next payouts.';
      await createAndEmit([userId], {
        type: 'reward_clawed_back',
        title: amount > 0 ? 'Reward Taken Back' : 'Reward Given Back',
        body: `${lead.customerName}: ${money} ${amount > 0 ? `was taken back. ${reason}. ${how}` : `is yours again. ${reason}.`}`,
        lead: leadLinkFor(lead, userId),
      }, actorId);
    } catch (err) {
      console.error('[lead] message about money taken back failed:', err.message);
    }
  }
};
/** saveLeadMoney, and the people whose money moved are told. */
const saveMoneyAndTell = async (lead, actorId, options) => {
  await saveLeadMoney(lead, options);
  await tellMovedDebts(lead, actorId);
};

// Admin-only: the agent and override agency also carry their clawback debt.
// POPULATE_FIELDS stays as is because it shapes non-admin responses too.
const ADMIN_HOLD_POPULATE = POPULATE_FIELDS.map((p) => (
  p.path === 'agent' || p.path === 'agencyOverrideAgency' ? { ...p, select: 'name email companyName isSuperAgent isSmallAgency clawbackDue' } : p
));

/**
 * POST /api/leads  (agent)
 * Body: { customerName, phone, productType, cardProduct?, loanProduct?, loanAmount?, notes? }
 * Bank and agency are derived from the selected card/loan product.
 */
exports.create = async (req, res) => {
  try {
    const { customerName, phone, productType, cardProduct, loanProduct, loanAmount, loanType, accountProduct, accountType, customerSalary, notes, email, visaType, nationality, city, companyName, jobTitle, yearsOfExperience, referenceNo } = req.body;
    if (!customerName || !phone || !productType) {
      return res.status(400).json({ message: 'customerName, phone, and productType are required' });
    }
    if (!isValidUAEPhone(phone)) {
      return res.status(400).json({ message: 'Invalid UAE mobile number. Must be 12 digits starting with 9715 (e.g. 971501234567 or 0501234567)' });
    }

    let bankId, agencyId, loanCategory;
    // Per-product WhatsApp consent toggle — admin can turn this off for
    // specific products (e.g. a bank's loans) while leaving it on for
    // others (e.g. that same bank's cards). Defaults true (send) unless the
    // product explicitly has it set to false.
    let sendConsentFlag = true;

    if (productType === 'credit_card') {
      if (!cardProduct) return res.status(400).json({ message: 'cardProduct is required for credit card leads' });
      const card = await CardProduct.findById(cardProduct).populate('agency', 'isActive role');
      if (!card) return res.status(400).json({ message: 'Invalid card product' });
      if (!card.isActive) return res.status(400).json({ message: 'This card product is not active' });
      const cardMinSalary = commissionService.salaryBelowCardMinimum(card.commissionBrackets, customerSalary);
      if (cardMinSalary != null) return res.status(400).json({ message: `Client salary is below this card's minimum of AED ${cardMinSalary.toLocaleString()}` });
      sendConsentFlag = card.sendConsent !== false;
      bankId = card.bank;
      if (card.agency && card.agency.role === 'agency' && card.agency.isActive) {
        agencyId = card.agency._id;
      } else {
        agencyId = req.user.agency;
      }
      if (!agencyId) return res.status(400).json({ message: 'This card product has no agency assigned. Ask an admin to edit the product and select an agency.' });
    } else if (productType === 'loan') {
      if (!loanProduct) return res.status(400).json({ message: 'loanProduct is required for loan leads' });
      if (!loanAmount || loanAmount <= 0) return res.status(400).json({ message: 'loanAmount is required for loan leads' });
      const loan = await LoanProduct.findById(loanProduct).populate('agency', 'isActive role');
      if (!loan) return res.status(400).json({ message: 'Invalid loan product' });
      if (!loan.isActive) return res.status(400).json({ message: 'This loan product is not active' });
      sendConsentFlag = loan.sendConsent !== false;
      bankId = loan.bank;
      loanCategory = loan.loanCategory;
      if (loan.agency && loan.agency.role === 'agency' && loan.agency.isActive) {
        agencyId = loan.agency._id;
      } else {
        agencyId = req.user.agency;
      }
      if (!agencyId) return res.status(400).json({ message: 'This loan product has no agency assigned. Ask an admin to edit the product and select an agency.' });
    } else if (productType === 'account') {
      if (!accountProduct) return res.status(400).json({ message: 'accountProduct is required for account leads' });
      const account = await AccountProduct.findById(accountProduct).populate('agency', 'isActive role');
      if (!account) return res.status(400).json({ message: 'Invalid account product' });
      if (!account.isActive) return res.status(400).json({ message: 'This account product is not active' });
      sendConsentFlag = account.sendConsent !== false;
      bankId = account.bank;
      if (account.agency && account.agency.role === 'agency' && account.agency.isActive) {
        agencyId = account.agency._id;
      } else {
        agencyId = req.user.agency;
      }
      if (!agencyId) return res.status(400).json({ message: 'This account product has no agency assigned. Ask an admin to edit the product and select an agency.' });
    } else {
      return res.status(400).json({ message: 'productType must be credit_card, loan, or account' });
    }

    const leadData = {
      customerName,
      phone,
      productType,
      bank: bankId,
      agency: agencyId,
      notes,
      agent: req.user._id,
      status: 'draft',
    };
    if (customerSalary != null) leadData.customerSalary = customerSalary;
    if (referenceNo) leadData.referenceNo = referenceNo.trim();
    if (email) leadData.email = email.trim();
    if (visaType) leadData.visaType = visaType.trim();
    if (nationality) leadData.nationality = nationality.trim();
    if (city) leadData.city = city.trim();
    if (companyName) leadData.companyName = companyName.trim();
    if (jobTitle) leadData.jobTitle = jobTitle.trim();
    if (yearsOfExperience != null) leadData.yearsOfExperience = yearsOfExperience;
    if (productType === 'credit_card') leadData.cardProduct = cardProduct;
    if (productType === 'loan') {
      leadData.loanProduct = loanProduct;
      leadData.loanAmount = loanAmount;
      // loanType is the process-flow field the milestone UI switches on. It's
      // usually sent by the frontend, but for categories with exactly one
      // valid loanType (pos_loan/auto_loan) fall back to the product's own
      // loanCategory so a missed/blank value never leaves the field null.
      leadData.loanType = loanType || (['pos_loan', 'auto_loan'].includes(loanCategory) ? loanCategory : null);
    }
    if (productType === 'account') { leadData.accountProduct = accountProduct; if (accountType) leadData.accountType = accountType; }

    // The agent's partner (if still active), and a small agency's amounts: decided again at submit.
    if (req.user.role === 'agent') await settlePartner(leadData, req.user);

    // Pre-calculate expected commissions from product brackets at creation time
    const { receivable, payable } = await commissionService.resolveCommissions({
      productType,
      cardProduct,
      loanProduct,
      loanAmount,
      accountProduct,
      customerSalary,
      agent: req.user._id,
      superAgent: leadData.superAgent,
      smallAgency: leadData.smallAgency,
      smallAgencyRate: leadData.smallAgencyRate,
      commissionRuleVersion: commissionService.CURRENT_COMMISSION_RULE_VERSION,
    });
    leadData.grossCommission = receivable;
    leadData.commission = payable;

    const agentDoc = await User.findByIdAndUpdate(
      req.user._id,
      { $inc: { leadCount: 1 } },
      { new: true, select: 'leadCount' }
    );
    const agentShortId = String(req.user._id).slice(-6).toUpperCase();
    const seq = String(agentDoc.leadCount).padStart(4, '0');
    leadData.leadNumber = `LD-${agentShortId}-${seq}`;

    const newLeadStatus = await EmployeeStatus.findOne({ label: /^new lead$/i, statusType: 'lead_label', isActive: true });
    if (newLeadStatus) leadData.employeeStatus = newLeadStatus._id;
    // Only tag as "Sent" when we're actually about to send — otherwise the
    // lead would show a Sent consent status despite no message going out.
    if (sendConsentFlag) {
      const sentConsent = await EmployeeStatus.findOne({ label: /^sent$/i, statusType: 'whatsapp_consent', isActive: true });
      if (sentConsent) {
        leadData.consentStatus = sentConsent._id;
        // Log the change so the Consent Logs page shows it, same as a manual change.
        leadData.consentStatusHistory = [{ consentStatus: sentConsent._id, changedBy: req.user._id, changedAt: new Date() }];
      }
    }

    const lead = await Lead.create(leadData);
    const populated = await lead.populate(POPULATE_FIELDS);

    // Send WhatsApp consent message — fire and forget, never block lead creation.
    // Skipped entirely if the chosen product has consent sending turned off.
    if (sendConsentFlag) {
      waba.sendConsentMessage({ phone: lead.phone, externalLeadId: lead.leadNumber || lead._id, customerName: lead.customerName, productType: lead.productType })
        .then((r) => { if (r.error || r.skipped) console.log('[WABA]', r); })
        .catch(() => {});
    } else {
      console.log(`[WABA] Skipped for lead ${lead.leadNumber || lead._id} — sendConsent disabled on the selected product`);
    }

    try {
      const adminIds = await getAdminIds();
      const productName = populated.productType === 'credit_card'
        ? (populated.cardProduct?.name || 'Card')
        : populated.productType === 'account'
          ? (populated.accountProduct?.name || 'Account')
          : (populated.loanProduct?.name || 'Loan');
      await createAndEmit(
        [...adminIds, String(populated.agency?._id || populated.agency)],
        {
          type: 'lead_created',
          title: 'New Lead',
          body: `${lead.customerName} — ${populated.bank?.name || ''} ${productName}`,
          lead: lead._id,
        },
        req.user._id,
      );
    } catch (_) {}
    res.status(201).json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/:id/send-to-agency  (agent, admin)
 */
exports.sendToAgency = async (req, res) => {
  try {
    const filter = { _id: req.params.id };
    if (['agent', 'agency'].includes(req.user.role)) filter.agent = req.user._id;
    const lead = await Lead.findOne(filter);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (lead.status !== 'draft') {
      return res.status(400).json({ message: 'Only draft leads can be sent' });
    }
    if (!lead.agency || !lead.bank) {
      return res.status(400).json({ message: 'Lead is missing bank or agency' });
    }

    const agencyDoc = await User.findOne({ _id: lead.agency, role: 'agency', isActive: true });
    if (!agencyDoc) return res.status(400).json({ message: 'The target agency is no longer active' });

    lead.status = 'submitted';

    // The super agent is decided at submit time: only if the agent still has
    // one and it is active. A super agent deactivated after the draft was
    // created therefore earns nothing on this lead.
    const submitter = await User.findById(lead.agent).select('role superAgent isSmallAgency isSuperAgent').lean();
    const wasSmallAgencys = !!lead.smallAgency;
    await settlePartner(lead, submitter);
    // The amounts are those of today, not of the day the draft was made (a super agent
    // can have been a normal agent then).
    if (wasSmallAgencys || lead.smallAgency || submitter?.isSuperAgent) {
      const { receivable, payable } = await commissionService.resolveCommissions(lead);
      lead.grossCommission = receivable;
      lead.commission = payable;
    }

    // Auto-assign consent status: "Sent" label first, then isDefault, then lowest order
    let defaultConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', label: /^sent$/i, isActive: true });
    if (!defaultConsent) defaultConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', isDefault: true, isActive: true });
    if (!defaultConsent) defaultConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', isActive: true }).sort({ order: 1, createdAt: 1 });
    if (defaultConsent && !lead.consentStatus) {
      lead.consentStatus = defaultConsent._id;
      lead.consentStatusHistory.push({ consentStatus: defaultConsent._id, changedBy: req.user._id, changedAt: new Date() });
    }

    // Auto-assign lead label: "New Lead" first, then isDefault, then lowest order
    let defaultLabel = await EmployeeStatus.findOne({ statusType: 'lead_label', label: /^new lead$/i, isActive: true });
    if (!defaultLabel) defaultLabel = await EmployeeStatus.findOne({ statusType: 'lead_label', isDefault: true, isActive: true });
    if (!defaultLabel) defaultLabel = await EmployeeStatus.findOne({ statusType: 'lead_label', isActive: true }).sort({ order: 1, createdAt: 1 });
    if (defaultLabel && !lead.employeeStatus) lead.employeeStatus = defaultLabel._id;

    await lead.save();

    const populated = await lead.populate(POPULATE_FIELDS);
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/leads/:id  (agent)
 */
exports.removeDraft = async (req, res) => {
  try {
    const lead = await Lead.findOne({ _id: req.params.id, agent: req.user._id });
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (lead.status !== 'draft') {
      return res.status(400).json({ message: 'Only draft leads can be deleted' });
    }
    await lead.deleteOne();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/mine  (agent)
 */
exports.listMine = async (req, res) => {
  try {
    const leads = await Lead.find({ agent: req.user._id })
      .populate('bank', 'name code hasSpend hasCpv hasActivation')
      .populate('agency', 'name email')
      .populate('cardProduct', 'name cardType commissionBrackets')
      .populate('loanProduct', 'name loanCategory commissionBrackets')
      .populate('accountProduct', 'name accountCategory commissionBrackets')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color')
      .populate('consentStatusHistory.consentStatus', 'label color')
      .populate('consentStatusHistory.changedBy', 'name email')
      .sort({ updatedAt: -1 });
    res.json(leads);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/stats  (agent)
 */
exports.stats = async (req, res) => {
  try {
    const agentId = req.user._id;
    const monthStart = new Date();
    monthStart.setDate(1);
    monthStart.setHours(0, 0, 0, 0);
    // Last 6 month starts on the same (server-local) convention, oldest first; the last one is monthStart.
    const monthStarts = [5, 4, 3, 2, 1, 0].map((k) => new Date(monthStart.getFullYear(), monthStart.getMonth() - k, 1));

    const [total, approved, rejected, disbursed, cpvDoneCount, activateDoneCount, leads, recentPaidLeads, sentStatuses] = await Promise.all([
      Lead.countDocuments({ agent: agentId }),
      // A clawed-back lead still counts as submitted, never as approved / disbursed.
      Lead.countDocuments({ agent: agentId, status: 'approved', clawedBackAt: null }),
      Lead.countDocuments({ agent: agentId, status: 'rejected' }),
      Lead.countDocuments({ agent: agentId, status: 'disbursed', clawedBackAt: null }),
      Lead.countDocuments({ agent: agentId, cpvDone: true, clawedBackAt: null }),
      Lead.countDocuments({ agent: agentId, activateDone: true, clawedBackAt: null }),
      Lead.find({ agent: agentId }).select('status commission commissionTakenBack commissionStatus createdAt consentStatus clawedBackAt'),
      Lead.find({ agent: agentId, commissionStatus: 'paid', commissionPaidAt: { $gte: monthStarts[0] } }).select('commission commissionTakenBack commissionPaidAt'),
      // WhatsApp consent "Sent": same label match lead creation uses to tag it (and the app's Need consent view).
      EmployeeStatus.find({ statusType: 'whatsapp_consent', label: { $regex: /^sent$/i } }).select('_id').lean(),
    ]);

    const activeStatuses = ['draft', 'submitted', 'under_review', 'assigned'];
    const active = leads.filter((l) => activeStatuses.includes(l.status)).length;
    const drafts = leads.filter((l) => l.status === 'draft').length;
    const submitted = leads.filter((l) => l.status === 'submitted').length;
    const underReview = leads.filter((l) => l.status === 'under_review').length;
    const assigned = leads.filter((l) => l.status === 'assigned').length;
    const pending = submitted + underReview;
    const paidEarnings = leads
      .filter((l) => l.commissionStatus === 'paid')
      .reduce((s, l) => s + commissionService.stillPaid(l), 0);
    const pendingEarnings = leads
      .filter((l) => l.commissionStatus === 'pending' || l.commissionStatus === 'payable')
      .reduce((s, l) => s + (l.commission || 0), 0);

    const expectedEarnings = commissionService.expectedEarnings(leads);

    const thisMonthLeads = leads.filter((l) => new Date(l.createdAt) >= monthStart);
    const thisMonthSubmitted = thisMonthLeads.filter((l) => l.status !== 'draft').length;
    const isApprovedLead = (l) => (l.status === 'approved' || l.status === 'disbursed') && !l.clawedBackAt;
    const thisMonthApproved = thisMonthLeads.filter(isApprovedLead).length;
    const monthPaidLeads = recentPaidLeads.filter((l) => new Date(l.commissionPaidAt) >= monthStart);
    const thisMonthPaid = monthPaidLeads.length;
    const thisMonthEarned = monthPaidLeads.reduce((s, l) => s + commissionService.stillPaid(l), 0);

    // Paid rewards per month (same rule as thisMonth.earned), oldest -> newest; last = this month.
    const trend = monthStarts.map((start, i) => {
      const end = monthStarts[i + 1];
      return recentPaidLeads
        .filter((l) => { const d = new Date(l.commissionPaidAt); return d >= start && (!end || d < end); })
        .reduce((s, l) => s + commissionService.stillPaid(l), 0);
    });

    const sentIds = new Set(sentStatuses.map((st) => String(st._id)));
    const needConsent = leads.filter((l) => !['draft', 'rejected', 'disbursed'].includes(l.status)
      && !!l.consentStatus && sentIds.has(String(l.consentStatus))).length;
    const nonDraft = leads.length - drafts;
    const approvedOrDisbursed = leads.filter(isApprovedLead).length;
    const approvalRate = nonDraft > 0 ? Math.round((100 * approvedOrDisbursed) / nonDraft) : 0;

    res.json({
      total, active, drafts, submitted, underReview, assigned,
      approved, rejected, pending, disbursed,
      cpvDone: cpvDoneCount, activateDone: activateDoneCount,
      paidEarnings, pendingEarnings, expectedEarnings,
      thisMonth: { submitted: thisMonthSubmitted, approved: thisMonthApproved, paid: thisMonthPaid, earned: thisMonthEarned },
      needConsent,
      approvalRate,
      lastMonth: { earned: trend[4] },
      trend,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/leaderboard  (agent)
 * Leads closed this Dubai month per active agent. Closed = status 'disbursed', counted by createdAt in the month
 * (same rule as the promotions disbursedCount; statusHistory is not written by the Excel import, so it can't date
 * the disbursal). No two agents ever share a rank (user request 2026-12-14): one fixed order for every caller —
 * more leads closed, then more coins earned (lifetime, the number behind their level), then whoever reached that
 * count first this month (earlier latest close), then the older account. Rank = place in that order.
 * Only agents with a close or a coin are listed; everyone else ranks after them, older account first. Coins are sent
 * for the caller only: other partners' coins stay private (they still decide the order).
 * Other agents are shown as "First L."; the caller sees their own real name.
 */
const LEADERBOARD_TTL_MS = 60 * 1000;
let leaderboardCache = null; // { key, at, entries:[{id,name,closed,coins}] } — shared by every agent for 60 s

async function leaderboardEntries(month) {
  const t = Date.now();
  if (leaderboardCache && leaderboardCache.key === month.key && t - leaderboardCache.at < LEADERBOARD_TTL_MS) {
    return leaderboardCache.entries;
  }
  const rows = await Lead.aggregate([
    // A lead counts in the month it was disbursed (its statusHistory entry), whenever it was created.
    {
      $match: {
        productType: { $in: ['credit_card', 'loan', 'account'] },
        status: 'disbursed',
        statusHistory: { $elemMatch: { status: 'disbursed', changedAt: { $gte: month.start, $lt: month.end } } },
        agent: { $ne: null },
        clawedBackAt: null, // a clawed-back lead is not a close
      },
    },
    // When this lead was closed: its first disbursal inside the month.
    {
      $project: {
        agent: 1,
        closedAt: {
          $min: {
            $map: {
              input: {
                $filter: {
                  input: '$statusHistory',
                  as: 'h',
                  cond: {
                    $and: [
                      { $eq: ['$$h.status', 'disbursed'] },
                      { $gte: ['$$h.changedAt', month.start] },
                      { $lt: ['$$h.changedAt', month.end] },
                    ],
                  },
                },
              },
              as: 'h',
              in: '$$h.changedAt',
            },
          },
        },
      },
    },
    // lastClosedAt = when the agent reached their count (their latest close); earlier wins a tie.
    { $group: { _id: '$agent', closed: { $sum: 1 }, lastClosedAt: { $max: '$closedAt' } } },
  ]);
  const coinRows = await CoinTransaction.aggregate([
    { $match: EARNED_COINS_MATCH },
    { $group: { _id: '$user', coins: { $sum: '$amount' } } },
  ]);
  const ids = [...new Map([...rows, ...coinRows].map((r) => [String(r._id), r._id])).values()];
  const agents = ids.length
    ? await User.find({ _id: { $in: ids }, role: 'agent', isActive: true }).select('name').lean()
    : [];
  const closedBy = new Map(rows.map((r) => [String(r._id), r]));
  const coinsBy = new Map(coinRows.map((r) => [String(r._id), r.coins]));
  const reachedAt = (e) => (e.lastClosedAt ? new Date(e.lastClosedAt).getTime() : Infinity);
  const entries = agents
    .map((a) => {
      const id = String(a._id);
      const c = closedBy.get(id);
      return { id, name: a.name, closed: (c && c.closed) || 0, coins: coinsBy.get(id) || 0, lastClosedAt: (c && c.lastClosedAt) || null };
    })
    .filter((e) => e.closed > 0 || e.coins > 0)
    // One order for every caller, never a tie: the ids are unique (ObjectId hex sorts oldest account first).
    .sort((a, b) => b.closed - a.closed || b.coins - a.coins || reachedAt(a) - reachedAt(b) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  leaderboardCache = { key: month.key, at: t, entries };
  return entries;
}

exports.leaderboard = async (req, res) => {
  try {
    const month = dubaiMonthRange(new Date());
    const meId = String(req.user._id);
    const entries = await leaderboardEntries(month); // already in rank order; shared, so read only
    const myIndex = entries.findIndex((e) => e.id === meId);
    const mine = myIndex >= 0 ? entries[myIndex] : { closed: 0, coins: 0 };
    // Not listed (no close, no coin): after everyone listed, then by account age among the other unlisted agents.
    const myRank =
      myIndex >= 0
        ? myIndex + 1
        : entries.length +
          1 +
          (await User.countDocuments({
            role: 'agent',
            isActive: true,
            _id: { $lt: req.user._id, $nin: entries.map((e) => e.id) },
          }));
    res.json({
      month: month.key,
      me: { rank: myRank, closed: mine.closed, coins: mine.coins, name: displayName(req.user.name) },
      top: entries.slice(0, 10).map((e, i) => ({
        rank: i + 1,
        name: e.id === meId ? displayName(req.user.name) : maskName(e.name),
        closed: e.closed,
        ...(e.id === meId ? { coins: e.coins } : {}),
        isMe: e.id === meId,
      })),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
exports._clearLeaderboardCache = () => { leaderboardCache = null; };

/**
 * GET /api/leads/agency  (agency)
 */
// What the agency owner needs to offer the Clawback action on a lead (Lead Detail and the
// Lead Queue list). Only the agency's own money — never the agent's amount (D17):
// refund = what it would get back; netted = kept from that refund to cover a reward it
// had received itself (own lead / override); fromWallet = what of those rewards its
// current wallet balance would cover at the clawback; owe = what it would still owe
// after that; refundToDebt = the part of the refund that would repay what it already
// owes from earlier clawbacks (its clawbackDue now) instead of going into its wallet.
// A lead on a paid invoice counts as paid by the agency (`invoicePaid`),
// and as admin's confirmation: agency_paid does not block it then.
// reason: only why an otherwise eligible lead can't be clawed back now (waiting for
// admin to confirm the payment, period ended); not for loan/account/unapproved/
// already clawed-back leads. Agency owner only (callers never add it for employees).
// `lead.cardProduct` must be populated with clawbackDays / clawbackMonths.
const SHOWN_CLAWBACK_REASONS = [AWAITING_CONFIRMATION_MESSAGE, PERIOD_ENDED_MESSAGE];
const clawbackInfo = (lead, agencyId, now, { invoicePaid = false, walletBalance = 0, clawbackDue = 0 } = {}) => {
  const win = clawbackWindow(lead, lead.cardProduct, now, { invoicePaid });
  const { agency } = planClawback(lead, { clawingAgencyId: agencyId, invoicePaid });
  const fromWallet = walletCover(walletBalance, agency.owes);
  return {
    allowed: win.allowed,
    until: win.until ? win.until.toISOString() : null,
    refund: agency.refund,
    paidByAgency: invoicePaid || ['agency_paid', 'received'].includes(lead.agencyPaymentStatus),
    owe: agency.owes - fromWallet,
    netted: agency.netted,
    fromWallet,
    refundToDebt: walletCover(clawbackDue, agency.refund),
    ...(!win.allowed && SHOWN_CLAWBACK_REASONS.includes(win.reason) ? { reason: win.reason } : {}),
  };
};

// What clawbackInfo needs beyond the leads: which of them are on a paid invoice
// of this agency, and the agency's wallet balance and clawback debt now.
const clawbackContext = async (agencyId, leadIds) => {
  const [paid, wallet] = await Promise.all([
    paidInvoiceLeadIds(leadIds, agencyId),
    User.findById(agencyId).select('bucketBalance clawbackDue').lean(),
  ]);
  return (lead) => ({
    invoicePaid: paid.has(String(lead._id)),
    walletBalance: wallet?.bucketBalance,
    clawbackDue: wallet?.clawbackDue,
  });
};

exports.listForAgency = async (req, res) => {
  try {
    const leads = await Lead.find({ agency: resolveAgencyId(req.user), status: { $ne: 'draft' } })
      .populate('bank', 'name code hasSpend hasCpv hasActivation')
      .populate('agent', 'name email')
      .populate('agencyOverrideAgency', 'name email')
      .populate('assignedEmployee', 'name email')
      .populate('assignedCpvEmployee', 'name email employeeType')
      .populate('assignedSalesEmployee', 'name email employeeType')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color')
      .populate('cardProduct', 'name cardType commissionBrackets clawbackDays clawbackMonths')
      .populate('loanProduct', 'name loanCategory commissionBrackets')
      .populate('accountProduct', 'name accountCategory commissionBrackets')
      .populate('consentStatusHistory.consentStatus', 'label color')
      .populate('consentStatusHistory.changedBy', 'name email')
      .sort({ updatedAt: -1 });

    // Agency Coordinator ("all access except agent payment") must not see
    // agent commission figures — matches the same fields already hidden
    // from any employee on the single-lead getOne endpoint below.
    if (req.user.role === 'employee' && req.user.employeeType === 'coordinator') {
      const redacted = leads.map((l) => {
        const out = l.toObject();
        delete out.commission;
        delete out.grossCommission;
        delete out.commissionStatus;
        delete out.commissionPaidAt;
        delete out.payoutHistory;
        delete out.agentCommissionType;
        delete out.agentCommissionValue;
        delete out.holdClawbackDeducted;
        delete out.agencyOverrideClawbackDeducted;
        return out;
      });
      return res.json(redacted);
    }

    if (req.user.role === 'agency') {
      // The owner's Lead Queue offers Clawback on the rows where it is allowed (same info as getOne).
      const now = new Date();
      const ctx = await clawbackContext(req.user._id, leads.map((l) => l._id));
      return res.json(leads.map((l) => ({ ...l.toObject(), clawback: clawbackInfo(l, req.user._id, now, ctx(l)) })));
    }

    res.json(leads);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads  (admin)
 */
exports.listAll = async (req, res) => {
  try {
    const leads = await Lead.find()
      .populate('bank', 'name code hasSpend hasCpv hasActivation')
      .populate('agent', 'name email companyName isSuperAgent isSmallAgency clawbackDue')
      .populate('agency', 'name email')
      .populate('agencyOverrideAgency', 'name email companyName isSuperAgent isSmallAgency clawbackDue')
      .populate('assignedEmployee', 'name email')
      .populate('assignedCpvEmployee', 'name email employeeType')
      .populate('assignedSalesEmployee', 'name email employeeType')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color')
      .populate('cardProduct', 'name cardType commissionBrackets')
      .populate('loanProduct', 'name loanCategory commissionBrackets')
      .populate('accountProduct', 'name accountCategory commissionBrackets')
      .populate('consentStatusHistory.consentStatus', 'label color')
      .populate('consentStatusHistory.changedBy', 'name email')
      .sort({ updatedAt: -1 });
    res.json(leads);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// A draft sent by an admin or an Excel file instead of its agent: the day it is sent
// decides whose lead it is and its amounts, as in sendToAgency. A normal agent's draft
// with the same partner as today keeps its amounts.
const settleSentDraft = async (lead) => {
  const submitter = await User.findById(lead.agent).select('role superAgent isSmallAgency isSuperAgent').lean();
  const { superAgent, smallAgency } = await resolvePartner(submitter);
  const samePartner = String(lead.superAgent || '') === String(superAgent || '');
  if (samePartner && !lead.smallAgency && !smallAgency && !submitter?.isSuperAgent) return;
  await settlePartner(lead, submitter);
  applyAmounts(lead, await commissionService.resolveCommissions(lead));
};

const FROM_STATES = {
  under_review: ['submitted'],
  assigned: ['under_review'],
  approved: ['submitted', 'under_review', 'assigned'],
  rejected: ['submitted', 'under_review', 'assigned', 'approved'],
  disbursed: ['approved'],
};

// Stage label that goes with a final status. Looked up even when the label is
// switched off in Lead Status settings: switching it off only hides it from the
// pickers. It must not leave approved/rejected/disbursed leads on their old
// stage, or they show up under "In Process" / "New Lead" in the stage filters.
// With no such label at all, the old stage label is cleared rather than kept.
const FINAL_STATUS_LABELS = { approved: 'Approved', rejected: 'Rejected', disbursed: 'Disbursed' };
const applyFinalStatusLabel = async (lead, status) => {
  const label = FINAL_STATUS_LABELS[status];
  if (!label) return;
  const lbl = await EmployeeStatus.findOne({ label, statusType: 'lead_label' }, null, { sort: { isActive: -1 } });
  lead.employeeStatus = lbl ? lbl._id : undefined;
};

const ROLE_TARGETS = {
  agency: ['under_review', 'assigned', 'approved', 'rejected', 'disbursed'],
  admin: ['under_review', 'assigned', 'approved', 'rejected', 'disbursed', 'submitted'],
  employee: ['approved', 'disbursed', 'rejected'],
};

/**
 * PATCH /api/leads/:id/status  (agency, admin)
 */
exports.updateStatus = async (req, res) => {
  try {
    const { status } = req.body;
    if (!status || !Lead.STATUSES.includes(status)) {
      return res.status(400).json({ message: 'Invalid status' });
    }
    const allowed = ROLE_TARGETS[req.user.role];
    if (!allowed || !allowed.includes(status)) {
      return res.status(403).json({ message: 'You may not set this status' });
    }

    const lead = watchMoney(await Lead.findById(req.params.id));
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    if (req.user.role === 'agency') {
      if (!lead.agency || String(lead.agency) !== String(req.user._id)) {
        return res.status(403).json({ message: 'This lead is not assigned to you' });
      }
    }
    if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, not scoped to leads
        // personally assigned to them — same "all access except payment"
        // rule as everywhere else Coordinator shows up.
        if (!lead.agency || String(lead.agency) !== String(req.user.agency)) {
          return res.status(403).json({ message: 'This lead does not belong to your agency' });
        }
      } else {
        const empId = String(req.user._id);
        const isAssigned =
          String(lead.assignedEmployee || '') === empId ||
          String(lead.assignedCpvEmployee || '') === empId ||
          String(lead.assignedSalesEmployee || '') === empId;
        if (!isAssigned) {
          return res.status(403).json({ message: 'This lead is not assigned to you' });
        }
      }
    }
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });

    // Approving it a second time would make what was paid payable again.
    if (status === 'submitted' && hasPaidPart(lead)) return res.status(400).json({ message: PAID_PART_MESSAGE });

    const allowedFrom = FROM_STATES[status];
    if (allowedFrom && !allowedFrom.includes(lead.status)) {
      return res.status(400).json({
        message: `Cannot move from "${lead.status}" to "${status}"`,
      });
    }

    if (lead.status === 'draft') await settleSentDraft(lead);
    lead.status = status;
    lead.statusHistory.push({
      status,
      note: req.body.note ? String(req.body.note).trim() : undefined,
      changedBy: req.user._id,
      changedAt: new Date(),
    });
    await commissionService.recalcOnStatusChange(lead);
    // Auto-update lead label to match system status
    await applyFinalStatusLabel(lead, status);
    await saveMoneyAndTell(lead, req.user._id);

    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const statusRecipients = [
        ...adminIds,
        String(populated.agency?._id || populated.agency),
        String(populated.agent?._id || populated.agent),
      ];
      if (populated.assignedCpvEmployee) statusRecipients.push(String(populated.assignedCpvEmployee?._id || populated.assignedCpvEmployee));
      if (populated.assignedSalesEmployee) statusRecipients.push(String(populated.assignedSalesEmployee?._id || populated.assignedSalesEmployee));
      await createAndEmit(
        statusRecipients,
        {
          type: 'status_changed',
          title: { approved: 'Application Approved', disbursed: 'Application Disbursed', rejected: 'Application Rejected' }[status] || `Lead ${formatStatus(status)}`,
          body: `${lead.customerName} — ${populated.bank?.name || ''}`,
          lead: lead._id,
        },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    if (await readAgain(err, exports.updateStatus, req, res)) return;
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/undo-approval  (admin, agency)
 * Reverts a lead that was approved by mistake back to the stage it was in
 * before approval. Locked commission figures are cleared (they are re-locked
 * if the lead is approved again). Refused once money has moved.
 */
exports.undoApproval = async (req, res) => {
  try {
    const lead = watchMoney(await Lead.findById(req.params.id));
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    if (req.user.role === 'agency' && String(lead.agency) !== String(req.user._id)) {
      return res.status(403).json({ message: 'This lead is not assigned to you' });
    }
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (lead.status !== 'approved') {
      return res.status(400).json({ message: 'Only approved leads can be moved back' });
    }
    if (
      ['payable', 'paid'].includes(lead.commissionStatus) ||
      hasPaidPart(lead) ||
      (lead.agencyPaymentStatus && lead.agencyPaymentStatus !== 'pending')
    ) {
      return res.status(400).json({ message: 'Payment has already been processed for this lead, so the approval cannot be undone' });
    }

    // Stage before the (latest) approval. History only records changes made
    // after submit, so an approval with nothing before it came from "submitted".
    // It also logs milestone and other events (cpv_done, reward_updated, ...): skip those.
    const history = (lead.statusHistory || []).filter((h) => Lead.STATUSES.includes(h.status));
    let lastApproved = -1;
    history.forEach((h, i) => { if (h.status === 'approved') lastApproved = i; });
    const prev = lastApproved > 0 ? history[lastApproved - 1].status : 'submitted';
    const target = ['submitted', 'under_review', 'assigned'].includes(prev) ? prev : 'submitted';

    lead.status = target;
    lead.statusHistory.push({
      status: target,
      note: `Approval undone${req.body?.note ? `: ${String(req.body.note).trim()}` : ''}`,
      changedBy: req.user._id,
      changedAt: new Date(),
    });
    lead.commission = 0;
    lead.commissionStatus = 'none';
    lead.agencyOverrideAmount = 0;
    lead.agencyOverrideAgency = null;
    lead.agencyOverrideStatus = 'none';
    // Restore the expected (pre-approval) figures shown on a fresh lead
    const { receivable, payable } = await commissionService.resolveCommissions(lead);
    lead.grossCommission = receivable;
    lead.commission = payable;

    // The auto-applied "Approved" label (or none, if it had been cleared) no longer applies
    const current = lead.employeeStatus ? await EmployeeStatus.findById(lead.employeeStatus).select('label') : null;
    if (!current || /^approved$/i.test(current.label)) {
      const lbl = await EmployeeStatus.findOne({ label: /^new lead$/i, statusType: 'lead_label', isActive: true });
      if (lbl) lead.employeeStatus = lbl._id;
    }
    await saveMoneyAndTell(lead, req.user._id);

    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      await createAndEmit(
        [...adminIds, String(populated.agency?._id || populated.agency), String(populated.agent?._id || populated.agent)],
        {
          type: 'status_changed',
          title: 'Approval Reverted',
          body: `${lead.customerName} — moved back to ${formatStatus(target)}`,
          lead: lead._id,
        },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    if (await readAgain(err, exports.undoApproval, req, res)) return;
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/undo-rejection  (admin, agency)
 * Reverts a lead that was rejected by mistake back to the stage it was in
 * before the (latest) rejection. A lead that was approved before goes back to
 * approved with its commission locked again, as approval does; an earlier stage
 * shows the expected figures again, as a fresh lead does.
 */
exports.undoRejection = async (req, res) => {
  try {
    const lead = watchMoney(await Lead.findById(req.params.id));
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    if (req.user.role === 'agency' && String(lead.agency) !== String(req.user._id)) {
      return res.status(403).json({ message: 'This lead is not assigned to you' });
    }
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (lead.status !== 'rejected') {
      return res.status(400).json({ message: 'Only rejected leads can be moved back' });
    }
    // Rejection zeroes the commission statuses but not the record of money that
    // already moved; putting the lead back would let it be paid a second time.
    // A paid share the rejection took back is the exception: it goes back to
    // "paid" below, with the money it gave back.
    if (
      lead.commissionPaidAt ||
      (lead.agencyOverridePaidAt && lead.agencyOverrideStatus !== 'clawed_back') ||
      lead.payoutHistory?.length ||
      (lead.agencyPaymentStatus && lead.agencyPaymentStatus !== 'pending')
    ) {
      return res.status(400).json({ message: 'Payment has already been processed for this lead, so the rejection cannot be undone' });
    }

    // Stage before the (latest) rejection. History only records changes made
    // after submit, so a rejection with nothing before it came from "submitted".
    // It also logs milestone and label events (cpv_done, employee_status, ...): skip those.
    const history = (lead.statusHistory || []).filter((h) => Lead.STATUSES.includes(h.status));
    let lastRejected = -1;
    history.forEach((h, i) => { if (h.status === 'rejected') lastRejected = i; });
    const prev = lastRejected > 0 ? history[lastRejected - 1].status : 'submitted';
    const target = ['submitted', 'under_review', 'assigned', 'approved'].includes(prev) ? prev : 'submitted';

    lead.status = target;
    lead.statusHistory.push({
      status: target,
      note: `Rejection undone${req.body?.note ? `: ${String(req.body.note).trim()}` : ''}`,
      changedBy: req.user._id,
      changedAt: new Date(),
      // A put-back approval: the clawback period still runs from the real approval date.
      ...(target === 'approved' ? { restored: true } : {}),
    });

    restorePaid(lead);
    if (target === 'approved') {
      await commissionService.recalcOnStatusChange(lead);
      await applyFinalStatusLabel(lead, 'approved');
    } else {
      const { receivable, payable } = await commissionService.resolveCommissions(lead);
      lead.grossCommission = receivable;
      lead.commission = payable;
      // The auto-applied "Rejected" label (or none, if it had been cleared) no longer applies
      const current = lead.employeeStatus ? await EmployeeStatus.findById(lead.employeeStatus).select('label') : null;
      // Looked up even when switched off in settings, like the final-status labels.
      if (!current || /^rejected$/i.test(current.label)) {
        const lbl = await EmployeeStatus.findOne({ label: /^new lead$/i, statusType: 'lead_label' }, null, { sort: { isActive: -1 } });
        lead.employeeStatus = lbl ? lbl._id : undefined;
      }
    }
    await saveMoneyAndTell(lead, req.user._id);

    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      await createAndEmit(
        [...adminIds, String(populated.agency?._id || populated.agency), String(populated.agent?._id || populated.agent)],
        {
          type: 'status_changed',
          title: 'Rejection Reverted',
          body: `${lead.customerName} — moved back to ${formatStatus(target)}`,
          lead: lead._id,
        },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    if (await readAgain(err, exports.undoRejection, req, res)) return;
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/loan-amount  (agency)
 * Agency can edit the loan amount before the lead is approved.
 */
exports.updateLoanAmount = async (req, res) => {
  try {
    const { loanAmount } = req.body;
    if (!loanAmount || loanAmount <= 0) {
      return res.status(400).json({ message: 'loanAmount must be a positive number' });
    }

    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'agency') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    } else if (req.user.employeeType === 'coordinator') {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
    } else {
      const empId = req.user._id;
      lead = await Lead.findOne({
        _id: req.params.id,
        $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }],
      });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    watchMoney(lead);
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (lead.productType !== 'loan') {
      return res.status(400).json({ message: 'This lead is not a loan lead' });
    }
    const preLockStatuses = ['submitted', 'under_review', 'assigned', 'approved'];
    if (!preLockStatuses.includes(lead.status)) {
      return res.status(400).json({ message: 'Loan amount can only be edited before disbursement' });
    }

    lead.loanAmount = loanAmount;

    // What is unpaid follows the new amount; of a paid part only the difference moves.
    applyAmounts(lead, await commissionService.resolveCommissions(lead));

    await saveMoneyAndTell(lead, req.user._id);

    const populated = await lead.populate(POPULATE_FIELDS);
    res.json(populated);
  } catch (err) {
    if (await readAgain(err, exports.updateLoanAmount, req, res)) return;
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/product  (agency/employee/admin)
 * Change the product (and/or bank) on an already-submitted lead, within
 * the same category (card/loan/account), and recompute payout.
 * Body: { bank, productId }
 */
exports.updateProduct = async (req, res) => {
  try {
    const { bank, productId } = req.body;
    if (!bank || !productId) {
      return res.status(400).json({ message: 'bank and productId are required' });
    }

    const lead = watchMoney(await Lead.findById(req.params.id));
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    let allowed = false;
    if (req.user.role === 'admin') {
      allowed = [null, 'coordinator', 'leads'].includes(req.user.adminScope);
    } else if (req.user.role === 'agency') {
      allowed = String(lead.agency) === String(req.user._id);
    } else if (req.user.role === 'employee' && req.user.employeeType === 'coordinator') {
      allowed = String(lead.agency) === String(resolveAgencyId(req.user));
    } else if (req.user.role === 'employee' && req.user.employeeType === 'sales') {
      allowed = String(lead.assignedSalesEmployee) === String(req.user._id);
    }
    if (!allowed) return res.status(403).json({ message: 'Forbidden' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (hasPaidPart(lead)) return res.status(400).json({ message: PAID_PART_MESSAGE });

    const preLockStatuses = ['submitted', 'under_review', 'assigned', 'approved'];
    if (!preLockStatuses.includes(lead.status)) {
      return res.status(400).json({ message: 'Product can only be changed before disbursement' });
    }

    const productField = { credit_card: 'cardProduct', loan: 'loanProduct', account: 'accountProduct' }[lead.productType];
    const ProductModel = { credit_card: CardProduct, loan: LoanProduct, account: AccountProduct }[lead.productType];
    if (!productField || !ProductModel) {
      return res.status(400).json({ message: 'This lead has no product category to change' });
    }

    const newProduct = await ProductModel.findById(productId);
    if (!newProduct) return res.status(404).json({ message: 'Product not found' });
    if (newProduct.assignedAgencies?.length && !newProduct.assignedAgencies.some((a) => String(a) === String(lead.agency))) {
      return res.status(400).json({ message: 'This product is not available to your agency' });
    }

    const newBank = await Bank.findById(bank);
    if (!newBank) return res.status(404).json({ message: 'Bank not found' });
    if (String(newProduct.bank) !== String(newBank._id)) {
      return res.status(400).json({ message: 'Selected product does not belong to the selected bank' });
    }

    const oldBank = await Bank.findById(lead.bank).select('name');
    const oldProduct = await ProductModel.findById(lead[productField]).select('name');

    lead.productHistory.push({
      changedBy: req.user._id,
      fromBankName: oldBank?.name || '',
      fromProductName: oldProduct?.name || '',
      toBankName: newBank.name,
      toProductName: newProduct.name,
    });

    lead.bank = newBank._id;
    lead[productField] = newProduct._id;
    // The account or loan type decides the steps of the lead.
    if (lead.productType === 'account') lead.accountType = `${newProduct.accountCategory}_account`;
    if (lead.productType === 'loan') lead.loanType = loanTypeFor(newProduct.loanCategory, lead.loanType);
    await refreshRate(lead);

    applyAmounts(lead, await commissionService.resolveCommissions(lead));

    await saveMoneyAndTell(lead, req.user._id);

    const populated = await lead.populate([...POPULATE_FIELDS, { path: 'productHistory.changedBy', select: 'name email' }]);

    try {
      await createAndEmit(
        [String(populated.agent?._id || populated.agent)],
        {
          type: 'product_changed',
          title: 'Product Changed',
          body: `${lead.customerName} — ${oldProduct?.name || 'product'} → ${newProduct.name}`,
          lead: lead._id,
        },
        req.user._id,
      );
    } catch (_) {}

    res.json(populated);
  } catch (err) {
    if (await readAgain(err, exports.updateProduct, req, res)) return;
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/cpv  (agency)
 * Mark CPV (Credit Profile Verification) done with optional note.
 */
exports.updateCpv = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.cpvDone = true;
    const cpvNote = req.body.note ? String(req.body.note).trim() : undefined;
    if (cpvNote) lead.cpvNote = cpvNote;
    lead.statusHistory.push({ status: 'cpv_done', note: cpvNote, changedBy: req.user._id, changedAt: new Date() });
    const cpvLbl = await EmployeeStatus.findOne({ label: /^cpv$/i, statusType: 'lead_label', isActive: true });
    if (cpvLbl) lead.employeeStatus = cpvLbl._id;
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const cpvRecipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      if (populated.assignedCpvEmployee) cpvRecipients.push(String(populated.assignedCpvEmployee?._id || populated.assignedCpvEmployee));
      await createAndEmit(
        cpvRecipients,
        { type: 'cpv_done', title: 'CPV Completed', body: `${lead.customerName} — CPV completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/activate  (agency)
 * Mark Activate done with optional note. Advances status to assigned.
 */
exports.updateActivate = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.activateDone = true;
    const activateNote = req.body.note ? String(req.body.note).trim() : undefined;
    if (activateNote) lead.activateNote = activateNote;
    lead.statusHistory.push({ status: 'activate_done', note: activateNote, changedBy: req.user._id, changedAt: new Date() });
    const activateLbl = await EmployeeStatus.findOne({ label: /^activated?$/i, statusType: 'lead_label', isActive: true });
    if (activateLbl) lead.employeeStatus = activateLbl._id;
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const activateRecipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      if (populated.assignedSalesEmployee) activateRecipients.push(String(populated.assignedSalesEmployee?._id || populated.assignedSalesEmployee));
      await createAndEmit(
        activateRecipients,
        { type: 'activate_done', title: 'Activation Completed', body: `${lead.customerName} — Activation completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/spend  (agency + employee)
 * Mark Spend done with optional note.
 */
exports.updateSpend = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.spendDone = true;
    const spendNote = req.body.note ? String(req.body.note).trim() : undefined;
    if (spendNote) lead.spendNote = spendNote;
    lead.statusHistory.push({ status: 'spend_done', note: spendNote, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'spend_done', title: 'Spend Completed', body: `${lead.customerName} — Spend completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updatePdcChq = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.pdcChqDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.pdcChqNote = note;
    lead.statusHistory.push({ status: 'pdc_chq_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'pdc_chq_done', title: 'PDC Chq Completed', body: `${lead.customerName} — PDC Chq completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateFreshAccountOpen = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.freshAccountOpenDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.freshAccountOpenNote = note;
    lead.statusHistory.push({ status: 'fresh_account_open_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'fresh_account_open_done', title: 'Account Open Completed', body: `${lead.customerName} — Account Open completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateFreshStl = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.freshStlDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.freshStlNote = note;
    lead.statusHistory.push({ status: 'fresh_stl_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'fresh_stl_done', title: 'STL Completed', body: `${lead.customerName} — STL completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateBuyoutAccountOpen = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.buyoutAccountOpenDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.buyoutAccountOpenNote = note;
    lead.statusHistory.push({ status: 'buyout_account_open_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'buyout_account_open_done', title: 'Account Open Completed', body: `${lead.customerName} — Account Open completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateBuyoutLlReceived = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.buyoutLlReceivedDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.buyoutLlReceivedNote = note;
    lead.statusHistory.push({ status: 'buyout_ll_received_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'buyout_ll_received_done', title: 'LL Received Completed', body: `${lead.customerName} — LL Received completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateBuyoutMcSubmitted = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.buyoutMcSubmittedDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.buyoutMcSubmittedNote = note;
    lead.statusHistory.push({ status: 'buyout_mc_submitted_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'buyout_mc_submitted_done', title: 'MC Submitted Completed', body: `${lead.customerName} — MC Submitted completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateBuyoutClReceived = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.buyoutClReceivedDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.buyoutClReceivedNote = note;
    lead.statusHistory.push({ status: 'buyout_cl_received_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'buyout_cl_received_done', title: 'CL Received Completed', body: `${lead.customerName} — CL Received completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateBuyoutStl = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.buyoutStlDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.buyoutStlNote = note;
    lead.statusHistory.push({ status: 'buyout_stl_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'buyout_stl_done', title: 'STL Completed', body: `${lead.customerName} — STL completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateSmeAccountOpen = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.smeAccountOpenDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.smeAccountOpenNote = note;
    lead.statusHistory.push({ status: 'sme_account_open_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'sme_account_open_done', title: 'Account Open Completed', body: `${lead.customerName} — Account Open completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateSmeBuyoutAccountOpen = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.smeBuyoutAccountOpenDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.smeBuyoutAccountOpenNote = note;
    lead.statusHistory.push({ status: 'sme_buyout_account_open_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'sme_buyout_account_open_done', title: 'Account Open Completed', body: `${lead.customerName} — Account Open completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateSmeBuyoutLl = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.smeBuyoutLlDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.smeBuyoutLlNote = note;
    lead.statusHistory.push({ status: 'sme_buyout_ll_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'sme_buyout_ll_done', title: 'LL Completed', body: `${lead.customerName} — LL completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateSmeBuyoutMc = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.smeBuyoutMcDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.smeBuyoutMcNote = note;
    lead.statusHistory.push({ status: 'sme_buyout_mc_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'sme_buyout_mc_done', title: 'MC Completed', body: `${lead.customerName} — MC completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updateSmeBuyoutCl = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.smeBuyoutClDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.smeBuyoutClNote = note;
    lead.statusHistory.push({ status: 'sme_buyout_cl_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'sme_buyout_cl_done', title: 'CL Completed', body: `${lead.customerName} — CL completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updatePosPdc = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.posPdcDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.posPdcNote = note;
    lead.statusHistory.push({ status: 'pos_pdc_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'pos_pdc_done', title: 'PDC Completed', body: `${lead.customerName} — PDC completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.updatePosDda = async (req, res) => {
  try {
    let lead;
    if (req.user.role === 'admin') {
      // Admin has full access — not scoped to a single agency's own leads.
      lead = await Lead.findOne({ _id: req.params.id });
    } else if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        // Agency Coordinator acts agency-wide, same as everywhere else.
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
      } else {
        const empId = req.user._id;
        lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
      }
    } else {
      lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    }
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    lead.posDdaDone = true;
    const note = req.body.note ? String(req.body.note).trim() : undefined;
    if (note) lead.posDdaNote = note;
    lead.statusHistory.push({ status: 'pos_dda_done', note, changedBy: req.user._id, changedAt: new Date() });
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
      await createAndEmit(
        recipients,
        { type: 'pos_dda_done', title: 'DDA Completed', body: `${lead.customerName} — DDA completed`, lead: lead._id },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Shared factory for simple boolean-milestone endpoints (find lead by
// ownership -> set the done/note fields -> log statusHistory -> notify).
// Existing hand-written handlers above (updateBuyoutAccountOpen etc.) are
// untouched; this only avoids repeating the same block for new milestones.
function makeMilestoneHandler({ doneField, noteField, statusLabel, notifTitle, notifVerb }) {
  return async (req, res) => {
    try {
      let lead;
      if (req.user.role === 'admin') {
        // Admin has full access — not scoped to a single agency's own leads.
        lead = await Lead.findOne({ _id: req.params.id });
      } else if (req.user.role === 'employee') {
        if (req.user.employeeType === 'coordinator') {
          lead = await Lead.findOne({ _id: req.params.id, agency: req.user.agency });
        } else {
          const empId = req.user._id;
          lead = await Lead.findOne({ _id: req.params.id, $or: [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }] });
        }
      } else {
        lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
      }
      if (!lead) return res.status(404).json({ message: 'Lead not found' });
      if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
      lead[doneField] = true;
      const note = req.body.note ? String(req.body.note).trim() : undefined;
      if (note) lead[noteField] = note;
      lead.statusHistory.push({ status: statusLabel, note, changedBy: req.user._id, changedAt: new Date() });
      await lead.save();
      const populated = await lead.populate(POPULATE_FIELDS);
      try {
        const adminIds = await getAdminIds();
        const recipients = [...adminIds, String(populated.agent?._id || populated.agent)];
        await createAndEmit(
          recipients,
          { type: statusLabel, title: notifTitle, body: `${lead.customerName} — ${notifVerb}`, lead: lead._id },
          req.user._id,
        );
      } catch (_) {}
      res.json(populated);
    } catch (err) {
      res.status(500).json({ message: err.message });
    }
  };
}

exports.updatePosLoanAccountOpen = makeMilestoneHandler({ doneField: 'posLoanAccountOpenDone', noteField: 'posLoanAccountOpenNote', statusLabel: 'pos_loan_account_open_done', notifTitle: 'Account Open Completed', notifVerb: 'Account Open completed' });
exports.updateCarLoanRegistration = makeMilestoneHandler({ doneField: 'carLoanRegistrationDone', noteField: 'carLoanRegistrationNote', statusLabel: 'car_loan_registration_done', notifTitle: 'Car Registration Completed', notifVerb: 'Car Registration completed' });
exports.updateMortgageNewDocs = makeMilestoneHandler({ doneField: 'mortgageNewDocsDone', noteField: 'mortgageNewDocsNote', statusLabel: 'mortgage_new_docs_done', notifTitle: 'Property Mortgage Docs Completed', notifVerb: 'Property Mortgage Docs completed' });
exports.updateMortgageNewEvaluation = makeMilestoneHandler({ doneField: 'mortgageNewEvaluationDone', noteField: 'mortgageNewEvaluationNote', statusLabel: 'mortgage_new_evaluation_done', notifTitle: 'Evaluation Completed', notifVerb: 'Evaluation completed' });
exports.updateMortgageNewRegistration = makeMilestoneHandler({ doneField: 'mortgageNewRegistrationDone', noteField: 'mortgageNewRegistrationNote', statusLabel: 'mortgage_new_registration_done', notifTitle: 'Property Registration Completed', notifVerb: 'Property Registration completed' });
exports.updateMortgageBuyoutDocs = makeMilestoneHandler({ doneField: 'mortgageBuyoutDocsDone', noteField: 'mortgageBuyoutDocsNote', statusLabel: 'mortgage_buyout_docs_done', notifTitle: 'Property Mortgage Docs Completed', notifVerb: 'Property Mortgage Docs completed' });
exports.updateMortgageBuyoutEvaluation = makeMilestoneHandler({ doneField: 'mortgageBuyoutEvaluationDone', noteField: 'mortgageBuyoutEvaluationNote', statusLabel: 'mortgage_buyout_evaluation_done', notifTitle: 'Evaluation Completed', notifVerb: 'Evaluation completed' });
exports.updateMortgageBuyoutLl = makeMilestoneHandler({ doneField: 'mortgageBuyoutLlDone', noteField: 'mortgageBuyoutLlNote', statusLabel: 'mortgage_buyout_ll_done', notifTitle: 'LL Completed', notifVerb: 'LL completed' });
exports.updateMortgageBuyoutMc = makeMilestoneHandler({ doneField: 'mortgageBuyoutMcDone', noteField: 'mortgageBuyoutMcNote', statusLabel: 'mortgage_buyout_mc_done', notifTitle: 'MC Completed', notifVerb: 'MC completed' });
exports.updateMortgageBuyoutCl = makeMilestoneHandler({ doneField: 'mortgageBuyoutClDone', noteField: 'mortgageBuyoutClNote', statusLabel: 'mortgage_buyout_cl_done', notifTitle: 'CL Completed', notifVerb: 'CL completed' });
exports.updateMortgageBuyoutRegistration = makeMilestoneHandler({ doneField: 'mortgageBuyoutRegistrationDone', noteField: 'mortgageBuyoutRegistrationNote', statusLabel: 'mortgage_buyout_registration_done', notifTitle: 'Property Registration Completed', notifVerb: 'Property Registration completed' });
exports.updateBusinessAccountOpen = makeMilestoneHandler({ doneField: 'businessAccountOpenDone', noteField: 'businessAccountOpenNote', statusLabel: 'business_account_open_done', notifTitle: 'Account Open Completed', notifVerb: 'Account Open completed' });
exports.updateBusinessAccountFundCredited = makeMilestoneHandler({ doneField: 'businessAccountFundCreditedDone', noteField: 'businessAccountFundCreditedNote', statusLabel: 'business_account_fund_credited_done', notifTitle: 'Fund Credited Completed', notifVerb: 'Fund Credited completed' });
exports.updateCurrentAccountOpen = makeMilestoneHandler({ doneField: 'currentAccountOpenDone', noteField: 'currentAccountOpenNote', statusLabel: 'current_account_open_done', notifTitle: 'Account Open Completed', notifVerb: 'Account Open completed' });
exports.updateCurrentAccountSalaryCredited = makeMilestoneHandler({ doneField: 'currentAccountSalaryCreditedDone', noteField: 'currentAccountSalaryCreditedNote', statusLabel: 'current_account_salary_credited_done', notifTitle: 'Salary Credited Completed', notifVerb: 'Salary Credited completed' });
exports.updateSavingsAccountOpen = makeMilestoneHandler({ doneField: 'savingsAccountOpenDone', noteField: 'savingsAccountOpenNote', statusLabel: 'savings_account_open_done', notifTitle: 'Account Open Completed', notifVerb: 'Account Open completed' });
exports.updateSavingsFundCredited = makeMilestoneHandler({ doneField: 'savingsFundCreditedDone', noteField: 'savingsFundCreditedNote', statusLabel: 'savings_fund_credited_done', notifTitle: 'Fund Credited Completed', notifVerb: 'Fund Credited completed' });

/**
 * PATCH /api/leads/:id/agent-commission  (admin)
 * Admin sets how much commission the agent receives.
 * Body: { agentCommissionType: 'percentage'|'fixed', agentCommissionValue: number }
 */
exports.setAgentCommission = async (req, res) => {
  try {
    const { agentCommissionType, agentCommissionValue } = req.body;
    if (!agentCommissionType || agentCommissionValue == null) {
      return res.status(400).json({ message: 'agentCommissionType and agentCommissionValue are required' });
    }
    if (!['percentage', 'fixed'].includes(agentCommissionType)) {
      return res.status(400).json({ message: 'agentCommissionType must be percentage or fixed' });
    }

    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (hasPaidPart(lead)) return res.status(400).json({ message: PAID_PART_MESSAGE });
    if (lead.smallAgency) {
      return res.status(400).json({ message: 'This lead is paid by the amounts of its small agency. Change them in Rates, then use "Apply current amounts".' });
    }
    if (lead.status !== 'approved') {
      return res.status(400).json({ message: 'Agent commission can only be adjusted before disbursement (approved stage only)' });
    }

    lead.agentCommissionType = agentCommissionType;
    lead.agentCommissionValue = agentCommissionValue;

    if (agentCommissionType === 'percentage') {
      lead.commission = (lead.grossCommission * agentCommissionValue) / 100;
    } else {
      lead.commission = agentCommissionValue;
    }

    if (lead.commissionStatus === 'none') lead.commissionStatus = 'pending';
    await lead.save();

    const populated = await lead.populate(POPULATE_FIELDS);
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/apply-agency-rate  (super admin)
 * A small agency's lead was sent with a wrong amount: gives it the agency's
 * amounts of today. Only while nothing was paid for it.
 */
exports.applyAgencyRate = async (req, res) => {
  try {
    const lead = watchMoney(await Lead.findById(req.params.id));
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (!isSmallAgencyLead(lead)) return res.status(400).json({ message: 'This is not a lead of a small agency with a product' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (hasPaidPart(lead)) return res.status(400).json({ message: PAID_PART_MESSAGE });
    if (lead.status === 'draft') return res.status(400).json({ message: 'The amounts are fixed when the lead is sent' });
    if (lead.status === 'rejected') return res.status(400).json({ message: 'This lead was rejected, so nothing is due for it' });

    lead.smallAgencyRate = undefined;
    await refreshRate(lead);
    applyAmounts(lead, await commissionService.resolveCommissions(lead));
    // Seen by the agent too, so no amounts here.
    lead.statusHistory.push({ status: 'reward_updated', note: 'Current amounts applied', changedBy: req.user._id, changedAt: new Date() });
    await saveMoneyAndTell(lead, req.user._id);

    res.json(await lead.populate(POPULATE_FIELDS));
  } catch (err) {
    if (await readAgain(err, exports.applyAgencyRate, req, res)) return;
    res.status(500).json({ message: err.message });
  }
};

// The hold must still be what was read: a rejection takes it away.
const activeHold = (lead) => ({ holdReleased: { $ne: true }, holdAmount: lead.holdAmount, status: { $ne: 'rejected' } });

// The commission must still be what was read: it can be corrected meanwhile.
const sameCommission = (lead) => (lead.commission > 0 ? { commission: lead.commission } : {});

// A small agency may get more than the bank pays. The processing agency's wallet
// never pays more than that: MySilah covers the rest.
const fromWallet = (lead, net) => (lead.smallAgency ? Math.min(net, Math.max(0, lead.grossCommission || 0)) : net);

// Notification tail for the part of a payout that repaid a clawback debt.
const recoveredNote = (deducted) =>
  (deducted > 0 ? ` · AED ${Number(deducted).toLocaleString()} clawback recovered` : '');

// Why a guarded payout write (payOnLead) did not land: the lead was clawed back
// after we read it, or someone else already paid it.
const payoutMissMessage = async (leadId, notReady) =>
  ((await Lead.exists({ _id: leadId, clawedBackAt: { $ne: null } })) ? CLAWED_BACK_MESSAGE : notReady);

// One "Commission Paid" notification per agent for a bulk payout. `paid` is
// [{ lead, deducted, sent, hold }]; the total is what the agent was actually
// sent (net of the hold and the clawback debt), like markCommissionPaid's message.
const notifyAgentsPaid = async (paid, actorId) => {
  try {
    const agentMap = {};
    for (const { lead: l, deducted, sent, hold = 0 } of paid) {
      if (!(l.commission > 0)) continue; // nothing was due to the agent
      const id = String(l.agent);
      if (!agentMap[id]) agentMap[id] = { count: 0, total: 0, deducted: 0, hold: 0 };
      agentMap[id].count += 1;
      agentMap[id].total += sent;
      agentMap[id].deducted += deducted;
      agentMap[id].hold += hold;
    }
    await Promise.all(
      Object.entries(agentMap).map(([agentId, { count, total, deducted, hold }]) =>
        createAndEmit(
          [agentId],
          {
            type: 'commission_paid',
            title: 'Commission Paid',
            body: `${count} commission(s) paid — AED ${Number(total).toLocaleString()} total`
              + (hold > 0 ? ` · AED ${Number(hold).toLocaleString()} on hold` : '')
              + recoveredNote(deducted),
            noCoordinatorCopy: true,
          },
          actorId,
        )
      )
    );
  } catch (_) {}
};

// Tells the agency what an admin payout took from its wallet and what is left;
// a wallet below 0 also asks for a top-up. Wallet money: no Coordinator copy.
const notifyAgencyWalletUsed = async (agencyId, { amount, count, label, balance }, actorId) => {
  if (!Number.isFinite(Number(balance))) return;
  try {
    const fmt = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 2 });
    const minus = Number(balance) < 0;
    await createAndEmit(
      [String(agencyId)],
      {
        type: 'bucket_request',
        title: minus ? 'Wallet in Minus' : 'Wallet Used for Payout',
        body: `AED ${fmt(amount)} taken from your wallet for ${count} lead${count === 1 ? '' : 's'} (${label}). Wallet balance: AED ${fmt(balance)}`
          + (minus ? '. Please top up your wallet.' : ''),
        noCoordinatorCopy: true,
      },
      actorId,
    );
  } catch (_) {}
};

/**
 * POST /api/leads/:id/mark-paid  (admin)
 * Sends payout to agent and records a snapshot in payoutHistory. The payout
 * first repays the agent's clawback debt (clawbackDeducted on the entry).
 */
exports.markCommissionPaid = async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (lead.commissionStatus !== 'payable') {
      return res.status(400).json({ message: 'Commission is not payable' });
    }
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    // Hold amount: credit card only, based on holdPct from request
    const holdPct = Math.min(100, Math.max(0, Number(req.body.holdPct) || 0));
    let holdAmount = 0;
    if (lead.productType === 'credit_card' && holdPct > 0) {
      holdAmount = Math.round(lead.commission * holdPct / 100);
      const card = await CardProduct.findById(lead.cardProduct).select('clawbackMonths clawbackDays');
      const clawbackDays = card?.clawbackDays || (card?.clawbackMonths ? card.clawbackMonths * 30 : 90);
      if (clawbackDays > 0) {
        const until = new Date(now);
        until.setDate(until.getDate() + clawbackDays);
        lead.clawbackUntil = until;
      }
      lead.holdAmount = holdAmount;
    }

    const paid = await payOnLead(lead, {
      to: lead.agent,
      net: (lead.commission || 0) - holdAmount,
      expect: { commissionStatus: 'payable', ...sameCommission(lead) },
      write: ({ deducted, sent }) => {
        lead.payoutHistory.push({ amount: sent, clawbackDeducted: deducted, sentAt: now, sentBy: req.user._id, month });
        lead.commissionStatus = 'paid';
        lead.commissionPaidAt = now;
      },
    });
    if (!paid) return res.status(400).json({ message: await payoutMissMessage(lead._id, 'Commission is not payable') });
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      const body = (holdAmount > 0
        ? `${lead.customerName} — AED ${Number(paid.sent).toLocaleString()} paid · AED ${Number(holdAmount).toLocaleString()} on hold`
        : `${lead.customerName} — AED ${Number(paid.sent).toLocaleString()} commission paid`) + recoveredNote(paid.deducted);
      await createAndEmit(
        [String(populated.agent?._id || populated.agent)],
        { type: 'commission_paid', title: 'Commission Paid', body, lead: lead._id, noCoordinatorCopy: true },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/:id/mark-agency-override-paid  (admin)
 * Pays out the referral-model agency's override commission (the extra AED
 * on top of its agent's own payout — see commission.service.js). Separate
 * from markCommissionPaid, which pays the agent.
 */
exports.markAgencyOverridePaid = async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (lead.agencyOverrideStatus !== 'pending') {
      return res.status(400).json({ message: 'Agency override is not pending payment' });
    }

    // The override first repays the recipient's clawback debt.
    const paid = await payOnLead(lead, {
      to: lead.agencyOverrideAgency,
      net: lead.agencyOverrideAmount || 0,
      // The amount too: a loan amount corrected meanwhile changes the share.
      expect: { agencyOverrideStatus: 'pending', agencyOverrideAmount: lead.agencyOverrideAmount },
      write: ({ deducted }) => {
        lead.agencyOverrideStatus = 'paid';
        lead.agencyOverridePaidAt = new Date();
        lead.agencyOverrideClawbackDeducted = deducted;
      },
    });
    if (!paid) return res.status(400).json({ message: await payoutMissMessage(lead._id, 'Agency override is not pending payment') });
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      await createAndEmit(
        [String(populated.agencyOverrideAgency?._id || populated.agencyOverrideAgency)],
        {
          type: 'commission_paid',
          title: 'Referral Bonus Paid',
          body: `${lead.customerName} — AED ${Number(paid.sent).toLocaleString()} referral bonus paid${recoveredNote(paid.deducted)}`,
          lead: leadLinkFor(lead, lead.agencyOverrideAgency),
          noCoordinatorCopy: true,
        },
        req.user._id,
      );
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/holds  (admin)
 * List all credit-card leads with an active (unreleased) hold amount.
 */
exports.listHolds = async (req, res) => {
  try {
    const leads = await Lead.find({ holdAmount: { $gt: 0 }, holdReleased: { $ne: true }, productType: 'credit_card' })
      .populate(ADMIN_HOLD_POPULATE)
      .sort({ commissionPaidAt: -1 });
    res.json(leads);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/bulk-release-holds  (admin)
 * Body: { leadIds?: string[] }  — omit to release all active holds.
 */
exports.bulkReleaseHolds = async (req, res) => {
  try {
    const { leadIds } = req.body;
    const query = { holdAmount: { $gt: 0 }, holdReleased: { $ne: true }, clawedBackAt: null };
    if (leadIds && leadIds.length) query._id = { $in: leadIds };

    const leads = await Lead.find(query);
    if (!leads.length) return res.json({ count: 0, message: 'No active holds found' });

    const now = new Date();
    // One lead at a time: each release first repays the agent's clawback debt,
    // re-read per lead so a debt is never taken twice. A lead clawed back (or
    // released) meanwhile is skipped.
    const released = [];
    for (const lead of leads) {
      const split = await payOnLead(lead, {
        to: lead.agent,
        net: lead.holdAmount,
        expect: activeHold(lead),
        write: ({ deducted }) => {
          lead.holdReleased = true;
          lead.holdReleasedAt = now;
          lead.holdClawbackDeducted = deducted;
        },
      });
      if (split) released.push({ lead, ...split });
    }

    // Notify each affected agent
    await Promise.allSettled(
      released.map(({ lead, deducted, sent }) =>
        createAndEmit(
          [String(lead.agent)],
          {
            type: 'hold_released',
            title: 'Hold Released',
            body: `${lead.customerName} — AED ${Number(sent).toLocaleString()} hold released${recoveredNote(deducted)}`,
            lead: lead._id,
            noCoordinatorCopy: true,
          },
          req.user._id,
        )
      )
    );

    res.json({ count: released.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/:id/release-hold  (admin)
 * Release the held amount back to the agent.
 */
exports.releaseHold = async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });
    if (!lead.holdAmount || lead.holdReleased) return res.status(400).json({ message: 'No active hold on this lead' });

    // The released hold first repays the agent's clawback debt.
    const paid = await payOnLead(lead, {
      to: lead.agent,
      net: lead.holdAmount,
      expect: activeHold(lead),
      write: ({ deducted }) => {
        lead.holdReleased = true;
        lead.holdReleasedAt = new Date();
        lead.holdClawbackDeducted = deducted;
      },
    });
    if (!paid) return res.status(400).json({ message: await payoutMissMessage(lead._id, 'No active hold on this lead') });

    try {
      await createAndEmit(
        [String(lead.agent)],
        {
          type: 'hold_released',
          title: 'Hold Released',
          body: `${lead.customerName} — AED ${Number(paid.sent).toLocaleString()} hold released${recoveredNote(paid.deducted)}`,
          lead: lead._id,
          noCoordinatorCopy: true,
        },
        req.user._id,
      );
    } catch (_) {}

    const populated = await lead.populate(POPULATE_FIELDS);
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/receipt  (agency)
 * Agency attaches a disbursement receipt reference to a disbursed lead.
 */
exports.addDisbursementReceipt = async (req, res) => {
  try {
    const lead = await Lead.findOne({ _id: req.params.id, agency: req.user._id });
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (lead.status !== 'disbursed') {
      return res.status(400).json({ message: 'Receipt can only be added to disbursed leads' });
    }

    const { receipt } = req.body;
    const hasFile = !!req.file;
    if (!receipt && !hasFile) {
      return res.status(400).json({ message: 'Provide a reference number or upload a file' });
    }

    if (receipt) lead.disbursementReceipt = String(receipt).trim();
    if (hasFile) lead.disbursementReceiptFile = getFilename(req.file);
    lead.disbursementReceiptAt = new Date();
    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/bulk-mark-paid  (admin)
 * Body: { leadIds?: string[] }  — omit for all payable leads
 */
exports.bulkMarkPaid = async (req, res) => {
  try {
    const { leadIds, holdPct: rawHoldPct } = req.body;
    const holdPct = Math.min(100, Math.max(0, Number(rawHoldPct) || 0));

    const filter = leadIds?.length
      ? { _id: { $in: leadIds }, commissionStatus: 'payable', clawedBackAt: null }
      : { commissionStatus: 'payable', clawedBackAt: null };
    const leads = await Lead.find(filter);
    if (!leads.length) return res.status(400).json({ message: 'No payable leads found' });
    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    // Pre-fetch clawbackMonths from card products (only needed if holdPct > 0)
    let cardClawbackMap = {};
    if (holdPct > 0) {
      const cardIds = [...new Set(leads.filter((l) => l.productType === 'credit_card' && l.cardProduct).map((l) => String(l.cardProduct)))];
      const cards = await CardProduct.find({ _id: { $in: cardIds } }).select('clawbackMonths clawbackDays');
      cardClawbackMap = Object.fromEntries(cards.map((c) => [String(c._id), c.clawbackDays || (c.clawbackMonths ? c.clawbackMonths * 30 : 90)]));
    }

    // One lead at a time (not Promise.all): each payout first repays the agent's
    // clawback debt, re-read per lead so a debt is never taken twice. A lead
    // clawed back (or paid) meanwhile is skipped.
    const paid = [];
    for (const lead of leads) {
      let holdAmount = 0;
      if (lead.productType === 'credit_card' && holdPct > 0) {
        holdAmount = Math.round(lead.commission * holdPct / 100);
        const clawbackDays = cardClawbackMap[String(lead.cardProduct)] || 90;
        if (clawbackDays > 0) {
          const until = new Date(now);
          until.setDate(until.getDate() + clawbackDays);
          lead.clawbackUntil = until;
        }
        lead.holdAmount = holdAmount;
      }
      const split = await payOnLead(lead, {
        to: lead.agent,
        net: (lead.commission || 0) - holdAmount,
        expect: { commissionStatus: 'payable', ...sameCommission(lead) },
        write: ({ deducted, sent }) => {
          lead.payoutHistory.push({ amount: sent, clawbackDeducted: deducted, sentAt: now, sentBy: req.user._id, month });
          lead.commissionStatus = 'paid';
          lead.commissionPaidAt = now;
        },
      });
      if (split) paid.push({ lead, ...split, hold: holdAmount });
    }
    await notifyAgentsPaid(paid, req.user._id);
    res.json({ count: paid.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/pay-from-bucket-agent  (admin)
 * Pays selected 'payable' leads to agents, funding the net payout from the
 * leads' agency's bucket balance instead of it being a plain admin payout.
 * All selected leads must belong to the same agency.
 * Body: { leadIds: string[], holdPct?: number }
 */
exports.payFromBucketAgent = async (req, res) => {
  try {
    const { leadIds, holdPct: rawHoldPct } = req.body;
    if (!Array.isArray(leadIds) || !leadIds.length)
      return res.status(400).json({ message: 'Select at least one lead' });
    const holdPct = Math.min(100, Math.max(0, Number(rawHoldPct) || 0));

    const leads = await Lead.find({ _id: { $in: leadIds }, commissionStatus: 'payable', clawedBackAt: null });
    if (leads.length !== leadIds.length)
      return res.status(400).json({ message: 'Some leads not found or already paid' });

    const agencyIds = [...new Set(leads.map((l) => String(l.agency)))];
    if (agencyIds.length !== 1)
      return res.status(400).json({ message: 'Select leads from one agency at a time' });

    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    let cardClawbackMap = {};
    if (holdPct > 0) {
      const cardIds = [...new Set(leads.filter((l) => l.productType === 'credit_card' && l.cardProduct).map((l) => String(l.cardProduct)))];
      const cards = await CardProduct.find({ _id: { $in: cardIds } }).select('clawbackMonths clawbackDays');
      cardClawbackMap = Object.fromEntries(cards.map((c) => [String(c._id), c.clawbackDays || (c.clawbackMonths ? c.clawbackMonths * 30 : 90)]));
    }

    const holdAmounts = {};
    leads.forEach((lead) => {
      let holdAmount = 0;
      if (lead.productType === 'credit_card' && holdPct > 0) {
        holdAmount = Math.round(lead.commission * holdPct / 100);
      }
      holdAmounts[String(lead._id)] = holdAmount;
    });

    const agency = await User.findById(agencyIds[0]);
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    // The bucket pays first ($inc). Admin may take it below 0 (the agency
    // owes the minus, as before the clawback work). $inc, not
    // read-then-save: a clawback refund ($inc) that lands meanwhile is kept.
    const toCharge = toFils(leads.reduce((sum, l) => sum + fromWallet(l, (l.commission || 0) - holdAmounts[String(l._id)]), 0));
    let charged = await creditWallet(agencyIds[0], 0, { debit: toCharge, allowMinus: true });
    if (!charged) return res.status(400).json({ message: NOT_ENOUGH_IN_WALLET });

    // One lead at a time: the agent's payout first repays their clawback debt
    // (re-read per lead). The bucket still pays the full net, as before (for a
    // small agency's lead at most the bank commission, see fromWallet); the
    // deducted part is MySilah's. A lead clawed back meanwhile is skipped and
    // its net goes back to the bucket (so does the rest when a write fails).
    const paid = [];
    let netTotal = 0;
    try {
      for (const lead of leads) {
        const holdAmount = holdAmounts[String(lead._id)];
        if (lead.productType === 'credit_card' && holdAmount > 0) {
          const clawbackDays = cardClawbackMap[String(lead.cardProduct)] || 90;
          if (clawbackDays > 0) {
            const until = new Date(now);
            until.setDate(until.getDate() + clawbackDays);
            lead.clawbackUntil = until;
          }
          lead.holdAmount = holdAmount;
        }
        const net = (lead.commission || 0) - holdAmount;
        const split = await payOnLead(lead, {
          to: lead.agent,
          net,
          expect: { commissionStatus: 'payable', ...sameCommission(lead) },
          write: ({ deducted, sent }) => {
            lead.payoutHistory.push({ amount: sent, clawbackDeducted: deducted, sentAt: now, sentBy: req.user._id, month, note: 'Funded from agency bucket' });
            lead.commissionStatus = 'paid';
            lead.commissionPaidAt = now;
          },
        });
        if (!split) continue;
        paid.push({ lead, ...split, hold: holdAmount });
        netTotal += fromWallet(lead, net);
      }
    } catch (err) {
      await giveBackToWallet(agencyIds[0], toFils(toCharge - netTotal));
      throw err;
    }
    const used = toFils(netTotal);
    if (used < toCharge) charged = await giveBackToWallet(agencyIds[0], toFils(toCharge - used));
    if (!paid.length) return res.status(400).json({ message: 'Some leads not found or already paid' });

    await AgencyPayout.create({
      agency: agencyIds[0],
      leads: paid.map(({ lead }) => lead._id),
      totalSelected: used,
      amountPaid: 0,
      bucketUsed: used,
      bucketAdded: 0,
      receiptNote: 'Agent payout funded from bucket (admin)',
    });

    await notifyAgentsPaid(paid, req.user._id);
    await notifyAgencyWalletUsed(agencyIds[0], { amount: used, count: paid.length, label: 'agent payout', balance: charged?.bucketBalance }, req.user._id);

    res.json({ count: paid.length, bucketBalance: charged?.bucketBalance });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/pay-from-bucket-full  (admin)
 * Full settlement in one shot: the agency never actually paid admin for these
 * disbursed leads, but admin funds BOTH the agency's debt and the agent's
 * payout straight from that agency's bucket balance. Deducts the full
 * grossCommission (not just the agent's cut) from the agency's bucket.
 * All selected leads must belong to the same agency.
 * Body: { leadIds: string[], holdPct?: number }
 */
exports.payFromBucketFull = async (req, res) => {
  try {
    const { leadIds, holdPct: rawHoldPct } = req.body;
    if (!Array.isArray(leadIds) || !leadIds.length)
      return res.status(400).json({ message: 'Select at least one lead' });
    const holdPct = Math.min(100, Math.max(0, Number(rawHoldPct) || 0));

    const leads = await Lead.find({
      _id: { $in: leadIds },
      status: 'disbursed',
      agencyPaymentStatus: 'pending',
      commissionStatus: { $in: ['pending', 'none'] },
      // An agent amount of 0 is fine when a partner has a share on the lead.
      $or: [{ commission: { $gt: 0 } }, { agencyOverrideAmount: { $gt: 0 } }],
      clawedBackAt: null,
    });
    if (leads.length !== leadIds.length)
      return res.status(400).json({ message: 'Some leads not found or already received/paid' });

    const agencyIds = [...new Set(leads.map((l) => String(l.agency)))];
    if (agencyIds.length !== 1)
      return res.status(400).json({ message: 'Select leads from one agency at a time' });

    const now = new Date();
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;

    let cardClawbackMap = {};
    if (holdPct > 0) {
      const cardIds = [...new Set(leads.filter((l) => l.productType === 'credit_card' && l.cardProduct).map((l) => String(l.cardProduct)))];
      const cards = await CardProduct.find({ _id: { $in: cardIds } }).select('clawbackMonths clawbackDays');
      cardClawbackMap = Object.fromEntries(cards.map((c) => [String(c._id), c.clawbackDays || (c.clawbackMonths ? c.clawbackMonths * 30 : 90)]));
    }

    const holdAmounts = {};
    leads.forEach((lead) => {
      let holdAmount = 0;
      if (lead.productType === 'credit_card' && holdPct > 0) {
        holdAmount = Math.round(lead.commission * holdPct / 100);
      }
      holdAmounts[String(lead._id)] = holdAmount;
    });

    const agency = await User.findById(agencyIds[0]);
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    // The bucket pays first ($inc). Admin may take it below 0 (the agency
    // owes the minus, as before the clawback work). $inc, not
    // read-then-save: a clawback refund ($inc) that lands meanwhile is kept.
    const toCharge = toFils(leads.reduce((sum, l) => sum + (l.grossCommission || 0), 0));
    let charged = await creditWallet(agencyIds[0], 0, { debit: toCharge, allowMinus: true });
    if (!charged) return res.status(400).json({ message: NOT_ENOUGH_IN_WALLET });

    // One lead at a time: the agent's payout first repays their clawback debt
    // (re-read per lead). The bucket still pays the full gross, as before; the
    // deducted part is MySilah's. A lead clawed back meanwhile is skipped and
    // its gross goes back to the bucket (so does the rest when a write fails).
    const paid = [];
    let grossTotal = 0;
    try {
      for (const lead of leads) {
        const holdAmount = holdAmounts[String(lead._id)];
        if (lead.productType === 'credit_card' && holdAmount > 0) {
          const clawbackDays = cardClawbackMap[String(lead.cardProduct)] || 90;
          if (clawbackDays > 0) {
            const until = new Date(now);
            until.setDate(until.getDate() + clawbackDays);
            lead.clawbackUntil = until;
          }
          lead.holdAmount = holdAmount;
        }
        const split = await payOnLead(lead, {
          to: lead.agent,
          net: (lead.commission || 0) - holdAmount,
          expect: { commissionStatus: { $in: ['pending', 'none'] }, agencyPaymentStatus: 'pending', ...sameCommission(lead) },
          write: ({ deducted, sent }) => {
            lead.agencyPaymentStatus = 'received';
            lead.agencyPaymentReceivedAt = now;
            lead.agencyPaymentNote = 'Paid via bucket (admin) — full settlement';
            lead.payoutHistory.push({ amount: sent, clawbackDeducted: deducted, sentAt: now, sentBy: req.user._id, month, note: 'Funded from agency bucket — full settlement' });
            lead.commissionStatus = 'paid';
            lead.commissionPaidAt = now;
          },
        });
        if (!split) continue;
        paid.push({ lead, ...split, hold: holdAmount });
        grossTotal += lead.grossCommission || 0;
      }
    } catch (err) {
      await giveBackToWallet(agencyIds[0], toFils(toCharge - grossTotal));
      throw err;
    }
    const used = toFils(grossTotal);
    if (used < toCharge) charged = await giveBackToWallet(agencyIds[0], toFils(toCharge - used));
    if (!paid.length) return res.status(400).json({ message: 'Some leads not found or already received/paid' });

    await AgencyPayout.create({
      agency: agencyIds[0],
      leads: paid.map(({ lead }) => lead._id),
      totalSelected: used,
      amountPaid: 0,
      bucketUsed: used,
      bucketAdded: 0,
      receiptNote: 'Full settlement (agency debt + agent payout) funded from bucket (admin)',
    });

    await notifyAgentsPaid(paid, req.user._id);
    await notifyAgencyWalletUsed(agencyIds[0], { amount: used, count: paid.length, label: 'full settlement', balance: charged?.bucketBalance }, req.user._id);

    res.json({ count: paid.length, bucketBalance: charged?.bucketBalance });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/bulk-mark-received  (admin)
 * Body: { leadIds?: string[], note?: string }
 * Marks gross commission as received from agency.
 */
exports.bulkMarkReceived = async (req, res) => {
  try {
    const { leadIds, note } = req.body;
    if (!leadIds?.length) return res.status(400).json({ message: 'leadIds are required' });
    const filter = { _id: { $in: leadIds }, agencyPaymentStatus: 'agency_paid' };
    const receivedAt = new Date();
    const result = await Lead.updateMany(filter, {
      agencyPaymentStatus: 'received',
      agencyPaymentReceivedAt: receivedAt,
      ...(note ? { agencyPaymentNote: note.trim() } : {}),
    });
    // Only the leads this call moved to received (stamped with receivedAt): a
    // selected lead that was not awaiting confirmation is left as it is.
    const receivedLeads = result.modifiedCount
      ? await Lead.find({ _id: { $in: leadIds }, agencyPaymentStatus: 'received', agencyPaymentReceivedAt: receivedAt })
        .select('customerName agency agent commission')
        .lean()
      : [];
    const receivedIds = receivedLeads.map((l) => l._id);
    // Flip commissionStatus → payable so admin can now pay out to agents.
    // Handle both 'pending' and 'none' (legacy leads disbursed before commission tracking).
    if (receivedIds.length) {
      const receivedFilter = { _id: { $in: receivedIds }, commissionStatus: { $in: ['pending', 'none'] }, commission: { $gt: 0 } };
      await Lead.updateMany(receivedFilter, { commissionStatus: 'payable' });
    }
    try {
      await Promise.all(
        receivedLeads.filter((l) => l.commission > 0).map((l) =>
          createAndEmit(
            [String(l.agency), String(l.agent)],
            {
              type: 'commission_payable',
              title: 'Commission Ready',
              body: `${l.customerName} — AED ${Number(l.commission || 0).toLocaleString()} now payable`,
              lead: l._id,
              // The agent's money: no Coordinator copy.
              noCoordinatorCopy: true,
            },
            req.user._id,
          )
        )
      );
    } catch (_) {}
    res.json({ count: result.modifiedCount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/admin-pay-from-bucket  (admin)
 * Admin marks pending leads as received by drawing straight from the agency's bucket balance.
 * Body: { leadIds: [...] } — all leads must belong to the same agency.
 */
exports.adminPayFromBucket = async (req, res) => {
  try {
    const { leadIds } = req.body;
    if (!Array.isArray(leadIds) || !leadIds.length)
      return res.status(400).json({ message: 'Select at least one lead' });

    const leads = await Lead.find({ _id: { $in: leadIds }, agencyPaymentStatus: 'pending', clawedBackAt: null });
    if (leads.length !== leadIds.length)
      return res.status(400).json({ message: 'Some leads not found or already submitted/received' });

    const agencyIds = [...new Set(leads.map((l) => String(l.agency)))];
    if (agencyIds.length !== 1)
      return res.status(400).json({ message: 'Select leads from one agency at a time' });

    const agency = await User.findById(agencyIds[0]);
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    // The bucket pays first ($inc). Admin may take it below 0 (the agency
    // owes the minus, as before the clawback work). $inc, not
    // read-then-save: a clawback refund ($inc) that lands meanwhile is kept.
    const toCharge = toFils(leads.reduce((sum, l) => sum + (l.grossCommission || 0), 0));
    let charged = await creditWallet(agencyIds[0], 0, { debit: toCharge, allowMinus: true });
    if (!charged) return res.status(400).json({ message: NOT_ENOUGH_IN_WALLET });

    // Same as agencyPayout submitPayout: only leads nobody paid or clawed back
    // since they were read are marked and charged, the rest goes back to the bucket.
    let payment;
    try {
      payment = await markLeadsPaid(leads, {
        agencyPaymentStatus: 'received',
        agencyPaymentReceivedAt: new Date(),
        agencyPaymentNote: 'Paid via bucket (admin)',
      });
    } catch (err) {
      await giveBackToWallet(agencyIds[0], toCharge);
      throw err;
    }
    const { payoutId, paidLeads } = payment;
    const paidIds = paidLeads.map((l) => l._id);
    const total = toFils(paidLeads.reduce((sum, l) => sum + (l.grossCommission || 0), 0));
    if (total < toCharge) charged = await giveBackToWallet(agencyIds[0], toFils(toCharge - total));
    if (!paidLeads.length) {
      return res.status(400).json({ message: NOTHING_PAID_MESSAGE });
    }

    await Lead.updateMany(
      { _id: { $in: paidIds }, clawedBackAt: null, commissionStatus: { $in: ['pending', 'none'] }, commission: { $gt: 0 } },
      { commissionStatus: 'payable' }
    );

    await AgencyPayout.create({
      _id: payoutId,
      agency: agencyIds[0],
      leads: paidIds,
      totalSelected: total,
      amountPaid: 0,
      bucketUsed: total,
      bucketAdded: 0,
      receiptNote: 'Paid via bucket (admin)',
    });

    try {
      await Promise.all(
        paidLeads.filter((l) => l.commission > 0).map((l) =>
          createAndEmit(
            [String(l.agency), String(l.agent)],
            {
              type: 'commission_payable',
              title: 'Commission Ready',
              body: `${l.customerName} — AED ${Number(l.commission || 0).toLocaleString()} now payable`,
              lead: l._id,
              // The agent's money: no Coordinator copy.
              noCoordinatorCopy: true,
            },
            req.user._id,
          )
        )
      );
    } catch (_) {}
    await notifyAgencyWalletUsed(agencyIds[0], { amount: total, count: paidLeads.length, label: 'commission payment', balance: charged?.bucketBalance }, req.user._id);

    res.json({ count: paidLeads.length, bucketBalance: charged?.bucketBalance });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/bulk-receipt  (agency)
 * Body: { leadIds: string[], receipt?: string } + optional file
 */
exports.bulkAddReceipt = async (req, res) => {
  try {
    const { leadIds, receipt } = req.body;
    const hasFile = !!req.file;
    if (!receipt && !hasFile) return res.status(400).json({ message: 'Provide a reference number or upload a file' });
    if (!leadIds?.length) return res.status(400).json({ message: 'Select at least one lead' });
    const ids = Array.isArray(leadIds) ? leadIds : JSON.parse(leadIds);
    const leads = await Lead.find({ _id: { $in: ids }, agency: req.user._id, status: 'disbursed' });
    if (!leads.length) return res.status(404).json({ message: 'No eligible leads found' });
    const now = new Date();
    await Promise.all(leads.map((lead) => {
      if (receipt) lead.disbursementReceipt = String(receipt).trim();
      if (hasFile) lead.disbursementReceiptFile = getFilename(req.file);
      lead.disbursementReceiptAt = now;
      return lead.save();
    }));
    res.json({ count: leads.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/complete-referral  (agent)
 * Fill in product/bank details for a referral lead submitted by a customer.
 */
exports.completeReferral = async (req, res) => {
  try {
    const lead = await Lead.findOne({ _id: req.params.id, agent: req.user._id, isReferral: true });
    if (!lead) return res.status(404).json({ message: 'Referral lead not found' });
    if (lead.productType) return res.status(400).json({ message: 'Lead already completed' });

    const { productType, cardProduct, loanProduct, loanAmount, loanType, customerSalary } = req.body;
    if (!productType) return res.status(400).json({ message: 'Product type required' });
    if (productType === 'credit_card' && !cardProduct) return res.status(400).json({ message: 'Card product required' });
    if (productType === 'loan' && !loanProduct) return res.status(400).json({ message: 'Loan product required' });

    let bank, agency, productDoc;
    if (productType === 'credit_card') {
      productDoc = await CardProduct.findById(cardProduct);
      if (!productDoc) return res.status(404).json({ message: 'Card product not found' });
      const cardMinSalary = commissionService.salaryBelowCardMinimum(productDoc.commissionBrackets, lead.customerSalary || customerSalary);
      if (cardMinSalary != null) return res.status(400).json({ message: `Client salary is below this card's minimum of AED ${cardMinSalary.toLocaleString()}` });
      bank = productDoc.bank;
      agency = productDoc.agency;
    } else {
      productDoc = await LoanProduct.findById(loanProduct);
      if (!productDoc) return res.status(404).json({ message: 'Loan product not found' });
      bank = productDoc.bank;
      agency = productDoc.agency;
    }
    // Salary-based cards (2+ brackets) price off the client's own saved
    // salary — the picked tier only fills it in when none was saved.
    const salaryBased = productType === 'credit_card' && (productDoc.commissionBrackets || []).length > 1;

    lead.productType = productType;
    lead.bank = bank;
    if (agency) lead.agency = agency;
    if (productType === 'credit_card') {
      lead.cardProduct = cardProduct;
    } else {
      lead.loanProduct = loanProduct;
      if (loanAmount) lead.loanAmount = loanAmount;
      // Same fallback as exports.create — cover the categories with exactly
      // one valid loanType so completing a referral never leaves it null.
      lead.loanType = loanType || (['pos_loan', 'auto_loan'].includes(productDoc.loanCategory) ? productDoc.loanCategory : null);
    }
    // Agent's bracket selection determines which commission tier applies — always honour it
    if (customerSalary != null && !(salaryBased && lead.customerSalary)) lead.customerSalary = customerSalary;

    await refreshRate(lead);
    if (productDoc.commissionBrackets?.length) {
      applyAmounts(lead, await commissionService.resolveCommissions(lead));
      if (lead.commission > 0 && lead.commissionStatus === 'none') lead.commissionStatus = 'pending';
    }

    // Auto-assign consent "Sent" and label "New Lead" on completion
    let defConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', label: /^sent$/i, isActive: true });
    if (!defConsent) defConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', isDefault: true, isActive: true });
    if (!defConsent) defConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', isActive: true }).sort({ order: 1, createdAt: 1 });
    if (defConsent && String(lead.consentStatus) !== String(defConsent._id)) {
      lead.consentStatus = defConsent._id;
      lead.consentStatusHistory.push({ consentStatus: defConsent._id, changedBy: req.user._id, changedAt: new Date() });
    }

    let defLabel = await EmployeeStatus.findOne({ statusType: 'lead_label', label: /^new lead$/i, isActive: true });
    if (!defLabel) defLabel = await EmployeeStatus.findOne({ statusType: 'lead_label', isDefault: true, isActive: true });
    if (!defLabel) defLabel = await EmployeeStatus.findOne({ statusType: 'lead_label', isActive: true }).sort({ order: 1, createdAt: 1 });
    if (defLabel) lead.employeeStatus = defLabel._id;

    await lead.save();

    const populated = await Lead.findById(lead._id)
      .populate('bank', 'name')
      .populate('cardProduct', 'name commissionBrackets clawbackDays')
      .populate('loanProduct', 'name')
      .populate('accountProduct', 'name')
      .populate('agent', 'name email')
      .populate('agency', 'name email')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color');

    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/engagement-status  (agent)
 */
exports.updateEngagementStatus = async (req, res) => {
  try {
    const { engagementStatus } = req.body;
    if (!engagementStatus || !Lead.ENGAGEMENT_STATUSES.includes(engagementStatus)) {
      return res.status(400).json({ message: 'Invalid engagement status' });
    }
    const lead = await Lead.findOneAndUpdate(
      { _id: req.params.id, agent: req.user._id },
      { engagementStatus },
      { new: true }
    );
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    res.json(lead);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/reference-no  (agent, agency, or agency employee — only a lead this person can open)
 */
exports.updateReferenceNo = async (req, res) => {
  try {
    const scope = ['agency', 'employee'].includes(req.user.role) ? { agency: resolveAgencyId(req.user) } : { agent: req.user._id };
    // CPV and Sales work on the leads assigned to them only (same rule as getOne).
    if (req.user.role === 'employee' && !['coordinator', 'account'].includes(req.user.employeeType)) {
      scope.$or = ['assignedEmployee', 'assignedCpvEmployee', 'assignedSalesEmployee'].map((field) => ({ [field]: req.user._id }));
    }
    const lead = await Lead.findOne({ _id: req.params.id, ...scope });
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    const referenceNo = (req.body.referenceNo || '').trim();
    if (referenceNo !== (lead.referenceNo || '')) {
      lead.customerDetailsHistory.push({
        field: 'referenceNo',
        from: lead.referenceNo || '',
        to: referenceNo,
        changedBy: req.user._id,
        changedByName: req.user.name || req.user.email,
      });
    }
    lead.referenceNo = referenceNo;
    await lead.save();
    res.json({ referenceNo: lead.referenceNo, customerDetailsHistory: lead.customerDetailsHistory });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Customer box fields editable after submission. Phone and monthly salary are
// deliberately not in this list — they stay as submitted.
const CUSTOMER_DETAIL_FIELDS = ['customerName', 'email', 'referenceNo', 'nationality', 'city', 'visaType', 'companyName', 'jobTitle', 'yearsOfExperience'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/**
 * PATCH /api/leads/:id/customer-details  (Super Admin, Agency Coordinator, assigned CPV/Sales)
 * Body: any subset of CUSTOMER_DETAIL_FIELDS; a blank value clears the field
 * (except customerName, which is required). Every field that actually changes
 * is logged in customerDetailsHistory with its old and new value.
 */
exports.updateCustomerDetails = async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    let allowed = false;
    if (req.user.role === 'admin') {
      allowed = !req.user.adminScope;
    } else if (req.user.role === 'employee' && req.user.employeeType === 'coordinator') {
      allowed = String(lead.agency) === String(resolveAgencyId(req.user));
    } else if (req.user.role === 'employee' && ['cpv', 'sales'].includes(req.user.employeeType)) {
      const empId = String(req.user._id);
      allowed = [lead.assignedEmployee, lead.assignedCpvEmployee, lead.assignedSalesEmployee].some((e) => e && String(e) === empId);
    }
    if (!allowed) return res.status(403).json({ message: 'Forbidden' });

    const updates = {};
    for (const key of CUSTOMER_DETAIL_FIELDS) {
      if (!(key in req.body)) continue;
      const raw = req.body[key];
      if (key === 'yearsOfExperience') {
        if (raw == null || raw === '') { updates[key] = null; continue; }
        const years = Number(raw);
        if (!Number.isFinite(years) || years < 0 || years > 60) {
          return res.status(400).json({ message: 'Experience must be between 0 and 60 years' });
        }
        updates[key] = years;
      } else {
        updates[key] = raw == null ? '' : String(raw).trim();
      }
    }
    if ('customerName' in updates && !updates.customerName) {
      return res.status(400).json({ message: 'Customer name is required' });
    }
    if (updates.email && !EMAIL_RE.test(updates.email)) {
      return res.status(400).json({ message: 'Invalid email' });
    }

    const asText = (v) => (v == null ? '' : String(v));
    const changedByName = req.user.name || req.user.email;
    Object.entries(updates).forEach(([key, value]) => {
      if (asText(lead[key]) === asText(value)) return;
      lead.customerDetailsHistory.push({
        field: key,
        from: asText(lead[key]),
        to: asText(value),
        changedBy: req.user._id,
        changedByName,
      });
      lead[key] = value === '' || value === null ? undefined : value;
    });
    await lead.save();

    const out = { customerDetailsHistory: lead.customerDetailsHistory };
    CUSTOMER_DETAIL_FIELDS.forEach((key) => { out[key] = lead[key] ?? null; });
    res.json(out);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/remarks  (admin, agency, sales employee)
 */
exports.updateRemarks = async (req, res) => {
  try {
    const filter = { _id: req.params.id };
    if (req.user.role === 'agency') filter.agency = req.user._id;
    if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        filter.agency = req.user.agency;
      } else {
        const empId = req.user._id;
        filter.$or = [{ assignedEmployee: empId }, { assignedSalesEmployee: empId }];
      }
    }
    const lead = await Lead.findOne(filter);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    lead.remarks = (req.body.remarks || '').trim();
    await lead.save();
    res.json({ remarks: lead.remarks });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/:id/documents  (agent own lead, agency own lead, admin any)
 * Appends uploaded files to the lead's documents array.
 */
exports.addDocuments = async (req, res) => {
  try {
    const files = req.files || [];
    if (!files.length) {
      return res.status(400).json({ message: 'At least one document is required' });
    }

    const filter = { _id: req.params.id };
    if (req.user.role === 'agent')  filter.agent  = req.user._id;
    if (req.user.role === 'agency') filter.agency = req.user._id;
    const lead = await Lead.findOne(filter);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    const label = (req.body.label || '').trim() || undefined;
    const entries = files.map((f) => ({
      filename: getFilename(f),
      originalName: f.originalname,
      ...(label && { label }),
    }));
    lead.documents.push(...entries);
    await lead.save();

    res.json({ documents: lead.documents });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/:id  (admin, agency, agent, employee)
 * Admin: any lead. Agency: only their leads. Agent: only their leads.
 * Employee: only leads assigned to them.
 */
exports.getOne = async (req, res) => {
  try {
    const filter = { _id: req.params.id };
    if (req.user.role === 'agent') {
      // A super agent may also open leads submitted by their sub-agents (redacted below)
      if (req.user.isSuperAgent) filter.$or = [{ agent: req.user._id }, { superAgent: req.user._id, status: { $ne: 'draft' } }];
      else filter.agent = req.user._id;
    }
    if (req.user.role === 'agency') filter.agency = req.user._id;
    if (req.user.role === 'employee') {
      // Coordinator and Account Access both need to open any lead in their
      // agency to view it (reports/payout review) — neither is scoped to
      // leads personally assigned to them like plain CPV/Sales are.
      if (['coordinator', 'account'].includes(req.user.employeeType)) {
        filter.agency = req.user.agency;
      } else {
        const empId = req.user._id;
        filter.$or = [
          { assignedEmployee: empId },
          { assignedCpvEmployee: empId },
          { assignedSalesEmployee: empId },
        ];
      }
    }
    const lead = await Lead.findOne(filter)
      .populate('bank', 'name code hasSpend hasCpv hasActivation')
      .populate('agency', 'name email')
      .populate(req.user.role === 'admin' ? [{ path: 'smallAgency', select: 'name companyName' }, { path: 'agencyOverrideAgency', select: 'name companyName isSuperAgent isSmallAgency' }] : [])
      .populate('agent', 'name email phone')
      .populate({ path: 'cardProduct', select: `name cardType commissionBrackets cashbackCategories cardImage benefits feesEligibility keyFeatures additionalBenefits${req.user.role === 'agency' ? ' clawbackDays clawbackMonths' : ''}`, populate: { path: 'cashbackCategories.category', select: 'name' } })
      .populate('loanProduct', 'name loanCategory commissionBrackets benefits feesEligibility minSalary maxLoanAmount maxTenure interestRateRange')
      .populate('accountProduct', 'name accountCategory commissionBrackets benefits feesEligibility')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color')
      .populate('assignedEmployee', 'name email')
      .populate('assignedCpvEmployee', 'name email employeeType')
      .populate('assignedSalesEmployee', 'name email employeeType')
      .populate('payoutHistory.sentBy', 'name email')
      .populate('statusHistory.changedBy', 'name email')
      .populate('productHistory.changedBy', 'name email')
      .populate('leadNotes.author', 'name email employeeId')
      .populate('consentStatusHistory.changedBy', 'name email role')
      .populate('consentStatusHistory.consentStatus', 'label color');
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    if (req.user.isSuperAgent && String(lead.agent?._id || lead.agent) !== String(req.user._id)) {
      return res.json(redactForSuperAgent(lead));
    }
    const out = lead.toObject();
    // Account Access's whole job is payment figures, so it's exempt here —
    // every other employee type (cpv/sales/coordinator) gets commission
    // hidden, matching the same fields redacted on the list endpoint above.
    if (req.user.role === 'employee' && req.user.employeeType !== 'account') {
      delete out.commission;
      delete out.grossCommission;
      delete out.commissionStatus;
      delete out.commissionPaidAt;
      delete out.payoutHistory;
      delete out.agentCommissionType;
      delete out.agentCommissionValue;
      delete out.holdClawbackDeducted;
      delete out.agencyOverrideClawbackDeducted;
    }
    if (req.user.role === 'agency') {
      // What the app needs to show the Clawback action. Only the agency's own
      // refund — never the agent's amount (D17).
      const ctx = await clawbackContext(req.user._id, [lead._id]);
      out.clawback = clawbackInfo(lead, req.user._id, new Date(), ctx(lead));
    }
    res.json(out);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/leads/:id/assign-employee  (agency)
 * Body: { employeeId }
 * Assigns an employee (who belongs to this agency) to the lead.
 */
exports.assignEmployee = async (req, res) => {
  try {
    const { employeeId, type } = req.body; // type: 'cpv' | 'sales' | undefined (legacy)
    const agencyId = resolveAgencyId(req.user);

    const lead = await Lead.findOne({ _id: req.params.id, agency: agencyId });
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    if (employeeId) {
      const employee = await User.findOne({ _id: employeeId, role: 'employee', agency: agencyId });
      if (!employee) return res.status(404).json({ message: 'Employee not found or does not belong to your agency' });
    }

    if (type === 'cpv') {
      lead.assignedCpvEmployee = employeeId || undefined;
    } else if (type === 'sales') {
      lead.assignedSalesEmployee = employeeId || undefined;
    } else {
      lead.assignedEmployee = employeeId || undefined;
    }

    // Auto-advance status to 'assigned' when any employee is assigned
    if (employeeId && ['submitted', 'under_review'].includes(lead.status)) {
      lead.status = 'assigned';
      lead.statusHistory.push({ status: 'assigned', note: 'Employee assigned', changedBy: req.user._id, changedAt: new Date() });
    }

    await lead.save();
    const populated = await lead.populate(POPULATE_FIELDS);
    try {
      if (employeeId) {
        const adminIds = await getAdminIds();
        const typeLabel = type === 'cpv' ? 'CPV' : type === 'sales' ? 'Sales' : 'employee';
        const empName = type === 'cpv'
          ? (populated.assignedCpvEmployee?.name || 'employee')
          : type === 'sales'
            ? (populated.assignedSalesEmployee?.name || 'employee')
            : (populated.assignedEmployee?.name || 'employee');
        await createAndEmit(
          [...adminIds, String(populated.agency?._id || populated.agency), String(employeeId)],
          {
            type: 'lead_assigned',
            title: 'Lead Assigned',
            body: `${lead.customerName} assigned to ${empName} (${typeLabel})`,
            lead: lead._id,
          },
          req.user._id,
        );
      }
    } catch (_) {}
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/bulk-assign-employee  (agency)
 * Body: { leadIds: [], employeeId }
 * Bulk-assigns an employee to multiple leads belonging to this agency.
 */
exports.bulkAssignEmployee = async (req, res) => {
  try {
    const { leadIds, employeeId, type } = req.body; // type: 'cpv' | 'sales' | undefined
    if (!leadIds || !Array.isArray(leadIds) || leadIds.length === 0) {
      return res.status(400).json({ message: 'leadIds array is required' });
    }
    const agencyId = resolveAgencyId(req.user);

    if (employeeId) {
      const employee = await User.findOne({ _id: employeeId, role: 'employee', agency: agencyId });
      if (!employee) return res.status(404).json({ message: 'Employee not found or does not belong to your agency' });
    }

    const leads = await Lead.find({ _id: { $in: leadIds }, agency: agencyId });
    await Promise.all(leads.map(async (lead) => {
      if (type === 'cpv') {
        lead.assignedCpvEmployee = employeeId || undefined;
      } else if (type === 'sales') {
        lead.assignedSalesEmployee = employeeId || undefined;
      } else {
        lead.assignedEmployee = employeeId || undefined;
      }
      if (employeeId && ['submitted', 'under_review'].includes(lead.status)) {
        lead.status = 'assigned';
        lead.statusHistory.push({ status: 'assigned', note: 'Employee assigned', changedBy: req.user._id, changedAt: new Date() });
      }
      return lead.save();
    }));
    try {
      if (employeeId && leads.length) {
        const adminIds = await getAdminIds();
        const emp = await User.findById(employeeId).select('name').lean();
        const typeLabel = type === 'cpv' ? 'CPV' : type === 'sales' ? 'Sales' : 'employee';
        await createAndEmit(
          [...adminIds, String(employeeId)],
          {
            type: 'lead_assigned',
            title: 'Leads Assigned',
            body: `${leads.length} lead(s) assigned to ${emp?.name || 'employee'} (${typeLabel})`,
          },
          req.user._id,
        );
      }
    } catch (_) {}
    res.json({ updated: leads.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/assigned  (employee)
 * Returns all leads assigned to the current employee.
 */
exports.listAssigned = async (req, res) => {
  try {
    const empId = req.user._id;
    const leads = await Lead.find({
      $or: [
        { assignedEmployee: empId },
        { assignedCpvEmployee: empId },
        { assignedSalesEmployee: empId },
      ],
    })
      .populate('bank', 'name code hasSpend hasCpv hasActivation')
      .populate('agency', 'name email')
      .populate('agent', 'name email')
      .populate('assignedCpvEmployee', 'name email employeeType')
      .populate('assignedSalesEmployee', 'name email employeeType')
      .populate('cardProduct', 'name cardType')
      .populate('loanProduct', 'name loanCategory')
      .populate('accountProduct', 'name accountCategory')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color')
      .populate('consentStatusHistory.consentStatus', 'label color')
      .populate('consentStatusHistory.changedBy', 'name email')
      .sort({ updatedAt: -1 });
    // CPV/Sales must not see payout figures — same fields redacted on
    // listForAgency (Coordinator) and getOne (every non-Account employee).
    const redacted = leads.map((l) => {
      const out = l.toObject();
      delete out.commission;
      delete out.grossCommission;
      delete out.commissionStatus;
      delete out.commissionPaidAt;
      delete out.payoutHistory;
      delete out.agentCommissionType;
      delete out.agentCommissionValue;
      delete out.holdClawbackDeducted;
      delete out.agencyOverrideClawbackDeducted;
      return out;
    });
    res.json(redacted);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/leads/ledger  (agent)
 */
exports.myLedger = async (req, res) => {
  try {
    const ledger = await commissionService.getAgentLedger(req.user._id);
    const now = new Date();
    // A small agency has its own slab bonus instead of the Volume Bonus.
    const bonus = req.user.isSmallAgency ? null : await commissionService.getMonthlyBonus(req.user._id, now.getFullYear(), now.getMonth());
    const me = await User.findById(req.user._id).select('clawbackDue').lean();
    const records = await Clawback.find({ $or: [{ agent: req.user._id }, { overrideRecipient: req.user._id }] })
      .sort({ createdAt: -1 })
      .populate('lead', 'leadNumber customerName')
      .lean();
    const isMe = (id) => String(id) === String(req.user._id);
    const clawbacks = records.map((c) => ({
      _id: c._id,
      leadNumber: c.lead?.leadNumber,
      customerName: c.lead?.customerName,
      // Everything this person lost on it: owed back, the unpaid reward and the cancelled
      // hold on an own lead, the share on a lead of one of their agents.
      amount: (isMe(c.agent) ? (c.agentDebt || 0) + (c.agentLost || 0) + (c.agentHoldCancelled || 0) : 0)
        + (isMe(c.overrideRecipient) ? (c.overrideDebt || 0) + (c.overrideLost || 0) : 0),
      reason: c.reason,
      createdAt: c.createdAt,
      isOwn: isMe(c.agent),
    })).filter((c) => c.isOwn || c.amount > 0).map(({ isOwn, ...row }) => row);
    clawbacks.push(...await commissionService.getTakenBack(req.user._id));
    clawbacks.sort((a, b) => new Date(b.createdAt || 0) - new Date(a.createdAt || 0));
    res.json({ ...ledger, monthlyBonus: bonus, clawbackDue: me?.clawbackDue || 0, clawbacks });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/leads/:id/notes  (all roles)
 */
exports.addNote = async (req, res) => {
  try {
    const { text } = req.body;
    if (!text || !String(text).trim()) {
      return res.status(400).json({ message: 'text is required' });
    }

    const filter = { _id: req.params.id };
    if (req.user.role === 'agent')  filter.agent  = req.user._id;
    if (req.user.role === 'agency') filter.agency = req.user._id;
    if (req.user.role === 'employee') {
      if (req.user.employeeType === 'coordinator') {
        filter.agency = req.user.agency;
      } else {
        const empId = req.user._id;
        filter.$or = [{ assignedEmployee: empId }, { assignedCpvEmployee: empId }, { assignedSalesEmployee: empId }];
      }
    }

    const lead = await Lead.findOne(filter);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    lead.leadNotes.push({
      text: String(text).trim(),
      author: req.user._id,
      authorRole: req.user.role,
    });
    await lead.save();

    const populated = await lead.populate([
      ...POPULATE_FIELDS,
      { path: 'leadNotes.author', select: 'name email employeeId' },
      { path: 'statusHistory.changedBy', select: 'name email' },
    ]);
    try {
      const adminIds = await getAdminIds();
      const recipients = [...adminIds, String(populated.agency?._id || populated.agency), String(populated.agent?._id || populated.agent)];
      if (populated.assignedCpvEmployee) recipients.push(String(populated.assignedCpvEmployee?._id || populated.assignedCpvEmployee));
      if (populated.assignedSalesEmployee) recipients.push(String(populated.assignedSalesEmployee?._id || populated.assignedSalesEmployee));
      const truncated = String(text).trim().slice(0, 60) + (String(text).trim().length > 60 ? '…' : '');
      await createAndEmit(
        recipients,
        {
          type: 'note_added',
          title: 'Note Added',
          body: `${lead.customerName} — "${truncated}"`,
          lead: lead._id,
        },
        req.user._id,
      );
    } catch (_) {}
    res.status(201).json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/leads/:id/notes/:noteId  (admin only)
 */
exports.adminDeleteLead = async (req, res) => {
  try {
    const lead = watchMoney(await Lead.findById(req.params.id));
    if (!lead) return res.status(404).json({ message: 'Lead not found' });
    // Its Clawback record, the debt it put on people and the refund it made
    // point at this lead: it stays.
    if (isClawedBack(lead)) return res.status(400).json({ message: CLAWED_BACK_MESSAGE });

    // Once real money has moved for this lead — agent paid, or agency has
    // paid/settled with the platform — deleting it would silently erase that
    // history from every report that sums the Lead collection (Margin
    // Report, P&L, dashboards). Block it; the lead can still be rejected
    // or left as-is, just not hard-deleted.
    if (hasPaidPart(lead) || isBankMoneyIn(lead)) {
      return res.status(400).json({ message: 'This lead already has a payment recorded and cannot be deleted.' });
    }

    // Only while its money is still as it was read: a payment can land at this very moment.
    const { deletedCount } = await Lead.deleteOne({
      _id: lead._id, ...lead.$locals.moneyAsRead, agencyPaymentStatus: { $nin: ['agency_paid', 'received'] },
    });
    if (!deletedCount) return res.status(409).json({ message: JUST_CHANGED_MESSAGE });

    await LeadDeletionLog.create({
      leadId: lead._id,
      leadNumber: lead.leadNumber,
      customerName: lead.customerName,
      status: lead.status,
      commissionStatus: lead.commissionStatus,
      agencyPaymentStatus: lead.agencyPaymentStatus,
      commission: lead.commission,
      deletedBy: req.user._id,
    });

    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.deleteNote = async (req, res) => {
  try {
    const lead = await Lead.findById(req.params.id);
    if (!lead) return res.status(404).json({ message: 'Lead not found' });

    const note = lead.leadNotes.id(req.params.noteId);
    if (!note) return res.status(404).json({ message: 'Note not found' });

    await note.deleteOne();
    await lead.save();

    const populated = await lead.populate([
      ...POPULATE_FIELDS,
      { path: 'leadNotes.author', select: 'name email employeeId' },
      { path: 'statusHistory.changedBy', select: 'name email' },
    ]);
    res.json(populated);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const IMPORT_REQUIRED = ['Customer Name', 'Phone'];

/**
 * The import's "Notes" column: one more note in the lead's Notes list, from the
 * person importing. Older notes stay. A text the lead already has is skipped,
 * so importing the same file again does not repeat it.
 */
const addImportNote = (lead, cell, user) => {
  const text = String(cell ?? '').trim();
  if (!text || lead.leadNotes.some((n) => n.text === text)) return;
  lead.leadNotes.push({ text, author: user._id, authorRole: user.role });
};

const normalizeProductType = (v) => {
  const s = String(v || '').trim().toLowerCase().replace(/\s+/g, '_');
  if (s === 'credit_card' || s === 'card') return 'credit_card';
  if (s === 'loan') return 'loan';
  return null;
};

// Spreadsheet text used inside a RegExp must match literally: product names
// like "Platinum+ (Islamic)" otherwise never match, and a stray "(" throws.
const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// A status change made through import follows the same rules as the status
// buttons (ROLE_TARGETS / FROM_STATES): agency-side importers can't pull a lead
// back to New, and nothing moves backwards out of Disbursed. Marking a lead
// Disbursed straight from New goes through Approved first, so the commission
// is locked at approval exactly as if the buttons had been clicked in order.
const planImportStatusSteps = (from, to, importerRole) => {
  if (!ROLE_TARGETS[importerRole].includes(to)) {
    return { error: `cannot change status from "${from}" to "${to}" by import` };
  }
  const canMove = (target, current) => !FROM_STATES[target] || FROM_STATES[target].includes(current);
  if (canMove(to, from)) return { steps: [to] };
  if (to === 'disbursed' && canMove('approved', from)) return { steps: ['approved', 'disbursed'] };
  return { error: `cannot change status from "${from}" to "${to}"` };
};

/**
 * POST /api/leads/import  (admin, agency)
 * Bulk-create leads from an uploaded .xlsx/.xls file.
 * Each row: Customer Name, Phone, Agent Email, Product Type (credit_card/loan),
 * Bank, Product Name, Monthly Salary, + optional Email, Nationality, City,
 * Visa Type, Company Name, Job Title, Experience (Yrs), Loan Amount, Loan Type.
 * Rows that fail validation are skipped and reported; valid rows are created.
 */
exports.importLeads = async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ message: 'File is required' });
    // Agency owner and its Agency Coordinator / Account Access staff import on
    // behalf of the agency; admin imports are unscoped (agency comes from the product).
    const isAgencyImporter = req.user.role === 'agency'
      || (req.user.role === 'employee' && ['coordinator', 'account'].includes(req.user.employeeType));
    const importerAgencyId = isAgencyImporter ? String(resolveAgencyId(req.user)) : null;

    let rows;
    try {
      const workbook = XLSX.read(req.file.buffer, { type: 'buffer' });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
    } catch {
      return res.status(400).json({ message: 'Could not read file — is it a valid Excel file?' });
    }

    if (!rows.length) return res.status(400).json({ message: 'File has no data rows' });

    const failed = [];
    let created = 0;
    let updated = 0;

    const VALID_LEAD_STATUSES = ['draft', 'submitted', 'under_review', 'assigned', 'approved', 'rejected', 'disbursed'];

    for (let i = 0; i < rows.length; i++) {
      const row = rows[i];
      const rowNum = i + 2; // +1 for header row, +1 for 1-based
      const fail = (reason) => failed.push({ row: rowNum, reason });

      const leadNoRaw = String(row['Lead No'] ?? '').trim();

      // Required fields only enforced when creating (no Lead No provided)
      if (!leadNoRaw) {
        const missing = IMPORT_REQUIRED.filter((k) => !String(row[k] ?? '').trim());
        if (missing.length) { fail(`Missing required field(s): ${missing.join(', ')}`); continue; }
      }

      // Everything below is best-effort: a blank cell is simply skipped, but a
      // value that IS provided must resolve to something real or the row fails.

      let agentId = isAgencyImporter ? importerAgencyId : req.user._id; // default: importer (or their agency) owns the lead
      let agentUser = null;
      const agentEmailRaw = String(row['Agent Email'] ?? '').trim();
      if (agentEmailRaw) {
        agentUser = await User.findOne({ email: agentEmailRaw.toLowerCase(), role: 'agent' });
        if (!agentUser) { fail(`No agent found with email "${agentEmailRaw}"`); continue; }
        agentId = agentUser._id;
      }

      let customerSalary;
      const salaryRaw = row['Monthly Salary'];
      if (salaryRaw !== '' && salaryRaw != null) {
        customerSalary = Number(salaryRaw);
        if (!Number.isFinite(customerSalary) || customerSalary < 5000) { fail('Monthly Salary must be a number ≥ 5,000'); continue; }
      }

      let productType, bank, cardProduct, loanProduct, loanAmount, loanType;
      const productTypeRaw = String(row['Product Type'] ?? '').trim();
      if (productTypeRaw) {
        productType = normalizeProductType(productTypeRaw);
        if (!productType) { fail(`Product Type must be "credit_card" or "loan", got "${productTypeRaw}"`); continue; }

        const bankNameRaw = String(row['Bank'] ?? '').trim();
        const productNameRaw = String(row['Product Name'] ?? '').trim();
        if (bankNameRaw && productNameRaw) {
          bank = await Bank.findOne({ name: new RegExp(`^${escapeRegex(bankNameRaw)}$`, 'i') });
          if (!bank) { fail(`No bank found named "${bankNameRaw}"`); continue; }

          if (productType === 'credit_card') {
            cardProduct = await CardProduct.findOne({ name: new RegExp(`^${escapeRegex(productNameRaw)}$`, 'i'), bank: bank._id });
            if (!cardProduct) { fail(`No credit card product named "${productNameRaw}" at ${bankNameRaw}`); continue; }
          } else {
            loanProduct = await LoanProduct.findOne({ name: new RegExp(`^${escapeRegex(productNameRaw)}$`, 'i'), bank: bank._id });
            if (!loanProduct) { fail(`No loan product named "${productNameRaw}" at ${bankNameRaw}`); continue; }
            const loanAmountRaw = row['Loan Amount'];
            if (loanAmountRaw !== '' && loanAmountRaw != null) {
              loanAmount = Number(loanAmountRaw);
              if (!Number.isFinite(loanAmount) || loanAmount <= 0) { fail('Loan Amount must be a number > 0'); continue; }
            }
            if (row['Loan Type']) loanType = String(row['Loan Type']).trim();
          }
        }
      }

      // Agency scoping: the product itself (not the agent) determines ownership —
      // agents in this app aren't tied to a fixed agency, so an agency importer may
      // only bulk-create leads against products their own agency owns. With no
      // product resolved, an agency importer's leads simply belong to themself.
      const productAgency = cardProduct?.agency || loanProduct?.agency;
      if (isAgencyImporter && productAgency && String(productAgency) !== importerAgencyId) {
        fail(`Product "${row['Product Name']}" does not belong to your agency`); continue;
      }

      const agencyId = isAgencyImporter ? importerAgencyId : productAgency;

      // Phone is required for a new lead; on an update (Lead No given) it is
      // only checked — and changed — when the sheet actually has one.
      const phoneRaw = String(row['Phone'] ?? '').trim();
      if ((phoneRaw || !leadNoRaw) && !isValidUAEPhone(phoneRaw)) { fail(`Invalid UAE mobile number "${phoneRaw}" — must start with 9715 (e.g. 971501234567)`); continue; }

      const leadData = {
        customerName: String(row['Customer Name'] ?? '').trim(),
        phone: phoneRaw ? normalizePhone(phoneRaw) : '',
        agent: agentId,
        status: 'submitted',
      };
      if (agencyId) leadData.agency = agencyId;
      if (productType) leadData.productType = productType;
      if (bank) leadData.bank = bank._id;
      if (customerSalary != null) leadData.customerSalary = customerSalary;
      if (row['Email']) leadData.email = String(row['Email']).trim();
      if (row['Nationality']) leadData.nationality = String(row['Nationality']).trim();
      if (row['City']) leadData.city = String(row['City']).trim();
      if (row['Visa Type']) leadData.visaType = String(row['Visa Type']).trim();
      if (row['Company Name']) leadData.companyName = String(row['Company Name']).trim();
      if (row['Job Title']) leadData.jobTitle = String(row['Job Title']).trim();
      if (row['Experience (Yrs)'] !== '') leadData.yearsOfExperience = Number(row['Experience (Yrs)']) || undefined;
      if (row['Remarks']) leadData.remarks = String(row['Remarks']).trim();
      if (cardProduct) leadData.cardProduct = cardProduct._id;
      if (loanProduct) { leadData.loanProduct = loanProduct._id; if (loanAmount != null) leadData.loanAmount = loanAmount; if (loanType) leadData.loanType = loanType; }

      if (leadNoRaw) {
        // UPDATE existing lead by leadNumber
        try {
          const existing = await Lead.findOne({ leadNumber: leadNoRaw });
          if (!existing) { fail(`No lead found with Lead No "${leadNoRaw}"`); continue; }
          if (isAgencyImporter && String(existing.agency) !== importerAgencyId) { fail(`Lead No "${leadNoRaw}" does not belong to your agency`); continue; }
          if (isClawedBack(existing)) { fail(`Lead No "${leadNoRaw}": ${CLAWED_BACK_MESSAGE}`); continue; }

          const updateFields = {};
          if (leadData.customerName) updateFields.customerName = leadData.customerName;
          if (leadData.phone) updateFields.phone = leadData.phone;
          if (row['Agent Email'] && leadData.agent) updateFields.agent = leadData.agent;
          if (leadData.agency) updateFields.agency = leadData.agency;
          if (leadData.productType) updateFields.productType = leadData.productType;
          if (leadData.bank) updateFields.bank = leadData.bank;
          if (leadData.customerSalary != null) updateFields.customerSalary = leadData.customerSalary;
          if (leadData.email) updateFields.email = leadData.email;
          if (leadData.nationality) updateFields.nationality = leadData.nationality;
          if (leadData.city) updateFields.city = leadData.city;
          if (leadData.visaType) updateFields.visaType = leadData.visaType;
          if (leadData.companyName) updateFields.companyName = leadData.companyName;
          if (leadData.jobTitle) updateFields.jobTitle = leadData.jobTitle;
          if (leadData.yearsOfExperience) updateFields.yearsOfExperience = leadData.yearsOfExperience;
          if (leadData.cardProduct) updateFields.cardProduct = leadData.cardProduct;
          if (leadData.loanProduct) {
            updateFields.loanProduct = leadData.loanProduct;
            if (leadData.loanAmount) updateFields.loanAmount = leadData.loanAmount;
            if (leadData.loanType) updateFields.loanType = leadData.loanType;
          }
          if (row['Reference No']) updateFields.referenceNo = String(row['Reference No']).trim();
          if (row['Remarks']) updateFields.remarks = String(row['Remarks']).trim();
          // Accept both 'Lead Status' and 'Status' (export uses 'Lead Status')
          let targetStatus;
          const statusRaw = String(row['Lead Status'] || row['Status'] || '').trim();
          if (statusRaw) {
            const normalized = statusRaw.toLowerCase().replace(/\s+/g, '_');
            if (VALID_LEAD_STATUSES.includes(normalized)) {
              targetStatus = normalized;
            } else {
              // Try as employee status label fallback
              const empStatusFallback = await EmployeeStatus.findOne({ label: new RegExp(`^${escapeRegex(statusRaw)}$`, 'i'), statusType: 'lead_label', isActive: true });
              if (!empStatusFallback) { fail(`Invalid status "${statusRaw}". Valid pipeline: ${VALID_LEAD_STATUSES.join(', ')}. Or use a label from Employee Statuses.`); continue; }
              updateFields.employeeStatus = empStatusFallback._id;
            }
          }
          const cpvRaw = String(row['CPV Done'] ?? '').trim().toLowerCase();
          if (cpvRaw) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(cpvRaw)) { fail(`CPV Done must be Yes or No, got "${row['CPV Done']}"`); continue; }
            updateFields.cpvDone = ['yes', 'true', '1'].includes(cpvRaw);
          }
          const activateRaw = String(row['Activated'] ?? '').trim().toLowerCase();
          if (activateRaw) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(activateRaw)) { fail(`Activated must be Yes or No, got "${row['Activated']}"`); continue; }
            updateFields.activateDone = ['yes', 'true', '1'].includes(activateRaw);
          }
          const spendRaw = String(row['Spent Activation'] ?? '').trim().toLowerCase();
          if (spendRaw) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(spendRaw)) { fail(`Spent Activation must be Yes or No, got "${row['Spent Activation']}"`); continue; }
            updateFields.spendDone = ['yes', 'true', '1'].includes(spendRaw);
          }
          const rejectedRaw = String(row['Rejected'] ?? '').trim().toLowerCase();
          if (rejectedRaw) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(rejectedRaw)) { fail(`Rejected must be Yes or No, got "${row['Rejected']}"`); continue; }
            if (['yes', 'true', '1'].includes(rejectedRaw)) targetStatus = 'rejected';
          }
          const disbursedRaw = String(row['Disbursed'] ?? '').trim().toLowerCase();
          if (disbursedRaw) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(disbursedRaw)) { fail(`Disbursed must be Yes or No, got "${row['Disbursed']}"`); continue; }
            if (['yes', 'true', '1'].includes(disbursedRaw)) targetStatus = 'disbursed';
          }
          let statusSteps = [];
          if (targetStatus && targetStatus !== existing.status) {
            const plan = planImportStatusSteps(existing.status, targetStatus, isAgencyImporter ? 'agency' : 'admin');
            if (plan.error) { fail(`Lead No "${leadNoRaw}": ${plan.error}`); continue; }
            statusSteps = plan.steps;
          }
          // "Agent Email" moved a lead to or from a small agency: whose lead it is and
          // its amounts are worked out again. Other leads keep their partner, as before.
          const movedTo = updateFields.agent && String(updateFields.agent) !== String(existing.agent) ? agentUser : null;
          const newOwner = !!movedTo && (!!existing.smallAgency || !!(await resolvePartner(movedTo)).smallAgency);
          if (movedTo && hasPaidPart(existing)) { fail(`Lead No "${leadNoRaw}": ${PAID_PART_MESSAGE}`); continue; }
          // What was paid, also by the bank, stays as it is: such a lead can't change its
          // product or (once disbursed or rejected) its loan amount, and once a partner
          // was paid it can't start again.
          if (hasPaidPart(existing) || isBankMoneyIn(existing)) {
            const moved = ['cardProduct', 'loanProduct'].some((k) => updateFields[k] && String(updateFields[k]) !== String(existing[k]));
            const newAmount = updateFields.loanAmount != null && updateFields.loanAmount !== existing.loanAmount;
            if (moved || (hasPaidPart(existing) && statusSteps.includes('submitted')) || (newAmount && ['disbursed', 'rejected'].includes(existing.status))) {
              fail(`Lead No "${leadNoRaw}": ${PAID_PART_MESSAGE}`); continue;
            }
          }

          watchMoney(existing);
          const amountsBefore = updateFields.customerSalary != null && updateFields.customerSalary !== existing.customerSalary
            ? await commissionService.resolveCommissions(existing)
            : null;
          existing.set(updateFields);
          addImportNote(existing, row['Notes'], req.user);
          if (newOwner) await settlePartner(existing, movedTo);
          else await refreshRate(existing);
          // Worked out from the whole lead, so a blank salary or loan amount uses the
          // saved one. Nothing is due on a rejected lead.
          // A corrected salary alone counts when it reaches another salary level.
          const hasProductColumns = productType && (cardProduct || loanProduct);
          if ((newOwner || hasProductColumns || amountsBefore) && existing.status !== 'rejected') {
            const amounts = await commissionService.resolveCommissions(existing);
            const isNewLevel = amountsBefore && ['receivable', 'payable', 'agencyOverride'].some((k) => amounts[k] !== amountsBefore[k]);
            if (newOwner || hasProductColumns || isNewLevel) applyAmounts(existing, amounts);
          }
          if (existing.status === 'draft' && statusSteps.length) await settleSentDraft(existing);
          // Same bookkeeping as PATCH /:id/status, one step at a time.
          for (const step of statusSteps) {
            existing.status = step;
            existing.statusHistory.push({ status: step, note: 'Bulk import', changedBy: req.user._id, changedAt: new Date() });
            await commissionService.recalcOnStatusChange(existing);
          }
          const finalStatus = statusSteps[statusSteps.length - 1];
          if (FINAL_STATUS_LABELS[finalStatus] && !updateFields.employeeStatus) {
            await applyFinalStatusLabel(existing, finalStatus);
          }
          existing.$locals.skipAutoRoute = true; // backfill tool — never auto-route (see create below)
          await saveMoneyAndTell(existing, req.user._id, { validateModifiedOnly: true });
          updated += 1;

          if (finalStatus) {
            // Admins get one summary for the whole file (below); the people on
            // the lead get the same per-lead notice the status buttons send.
            try {
              await createAndEmit(
                [existing.agency, existing.agent, existing.assignedCpvEmployee, existing.assignedSalesEmployee],
                {
                  type: 'status_changed',
                  title: { approved: 'Application Approved', disbursed: 'Application Disbursed', rejected: 'Application Rejected' }[finalStatus] || `Lead ${formatStatus(finalStatus)}`,
                  body: existing.customerName,
                  lead: existing._id,
                },
                req.user._id,
              );
            } catch (_) {}
          }
        } catch (err) {
          fail(isSaveMiss(err) ? `Lead No "${leadNoRaw}": ${JUST_CHANGED_MESSAGE}` : `Could not update lead: ${err.message}`);
        }
      } else {
        // CREATE new lead
        try {
          // The agent's partner of today, as when the agent sends the lead: a super agent
          // earns its share, a small agency has its own amounts.
          await settlePartner(leadData, agentUser);
          leadData.commissionRuleVersion = commissionService.CURRENT_COMMISSION_RULE_VERSION;
          const hasDiffer = !!(leadData.superAgent || leadData.smallAgency || agentUser?.isSuperAgent);
          const { receivable, payable } = productType
            ? await commissionService.resolveCommissions({
                productType, cardProduct: leadData.cardProduct, loanProduct: leadData.loanProduct, loanAmount, customerSalary,
                ...(hasDiffer ? {
                  agent: agentId, superAgent: leadData.superAgent, smallAgency: leadData.smallAgency,
                  smallAgencyRate: leadData.smallAgencyRate, commissionRuleVersion: leadData.commissionRuleVersion,
                } : {}),
              })
            : { receivable: 0, payable: 0 };
          leadData.grossCommission = receivable;
          leadData.commission = payable;

          const cpvRawCreate = String(row['CPV Done'] ?? '').trim().toLowerCase();
          if (cpvRawCreate) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(cpvRawCreate)) { fail(`CPV Done must be Yes or No, got "${row['CPV Done']}"`); continue; }
            leadData.cpvDone = ['yes', 'true', '1'].includes(cpvRawCreate);
          }
          const activateRawCreate = String(row['Activated'] ?? '').trim().toLowerCase();
          if (activateRawCreate) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(activateRawCreate)) { fail(`Activated must be Yes or No, got "${row['Activated']}"`); continue; }
            leadData.activateDone = ['yes', 'true', '1'].includes(activateRawCreate);
          }
          const spendRawCreate = String(row['Spent Activation'] ?? '').trim().toLowerCase();
          if (spendRawCreate) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(spendRawCreate)) { fail(`Spent Activation must be Yes or No, got "${row['Spent Activation']}"`); continue; }
            leadData.spendDone = ['yes', 'true', '1'].includes(spendRawCreate);
          }
          const rejectedRawCreate = String(row['Rejected'] ?? '').trim().toLowerCase();
          if (rejectedRawCreate) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(rejectedRawCreate)) { fail(`Rejected must be Yes or No, got "${row['Rejected']}"`); continue; }
            if (['yes', 'true', '1'].includes(rejectedRawCreate)) leadData.status = 'rejected';
          }
          const disbursedRawCreate = String(row['Disbursed'] ?? '').trim().toLowerCase();
          if (disbursedRawCreate) {
            if (!['yes', 'no', 'true', 'false', '1', '0'].includes(disbursedRawCreate)) { fail(`Disbursed must be Yes or No, got "${row['Disbursed']}"`); continue; }
            if (['yes', 'true', '1'].includes(disbursedRawCreate)) leadData.status = 'disbursed';
          }

          const agentDoc = await User.findByIdAndUpdate(agentId, { $inc: { leadCount: 1 } }, { new: true, select: 'leadCount' });
          const agentShortId = String(agentId).slice(-6).toUpperCase();
          const seq = String(agentDoc.leadCount).padStart(4, '0');
          leadData.leadNumber = `LD-${agentShortId}-${seq}`;

          // Bulk CSV import is a backfill/admin tool, not a live intake
          // channel — it must never auto-route historical rows to today's
          // tagged staff just because they default to status 'submitted'.
          const bulkLead = new Lead(leadData);
          addImportNote(bulkLead, row['Notes'], req.user);
          // Created as disbursed: the partner's share can be paid.
          if (hasDiffer && bulkLead.status === 'disbursed') applyAmounts(bulkLead, await commissionService.resolveCommissions(bulkLead));
          bulkLead.$locals.skipAutoRoute = true;
          await bulkLead.save();
          created += 1;
        } catch (err) {
          fail(`Could not create lead: ${err.message}`);
        }
      }
    }

    if (created > 0 || updated > 0) {
      try {
        const adminIds = await getAdminIds();
        const parts = [];
        if (created > 0) parts.push(`created ${created}`);
        if (updated > 0) parts.push(`updated ${updated}`);
        await createAndEmit(
          adminIds,
          {
            type: 'lead_created',
            title: 'Leads Imported',
            body: `${req.user.name || req.user.email} ${parts.join(', ')} lead(s) from Excel`,
          },
          req.user._id,
        );
      } catch (_) {}
    }

    res.json({ created, updated, failed, total: rows.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
