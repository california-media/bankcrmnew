import test from 'node:test';
import assert from 'node:assert/strict';
import { connectResult, ACCOUNT_ERRORS } from './uaePassMessages.js';

test('the result of Connect UAE PASS in words', () => {
  assert.equal(connectResult('linked').type, 'success');
  assert.equal(connectResult('cancelled').type, 'info');
  for (const code of ['conflict', 'unverified', 'error']) assert.equal(connectResult(code).type, 'error', code);
  assert.match(connectResult('conflict').text, /another account/);
  assert.deepEqual(connectResult('something new'), connectResult('error'));
  for (const none of [null, undefined, '']) assert.equal(connectResult(none), null);
  assert.deepEqual(connectResult('constructor'), connectResult('error'));
});

test('an Emirates ID that is on an account: the page says what to do', () => {
  assert.match(ACCOUNT_ERRORS.emirates_id_used, /email and password.*profile/);
  assert.match(ACCOUNT_ERRORS.emirates_id_used, /not your account.*support@mysilah\.ae/);
  assert.match(ACCOUNT_ERRORS.account_deleted, /deleted/);
});
