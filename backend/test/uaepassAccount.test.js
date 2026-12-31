// UAE PASS mobile/web assessment checklist: a UAE PASS login first looks for the stored UUID, then other linking
// attributes (Emirates ID, then email) to link an existing account automatically. Anyone can type any Emirates ID at
// sign-up, so it counts only together with the same mobile number or email (2026-12-31).
const test = require('node:test');
const assert = require('node:assert/strict');
const { findLinkedAccount, uaepassTaken, emiratesIdOwner } = require('../utils/uaepassAccount');

function fakeUsers(users) {
  const calls = [];
  return {
    calls,
    findOne: async (q) => {
      calls.push(q);
      const [key, value] = Object.entries(q)[0];
      return users.find((u) => u[key] === value) || null;
    },
    find: async (q) => {
      calls.push(q);
      const { emiratesId, _id } = q;
      return users.filter((u) => emiratesId.test(u.emiratesId || '') && (!_id || u._id !== _id.$ne));
    },
  };
}

const PERSON = { uuid: 'uuid-1', sub: 'sub-1', emiratesId: '784199012345671', email: 'Person@Example.com', phone: '971501234567' };

test('the stored UUID is checked first', async () => {
  const User = fakeUsers([{ id: 'by-uuid', uaepassUuid: 'uuid-1' }, { id: 'by-sub', uaepassSub: 'sub-1' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-uuid');
  assert.deepEqual(User.calls[0], { uaepassUuid: 'uuid-1' });
});

test('then the stored UAE PASS sub (accounts linked before the UUID was kept)', async () => {
  const User = fakeUsers([{ id: 'by-sub', uaepassSub: 'sub-1' }, { id: 'by-idn', emiratesId: '784199012345671' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-sub');
});

test('then the Emirates ID with the same mobile number (automatic linking), before the email', async () => {
  for (const [emiratesId, phone] of [['784199012345671', '971501234567'], ['784-1990-1234567-1', '050 123 4567'], ['784 1990 1234567 1', '+971501234567']]) {
    const User = fakeUsers([{ id: 'by-email', email: 'person@example.com' }, { id: 'by-idn', role: 'agent', emiratesId, phone }]);
    assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-idn', emiratesId);
  }
});

test('the Emirates ID with the same email', async () => {
  const User = fakeUsers([{ id: 'stranger', emiratesId: '784199012345671', phone: '971509999999', email: 'x@example.com' }, { id: 'by-idn', emiratesId: '784199012345671', email: 'person@example.com' }]);
  assert.equal((await findLinkedAccount(User, PERSON)).id, 'by-idn');
});

test('an Emirates ID that somebody else typed into their account opens nothing', async () => {
  for (const other of [{ phone: '971509999999', email: 'x@example.com' }, { phone: null, email: null }, { phone: '1234567', email: '' }]) {
    const User = fakeUsers([{ id: 'stranger', emiratesId: '784199012345671', ...other }]);
    assert.equal(await findLinkedAccount(User, PERSON), null);
    assert.equal(await findLinkedAccount(User, { ...PERSON, phone: null, email: null }), null);
    assert.equal(await findLinkedAccount(User, { ...PERSON, phone: '', email: '' }), null);
  }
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

test('Emirates ID and mobile number open agents only: other roles change both by hand in their profile', async () => {
  for (const role of ['agency', 'employee', 'admin']) {
    const User = fakeUsers([{ id: 'other', role, emiratesId: '784199012345671', phone: '971501234567', email: 'x@example.com' }]);
    assert.equal(await findLinkedAccount(User, PERSON), null, role);
  }
});

// ---- whose Emirates ID ----

test('emiratesIdOwner: dashes and spaces do not matter, one\'s own account is not another one', async () => {
  const User = fakeUsers([{ _id: 'a', emiratesId: '784-1990-1234567-1' }, { _id: 'b', emiratesId: null }]);
  for (const typed of ['784199012345671', '784-1990-1234567-1', ' 784 1990 1234567 1 ']) {
    assert.equal((await emiratesIdOwner(User, typed))._id, 'a', typed);
    assert.equal(await emiratesIdOwner(User, typed, 'a'), null);
  }
  for (const other of ['784199012345672', '84199012345671', '7841990123456710']) assert.equal(await emiratesIdOwner(User, other), null, other);
});

test('emiratesIdOwner: nothing typed, nothing searched; an open account comes before a deleted one', async () => {
  const none = fakeUsers([{ _id: 'b', emiratesId: null }]);
  for (const empty of [null, undefined, '', '  ', '-']) assert.equal(await emiratesIdOwner(none, empty), null);
  assert.deepEqual(none.calls, []);
  const User = fakeUsers([{ _id: 'old', emiratesId: '784199012345671', isDeleted: true }, { _id: 'new', emiratesId: '784199012345671' }]);
  assert.equal((await emiratesIdOwner(User, '784199012345671'))._id, 'new');
});
