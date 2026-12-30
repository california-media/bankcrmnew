const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const { resolvePartner } = require('../utils/superAgent');
const { settlePartner, refreshRate, rateForLead } = require('../services/smallAgency.service');
const { resolveCommissions, recalcOnStatusChange } = require('../services/commission.service');

// What is paid on a small agency's lead: the amounts saved on the lead at submit.
// No DB is touched.

const id = (c) => c.repeat(24);
const [AGENCY_1, AGENCY_2, AGENT, SUPER, CARD, CARD_2, LOAN, ACCOUNT] = ['1', '2', 'a', 'b', 'c', 'd', 'e', 'f'].map(id);
const chain = (doc) => { const c = { select: () => c, sort: () => c, lean: async () => doc, then: (ok, no) => Promise.resolve(doc).then(ok, no) }; return c; };

function world(t, { rates = [], users = {}, partner = null, ...products } = {}) {
  const w = {
    card: { _id: CARD, commissionBrackets: [{ level: 'A', minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40 }, { level: 'B', minimumSalary: 10000, receivable: 900, payable: 400, agencyOverride: 100 }] },
    card2: { _id: CARD_2, commissionBrackets: [{ level: 'C', minimumSalary: 5000, receivable: 300, payable: 30, agencyOverride: 5 }] },
    loan: { _id: LOAN, commissionBrackets: [{ level: 'L', minimumSalary: 0, receivable: 1, payable: 0.6, agencyOverridePct: 0.4 }] },
    account: { _id: ACCOUNT, commissionBrackets: [{ level: 'X', minimumSalary: 0, receivable: 200, payable: 70, agencyOverride: 30 }] },
    rates, ...products,
  };
  const find = (...keys) => (i) => chain(keys.map((k) => w[k]).find((p) => p && String(p._id) === String(i)) || null);
  t.mock.method(CardProduct, 'findById', find('card', 'card2'));
  t.mock.method(LoanProduct, 'findById', find('loan'));
  t.mock.method(AccountProduct, 'findById', find('account'));
  t.mock.method(SmallAgencyRate, 'findOne', (f) => chain(w.rates.find((r) => Object.entries(f).every(([k, v]) => String(r[k]) === String(v))) || null));
  t.mock.method(User, 'findOne', () => chain(partner));
  t.mock.method(User, 'findById', (i) => chain(users[String(i)] || null));
  return w;
}
const cardRate = (agency, ...brackets) => ({ agency, productType: 'credit_card', product: CARD, brackets });
const OWN = (agency) => ({ _id: agency, role: 'agent', isSuperAgent: true, isSmallAgency: true });
const cardLead = (over = {}) => ({ productType: 'credit_card', cardProduct: CARD, customerSalary: 7000, commissionRuleVersion: 2, agent: AGENT, ...over });
const money = async (lead) => { const r = await resolveCommissions(lead); return [r.payable, r.agencyOverride, r.agencyOverrideAgency && String(r.agencyOverrideAgency)]; };

test('the partner of a lead: the small agency itself, the agent\'s active partner, or nobody', async (t) => {
  world(t, { partner: { _id: AGENCY_1, isSmallAgency: true } });
  assert.deepEqual(await resolvePartner(OWN(AGENCY_1)), { superAgent: null, smallAgency: AGENCY_1 });
  assert.deepEqual(await resolvePartner({ role: 'agent', superAgent: AGENCY_1 }), { superAgent: AGENCY_1, smallAgency: AGENCY_1 });
  assert.deepEqual(await resolvePartner({ role: 'agent' }), { superAgent: null, smallAgency: null });
  assert.deepEqual(await resolvePartner(null), { superAgent: null, smallAgency: null });
  const filter = User.findOne.mock.calls[0].arguments[0];
  assert.deepEqual(filter, { _id: AGENCY_1, isSuperAgent: true, isActive: true });
});

test('a super agent as partner is not a small agency', async (t) => {
  world(t, { partner: { _id: SUPER } });
  assert.deepEqual(await resolvePartner({ role: 'agent', superAgent: SUPER }), { superAgent: SUPER, smallAgency: null });
});

test('the same card pays 50 to agency 1 and 100 to agency 2', async (t) => {
  world(t, { rates: [cardRate(AGENCY_1, { level: 'A', total: 50 }), cardRate(AGENCY_2, { level: 'A', total: 100 })] });
  for (const [agency, amount] of [[AGENCY_1, 50], [AGENCY_2, 100]]) {
    const lead = cardLead({ agent: agency });
    await settlePartner(lead, OWN(agency));
    assert.deepEqual(await money(lead), [amount, 0, null]);
  }
});

test('100 = 60 + 40 on its agent\'s lead; the bank commission is unchanged', async (t) => {
  world(t, { partner: { _id: AGENCY_1, isSmallAgency: true } });
  const lead = cardLead();
  await settlePartner(lead, { role: 'agent', superAgent: AGENCY_1 });
  assert.equal(lead.superAgent, AGENCY_1);
  assert.deepEqual(await money(lead), [60, 40, AGENCY_1]);
  assert.equal((await resolveCommissions(lead)).receivable, 850);
});

test('accounts work like cards', async (t) => {
  world(t, { rates: [{ agency: AGENCY_1, productType: 'account', product: ACCOUNT, brackets: [{ level: 'X', total: 150, agentAmount: 90 }] }], partner: { _id: AGENCY_1, isSmallAgency: true } });
  const lead = { productType: 'account', accountProduct: ACCOUNT, agent: AGENT, commissionRuleVersion: 2 };
  await settlePartner(lead, { role: 'agent', superAgent: AGENCY_1 });
  assert.deepEqual(await money(lead), [90, 60, AGENCY_1]);
});

test('the salary picks the level from the saved amounts', async (t) => {
  world(t, { rates: [cardRate(AGENCY_1, { level: 'B', total: 800 })] });
  const lead = cardLead({ agent: AGENCY_1 });
  await settlePartner(lead, OWN(AGENCY_1));
  assert.deepEqual((await money(lead))[0], 100);
  lead.customerSalary = 12000;
  assert.deepEqual((await money(lead))[0], 800);
});

test('loans: agent part and share are rounded and always add up to the total', async (t) => {
  world(t, { rates: [{ agency: AGENCY_1, productType: 'loan', product: LOAN, brackets: [{ level: 'L', total: 0.55, agentAmount: 0.35 }] }], partner: { _id: AGENCY_1, isSmallAgency: true } });
  const lead = { productType: 'loan', loanProduct: LOAN, loanAmount: 333333, agent: AGENT, commissionRuleVersion: 2 };
  await settlePartner(lead, { role: 'agent', superAgent: AGENCY_1 });
  assert.deepEqual(await money(lead), [1166.67, 666.66, AGENCY_1]);
  for (const loanAmount of [1, 77777, 100001, 250000.5, 999999]) {
    lead.loanAmount = loanAmount;
    const [agent, share] = await money(lead);
    assert.equal(Math.round((agent + share) * 100), Math.round(loanAmount * 0.55));
  }
  lead.loanAmount = undefined;
  assert.deepEqual((await money(lead)).slice(0, 2), [0, 0]);
});

test('a rate changed after submit does not change the lead', async (t) => {
  const w = world(t, { rates: [cardRate(AGENCY_1, { level: 'A', total: 50 })] });
  const lead = cardLead({ agent: AGENCY_1 });
  await settlePartner(lead, OWN(AGENCY_1));
  w.rates[0].brackets[0].total = 500;
  w.card.commissionBrackets[0].minimumSalary = 9000;
  await refreshRate(lead); // the same product saved again
  assert.deepEqual((await money(lead))[0], 50);
});

test('another product takes that product\'s amounts of today', async (t) => {
  world(t, { rates: [cardRate(AGENCY_1, { level: 'A', total: 50 }), { agency: AGENCY_1, productType: 'credit_card', product: CARD_2, brackets: [{ level: 'C', total: 33 }] }] });
  const lead = cardLead({ agent: AGENCY_1 });
  await settlePartner(lead, OWN(AGENCY_1));
  lead.cardProduct = CARD_2;
  await refreshRate(lead);
  assert.equal(String(lead.smallAgencyRate.product), CARD_2);
  assert.deepEqual((await money(lead))[0], 33);
});

test('a deleted product: the saved amounts and the saved bank commission stay', async (t) => {
  const w = world(t, { rates: [cardRate(AGENCY_1, { level: 'A', total: 50 })] });
  const lead = cardLead({ agent: AGENCY_1, grossCommission: 850 });
  await settlePartner(lead, OWN(AGENCY_1));
  w.card = null;
  const r = await resolveCommissions(lead);
  assert.deepEqual([r.payable, r.receivable], [50, 850]);
});

test('a lead without a product has no amounts yet; they are fixed when the product is chosen', async (t) => {
  world(t);
  const lead = { productType: 'credit_card', agent: AGENCY_1, customerSalary: 7000 };
  await settlePartner(lead, OWN(AGENCY_1));
  assert.equal(lead.smallAgency, AGENCY_1);
  assert.equal(lead.smallAgencyRate, undefined);
  lead.cardProduct = CARD;
  await refreshRate(lead);
  assert.deepEqual((await money(lead))[0], 100);
});

test('the saved amounts survive the Lead model, and nothing else is saved with them', async (t) => {
  world(t, { rates: [cardRate(AGENCY_1, { level: 'A', total: 50 })] });
  const lead = new Lead(cardLead({ agent: AGENCY_1 }));
  await settlePartner(lead, OWN(AGENCY_1));
  assert.deepEqual(JSON.parse(JSON.stringify(lead.smallAgencyRate)), { product: CARD, brackets: [{ minimumSalary: 5000, total: 50, agentAmount: 50 }, { minimumSalary: 10000, total: 500, agentAmount: 400 }] });
  assert.equal(String(lead.smallAgency), AGENCY_1);
  assert.deepEqual((await money(lead))[0], 50);
});

test('rateForLead: no product, no amounts', async (t) => {
  world(t);
  assert.equal(await rateForLead(AGENCY_1, 'credit_card', id('9')), undefined);
});

// Everyone else is paid as before: the rates are never even looked up.
for (const [who, lead, users, want] of [
  ['an agent', {}, { [AGENT]: { role: 'agent' } }, [60, 0, null]],
  ['a super agent', { agent: SUPER }, { [SUPER]: { role: 'agent', isSuperAgent: true } }, [100, 0, null]],
  ['a super agent\'s agent', { superAgent: SUPER }, {}, [60, 40, SUPER]],
  ['a wholesale agency', { agent: AGENCY_2 }, { [AGENCY_2]: { role: 'agency', agencyCommissionModel: 'wholesale' } }, [60, 0, null]],
  ['a referral agency', { agent: AGENCY_2 }, { [AGENCY_2]: { role: 'agency', agencyCommissionModel: 'referral' } }, [850, 0, null]],
  ['an agent of a referral agency', {}, { [AGENT]: { role: 'agent', agency: AGENCY_2 }, [AGENCY_2]: { agencyCommissionModel: 'referral' } }, [60, 40, AGENCY_2]],
  ['an agent who joined a small agency after this lead', {}, { [AGENT]: { role: 'agent', superAgent: AGENCY_1 } }, [60, 0, null]],
]) {
  test(`unchanged: ${who}`, async (t) => {
    world(t, { users, rates: [cardRate(AGENCY_1, { level: 'A', total: 5 }), cardRate(AGENCY_2, { level: 'A', total: 5 })] });
    assert.deepEqual(await money(cardLead(lead)), want);
    assert.equal(SmallAgencyRate.findOne.mock.callCount(), 0);
  });
}

// ---- does it count for the monthly slab bonus? ----

test('approved while the small agency is on: counts; while it is switched off: never', async (t) => {
  const users = { [AGENCY_1]: { isActive: true } };
  world(t, { users });
  const approve = async (over = {}) => {
    const lead = new Lead(cardLead({ smallAgency: AGENCY_1, status: 'approved', statusHistory: [{ status: 'approved', changedAt: new Date() }], ...over }));
    return (await recalcOnStatusChange(lead)).slabCounts;
  };
  assert.equal(await approve(), true);
  assert.equal(await approve({ smallAgency: null }), undefined);
  users[AGENCY_1].isActive = false;
  assert.equal(await approve(), false);
  // Undo Rejection puts the first approval back: what was decided then stays.
  const restored = [{ status: 'approved', changedAt: new Date() }, { status: 'approved', restored: true, changedAt: new Date() }];
  assert.equal(await approve({ slabCounts: true, statusHistory: restored }), true);
});
