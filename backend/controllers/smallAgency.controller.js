const mongoose = require('mongoose');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const SmallAgencyChange = require('../models/SmallAgencyChange');
const User = require('../models/User');
const { levelsFor, rateValue } = require('../services/smallAgency.service');
const { createAndEmit } = require('../utils/notify');
const { bestExtra } = require('../services/slabBonus.service');
const { productModel, ensureLevelIds } = require('../utils/productLevels');
const { Refused, answer, nameOf, findAgency, checkType } = require('../utils/smallAgencyRequest');
const { saveTogether } = require('../utils/saveTogether');

// The agreed amounts of small agencies (see services/smallAgency.service). The
// super admin sets them; an agency with the permission sets what its agents get.

const HISTORY_LIMIT = 300;

// ---- reading ----

const readRows = async (agencyId, productType, filter) => {
  checkType(productType);
  const [products, rates] = await Promise.all([
    productModel(productType).find(filter).populate('bank', 'name').sort({ name: 1 }).lean(),
    SmallAgencyRate.find({ agency: agencyId, productType }).lean(),
  ]);
  const rateOf = new Map(rates.map((r) => [String(r.product), r]));
  return Promise.all(products.map(async (p) => {
    const product = { ...(await ensureLevelIds(productType, p)), bank: p.bank };
    return rowOf(product, productType, rateOf.get(String(p._id)));
  }));
};
const rowOf = (product, productType, rate) => ({
  product: {
    _id: product._id,
    name: product.name,
    bank: product.bank ? { _id: product.bank._id, name: product.bank.name } : null,
    isActive: product.isActive !== false,
  },
  productType,
  levels: levelsFor(product, productType, rate),
});
// The agency's own page: its amount and its agents' amount. Not what the bank pays MySilah.
const forAgency = ({ product: { _id, name, bank }, productType, levels }) => ({
  product: { _id, name, bank },
  productType,
  levels: levels.map(({ level, minimumSalary, total, agentAmount, ownAgentAmount }) => ({ level, minimumSalary, total, agentAmount, ownAgentAmount })),
});

// The admin's page: also with this month's best slab extra on top.
const withSlabExtra = async (agencyId, productType, rows) => {
  const slabExtra = await bestExtra(agencyId, productType);
  return rows.map((row) => ({
    ...row,
    slabExtra,
    levels: row.levels.map((l) => ({ ...l, aboveBankWithBonus: rateValue(l.total + slabExtra) > l.bankPays })),
  }));
};

// ---- writing ----

// '' and null = no own amount (the default is used). 0 is a real 0.
const readAmount = (value, productType) => {
  if (value === '' || value === null) return null;
  const amount = ['number', 'string'].includes(typeof value) ? Number(value) : NaN;
  if (!Number.isFinite(amount) || amount < 0) throw new Refused(400, 'An amount must be a number of 0 or more');
  if (productType === 'loan' && amount > 100) throw new Refused(400, 'A loan amount is a percentage, so it cannot be above 100');
  return Math.round(amount * 10000) / 10000;
};

// The agency's agents of today, when what they get for new leads changed. No amounts:
// they see theirs on the product, and what the agency gets is not for them.
const tellAgents = async ({ agencyId, productName, before, after, by }) => {
  if (after.levels.every((l, i) => l.agentAmount === before.levels[i].agentAmount)) return;
  try {
    const agents = await User.find({ superAgent: agencyId, role: 'agent', isActive: true }).select('_id').lean();
    await createAndEmit(agents.map((a) => String(a._id)), {
      type: 'announcement',
      title: 'Your reward was changed',
      body: `${productName}: you get a different amount for new leads from now on. You see it in Products.`,
      noCoordinatorCopy: true,
    }, by._id);
  } catch (err) {
    console.error('[small agency] notification about a changed amount failed:', err);
  }
};

/** Saves the sent `fields` of one product's levels, with a history entry. A field that is not sent stays. */
const saveAmounts = async ({ agencyId, body, fields, by }) => {
  const productType = checkType(body?.productType);
  if (!Array.isArray(body.brackets)) throw new Refused(400, 'brackets must be a list');
  const found = mongoose.isValidObjectId(body.product)
    ? await productModel(productType).findById(body.product).populate('bank', 'name').lean()
    : null;
  if (!found) throw new Refused(404, 'Product not found');
  const product = { ...(await ensureLevelIds(productType, found)), bank: found.bank };

  const rate = await SmallAgencyRate.findOne({ agency: agencyId, productType, product: product._id })
    || new SmallAgencyRate({ agency: agencyId, productType, product: product._id });

  const before = rowOf(product, productType, { brackets: rate.brackets.map((b) => b.toObject()) });
  const productName = [product.bank?.name, product.name].filter(Boolean).join(' ');

  const sent = new Map(body.brackets.map((b) => [b?.level, b]));
  const levels = product.commissionBrackets || [];
  if ([...sent.keys()].some((level) => !levels.some((b) => b.level === level))) {
    throw new Refused(400, 'The salary levels of this product were changed. Reload the page and try again.');
  }

  const changes = [];
  const brackets = levels.map(({ level, minimumSalary }) => {
    const old = rate.brackets.find((b) => b.level === level);
    const next = { level, minimumSalary, total: old?.total ?? null, agentAmount: old?.agentAmount ?? null };
    for (const field of fields) {
      const value = sent.get(level)?.[field];
      if (value === undefined) continue;
      const to = readAmount(value, productType);
      if (to !== next[field]) changes.push({ field, minimumSalary, from: next[field], to });
      next[field] = to;
    }
    return next;
  }).filter((b) => b.total !== null || b.agentAmount !== null);

  // Amounts whose level is gone from the product: kept (the page says "Check amount")
  // until the super admin saves this product again.
  const lost = rate.brackets.filter((b) => !levels.some((l) => l.level === b.level)).map((b) => b.toObject());
  if (fields.includes('total') && sent.size) {
    lost.forEach((b) => ['total', 'agentAmount'].forEach((field) => {
      if (b[field] !== null) changes.push({ field, minimumSalary: b.minimumSalary, from: b[field], to: null });
    }));
  } else brackets.push(...lost);

  const row = rowOf(product, productType, { brackets });
  for (const l of row.levels) {
    if (sent.get(l.level)?.agentAmount !== undefined && l.ownAgentAmount !== null && l.ownAgentAmount > l.total) {
      throw new Refused(400, 'The agent amount cannot be above the agency amount');
    }
  }
  if (!changes.length) return row;

  rate.brackets = brackets;
  await saveTogether(async (session) => {
    await rate.save({ session });
    await SmallAgencyChange.create([{
      agency: agencyId, kind: 'rate', productType, product: product._id,
      productName,
      changes, by: by._id, byName: nameOf(by),
    }], { session });
  });
  await tellAgents({ agencyId, productName, before, after: row, by });
  return row;
};

/** GET /api/small-agencies/:id/rates?type=credit_card|loan|account  (super admin, finance admin) */
exports.listRates = answer(async (req) => {
  checkType(req.query.type);
  const agency = await findAgency(req.params.id);
  return withSlabExtra(agency._id, req.query.type, await readRows(agency._id, req.query.type, {}));
});

/**
 * PUT /api/small-agencies/:id/rates  (super admin)
 * Body: { productType, product, brackets: [{ level, total, agentAmount }] }. null = the default amount.
 */
exports.setRates = answer(async (req) => {
  const agency = await findAgency(req.params.id);
  const row = await saveAmounts({ agencyId: agency._id, body: req.body, fields: ['total', 'agentAmount'], by: req.user });
  return (await withSlabExtra(agency._id, row.productType, [row]))[0];
});

/** GET /api/small-agencies/:id/history  (super admin, finance admin): its own changes and those of the common slabs. */
exports.history = answer(async (req) => {
  const agency = await findAgency(req.params.id);
  return SmallAgencyChange.find({ $or: [{ agency: agency._id }, { common: true }] }).sort({ createdAt: -1 }).limit(HISTORY_LIMIT).lean();
});

/** PATCH /api/small-agencies/:id/permission  (super admin). Body: { canSetAgentRates: boolean } */
exports.setPermission = answer(async (req) => {
  const to = req.body?.canSetAgentRates;
  if (typeof to !== 'boolean') throw new Refused(400, 'canSetAgentRates must be true or false');
  const agency = await findAgency(req.params.id);
  const from = !!agency.canSetAgentRates;
  if (from !== to) {
    agency.canSetAgentRates = to;
    await saveTogether(async (session) => {
      await agency.save({ session });
      await SmallAgencyChange.create([{
        agency: agency._id, kind: 'permission', changes: [{ field: 'canSetAgentRates', from, to }], by: req.user._id, byName: nameOf(req.user),
      }], { session });
    });
  }
  return { canSetAgentRates: to };
});

// ---- the small agency's own page ----

const checkOwnPermission = (user) => {
  if (!user.isSmallAgency || !user.canSetAgentRates) throw new Refused(403, 'MySilah sets the amounts of your agents');
};

/** GET /api/small-agencies/mine/rates?type=  (small agency with the permission) */
exports.myRates = answer(async (req) => {
  checkOwnPermission(req.user);
  // The products its agents can pick (same rule as the product lists).
  const filter = {
    isActive: { $ne: false },
    agentVisible: { $ne: false },
    $or: [{ assignedAgencies: { $exists: false } }, { assignedAgencies: { $size: 0 } }, ...(req.user.agency ? [{ assignedAgencies: req.user.agency }] : [])],
  };
  return (await readRows(req.user._id, req.query.type, filter)).map(forAgency);
});

/** PUT /api/small-agencies/mine/rates. Body: { productType, product, brackets: [{ level, agentAmount }] } */
exports.setMyAgentAmounts = answer(async (req) => {
  checkOwnPermission(req.user);
  return forAgency(await saveAmounts({ agencyId: req.user._id, body: req.body, fields: ['agentAmount'], by: req.user }));
});
