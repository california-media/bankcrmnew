import { sortTiers } from './salaryTiers.js';

// The salary tiers in the card editor. Every saved tier has a fixed id (`level`):
// the amounts agreed with a small agency hang on it, so an edit must never lose
// it. The popup has no field for it.

/** The tiers after the popup is saved: `index` = the edited tier, null = a new one (its id comes from the server). */
export const withTier = (rows, index, tier) =>
  sortTiers(index == null ? [...rows, tier] : rows.map((r, i) => (i === index ? { ...r, ...tier } : r)));

/** What is left when a salary-based card becomes Fixed. */
export const onlyLowestTier = (rows) => {
  const filled = rows.filter((r) => r?.minimumSalary != null);
  return [filled.length ? sortTiers(filled)[0] : rows[0]];
};
