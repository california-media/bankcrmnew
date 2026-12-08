// UAE PASS mobile/web assessment checklist: a UAE PASS login first looks for the stored UUID, then other linking
// attributes (Emirates ID, then email) to link an existing account automatically.
const test = require('node:test');
const assert = require('node:assert/strict');
const { findLinkedAccount } = require('../utils/uaepassAccount');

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
