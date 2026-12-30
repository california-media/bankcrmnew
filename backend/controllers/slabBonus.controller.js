const mongoose = require('mongoose');
const User = require('../models/User');
const SmallAgencySlab = require('../models/SmallAgencySlab');
const SmallAgencyChange = require('../models/SmallAgencyChange');
const { monthOf, slabsFor, checkSlabs, readRows, currentRows, payMonth } = require('../services/slabBonus.service');
const { PRODUCT_TYPES } = require('../utils/productLevels');
const { Refused, answer, nameOf, findAgency, checkType } = require('../utils/smallAgencyRequest');
const { createAndEmit } = require('../utils/notify');
const { saveTogether } = require('../utils/saveTogether');

// The monthly slab bonus of small agencies: the slabs and the payments
// (see services/slabBonus.service).

const TYPE_WORD = { credit_card: 'cards', loan: 'loans', account: 'accounts' };
const monthName = (month) => new Date(`${month}-15T00:00:00Z`).toLocaleString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });
const aed = (n) => `AED ${Number(n || 0).toLocaleString()}`;

const checkMonth = (month) => {
  if (typeof month !== 'string' || !/^20\d\d-(0[1-9]|1[0-2])$/.test(month)) throw new Refused(400, 'The month must look like 2026-12');
  return month;
};

const tell = async (recipients, data, actorId) => {
  try {
    await createAndEmit(recipients, { noCoordinatorCopy: true, ...data }, actorId);
  } catch (err) {
    console.error(`[slab bonus] notification "${data.title}" failed:`, err);
  }
};

// ---- the slabs ----

const values = (set) => (set ? { fromMonth: set.fromMonth, countFrom: set.countFrom, slabs: set.slabs.map(({ from, extra }) => ({ from, extra })) } : null);

/** Slabs of one product type: what counts now and every set that was saved. */
const typeOf = (sets, agencyId, productType) => {
  const month = monthOf(new Date());
  const now = slabsFor(sets, agencyId, productType, month);
  const own = sets
    .filter((s) => s.productType === productType && String(s.agency) === String(agencyId))
    .sort((a, b) => b.fromMonth.localeCompare(a.fromMonth))
    .map((s) => ({ ...values(s), updatedAt: s.updatedAt, ...(agencyId ? { useCommon: !!s.useCommon } : {}) }));
  if (!agencyId) return { now: values(now), sets: own };
  return { now: now && { ...values(now), source: now.source }, common: values(slabsFor(sets, null, productType, month)), sets: own };
};
const loadSets = (agencyId) => SmallAgencySlab.find({ agency: agencyId ? { $in: [null, agencyId] } : null }).lean();
const allTypes = async (agencyId) => {
  const sets = await loadSets(agencyId);
  return { currentMonth: monthOf(new Date()), types: Object.fromEntries(PRODUCT_TYPES.map((t) => [t, typeOf(sets, agencyId, t)])) };
};

/** Tells the agencies whose slabs are different now, or will be from the month chosen. */
const tellAgencies = async ({ agencyId, productType, fromMonth, before, after, actorId }) => {
  const current = monthOf(new Date());
  const month = fromMonth > current ? fromMonth : current;
  const agencies = agencyId
    ? [agencyId]
    : (await User.find({ role: 'agent', isSmallAgency: true, isActive: true, registrationStatus: { $ne: 'pending' } }).select('_id').lean()).map((a) => a._id);
  const seen = (sets, id) => {
    const { countFrom, slabs } = values(slabsFor(sets, id, productType, month)) || { slabs: [] };
    return JSON.stringify(slabs.length ? { countFrom, slabs } : {});
  };
  const changed = agencies.map(String).filter((id) => seen(before, id) !== seen(after, id));
  if (!changed.length) return;
  await tell(changed, {
    type: 'announcement',
    title: 'Your monthly bonus was changed',
    body: `The slabs for ${TYPE_WORD[productType]} are different from ${monthName(fromMonth)} on. ${fromMonth > current ? 'From that month you' : 'You'} see them in Payouts (in the app: Wallet).`,
  }, actorId);
};

const saveSlabs = async ({ agencyId, body, by }) => {
  const productType = checkType(body?.productType);
  const fromMonth = checkMonth(body.fromMonth);
  const useCommon = !!agencyId && body.useCommon === true;
  if (!useCommon && !['first', 'slab'].includes(body.countFrom)) throw new Refused(400, 'countFrom must be first or slab');
  const next = useCommon
    ? { useCommon, countFrom: 'first', slabs: [] }
    : { useCommon, countFrom: body.countFrom, slabs: checkSlabs(productType, body.slabs) };

  // `before` is for the notification only, so it also has the other agencies' own sets.
  const before = await SmallAgencySlab.find(agencyId ? { agency: { $in: [null, agencyId] }, productType } : { productType }).lean();
  const key = { agency: agencyId || null, productType, fromMonth };
  const set = await SmallAgencySlab.findOne(key) || new SmallAgencySlab(key);
  const asSaved = (s) => ({ fromMonth, useCommon: !!s.useCommon, countFrom: s.countFrom, slabs: s.slabs.map(({ from, extra }) => ({ from, extra })) });
  const from = set.isNew ? null : asSaved(set);
  const to = asSaved(next);
  if (JSON.stringify(from) !== JSON.stringify(to)) {
    set.set(next);
    await saveTogether(async (session) => {
      await set.save({ session });
      await SmallAgencyChange.create([{
        ...(agencyId ? { agency: agencyId } : { common: true }),
        kind: 'slab', productType, changes: [{ field: 'slabs', from, to }], by: by._id, byName: nameOf(by),
      }], { session });
    });
    const after = [...before.filter((s) => String(s._id) !== String(set._id)), set.toObject()];
    await tellAgencies({ agencyId, productType, fromMonth, before, after, actorId: by._id });
  }
  return typeOf(await loadSets(agencyId), agencyId, productType);
};

/** GET /api/small-agencies/slabs  (super admin, finance admin): the common slabs. */
exports.commonSlabs = answer(() => allTypes(null));

/** PUT /api/small-agencies/slabs  (super admin). Body: { productType, fromMonth, countFrom, slabs: [{ from, extra }] } */
exports.setCommonSlabs = answer((req) => saveSlabs({ agencyId: null, body: req.body, by: req.user }));

/** GET /api/small-agencies/:id/slabs  (super admin, finance admin) */
exports.agencySlabs = answer(async (req) => allTypes((await findAgency(req.params.id))._id));

/** PUT /api/small-agencies/:id/slabs  (super admin). As above, or useCommon: true = the common slabs from that month on. */
exports.setAgencySlabs = answer(async (req) => saveSlabs({ agencyId: (await findAgency(req.params.id))._id, body: req.body, by: req.user }));

// ---- the bonus ----

const shown = ({ month, productType, status, count, loanTotal, countFrom, slabs, reached, next, total, takenBack }) => ({
  month, productType, status, count, loanTotal, countFrom, slabs, reached, next, total, takenBack,
});
const forAdmin = (row, agency) => ({
  key: `${row.agencyId}-${row.month}-${row.productType}`,
  agency: agency && {
    _id: agency._id, name: agency.name, companyName: agency.companyName, email: agency.email, isActive: agency.isActive, clawbackDue: agency.clawbackDue || 0,
  },
  ...shown(row),
  waitingForBank: row.waitingForBank,
  paid: row.paid && {
    paidAt: row.paid.paidAt, paidByName: row.paid.paidBy ? nameOf(row.paid.paidBy) : '', clawbackDeducted: row.paid.clawbackDeducted, amountSent: row.paid.amountSent,
  },
});
// The agency's own view: not whether the bank has paid MySilah, nor who paid it.
const forAgency = (row) => ({
  key: `${row.month}-${row.productType}`,
  ...shown(row),
  paid: row.paid && { paidAt: row.paid.paidAt, clawbackDeducted: row.paid.clawbackDeducted, amountSent: row.paid.amountSent },
});
const AGENCY_FIELDS = 'name companyName email isActive clawbackDue';

/** GET /api/small-agencies/slab-bonuses  (super admin, finance admin): every month of every small agency, newest first. */
exports.listBonuses = answer(async () => {
  const { rows, currentMonth } = await readRows();
  const agencies = await User.find({ _id: { $in: [...new Set(rows.map((r) => r.agencyId))] } }).select(AGENCY_FIELDS).lean();
  const byId = new Map(agencies.map((a) => [String(a._id), a]));
  return { currentMonth, rows: rows.map((r) => forAdmin(r, byId.get(r.agencyId) || null)) };
});

/**
 * POST /api/small-agencies/slab-bonuses/pay  (super admin, finance admin)
 * Body: { agency, month, productType, total }. total = the amount on the screen; 409 when it is not that any more.
 */
exports.payBonus = answer(async (req) => {
  const { agency: id, month, productType, total } = req.body || {};
  checkMonth(month);
  checkType(productType);
  if (!Number.isFinite(total)) throw new Refused(400, 'total must be the amount on the screen');
  const agency = await findAgency(id);
  const row = await payMonth({ agencyId: agency._id, month, productType, total, by: req.user._id });
  const { clawbackDeducted, amountSent } = row.paid;
  await tell([agency._id], {
    type: 'commission_paid',
    title: 'Monthly Bonus Paid',
    body: `${aed(amountSent)} paid for ${TYPE_WORD[productType]} in ${monthName(month)}.${clawbackDeducted > 0 ? ` ${aed(clawbackDeducted)} was used for clawback debt.` : ''}`,
  }, req.user._id);
  return forAdmin(row, await User.findById(agency._id).select(AGENCY_FIELDS).lean());
});

/** GET /api/small-agencies/mine/slab-bonus  (small agency): this month so far and the months before. */
exports.myBonus = answer(async (req) => {
  if (!req.user.isSmallAgency) throw new Refused(403, 'Only small agencies have a monthly slab bonus');
  const read = await readRows({ agencyId: req.user._id });
  return {
    currentMonth: read.currentMonth,
    current: currentRows({ ...read, agencyId: req.user._id }).map(forAgency),
    earlier: read.rows.filter((r) => r.month < read.currentMonth).map(forAgency),
  };
});
