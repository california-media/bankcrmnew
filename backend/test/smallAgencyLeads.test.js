const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const User = require('../models/User');
const Lead = require('../models/Lead');
const Bank = require('../models/Bank');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const EmployeeStatus = require('../models/EmployeeStatus');
const Notification = require('../models/Notification');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const waba = require('../services/waba.service');
const { PAID_PART_MESSAGE } = require('../services/leadMoney.service');
const { saveReferralLead } = require('../services/referralLead.service');
const { recalcOnStatusChange } = require('../services/commission.service');
const ctrl = require('../controllers/lead.controller');

// Every way a lead is created or changed keeps the small agency and its amounts
// right. Card: normal agent 60, super agent differ 40. The small agency has 600
// for it, its agents 450. No DB is touched.

const id = (c) => c.repeat(24);
const [SMALL, SUPER, AGENT, FREE, CARD, CARD_2, LOAN, BANK, PROC, LEAD, ADMIN_ID] = ['1', '2', 'a', 'b', 'c', 'd', 'e', 'f', '3', '5', '9'].map(id);
const ADMIN = { _id: ADMIN_ID, role: 'admin', adminScope: null, name: 'Admin' };
const same = (a, b) => String(a?._id || a) === String(b?._id || b);
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'session', 'lean']) c[m] = () => c; return c; };

function world(t, over = {}) {
  const w = {
    users: {
      [SMALL]: { _id: SMALL, role: 'agent', isSuperAgent: true, isSmallAgency: true, isActive: true, email: 'small@t.ae', leadCount: 0 },
      [SUPER]: { _id: SUPER, role: 'agent', isSuperAgent: true, isActive: true, email: 'super@t.ae', leadCount: 0 },
      [AGENT]: { _id: AGENT, role: 'agent', isActive: true, superAgent: SMALL, email: 'agent@t.ae', leadCount: 0 },
      [FREE]: { _id: FREE, role: 'agent', isActive: true, email: 'free@t.ae', leadCount: 0 },
      [PROC]: { _id: PROC, role: 'agency', isActive: true },
    },
    products: {
      [CARD]: { _id: CARD, name: 'Card', bank: BANK, agency: PROC, isActive: true, commissionBrackets: [{ level: 'A', minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40 }] },
      [CARD_2]: { _id: CARD_2, name: 'Card 2', bank: BANK, agency: PROC, isActive: true, commissionBrackets: [{ level: 'B', minimumSalary: 5000, receivable: 300, payable: 30, agencyOverride: 5 }] },
      [LOAN]: { _id: LOAN, name: 'Loan', bank: BANK, agency: PROC, isActive: true, loanCategory: 'personal', commissionBrackets: [{ level: 'L', minimumSalary: 0, receivable: 1, payable: 0.6, agencyOverridePct: 0.2 }] },
    },
    rates: [
      { agency: SMALL, productType: 'credit_card', product: CARD, brackets: [{ level: 'A', total: 600, agentAmount: 450 }] },
      { agency: SMALL, productType: 'loan', product: LOAN, brackets: [{ level: 'L', total: 0.9, agentAmount: 0.5 }] },
    ],
    created: [], lead: null, ...over,
  };
  const user = (f) => Object.values(w.users).find((u) => Object.entries(f).every(([k, v]) => String(u[k]) === String(v))) || null;
  const product = (f) => Object.values(w.products).find((p) => (typeof f === 'string' ? same(p, f) : f.name.test(p.name))) || null;
  t.mock.method(User, 'findById', (i) => chain(w.users[String(i)] || null));
  t.mock.method(User, 'findOne', (f) => chain(user(f)));
  t.mock.method(User, 'find', () => chain([]));
  t.mock.method(User, 'findByIdAndUpdate', () => ({ leadCount: 1, then: undefined }));
  for (const M of [CardProduct, LoanProduct]) {
    t.mock.method(M, 'findById', (i) => {
      const p = product(String(i));
      const c = chain(p);
      c.populate = () => chain(p && { ...p, agency: w.users[PROC] });
      return c;
    });
    t.mock.method(M, 'findOne', async (f) => product(f));
  }
  t.mock.method(SmallAgencyRate, 'findOne', (f) => chain(w.rates.find((r) => Object.entries(f).every(([k, v]) => String(r[k]) === String(v))) || null));
  t.mock.method(Bank, 'findById', () => chain({ _id: BANK, name: 'ADCB' }));
  t.mock.method(Bank, 'findOne', async () => ({ _id: BANK, name: 'ADCB' }));
  t.mock.method(EmployeeStatus, 'findOne', () => chain(null));
  t.mock.method(EmployeeStatus, 'findById', () => chain(null));
  t.mock.method(Notification, 'insertMany', async (d) => d);
  t.mock.method(waba, 'sendConsentMessage', async () => ({}));
  t.mock.method(Lead, 'create', async (d) => { const l = new Lead(d); w.created.push(l); return l; });
  t.mock.method(Lead.prototype, 'save', async function save() { if (this.isNew) w.created.push(this); w.saved = this; return this; });
  t.mock.method(Lead.prototype, 'populate', async function populate() { return this; });
  t.mock.method(Lead, 'findById', () => chain(w.lead));
  t.mock.method(Lead, 'findOne', () => chain(w.lead));
  return w;
}
const lead = (over = {}) => Lead.hydrate({
  _id: LEAD, leadNumber: 'LD-1', customerName: 'Claire', phone: '971500000001', email: 'c@t.ae', productType: 'credit_card', cardProduct: CARD, bank: BANK,
  agency: PROC, customerSalary: 9000, commissionRuleVersion: 2, status: 'submitted', commissionStatus: 'none', agencyPaymentStatus: 'pending', ...over,
});
const SAVED = { product: CARD, brackets: [{ minimumSalary: 5000, total: 100, agentAmount: 70 }] };
const agentLead = (over = {}) => lead({ agent: AGENT, superAgent: SMALL, smallAgency: SMALL, smallAgencyRate: SAVED, grossCommission: 850, commission: 70, ...over });
const run = async (name, { user = ADMIN, body = {} } = {}) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await ctrl[name]({ params: { id: LEAD }, user, body }, res);
  return res;
};
const importRows = async (row, user = ADMIN) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([row]), 'S');
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await ctrl.importLeads({ user, file: { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) } }, res);
  assert.equal(res.code, 200, JSON.stringify(res.body));
  return res.body;
};
const belongs = (l) => [l.superAgent, l.smallAgency].map((x) => (x ? String(x) : null));
const FORM = { customerName: 'Claire', phone: '971500000001', productType: 'credit_card', cardProduct: CARD, customerSalary: 9000 };

test('create: the small agency gets its amount, its agent the agent amount, others are unchanged', async (t) => {
  const w = world(t);
  for (const [who, amount, partner] of [[SMALL, 600, [null, SMALL]], [AGENT, 450, [SMALL, SMALL]], [FREE, 60, [null, null]], [SUPER, 100, [null, null]]]) {
    const r = await run('create', { user: w.users[who], body: FORM });
    assert.equal(r.code, 201, r.body?.message);
    const l = w.created.pop();
    assert.equal(l.commission, amount);
    assert.equal(l.grossCommission, 850);
    assert.deepEqual(belongs(l), partner);
  }
});

test('send to agency: the amounts of that day are fixed, not those of the draft', async (t) => {
  const w = world(t);
  w.lead = agentLead({ status: 'draft' });
  const r = await run('sendToAgency', { user: w.users[AGENT] });
  assert.equal(r.code, 200, r.body?.message);
  assert.equal(w.lead.commission, 450);
  assert.equal(w.lead.smallAgencyRate.brackets[0].total, 600);
});

test('send to agency: left the small agency since the draft, so a normal lead with the normal amount', async (t) => {
  const w = world(t);
  w.users[AGENT].superAgent = null;
  w.lead = agentLead({ status: 'draft' });
  await run('sendToAgency', { user: w.users[AGENT] });
  assert.deepEqual(belongs(w.lead), [null, null]);
  assert.equal(w.lead.smallAgencyRate, undefined);
  assert.equal(w.lead.commission, 60);
});

test('send to agency: a super agent\'s agent keeps the amount of the draft, as before', async (t) => {
  const w = world(t);
  w.users[AGENT].superAgent = SUPER;
  w.lead = lead({ agent: AGENT, status: 'draft', commission: 55 });
  await run('sendToAgency', { user: w.users[AGENT] });
  assert.deepEqual(belongs(w.lead), [SUPER, null]);
  assert.equal(w.lead.commission, 55);
});

test('a draft sent by admin is decided that day too', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: AGENT, status: 'draft', commission: 60 });
  const r = await run('updateStatus', { body: { status: 'submitted' } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(belongs(w.lead), [SMALL, SMALL]);
  assert.equal(w.lead.commission, 450);
});

test('approval pays the amounts of the lead: 70 and a share of 30, also after the rate changed', async (t) => {
  const w = world(t);
  w.lead = agentLead();
  await run('updateStatus', { body: { status: 'approved' } });
  assert.deepEqual([w.lead.commission, w.lead.commissionStatus, w.lead.agencyOverrideAmount, w.lead.agencyOverrideStatus], [70, 'pending', 30, 'pending']);
  assert.equal(String(w.lead.agencyOverrideAgency), SMALL);
  await run('undoApproval');
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount, w.lead.agencyOverrideStatus], [70, 0, 'none']);
  await run('updateStatus', { body: { status: 'rejected' } });
  assert.equal(w.lead.commission, 0);
  await run('undoRejection');
  assert.equal(w.lead.commission, 70);
});

test('an old lead of an agent who joined later is approved with the normal amount and no share', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: AGENT, grossCommission: 850, commission: 60 });
  await run('updateStatus', { body: { status: 'approved' } });
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount, w.lead.agencyOverrideStatus], [60, 0, 'none']);
});

test('the same product saved again changes nothing; another product takes its amounts of today', async (t) => {
  const w = world(t);
  w.lead = agentLead({ status: 'approved', commissionStatus: 'pending', agencyOverrideAmount: 30, agencyOverrideStatus: 'pending', agencyOverrideAgency: SMALL });
  let r = await run('updateProduct', { body: { bank: BANK, productId: CARD } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount], [70, 30]);
  r = await run('updateProduct', { body: { bank: BANK, productId: CARD_2 } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount], [30, 5]);
});

test('Complete Referral: the small agency of the submit day, the amounts of the day the product is chosen', async (t) => {
  const w = world(t);
  w.users[AGENT].superAgent = null; // left since
  w.lead = agentLead({ isReferral: true, productType: undefined, cardProduct: undefined, smallAgencyRate: undefined, commission: 0, grossCommission: 0 });
  const r = await run('completeReferral', { user: w.users[AGENT], body: { productType: 'credit_card', cardProduct: CARD } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(belongs(w.lead), [SMALL, SMALL]);
  assert.deepEqual([w.lead.commission, w.lead.grossCommission], [450, 850]);
});

test('Complete Referral after approval: the share is there and can be paid', async (t) => {
  const w = world(t);
  w.lead = agentLead({ isReferral: true, status: 'disbursed', productType: undefined, cardProduct: undefined, smallAgencyRate: undefined, commission: 0, grossCommission: 0, commissionStatus: 'pending' });
  const r = await run('completeReferral', { user: w.users[AGENT], body: { productType: 'credit_card', cardProduct: CARD } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount, w.lead.agencyOverrideStatus, String(w.lead.agencyOverrideAgency)], [450, 150, 'pending', SMALL]);
});

test('an approved lead moved back to Submitted: its share cannot be paid until it is approved again', async (t) => {
  const w = world(t);
  w.lead = agentLead({ status: 'approved', commissionStatus: 'pending', agencyOverrideAmount: 30, agencyOverrideStatus: 'pending', agencyOverrideAgency: SMALL });
  await run('updateStatus', { body: { status: 'submitted' } });
  assert.equal(w.lead.agencyOverrideStatus, 'none');
  await run('updateStatus', { body: { status: 'approved' } });
  assert.deepEqual([w.lead.agencyOverrideStatus, w.lead.agencyOverrideAmount], ['pending', 30]);
});

test('Complete Referral: a normal agent and a super agent get what they got before', async (t) => {
  const w = world(t);
  for (const [who, amount] of [[FREE, 60], [SUPER, 100]]) {
    w.lead = lead({ agent: who, isReferral: true, productType: undefined, cardProduct: undefined });
    await run('completeReferral', { user: w.users[who], body: { productType: 'credit_card', cardProduct: CARD } });
    assert.deepEqual([w.lead.commission, w.lead.grossCommission], [amount, 850]);
  }
  w.lead = lead({ agent: FREE, isReferral: true, productType: undefined, cardProduct: undefined });
  await run('completeReferral', { user: w.users[FREE], body: { productType: 'loan', loanProduct: LOAN, loanAmount: 100000 } });
  assert.deepEqual([w.lead.commission, w.lead.grossCommission], [600, 1000]);
});

// ---- referral form and customer link ----

const REF = { customerName: 'Claire', phone: '971500000001', email: 'c@t.ae', salary: 9000, productType: 'credit_card', cardProduct: CARD };
const submitForm = async (agent, body = {}) => { const r = await saveReferralLead({ agent, body: { ...REF, ...body } }); assert.equal(r.error, undefined); return r.lead; };

test('referral form: the small agency and its amounts on the first submit', async (t) => {
  const w = world(t);
  const l = await submitForm(w.users[AGENT]);
  assert.deepEqual(belongs(l), [SMALL, SMALL]);
  assert.deepEqual([l.commission, l.smallAgencyRate.brackets[0].total], [450, 600]);
  assert.equal((await submitForm(w.users[SMALL])).commission, 600);
  assert.equal((await submitForm(w.users[FREE])).commission, 60);
});

test('referral form sent again: the first submit keeps the small agency and the amounts', async (t) => {
  const w = world(t);
  w.users[AGENT].superAgent = null; // left since
  w.lead = agentLead({ isReferral: true });
  const l = await submitForm(w.users[AGENT], { leadId: LEAD });
  assert.equal(l, w.lead);
  assert.deepEqual(belongs(l), [SMALL, SMALL]);
  assert.equal(l.commission, 70);
});

test('referral form sent again with another product: that product\'s amounts of today', async (t) => {
  const w = world(t);
  w.lead = agentLead({ isReferral: true });
  const l = await submitForm(w.users[AGENT], { leadId: LEAD, cardProduct: CARD_2 });
  assert.equal(l.commission, 30);
  assert.equal(String(l.smallAgencyRate.product), CARD_2);
});

test('referral form sent again after the agent joined: it stays a normal lead', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: AGENT, isReferral: true, commission: 60 });
  const l = await submitForm(w.users[AGENT], { leadId: LEAD });
  assert.deepEqual(belongs(l), [null, null]);
  assert.equal(l.commission, 60);
});

test('a referral draft is decided when the customer submits it', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: AGENT, isReferral: true, status: 'draft', cardProduct: undefined });
  const l = await submitForm(w.users[AGENT], { leadId: LEAD });
  assert.deepEqual(belongs(l), [SMALL, SMALL]);
  assert.equal(l.commission, 450);
});

// ---- Excel ----

const ROW = { 'Customer Name': 'Claire', Phone: '971500000001', 'Product Type': 'credit_card', Bank: 'ADCB', 'Product Name': 'Card', 'Monthly Salary': 9000 };

test('Excel create: attached to the small agency with its amounts; others unchanged', async (t) => {
  const w = world(t);
  for (const [email, amount, partner] of [['agent@t.ae', 450, [SMALL, SMALL]], ['small@t.ae', 600, [null, SMALL]], ['free@t.ae', 60, [null, null]]]) {
    assert.deepEqual((await importRows({ ...ROW, 'Agent Email': email })).failed, []);
    const l = w.created.pop();
    assert.equal(l.commission, amount);
    assert.deepEqual(belongs(l), partner);
    assert.equal(l.agencyOverrideStatus, 'none');
  }
});

test('Excel create as disbursed: the share can be paid', async (t) => {
  const w = world(t);
  await importRows({ ...ROW, 'Agent Email': 'agent@t.ae', Disbursed: 'Yes' });
  const l = w.created.pop();
  assert.deepEqual([l.status, l.commission, l.agencyOverrideAmount, l.agencyOverrideStatus, String(l.agencyOverrideAgency)], ['disbursed', 450, 150, 'pending', SMALL]);
});

const LOAN_ROW = { ...ROW, 'Product Type': 'loan', 'Product Name': 'Loan', 'Loan Amount': 100000 };
const share = (l) => [l.agencyOverrideAmount, l.agencyOverrideStatus, l.agencyOverrideAgency && String(l.agencyOverrideAgency)];

test('Excel create: attached to the super agent of its agent, who earns the share from the approval on', async (t) => {
  const w = world(t);
  w.users[FREE].superAgent = SUPER;
  for (const [row, amount, differ] of [[ROW, 60, 40], [LOAN_ROW, 600, 200]]) {
    assert.deepEqual((await importRows({ ...row, 'Agent Email': 'free@t.ae' })).failed, []);
    const l = w.created.pop();
    assert.deepEqual([...belongs(l), l.commission, ...share(l)], [SUPER, null, amount, 0, 'none', null]);
    l.status = 'approved';
    await recalcOnStatusChange(l);
    assert.deepEqual([l.commission, ...share(l)], [amount, differ, 'pending', SUPER]);
  }
});

test('Excel create as disbursed: the super agent\'s share can be paid', async (t) => {
  const w = world(t);
  w.users[FREE].superAgent = SUPER;
  for (const [row, amount, differ] of [[ROW, 60, 40], [LOAN_ROW, 600, 200]]) {
    await importRows({ ...row, 'Agent Email': 'free@t.ae', Disbursed: 'Yes' });
    const l = w.created.pop();
    assert.deepEqual([...belongs(l), l.commission, ...share(l)], [SUPER, null, amount, differ, 'pending', SUPER]);
  }
});

test('Excel create for a super agent: the whole amount at once, also as disbursed', async (t) => {
  const w = world(t);
  for (const made of [false, true]) {
    if (made) madeSuper(t, w);
    for (const more of [{}, { Disbursed: 'Yes' }]) {
      for (const [row, amount] of [[ROW, 100], [LOAN_ROW, 800]]) {
        await importRows({ ...row, ...more, 'Agent Email': made ? 'free@t.ae' : 'super@t.ae' });
        const l = w.created.pop();
        assert.deepEqual([...belongs(l), l.commission, ...share(l)], [null, null, amount, 0, 'none', null]);
      }
    }
  }
});

test('Excel create: a super agent who is switched off gets nothing', async (t) => {
  const w = world(t);
  w.users[FREE].superAgent = SUPER;
  w.users[SUPER].isActive = false;
  await importRows({ ...ROW, 'Agent Email': 'free@t.ae', Disbursed: 'Yes' });
  const l = w.created.pop();
  assert.deepEqual([...belongs(l), l.commission, ...share(l)], [null, null, 60, 0, 'none', null]);
});

test('Excel update with a blank salary: the saved salary and the saved amounts', async (t) => {
  const w = world(t);
  w.lead = agentLead({ smallAgencyRate: { product: CARD, brackets: [{ minimumSalary: 5000, total: 100, agentAmount: 70 }, { minimumSalary: 8000, total: 200, agentAmount: 90 }] } });
  const { 'Monthly Salary': _, ...row } = ROW;
  assert.deepEqual((await importRows({ ...row, 'Lead No': 'LD-1', 'Lead Status': 'approved' })).failed, []);
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount], [90, 110]);
});

test('Excel "Agent Email": the small agency and amounts are worked out again, both ways', async (t) => {
  const w = world(t);
  w.lead = agentLead({ status: 'approved', commissionStatus: 'pending', agencyOverrideAmount: 30, agencyOverrideStatus: 'pending', agencyOverrideAgency: SMALL });
  assert.deepEqual((await importRows({ 'Lead No': 'LD-1', 'Agent Email': 'free@t.ae' })).failed, []);
  assert.deepEqual(belongs(w.lead), [null, null]);
  assert.deepEqual([String(w.lead.agent), w.lead.commission, w.lead.agencyOverrideAmount, w.lead.agencyOverrideStatus], [FREE, 60, 0, 'none']);
  await importRows({ 'Lead No': 'LD-1', 'Agent Email': 'agent@t.ae' });
  assert.deepEqual(belongs(w.lead), [SMALL, SMALL]);
  assert.deepEqual([w.lead.commission, w.lead.agencyOverrideAmount, w.lead.agencyOverrideStatus], [450, 150, 'pending']);
});

test('Excel "Agent Email" is refused when something was paid', async (t) => {
  const w = world(t);
  w.lead = agentLead({ status: 'approved', commissionStatus: 'pending', agencyOverrideAmount: 30, agencyOverrideStatus: 'paid', agencyOverrideAgency: SMALL });
  const { failed } = await importRows({ 'Lead No': 'LD-1', 'Agent Email': 'free@t.ae' });
  assert.match(failed[0].reason, new RegExp(PAID_PART_MESSAGE));
  assert.equal(String(w.lead.agent), AGENT);
});

test('Excel "Agent Email" between two normal agents keeps the partner, as before', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: SUPER, superAgent: SUPER, commission: 60 });
  await importRows({ 'Lead No': 'LD-1', 'Agent Email': 'free@t.ae' });
  assert.deepEqual(belongs(w.lead), [SUPER, null]);
  assert.equal(w.lead.commission, 60);
});

test('Excel "Agent Email" is refused for a paid lead of a normal agent too', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: SUPER, status: 'disbursed', commission: 60, commissionStatus: 'paid' });
  const { failed } = await importRows({ 'Lead No': 'LD-1', 'Agent Email': 'free@t.ae' });
  assert.match(failed[0].reason, new RegExp(PAID_PART_MESSAGE));
  assert.equal(String(w.lead.agent), SUPER);
});

test('Excel: an old sheet uploaded again changes no paid amount', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: FREE, status: 'disbursed', cardProduct: CARD, commission: 90, commissionStatus: 'paid' });
  assert.deepEqual((await importRows({ ...ROW, 'Lead No': 'LD-1' })).failed, []);
  assert.deepEqual([w.lead.commission, w.lead.commissionTakenBack], [90, 0]);
});

test('Excel: the loan amount of a rejected lead that was paid stays', async (t) => {
  const w = world(t);
  w.lead = lead({ agent: FREE, productType: 'loan', loanProduct: LOAN, cardProduct: undefined, loanAmount: 100000, status: 'rejected', commission: 600, commissionStatus: 'clawed_back', commissionTakenBack: 600 });
  const { failed } = await importRows({ ...ROW, 'Lead No': 'LD-1', 'Product Type': 'loan', 'Product Name': 'Loan', 'Loan Amount': 50000 });
  assert.match(failed[0]?.reason || '', new RegExp(PAID_PART_MESSAGE));
  assert.equal(w.lead.loanAmount, 100000);
});

// ---- the agent was made a super agent by an admin (makeSuperAgent) ----

// FREE sent the leads in `sent` before that. As a super agent: 60 + 40.
const madeSuper = (t, w, { sent = [] } = {}) => {
  Object.assign(w.users[FREE], { isSuperAgent: true, superAgentSince: new Date() });
  t.mock.method(User, 'exists', async (f) => (same(f._id, FREE) && sent.includes(String(f.leadsBeforeSuperAgent)) ? { _id: 1 } : null));
};
const SEND_DRAFT = {
  'by the agent': (w) => run('sendToAgency', { user: w.users[FREE] }),
  'by an admin': () => run('updateStatus', { body: { status: 'submitted' } }),
  'by Excel': () => importRows({ 'Lead No': 'LD-1', 'Lead Status': 'submitted' }),
};
for (const [how, send] of Object.entries(SEND_DRAFT)) {
  test(`an old draft sent ${how} after the switch is a new lead: no old partner, and the right amount at once`, async (t) => {
    for (const superAgent of [SUPER, null]) {
      const w = world(t);
      madeSuper(t, w);
      w.lead = lead({ agent: FREE, superAgent, status: 'draft', commission: 60 });
      await send(w);
      assert.equal(w.lead.status, 'submitted');
      assert.deepEqual(belongs(w.lead), [null, null]);
      assert.equal(w.lead.commission, 100);
    }
  });

  test(`a draft sent ${how} belongs to the super agent its agent has that day`, async (t) => {
    const w = world(t);
    w.users[FREE].superAgent = SUPER;
    w.lead = lead({ agent: FREE, status: 'draft', commission: 60 });
    await send(w);
    assert.deepEqual(belongs(w.lead), [SUPER, null]);
    assert.equal(w.lead.commission, 60);
  });
}

test('a draft sent by an admin with the same partner as before keeps the amount of the draft', async (t) => {
  const w = world(t);
  w.users[FREE].superAgent = SUPER;
  w.lead = lead({ agent: FREE, superAgent: SUPER, status: 'draft', commission: 55 });
  await SEND_DRAFT['by an admin']();
  assert.deepEqual(belongs(w.lead), [SUPER, null]);
  assert.equal(w.lead.commission, 55);
});

test('referral form sent again after the switch: the old partner and the normal amount stay', async (t) => {
  for (const superAgent of [SUPER, null]) {
    const w = world(t);
    madeSuper(t, w, { sent: [LEAD] });
    w.lead = lead({ agent: FREE, superAgent, isReferral: true, commission: 60 });
    const l = await submitForm(w.users[FREE], { leadId: LEAD });
    assert.equal(l, w.lead);
    assert.deepEqual(belongs(l), [superAgent, null]);
    assert.equal(l.commission, 60);
  }
});

test('referral form sent again after its agent got a super agent: it stays without one', async (t) => {
  const w = world(t);
  w.users[FREE].superAgent = SUPER;
  w.lead = lead({ agent: FREE, isReferral: true, commission: 60 });
  assert.deepEqual(belongs(await submitForm(w.users[FREE], { leadId: LEAD })), [null, null]);
});

test('a referral draft submitted after the switch is a new lead', async (t) => {
  const w = world(t);
  madeSuper(t, w);
  w.lead = lead({ agent: FREE, superAgent: SUPER, isReferral: true, status: 'draft', cardProduct: undefined });
  const l = await submitForm(w.users[FREE], { leadId: LEAD });
  assert.deepEqual(belongs(l), [null, null]);
  assert.equal(l.commission, 100);
});
