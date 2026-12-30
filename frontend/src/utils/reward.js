// What the logged-in agent earns on their own lead for a commission bracket.
// A super agent submitting their own lead (no middleman) also earns the SA
// Differ: loans add agencyOverridePct (% of loan amount), cards/accounts add
// the flat agencyOverride. Loans return a %, cards/accounts an AED amount.
export const ownLeadReward = (bracket, productType, isSuperAgent) => {
  if (!bracket) return 0;
  const differ = isSuperAgent ? Number(productType === 'loan' ? bracket.agencyOverridePct : bracket.agencyOverride) || 0 : 0;
  // A loan rate is a %, with up to 4 decimals.
  const unit = productType === 'loan' ? 10000 : 100;
  return Math.round(((Number(bracket.payable) || 0) + differ) * unit) / unit;
};

// The AED a loan reward comes to for a typed loan amount (the server's own sum:
// loan amount x rate / 100). null until a valid amount and a rate are there.
export const loanRewardAmount = (bracket, loanAmount, isSuperAgent) => {
  const amount = Number(loanAmount);
  if (!bracket || !(amount > 0)) return null;
  const rate = (Number(bracket.payable) || 0) + (isSuperAgent ? Number(bracket.agencyOverridePct) || 0 : 0);
  return rate > 0 ? Math.round(amount * rate) / 100 : null;
};

// What a card or account leaves for the partner above when its agent brings the lead:
// a small agency's share of its own amount (sent only to small agencies), else the SA Differ.
export const agentLeadShare = (bracket) => Number(bracket?.subAgentShare ?? bracket?.agencyOverride) || 0;

// Agent Amounts page, one salary level: `amount` is what the agency's agents get (null = the
// normal agent amount). `keeps` is null when that normal amount is not known before saving.
export const agentAmountState = (level, amount) => {
  if (amount === null && level.ownAgentAmount !== null) return { keeps: null, tooHigh: false };
  const agentGets = amount ?? level.agentAmount;
  return {
    keeps: Math.max(0, Math.round((level.total - agentGets) * 10000) / 10000),
    tooHigh: agentGets > level.total,
  };
};
