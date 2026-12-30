// A small agency's slab bonus (GET /small-agencies/mine/slab-bonus) in words. The server works out the
// amounts; this is only what the page says about them. Amounts are plain "AED 1,234" text (pages swap the
// symbol in with withDirham), so `npm test` can run it without a browser.

const WORDS = { credit_card: ['card', 'cards'], account: ['account', 'accounts'] };
const number = (n) => Number(n || 0).toLocaleString();
const money = (n) => `AED ${number(n)}`;
const counted = (n, productType) => `${number(n)} ${WORDS[productType][n === 1 ? 0 : 1]}`;
const isLoan = (productType) => productType === 'loan';
const volumeOf = (row) => Number(isLoan(row.productType) ? row.loanTotal : row.count) || 0;

/** What counts for the slab: "44 cards", or the loan total. */
export const volumeText = (row) => (isLoan(row.productType) ? money(row.loanTotal) : counted(row.count || 0, row.productType));

/** "AED 50 extra per card", "0.1% extra", "No extra". `word` = '' leaves the word "extra" out. */
export const extraText = (extra, productType, word = ' extra') => {
  if (!(extra > 0)) return 'No extra';
  return isLoan(productType) ? `${extra}%${word}` : `${money(extra)}${word} per ${WORDS[productType][0]}`;
};

export const progressText = (row) => {
  const { next, productType } = row;
  if (!next) return 'You reached the highest slab';
  const missing = isLoan(productType)
    ? `${money(next.missing)} more in loans`
    : `${number(next.missing)} more ${WORDS[productType][next.missing === 1 ? 0 : 1]}`;
  return `${missing} to reach ${extraText(next.extra, productType)}`;
};

/** How far the month is on the way to the next slab, in %. 100 only when there is no next slab. */
export const progressPercent = (row) => {
  if (!row.next) return 100;
  return Math.max(0, Math.min(99, Math.floor((volumeOf(row) / row.next.from) * 100)));
};

const rangeText = (slabs, i, productType) => {
  const { from } = slabs[i];
  const end = slabs[i + 1]?.from;
  if (isLoan(productType)) {
    if (from > 0) return `From ${money(from)}`;
    return end === undefined ? 'Any amount' : `Below ${money(end)}`;
  }
  if (end === undefined) return `${number(from)} and more`;
  return end - 1 === from ? number(from) : `${number(from)} to ${number(end - 1)}`;
};

/** The slab table: `[{ key, range, extra, reached }]`. */
export const slabRows = (row) => (row.slabs || []).map((slab, i, slabs) => ({
  key: slab.from,
  range: rangeText(slabs, i, row.productType),
  extra: extraText(slab.extra, row.productType, ''),
  reached: row.reached?.from === slab.from,
}));

/** `countFrom` in words: 'first' = everything gets the slab reached, 'slab' = each lead its own slab. */
export const countingRule = (countFrom, productType) => {
  if (isLoan(productType)) {
    return countFrom === 'first'
      ? 'The whole loan total gets the extra of the slab you reach.'
      : 'Each part of the loan total gets the extra of the slab it is in.';
  }
  const [one] = WORDS[productType];
  return countFrom === 'first'
    ? `Every ${one} of the month gets the extra of the slab you reach.`
    : `Each ${one} gets the extra of the slab its own number is in.`;
};

const STATUS = {
  running: { color: 'blue', label: 'This month' },
  pending: { color: 'gold', label: 'Pending' },
  paid: { color: 'green', label: 'Paid' },
};
export const bonusStatus = (row) => STATUS[row.status] || { color: 'default', label: 'No bonus' };

/** What was kept from a paid bonus: the debt it repaid, and extras taken back afterwards. */
export const bonusNotes = (row) => [
  row.paid?.clawbackDeducted > 0 && `${money(row.paid.clawbackDeducted)} debt taken off`,
  row.takenBack > 0 && `${money(row.takenBack)} taken back`,
].filter(Boolean);
