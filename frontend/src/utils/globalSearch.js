// Agent global search (same rules as the mobile app's global search). Runs in the browser over lists the
// portal already serves: GET /leads/mine and the three product lists. Every typed word must appear somewhere
// in a row's text; case, accents and Arabic letter variants are ignored, and phone numbers match however they
// were typed or stored. Plain JS with no JSX, so `npm test` (node --test) can run it.

/** Longest query read (characters) and most words used; extra text is ignored. */
export const MAX_QUERY = 60;
const MAX_WORDS = 6;

/** Arabic vowel marks, maddah / hamza marks, superscript alef and tatweel. */
const ARABIC_MARKS = /[ً-ٰٕـ]/g;
const PHONE_LIKE = /^[\d\s+\-().]+$/;

/** Lower case, no accents, Arabic letter variants folded (أ إ آ → ا, ى → ي, ة → ه), single spaces. */
export function normalizeText(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(ARABIC_MARKS, '')
    .replace(/[أإآٱ]/g, 'ا')
    .replace(/ى/g, 'ي')
    .replace(/ة/g, 'ه')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/** A UAE number's local digits: drops a leading 00971, 971 or 0, unless that would leave fewer than 3 digits. */
function localDigits(digits) {
  for (const prefix of ['00971', '971', '0']) {
    if (digits.startsWith(prefix) && digits.length - prefix.length >= 3) return digits.slice(prefix.length);
  }
  return digits;
}

/**
 * The words to look for. A query made only of digits and phone punctuation (4+ digits) is one number, read as
 * its local digits, so "050 123 4567", "+971 50 123 4567" and "971501234567" all look for "501234567".
 */
export function searchWords(query) {
  const raw = String(query ?? '').slice(0, MAX_QUERY).trim();
  const digits = raw.replace(/\D/g, '');
  if (PHONE_LIKE.test(raw) && digits.length >= 4) return [localDigits(digits)];
  const words = normalizeText(raw).split(' ').filter(Boolean);
  return [...new Set(words)].slice(0, MAX_WORDS);
}

/** `{ item, text, primary }` per item: `text` is what every word is looked for in, `primary` the main label. */
export function buildIndex(items, parts, primary) {
  return items.map((item) => ({
    item,
    text: normalizeText(parts(item).filter(Boolean).join(' ')),
    primary: normalizeText(primary(item)),
  }));
}

/** Rows containing every word, label-starts-with-the-first-word rows first: `{ items: first `limit`, total }`. */
export function searchIndex(index, words, limit) {
  if (!words.length) return { items: [], total: 0 };
  const first = words[0];
  const hits = index.filter((e) => words.every((w) => e.text.includes(w)));
  const ranked = [...hits.filter((e) => e.primary.startsWith(first)), ...hits.filter((e) => !e.primary.startsWith(first))];
  return { items: ranked.slice(0, limit).map((e) => e.item), total: hits.length };
}

/** `snake_case` enum values read as words ("auto_loan" → "auto loan"). */
const enumWords = (...values) => values.map((v) => (v ? String(v).replace(/_/g, ' ') : v));

/**
 * The agent's own leads (GET /leads/mine): client name, lead number (with or without dashes), product, bank,
 * status, phone digits and email. The phone and email are matched but never shown in a result row.
 */
export function indexLeads(leads, productLabelOf) {
  return buildIndex(
    leads,
    (l) => {
      const number = l.leadNumber || '';
      return [
        l.customerName,
        number,
        number.replace(/-/g, ''),
        productLabelOf(l),
        ...enumWords(l.productType, l.accountType, l.status),
        l.bank?.name,
        l.bank?.code,
        // The stored digits already end with the local number, so a local-number word matches them.
        (l.phone || '').replace(/\D/g, ''),
        l.email,
      ];
    },
    (l) => l.customerName || '',
  );
}

/** Products: name, bank, the product-type label (e.g. "Car Loan") and the stored type words. */
export function indexProducts(products, categoryLabelOf) {
  return buildIndex(
    products,
    (p) => [
      p.name,
      p.bank?.name,
      categoryLabelOf(p),
      ...enumWords(
        p.productType,
        p.productType === 'credit_card' ? p.cardType : null,
        p.productType === 'loan' ? p.loanCategory : null,
        p.productType === 'loan' ? p.loanType : null,
        p.productType === 'account' ? p.accountCategory : null,
      ),
    ],
    (p) => p.name || '',
  );
}

/** Agent portal pages a search can open, sidebar order; the first QUICK_LINK_COUNT are the "Quick links". */
const AGENT_PAGES = [
  { key: 'new-lead', title: 'New Lead', sub: 'Refer a client for a product', path: '/agent/leads/new', icon: 'new' },
  { key: 'leads', title: 'My Leads', sub: 'Your referrals and their status', path: '/agent/leads', icon: 'leads' },
  { key: 'products', title: 'Products', sub: 'All banks, products and rewards', path: '/agent/products', icon: 'products' },
  { key: 'payouts', title: 'Payouts', sub: 'Rewards earned, pending and paid', path: '/agent/commissions', icon: 'payouts' },
  { key: 'reports', title: 'Reports', sub: 'Your performance', path: '/agent/reports', icon: 'reports' },
  { key: 'support', title: 'Support', sub: 'Help and support tickets', path: '/agent/support', icon: 'support' },
  { key: 'dashboard', title: 'Dashboard', sub: 'Your overview', path: '/agent', icon: 'dashboard' },
  { key: 'sub-agents', title: 'My Sub-Agents', sub: 'Your sub-agents', path: '/agent/sub-agents', icon: 'subAgents', superAgentOnly: true, smallAgency: { title: 'My Agents', sub: 'Your agents' } },
  { key: 'sub-agent-leads', title: 'Sub-Agent Leads', sub: 'Leads from your sub-agents', path: '/agent/sub-agent-leads', icon: 'subAgentLeads', superAgentOnly: true, smallAgency: { title: "Agents' Leads", sub: 'Leads from your agents' } },
  { key: 'agent-amounts', title: 'Agent Amounts', sub: 'What your agents get per product', path: '/agent/agent-amounts', icon: 'agentAmounts', agentRatesOnly: true },
  { key: 'notifications', title: 'Notifications', sub: 'Updates on your leads', path: '/agent/notifications', icon: 'notifications' },
  { key: 'profile', title: 'Profile and settings', sub: 'Your details, password and rewards account', path: '/agent/profile', icon: 'profile' },
  { key: 'resources', title: 'Resources', sub: 'Guides for partners', path: '/agent/resources', icon: 'resources' },
  { key: 'terms', title: 'Terms and conditions', sub: 'Referral Partner terms', path: '/terms', icon: 'terms' },
];

export const QUICK_LINK_COUNT = 6;

/** The pages this user has. A small agency is a super agent with its own words; `canSetAgentRates` opens its Agent Amounts. */
export const agentSearchPages = ({ isSuperAgent, isSmallAgency, canSetAgentRates }) => AGENT_PAGES
  .filter((p) => (!p.superAgentOnly || isSuperAgent) && (!p.agentRatesOnly || (isSmallAgency && canSetAgentRates)))
  .map((p) => (isSmallAgency ? { ...p, ...p.smallAgency } : p));

export const indexPages = (pages) => buildIndex(pages, (p) => [p.title, p.sub], (p) => p.title);

/**
 * Where the search words appear in a row's text, as merged [start, end) ranges on the plain string (never
 * HTML). Ignores case; a word the text does not literally contain (an accent-free or phone match) marks nothing.
 */
export function highlightRanges(text, words) {
  const lower = String(text ?? '').toLowerCase();
  const found = [];
  for (const word of words) {
    if (!word) continue;
    for (let at = lower.indexOf(word); at !== -1; at = lower.indexOf(word, at + 1)) found.push([at, at + word.length]);
  }
  found.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [start, end] of found) {
    const last = merged[merged.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else merged.push([start, end]);
  }
  return merged;
}
