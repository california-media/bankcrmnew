// Short bank codes for customer referral links (`/ref/<agent>?bank=ENBD`), 2026-12-17.
// A new bank gets a code made from its name; after that only admin changes it by hand
// (renaming the bank keeps the code, so links already sent keep working).

const CODE_RE = /^[A-Za-z0-9]{2,12}$/;
const SKIP_WORDS = new Set(['of', 'the', 'by', 'and']);
const MAX_AUTO_LEN = 8;

const isValidBankCode = (code) => CODE_RE.test(String(code || ''));

// "Abu Dhabi Commercial Bank" -> ADCB, "Emirates NBD" -> ENBD (an all-caps word stays whole),
// "Commercial Bank of Dubai" -> CBD, one word -> the word itself ("RAKBANK").
function codeFromName(name) {
  const words = String(name || '')
    .split(/\s+/)
    .map((w) => w.replace(/[^A-Za-z0-9]/g, ''))
    .filter(Boolean);
  const kept = words.filter((w) => !SKIP_WORDS.has(w.toLowerCase()));
  const list = kept.length ? kept : words;
  const code = list.length === 1
    ? list[0]
    : list.map((w) => (w.length >= 2 && /[A-Z]/.test(w) && w === w.toUpperCase() ? w : w[0])).join('');
  const out = code.toUpperCase().slice(0, MAX_AUTO_LEN);
  return out.length >= 2 ? out : 'BANK';
}

// `base`, or base2, base3… when another bank already has it (case ignored).
function withSuffix(base, taken) {
  if (!taken.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const next = `${base}${n}`;
    if (!taken.has(next.toLowerCase())) return next;
  }
}

const takenCodes = (banks, excludeId) => new Set(
  banks
    .filter((b) => b.code && String(b._id) !== String(excludeId || ''))
    .map((b) => String(b.code).trim().toLowerCase())
    .filter(Boolean),
);

// A free code for this name, checked against every bank in the database.
async function uniqueBankCode(Bank, name, excludeId) {
  const banks = await Bank.find({}, '_id code').lean();
  return withSuffix(codeFromName(name), takenCodes(banks, excludeId));
}

// Is this code already used by another bank? (case ignored; code must already be valid)
async function bankCodeTaken(Bank, code, excludeId) {
  const filter = { code: new RegExp(`^${code}$`, 'i') };
  if (excludeId) filter._id = { $ne: excludeId };
  return !!(await Bank.exists(filter));
}

// One-time fill for existing banks: keep each valid code the first time it appears (oldest
// bank first); give a code to banks with none, a bad one, or one an older bank already has.
// banks: [{ _id, name, code, createdAt }] -> [{ _id, name, from, to }] for the banks that change.
function planBankCodes(banks) {
  const ordered = [...banks].sort((a, b) => (new Date(a.createdAt || 0) - new Date(b.createdAt || 0))
    || String(a._id).localeCompare(String(b._id)));
  const taken = new Set();
  const keep = new Set();
  ordered.forEach((b) => {
    const code = String(b.code || '').trim();
    if (isValidBankCode(code) && !taken.has(code.toLowerCase())) {
      taken.add(code.toLowerCase());
      keep.add(String(b._id));
    }
  });
  const changes = [];
  ordered.forEach((b) => {
    if (keep.has(String(b._id))) return;
    const current = String(b.code || '').trim();
    const cleaned = current.replace(/[^A-Za-z0-9]/g, '').slice(0, 10);
    const base = cleaned.length >= 2 ? cleaned : codeFromName(b.name);
    const to = withSuffix(base, taken);
    taken.add(to.toLowerCase());
    changes.push({ _id: b._id, name: b.name, from: b.code ?? null, to });
  });
  return changes;
}

module.exports = { isValidBankCode, codeFromName, withSuffix, uniqueBankCode, bankCodeTaken, planBankCodes };
