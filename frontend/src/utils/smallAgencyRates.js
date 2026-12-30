// The agreed amounts of a small agency on the admin pages: who may see them, what
// the typed amounts come to, and the history in words. The server works out the
// same (services/smallAgency.service) and has the last word.
import { matchesSearch } from './search.js';
import { amountText, slabSetInWords } from './smallAgencySlabs.js';

export const PRODUCT_TYPES = [
  { value: 'credit_card', label: 'Cards' },
  { value: 'loan', label: 'Loans' },
  { value: 'account', label: 'Accounts' },
];
const typeLabel = (type) => PRODUCT_TYPES.find((t) => t.value === type)?.label || '';

/** Agreed amounts are for the super admin and the finance admin; only the super admin changes them. */
export const canSeeRates = (user) => user?.role === 'admin' && (!user.adminScope || user.adminScope === 'finance');
export const canChangeRates = (user) => user?.role === 'admin' && !user.adminScope;

/** A small agency goes by its company; a super agent by its own name. */
export const partnerName = (partner) => (partner?.isSmallAgency && partner.companyName) || partner?.name || partner?.email || '';

const OWN = { total: 'ownTotal', agentAmount: 'ownAgentAmount' };
const round = (n) => Math.round(n * 10000) / 10000;

/**
 * One salary level with what was typed: `edit` = { total?, agentAmount? }, null = emptied (default).
 * A typed agent amount above the agency amount cannot be saved. A saved one that is
 * above it (the agency amount was lowered later) is cut by the server.
 */
export const workOutLevel = (level, edit = {}, slabExtra = 0) => {
  const typed = (field) => (edit[field] === undefined ? level[OWN[field]] : edit[field]);
  const ownTotal = typed('total');
  const ownAgentAmount = typed('agentAmount');
  const total = ownTotal ?? level.defaultTotal;
  const wanted = ownAgentAmount ?? level.normalAgent;
  const isEdited = Object.keys(edit).length > 0;
  return {
    ownTotal,
    ownAgentAmount,
    total,
    agentAmount: Math.min(wanted, total),
    agentTooHigh: isEdited && ownAgentAmount !== null && ownAgentAmount > total,
    agentCut: wanted > total,
    aboveBank: total > level.bankPays,
    aboveBankWithBonus: round(total + (slabExtra || 0)) > level.bankPays,
  };
};

const without = (object, key) => Object.fromEntries(Object.entries(object).filter(([k]) => k !== key));
const setOrDrop = (object, key, value) =>
  (value === undefined || (typeof value === 'object' && value && !Object.keys(value).length) ? without(object, key) : { ...object, [key]: value });

/** Keeps a typed amount in `edits` ({ productId: { level: { field: value } } }). The saved amount again = no edit. */
export const withEdit = (edits, row, levelId, field, value) => {
  const saved = row.levels.find((l) => l.level === levelId)[OWN[field]];
  const product = edits[row.product._id] || {};
  const level = setOrDrop(product[levelId] || {}, field, value === saved ? undefined : value);
  return setOrDrop(edits, row.product._id, setOrDrop(product, levelId, level));
};

/** `edit` = the edits of this product. A row to check can be saved as it is: that confirms it. */
export const rowState = (row, edit = {}) => {
  const edited = Object.keys(edit).length > 0;
  const blocked = row.levels.some((l) => workOutLevel(l, edit[l.level]).agentTooHigh);
  return { edited, blocked, canSave: !blocked && (edited || row.levels.some((l) => l.checkAmount)) };
};

/** The body for the server: only typed fields, so nobody else's change is overwritten. */
export const bracketsToSave = (row, edit = {}) => {
  const typed = row.levels.filter((l) => edit[l.level]).map((l) => ({ level: l.level, ...edit[l.level] }));
  return typed.length ? typed : row.levels.map((l) => ({ level: l.level }));
};

export const hasOwnAmounts = (rows) => rows.some((r) => r.levels.some((l) => l.ownTotal !== null || l.ownAgentAmount !== null));

export const filterRates = (rows, { bank, search }) => rows.filter((r) => r.levels.length
  && (!bank || r.product.bank?._id === bank)
  && matchesSearch(search, r.product.name, r.product.bank?.name));

export const banksOf = (rows) => [...new Map(rows.filter((r) => r.product.bank).map((r) => [r.product.bank._id, r.product.bank.name]))]
  .map(([value, label]) => ({ value, label }))
  .sort((a, b) => a.label.localeCompare(b.label));

// ---- history ----

const AMOUNT_OF = { total: 'Agency gets', agentAmount: 'Its agents get' };
const salaryText = (salary) => (salary ? `salary from ${Number(salary).toLocaleString()}` : 'any salary');

const HISTORY = {
  rate: ({ productName, productType, changes }) => {
    const amount = (n) => (n === null || n === undefined ? 'Default' : amountText(n, productType));
    return {
      subject: productName || '',
      lines: changes.map((c) => ({ label: `${AMOUNT_OF[c.field]}, ${salaryText(c.minimumSalary)}`, from: amount(c.from), to: amount(c.to) })),
    };
  },
  permission: ({ changes }) => ({
    subject: "May change its agents' amounts",
    lines: changes.map((c) => ({ label: '', from: c.from ? 'On' : 'Off', to: c.to ? 'On' : 'Off' })),
  }),
  slab: ({ productType, changes, common }) => ({
    subject: common ? 'Common slabs' : 'Slabs',
    // `from` = what was saved for the same month before; null when that month had no slabs of its own.
    lines: changes.map((c) => ({ label: '', from: c.from ? slabSetInWords(c.from, productType) : '', to: slabSetInWords(c.to, productType) })),
  }),
};

/** One entry of the history for the table: { subject, type, lines: [{ label, from, to }] }. */
export const historyRow = (entry) => ({
  _id: entry._id,
  createdAt: entry.createdAt,
  byName: entry.byName || '',
  type: typeLabel(entry.productType),
  ...HISTORY[entry.kind](entry),
});
