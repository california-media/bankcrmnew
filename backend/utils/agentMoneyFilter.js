// Who may receive which money. `protect` runs every answer through this, so a
// new route cannot leak an amount by accident.
//
// Agents never receive what the bank pays MySilah, nor what their super agent or
// small agency earns on top of their own amount.
const { PRODUCT_FIELD } = require('./productLevels');

const HIDDEN = new Set([
  'receivable', 'grossCommission',
  'agencyOverrideAmount', 'agencyOverrideAgency', 'agencyOverrideStatus', 'agencyOverridePaidAt',
  'agencyOverrideClawbackDeducted', 'agencyOverrideTakenBack', 'agencyOverrideLoanAmount',
  'smallAgency', 'smallAgencyRate', 'slabBonus', 'slabCounts',
]);
// Inside a product's salary levels: a super agent's own reward is payable + SA Differ.
const PARTNER_ONLY = new Set(['agencyOverride', 'agencyOverridePct']);
const PRODUCT_FIELDS = Object.values(PRODUCT_FIELD);

const idOf = (x) => String(x?._id || x);

// A small agency's lead is paid by the amounts saved on it, so its product's salary
// levels are shown with those: the whole amount on the agency's own lead, the
// agent's part on its agent's.
const withSavedAmounts = (lead) => {
  const rate = lead.smallAgencyRate;
  const field = PRODUCT_FIELDS.find((f) => lead[f]?.commissionBrackets && idOf(lead[f]) === String(rate.product));
  if (!field) return lead;
  const own = idOf(lead.agent) === idOf(lead.smallAgency);
  const live = lead[field].commissionBrackets;
  const commissionBrackets = rate.brackets.map(({ minimumSalary, total, agentAmount }) => ({
    ...live.find((b) => b.minimumSalary === minimumSalary),
    minimumSalary,
    payable: own ? total : agentAmount,
    agencyOverride: 0,
    agencyOverridePct: 0,
  }));
  return { ...lead, [field]: { ...lead[field], commissionBrackets } };
};

const hideAgentMoney = (body, user) => {
  if (user?.role !== 'agent' || body === undefined) return body;
  const hidden = (key) => HIDDEN.has(key) || (!user.isSuperAgent && PARTNER_ONLY.has(key));
  return JSON.parse(JSON.stringify(body, (key, value) => {
    if (hidden(key)) return undefined;
    return value?.smallAgencyRate?.brackets ? withSavedAmounts(value) : value;
  }));
};

// ---- processing agencies, their staff and admins ----

/** The agreed amounts of small agencies are for the super admin and the finance admin only. */
const canSeeRates = (user) => user?.role === 'admin' && (!user.adminScope || user.adminScope === 'finance');

const PARTNER_LEAD = /"smallAgency":["{]|"smallAgencyRate":|"slabBonus":|"slabCounts":|"agencyOverrideAgency":["{]/;
const SHARE = [...HIDDEN].filter((key) => key.startsWith('agencyOverride'));

// `agencyId`: the processing agency that asks (its owner or staff), null for an admin.
const stripRates = (value, agencyId) => {
  if (Array.isArray(value)) value.forEach((v) => stripRates(v, agencyId));
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  ['smallAgencyRate', 'slabBonus', 'slabCounts'].forEach((key) => delete value[key]);
  // A processing agency sees the agent's commission on its leads and its own referral
  // bonus, not what a small agency or a super agent gets.
  if (agencyId) {
    if (value.agencyOverrideAgency && idOf(value.agencyOverrideAgency) !== agencyId) SHARE.forEach((key) => delete value[key]);
    if (value.smallAgency) [...SHARE, 'smallAgency'].forEach((key) => delete value[key]);
  }
  Object.values(value).forEach((v) => stripRates(v, agencyId));
};

const hideSmallAgencyMoney = (body, user) => {
  const text = canSeeRates(user) ? undefined : JSON.stringify(body);
  if (text === undefined) return body;
  const out = JSON.parse(text);
  if (PARTNER_LEAD.test(text)) stripRates(out, user.role === 'admin' ? null : idOf(user.role === 'agency' ? user._id : user.agency));
  return out;
};

// ---- staff of a processing agency who do not make payments ----

const STAFF_HIDDEN = new Set([
  'commission', 'grossCommission', 'commissionStatus', 'commissionPaidAt', 'commissionTakenBack', 'commissionLoanAmount',
  'agentCommissionType', 'agentCommissionValue', 'payoutHistory', 'holdAmount', 'holdClawbackDeducted', 'agencyOverrideClawbackDeducted',
]);
const LEVEL_MONEY = ['receivable', 'payable', 'agencyOverride', 'agencyOverridePct'];

/** Only Account Access makes payments. Sales, CPV and Coordinator never receive an amount. */
const makesNoPayments = (user) => user?.role === 'employee' && user.employeeType !== 'account';

const hideStaffMoney = (body, user) => {
  const out = hideSmallAgencyMoney(body, user);
  if (out === undefined) return out;
  return JSON.parse(JSON.stringify(out, (key, value) => {
    if (STAFF_HIDDEN.has(key)) return undefined;
    // The salary levels of a product stay (they decide which card fits), without the money.
    if (key !== 'commissionBrackets' || !Array.isArray(value)) return value;
    return value.map((level) => Object.fromEntries(Object.entries(level).filter(([k]) => !LEVEL_MONEY.includes(k))));
  }));
};

/** The filter for everybody who may not see all money. */
const hideMoneyFrom = (user) => {
  if (user.role === 'agent') return hideAgentMoney;
  return makesNoPayments(user) ? hideStaffMoney : hideSmallAgencyMoney;
};

module.exports = { hideAgentMoney, hideSmallAgencyMoney, hideMoneyFrom, canSeeRates };
