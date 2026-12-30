import test from 'node:test';
import assert from 'node:assert/strict';
import { accountStatus } from './accountStatus.js';

test('accountStatus: why an account is switched off', () => {
  assert.equal(accountStatus({ isActive: true }), 'active');
  assert.equal(accountStatus({ isActive: true, registrationStatus: 'approved' }), 'active');
  assert.equal(accountStatus({ isActive: false }), 'inactive');
  assert.equal(accountStatus({ isActive: false, registrationStatus: 'approved' }), 'inactive');
  assert.equal(accountStatus({ isActive: false, registrationStatus: 'rejected' }), 'rejected');
  assert.equal(accountStatus({ isActive: false, registrationStatus: 'rejected', deletedAt: '2026-12-01' }), 'deleted');
});
