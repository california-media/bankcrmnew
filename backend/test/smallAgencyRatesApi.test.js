const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const SmallAgencyChange = require('../models/SmallAgencyChange');
const SmallAgencySlab = require('../models/SmallAgencySlab');
const Notification = require('../models/Notification');
const { requireRatesAdmin, requireSuperAdmin } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/smallAgency.controller');
const router = require('../routes/smallAgency.routes');

// Setting a small agency's amounts. Card level 5,000: bank pays 850, normal agent 60,
// super agent differ 40, so the default is 100 and 60. No DB is touched.

const id = (c) => c.repeat(24);
const [SMALL, CARD, LOAN, BANK, SUPER_ID, MINA] = ['1', 'c', 'e', 'f', '9', 'a'].map(id);
const SUPER = { _id: SUPER_ID, role: 'admin', adminScope: null, name: 'Boss' };
const AGENCY = { _id: SMALL, role: 'agent', isSuperAgent: true, isSmallAgency: true, canSetAgentRates: true, name: 'ABC', companyName: 'ABC LLC' };
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) c[m] = () => c; return c; };

function world(t, brackets = null) {
  const w = { changes: [], agency: { ...AGENCY, save: async () => {} }, rate: brackets && new SmallAgencyRate({ agency: SMALL, productType: 'credit_card', product: CARD, brackets }) };
  const bank = { _id: BANK, name: 'ADCB' };
  w.card = { _id: CARD, name: 'Card', bank, isActive: true, agentVisible: true, commissionBrackets: [
    { level: 'A', minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40 },
    { level: 'B', minimumSalary: 10000, receivable: 900, payable: 400, agencyOverride: 100 }] };
  w.loan = { _id: LOAN, name: 'Loan', bank, isActive: true, agentVisible: true, commissionBrackets: [{ level: 'L', minimumSalary: 0, receivable: 1, payable: 0.6, agencyOverridePct: 0.2 }] };
  t.mock.method(User, 'findOne', (f) => chain(String(f._id) === SMALL ? w.agency : null));
  w.notes = [];
  t.mock.method(User, 'find', (f) => { if (f.superAgent) w.toWhom = f; return chain(f.superAgent ? [{ _id: MINA }] : []); });
  t.mock.method(Notification, 'insertMany', async (docs) => { w.notes.push(...docs); return docs; });
  t.mock.method(CardProduct, 'find', (f) => { w.filter = f; return chain([w.card]); });
  t.mock.method(LoanProduct, 'find', () => chain([w.loan]));
  t.mock.method(CardProduct, 'findById', (i) => chain(String(i) === CARD ? w.card : null));
  t.mock.method(LoanProduct, 'findById', (i) => chain(String(i) === LOAN ? w.loan : null));
  t.mock.method(SmallAgencyRate, 'find', () => chain(w.rate ? [w.rate.toObject()] : []));
  t.mock.method(SmallAgencyRate, 'findOne', () => chain(w.rate));
  w.slabs = [];
  t.mock.method(SmallAgencySlab, 'find', (f) => chain(w.slabs.filter((s) => s.productType === f.productType)));
  t.mock.method(SmallAgencyRate.prototype, 'save', async function save() {
    if (w.fail) throw w.fail;
    await this.validate();
    w.rate = this;
    return this;
  });
  t.mock.method(SmallAgencyChange, 'create', async (docs) => { w.changes.push(...docs); return docs; });
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  return w;
}
const run = async (handler, { user = SUPER, params = { id: SMALL }, query = {}, body = {} } = {}) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = JSON.parse(JSON.stringify(b)); return this; } };
  await handler({ params, query, body, user }, res);
  return res;
};
const put = (brackets, over = {}) => run(ctrl.setRates, { body: { productType: 'credit_card', product: CARD, brackets, ...over } });
const saved = (w) => w.rate.brackets.map((b) => [b.level, b.total, b.agentAmount]);

test('admin sees every level: bank pays, default, own amounts and warnings', async (t) => {
  world(t, [{ level: 'A', total: 900, agentAmount: null }]);
  const r = await run(ctrl.listRates, { query: { type: 'credit_card' } });
  assert.equal(r.code, 200, r.body.message);
  const [row] = r.body;
  assert.deepEqual([row.product.name, row.product.bank.name, row.productType, row.product.isActive], ['Card', 'ADCB', 'credit_card', true]);
  assert.deepEqual(row.levels.map((l) => [l.level, l.minimumSalary, l.bankPays, l.defaultTotal, l.ownTotal, l.total, l.agentAmount, l.aboveBank]), [
    ['A', 5000, 850, 100, 900, 900, 60, true], ['B', 10000, 900, 500, null, 500, 400, false]]);
});

test('the best slab extra of this month comes on top in the warning', async (t) => {
  const w = world(t, [{ level: 'A', total: 800, agentAmount: null }]);
  w.slabs = [{ agency: null, productType: 'credit_card', fromMonth: '2026-01', countFrom: 'first', slabs: [{ from: 1, extra: 0 }, { from: 51, extra: 100 }] }];
  const [row] = (await run(ctrl.listRates, { query: { type: 'credit_card' } })).body;
  assert.equal(row.slabExtra, 100);
  assert.deepEqual(row.levels.map((l) => [l.aboveBank, l.aboveBankWithBonus]), [[false, true], [false, false]]);
  const saved1 = (await put([{ level: 'A', total: 700 }])).body;
  assert.deepEqual([saved1.slabExtra, saved1.levels[0].aboveBankWithBonus], [100, false]);
  const [loan] = (await run(ctrl.listRates, { query: { type: 'loan' } })).body;
  assert.equal(loan.slabExtra, 0);
});

test('an unknown product type or agency is refused', async (t) => {
  world(t);
  assert.equal((await run(ctrl.listRates, { query: { type: 'gold' } })).code, 400);
  assert.equal((await run(ctrl.listRates, { query: { type: 'loan' }, params: { id: id('7') } })).code, 404);
  assert.equal((await put([{ level: 'A', total: 5 }], { product: id('7') })).code, 404);
});

test('set: amounts are saved, empty is the default, 0 is 0', async (t) => {
  const w = world(t);
  const r = await put([{ level: 'A', total: '600', agentAmount: 450 }, { level: 'B', total: '', agentAmount: 0 }]);
  assert.equal(r.code, 200, r.body.message);
  assert.deepEqual(saved(w), [['A', 600, 450], ['B', null, 0]]);
  assert.deepEqual(r.body.levels.map((l) => [l.total, l.agentAmount]), [[600, 450], [500, 0]]);
  assert.equal(w.rate.brackets[0].minimumSalary, 5000);
});

test('set: an amount that is not sent stays; lowering the agency amount cuts the agents without an error', async (t) => {
  const w = world(t, [{ level: 'A', total: 600, agentAmount: 450 }]);
  const r = await put([{ level: 'A', total: 400 }]);
  assert.equal(r.code, 200, r.body.message);
  assert.deepEqual(saved(w), [['A', 400, 450]]);
  assert.deepEqual([r.body.levels[0].agentAmount, r.body.levels[0].agentCut], [400, true]);
});

test('set: a level that is not sent keeps its amounts; clearing both makes it the default again', async (t) => {
  const w = world(t, [{ level: 'A', total: 600, agentAmount: 450 }, { level: 'B', total: 700, agentAmount: null }]);
  await put([{ level: 'B', total: null, agentAmount: null }]);
  assert.deepEqual(saved(w), [['A', 600, 450]]);
});

for (const [what, bracket, over] of [
  ['a negative amount', { level: 'A', total: -1 }],
  ['text', { level: 'A', total: 'abc' }],
  ['a list', { level: 'A', total: [5] }],
  ['a loan above 100%', { level: 'L', total: 101 }, { productType: 'loan', product: LOAN }],
  ['an agent amount above the agency amount', { level: 'A', total: 100, agentAmount: 101 }],
  ['an agent amount above the default agency amount', { level: 'A', total: null, agentAmount: 101 }],
  ['a level the product does not have', { level: 'Z', total: 5 }],
]) {
  test(`set: ${what} is refused and nothing is saved`, async (t) => {
    const w = world(t);
    const r = await put([bracket], over);
    assert.equal(r.code, 400, JSON.stringify(r.body));
    assert.ok(r.body.message);
    assert.equal(w.rate, null);
    assert.deepEqual(w.changes, []);
  });
}

test('set: above what the bank pays is allowed', async (t) => {
  world(t);
  const r = await put([{ level: 'A', total: 2000 }]);
  assert.equal(r.code, 200);
  assert.equal(r.body.levels[0].aboveBank, true);
});

test('set: an agency amount below the normal agent amount is allowed; the agents are cut to it', async (t) => {
  world(t);
  const r = await put([{ level: 'A', total: 50 }]);
  assert.equal(r.code, 200, r.body.message);
  assert.deepEqual([r.body.levels[0].agentAmount, r.body.levels[0].agentCut], [50, true]);
});

test('set: loans are saved as a percentage', async (t) => {
  const w = world(t);
  const r = await put([{ level: 'L', total: 0.9, agentAmount: 0.5 }], { productType: 'loan', product: LOAN });
  assert.equal(r.code, 200, r.body.message);
  assert.deepEqual(saved(w), [['L', 0.9, 0.5]]);
});

test('history: who, which level, old and new value, only what changed', async (t) => {
  const w = world(t, [{ level: 'A', total: 600, agentAmount: 450 }]);
  await put([{ level: 'A', total: 700, agentAmount: 450 }, { level: 'B', total: null, agentAmount: null }]);
  assert.equal(w.changes.length, 1);
  const c = w.changes[0];
  assert.deepEqual([c.kind, String(c.agency), String(c.by), c.byName, c.productType, c.productName], ['rate', SMALL, SUPER_ID, 'Boss', 'credit_card', 'ADCB Card']);
  assert.deepEqual(c.changes, [{ field: 'total', minimumSalary: 5000, from: 600, to: 700 }]);
  await put([{ level: 'A', total: 700, agentAmount: 450 }]);
  assert.equal(w.changes.length, 1);
});

test('an amount whose level is gone: the page says so until the super admin saves the product; the history keeps it', async (t) => {
  const w = world(t, [{ level: 'GONE', minimumSalary: 8000, total: 700, agentAmount: null }]);
  const flags = (r) => r.body.levels.map((l) => l.checkAmount);
  assert.deepEqual((await run(ctrl.listRates, { query: { type: 'credit_card' } })).body[0].levels.map((l) => l.checkAmount), [true, true]);
  await run(ctrl.setMyAgentAmounts, { user: AGENCY, params: {}, body: { productType: 'credit_card', product: CARD, brackets: [{ level: 'A', agentAmount: 10 }] } });
  assert.deepEqual(saved(w), [['A', null, 10], ['GONE', 700, null]]);
  assert.deepEqual(flags(await put([{ level: 'A', total: null, agentAmount: null }, { level: 'B', total: null, agentAmount: null }])), [false, false]);
  assert.deepEqual(saved(w), []);
  assert.deepEqual(w.changes.at(-1).changes, [{ field: 'agentAmount', minimumSalary: 5000, from: 10, to: null }, { field: 'total', minimumSalary: 8000, from: 700, to: null }]);
});

test('two people saving the same product at the same moment: the second is told to look again', async (t) => {
  const w = world(t);
  w.fail = Object.assign(new Error('E11000'), { code: 11000 });
  assert.equal((await put([{ level: 'A', total: 5 }])).code, 409);
  w.fail = new mongoose.Error.VersionError(new SmallAgencyRate(), 1, []);
  assert.equal((await put([{ level: 'A', total: 5 }])).code, 409);
  assert.deepEqual(w.changes, []);
});

test('the agents are told when what they get changes, and only then; never what the agency gets', async (t) => {
  const w = world(t);
  await put([{ level: 'A', total: 600 }]); // the agents still get 60
  assert.equal(w.notes.length, 0);
  await put([{ level: 'A', agentAmount: 70 }]);
  assert.equal(w.notes.length, 1);
  assert.equal(String(w.notes[0].recipient), MINA);
  assert.deepEqual([String(w.toWhom.superAgent), w.toWhom.role], [SMALL, 'agent']);
  assert.match(w.notes[0].body, /ADCB Card/);
  assert.ok(!/600|70/.test(w.notes[0].body));
  await put([{ level: 'A', total: 50 }, { level: 'B', agentAmount: 400 }]); // cut to 50; B is what it was
  assert.equal(w.notes.length, 2);
  await run(ctrl.setMyAgentAmounts, { user: AGENCY, params: {}, body: { productType: 'credit_card', product: CARD, brackets: [{ level: 'A', agentAmount: 20 }] } });
  assert.equal(w.notes.length, 3, 'changed on its own page');
});

test('a failed notification does not fail the saved amount', async (t) => {
  const w = world(t);
  t.mock.method(console, 'error', () => {});
  t.mock.method(Notification, 'insertMany', async () => { throw new Error('x'); });
  assert.equal((await put([{ level: 'A', agentAmount: 20 }])).code, 200);
  assert.deepEqual(saved(w), [['A', null, 20]]);
});

test('loans: the warning is not fooled by a rounding rest', async (t) => {
  const w = world(t);
  w.loan.commissionBrackets = [{ level: 'L', minimumSalary: 0, receivable: 0.3, payable: 0.1, agencyOverridePct: 0 }];
  w.slabs = [{ agency: null, productType: 'loan', fromMonth: '2026-01', countFrom: 'first', slabs: [{ from: 0, extra: 0.2 }] }];
  const [row] = (await run(ctrl.listRates, { query: { type: 'loan' } })).body;
  assert.equal(row.levels[0].aboveBankWithBonus, false); // 0.1 + 0.2 is 0.30000000000000004
});

test('the permission switch is saved and is in the history', async (t) => {
  const w = world(t);
  w.agency.canSetAgentRates = false;
  assert.equal((await run(ctrl.setPermission, { body: { canSetAgentRates: true } })).body.canSetAgentRates, true);
  assert.equal(w.agency.canSetAgentRates, true);
  assert.deepEqual(w.changes[0].changes, [{ field: 'canSetAgentRates', from: false, to: true }]);
  assert.equal((await run(ctrl.setPermission, { body: { canSetAgentRates: 'yes' } })).code, 400);
});

// ---- the small agency's own page ----

test('own page: its total to read and the agent amount; never what the bank pays or the default', async (t) => {
  const w = world(t, [{ level: 'A', total: 600, agentAmount: 450 }]);
  const r = await run(ctrl.myRates, { user: AGENCY, params: {}, query: { type: 'credit_card' } });
  assert.deepEqual(r.body[0].levels, [
    { level: 'A', minimumSalary: 5000, total: 600, agentAmount: 450, ownAgentAmount: 450 },
    { level: 'B', minimumSalary: 10000, total: 500, agentAmount: 400, ownAgentAmount: null }]);
  assert.deepEqual([w.filter.isActive, w.filter.agentVisible], [{ $ne: false }, { $ne: false }]);
  assert.ok(!JSON.stringify(r.body).includes('850'));
});

test('own page: it sets the agent amount, never its own total', async (t) => {
  const w = world(t, [{ level: 'A', total: 600, agentAmount: null }]);
  const mine = (brackets, user = AGENCY) => run(ctrl.setMyAgentAmounts, { user, params: {}, body: { productType: 'credit_card', product: CARD, brackets } });
  const r = await mine([{ level: 'A', agentAmount: 20, total: 9999 }]);
  assert.equal(r.code, 200, r.body.message);
  assert.deepEqual(saved(w), [['A', 600, 20]]);
  assert.ok(!JSON.stringify(r.body).includes('bankPays'));
  assert.equal((await mine([{ level: 'A', agentAmount: 601 }])).code, 400);
  assert.equal(w.changes[0].byName, 'ABC LLC');
});

test('own page: only with the permission, and only for a small agency', async (t) => {
  world(t);
  for (const user of [{ ...AGENCY, canSetAgentRates: false }, { ...AGENCY, isSmallAgency: false }]) {
    assert.equal((await run(ctrl.myRates, { user, params: {}, query: { type: 'loan' } })).code, 403);
    assert.equal((await run(ctrl.setMyAgentAmounts, { user, params: {}, body: { productType: 'credit_card', product: CARD, brackets: [] } })).code, 403);
  }
});

// ---- who may call what ----

test('routes: finance reads, only the super admin changes', () => {
  const guards = (method, path) => router.stack.find((l) => l.route?.path === path && l.route.methods[method]).route.stack.map((s) => s.handle);
  assert.ok(guards('get', '/:id/rates').includes(requireRatesAdmin));
  assert.ok(guards('get', '/:id/history').includes(requireRatesAdmin));
  assert.ok(guards('put', '/:id/rates').includes(requireSuperAdmin));
  assert.ok(guards('patch', '/:id/permission').includes(requireSuperAdmin));
  const allowed = (guard, user) => { let ok = false; guard({ user }, { status: () => ({ json() {} }) }, () => { ok = true; }); return ok; };
  const admin = (adminScope) => ({ role: 'admin', adminScope });
  assert.deepEqual([null, 'finance', 'coordinator', 'product', 'leads'].map((s) => allowed(requireRatesAdmin, admin(s))), [true, true, false, false, false]);
  assert.deepEqual([null, 'finance'].map((s) => allowed(requireSuperAdmin, admin(s))), [true, false]);
  assert.equal(allowed(requireRatesAdmin, AGENCY), false);
});
