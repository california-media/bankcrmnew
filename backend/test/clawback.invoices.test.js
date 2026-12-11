const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Invoice = require('../models/Invoice');
const invoiceCtrl = require('../controllers/invoice.controller');

// Invoices and clawbacks: a clawed-back lead can't be invoiced, and a clawback
// takes the lead off every invoice not paid yet (paid ones stay as they are).
// No DB is touched: model statics are stubbed per test (t.mock.method restores them).

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADMIN = 'eeeeeeeeeeeeeeeeeeeeeeee';
const L1 = '5aaaaaaaaaaaaaaaaaaaaaa1';
const L2 = '5aaaaaaaaaaaaaaaaaaaaaa2';
const INV1 = '6aaaaaaaaaaaaaaaaaaaaaa1';
const INV2 = '6aaaaaaaaaaaaaaaaaaaaaa2';
const ADMIN_USER = { _id: ADMIN, role: 'admin', adminScope: null, name: 'Admin' };
const NOT_INVOICED = { message: "A clawed-back lead can't be invoiced" };

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

// Chainable query stub: every builder method returns itself and the chain is awaitable.
const chainOf = (result) => {
  const q = { then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
  for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) q[m] = () => q;
  return q;
};

const leadRow = (id, extra = {}) => ({
  _id: id,
  agency: AGENCY,
  leadNumber: id === L1 ? 'LD-1' : 'LD-2',
  customerName: id === L1 ? 'Claire' : 'Omar',
  productType: 'credit_card',
  grossCommission: id === L1 ? 600 : 400,
  clawedBackAt: null,
  ...extra,
});

const line = (leadId, unitPrice, extra = {}) => ({
  lead: leadId,
  leadNumber: leadId === L1 ? 'LD-1' : 'LD-2',
  customerName: leadId === L1 ? 'Claire' : 'Omar',
  description: 'Credit Card',
  qty: 1,
  unitPrice,
  vatAmount: 0,
  amount: unitPrice,
  ...extra,
});

const invoiceDoc = (extra = {}) => Invoice.hydrate({
  _id: INV1,
  agency: AGENCY,
  invoiceNumber: 'INV-2026-0001',
  status: 'unpaid',
  createdBy: ADMIN,
  vatApplicable: false,
  vatRate: 5,
  ...extra,
});

// ── loadInvoiceLeads (create / update) ─────────────────────────────

test('create: a clawed-back lead → 400, nothing created', async (t) => {
  t.mock.method(User, 'findOne', async () => ({ _id: AGENCY, role: 'agency' }));
  t.mock.method(Lead, 'find', () => chainOf([leadRow(L1), leadRow(L2, { clawedBackAt: new Date() })]));
  const clash = t.mock.method(Invoice, 'findOne', async () => null);
  const created = t.mock.method(Invoice, 'create', async (d) => d);
  const res = fakeRes();
  await invoiceCtrl.create({ user: ADMIN_USER, body: { agency: AGENCY, leads: [L1, L2] } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, NOT_INVOICED);
  assert.equal(clash.mock.callCount(), 0);
  assert.equal(created.mock.callCount(), 0);
});

test('update: an unpaid invoice can\'t keep or add a clawed-back lead', async (t) => {
  const invoice = invoiceDoc({ leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
  t.mock.method(Invoice, 'findById', async () => invoice);
  t.mock.method(Lead, 'find', () => chainOf([leadRow(L1, { clawedBackAt: new Date() }), leadRow(L2)]));
  const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
  const res = fakeRes();
  await invoiceCtrl.update({ user: ADMIN_USER, params: { id: INV1 }, body: { leads: [L1, L2] } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, NOT_INVOICED);
  assert.equal(save.mock.callCount(), 0);
});

test('update: a paid invoice keeps the lead it was paid with, even clawed back since; adding one is refused', async (t) => {
  const invoice = invoiceDoc({ status: 'paid', lead: L1, lineItems: [line(L1, 600)], amount: 600 });
  t.mock.method(Invoice, 'findById', async () => invoice);
  t.mock.method(Invoice, 'findOne', async () => null);
  const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
  t.mock.method(Invoice.prototype, 'populate', async function populate() { return this; });

  t.mock.method(Lead, 'find', () => chainOf([leadRow(L1, { clawedBackAt: new Date() })]));
  const kept = fakeRes();
  await invoiceCtrl.update({ user: ADMIN_USER, params: { id: INV1 }, body: { leads: [L1], notes: 'fixed the address' } }, kept);
  assert.equal(kept.statusCode, 200, JSON.stringify(kept.body));
  assert.equal(save.mock.callCount(), 1);

  t.mock.method(Lead, 'find', () => chainOf([leadRow(L1, { clawedBackAt: new Date() }), leadRow(L2, { clawedBackAt: new Date() })]));
  const added = fakeRes();
  await invoiceCtrl.update({ user: ADMIN_USER, params: { id: INV1 }, body: { leads: [L1, L2] } }, added);
  assert.equal(added.statusCode, 400);
  assert.deepEqual(added.body, NOT_INVOICED);
});

// The clawback refunded the agency because the lead was on this paid invoice:
// an edit can't take it off (or the refund has no payment behind it).
test('update: a paid invoice can\'t drop a clawed-back lead it was paid with (400, nothing saved)', async (t) => {
  for (const leads of [[L2], [], undefined]) {
    const invoice = invoiceDoc({ status: 'paid', leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
    t.mock.method(Invoice, 'findById', async () => invoice);
    let existsFilter;
    t.mock.method(Lead, 'exists', async (f) => { existsFilter = f; return { _id: L1 }; });
    const find = t.mock.method(Lead, 'find', () => chainOf([leadRow(L2)]));
    const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
    const res = fakeRes();
    await invoiceCtrl.update({ user: ADMIN_USER, params: { id: INV1 }, body: { leads } }, res);
    assert.equal(res.statusCode, 400, JSON.stringify(leads));
    assert.deepEqual(res.body, { message: 'A clawed-back lead can\'t be removed from a paid invoice' });
    assert.deepEqual(existsFilter._id.$in.map(String), leads?.length ? [L1] : [L1, L2]);
    assert.deepEqual(existsFilter.clawedBackAt, { $ne: null });
    assert.equal(find.mock.callCount(), 0);
    assert.equal(save.mock.callCount(), 0);
    assert.deepEqual(invoice.leads.map(String), [L1, L2]);
  }
});

test('update: a paid invoice can still drop a lead not clawed back; an unpaid one is not checked', async (t) => {
  for (const status of ['paid', 'unpaid']) {
    const invoice = invoiceDoc({ status, leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
    t.mock.method(Invoice, 'findById', async () => invoice);
    // paid: L1 (kept) was clawed back, L2 (dropped) was not; unpaid: L1 (dropped) was clawed back.
    const exists = t.mock.method(Lead, 'exists', async () => null);
    t.mock.method(Lead, 'find', () => chainOf(status === 'paid' ? [leadRow(L1, { clawedBackAt: new Date() })] : [leadRow(L2)]));
    t.mock.method(Invoice, 'findOne', async () => null);
    const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
    t.mock.method(Invoice.prototype, 'populate', async function populate() { return this; });
    const res = fakeRes();
    await invoiceCtrl.update({ user: ADMIN_USER, params: { id: INV1 }, body: { leads: [status === 'paid' ? L1 : L2] } }, res);
    assert.equal(res.statusCode, 200, `${status}: ${JSON.stringify(res.body)}`);
    assert.equal(save.mock.callCount(), 1, status);
    assert.equal(String(invoice.lead), status === 'paid' ? L1 : L2);
    if (status === 'paid') assert.deepEqual(exists.mock.calls[0].arguments[0]._id.$in.map(String), [L2]);
    else assert.equal(exists.mock.callCount(), 0, 'unpaid: no clawed-back check');
  }
});

// ── removeClawedBackLead (called by the clawback) ──────────────────

const clawed = { _id: L1, leadNumber: 'LD-1', customerName: 'Claire' };

function stubRemoval(t, invoices) {
  const seen = { find: null, saves: [] };
  t.mock.method(Invoice, 'find', async (f) => { seen.find = f; return invoices; });
  t.mock.method(Lead, 'find', () => chainOf([leadRow(L1), leadRow(L2)]));
  t.mock.method(Invoice.prototype, 'save', async function save() {
    seen.saves.push({ id: String(this._id), where: this.$where, status: this.status });
    return this;
  });
  return seen;
}

test('removeClawedBackLead: only invoices not paid yet that hold the lead are read', async (t) => {
  const seen = stubRemoval(t, []);
  const out = await invoiceCtrl.removeClawedBackLead(clawed);
  assert.deepEqual(out, []);
  assert.equal(seen.find.status, 'unpaid');
  assert.deepEqual(seen.find.$or.map((c) => [Object.keys(c)[0], String(Object.values(c)[0])]), [['lead', L1], ['leads', L1]]);
});

test('removeClawedBackLead: the lead\'s line goes, lines and total rebuilt like update (VAT on), the other lead stays', async (t) => {
  const invoice = invoiceDoc({
    leads: [L1, L2],
    vatApplicable: true,
    vatRate: 5,
    lineItems: [line(L1, 600, { vatAmount: 30, amount: 630 }), line(L2, 400, { vatAmount: 20, amount: 420 }), { description: 'Admin fee', qty: 2, unitPrice: 50, vatAmount: 5, amount: 105 }],
    amount: 1155,
  });
  const seen = stubRemoval(t, [invoice]);
  const out = await invoiceCtrl.removeClawedBackLead(clawed);
  assert.deepEqual(out, [{ invoiceNumber: 'INV-2026-0001', cancelled: false }]);
  assert.deepEqual(seen.saves, [{ id: INV1, where: { status: 'unpaid' }, status: 'unpaid' }]);
  assert.equal(String(invoice.lead), L2);
  assert.ok(!invoice.leads || invoice.leads.length === 0);
  const lines = invoice.lineItems.map((li) => [li.leadNumber, li.lead && String(li.lead), li.unitPrice, li.vatAmount, li.amount]);
  assert.deepEqual(lines, [['LD-2', L2, 400, 20, 420], [undefined, undefined, 50, 5, 105]]);
  assert.equal(invoice.amount, 525);
});

test('removeClawedBackLead: the invoice\'s only lead → cancelled with a note, its lines kept as they were', async (t) => {
  const invoice = invoiceDoc({ lead: L1, lineItems: [line(L1, 600)], amount: 600, notes: 'Pay by transfer' });
  const seen = stubRemoval(t, [invoice]);
  const out = await invoiceCtrl.removeClawedBackLead(clawed);
  assert.deepEqual(out, [{ invoiceNumber: 'INV-2026-0001', cancelled: true }]);
  assert.deepEqual(seen.saves, [{ id: INV1, where: { status: 'unpaid' }, status: 'cancelled' }]);
  assert.equal(invoice.notes, 'Pay by transfer\nCancelled: LD-1 (Claire) was clawed back.');
  assert.equal(invoice.amount, 600);
  assert.equal(invoice.lineItems.length, 1);
  assert.equal(String(invoice.lead), L1);
});

test('removeClawedBackLead: old lines without leadNumber are matched like the invoice view (by position)', async (t) => {
  const old = (id, price) => ({ customerName: id === L1 ? 'Claire' : 'Omar', description: 'Commission', qty: 1, unitPrice: price, vatAmount: 0, amount: price });
  const invoice = invoiceDoc({ leads: [L1, L2], lineItems: [old(L1, 600), old(L2, 400)], amount: 1000 });
  stubRemoval(t, [invoice]);
  await invoiceCtrl.removeClawedBackLead(clawed);
  assert.equal(invoice.lineItems.length, 1);
  assert.equal(invoice.lineItems[0].customerName, 'Omar');
  assert.equal(invoice.lineItems[0].leadNumber, 'LD-2');
  assert.equal(invoice.amount, 400);
  assert.equal(String(invoice.lead), L2);
});

test('removeClawedBackLead: no line can be tied to the lead → left as it is and logged for admin', async (t) => {
  const invoice = invoiceDoc({ lead: L1, lineItems: [{ customerName: 'Someone else', description: 'Manual', qty: 1, unitPrice: 100, amount: 100 }, { customerName: 'Another', description: 'Manual 2', qty: 1, unitPrice: 50, amount: 50 }], amount: 150 });
  const seen = stubRemoval(t, [invoice]);
  const logged = [];
  t.mock.method(console, 'error', (...args) => { logged.push(args.map(String).join(' ')); });
  const out = await invoiceCtrl.removeClawedBackLead(clawed);
  assert.deepEqual(out, []);
  assert.equal(seen.saves.length, 0);
  assert.equal(invoice.status, 'unpaid');
  assert.ok(logged.some((l) => l.includes('INV-2026-0001') && l.includes(L1)), logged.join('\n'));
});

test('removeClawedBackLead: an invoice paid meanwhile (save misses) is logged; the next invoice is still done', async (t) => {
  const first = invoiceDoc({ lead: L1, lineItems: [line(L1, 600)], amount: 600 });
  const second = invoiceDoc({ _id: INV2, invoiceNumber: 'INV-2026-0002', leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
  const seen = stubRemoval(t, [first, second]);
  t.mock.method(Invoice.prototype, 'save', async function save() {
    if (String(this._id) === INV1) throw new mongoose.Error.DocumentNotFoundError('{"status":"unpaid"}');
    seen.saves.push({ id: String(this._id), where: this.$where });
    return this;
  });
  const logged = [];
  t.mock.method(console, 'error', (...args) => { logged.push(args.map(String).join(' ')); });
  const out = await invoiceCtrl.removeClawedBackLead(clawed);
  assert.deepEqual(out, [{ invoiceNumber: 'INV-2026-0002', cancelled: false }]);
  assert.deepEqual(seen.saves, [{ id: INV2, where: { status: 'unpaid' } }]);
  assert.ok(logged.some((l) => l.includes('INV-2026-0001')), logged.join('\n'));
});

// ── updateStatus: un-cancelling ─────────────────────────────────────

test('updateStatus: a cancelled invoice with a clawed-back lead can\'t go back to unpaid or paid', async (t) => {
  for (const status of ['unpaid', 'paid']) {
    const invoice = invoiceDoc({ status: 'cancelled', leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
    t.mock.method(Invoice, 'findById', async () => invoice);
    let existsFilter;
    t.mock.method(Lead, 'exists', async (f) => { existsFilter = f; return { _id: L1 }; });
    const clash = t.mock.method(Invoice, 'findOne', async () => null);
    const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
    const res = fakeRes();
    await invoiceCtrl.updateStatus({ user: ADMIN_USER, params: { id: INV1 }, body: { status } }, res);
    assert.equal(res.statusCode, 400, status);
    assert.match(res.body.message, /clawed back/);
    assert.deepEqual(existsFilter._id.$in.map(String), [L1, L2]);
    assert.deepEqual(existsFilter.clawedBackAt, { $ne: null });
    assert.equal(save.mock.callCount(), 0);
    assert.equal(clash.mock.callCount(), 0);
    assert.equal(invoice.status, 'cancelled');
  }
});

test('updateStatus: a cancelled invoice with no clawed-back lead can still be restored', async (t) => {
  const invoice = invoiceDoc({ status: 'cancelled', lead: L2, lineItems: [line(L2, 400)], amount: 400 });
  t.mock.method(Invoice, 'findById', async () => invoice);
  t.mock.method(Lead, 'exists', async () => null);
  t.mock.method(Invoice, 'findOne', async () => null);
  const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
  t.mock.method(Invoice.prototype, 'populate', async function populate() { return this; });
  const res = fakeRes();
  await invoiceCtrl.updateStatus({ user: ADMIN_USER, params: { id: INV1 }, body: { status: 'unpaid' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(invoice.status, 'unpaid');
  assert.equal(save.mock.callCount(), 1);
});

// ── updateStatus: paid → unpaid ─────────────────────────────────────
// A paid invoice keeps a lead clawed back since (its credit note records the
// refund); marking it unpaid again would bill the clawed-back lead again.

test('updateStatus: a paid invoice holding a clawed-back lead can\'t go back to unpaid', async (t) => {
  const invoice = invoiceDoc({ status: 'paid', paidAt: new Date(), leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
  t.mock.method(Invoice, 'findById', async () => invoice);
  let existsFilter;
  t.mock.method(Lead, 'exists', async (f) => { existsFilter = f; return { _id: L1 }; });
  const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
  const res = fakeRes();
  await invoiceCtrl.updateStatus({ user: ADMIN_USER, params: { id: INV1 }, body: { status: 'unpaid' } }, res);
  assert.equal(res.statusCode, 400);
  assert.match(res.body.message, /clawed back/);
  assert.deepEqual(existsFilter._id.$in.map(String), [L1, L2]);
  assert.deepEqual(existsFilter.clawedBackAt, { $ne: null });
  assert.equal(save.mock.callCount(), 0);
  assert.equal(invoice.status, 'paid');
});

test('updateStatus: a paid invoice with no clawed-back lead can go back to unpaid', async (t) => {
  const invoice = invoiceDoc({ status: 'paid', paidAt: new Date(), lead: L2, lineItems: [line(L2, 400)], amount: 400 });
  t.mock.method(Invoice, 'findById', async () => invoice);
  t.mock.method(Lead, 'exists', async () => null);
  const clash = t.mock.method(Invoice, 'findOne', async () => null);
  const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
  t.mock.method(Invoice.prototype, 'populate', async function populate() { return this; });
  const res = fakeRes();
  await invoiceCtrl.updateStatus({ user: ADMIN_USER, params: { id: INV1 }, body: { status: 'unpaid' } }, res);
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(invoice.status, 'unpaid');
  assert.equal(save.mock.callCount(), 1);
  assert.equal(clash.mock.callCount(), 0, 'no pool clash check: the invoice was never cancelled');
});

// ── A paid invoice holding a clawed-back lead stays paid ────────────
// The clawback refunded the agency because this invoice was paid: cancelling
// or deleting it would leave the refund without the payment behind it.

test('updateStatus: a paid invoice holding a clawed-back lead can\'t be cancelled (400, nothing saved)', async (t) => {
  const invoice = invoiceDoc({ status: 'paid', paidAt: new Date(), leads: [L1, L2], lineItems: [line(L1, 600), line(L2, 400)], amount: 1000 });
  t.mock.method(Invoice, 'findById', async () => invoice);
  let existsFilter;
  t.mock.method(Lead, 'exists', async (f) => { existsFilter = f; return { _id: L1 }; });
  const save = t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
  const res = fakeRes();
  await invoiceCtrl.updateStatus({ user: ADMIN_USER, params: { id: INV1 }, body: { status: 'cancelled' } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'A lead on this paid invoice was clawed back and refunded to the agency, so it can\'t be cancelled' });
  assert.deepEqual(existsFilter._id.$in.map(String), [L1, L2]);
  assert.deepEqual(existsFilter.clawedBackAt, { $ne: null });
  assert.equal(save.mock.callCount(), 0);
  assert.equal(invoice.status, 'paid');
});

test('updateStatus: cancelling is still allowed for a paid invoice with no clawed-back lead, and for an unpaid one', async (t) => {
  for (const [status, clawed] of [['paid', null], ['unpaid', { _id: L1 }]]) {
    const invoice = invoiceDoc({ status, lead: L1, lineItems: [line(L1, 600)], amount: 600 });
    t.mock.method(Invoice, 'findById', async () => invoice);
    const exists = t.mock.method(Lead, 'exists', async () => clawed);
    t.mock.method(Invoice.prototype, 'save', async function save() { return this; });
    t.mock.method(Invoice.prototype, 'populate', async function populate() { return this; });
    const res = fakeRes();
    await invoiceCtrl.updateStatus({ user: ADMIN_USER, params: { id: INV1 }, body: { status: 'cancelled' } }, res);
    assert.equal(res.statusCode, 200, `${status}: ${JSON.stringify(res.body)}`);
    assert.equal(invoice.status, 'cancelled');
    assert.equal(exists.mock.callCount(), status === 'paid' ? 1 : 0, status);
  }
});

test('remove: a paid invoice holding a clawed-back lead can\'t be deleted (400, nothing deleted)', async (t) => {
  t.mock.method(Invoice, 'findById', async () => invoiceDoc({ status: 'paid', paidAt: new Date(), lead: L1, lineItems: [line(L1, 600)], amount: 600 }));
  let existsFilter;
  t.mock.method(Lead, 'exists', async (f) => { existsFilter = f; return { _id: L1 }; });
  const del = t.mock.method(Invoice, 'findOneAndDelete', async () => ({ _id: INV1 }));
  const res = fakeRes();
  await invoiceCtrl.remove({ user: ADMIN_USER, params: { id: INV1 } }, res);
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'A lead on this paid invoice was clawed back and refunded to the agency, so it can\'t be deleted' });
  assert.deepEqual(existsFilter._id.$in.map(String), [L1]);
  assert.equal(del.mock.callCount(), 0);
});

test('remove: other invoices are deleted, only in the status they were checked in; missing → 404; changed meanwhile → 409', async (t) => {
  for (const [status, clawed] of [['paid', null], ['unpaid', { _id: L1 }], ['cancelled', { _id: L1 }]]) {
    t.mock.method(Invoice, 'findById', async () => invoiceDoc({ status, lead: L1, lineItems: [line(L1, 600)], amount: 600 }));
    t.mock.method(Lead, 'exists', async () => clawed);
    let delFilter;
    t.mock.method(Invoice, 'findOneAndDelete', async (f) => { delFilter = f; return { _id: INV1 }; });
    const res = fakeRes();
    await invoiceCtrl.remove({ user: ADMIN_USER, params: { id: INV1 } }, res);
    assert.equal(res.statusCode, 200, status);
    assert.deepEqual(res.body, { message: 'Invoice deleted' });
    assert.deepEqual([String(delFilter._id), delFilter.status], [INV1, status]);
  }

  t.mock.method(Invoice, 'findById', async () => null);
  const missing = fakeRes();
  await invoiceCtrl.remove({ user: ADMIN_USER, params: { id: INV1 } }, missing);
  assert.equal(missing.statusCode, 404);

  t.mock.method(Invoice, 'findById', async () => invoiceDoc({ status: 'unpaid', lead: L1 }));
  t.mock.method(Invoice, 'findOneAndDelete', async () => null); // marked paid meanwhile
  const changed = fakeRes();
  await invoiceCtrl.remove({ user: ADMIN_USER, params: { id: INV1 } }, changed);
  assert.equal(changed.statusCode, 409);
});
