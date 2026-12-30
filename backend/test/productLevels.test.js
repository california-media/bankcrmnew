const test = require('node:test');
const assert = require('node:assert/strict');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const CardType = require('../models/CardType');
const { withLevelIds, ensureLevelIds } = require('../utils/productLevels');

// A salary level keeps one id for life, so an amount agreed with a small agency
// never lands on another level. No DB is touched.

const OLD = [{ level: 'A', minimumSalary: 5000, payable: 50 }, { level: 'B', minimumSalary: 10000, payable: 90 }];
const ids = (levels) => levels.map((l) => l.level);
const isNew = (id) => typeof id === 'string' && id.length >= 12 && !['A', 'B'].includes(id);

test('an id sent back stays with its level when the salary changes', () => {
  assert.deepEqual(ids(withLevelIds([{ level: 'A', minimumSalary: 6000 }, { level: 'B', minimumSalary: 12000 }], OLD)), ['A', 'B']);
});

test('no ids sent (an old open tab): the same salary keeps its id, in any order', () => {
  assert.deepEqual(ids(withLevelIds([{ minimumSalary: '10000' }, { minimumSalary: 5000 }], OLD)), ['B', 'A']);
});

test('no ids, one salary changed, same number of levels: the same position keeps its id', () => {
  assert.deepEqual(ids(withLevelIds([{ minimumSalary: 6000 }, { minimumSalary: 10000 }], OLD)), ['A', 'B']);
});

test('5,000 and 10,000 changed to 5,000, 8,000 and 12,000: only 5,000 keeps its id', () => {
  const [a, b, c] = ids(withLevelIds([{ minimumSalary: 5000 }, { minimumSalary: 8000 }, { minimumSalary: 12000 }], OLD));
  assert.equal(a, 'A');
  assert.ok(isNew(b) && isNew(c) && b !== c);
});

test('the same position is not used when its id already went to another level', () => {
  const [a, b] = ids(withLevelIds([{ minimumSalary: 10000 }, { minimumSalary: 15000 }], OLD));
  assert.equal(a, 'B');
  assert.ok(isNew(b));
});

test('one level removed and another added in one save: the new one does not take over the old amounts', () => {
  const [a, b] = ids(withLevelIds([{ level: 'A', minimumSalary: 5000 }, { minimumSalary: 20000 }], OLD));
  assert.equal(a, 'A');
  assert.ok(isNew(b));
});

test('one id never belongs to two levels', () => {
  const [a, b] = ids(withLevelIds([{ level: 'A', minimumSalary: 5000 }, { level: 'A', minimumSalary: 7000 }, { level: 'B', minimumSalary: 10000 }], OLD));
  assert.equal(a, 'A');
  assert.ok(isNew(b));
});

test('ids of another product (a copied product) are replaced', () => {
  const [a, b] = ids(withLevelIds(OLD, []));
  assert.ok(isNew(a) && isNew(b) && a !== b);
});

test('the other fields of a level are kept', () => {
  assert.deepEqual(withLevelIds([{ level: 'A', minimumSalary: 5000, payable: 70, feeType: 'free' }], OLD), [{ level: 'A', minimumSalary: 5000, payable: 70, feeType: 'free' }]);
});

const fakeRes = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });
const chain = (doc) => { const c = { select: () => c, populate: () => c, lean: async () => doc, then: (ok, no) => Promise.resolve(doc).then(ok, no) }; return c; };
const ID = 'c'.repeat(24);

for (const [name, Model, file, extra] of [
  ['card', CardProduct, 'cardProduct', { cardTypes: ['cashback'] }],
  ['loan', LoanProduct, 'loanProduct', { loanCategory: 'personal' }],
  ['account', AccountProduct, 'accountProduct', { accountCategory: 'savings' }],
]) {
  const ctrl = require(`../controllers/${file}.controller`);
  test(`${name}: a new product's levels get ids`, async (t) => {
    let saved;
    t.mock.method(CardType, 'exists', async () => true);
    t.mock.method(CardType, 'countDocuments', async () => 1);
    t.mock.method(Model, 'create', async (d) => { saved = d; return { ...d, populate: async () => d }; });
    const r = fakeRes();
    await ctrl.create({ body: { name: 'P', bank: ID, commissionBrackets: [{ level: 'A', minimumSalary: 5000 }], ...extra } }, r);
    assert.equal(r.code, 201, JSON.stringify(r.body));
    assert.ok(isNew(saved.commissionBrackets[0].level));
  });
  test(`${name}: saving from an editor that sends no ids keeps them`, async (t) => {
    let update;
    t.mock.method(Model, 'findById', () => chain({ _id: ID, commissionBrackets: OLD }));
    t.mock.method(Model, 'findByIdAndUpdate', (_, u) => { update = u; return chain({ _id: ID }); });
    await ctrl.update({ params: { id: ID }, body: { commissionBrackets: [{ minimumSalary: 5000, payable: 55 }, { minimumSalary: 9000, payable: 90 }] } }, fakeRes());
    assert.deepEqual(ids(update.commissionBrackets), ['A', 'B']);
    await ctrl.update({ params: { id: ID }, body: { name: 'New name' } }, fakeRes());
    assert.equal('commissionBrackets' in update, false);
  });
}

test('ensureLevelIds: gives ids to old levels, changes nothing else, and only while they are as read', async (t) => {
  const old = { _id: ID, commissionBrackets: [{ minimumSalary: 5000, payable: 50 }] };
  const seen = [];
  // The driver's own collection: Mongoose would add defaults (agencyOverride, annualFeeAmount)
  // to the levels in the filter, and a level saved before those fields existed never matches.
  t.mock.method(CardProduct.collection, 'updateOne', async (f, u) => { seen.push([f, u]); return { matchedCount: 1 }; });
  t.mock.method(CardProduct, 'updateOne', async () => assert.fail('the filter must not go through Mongoose'));
  const p = await ensureLevelIds('credit_card', old);
  assert.deepEqual(seen[0][0], { _id: ID, commissionBrackets: [{ minimumSalary: 5000, payable: 50 }] });
  assert.deepEqual({ ...p.commissionBrackets[0], level: 'x' }, { minimumSalary: 5000, payable: 50, level: 'x' });
  assert.ok(isNew(p.commissionBrackets[0].level));
  await ensureLevelIds('credit_card', p);
  assert.equal(seen.length, 1);
});
