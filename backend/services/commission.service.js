const CommissionRule = require('../models/CommissionRule');
const VolumeBonus = require('../models/VolumeBonus');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const User = require('../models/User');
const { isClawedBack } = require('./clawback.service');
const { applyAmounts, applyRejection } = require('./leadMoney.service');
const { isSmallAgencyLead, resolveSmallAgencyCommissions } = require('./smallAgency.service');
const { findBracket } = require('../utils/productLevels');

async function resolveCommissionAmount({ agency, productType, bank }) {
  if (!agency || !bank) return 0;
  const rule = await CommissionRule.findOne({ agency, productType, bank });
  return rule ? rule.amount : 0;
}

// A card with 2+ brackets is "salary-based": the client's salary picks the
// tier, so a salary under the lowest tier can't be submitted for that card.
// Returns the lowest tier's minimum when blocked, null otherwise. Fixed cards
// (0-1 bracket) and leads without a salary are never blocked here.
function salaryBelowCardMinimum(brackets, salary) {
  if (!brackets || brackets.length < 2 || salary == null) return null;
  const lowest = Math.min(...brackets.map((b) => b.minimumSalary));
  return Number(salary) < lowest ? lowest : null;
}

// Resolves how the submitter of this lead affects payout, gated by the
// tagging/submitting agency's agencyCommissionModel so 'wholesale' agencies
// (today's existing invoice/bucket flow) are completely unaffected:
// - overrideAgency: the lead's super agent, or (when none) set only when a plain agent (via User.agency) is tagged
//   to a 'referral'-model agency — that agency earns the per-product
//   agencyOverride on top of the agent's own payout.
// - saSelf: a super agent submitting their own lead (no middleman) — on
//   version 2+ leads they earn payable + the SA Differ. Not on a lead they sent
//   before an admin made them a super agent (User.leadsBeforeSuperAgent).
// - selfReferral: true only when the lead's own submitter IS a 'referral'-
//   model agency (submitting its own lead directly) — that agency earns the
//   full receivable amount instead of the bracket's agent-facing payable.
async function resolveSubmitterContext(lead) {
  if (!lead.agent) return { overrideAgency: null, selfReferral: false, saSelf: false };
  // Super agent locked on the lead at submit time: it earns the product's
  // override ("SA Differ") on top of the sub-agent's own payout, whatever
  // state the super agent's account is in now.
  if (lead.superAgent) return { overrideAgency: lead.superAgent, selfReferral: false, saSelf: false };
  const submitter = await User.findById(lead.agent).select('role agency agencyCommissionModel isSuperAgent superAgentSince').lean();
  if (!submitter) return { overrideAgency: null, selfReferral: false, saSelf: false };
  if (submitter.role === 'agent' && submitter.isSuperAgent) {
    const wasNormalAgent = !!submitter.superAgentSince && !!lead._id && await User.exists({ _id: lead.agent, leadsBeforeSuperAgent: lead._id });
    return { overrideAgency: null, selfReferral: false, saSelf: !wasNormalAgent };
  }
  if (submitter.role === 'agency') {
    return { overrideAgency: null, selfReferral: submitter.agencyCommissionModel === 'referral', saSelf: false };
  }
  if (submitter.role === 'agent' && submitter.agency) {
    const agencyDoc = await User.findById(submitter.agency).select('agencyCommissionModel').lean();
    return { overrideAgency: agencyDoc?.agencyCommissionModel === 'referral' ? submitter.agency : null, selfReferral: false, saSelf: false };
  }
  return { overrideAgency: null, selfReferral: false, saSelf: false };
}

const CURRENT_COMMISSION_RULE_VERSION = 2;
const ruleVersion = (lead) => lead.commissionRuleVersion || 1;

// Agent-facing payable for a bracket. Loans return a % of loanAmount, cards
// and accounts an AED amount. Version 2+: a super agent's own lead adds the
// SA Differ (loans: agencyOverridePct %, cards/accounts: flat agencyOverride).
function agentPayable(bracket, productType, { selfReferral, saSelf, version }) {
  if (selfReferral) return bracket.receivable;
  if (saSelf && version >= 2) {
    return bracket.payable + ((productType === 'loan' ? bracket.agencyOverridePct : bracket.agencyOverride) || 0);
  }
  return bracket.payable;
}

/**
 * Resolve both receivable (gross/admin) and payable (agent) commissions
 * from the current product brackets at call time. Used to lock values at
 * disbursement so later bracket edits don't affect already-disbursed leads.
 */
async function resolveCommissions(lead) {
  if (isSmallAgencyLead(lead)) return resolveSmallAgencyCommissions(lead);
  if (lead.productType === 'credit_card' && lead.cardProduct) {
    const card = await CardProduct.findById(lead.cardProduct);
    if (!card) return { receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
    const bracket = findBracket(card.commissionBrackets, lead.customerSalary);
    if (!bracket) return { receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
    const ctx = await resolveSubmitterContext(lead);
    const { overrideAgency } = ctx;
    // No tagging agency to pay it to -> the amount itself must be 0, not
    // just the recipient null, so a locked lead never shows a nonzero
    // override with nobody to receive it.
    return {
      receivable: bracket.receivable,
      payable: agentPayable(bracket, 'credit_card', { ...ctx, version: ruleVersion(lead) }),
      agencyOverride: overrideAgency ? (bracket.agencyOverride || 0) : 0,
      agencyOverrideAgency: overrideAgency,
    };
  }
  if (lead.productType === 'account' && lead.accountProduct) {
    const account = await AccountProduct.findById(lead.accountProduct);
    if (!account) return { receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
    const bracket = findBracket(account.commissionBrackets, lead.customerSalary);
    if (!bracket) return { receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
    const ctx = await resolveSubmitterContext(lead);
    const { overrideAgency } = ctx;
    return {
      receivable: bracket.receivable,
      payable: agentPayable(bracket, 'account', { ...ctx, version: ruleVersion(lead) }),
      agencyOverride: overrideAgency ? (bracket.agencyOverride || 0) : 0,
      agencyOverrideAgency: overrideAgency,
    };
  }
  if (lead.productType === 'loan' && lead.loanProduct) {
    const loan = await LoanProduct.findById(lead.loanProduct);
    if (!loan || !lead.loanAmount) return { receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
    const bracket = findBracket(loan.commissionBrackets, lead.customerSalary);
    if (!bracket) return { receivable: 0, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
    const ctx = await resolveSubmitterContext(lead);
    const { overrideAgency } = ctx;
    const version = ruleVersion(lead);
    // Version 2+: SA Differ on loans is a % of the loan amount; older leads
    // keep the legacy flat AED amount.
    const loanOverride = version >= 2
      ? (lead.loanAmount * (bracket.agencyOverridePct || 0)) / 100
      : (bracket.agencyOverride || 0);
    return {
      receivable: (lead.loanAmount * bracket.receivable) / 100,
      payable: (lead.loanAmount * agentPayable(bracket, 'loan', { ...ctx, version })) / 100,
      agencyOverride: overrideAgency ? loanOverride : 0,
      agencyOverrideAgency: overrideAgency,
    };
  }
  const amount = await resolveCommissionAmount({
    agency: lead.agency,
    productType: lead.productType,
    bank: lead.bank,
  });
  return { receivable: amount, payable: 0, agencyOverride: 0, agencyOverrideAgency: null };
}

async function resolveGrossCommission(lead) {
  const { receivable } = await resolveCommissions(lead);
  return receivable;
}

// A lead approved while its small agency is switched off never counts for the
// monthly slab bonus. An undone rejection keeps what its approval decided.
async function setSlabCounts(lead) {
  if (!lead.smallAgency || lead.statusHistory?.at(-1)?.restored) return;
  const agency = await User.findById(lead.smallAgency).select('isActive').lean();
  lead.slabCounts = !!agency?.isActive;
}

async function recalcOnStatusChange(lead) {
  // A clawed-back lead is locked: never reset 'clawed_back' or re-lock its amounts.
  if (isClawedBack(lead)) return lead;
  if (lead.status === 'approved') {
    // Lock both gross and agent commission at approval time so figures are
    // visible in admin Payouts immediately. Disbursement re-locks them in
    // case loan amount changed between approval and disbursal.
    applyAmounts(lead, await resolveCommissions(lead));
    if (lead.commissionStatus === 'none') lead.commissionStatus = 'pending';
    await setSlabCounts(lead);
  } else if (lead.status === 'disbursed') {
    // Re-lock the unpaid values at disbursement (loan amount may have changed).
    // Do NOT flip commissionStatus to payable here — that happens when
    // admin marks gross commission as received from the agency.
    applyAmounts(lead, await resolveCommissions(lead));
  } else if (lead.status === 'rejected') {
    applyRejection(lead);
  } else if (lead.agencyOverrideStatus === 'pending') {
    // Moved back to before the approval: the share is there again when it is approved again.
    lead.agencyOverrideStatus = 'none';
  }
  return lead;
}

// Open leads: sent in, not approved or rejected yet. Their commission is the
// estimate worked out at submit time; at approval it moves to "pending".
const EXPECTED_STATUSES = ['submitted', 'under_review', 'assigned'];
const isExpectedLead = (l) =>
  EXPECTED_STATUSES.includes(l.status) && (l.commissionStatus || 'none') === 'none' && !isClawedBack(l);

/** What an agent would earn if every open lead got approved. */
function expectedEarnings(leads) {
  const sum = leads.filter(isExpectedLead).reduce((s, l) => s + (l.commission || 0), 0);
  return Math.round(sum * 100) / 100;
}

/** Of a paid commission, what the agent keeps after a rejection or a lower loan amount. */
const stillPaid = (lead) => (lead.commission || 0) - (lead.commissionTakenBack || 0);

async function getAgentLedger(agentId) {
  const leads = await Lead.find({ agent: agentId, commissionStatus: { $ne: 'none' } })
    .populate('bank', 'name code')
    .populate('agency', 'name email')
    .populate('cardProduct', 'name cardType')
    .populate('loanProduct', 'name loanCategory')
    .populate('accountProduct', 'name accountCategory')
    .sort({ updatedAt: -1 });
  // Not approved yet, so not in the ledger rows above: only their total is sent.
  const openLeads = await Lead.find({ agent: agentId, status: { $in: EXPECTED_STATUSES } })
    .select('status commission commissionStatus clawedBackAt')
    .lean();

  const sumBy = (s) =>
    leads.filter((l) => l.commissionStatus === s).reduce((acc, l) => acc + (l.commission || 0), 0);

  // paid = actual received (minus an unreleased hold and what was taken back)
  const paidActual = leads
    .filter((l) => l.commissionStatus === 'paid')
    .reduce((acc, l) => {
      const unreleased = (!l.holdReleased && l.holdAmount > 0) ? (l.holdAmount || 0) : 0;
      return acc + stillPaid(l) - unreleased;
    }, 0);

  const held = leads
    .filter((l) => l.holdAmount > 0 && !l.holdReleased && l.productType === 'credit_card')
    .reduce((acc, l) => acc + (l.holdAmount || 0), 0);

  return {
    expected: expectedEarnings(openLeads),
    pending: sumBy('pending'),
    payable: sumBy('payable'),
    paid: paidActual,
    held,
    leads,
  };
}

/**
 * Money this person was paid and that was taken back later (services/leadMoney.service.js),
 * one row per lead, in the shape of the ledger's clawback rows: it explains their debt.
 */
async function getTakenBack(userId) {
  const leads = await Lead.find({
    $or: [
      { agent: userId, commissionTakenBack: { $gt: 0 } },
      { agencyOverrideAgency: userId, agencyOverrideTakenBack: { $gt: 0 } },
      { smallAgency: userId, 'slabBonus.takenBack': { $gt: 0 } },
    ],
  })
    .select('leadNumber customerName status statusHistory clawedBackAt updatedAt agent agencyOverrideAgency smallAgency commissionTakenBack agencyOverrideTakenBack slabBonus')
    .lean();
  return leads.map((l) => {
    const ifMine = (owner, amount) => (String(owner) === String(userId) ? amount || 0 : 0);
    const amount = ifMine(l.agent, l.commissionTakenBack)
      + ifMine(l.agencyOverrideAgency, l.agencyOverrideTakenBack)
      + ifMine(l.smallAgency, l.slabBonus?.takenBack);
    const isRejected = l.status === 'rejected';
    const rejectedAt = isRejected && (l.statusHistory || []).findLast((h) => h.status === 'rejected')?.changedAt;
    return {
      _id: `${l._id}-taken-back`,
      leadNumber: l.leadNumber,
      customerName: l.customerName,
      amount: Math.round(amount * 100) / 100,
      reason: (isRejected && 'Lead rejected') || (l.clawedBackAt && 'Lead clawed back') || 'Loan amount changed',
      createdAt: rejectedAt || l.clawedBackAt || l.updatedAt,
    };
  });
}

async function getMonthlyBonus(agentId, year, month) {
  const start = new Date(year, month, 1);
  const end = new Date(year, month + 1, 1);
  const approvedCount = await Lead.countDocuments({
    agent: agentId,
    status: { $in: ['approved', 'disbursed'] },
    clawedBackAt: null, // a clawed-back lead keeps its status but is no longer an approval
    updatedAt: { $gte: start, $lt: end },
  });

  if (approvedCount === 0) return { approvedCount, threshold: 0, amount: 0 };

  const bonus = await VolumeBonus.findOne({ active: true, threshold: { $lte: approvedCount } })
    .sort({ threshold: -1 });

  return {
    approvedCount,
    threshold: bonus ? bonus.threshold : 0,
    amount: bonus ? bonus.amount : 0,
  };
}

module.exports = {
  CURRENT_COMMISSION_RULE_VERSION,
  ruleVersion,
  agentPayable,
  resolveSubmitterContext,
  salaryBelowCardMinimum,
  resolveCommissionAmount,
  resolveCommissions,
  resolveGrossCommission,
  recalcOnStatusChange,
  expectedEarnings,
  stillPaid,
  getAgentLedger,
  getTakenBack,
  getMonthlyBonus,
};
