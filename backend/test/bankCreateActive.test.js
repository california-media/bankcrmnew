const test = require('node:test');
const assert = require('node:assert/strict');
const Bank = require('../models/Bank');
const ctrl = require('../controllers/bank.controller');

// The admin "Add Bank" form has a Status switch. Create ignored it, so a bank
// added with the switch off still started active. No DB is touched.

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

function stubCreate(t) {
  const seen = {};
  t.mock.method(Bank, 'findOne', async () => null);
  t.mock.method(Bank, 'create', async (doc) => { seen.doc = doc; return doc; });
  return seen;
}

for (const [label, isActive, expected] of [
  ['JSON false', false, false],
  ['form-data "false"', 'false', false],
  ['JSON true', true, true],
  ['form-data "true"', 'true', true],
]) {
  test(`create keeps the Status switch (${label})`, async (t) => {
    const seen = stubCreate(t);
    const res = fakeRes();
    await ctrl.create({ body: { name: 'Test Bank', isActive } }, res);
    assert.equal(res.statusCode, 201);
    assert.equal(seen.doc.isActive, expected);
  });
}

test('create without a Status leaves the model default (active)', async (t) => {
  const seen = stubCreate(t);
  await ctrl.create({ body: { name: 'Test Bank' } }, fakeRes());
  assert.equal('isActive' in seen.doc, false);
});
