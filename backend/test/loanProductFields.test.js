const test = require('node:test');
const assert = require('node:assert/strict');
const LoanProduct = require('../models/LoanProduct');
const ctrl = require('../controllers/loanProduct.controller');

// The admin loan form sends these "Bank Product Info", "Fees & Charges" and
// "Source" fields. The model has a place for each, but create/update used a
// fixed list that left them out, so edits were silently dropped.
// No DB is touched: model statics are stubbed, and the website refresh timer
// is faked so it never fires.

const ID = '777777777777777777777777';
const FORM_FIELDS = {
  rateMin: 2.5,
  rateMax: 9.99,
  rateType: 'Flat Profit Rate',
  rateBasis: 'flat',
  tenureMaxMonths: 48,
  maxAmountNum: 4000000,
  maxAmountNote: 'AED 4M for Nationals',
  tags: ['fast', 'national'],
  processingFee: '1.05% of finance amount',
  earlySettlement: '1.05% of outstanding balance',
  lateFee: 'AED 210',
  disclosedNote: 'Rate valid until 30 Jun 2026',
  source: 'https://bank.example/loan',
  sourceLabel: 'bank.example',
};

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

test('update saves every form field', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let seen;
  t.mock.method(LoanProduct, 'findByIdAndUpdate', (id, update) => {
    seen = update;
    return { populate: async () => ({ _id: id, ...update }) };
  });
  const res = fakeRes();
  await ctrl.update({ params: { id: ID }, body: { ...FORM_FIELDS } }, res);
  assert.equal(res.statusCode, 200);
  for (const [k, v] of Object.entries(FORM_FIELDS)) {
    assert.deepEqual(seen[k], v, `update dropped ${k}`);
  }
});

test('update clears a number field set to empty', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let seen;
  t.mock.method(LoanProduct, 'findByIdAndUpdate', (id, update) => {
    seen = update;
    return { populate: async () => ({ _id: id, ...update }) };
  });
  await ctrl.update({ params: { id: ID }, body: { rateMin: null, tenureMaxMonths: null } }, fakeRes());
  assert.equal(seen.rateMin, null);
  assert.equal(seen.tenureMaxMonths, null);
});

test('update leaves out fields the form did not send', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let seen;
  t.mock.method(LoanProduct, 'findByIdAndUpdate', (id, update) => {
    seen = update;
    return { populate: async () => ({ _id: id, ...update }) };
  });
  await ctrl.update({ params: { id: ID }, body: { isActive: false } }, fakeRes());
  assert.deepEqual(seen, { isActive: false });
});

test('create saves every form field', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let seen;
  t.mock.method(LoanProduct, 'create', async (doc) => {
    seen = doc;
    return { populate: async () => ({ _id: ID, ...doc }) };
  });
  const res = fakeRes();
  await ctrl.create({ body: { name: 'P', loanCategory: 'personal', bank: ID, ...FORM_FIELDS } }, res);
  assert.equal(res.statusCode, 201);
  for (const [k, v] of Object.entries(FORM_FIELDS)) {
    assert.deepEqual(seen[k], v, `create dropped ${k}`);
  }
});
