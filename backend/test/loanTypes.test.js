const test = require('node:test');
const assert = require('node:assert/strict');
const { loanTypeFor } = require('../utils/loanTypes');

test('a type the category allows stays', () => {
  assert.equal(loanTypeFor('personal', 'pdc'), 'pdc');
  assert.equal(loanTypeFor('fresh', 'new_stl_loan'), 'new_stl_loan');
  assert.equal(loanTypeFor('mortgage', 'mortgage_buyout'), 'mortgage_buyout');
  assert.equal(loanTypeFor('investor', 'business_loan'), 'business_loan');
});

test('a category with one type always gets it', () => {
  assert.equal(loanTypeFor('auto_loan', 'new_stl_loan'), 'auto_loan');
  assert.equal(loanTypeFor('pos_loan', undefined), 'pos_loan');
});

test('else a buyout stays a buyout, and anything else becomes the new-loan type', () => {
  assert.equal(loanTypeFor('mortgage', 'buyout'), 'mortgage_buyout');
  assert.equal(loanTypeFor('mortgage', 'pdc'), 'mortgage_new');
  assert.equal(loanTypeFor('business', 'mortgage_buyout'), 'sme_buyout_loan');
  assert.equal(loanTypeFor('business', 'new_stl_loan'), 'sme_new_loan');
  assert.equal(loanTypeFor('personal', 'sme_buyout_loan'), 'buyout');
  assert.equal(loanTypeFor('stl', 'auto_loan'), 'new_stl_loan');
});

test('a lead that never had a type gets none, unless there is only one', () => {
  assert.equal(loanTypeFor('personal', undefined), undefined);
  assert.equal(loanTypeFor('mortgage', null), undefined);
});
