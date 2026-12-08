// UAE PASS mobile/web assessment checklist: a UAE PASS login first looks for the stored UUID, then other linking
// attributes (Emirates ID, then email) to link an existing account automatically.
const test = require('node:test');
const assert = require('node:assert/strict');
const { findLinkedAccount, uaepassTaken } = require('../utils/uaepassAccount');

function fakeUsers(users) {
  const calls = [];
  return {
    calls,
    findOne: async (q) => {
      calls.push(q);
      const [key, value] = Object.entries(q)[0];
      return users.find((u) => u[key] === value) || null;
    },
  };
}

const PERSON = { uuid: 'uuid-1', sub: 'sub-1', emiratesId: '784199012345671', email: 'Person@Example.com' };

test('the stored UUID is checked first', async () => {
  const User = fakeUsers([{ id: 'by-uuid', uaepassUuid: 'uuid-1' }, { id: 'by-sub', uaepassSub: 'sub-1' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-uuid');
  assert.deepEqual(User.calls[0], { uaepassUuid: 'uuid-1' });
});

test('then the stored UAE PASS sub (accounts linked before the UUID was kept)', async () => {
  const User = fakeUsers([{ id: 'by-sub', uaepassSub: 'sub-1' }, { id: 'by-idn', emiratesId: '784199012345671' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-sub');
});

test('then the Emirates ID (automatic linking) before the email', async () => {
  const User = fakeUsers([{ id: 'by-email', email: 'person@example.com' }, { id: 'by-idn', emiratesId: '784199012345671' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-idn');
});

test('then the email, lower-cased', async () => {
  const User = fakeUsers([{ id: 'by-email', email: 'person@example.com' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-email');
});

test('no match: null; missing attributes are never searched for', async () => {
  const User = fakeUsers([{ id: 'empty', uaepassUuid: null, emiratesId: null, email: null }]);
  assert.equal(await findLinkedAccount(User, { uuid: null, sub: 'sub-9', emiratesId: null, email: null }), null);
  assert.deepEqual(User.calls, [{ uaepassSub: 'sub-9' }]);
});

// Sign-up from a UAE PASS prefill: refused when that UAE PASS (sub or UUID) is already on another account.
test('uaepassTaken: true when the sub or the UUID is already on an account', async () => {
  const User = fakeUsers([{ id: 'a', uaepassSub: 'sub-1' }, { id: 'b', uaepassUuid: 'uuid-2' }]);
  assert.equal(await uaepassTaken(User, { uaepassSub: 'sub-1' }), true);
  assert.equal(await uaepassTaken(User, { uaepassSub: 'sub-9', uaepassUuid: 'uuid-2' }), true);
  assert.equal(await uaepassTaken(User, { uaepassSub: 'sub-9', uaepassUuid: 'uuid-9' }), false);
});

test('uaepassTaken: nothing to check without a UAE PASS id', async () => {
  const User = fakeUsers([{ id: 'a', uaepassSub: null }]);
  assert.equal(await uaepassTaken(User, {}), false);
  assert.deepEqual(User.calls, []);
});
