import test from 'node:test';
import assert from 'node:assert/strict';
import { stepLabel } from './loanActions.js';

test('steps in the status history read as words', () => {
  assert.equal(stepLabel('spend_done'), 'Spend Done');
  assert.equal(stepLabel('sme_buyout_ll_done'), 'LL Done');
  assert.equal(stepLabel('mortgage_new_docs_done'), 'Property Mortgage Docs Done');
  assert.equal(stepLabel('something_else'), 'Something Else');
  assert.equal(stepLabel(undefined), '');
});
