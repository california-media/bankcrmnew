// Lead.loanType is the kind of loan, and decides the steps of the lead. Which ones a
// product can have depends on its category, as in the New Lead form (SubmitLead.jsx).
const PERSONAL = ['new_stl_loan', 'buyout', 'pdc'];
const BUSINESS = ['sme_new_loan', 'sme_buyout_loan', 'pos_loan_non_bank', 'business_loan'];
const TYPES_BY_CATEGORY = {
  auto_loan: ['auto_loan'],
  pos_loan: ['pos_loan'],
  mortgage: ['mortgage_new', 'mortgage_buyout'],
  business: BUSINESS,
  investor: BUSINESS,
};

/**
 * The loan type of a lead moved to a product of `category`: the one it has when that
 * fits, else the same kind (a buyout stays a buyout) among the ones that do. A lead
 * without a type only gets one when there is no choice.
 */
const loanTypeFor = (category, current) => {
  const allowed = TYPES_BY_CATEGORY[category] || PERSONAL;
  if (allowed.length === 1) return allowed[0];
  if (!current) return undefined;
  if (allowed.includes(current)) return current;
  return allowed.find((type) => type.includes('buyout') === current.includes('buyout'));
};

module.exports = { loanTypeFor };
