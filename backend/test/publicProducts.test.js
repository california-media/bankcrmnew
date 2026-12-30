const test = require('node:test');
const assert = require('node:assert/strict');
const LoanProduct = require('../models/LoanProduct');
const AccountProduct = require('../models/AccountProduct');
const ctrl = require('../controllers/public.controller');

// The public website data has no login: it may never hold commission money.

const LEVEL = { minimumSalary: 5000, receivable: 2, payable: 1, agencyOverride: 50, agencyOverridePct: 0.1 };
const chainOf = (docs) => { const c = { populate: () => c, select: () => c, lean: async () => docs }; return c; };

for (const [name, Model, handler] of [['loan', LoanProduct, 'getPublicLoanProducts'], ['account', AccountProduct, 'getPublicAccountProducts']]) {
  test(`public ${name} list: only the minimum salary of a level`, async (t) => {
    t.mock.method(Model, 'find', () => chainOf([
      { name: 'P1', bank: { isActive: true }, commissionBrackets: [LEVEL] },
      { name: 'P2', bank: { isActive: true } },
      { name: 'Off', bank: { isActive: false }, commissionBrackets: [LEVEL] },
    ]));
    let sent;
    await ctrl[handler]({ query: {} }, { json: (b) => { sent = b; } });
    assert.deepEqual(sent.map((p) => [p.name, p.commissionBrackets]), [['P1', [{ minimumSalary: 5000 }]], ['P2', []]]);
  });
}
