// A link typed without a scheme ("bank.ae/offer") would be saved as a link
// relative to our own site, so https:// is added. Links that already have a
// scheme, or point inside the site (/path, #anchor), are kept as typed.
export function withScheme(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  if (/^(https?:|mailto:|tel:)/i.test(u) || u.startsWith('/') || u.startsWith('#')) return u;
  return `https://${u}`;
}
