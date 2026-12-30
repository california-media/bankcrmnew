const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const EmployeeStatus = require('../models/EmployeeStatus');
const CustomerLink = require('../models/CustomerLink');
const waba = require('../services/waba.service');
const notify = require('../utils/notify');
const ctrl = require('../controllers/customerLink.controller');

// Customer links: for a product that is on the referral form, the agent sends the customer a prefilled
// form instead of submitting the lead. No lead exists until the customer submits. No DB is touched.

const id = (c) => c.repeat(24);
const AGENT_ID = id('a');
const AGENCY = id('b');
const OWN_AGENCY = id('c');
const CARD = id('d');
const BANK = id('e');
const DAY = 24 * 60 * 60 * 1000;

const same = (a, b) => String(a) === String(b);
const matches = (row, filter) => Object.entries(filter).every(([k, want]) => {
  if (want && typeof want === 'object' && '$gt' in want) return row[k] > want.$gt;
  return want === null ? row[k] == null : same(row[k], want);
});
const query = (result) => {
  const q = { then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
  for (const m of ['select', 'populate', 'sort', 'lean']) q[m] = () => q;
  return q;
};
// A product comes back with ids for its bank and agency unless they are populated.
const productQuery = (p) => {
  let populated = false;
  const plain = () => p && (populated ? p : { ...p, bank: p.bank._id, agency: p.agency?._id });
  const q = { populate: () => { populated = true; return q; }, select: () => q, lean: () => q, then: (ok, ko) => Promise.resolve(plain()).then(ok, ko) };
  return q;
};
const res = () => ({ code: 200, headers: {}, set(k, v) { this.headers[k] = v; return this; }, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

// Everything the controller reads, held in memory. `card` / `loan` / `agent` can be changed by a test.
function world(t, over = {}) {
  const w = {
    links: [], leads: [], messages: [], notices: [],
    agent: { _id: AGENT_ID, name: 'Omar', role: 'agent', isActive: true, agency: OWN_AGENCY, leadCount: 4 },
    card: {
      _id: CARD, name: 'TouchPoints', cardType: 'cashback', cardImage: 'tp.png', isActive: true, referralVisible: true, sendConsent: true,
      bank: { _id: BANK, name: 'ADCB', isActive: true }, agency: { _id: AGENCY, role: 'agency', isActive: true },
      redirectActive: true, redirectUrl: 'https://bank.example/apply?ref={LEAD_NUMBER}',
      commissionBrackets: [{ minimumSalary: 8000, feeType: 'free', receivable: 900, payable: 400, agencyOverride: 50 }, { minimumSalary: 15000, feeType: 'free', receivable: 1200, payable: 700 }],
    },
    loan: null,
    ...over,
  };
  t.mock.method(User, 'findOne', (f) => query(matches(w.agent, f) ? w.agent : null));
  t.mock.method(User, 'findById', () => query(w.agent));
  t.mock.method(User, 'findByIdAndUpdate', async () => { w.agent.leadCount += 1; return w.agent; });
  t.mock.method(CardProduct, 'findById', (i) => productQuery(w.card && same(i, w.card._id) ? w.card : null));
  t.mock.method(LoanProduct, 'findById', (i) => productQuery(w.loan && same(i, w.loan._id) ? w.loan : null));
  t.mock.method(EmployeeStatus, 'findOne', (f) => query({ _id: id('9'), label: f.label }));
  t.mock.method(Lead, 'create', async (d) => {
    if (w.leadFails) throw new Error('database is down');
    const lead = { _id: id('7'), ...d };
    w.leads.push(lead);
    return lead;
  });
  t.mock.method(CustomerLink, 'create', async (d) => {
    const link = { ...new CustomerLink(d).toObject(), createdAt: new Date() };
    w.links.push(link);
    return link;
  });
  t.mock.method(CustomerLink, 'findOne', (f) => query(w.links.find((l) => matches(l, f)) || null));
  t.mock.method(CustomerLink, 'find', (f) => query(w.links.filter((l) => matches(l, f))));
  const update = (f, u) => {
    const link = w.links.find((l) => matches(l, f));
    if (!link) return null;
    Object.assign(link, u.$set || {});
    for (const k of Object.keys(u.$unset || {})) delete link[k];
    return link;
  };
  t.mock.method(CustomerLink, 'findOneAndUpdate', (f, u) => query(update(f, u)));
  t.mock.method(CustomerLink, 'updateOne', async (f, u) => update(f, u));
  t.mock.method(waba, 'sendConsentMessage', async (m) => { w.messages.push(m); return {}; });
  t.mock.method(notify, 'getAdminIds', async () => [id('1')]);
  t.mock.method(notify, 'createAndEmit', async (to, data) => { w.notices.push({ to: to.map(String), ...data }); });
  return w;
}

const FORM = {
  productType: 'credit_card', cardProduct: CARD, customerName: ' Sara Khan ', phone: '0501234567', email: 'sara@example.com',
  customerSalary: 16000, nationality: 'India', city: 'Dubai', companyName: 'Acme', jobTitle: 'Manager', yearsOfExperience: 3,
  notes: 'Call after 6pm',
};
const make = async (w, body = {}) => {
  const r = res();
  await ctrl.create({ user: w.agent, body: { ...FORM, ...body } }, r);
  return r;
};
const open = async (token) => { const r = res(); await ctrl.open({ params: { token } }, r); return r; };
const EDITED = { customerName: 'Sara A. Khan', phone: '971501234567', email: 'sara@example.com', salary: 16000, city: 'Sharjah' };
const send = async (token, body = {}) => { const r = res(); await ctrl.submit({ params: { token }, body: { ...EDITED, ...body } }, r); return r; };

test('making a link saves no lead, sends no message and uses no lead number', async (t) => {
  const w = world(t);
  const r = await make(w);
  assert.equal(r.code, 201, r.body?.message);
  assert.equal(w.links.length, 1);
  assert.equal(w.leads.length, 0);
  assert.equal(w.messages.length, 0);
  assert.equal(w.notices.length, 0);
  assert.equal(w.agent.leadCount, 4);
});

test('the link works for 7 days and its code is short, random and holds no customer data', async (t) => {
  const w = world(t);
  const a = (await make(w)).body;
  const b = (await make(w)).body;
  assert.notEqual(a.token, b.token);
  // Short enough to send, and no 0/O or 1/l/I to mix up when typed by hand.
  assert.match(a.token, /^[A-HJ-NP-Za-kmnp-z2-9]{10}$/);
  const left = new Date(a.expiresAt) - Date.now();
  assert.ok(left > 7 * DAY - 60000 && left <= 7 * DAY, `${left}`);
  assert.equal(a.customerName, 'Sara Khan');
  assert.equal(a.phone, '971501234567');
  assert.equal(a.productName, 'TouchPoints');
  assert.equal(a.bankName, 'ADCB');
});

test('a product that is not on the referral form gets no link', async (t) => {
  const w = world(t);
  w.card.referralVisible = false;
  const r = await make(w);
  assert.equal(r.code, 400);
  assert.equal(w.links.length, 0);
});

test('an account product gets no link', async (t) => {
  const w = world(t);
  const r = await make(w, { productType: 'account', accountProduct: CARD });
  assert.equal(r.code, 400);
  assert.equal(w.links.length, 0);
});

test('bad details are refused like a direct lead: phone, card minimum salary, inactive product', async (t) => {
  const w = world(t);
  assert.equal((await make(w, { phone: '123' })).code, 400);
  assert.match((await make(w, { customerSalary: 5000 })).body.message, /minimum of AED 8,000/);
  w.card.isActive = false;
  assert.equal((await make(w)).code, 400);
  assert.equal(w.links.length, 0);
});

test('opening the link gives the details and the product, without commission money or the agent note', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  const r = await open(token);
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(r.body.details, {
    customerName: 'Sara Khan', phone: '971501234567', email: 'sara@example.com', salary: 16000, nationality: 'India',
    city: 'Dubai', companyName: 'Acme', jobTitle: 'Manager', yearsOfExperience: 3,
  });
  assert.equal(r.body.product.name, 'TouchPoints');
  assert.equal(r.body.product.bank.name, 'ADCB');
  assert.equal(r.headers['Cache-Control'], 'no-store');
  const text = JSON.stringify(r.body);
  for (const secret of ['receivable', 'payable', 'agencyOverride', '6pm', 'redirectUrl']) assert.ok(!text.includes(secret), secret);
});

test('the customer submits: one real lead for that agent and product, then the bank page', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  const r = await send(token);
  assert.equal(r.code, 201, r.body?.message);
  assert.equal(w.leads.length, 1);
  const [lead] = w.leads;
  assert.equal(lead.status, 'submitted');
  assert.equal(lead.isReferral, true);
  assert.equal(String(lead.agent), AGENT_ID);
  assert.equal(String(lead.agency), AGENCY);
  assert.equal(String(lead.bank), BANK);
  assert.equal(String(lead.cardProduct), CARD);
  assert.equal(lead.commission, 700);
  assert.equal(lead.notes, 'Call after 6pm');
  assert.equal(lead.leadNumber, 'LD-AAAAAA-0005');
  assert.equal(r.body.redirectUrl, 'https://bank.example/apply?ref=LD-AAAAAA-0005');
});

test('the customer can correct details but not the product', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  await send(token, { cardProduct: id('8'), productType: 'loan', loanProduct: id('8'), notes: 'x', agent: id('8') });
  const [lead] = w.leads;
  assert.equal(lead.customerName, 'Sara A. Khan');
  assert.equal(lead.city, 'Sharjah');
  assert.equal(lead.productType, 'credit_card');
  assert.equal(String(lead.cardProduct), CARD);
  assert.equal(lead.loanProduct, undefined);
  assert.equal(String(lead.agent), AGENT_ID);
  assert.equal(lead.notes, 'Call after 6pm');
});

test('a link makes one lead only, and a second visit is told so and can still reach the bank', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  const [a, b] = await Promise.all([send(token), send(token)]);
  assert.deepEqual([a.code, b.code].sort(), [201, 410]);
  assert.equal(w.leads.length, 1);
  const again = await open(token);
  assert.equal(again.code, 410);
  assert.equal(again.body.reason, 'used');
  assert.equal(again.body.redirectUrl, 'https://bank.example/apply?ref=LD-AAAAAA-0005');
  assert.equal(again.body.details, undefined);
});

test('after 7 days the link neither opens nor submits', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  w.links[0].expiresAt = new Date(Date.now() - 1000);
  for (const r of [await open(token), await send(token)]) {
    assert.equal(r.code, 410);
    assert.equal(r.body.reason, 'expired');
    assert.equal(r.body.details, undefined);
  }
  assert.equal(w.leads.length, 0);
});

test('an unknown link, and a link of an agent who is switched off, are not valid', async (t) => {
  const w = world(t);
  assert.equal((await open('nope')).code, 404);
  const { token } = (await make(w)).body;
  w.agent.isActive = false;
  assert.equal((await open(token)).code, 404);
  assert.equal((await send(token)).code, 404);
  assert.equal(w.leads.length, 0);
});

test('a product switched off after the link was sent cannot be applied for', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  w.card.isActive = false;
  assert.equal((await open(token)).body.reason, 'product');
  assert.equal((await send(token)).body.reason, 'product');
  assert.equal(w.leads.length, 0);
});

test('a refused or failed submit leaves the link usable', async (t) => {
  const w = world(t);
  const { token } = (await make(w)).body;
  assert.equal((await send(token, { phone: '12' })).code, 400);
  assert.equal((await send(token, { email: '' })).code, 400);
  assert.match((await send(token, { salary: 6000 })).body.message, /minimum of AED 8,000/);
  w.leadFails = true;
  assert.equal((await send(token)).code, 500);
  w.leadFails = false;
  assert.equal((await send(token)).code, 201);
  assert.equal(w.leads.length, 1);
});

test('going to the bank page needs no WhatsApp consent; without a bank page it is sent', async (t) => {
  const w = world(t);
  await send((await make(w)).body.token);
  assert.equal(w.messages.length, 0);
  w.card.redirectActive = false;
  const r = await send((await make(w)).body.token);
  assert.equal(r.body.redirectUrl, null);
  assert.equal(w.messages.length, 1);
});

test('admins, the agency and the agent hear about it when the customer submits', async (t) => {
  const w = world(t);
  await send((await make(w)).body.token);
  const told = w.notices.flatMap((n) => n.to);
  assert.deepEqual(told.sort(), [id('1'), AGENT_ID, AGENCY].sort());
  assert.ok(w.notices.every((n) => same(n.lead, id('7'))));
  assert.ok(w.notices.every((n) => n.body.endsWith('— ADCB TouchPoints')));
});

test('the notice does not repeat a bank name the product name already starts with', async (t) => {
  const w = world(t);
  w.card.name = 'ADCB 365 Cashback';
  await send((await make(w)).body.token);
  assert.ok(w.notices.length && w.notices.every((n) => n.body.endsWith('— ADCB 365 Cashback')));
});

test('the waiting list has the agent\'s own unsent links only, and marks expired ones', async (t) => {
  const w = world(t);
  const first = (await make(w)).body;
  await make(w, { customerName: 'Late' });
  await make(w, { customerName: 'Other' });
  await send(first.token);
  w.links[1].expiresAt = new Date(Date.now() - 1000);
  w.links[2].agent = id('5');
  const r = res();
  await ctrl.listMine({ user: w.agent }, r);
  assert.deepEqual(r.body.map((l) => [l.customerName, l.expired]), [['Late', true]]);
});

test('a new link gets a new token and 7 more days, and the old one stops working', async (t) => {
  const w = world(t);
  const old = (await make(w)).body;
  w.links[0].expiresAt = new Date(Date.now() - 1000);
  const r = res();
  await ctrl.renew({ user: w.agent, params: { id: String(old._id) } }, r);
  assert.equal(r.code, 200, r.body?.message);
  assert.notEqual(r.body.token, old.token);
  assert.ok(new Date(r.body.expiresAt) - Date.now() > 7 * DAY - 60000);
  assert.equal((await open(old.token)).code, 404);
  assert.equal((await open(r.body.token)).code, 200);
});

test('an agent cannot renew another agent\'s link or a link already used', async (t) => {
  const w = world(t);
  const link = (await make(w)).body;
  const r = res();
  await ctrl.renew({ user: { ...w.agent, _id: id('5') }, params: { id: String(link._id) } }, r);
  assert.equal(r.code, 404);
  await send(link.token);
  const r2 = res();
  await ctrl.renew({ user: w.agent, params: { id: String(link._id) } }, r2);
  assert.equal(r2.code, 404);
});

test('a loan link keeps the amount and loan type the agent entered', async (t) => {
  const LOAN = id('6');
  const w = world(t, {
    loan: { _id: LOAN, name: 'Home Loan', loanCategory: 'mortgage', isActive: true, referralVisible: true, bank: { _id: BANK, name: 'ADCB', isActive: true }, agency: null, commissionBrackets: [{ minimumSalary: 5000, payable: 1, receivable: 2 }], redirectActive: false },
  });
  const loan = { productType: 'loan', cardProduct: undefined, loanProduct: LOAN };
  assert.equal((await make(w, loan)).code, 400); // no amount
  const { token } = (await make(w, { ...loan, loanAmount: 100000, loanType: 'mortgage_new' })).body;
  assert.equal((await open(token)).body.loanAmount, 100000);
  await send(token, { loanAmount: 1 });
  const [lead] = w.leads;
  assert.equal(lead.loanAmount, 100000);
  assert.equal(lead.loanType, 'mortgage_new');
  assert.equal(lead.commission, 1000);
  assert.equal(String(lead.agency), OWN_AGENCY); // the product has no agency: the agent's own, as in a direct lead
});
