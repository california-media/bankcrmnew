const test = require('node:test');
const assert = require('node:assert');
const {
  DEACTIVATED_MESSAGE,
  DELETED_EMAIL_MESSAGE,
  DELETED_MESSAGE,
  canSignIn,
  inactiveMessage,
  takenEmailMessage,
} = require('../utils/superAgent');

test('an active account can sign in', () => {
  assert.strictEqual(canSignIn({ isActive: true }), true);
});
test('an inactive account cannot sign in', () => {
  assert.strictEqual(canSignIn({ isActive: false }), false);
});
test('a deleted account cannot sign in, even if an admin switches it back to active', () => {
  assert.strictEqual(canSignIn({ isActive: true, isDeleted: true }), false);
});
test('no account cannot sign in', () => {
  assert.strictEqual(canSignIn(null), false);
});

test('a deleted account gets the deleted message, not the deactivated one', () => {
  assert.strictEqual(inactiveMessage({ isActive: false, isDeleted: true }), DELETED_MESSAGE);
});
test('a deactivated (not deleted) account keeps the deactivated message', () => {
  assert.strictEqual(inactiveMessage({ isActive: false }), DEACTIVATED_MESSAGE);
});
test('deleted wins over a pending registration', () => {
  assert.strictEqual(inactiveMessage({ isDeleted: true, registrationStatus: 'pending' }), DELETED_MESSAGE);
});

test('sign-up with the email of a deleted account says it cannot be used again', () => {
  assert.strictEqual(takenEmailMessage({ isDeleted: true }), DELETED_EMAIL_MESSAGE);
});
test('sign-up with the email of a live account keeps the usual message', () => {
  assert.strictEqual(takenEmailMessage({ isDeleted: false }), 'Email already registered');
});
