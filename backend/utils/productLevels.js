const { randomBytes } = require('node:crypto');

// A product's salary levels (commissionBrackets). Each level has a fixed id
// (`level`), so an amount agreed with a small agency for "5,000 and more" stays
// with that level when admin changes it to 6,000.

const MODELS = {
  credit_card: () => require('../models/CardProduct'),
  loan: () => require('../models/LoanProduct'),
  account: () => require('../models/AccountProduct'),
};
const PRODUCT_TYPES = Object.keys(MODELS);
const productModel = (productType) => MODELS[productType]?.();

// Where a lead keeps its product.
const PRODUCT_FIELD = { credit_card: 'cardProduct', loan: 'loanProduct', account: 'accountProduct' };

/** The level for a salary: the highest one it reaches, else (or with no salary) the lowest. */
const findBracket = (brackets, salary) => {
  if (!brackets || brackets.length === 0) return null;
  const sorted = [...brackets].sort((a, b) => a.minimumSalary - b.minimumSalary);
  if (!salary) return sorted[0];
  const eligible = sorted.filter((b) => b.minimumSalary <= salary);
  return eligible.length ? eligible[eligible.length - 1] : sorted[0];
};

const newLevelId = () => randomBytes(8).toString('hex');

/**
 * The levels to save, each with its id. `incoming` is what the editor sent,
 * `existing` what the product has now. An id sent back wins; without one (an old
 * open tab) a level takes the id of the old level with the same salary, then of
 * the one at the same position, but only when no level was added or removed: an
 * editor that does send ids and leaves one out has added a level.
 * One id is never given to two levels.
 */
const withLevelIds = (incoming, existing = []) => {
  if (!Array.isArray(incoming)) return incoming;
  const known = new Set((existing || []).map((b) => b.level).filter(Boolean));
  const ids = new Array(incoming.length);
  const used = new Set();
  const give = (i, id) => {
    if (ids[i] || !id || !known.has(id) || used.has(id)) return;
    ids[i] = id;
    used.add(id);
  };
  incoming.forEach((b, i) => give(i, b?.level));
  incoming.forEach((b, i) => existing
    .filter((old) => Number(old.minimumSalary) === Number(b?.minimumSalary))
    .forEach((old) => give(i, old.level)));
  const sendsIds = incoming.some((b) => known.has(b?.level));
  if (!sendsIds && incoming.length === (existing || []).length) incoming.forEach((_, i) => give(i, existing[i].level));
  return incoming.map((b, i) => (b && typeof b === 'object' ? { ...b, level: ids[i] || newLevelId() } : b));
};

/**
 * Gives ids to the levels of a product saved before they existed, and returns
 * the product (lean) with them. Written only while its levels are still as read.
 */
const ensureLevelIds = async (productType, product) => {
  const levels = product.commissionBrackets || [];
  if (levels.every((b) => b.level)) return product;
  const next = levels.map((b) => (b.level ? b : { ...b, level: newLevelId() }));
  const Model = productModel(productType);
  // Straight to the driver: Mongoose adds the schema's defaults to the levels in the
  // filter, so levels saved before a field existed would never match.
  const r = await Model.collection.updateOne(
    { _id: product._id, commissionBrackets: levels },
    { $set: { commissionBrackets: next } },
  );
  if (r.matchedCount) return { ...product, commissionBrackets: next };
  return Model.findById(product._id).lean();
};

module.exports = { PRODUCT_TYPES, PRODUCT_FIELD, productModel, findBracket, withLevelIds, ensureLevelIds };
