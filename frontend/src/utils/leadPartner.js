// Who earns on a lead besides its agent, and how that partner is named: a small
// agency by its company, a super agent and a referral agency by their name.

const SMALL_AGENCY = { label: 'Small Agency', color: 'geekblue' };
const SUPER_AGENT = { label: 'Super Agent', color: 'purple' };
const AGENCY = { label: 'Agency', color: 'cyan' };

const idOf = (x) => (x ? String(x._id || x) : null);

export const personName = (user) => (user?.isSmallAgency && user.companyName) || user?.name || user?.email || '—';

/** Small Agency or Super Agent, null for everybody else. */
export const partnerKind = (user) => (user?.isSmallAgency ? SMALL_AGENCY : user?.isSuperAgent ? SUPER_AGENT : null);

/** Who gets the share of this lead (agencyOverrideAgency). */
export const sharePartnerKind = (lead) => {
  const id = idOf(lead?.agencyOverrideAgency);
  if (!id) return null;
  if (id === idOf(lead.smallAgency)) return SMALL_AGENCY;
  return partnerKind(lead.agencyOverrideAgency) || (id === idOf(lead.superAgent) ? SUPER_AGENT : AGENCY);
};

/** Sent by the small agency itself, not by one of its agents. */
export const isOwnLead = (lead) => !!idOf(lead?.smallAgency) && idOf(lead.agent) === idOf(lead.smallAgency);

/** The lead's agent; on a small agency's own lead that is the agency itself. */
export const leadAgent = (lead) => {
  const agent = lead?.agent;
  if (!isOwnLead(lead)) return agent;
  return { ...agent, isSmallAgency: true, companyName: agent.companyName || lead.smallAgency.companyName };
};

const PAID_ONCE = ['paid', 'clawed_back'];

/** Something was already paid for this lead: the server refuses to undo its approval or change its product. */
export const hasPaidPart = (lead) =>
  PAID_ONCE.includes(lead.commissionStatus) || PAID_ONCE.includes(lead.agencyOverrideStatus) || lead.slabBonus?.extra > 0;

/** An approved loan or account whose approval cannot be undone any more. A card has the clawback for this. */
export const canRejectPaid = (lead) =>
  lead.status === 'approved' && lead.productType !== 'credit_card' && !lead.clawedBackAt && hasPaidPart(lead);

/** "Apply current amounts" (super admin), hidden where PATCH /leads/:id/apply-agency-rate refuses. */
export const canApplyCurrentAmounts = (lead, user) =>
  user?.role === 'admin' && !user.adminScope
  && !!idOf(lead.smallAgency)
  && !!(lead.cardProduct || lead.loanProduct || lead.accountProduct)
  && !['draft', 'rejected'].includes(lead.status)
  && !lead.clawedBackAt
  && !hasPaidPart(lead);

/**
 * Most changes of a lead are answered with the partner's id only. Keeps the
 * partner's details already loaded, as long as it is still the same partner.
 */
export const keepNames = (before, after) => {
  const kept = { ...after };
  for (const key of ['smallAgency', 'agencyOverrideAgency']) {
    if (before?.[key]?._id && idOf(before[key]) === idOf(after?.[key])) kept[key] = before[key];
  }
  // Only the page load says if the lead can be clawed back; a step like CPV does not change that.
  if (before?.clawback && !after?.clawback && before.status === after?.status) kept.clawback = before.clawback;
  return kept;
};
