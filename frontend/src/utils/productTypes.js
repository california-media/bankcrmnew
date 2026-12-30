// The three kinds of product a lead can have (Lead.productType).
export const PRODUCT_LABELS = { credit_card: 'Credit Card', loan: 'Loan', account: 'Account' };

// Reports pie: one colour per kind, in the order above.
export const PRODUCT_PIE_COLORS = ['#7C3AED', '#0EA5E9', '#10B981'];

export const countByProduct = (leads) =>
  Object.entries(PRODUCT_LABELS).map(([type, name]) => ({ name, value: leads.filter((l) => l.productType === type).length }));

/** What was paid per kind of product (agency dashboard). The rows add up to the total paid. */
export const paidByProduct = (leads) =>
  Object.entries(PRODUCT_LABELS).map(([type, label]) => {
    const paid = leads.filter((l) => l.commissionStatus === 'paid' && l.productType === type);
    return { type, label, count: paid.length, amount: paid.reduce((sum, l) => sum + (l.grossCommission || 0), 0) };
  });

/** The product of a lead by name (card, loan or account), else its kind. */
export const productNameOf = (lead) => {
  const product = { credit_card: lead.cardProduct, loan: lead.loanProduct, account: lead.accountProduct }[lead.productType];
  return product?.name || PRODUCT_LABELS[lead.productType];
};

const LOAN_KINDS = { mortgage: 'Mortgage', business: 'Business Loan', investor: 'Investor Loan', auto_loan: 'Car Loan', pos_loan: 'POS Loan' };
/** The kind of loan in words, from LoanProduct.loanCategory. */
export const loanKindLabel = (loanCategory) => LOAN_KINDS[loanCategory] || 'Personal Loan';
