const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const Notification = require('../models/Notification');
const Invoice = require('../models/Invoice');
const SmallAgencySlab = require('../models/SmallAgencySlab');
const SlabBonusPayout = require('../models/SlabBonusPayout');
const SmallAgencyChange = require('../models/SmallAgencyChange');
const { requireRatesAdmin, requireSuperAdmin } = require('../middleware/auth.middleware');
const ctrl = require('../controllers/slabBonus.controller');
const router = require('../routes/smallAgency.routes');

// The slabs and the monthly bonus over the API. Today is 29 December 2026. No DB
// is touched: the collections are lists here. Real transactions are checked by hand.

const id = (c) => c.repeat(24);
const [SMALL, SMALL_2, BOSS, L1, L2, L3] = ['1', '2', '9', 'a', 'b', 'c'].map(id);
const SUPER = { _id: BOSS, role: 'admin', adminScope: null, name: 'Boss' };
const NOW = new Date('2026-12-29T10:00:00Z');
const plain = (x) => JSON.parse(JSON.stringify(x));
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(typeof doc === 'function' ? doc() : doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean', 'limit', 'session']) c[m] = () => c; return c; };

function world(t) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  const w = { sets: [], records: [], leads: [], changes: [], notes: [], users: {
    [SMALL]: { _id: SMALL, role: 'agent', isSmallAgency: true, isActive: true, name: 'Ali', companyName: 'ABC LLC', email: 'a@t.ae', clawbackDue: 0 },
    [SMALL_2]: { _id: SMALL_2, role: 'agent', isSmallAgency: true, isActive: true, name: 'Sara', companyName: 'XYZ LLC', email: 'x@t.ae', clawbackDue: 0 },
  } };
  const isFor = (s, f) => (f.agency === undefined || (f.agency?.$in || [f.agency]).map(String).includes(String(s.agency))) && (!f.productType || s.productType === f.productType);
  t.mock.method(SmallAgencySlab, 'find', (f) => chain(() => w.sets.filter((s) => isFor(s, f)).map((s) => s.toObject())));
  t.mock.method(SmallAgencySlab, 'findOne', async (f) => w.sets.find((s) => isFor(s, f) && s.fromMonth === f.fromMonth) || null);
  t.mock.method(SmallAgencySlab.prototype, 'save', async function save() { await this.validate(); if (!w.sets.includes(this)) w.sets.push(this); this.isNew = false; return this; });
  t.mock.method(SmallAgencyChange, 'create', async (docs) => { for (const d of docs) await new SmallAgencyChange(d).validate(); w.changes.push(...docs); });
  t.mock.method(SlabBonusPayout, 'init', async () => {});
  t.mock.method(SlabBonusPayout, 'find', (f) => chain(() => w.records.filter((r) => !f.agency || String(f.agency) === String(r.agency))));
  t.mock.method(SlabBonusPayout, 'create', async ([d]) => {
    if (w.recordError) throw w.recordError;
    await new SlabBonusPayout(d).validate();
    w.records.push({ ...d, paidBy: SUPER });
  });
  t.mock.method(Lead, 'find', (f) => chain(() => w.leads.filter((l) => !f.smallAgency?.$eq || String(l.smallAgency) === String(f.smallAgency.$eq))));
  t.mock.method(Lead, 'updateOne', async (f, u) => {
    const lead = w.leads.find((l) => l._id === String(f._id));
    w.guards = [...(w.guards || []), f];
    if (w.miss || lead.slabBonus) return { matchedCount: 0 };
    lead.slabBonus = u.$set.slabBonus;
    return { matchedCount: 1 };
  });
  t.mock.method(Invoice, 'find', (f) => chain(() => (w.invoices || []).filter((i) => i.status === f.status && String(i.agency) === String(f.agency))));
  t.mock.method(User, 'find', (f) => chain(() => Object.values(w.users).filter((u) => (f._id ? f._id.$in.map(String).includes(u._id) : f.isSmallAgency && u.isActive))));
  t.mock.method(User, 'findOne', (f) => chain(() => w.users[String(f._id)] || null));
  t.mock.method(User, 'findById', (i) => chain(() => w.users[String(i)] || null));
  t.mock.method(User, 'updateOne', async (f, u) => { w.users[String(f._id)].clawbackDue += u.$inc.clawbackDue; return { matchedCount: 1 }; });
  t.mock.method(Notification, 'insertMany', async (docs) => { w.notes.push(...docs); return docs; });
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  return w;
}
const run = async (handler, { user = SUPER, params = { id: SMALL }, body = {} } = {}) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = plain(b); return this; } };
  await handler({ params, query: {}, body, user }, res);
  return res;
};
const CARDS = [{ from: 1, extra: 0 }, { from: 2, extra: 50 }];
const setCommon = (over) => run(ctrl.setCommonSlabs, { body: { productType: 'credit_card', fromMonth: '2026-11', countFrom: 'first', slabs: CARDS, ...over } });
const setOwn = (over) => run(ctrl.setAgencySlabs, { body: { productType: 'credit_card', fromMonth: '2026-12', countFrom: 'first', slabs: [{ from: 1, extra: 9 }], ...over } });
const approved = (_id, day, over = {}) => ({ _id, smallAgency: SMALL, productType: 'credit_card', status: 'approved', agencyPaymentStatus: 'received', statusHistory: [{ status: 'approved', changedAt: new Date(`${day}T08:00:00Z`) }], ...over });
const pay = (over) => run(ctrl.payBonus, { body: { agency: SMALL, month: '2026-11', productType: 'credit_card', total: 100, ...over } });

// ---- slabs ----

test('nothing set yet: every product type is there, without slabs', async (t) => {
  world(t);
  const none = { now: null, sets: [] };
  assert.deepEqual((await run(ctrl.commonSlabs)).body, { currentMonth: '2026-12', types: { credit_card: none, loan: none, account: none } });
  assert.deepEqual((await run(ctrl.agencySlabs)).body.types.loan, { ...none, common: null });
});

test('the common slabs count for every agency; an own set replaces them; useCommon gives them back', async (t) => {
  world(t);
  const common = (await setCommon()).body;
  assert.deepEqual(common.now, { fromMonth: '2026-11', countFrom: 'first', slabs: CARDS });
  assert.deepEqual(common.sets.map((s) => s.fromMonth), ['2026-11']);
  assert.equal((await run(ctrl.agencySlabs)).body.types.credit_card.now.source, 'common');

  const own = (await setOwn()).body;
  assert.deepEqual([own.now.source, own.now.slabs, own.common.slabs, own.sets[0].useCommon], ['own', [{ from: 1, extra: 9 }], CARDS, false]);
  assert.equal((await run(ctrl.agencySlabs, { params: { id: SMALL_2 } })).body.types.credit_card.now.source, 'common');

  const back = (await setOwn({ useCommon: true, slabs: undefined, countFrom: undefined })).body;
  assert.deepEqual([back.now.source, back.now.slabs, back.sets.length, back.sets[0].useCommon], ['common', CARDS, 1, true]);
});

test('a set for a later month does not count yet', async (t) => {
  world(t);
  await setCommon();
  const r = (await setCommon({ fromMonth: '2027-01', slabs: [{ from: 1, extra: 77 }] })).body;
  assert.deepEqual([r.now.fromMonth, r.sets.map((s) => s.fromMonth)], ['2026-11', ['2027-01', '2026-11']]);
});

test('wrong input is refused and nothing is saved', async (t) => {
  const w = world(t);
  for (const bad of [{ productType: 'gold' }, { fromMonth: '2026-13' }, { fromMonth: undefined }, { countFrom: 'x' }, { slabs: undefined }, { slabs: [{ from: 3, extra: 1 }] }]) {
    assert.equal((await setCommon(bad)).code, 400, JSON.stringify(bad));
  }
  assert.equal((await run(ctrl.setAgencySlabs, { params: { id: id('7') }, body: {} })).code, 404);
  assert.deepEqual([w.sets.length, w.changes.length], [0, 0]);
});

test('history: what the slabs were and are; saving the same again adds nothing', async (t) => {
  const w = world(t);
  await setCommon();
  await setCommon();
  await setCommon({ countFrom: 'slab' });
  await setOwn({ useCommon: true });
  assert.deepEqual(w.changes.map((c) => [c.kind, !!c.common, c.agency ? String(c.agency) : null, c.byName]), [
    ['slab', true, null, 'Boss'], ['slab', true, null, 'Boss'], ['slab', false, SMALL, 'Boss']]);
  const set = { fromMonth: '2026-11', useCommon: false, countFrom: 'first', slabs: CARDS };
  assert.deepEqual(plain(w.changes[0].changes), [{ field: 'slabs', from: null, to: set }]);
  assert.deepEqual(plain(w.changes[1].changes), [{ field: 'slabs', from: set, to: { ...set, countFrom: 'slab' } }]);
});

test('only the agencies whose slabs are really different are told', async (t) => {
  const w = world(t);
  const told = async (change) => { w.notes = []; await change(); return w.notes.map((n) => String(n.recipient)).sort(); };
  assert.deepEqual(await told(() => setCommon()), [SMALL, SMALL_2]);
  assert.match(w.notes[0].body, /cards .*November 2026/);
  assert.match(w.notes[0].body, /in Payouts \(in the app: Wallet\)/, 'the page names people see');
  assert.deepEqual(await told(() => setOwn()), [SMALL]);
  assert.deepEqual(await told(() => setCommon({ slabs: [{ from: 1, extra: 5 }] })), [SMALL_2], 'the other one has its own set');
  assert.deepEqual(await told(() => setCommon({ fromMonth: '2026-10' })), [], 'an older month, replaced since');
  assert.deepEqual(await told(() => setCommon({ fromMonth: '2027-02', slabs: CARDS })), [SMALL_2], 'a later month');
  assert.match(w.notes[0].body, /From that month you see them in Payouts/, 'the page shows them only then');
});

// ---- the bonus ----

test('the list: who, how many, what is reached and to pay', async (t) => {
  const w = world(t);
  await setCommon();
  w.leads = [approved(L1, '2026-11-03'), approved(L2, '2026-11-04', { agencyPaymentStatus: 'pending' }), approved(L3, '2026-12-05'),
    approved(id('d'), '2026-10-05'), // before the slabs started: not listed
    approved(id('e'), '2026-12-05', { smallAgency: SMALL_2 })];
  const { currentMonth, rows } = (await run(ctrl.listBonuses)).body;
  assert.equal(currentMonth, '2026-12');
  assert.deepEqual(rows.map((r) => [r.month, r.agency.companyName, r.status, r.count, r.total, r.waitingForBank]), [
    ['2026-12', 'ABC LLC', 'running', 1, 0, 0], ['2026-12', 'XYZ LLC', 'running', 1, 0, 0], ['2026-11', 'ABC LLC', 'pending', 2, 100, 1]]);
  assert.deepEqual(rows[0].next, { from: 2, extra: 50, missing: 1 });
  assert.deepEqual(rows[2].reached, { from: 2, extra: 50 });
  assert.equal(new Set(rows.map((r) => r.key)).size, 3);
  assert.equal(rows[2].paid, null);
});

test('a paid invoice is bank money too: such a lead is not waiting', async (t) => {
  const w = world(t);
  await setCommon();
  const [P1, P2] = [id('7'), id('8')];
  w.leads = [approved(L1, '2026-11-03', { agency: P1, agencyPaymentStatus: 'pending' }), approved(L2, '2026-11-04', { agency: P1, agencyPaymentStatus: 'pending' }), approved(L3, '2026-11-05', { agency: P2, agencyPaymentStatus: 'pending' })];
  w.invoices = [{ status: 'paid', agency: P1, leads: [L1, L3] }, { status: 'sent', agency: P1, leads: [L2] }];
  assert.equal((await run(ctrl.listBonuses)).body.rows[0].waitingForBank, 2, 'L3 is not a lead of the agency that paid');
});

test('paying: recorded, the extra is on every lead, the debt comes off, the agency is told', async (t) => {
  const w = world(t);
  await setCommon();
  w.leads = [approved(L1, '2026-11-03'), approved(L2, '2026-11-04')];
  w.users[SMALL].clawbackDue = 30;
  w.notes = [];
  const r = await pay();
  assert.equal(r.code, 200, r.body.message);
  assert.deepEqual([r.body.status, r.body.total, r.body.agency.clawbackDue], ['paid', 100, 0]);
  assert.deepEqual([r.body.paid.clawbackDeducted, r.body.paid.amountSent, r.body.paid.paidByName], [30, 70, 'Boss']);
  assert.deepEqual(w.leads.map((l) => [l.slabBonus.month, l.slabBonus.extra, l.slabBonus.takenBack]), [['2026-11', 50, 0], ['2026-11', 50, 0]]);
  assert.deepEqual(w.records[0].items.map((i) => [i.lead, i.extra]), [[L1, 50], [L2, 50]]);
  assert.deepEqual(w.guards[0], { _id: L1, smallAgency: SMALL, status: { $in: ['approved', 'disbursed'] }, clawedBackAt: null, slabCounts: { $ne: false }, 'slabBonus.payout': null });
  assert.equal(w.notes.length, 1);
  assert.match(w.notes[0].body, /AED 70 .*cards.*November 2026.*AED 30/);

  const again = await pay();
  assert.deepEqual([again.code, again.body.message], [409, 'This bonus was already paid']);
  assert.equal(w.records.length, 1);
});

test('a lead rejected while the page was open: 409 with the new amount, nothing is paid', async (t) => {
  const w = world(t);
  await setCommon();
  const third = approved(L3, '2026-11-05');
  w.leads = [approved(L1, '2026-11-03'), approved(L2, '2026-11-04'), third];
  third.status = 'rejected';
  const r = await pay({ total: 150 });
  assert.equal(r.code, 409);
  assert.match(r.body.message, /AED 100, not AED 150/);
  w.leads.pop();
  w.leads.pop();
  assert.equal((await pay()).code, 409, 'back in the first slab: nothing to pay');
  assert.deepEqual([w.records.length, w.guards], [0, undefined]);
});

test('a change at the very moment of paying, or two people paying at once: 409', async (t) => {
  const w = world(t);
  await setCommon();
  w.leads = [approved(L1, '2026-11-03'), approved(L2, '2026-11-04')];
  w.miss = true;
  assert.equal((await pay()).code, 409);
  w.miss = false;
  w.records = [];
  w.recordError = Object.assign(new Error('E11000'), { code: 11000 });
  assert.deepEqual([(await pay()).code, (await pay()).body.message], [409, 'This bonus was already paid']);
});

test('the running month, a wrong month or a missing amount cannot be paid', async (t) => {
  const w = world(t);
  await setCommon();
  w.leads = [approved(L1, '2026-12-03'), approved(L2, '2026-12-04')];
  const running = await pay({ month: '2026-12' });
  assert.deepEqual([running.code, running.body.message], [400, 'The month has not ended yet']);
  for (const bad of [{ month: 'x' }, { total: undefined }, { total: '100' }, { productType: 'x' }]) assert.equal((await pay(bad)).code, 400, JSON.stringify(bad));
  assert.equal((await pay({ agency: id('7') })).code, 404);
  assert.equal(w.records.length, 0);
});

test('the small agency sees its own months, not who waits for the bank or who paid', async (t) => {
  const w = world(t);
  await setCommon();
  await setCommon({ productType: 'loan', slabs: [{ from: 0, extra: 0.1 }] });
  w.leads = [approved(L1, '2026-11-03'), approved(L2, '2026-11-04'), approved(L3, '2026-11-04', { smallAgency: SMALL_2 })];
  await pay();
  const { body } = await run(ctrl.myBonus, { user: w.users[SMALL] });
  assert.deepEqual(body.current.map((r) => [r.month, r.productType, r.count, r.total, r.status]), [['2026-12', 'credit_card', 0, 0, 'running'], ['2026-12', 'loan', 0, 0, 'running']]);
  assert.deepEqual(body.earlier.map((r) => [r.month, r.status, r.paid.amountSent]), [['2026-11', 'paid', 100]]);
  for (const secret of ['waitingForBank', 'paidByName', 'agency', 'Boss', L1]) assert.ok(!JSON.stringify(body).includes(secret), secret);
  assert.equal((await run(ctrl.myBonus, { user: { _id: id('5'), role: 'agent', isSuperAgent: true } })).code, 403);
});

// ---- who may do it ----

test('routes: the common pages come before /:id; reading and paying for super and finance, slabs only for super', () => {
  const routes = router.stack.filter((l) => l.route).map((l) => ({ path: l.route.path, method: Object.keys(l.route.methods)[0], guards: l.route.stack.map((s) => s.handle) }));
  const guardOf = (method, path) => routes.find((r) => r.method === method && r.path === path).guards[0];
  for (const [method, path] of [['get', '/slabs'], ['get', '/slab-bonuses'], ['post', '/slab-bonuses/pay'], ['get', '/:id/slabs']]) assert.equal(guardOf(method, path), requireRatesAdmin, path);
  for (const path of ['/slabs', '/:id/slabs']) assert.equal(guardOf('put', path), requireSuperAdmin, path);
  assert.equal(router.stack.findIndex((l) => l.route?.path === '/slabs') < router.stack.findIndex((l) => l.route?.path === '/:id/rates'), true);
});
