const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const ProductOfMonth = require('../models/ProductOfMonth');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const Clawback = require('../models/Clawback');
const VolumeBonus = require('../models/VolumeBonus');
const { protect } = require('../middleware/auth.middleware');
const { redactForSuperAgent } = require('../controllers/superAgent.controller');

// The amounts of a small agency: it sees its own, its agent sees the agent amount,
// nobody else sees them except the super and the finance admin. No DB is touched.

process.env.JWT_SECRET = 'visibility-test';
const id = (c) => c.repeat(24);
const [SMALL, SUPER, AGENT, FREE, CARD, LOAN, PROC, LEAD] = ['1', '2', 'a', 'b', 'c', 'e', '3', '5'].map(id);
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean']) c[m] = () => c; return c; };
const USERS = {
  [SMALL]: { _id: SMALL, role: 'agent', isSuperAgent: true, isSmallAgency: true, isActive: true },
  [SUPER]: { _id: SUPER, role: 'agent', isSuperAgent: true, isActive: true },
  [AGENT]: { _id: AGENT, role: 'agent', isActive: true, superAgent: SMALL },
  [FREE]: { _id: FREE, role: 'agent', isActive: true },
  [PROC]: { _id: PROC, role: 'agency', isActive: true },
  staff: { _id: id('6'), role: 'employee', employeeType: 'account', agency: PROC, isActive: true },
  admin: { _id: id('9'), role: 'admin', isActive: true, adminScope: null },
  finance: { _id: id('9'), role: 'admin', isActive: true, adminScope: 'finance' },
  coordinator: { _id: id('9'), role: 'admin', isActive: true, adminScope: 'coordinator' },
  product: { _id: id('9'), role: 'admin', isActive: true, adminScope: 'product' },
  leads: { _id: id('9'), role: 'admin', isActive: true, adminScope: 'leads' },
};
const card = () => new CardProduct({ _id: CARD, name: 'Card', isActive: true, agentVisible: true, commissionBrackets: [
  { level: 'A', minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40, feeType: 'free' },
  { level: 'B', minimumSalary: 10000, receivable: 900, payable: 400, agencyOverride: 100, feeType: 'paid' },
] });
const loan = () => new LoanProduct({ _id: LOAN, name: 'Loan', loanCategory: 'personal', commissionBrackets: [{ level: 'L', minimumSalary: 0, receivable: 1, payable: 0.6, agencyOverridePct: 0.2 }] });
const RATES = [
  { agency: SMALL, productType: 'credit_card', product: CARD, brackets: [{ level: 'A', total: 600, agentAmount: 450 }] },
  { agency: SMALL, productType: 'loan', product: LOAN, brackets: [{ level: 'L', total: 0.9, agentAmount: 0.5 }] },
];

function world(t) {
  t.mock.method(User, 'findOne', (f) => chain(USERS[f._id] || null));
  t.mock.method(SmallAgencyRate, 'find', (f) => chain(RATES.filter((r) => r.agency === String(f.agency) && r.productType === f.productType)));
}
// What `who` receives when a route answers through protect.
async function answer(t, who, handler, req = {}) {
  let user = USERS[who];
  t.mock.method(User, 'findById', () => chain(user));
  let sent;
  const res = {
    statusCode: 200, headers: {},
    status(c) { this.statusCode = c; return this; },
    get() { return undefined; },
    set(k, v) { this.headers[k] = v; return this; },
    type() { return this; },
    json(b) { sent = b === undefined ? undefined : JSON.parse(JSON.stringify(b)); return this; },
    send(b) { sent = JSON.parse(b); return this; },
  };
  const r = { headers: { authorization: `Bearer ${jwt.sign({ id: 'x' }, process.env.JWT_SECRET)}` }, params: {}, query: {}, body: {}, ...req };
  await protect(r, res, () => {});
  await handler(r, res);
  assert.equal(res.statusCode, 200, JSON.stringify(sent));
  return sent;
}
const amounts = (product) => product.commissionBrackets.map((b) => [b.payable, b.agencyOverride, b.agencyOverridePct, b.subAgentShare]);

test('card list: the small agency sees its amounts and its share, its agent the agent amount, others what they saw before', async (t) => {
  world(t);
  t.mock.method(CardProduct, 'find', () => chain([card()]));
  const list = require('../controllers/cardProduct.controller').list;
  assert.deepEqual(amounts((await answer(t, SMALL, list))[0]), [[600, 0, 0, 150], [500, 0, 0, 100]]);
  assert.deepEqual(amounts((await answer(t, AGENT, list))[0]), [[450, undefined, undefined, undefined], [400, undefined, undefined, undefined]]);
  assert.deepEqual(amounts((await answer(t, FREE, list))[0]), [[60, undefined, undefined, undefined], [400, undefined, undefined, undefined]]);
  assert.deepEqual(amounts((await answer(t, SUPER, list))[0]), [[60, 40, undefined, undefined], [400, 100, undefined, undefined]]);
  const forAdmin = await answer(t, 'admin', list);
  assert.deepEqual([forAdmin[0].commissionBrackets[0].receivable, forAdmin[0].commissionBrackets[0].payable], [850, 60]);
});

test('the fields around the amounts stay (fee, bank, name)', async (t) => {
  world(t);
  t.mock.method(CardProduct, 'find', () => chain([card()]));
  const [p] = await answer(t, SMALL, require('../controllers/cardProduct.controller').list);
  assert.equal(p.name, 'Card');
  assert.equal(p.commissionBrackets[1].feeType, 'paid');
  assert.equal('receivable' in p.commissionBrackets[0], false);
});

test('loan and account lists', async (t) => {
  world(t);
  t.mock.method(LoanProduct, 'find', () => chain([loan()]));
  t.mock.method(AccountProduct, 'find', () => chain([new AccountProduct({ _id: CARD, name: 'Acc', accountCategory: 'savings', commissionBrackets: [{ minimumSalary: 0, receivable: 200, payable: 70, agencyOverride: 30 }] })]));
  const loans = require('../controllers/loanProduct.controller').list;
  assert.deepEqual(amounts((await answer(t, SMALL, loans))[0]), [[0.9, 0, 0, 0.4]]);
  assert.deepEqual(amounts((await answer(t, AGENT, loans))[0]), [[0.5, undefined, undefined, undefined]]);
  const accounts = require('../controllers/accountProduct.controller').list;
  assert.deepEqual(amounts((await answer(t, SMALL, accounts))[0]), [[100, 0, 0, 30]]);
});

test('Product of the Month shows the same amounts', async (t) => {
  world(t);
  t.mock.method(ProductOfMonth, 'getSingleton', async () => ({ items: [{ productType: 'credit_card', product: CARD }, { productType: 'loan', product: LOAN }] }));
  t.mock.method(CardProduct, 'find', () => chain([card().toObject()]));
  t.mock.method(LoanProduct, 'find', () => chain([{ ...loan().toObject(), isActive: true }]));
  const get = require('../controllers/productOfMonth.controller').getForAgent;
  const pay = async (who) => (await answer(t, who, get)).items.map((i) => i.product.commissionBrackets[0].payable);
  assert.deepEqual(await pay(SMALL), [600, 0.9]);
  assert.deepEqual(await pay(AGENT), [450, 0.5]);
  assert.deepEqual(await pay(FREE), [60, 0.6]);
});

// ---- leads ----

const SAVED = { product: CARD, brackets: [{ minimumSalary: 5000, total: 101, agentAmount: 71 }, { minimumSalary: 10000, total: 202, agentAmount: 152 }] };
const lead = (over = {}) => {
  const l = new Lead({
    _id: LEAD, leadNumber: 'LD-1', customerName: 'Claire', productType: 'credit_card', agent: AGENT, superAgent: SMALL, smallAgency: SMALL, smallAgencyRate: SAVED,
    status: 'approved', commission: 71, grossCommission: 850, agencyOverrideAmount: 30, agencyOverrideAgency: SMALL, agencyOverrideStatus: 'pending', ...over,
  }).toObject();
  return { ...l, cardProduct: card().toObject() };
};
const SHARE = ['agencyOverrideAmount', 'agencyOverrideAgency', 'agencyOverrideStatus'];
const see = (t, who, l) => answer(t, who, async (req, res) => res.json([l]));

test('a lead shows the amounts it was saved with, not those of today', async (t) => {
  const [mine] = await see(t, AGENT, lead());
  assert.deepEqual(amounts(mine.cardProduct), [[71, undefined, undefined, undefined], [152, undefined, undefined, undefined]]);
  assert.equal(mine.cardProduct.commissionBrackets[1].feeType, 'paid');
  const [own] = await see(t, SMALL, lead({ agent: SMALL, superAgent: null, commission: 101 }));
  assert.deepEqual(amounts(own.cardProduct), [[101, 0, 0, undefined], [202, 0, 0, undefined]]);
});

test('the agent of a small agency never receives its total, its share or the saved amounts', async (t) => {
  const text = JSON.stringify(await see(t, AGENT, lead()));
  for (const secret of ['smallAgency', 'agencyOverride', 'subAgentShare', 'grossCommission', 'receivable', '101', '850']) assert.ok(!text.includes(secret), secret);
});

test('its agents\' leads: the small agency sees its saved share per level, not the bank commission', () => {
  const out = JSON.parse(JSON.stringify(redactForSuperAgent(lead())));
  assert.deepEqual(out.cardProduct.commissionBrackets, [{ minimumSalary: 5000, agencyOverride: 30 }, { minimumSalary: 10000, agencyOverride: 50 }]);
  assert.equal(out.myCommission, 30);
  assert.equal('smallAgencyRate' in out, false);
});

const withBonus = () => lead({ slabCounts: true, slabBonus: { payout: id('8'), month: '2026-11', extra: 50, amount: 0, takenBack: 0 } });
for (const [who, sees] of [[SMALL, false], [AGENT, false], [PROC, false], ['staff', false], ['coordinator', false], ['product', false], ['leads', false], ['finance', true], ['admin', true]]) {
  test(`the slab extra on a lead: ${USERS[who].adminScope || USERS[who].employeeType || who} ${sees ? 'sees' : 'does not see'} it`, async (t) => {
    const [l] = await see(t, who, withBonus());
    assert.deepEqual(['slabBonus' in l, 'slabCounts' in l], [sees, sees]);
  });
}

for (const who of [PROC, 'staff']) {
  test(`a processing agency's ${who === PROC ? 'owner' : 'staff'} never receives a small agency's share or saved amounts, nor anyone else's; its own bonus it does`, async (t) => {
    const [small] = await see(t, who, lead());
    for (const k of [...SHARE, 'smallAgency', 'smallAgencyRate', 'agencyOverridePaidAt', 'agencyOverrideTakenBack']) assert.equal(k in small, false, k);
    assert.deepEqual([small.commission, small.grossCommission, small.cardProduct.commissionBrackets[0].receivable], [71, 850, 850]);
    // A super agent's share is not the agency's "Referral Bonus" either.
    for (const agencyOverrideAgency of [SUPER, { _id: SUPER, name: 'Super' }]) {
      const [other] = await see(t, who, lead({ smallAgency: null, smallAgencyRate: undefined, agencyOverrideAgency }));
      for (const k of [...SHARE, 'agencyOverridePaidAt']) assert.equal(k in other, false, k);
      assert.equal(other.commission, 71);
    }
    const [own] = await see(t, who, lead({ smallAgency: null, smallAgencyRate: undefined, agencyOverrideAgency: PROC }));
    assert.equal(own.agencyOverrideAmount, 30);
  });
}

for (const [who, sees] of [['admin', true], ['finance', true], ['coordinator', false], ['product', false], ['leads', false]]) {
  test(`${who} admin ${sees ? 'sees' : 'does not see'} the saved amounts, and sees the share as before`, async (t) => {
    const [l] = await see(t, who, lead());
    assert.equal('smallAgencyRate' in l, sees);
    assert.equal(l.agencyOverrideAmount, 30);
  });
}

test('answers without a small agency\'s lead are sent on unchanged, also empty ones', async (t) => {
  assert.deepEqual(await answer(t, PROC, async (req, res) => res.json({ ok: true, at: new Date(0) })), { ok: true, at: '1970-01-01T00:00:00.000Z' });
  assert.equal(await answer(t, PROC, async (req, res) => res.json(undefined)), undefined);
});

test('the Volume Bonus is empty for a small agency and unchanged for its agent', async (t) => {
  world(t);
  t.mock.method(Lead, 'find', () => chain([]));
  t.mock.method(Lead, 'countDocuments', async () => 60);
  t.mock.method(Clawback, 'find', () => chain([]));
  t.mock.method(VolumeBonus, 'findOne', () => chain({ threshold: 50, amount: 500 }));
  const ledger = require('../controllers/lead.controller').myLedger;
  assert.equal((await answer(t, SMALL, ledger)).monthlyBonus, null);
  assert.equal((await answer(t, AGENT, ledger)).monthlyBonus.amount, 500);
});
