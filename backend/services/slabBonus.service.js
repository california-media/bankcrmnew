// The monthly slab bonus of small agencies: an extra on top of the agreed
// amounts, by how many leads were approved in a Dubai month (loans: by the total
// loan amount). Cards, loans and accounts each have their own slabs.
//
// Until a month is paid its bonus is always worked out from the leads as they
// are now, so a rejected or clawed-back lead can bring the agency back to the
// slab before. Payment freezes the month in a SlabBonusPayout and writes every
// lead's own extra on the lead (Lead.slabBonus): from then on a lead that drops
// out only gives back its own extra (services/leadMoney.service).
//
// See docs/superpowers/specs/2026-12-29-small-agency-design.md, "Slab bonus".
const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const User = require('../models/User');
const SmallAgencySlab = require('../models/SmallAgencySlab');
const SlabBonusPayout = require('../models/SlabBonusPayout');
const { dubaiDayKey } = require('../utils/coins');
const { PRODUCT_TYPES } = require('../utils/productLevels');
const { Refused } = require('../utils/smallAgencyRequest');
const { latestApprovalAt, splitPayout, paidInvoiceLeadIds } = require('./clawback.service');
const { moveDebt } = require('./leadMoney.service');

const MAX_SLABS = 4;
const COUNTING = ['approved', 'disbursed'];
const roundTo = (digits) => (n) => Math.round((Number(n) || 0) * 10 ** digits) / 10 ** digits;
const money = roundTo(2);
const idOf = (x) => (x ? String(x._id || x) : null);
const monthOf = (date) => dubaiDayKey(new Date(date)).slice(0, 7);

// ---- the sums ----

const lastReached = (slabs, size) => [...slabs].reverse().find((s) => s.from <= size) || null;

/**
 * The bonus of `leads` (one agency, month and product type, in order of approval).
 * countFrom first: every lead gets the extra of the slab reached. slab: a lead
 * gets the extra of the slab it is in; a loan can lie in two.
 */
const workOut = (type, leads, config) => {
  const slabs = config?.slabs || [];
  const isLoan = type === 'loan';
  const amounts = leads.map((l) => (isLoan ? l.loanAmount || 0 : 0));
  const loanTotal = money(amounts.reduce((sum, a) => sum + a, 0));
  const size = isLoan ? loanTotal : leads.length;
  const reached = lastReached(slabs, size);

  let before = 0; // the loan total of the leads before this one
  const items = leads.map((lead, i) => {
    let extra = 0;
    if (!isLoan) {
      extra = (config?.countFrom === 'slab' ? lastReached(slabs, i + 1) : reached)?.extra || 0;
    } else if (config?.countFrom === 'slab') {
      slabs.forEach((s, n) => {
        const end = Math.min(before + amounts[i], slabs[n + 1]?.from ?? Infinity);
        extra += (Math.max(0, end - Math.max(before, s.from)) * s.extra) / 100;
      });
    } else {
      extra = (amounts[i] * (reached?.extra || 0)) / 100;
    }
    before += amounts[i];
    return { lead: lead._id, extra: money(extra), amount: amounts[i] };
  });

  const better = slabs.find((s) => s.from > size && s.extra > (reached?.extra || 0));
  return {
    items,
    total: money(items.reduce((sum, i) => sum + i.extra, 0)),
    count: leads.length,
    loanTotal,
    reached,
    next: better ? { from: better.from, extra: better.extra, missing: money(better.from - size) } : null,
  };
};

/** The slabs of an agency in a month: its own set, else the common one. The newest set that has started counts. */
const slabsFor = (sets, agencyId, productType, month) => {
  const newest = (agency) => sets
    .filter((s) => s.productType === productType && idOf(s.agency) === agency && s.fromMonth <= month)
    .sort((a, b) => b.fromMonth.localeCompare(a.fromMonth))[0];
  const own = agencyId ? newest(idOf(agencyId)) : null;
  const set = own && !own.useCommon ? own : newest(null);
  if (!set) return null;
  const { fromMonth, countFrom, slabs } = set;
  return { fromMonth, countFrom, slabs, source: set === own ? 'own' : 'common' };
};

/** The highest extra of this month's slabs: what one lead can earn on top. */
const bestExtra = async (agencyId, productType, today = new Date()) => {
  const sets = await SmallAgencySlab.find({ agency: { $in: [null, agencyId] }, productType }).lean();
  return Math.max(0, ...(slabsFor(sets, agencyId, productType, monthOf(today))?.slabs || []).map((s) => s.extra));
};

const numberOf = (value) => (['number', 'string'].includes(typeof value) && value !== '' ? Number(value) : NaN);

/** The slabs admin sent, as they are saved. Throws (status 400) when they make no sense. */
const checkSlabs = (productType, slabs) => {
  const isLoan = productType === 'loan';
  if (!Array.isArray(slabs)) throw new Refused(400, 'slabs must be a list');
  if (slabs.length > MAX_SLABS) throw new Refused(400, `There can be at most ${MAX_SLABS} slabs`);
  return slabs.map((slab, i) => {
    const from = numberOf(slab?.from);
    const extra = numberOf(slab?.extra);
    if (!Number.isFinite(from) || (!isLoan && !Number.isInteger(from))) throw new Refused(400, `Slab ${i + 1}: enter where it starts`);
    if (i === 0 && from !== (isLoan ? 0 : 1)) throw new Refused(400, `The first slab starts at ${isLoan ? 0 : 1}`);
    if (i > 0 && from <= numberOf(slabs[i - 1].from)) throw new Refused(400, 'Every slab must start above the one before it');
    if (!Number.isFinite(extra) || extra < 0) throw new Refused(400, `Slab ${i + 1}: the extra must be a number of 0 or more`);
    if (isLoan && extra > 100) throw new Refused(400, 'The extra on loans is a percentage, so it cannot be above 100');
    return { from: money(from), extra: roundTo(isLoan ? 4 : 2)(extra) };
  });
};

// ---- which leads count in which month ----

/**
 * The month a lead counts in, or null: the Dubai month of its latest approval. A
 * paid month takes no more leads: one that was out then and came back by Undo
 * Rejection counts in the month it came back. A lead counts in one month only,
 * also when it is sent and approved again later.
 */
const countsIn = (lead, { records, counted }) => {
  if (!COUNTING.includes(lead.status) || lead.clawedBackAt || lead.slabCounts === false) return null;
  if (lead.slabBonus?.extra > 0 || counted.has(idOf(lead))) return null;
  const approvedAt = latestApprovalAt(lead);
  if (!approvedAt) return null;
  const paid = (month) => records.find((r) => r.month === month);
  const month = monthOf(approvedAt);
  if (!paid(month)) return { month, at: approvedAt };
  const back = (lead.statusHistory || []).filter((h) => h.status === 'approved' && h.restored && h.changedAt).pop();
  if (!back) return null;
  const backMonth = monthOf(back.changedAt);
  return backMonth > month && !paid(backMonth) ? { month: backMonth, at: new Date(back.changedAt) } : null;
};

/** The paid months of an agency and product type, and every lead that counted in them. */
const paidMonthsOf = (records) => ({ records, counted: new Set(records.flatMap((r) => r.items.map((i) => idOf(i.lead)))) });

const inOrder = (a, b) => a.at - b.at || String(a.lead._id).localeCompare(String(b.lead._id));

/** The leads that count in `month`, in order of approval. */
const leadsOfMonth = (leads, month, records) => {
  const paidMonths = paidMonthsOf(records);
  return leads
    .map((lead) => ({ lead, ...countsIn(lead, paidMonths) }))
    .filter((x) => x.month === month)
    .sort(inOrder)
    .map((x) => x.lead);
};

// ---- rows: one per agency, month and product type ----

const openRow = ({ agencyId, productType, month, leads, sets, currentMonth }) => {
  const config = slabsFor(sets, agencyId, productType, month);
  const result = workOut(productType, leads, config);
  let status = result.total > 0 ? 'pending' : 'none';
  if (month >= currentMonth) status = 'running';
  return {
    agencyId, month, productType, status, ...result,
    countFrom: config?.countFrom || 'first',
    slabs: config?.slabs || [],
    waitingForBank: leads.filter((l) => l.agencyPaymentStatus !== 'received').length,
    takenBack: 0,
    paid: null,
  };
};

const paidRow = (record, leads) => ({
  agencyId: idOf(record.agency),
  month: record.month,
  productType: record.productType,
  status: 'paid',
  count: record.count,
  loanTotal: record.loanTotal || 0,
  countFrom: record.countFrom,
  slabs: record.slabs,
  reached: lastReached(record.slabs, record.productType === 'loan' ? record.loanTotal || 0 : record.count),
  next: null,
  items: record.items,
  total: record.total,
  waitingForBank: 0,
  takenBack: money(leads
    .filter((l) => idOf(l.slabBonus?.payout) === idOf(record))
    .reduce((sum, l) => sum + (l.slabBonus.takenBack || 0), 0)),
  paid: { paidAt: record.paidAt, paidBy: record.paidBy, clawbackDeducted: record.clawbackDeducted || 0, amountSent: record.amountSent || 0 },
});

/** Every month with a counting lead or a payment, newest first. */
const monthRows = ({ leads, records, sets, today }) => {
  const currentMonth = monthOf(today);
  const groupOf = (agency, productType) => `${idOf(agency)} ${productType}`;
  const groups = new Map();
  const group = (agency, productType) => {
    const key = groupOf(agency, productType);
    if (!groups.has(key)) groups.set(key, { agencyId: idOf(agency), productType, leads: [], records: [] });
    return groups.get(key);
  };
  leads.filter((l) => l.smallAgency).forEach((l) => group(l.smallAgency, l.productType).leads.push(l));
  records.forEach((r) => group(r.agency, r.productType).records.push(r));

  const rows = [...groups.values()].flatMap((g) => {
    const months = new Map();
    const paidMonths = paidMonthsOf(g.records);
    g.leads
      .map((lead) => ({ lead, ...countsIn(lead, paidMonths) }))
      .filter((x) => x.month)
      .sort(inOrder)
      .forEach(({ lead, month }) => months.set(month, [...(months.get(month) || []), lead]));
    return [
      ...g.records.map((r) => paidRow(r, g.leads)),
      ...[...months].map(([month, own]) => openRow({ ...g, month, leads: own, sets, currentMonth })),
    ];
  });
  return rows.sort((a, b) => b.month.localeCompare(a.month)
    || PRODUCT_TYPES.indexOf(a.productType) - PRODUCT_TYPES.indexOf(b.productType)
    || a.agencyId.localeCompare(b.agencyId));
};

// ---- reading ----

const hasDroppedOut = (lead) => lead.status === 'rejected' || !!lead.clawedBackAt;
const stillToTakeBack = (lead) => money((lead.slabBonus?.extra || 0) - (lead.slabBonus?.takenBack || 0));

/** What the rows are worked out from: of one agency, or of all of them. */
const load = async (agencyId) => {
  const [leads, records, sets] = await Promise.all([
    // $type: the index holds only the leads of small agencies.
    Lead.find({
      smallAgency: { $type: 'objectId', ...(agencyId ? { $eq: agencyId } : {}) },
      $or: [{ status: { $in: COUNTING } }, { 'slabBonus.extra': { $gt: 0 } }],
    }).select('smallAgency productType status statusHistory clawedBackAt slabCounts slabBonus loanAmount agency agencyPaymentStatus').lean(),
    SlabBonusPayout.find(agencyId ? { agency: agencyId } : {}).populate('paidBy', 'name email').lean(),
    SmallAgencySlab.find(agencyId ? { agency: { $in: [null, agencyId] } } : {}).lean(),
  ]);
  await markPaidInvoices(leads);
  return { leads, records, sets };
};

// A paid invoice is bank money received too; the lead itself does not say so.
const markPaidInvoices = async (leads) => {
  const waiting = Map.groupBy(leads.filter((l) => l.agency && l.agencyPaymentStatus !== 'received'), (l) => idOf(l.agency));
  await Promise.all([...waiting].map(async ([agencyId, own]) => {
    const paid = await paidInvoiceLeadIds(own.map((l) => l._id), agencyId);
    own.filter((l) => paid.has(idOf(l))).forEach((l) => { l.agencyPaymentStatus = 'received'; });
  }));
};

/** Rows of one agency or of all. Months without slabs are left out: there is nothing to say about them. */
const readRows = async ({ agencyId, today = new Date() } = {}) => {
  let data = await load(agencyId);
  const missed = data.leads.filter((l) => hasDroppedOut(l) && stillToTakeBack(l) > 0);
  for (const lead of missed) await takeBackSlabExtra(lead._id);
  if (missed.length) data = await load(agencyId);
  const rows = monthRows({ ...data, today }).filter((r) => r.paid || r.slabs.length);
  return { rows, sets: data.sets, currentMonth: monthOf(today) };
};

/** This month's row of every product type that has slabs, also before the first lead. */
const currentRows = ({ rows, sets, currentMonth, agencyId }) => PRODUCT_TYPES
  .map((productType) => rows.find((r) => r.month === currentMonth && r.productType === productType)
    || openRow({ agencyId: idOf(agencyId), productType, month: currentMonth, leads: [], sets, currentMonth }))
  .filter((r) => r.slabs.length);

// ---- money ----

/**
 * Takes back the paid extra of a lead that dropped out: once, together with the
 * debt it makes. Rejection does this while it saves the lead; this is for a
 * clawback, and for one that was cut off half-way (readRows). Returns the amount taken now.
 */
const takeBackSlabExtra = async (leadId) => {
  let taken = 0;
  await mongoose.connection.transaction(async (session) => {
    taken = 0;
    const lead = await Lead.findById(leadId).select('status clawedBackAt smallAgency slabBonus').session(session).lean();
    if (!lead || !hasDroppedOut(lead) || stillToTakeBack(lead) <= 0) return;
    const r = await Lead.updateOne(
      { _id: leadId, 'slabBonus.takenBack': lead.slabBonus.takenBack ?? null },
      { $set: { 'slabBonus.takenBack': lead.slabBonus.extra } },
      { session, timestamps: false },
    );
    if (!r.matchedCount) return;
    taken = stillToTakeBack(lead);
    await moveDebt({ userId: lead.smallAgency, amount: taken, reason: 'Lead clawed back', lead: leadId }, session);
  });
  return taken;
};

const CHANGED = 'The bonus was changed at the same moment. Look at it again and pay once more.';
const PAID = 'This bonus was already paid';

/**
 * Pays an ended month. `total` is what admin saw: when it is not that any more,
 * nothing is paid. The record, the extra on every lead and the debt that is
 * deducted are saved together or not at all.
 */
const payMonth = async ({ agencyId, month, productType, total, by, today = new Date() }) => {
  const { rows, currentMonth } = await readRows({ agencyId, today });
  if (month >= currentMonth) throw new Refused(400, 'The month has not ended yet');
  const row = rows.find((r) => r.month === month && r.productType === productType);
  if (row?.paid) throw new Refused(409, PAID);
  if (!row || row.total <= 0) throw new Refused(409, 'There is nothing to pay for this month any more');
  if (row.total !== money(total)) {
    throw new Refused(409, `The bonus is now AED ${row.total.toLocaleString()}, not AED ${money(total).toLocaleString()}. Look at it again and pay once more.`);
  }

  await SlabBonusPayout.init(); // its unique index stops a second payment
  const payoutId = new mongoose.Types.ObjectId();
  try {
    await mongoose.connection.transaction(async (session) => {
      const agency = await User.findById(agencyId).select('clawbackDue').session(session).lean();
      const { deducted, sent } = splitPayout(row.total, agency?.clawbackDue);
      await SlabBonusPayout.create([{
        _id: payoutId, agency: agencyId, month, productType,
        count: row.count, loanTotal: row.loanTotal, countFrom: row.countFrom, slabs: row.slabs, items: row.items,
        total: row.total, clawbackDeducted: money(deducted), amountSent: money(sent), paidAt: new Date(), paidBy: by,
      }], { session });
      for (const { lead, extra, amount } of row.items.filter((i) => i.extra > 0)) {
        const r = await Lead.updateOne(
          {
            // Still the lead that was counted: it can be rejected or clawed back at this moment.
            _id: lead, smallAgency: agencyId, status: { $in: COUNTING }, clawedBackAt: null, slabCounts: { $ne: false }, 'slabBonus.payout': null,
            ...(productType === 'loan' ? { loanAmount: amount } : {}),
          },
          { $set: { slabBonus: { payout: payoutId, month, extra, amount, takenBack: 0 } } },
          { session, timestamps: false },
        );
        if (!r.matchedCount) throw new Refused(409, CHANGED);
      }
      if (deducted > 0) {
        const r = await User.updateOne({ _id: agencyId, clawbackDue: { $gte: deducted } }, { $inc: { clawbackDue: -deducted } }, { session });
        if (!r.matchedCount) throw new Refused(409, CHANGED);
      }
    });
  } catch (err) {
    throw err.code === 11000 ? new Refused(409, PAID) : err;
  }
  const after = await readRows({ agencyId, today });
  return after.rows.find((r) => r.month === month && r.productType === productType);
};

module.exports = {
  monthOf,
  workOut,
  slabsFor,
  bestExtra,
  checkSlabs,
  leadsOfMonth,
  monthRows,
  readRows,
  currentRows,
  takeBackSlabExtra,
  payMonth,
};
