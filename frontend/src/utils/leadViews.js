import { useSearchParams } from 'react-router-dom';
import { isClawedBack } from './leadClawback.js';

// A clawed-back lead keeps status approved / disbursed, but lists show it as a red
// "Clawed back" (same as the app's smartStatus), filter it into its own tab and leave
// it out of approved / disbursed counts; it still counts as submitted.
export const CLAWED_BACK = { key: 'clawed_back', label: 'Clawed back', color: 'red' };

/** The status lists filter and count on: 'clawed_back' for a clawed-back lead, else `status`. */
export const effectiveStatus = (lead) => (isClawedBack(lead) ? CLAWED_BACK.key : lead?.status);

/** Approved or disbursed, and not clawed back: what the approved counts include. */
export const countsAsApproved = (lead) => ['approved', 'disbursed'].includes(effectiveStatus(lead));

// Named lead filters that dashboard cards link to (e.g. /agency/leads?view=approved).
// Each lead list page reads ?view= and ?tab= from the URL so a card lands on
// exactly the leads it counted. Keep these in step with the dashboard maths.
// A clawed-back lead keeps status approved / disbursed but is no longer counted
// as approved, in the pipeline, CPV done or activated: it has its own view.

const monthStart = () => { const d = new Date(); d.setDate(1); d.setHours(0, 0, 0, 0); return d; };

export const LEAD_VIEWS = {
  all:          { label: 'All leads',          match: () => true },
  pending:      { label: 'Awaiting action',    match: (l) => ['draft', 'submitted', 'under_review', 'assigned'].includes(l.status) },
  in_pipeline:  { label: 'In pipeline',        match: (l) => ['submitted', 'under_review', 'assigned', 'approved'].includes(effectiveStatus(l)) },
  submitted:    { label: 'New',                match: (l) => l.status === 'submitted' },
  under_review: { label: 'Processing',         match: (l) => l.status === 'under_review' },
  approved:     { label: 'Approved / Disbursed', match: (l) => countsAsApproved(l) },
  approved_only:{ label: 'Approved',           match: (l) => effectiveStatus(l) === 'approved' },
  cpv_done:     { label: 'CPV done',           match: (l) => !!l.cpvDone && !isClawedBack(l) },
  activated:    { label: 'Activated',          match: (l) => !!l.activateDone && !isClawedBack(l) },
  disbursed:    { label: 'Disbursed',          match: (l) => effectiveStatus(l) === 'disbursed' },
  rejected:     { label: 'Rejected',           match: (l) => l.status === 'rejected' },
  clawed_back:  { label: 'Clawed back',        match: (l) => isClawedBack(l) },
  // "This month" views for the agent's Performance This Month panel (same maths as /leads/stats).
  month_submitted: { label: 'Submitted this month', match: (l) => l.status !== 'draft' && new Date(l.createdAt) >= monthStart() },
  month_approved:  { label: 'Approved this month',  match: (l) => countsAsApproved(l) && new Date(l.createdAt) >= monthStart() },
  referral_pending: { label: 'Referral bonus pending', match: (l) => (l.agencyOverrideAmount || 0) > 0 && l.agencyOverrideStatus === 'pending' },
  referral_paid:    { label: 'Referral bonus paid',    match: (l) => (l.agencyOverrideAmount || 0) > 0 && l.agencyOverrideStatus === 'paid' },
};

export const getLeadView = (key) => (key && LEAD_VIEWS[key]) || null;

/**
 * URL-driven tab + view state for lead list pages.
 * ?tab=active|rejected|archive picks the starting tab; ?view=<LEAD_VIEWS key>
 * overrides the tab filter until the user clicks a tab or clears it.
 */
export function useLeadView(defaultTab = 'active') {
  const [params, setParams] = useSearchParams();
  const view = getLeadView(params.get('view'));
  // The tab lives in the URL (?tab=) only, so what is shown and the address never
  // disagree, and Back from a lead returns to the same tab.
  const leadsTab = params.get('tab') || defaultTab;

  const clearView = () => {
    const next = new URLSearchParams(params);
    next.delete('view');
    next.delete('tab');
    setParams(next, { replace: true });
  };
  // Keep the tab in the URL (?tab=) so returning to this page lands on the same tab.
  const setLeadsTab = (t) => {
    const next = new URLSearchParams(params);
    next.delete('view');
    next.set('tab', t);
    setParams(next, { replace: true });
  };
  // Tabs highlight nothing while a view is active, since the view replaces the tab filter.
  const tabsActiveKey = view ? '__view' : leadsTab;

  return { view, leadsTab, setLeadsTab, tabsActiveKey, clearView };
}
