// The monthly slab bonus of small agencies on the admin pages: the sums and the
// words around them. Cards and accounts: `from` is a number of leads, the extra
// is in AED. Loans: `from` is an AED loan total, the extra is a %.
// The server works out the real bonus (services/slabBonus.service).
import dayjs from 'dayjs';

export const MAX_SLABS = 4;
const NOUN = { credit_card: 'cards', loan: 'loans', account: 'accounts' };

/** Where the first slab always starts. */
export const firstFrom = (type) => (type === 'loan' ? 0 : 1);

const number = (n) => Number(n || 0).toLocaleString();
const aedText = (n) => `AED ${number(n)}`;
/** An amount or extra as text: AED, or % for loans. */
export const amountText = (n, type) => (type === 'loan' ? `${n}%` : aedText(n));
const fromText = (n, type) => (type === 'loan' ? aedText(n) : number(n));

export const monthLabel = (month) => dayjs(`${month}-01`).format('MMMM YYYY');

const isEmpty = (v) => v === null || v === undefined || v === '';
const isFilled = (slab) => !isEmpty(slab.from) && !isEmpty(slab.extra);

/** "to 50", "to below AED 1,000,000" or "and more"; '' while the next slab has no start yet. */
export const slabEndText = (slabs, index, type) => {
  const next = slabs[index + 1];
  if (!next) return 'and more';
  if (isEmpty(next.from)) return '';
  return type === 'loan' ? `to below ${aedText(next.from)}` : `to ${number(next.from - 1)}`;
};

export const addSlab = (slabs, type) =>
  [...slabs, slabs.length ? { from: null, extra: null } : { from: firstFrom(type), extra: 0 }];

/** Why these slabs cannot be saved, or null. The server checks the same. */
export const slabsError = (slabs, type) => {
  if (!slabs.every(isFilled)) return 'Fill in every slab, or remove the empty one.';
  if (type !== 'loan' && slabs.some((s) => !Number.isInteger(s.from))) return `A slab starts at a whole number of ${NOUN[type]}.`;
  if (slabs.some((s, i) => i > 0 && s.from <= slabs[i - 1].from)) return 'The start of a slab must be higher than the one before it.';
  if (type === 'loan' && slabs.some((s) => s.extra > 100)) return 'The extra for loans cannot be above 100%.';
  return null;
};

// How many leads (or AED of loans) get which extra when the month ends at `reached`.
const bonusParts = ({ slabs, countFrom }, type, reached) => {
  if (countFrom === 'first') {
    const slab = slabs.findLast((s) => s.from <= reached);
    return slab ? [{ size: reached, extra: slab.extra }] : [];
  }
  const start = firstFrom(type);
  return slabs
    .map((s, i) => ({ size: Math.min(reached + start, slabs[i + 1]?.from ?? Infinity) - s.from, extra: s.extra }))
    .filter((p) => p.size > 0);
};

/** One example month that reaches the highest slab, with its sum. '' while the slabs are not complete. */
export const exampleText = ({ slabs, countFrom }, type) => {
  if (!slabs.length) return `No slabs: there is no bonus for ${NOUN[type]}.`;
  if (slabsError(slabs, type)) return '';
  const top = slabs.at(-1).from;
  const isLoan = type === 'loan';
  const reached = isLoan ? top * 1.5 || 1000000 : Math.ceil((top + 9) / 10) * 10;
  const parts = bonusParts({ slabs, countFrom }, type, reached);
  const total = parts.reduce((sum, p) => sum + (isLoan ? (p.size * p.extra) / 100 : p.size * p.extra), 0);
  const sum = parts.map((p) => (isLoan ? `${p.extra}% of ${aedText(p.size)}` : `${number(p.size)} × ${aedText(p.extra)}`)).join(' + ');
  const month = isLoan ? `loans of ${aedText(reached)}` : `${number(reached)} ${NOUN[type]}`;
  return `Example: ${month} in the month = ${sum} = ${aedText(Math.round(total * 100) / 100)} bonus.`;
};

const COUNTED = {
  first: { loan: 'Counted from AED 0.', other: 'Counted from number 1.' },
  slab: { loan: "Counted from the slab's first amount.", other: "Counted from the slab's first number." },
};

export const slabsInWords = ({ slabs, countFrom }, type) => {
  if (!slabs?.length) return 'No slabs, no bonus.';
  const isOneNumber = (i) => type !== 'loan' && slabs[i + 1]?.from === slabs[i].from + 1;
  const range = (s, i) => (isOneNumber(i) ? fromText(s.from, type) : `${fromText(s.from, type)} ${slabEndText(slabs, i, type)}`);
  const list = slabs.map((s, i) => `${range(s, i)}: ${s.extra ? amountText(s.extra, type) : 'no extra'}.`);
  return [...list, COUNTED[countFrom === 'slab' ? 'slab' : 'first'][type === 'loan' ? 'loan' : 'other']].join(' ');
};

/** A saved set in words. */
export const slabSetInWords = (set, type) => `From ${monthLabel(set.fromMonth)}: ${set.useCommon ? 'common slabs.' : slabsInWords(set, type)}`;

/** The set that counts in a month: the newest one that has started. `sets` = newest first. */
export const setInMonth = (sets, month) => sets.find((s) => s.fromMonth <= month) || null;

/** What the editor shows for a month. `data` = one product type from the API. */
export const slabDraft = ({ sets, common }, month, isAgency) => {
  const set = setInMonth(sets, month);
  const useCommon = isAgency && (!set || !!set.useCommon);
  const shown = useCommon ? common : set;
  return {
    fromMonth: month,
    useCommon,
    countFrom: shown?.countFrom || 'first',
    slabs: (shown?.slabs || []).map(({ from, extra }) => ({ from, extra })),
  };
};

const sameSlabs = (a, b) => a.length === b.length && a.every((s, i) => s.from === b[i].from && s.extra === b[i].extra);

/** Would saving this draft change what counts from its month on? */
export const slabDraftChanged = (draft, data, isAgency) => {
  const saved = slabDraft(data, draft.fromMonth, isAgency);
  if (draft.useCommon !== saved.useCommon) return true;
  if (draft.useCommon) return false;
  return draft.countFrom !== saved.countFrom || !sameSlabs(draft.slabs, saved.slabs);
};

/** What the chosen "Starts from" month means for the bonuses. */
export const slabMonthNote = (sets, month, currentMonth) => {
  if (month > currentMonth) return `The new slabs start in ${monthLabel(month)}. Until then nothing changes.`;
  const next = sets.findLast((s) => s.fromMonth > month);
  const notes = [month === currentMonth
    ? `${monthLabel(month)} is still running: the whole month uses the new slabs.`
    : `Bonuses from ${monthLabel(month)} that are not paid yet are worked out with the new slabs. Paid ones stay as they are.`];
  if (next) notes.push(`From ${monthLabel(next.fromMonth)} the slabs saved for that month are used.`);
  return notes.join(' ');
};
