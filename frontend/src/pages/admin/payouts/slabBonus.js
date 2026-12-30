import { clawbackDeductions } from '../../../utils/clawback.js';
import { matchesSearch } from '../../../utils/search.js';

// Slab bonus rows (GET /small-agencies/slab-bonuses) in words, and what paying one sends.

export const PRODUCT_TYPES = { credit_card: 'Cards', loan: 'Loans', account: 'Accounts' };
export const BONUS_STATUS = {
  pending: { label: 'To pay', color: 'gold' },
  running: { label: 'Running', color: 'blue' },
  paid: { label: 'Paid', color: 'green' },
  none: { label: 'No bonus', color: 'default' },
};

/** The agreed amounts of small agencies are for these two admins only (the server refuses the others). */
export const canSeeSlabBonus = (user) => user?.role === 'admin' && (!user.adminScope || user.adminScope === 'finance');

const isLoan = (row) => row.productType === 'loan';
const number = (n) => Number(n || 0).toLocaleString('en-US');
const aed = (n) => `AED ${number(n)}`;
const volume = (row, n) => (isLoan(row) ? aed(n) : number(n));
const extraText = (row, extra) => (!(extra > 0) ? 'no extra' : isLoan(row) ? `+${number(extra)}%` : `+${aed(extra)} each`);

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const monthText = (month) => {
  const [year, m] = String(month || '').split('-');
  return MONTHS[Number(m) - 1] ? `${MONTHS[Number(m) - 1]} ${year}` : '—';
};

/** One line per slab, e.g. "51 to 100: +AED 50 each". */
export const slabLines = (row) => (row.slabs || []).map(({ from, extra }, i, all) => {
  const next = all[i + 1]?.from;
  const range = next == null ? `${volume(row, from)} and more`
    : isLoan(row) ? `${aed(from)} up to ${aed(next)}`
    : next - 1 > from ? `${number(from)} to ${number(next - 1)}`
    : number(from);
  return `${range}: ${extraText(row, extra)}`;
});

export const slabReachedText = (row) => (row.reached ? `From ${volume(row, row.reached.from)}: ${extraText(row, row.reached.extra)}` : null);
export const nextSlabText = (row) => (row.next ? `${volume(row, row.next.missing)} more to reach ${volume(row, row.next.from)}` : null);

export const countRuleText = (row) => {
  if (row.countFrom === 'slab') {
    return isLoan(row) ? "Each slab's % counts only for the part of the loan total inside it." : "Each slab's extra counts only for the leads inside it.";
  }
  return isLoan(row) ? 'The whole loan total of the month gets the % of the slab reached.' : 'Every lead of the month gets the extra of the slab reached.';
};

export const leadsText = (count) => `${number(count)} lead${Number(count) === 1 ? '' : 's'}`;
export const volumeText = (row) => (isLoan(row) ? aed(row.loanTotal) : leadsText(row.count));

/** Rows to pay first, then the newest month. */
export const filterBonuses = (rows, { status, month, search } = {}) => (rows || [])
  .filter((r) => (!status || r.status === status)
    && (!month || r.month === month)
    && matchesSearch(search, r.agency?.companyName, r.agency?.name, r.agency?.email))
  .sort((a, b) => (b.status === 'pending') - (a.status === 'pending') || String(b.month).localeCompare(String(a.month)));

/** Paying it repays the agency's clawback debt first: { deducted, sent }. */
export const bonusPayment = (row) =>
  clawbackDeductions([{ agentId: row.agency?._id, net: row.total, due: row.agency?.clawbackDue }]);
