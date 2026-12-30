const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const EmployeeStatus = require('../models/EmployeeStatus');
const waba = require('../services/waba.service');
const ctrl = require('../controllers/public.controller');

// The public referral form sends back the id of the draft it saved. That id comes from the browser, so it may
// only ever touch that agent's own unfinished referral, never another lead. No DB is touched.

const id = (c) => c.repeat(24);
const AGENT = { _id: id('a'), role: 'agent', isActive: true, leadCount: 1 };
const PHONE = '971501234567';
const query = (result) => {
  const q = { then: (ok, ko) => Promise.resolve(result).then(ok, ko) };
  for (const m of ['select', 'populate', 'sort', 'lean']) q[m] = () => q;
  return q;
};
const res = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } });

function world(t, row) {
  const w = { created: [], row: row && { save: async () => { w.saved = true; }, ...row } };
  const hit = (f) => {
    if (typeof f === 'string') f = { _id: f };
    const ok = (o) => Object.entries(o).every(([k, v]) => (k === '$or' ? v.some(ok) : String(w.row?.[k]) === String(v)));
    return w.row && ok(f) ? w.row : null;
  };
  t.mock.method(User, 'findOne', () => query(AGENT));
  t.mock.method(User, 'findByIdAndUpdate', async () => ({ leadCount: 2 }));
  t.mock.method(EmployeeStatus, 'findOne', () => query(null));
  t.mock.method(CardProduct, 'findById', () => query(null));
  t.mock.method(waba, 'sendConsentMessage', async () => ({}));
  t.mock.method(Lead, 'findById', (i) => query(hit(i)));
  t.mock.method(Lead, 'findOne', (f) => query(hit(f)));
  const upd = (f, u) => { const r = hit(f); if (r) Object.assign(r, u.$set); return r; };
  t.mock.method(Lead, 'findByIdAndUpdate', async (f, u) => upd(f, u));
  t.mock.method(Lead, 'findOneAndUpdate', async (f, u) => upd(f, u));
  t.mock.method(Lead, 'updateOne', async (f, u) => upd(f, u));
  t.mock.method(Lead, 'create', async (d) => { const l = { _id: new mongoose.Types.ObjectId(), ...d }; w.created.push(l); return l; });
  return w;
}
const BODY = { customerName: 'New Name', phone: PHONE, email: 'n@example.com', salary: 9000 };
const draft = async (leadId, body) => { const r = res(); await ctrl.draftReferral({ params: { code: 'ABC' }, body: { ...BODY, ...body, leadId } }, r); return r; };
const submit = async (leadId, body) => { const r = res(); await ctrl.submitReferral({ params: { code: 'ABC' }, body: { ...BODY, ...body, leadId } }, r); return r; };

const OWN_DRAFT = { _id: id('1'), agent: AGENT._id, isReferral: true, status: 'draft', customerName: 'Old', phone: PHONE };

test('the form still updates and submits its own draft', async (t) => {
  const w = world(t, OWN_DRAFT);
  assert.equal((await draft(id('1'))).body.leadId, id('1'));
  assert.equal(w.row.customerName, 'New Name');
  const r = await submit(id('1'));
  assert.equal(r.code, 201, r.body?.message);
  assert.equal(w.row.status, 'submitted');
  assert.equal(w.row.leadNumber, 'LD-AAAAAA-0002');
  assert.equal(w.created.length, 0);
});

for (const [what, row] of [
  ['another agent\'s lead', { ...OWN_DRAFT, agent: id('b') }],
  ['an approved lead', { ...OWN_DRAFT, status: 'approved' }],
  ['a lead the agent submitted', { ...OWN_DRAFT, isReferral: false }],
  ['a submitted lead of another customer', { ...OWN_DRAFT, status: 'submitted', phone: '971509999999' }],
]) {
  test(`${what} is never changed by the public form; a new lead is saved instead`, async (t) => {
    const w = world(t, row);
    await draft(id('1'));
    assert.equal(w.row.customerName, 'Old');
    assert.equal(w.created.length, 1);
    const r = await submit(id('1'));
    assert.equal(r.code, 201, r.body?.message);
    assert.equal(w.row.customerName, 'Old');
    assert.equal(w.row.status, row.status);
    assert.equal(w.created.length, 2);
  });
}

test('a customer who comes back from the bank page and submits again updates the same lead', async (t) => {
  const w = world(t, { ...OWN_DRAFT, status: 'submitted', leadNumber: 'LD-AAAAAA-0001' });
  const d = await draft(id('1'), { city: 'Dubai' });
  assert.equal(d.body.leadId, id('1'));
  assert.equal(w.created.length, 0);
  const r = await submit(id('1'));
  assert.equal(r.code, 201, r.body?.message);
  assert.equal(w.created.length, 0);
  assert.equal(w.row.leadNumber, 'LD-AAAAAA-0001');
});

test('a broken lead id is ignored', async (t) => {
  const w = world(t, null);
  assert.equal((await draft({ $ne: null })).code, 200);
  assert.equal((await submit('abc')).code, 201);
  assert.equal(w.created.length, 2);
});
