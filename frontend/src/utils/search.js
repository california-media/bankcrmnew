// Case-insensitive "contains" match of a search query against any of the given values.
// Empty query matches everything; null/undefined values are ignored.
export const matchesSearch = (query, ...values) => {
  const q = (query || '').trim().toLowerCase();
  if (!q) return true;
  return values.some((v) => v != null && String(v).toLowerCase().includes(q));
};
