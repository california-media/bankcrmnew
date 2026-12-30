// Salary-based credit cards: a card with 2+ commission brackets. Each bracket
// is a tier starting at its minimumSalary ("From"); a tier runs up to the next
// tier's From - 1, the top tier has no upper end. The client's salary picks the
// tier — same rule as the backend's findBracket in commission.service.

export const isSalaryBased = (brackets) => (brackets || []).length > 1;

export const sortTiers = (brackets) =>
  [...(brackets || [])].sort((a, b) => a.minimumSalary - b.minimumSalary);

export const lowestTierSalary = (brackets) => sortTiers(brackets)[0]?.minimumSalary ?? null;

// Highest tier whose From the salary reaches; null when below every tier or no salary.
export const tierForSalary = (brackets, salary) => {
  if (salary == null || salary === '') return null;
  const eligible = sortTiers(brackets).filter((b) => b.minimumSalary <= Number(salary));
  return eligible.length ? eligible[eligible.length - 1] : null;
};

// Upper end of the tier starting at `from`: next higher From - 1, or null for the top tier.
export const tierUpperSalary = (brackets, from) => {
  if (from == null) return null;
  const higher = (brackets || [])
    .map((b) => b?.minimumSalary)
    .filter((v) => v != null && v > from);
  return higher.length ? Math.min(...higher) - 1 : null;
};

// "5,000 – 7,999" / "15,000+" (numbers only; callers add the currency).
export const tierRangeText = (brackets, from) => {
  const to = tierUpperSalary(brackets, from);
  const fmt = (n) => Number(n || 0).toLocaleString();
  return to == null ? `${fmt(from)}+` : `${fmt(from)} – ${fmt(to)}`;
};
