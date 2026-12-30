// A small agency's own amounts: from its rate list to a lead.
//
// Every salary level has a total (what MySilah pays the agency) and an agent
// amount (the part of it an agent of the agency gets). They are copied onto the
// lead when it is submitted, and from then on only the copy counts, so a new
// rate applies to new leads only.
//
// See docs/superpowers/specs/2026-12-29-small-agency-design.md, "Commission rules".
const SmallAgencyRate = require('../models/SmallAgencyRate');
const { PRODUCT_FIELD, productModel, findBracket } = require('../utils/productLevels');
const { resolvePartner } = require('../utils/superAgent');

const roundTo = (digits) => (n) => Math.round((Number(n) || 0) * 10 ** digits) / 10 ** digits;
const money = roundTo(2);
const rateValue = roundTo(4); // loan amounts are percentages
const idOf = (x) => (x ? String(x._id || x) : null);
const isSet = (v) => v !== null && v !== undefined;

/** The amounts of every salary level of a product, lowest salary first. `rate` = the agency's SmallAgencyRate, if any. */
const levelsFor = (product, productType, rate) => {
  const differ = productType === 'loan' ? 'agencyOverridePct' : 'agencyOverride';
  const levels = [...(product?.commissionBrackets || [])].sort((a, b) => a.minimumSalary - b.minimumSalary);
  const own = rate?.brackets || [];
  const known = new Set(levels.map((b) => b.level));
  const someLost = own.some((o) => !known.has(o.level));
  return levels.map((b) => {
    const mine = b.level ? own.find((o) => o.level === b.level) : undefined;
    const normalAgent = b.payable || 0;
    // What a super agent earns on its own lead.
    const defaultTotal = rateValue(normalAgent + (b[differ] || 0));
    const ownTotal = isSet(mine?.total) ? mine.total : null;
    const ownAgentAmount = isSet(mine?.agentAmount) ? mine.agentAmount : null;
    const total = ownTotal ?? defaultTotal;
    const wanted = ownAgentAmount ?? normalAgent;
    return {
      level: b.level,
      minimumSalary: b.minimumSalary,
      bankPays: b.receivable || 0,
      normalAgent,
      defaultTotal,
      ownTotal,
      ownAgentAmount,
      total,
      agentAmount: Math.min(wanted, total),
      isDefault: ownTotal === null && ownAgentAmount === null,
      checkAmount: !mine && someLost, // an agreed amount lost its level: it may belong here
      agentCut: wanted > total,
      aboveBank: total > (b.receivable || 0),
    };
  });
};

/** The amounts of today for one product, as they are saved on a lead. Undefined when the product is gone. */
const rateForLead = async (agency, productType, productId) => {
  const product = await productModel(productType).findById(productId).lean();
  if (!product) return undefined;
  const rate = await SmallAgencyRate.findOne({ agency: idOf(agency), productType, product: idOf(productId) }).lean();
  return {
    product: idOf(productId),
    brackets: levelsFor(product, productType, rate)
      .map(({ minimumSalary, total, agentAmount }) => ({ minimumSalary, total, agentAmount })),
  };
};

const productIdOf = (lead) => idOf(lead[PRODUCT_FIELD[lead.productType]]);
const hasRateFor = (lead, productId) => idOf(lead.smallAgencyRate?.product) === productId;

/** Fixes the amounts on a small agency's lead that has none for its product: a new lead, or a changed product. */
const refreshRate = async (lead) => {
  if (!lead.smallAgency) return;
  const productId = productIdOf(lead);
  if (productId && hasRateFor(lead, productId)) return;
  lead.smallAgencyRate = productId ? await rateForLead(lead.smallAgency, lead.productType, productId) : undefined;
};

/** Decides whose lead it is, on the day it is submitted: `submitter` is the agent's User. */
const settlePartner = async (lead, submitter) => {
  const { superAgent, smallAgency } = await resolvePartner(submitter);
  lead.superAgent = superAgent;
  lead.smallAgency = smallAgency;
  lead.smallAgencyRate = undefined;
  lead.slabCounts = undefined; // decided at the approval, for the agency it had then
  await refreshRate(lead);
};

const isSmallAgencyLead = (lead) => !!lead.smallAgency && !!productIdOf(lead);

/** resolveCommissions for a small agency's lead: its own amounts, the bank's commission as for everyone. */
const resolveSmallAgencyCommissions = async (lead) => {
  const productId = productIdOf(lead);
  const isLoan = lead.productType === 'loan';
  const own = idOf(lead.agent) === idOf(lead.smallAgency);
  const amountOf = (value) => (isLoan ? ((lead.loanAmount || 0) * value) / 100 : value);

  const rate = hasRateFor(lead, productId) ? lead.smallAgencyRate : await rateForLead(lead.smallAgency, lead.productType, productId);
  const level = findBracket(rate?.brackets, lead.customerSalary);
  const total = money(amountOf(level?.total || 0));
  const agentPart = Math.min(total, money(amountOf(level?.agentAmount || 0)));

  const product = await productModel(lead.productType).findById(productId).lean();
  const bankLevel = findBracket(product?.commissionBrackets, lead.customerSalary);
  // A product deleted meanwhile: what the bank pays is no longer known, keep what the lead has.
  const receivable = product ? amountOf(bankLevel?.receivable || 0) : (lead.grossCommission || 0);

  return {
    receivable,
    payable: own ? total : agentPart,
    agencyOverride: own ? 0 : money(total - agentPart),
    agencyOverrideAgency: own ? null : lead.smallAgency,
  };
};

/**
 * Products as this person sees them. For a small agency and its agents, `payable`
 * is their own amount, so every screen (and the published app) shows the right
 * reward. The agency also gets `subAgentShare`: what is left for it when its agent
 * brings the lead. Everyone else gets the products as they are.
 */
const overlayProducts = async (products, productType, user) => {
  if (user?.role !== 'agent' || !products.length) return products;
  const { smallAgency } = await resolvePartner(user);
  if (!smallAgency) return products;
  const rates = await SmallAgencyRate.find({ agency: smallAgency, productType }).lean();
  const rateOf = new Map(rates.map((r) => [String(r.product), r]));
  const isAgency = !!user.isSmallAgency;
  return products.map((doc) => {
    const product = doc.toObject ? doc.toObject() : doc;
    const levels = levelsFor(product, productType, rateOf.get(String(product._id)));
    const commissionBrackets = [...(product.commissionBrackets || [])]
      .sort((a, b) => a.minimumSalary - b.minimumSalary)
      .map((b, i) => {
        const { total, agentAmount } = levels[i];
        if (!isAgency) return { ...b, payable: agentAmount };
        return { ...b, payable: total, agencyOverride: 0, agencyOverridePct: 0, subAgentShare: rateValue(total - agentAmount) };
      });
    return { ...product, commissionBrackets };
  });
};

module.exports = {
  overlayProducts,
  rateValue,
  levelsFor,
  rateForLead,
  refreshRate,
  settlePartner,
  isSmallAgencyLead,
  resolveSmallAgencyCommissions,
};
