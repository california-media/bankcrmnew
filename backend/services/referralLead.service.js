const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const EmployeeStatus = require('../models/EmployeeStatus');
const { resolvePartner } = require('../utils/superAgent');
const { settlePartner, refreshRate } = require('./smallAgency.service');
const { withLeadNumber } = require('../utils/leadRedirectUrl');
const commissionService = require('./commission.service');
const waba = require('./waba.service');

// Leads that customers send themselves: the agent's referral form (/ref/<code>) and a customer link.

/**
 * The lead the referral form says it saved earlier. The id comes from the customer's browser, so it only
 * counts for this agent's own referral that is still a draft, or that the same customer (same phone) has
 * just submitted: they came back from the bank page and submit again. Any other lead is never touched.
 */
async function findOwnReferral(agent, leadId, phone) {
  if (typeof leadId !== 'string' || !mongoose.isValidObjectId(leadId)) return null;
  return Lead.findOne({
    _id: leadId, agent: agent._id, isReferral: true,
    $or: [{ status: 'draft' }, { status: 'submitted', phone }],
  });
}

async function nextLeadNumber(agent) {
  const { leadCount } = await User.findByIdAndUpdate(agent._id, { $inc: { leadCount: 1 } }, { returnDocument: 'after', select: 'leadCount' });
  return `LD-${String(agent._id).slice(-6).toUpperCase()}-${String(leadCount).padStart(4, '0')}`;
}

/**
 * Saves what the customer sent as a submitted lead of `agent`. Returns { error } when it is refused, else
 * { lead, redirectUrl } (the bank page to send the customer to, or null). `agency` overrides the product's.
 */
async function saveReferralLead({ agent, body, agency }) {
  const {
    customerName, phone, email, salary, nationality, city, visaType,
    companyName, jobTitle, yearsOfExperience, notes,
    productType, cardProduct, loanProduct, loanType, loanAmount, accountProduct, leadId,
  } = body;
  if (!customerName || !phone) return { error: 'Name and phone are required' };
  if (!email) return { error: 'Email is required' };
  if (salary == null) return { error: 'Monthly salary is required' };

  const leadData = {
    customerName: customerName.trim(),
    phone: phone.trim(),
    email: email.trim(),
    customerSalary: Number(salary),
    nationality: nationality || undefined,
    city: city || undefined,
    visaType: visaType || undefined,
    companyName: companyName?.trim() || undefined,
    jobTitle: jobTitle?.trim() || undefined,
    yearsOfExperience: yearsOfExperience != null ? Number(yearsOfExperience) : undefined,
    notes: notes?.trim() || undefined,
    productType: productType || 'credit_card',
    agent: agent._id,
    isReferral: true,
    status: 'submitted',
    commissionStatus: 'none',
  };

  let redirectUrl = null;
  // Per-product WhatsApp consent toggle — defaults true (send) unless the
  // chosen product explicitly has it off.
  let productSendConsent = true;
  if (productType === 'loan') {
    let loanCategory;
    if (loanProduct) {
      leadData.loanProduct = loanProduct;
      const loan = await LoanProduct.findById(loanProduct).select('bank agency redirectUrl redirectActive loanCategory sendConsent').lean();
      if (loan?.bank)   leadData.bank   = loan.bank;
      if (loan?.agency) leadData.agency = loan.agency;
      if (loan?.redirectActive && loan?.redirectUrl) redirectUrl = loan.redirectUrl;
      loanCategory = loan?.loanCategory;
      productSendConsent = loan?.sendConsent !== false;
    }
    // Fall back to the product's own category for the categories with
    // exactly one valid loanType (this public form has no loanType field).
    leadData.loanType = loanType || (['pos_loan', 'auto_loan'].includes(loanCategory) ? loanCategory : undefined);
    if (loanAmount) leadData.loanAmount = Number(loanAmount);
  } else if (productType === 'account') {
    // Account type always comes from the chosen product's own category
    // (business/current/savings), never from the client's input.
    if (accountProduct) {
      const account = await AccountProduct.findById(accountProduct).select('bank agency redirectUrl redirectActive accountCategory sendConsent').lean();
      if (!account) return { error: 'Selected account product was not found' };
      leadData.accountProduct = accountProduct;
      leadData.accountType = `${account.accountCategory}_account`;
      if (account.bank)   leadData.bank   = account.bank;
      if (account.agency) leadData.agency = account.agency;
      if (account.redirectActive && account.redirectUrl) redirectUrl = account.redirectUrl;
      productSendConsent = account.sendConsent !== false;
    }
  } else {
    if (cardProduct) {
      leadData.cardProduct = cardProduct;
      const card = await CardProduct.findById(cardProduct).select('bank agency redirectUrl redirectActive sendConsent commissionBrackets').lean();
      const cardMinSalary = commissionService.salaryBelowCardMinimum(card?.commissionBrackets, leadData.customerSalary);
      if (cardMinSalary != null) return { error: `Your salary is below this card's minimum of AED ${cardMinSalary.toLocaleString()}` };
      if (card?.bank)   leadData.bank   = card.bank;
      if (card?.agency) leadData.agency = card.agency;
      if (card?.redirectActive && card?.redirectUrl) redirectUrl = card.redirectUrl;
      productSendConsent = card?.sendConsent !== false;
    }
  }

  // Consent: auto-confirm if redirect active, else set Sent and send WhatsApp
  // (only when the product hasn't had consent sending turned off)
  if (redirectUrl) {
    const confirmedConsent = await EmployeeStatus.findOne({ statusType: 'whatsapp_consent', label: 'Confirmed' }).select('_id').lean();
    if (confirmedConsent) leadData.consentStatus = confirmedConsent._id;
  } else if (productSendConsent) {
    const sentConsent = await EmployeeStatus.findOne({ label: /^sent$/i, statusType: 'whatsapp_consent', isActive: true }).select('_id').lean();
    if (sentConsent) leadData.consentStatus = sentConsent._id;
  }

  if (agency) leadData.agency = agency;

  const lead = await findOwnReferral(agent, leadId, leadData.phone);
  // The customer sends it again: the first submit already decided whether it is a
  // small agency's lead, and its amounts (unless another product is chosen now).
  const sentBefore = lead?.status === 'submitted';
  if (sentBefore && (lead.smallAgency || (await resolvePartner(agent)).smallAgency)) {
    leadData.superAgent = lead.superAgent || null;
    leadData.smallAgency = lead.smallAgency || null;
    leadData.smallAgencyRate = lead.smallAgencyRate;
    await refreshRate(leadData);
  } else {
    await settlePartner(leadData, agent);
  }
  // A draft saved earlier keeps the commission rules it was created with
  const { receivable, payable } = await commissionService.resolveCommissions({
    ...leadData,
    commissionRuleVersion: lead ? lead.commissionRuleVersion : commissionService.CURRENT_COMMISSION_RULE_VERSION,
  });
  leadData.grossCommission = receivable;
  leadData.commission = payable;
  if (!lead?.leadNumber) leadData.leadNumber = await nextLeadNumber(agent);

  let saved = lead;
  if (lead) {
    Object.assign(lead, leadData);
    await lead.save();
  } else {
    saved = await Lead.create(leadData);
  }

  if (!redirectUrl && productSendConsent) {
    waba.sendConsentMessage({ phone: saved.phone, externalLeadId: saved.leadNumber || saved._id, customerName: saved.customerName, productType: saved.productType })
      .then((r) => { if (r.error || r.skipped) console.log('[WABA]', r); })
      .catch(() => {});
  }

  return { lead: saved, redirectUrl: withLeadNumber(redirectUrl, saved) };
}

module.exports = { findOwnReferral, saveReferralLead };
