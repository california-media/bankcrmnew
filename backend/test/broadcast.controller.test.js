const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const Broadcast = require('../models/Broadcast');
const PushDevice = require('../models/PushDevice');
const notify = require('../utils/notify');
const broadcastAudience = require('../services/broadcastAudience');
const ctrl = require('../controllers/broadcast.controller');
const notificationCtrl = require('../controllers/notification.controller');

// Notification Center endpoints and the app's push-token endpoints. Model
// statics and the audience / notify modules are stubbed per test; no DB.

const ADMIN = 'eeeeeeeeeeeeeeeeeeeeeeee';
const AGENT = 'dddddddddddddddddddddddd';
const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADMIN_USER = { _id: ADMIN, role: 'admin', adminScope: null, name: 'Admin', email: 'admin@x.ae' };

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const run = async (handler, req) => {
  const res = fakeRes();
  await handler({ user: ADMIN_USER, query: {}, ...req }, res);
  return res;
};
const query = (value) => {
  const q = { select: () => q, sort: () => q, limit: () => q, populate: () => q, lean: () => q, then: (ok, ko) => Promise.resolve(value).then(ok, ko) };
  return q;
};
const groups = (ids = [AGENT, AGENCY]) => ({
  audience: { target: 'everyone' },
  agents: ids.filter((id) => id === AGENT),
  agencies: ids.filter((id) => id === AGENCY),
  staff: [],
  ids,
  withApp: 1,
});

function stubSend(t, resolved = groups()) {
  const seen = {
    resolve: t.mock.method(broadcastAudience, 'resolveAudienceGroups', async () => resolved),
    create: t.mock.method(Broadcast, 'create', async (d) => ({ _id: 'b1', ...d })),
    emit: t.mock.method(notify, 'createAndEmit', async () => {}),
  };
  return seen;
}

test('send: empty title -> 400, nothing resolved or sent', async (t) => {
  const seen = stubSend(t);
  const res = await run(ctrl.send, { body: { title: '   ', body: 'Hello', audience: { target: 'everyone' } } });
  assert.equal(res.statusCode, 400);
  assert.equal(seen.resolve.mock.callCount(), 0);
  assert.equal(seen.emit.mock.callCount(), 0);
});

test('send: title over 80 or body over 500 characters -> 400', async (t) => {
  const seen = stubSend(t);
  assert.equal((await run(ctrl.send, { body: { title: 'x'.repeat(81), body: 'Hi' } })).statusCode, 400);
  assert.equal((await run(ctrl.send, { body: { title: 'Hi', body: 'x'.repeat(501) } })).statusCode, 400);
  assert.equal((await run(ctrl.send, { body: { title: 'Hi' } })).statusCode, 400);
  assert.equal(seen.emit.mock.callCount(), 0);
});

test('send: no recipients -> 400, nothing saved or sent', async (t) => {
  const seen = stubSend(t, groups([]));
  const res = await run(ctrl.send, { body: { title: 'Hi', body: 'There', audience: { target: 'selected' } } });
  assert.equal(res.statusCode, 400);
  assert.equal(seen.create.mock.callCount(), 0);
  assert.equal(seen.emit.mock.callCount(), 0);
});

test('send: saves the broadcast and sends an announcement with no Coordinator copies', async (t) => {
  const seen = stubSend(t);
  const audience = { target: 'everyone' };
  const res = await run(ctrl.send, { body: { title: '  New rates  ', body: ' Check the app ', audience } });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.deepEqual(seen.resolve.mock.calls[0].arguments, [audience]);
  assert.deepEqual(seen.create.mock.calls[0].arguments[0], {
    title: 'New rates', body: 'Check the app', audience: { target: 'everyone' }, recipientCount: 2, sentBy: ADMIN,
  });
  assert.deepEqual(seen.emit.mock.calls[0].arguments, [
    [AGENT, AGENCY],
    { type: 'announcement', title: 'New rates', body: 'Check the app', noCoordinatorCopy: true },
    ADMIN,
  ]);
  assert.equal(res.body.broadcast.recipientCount, 2);
  assert.deepEqual(res.body.broadcast.sentBy, { _id: ADMIN, name: 'Admin', email: 'admin@x.ae' });
});

test('preview: counts per group and how many have the app', async (t) => {
  stubSend(t, { ...groups(), staff: [] });
  const res = await run(ctrl.preview, { body: { audience: { target: 'everyone' } } });
  assert.deepEqual(res.body, { count: 2, agents: 1, agencies: 1, staff: 0, withApp: 1 });
});

test('people: under 2 characters -> [] without a query; the search text is regex-escaped', async (t) => {
  const finds = [];
  t.mock.method(User, 'find', (f) => { finds.push(f); return query([{ _id: AGENCY, companyName: 'Acme', email: 'a@x.ae', role: 'agency' }]); });
  assert.deepEqual((await run(ctrl.people, { query: { q: ' a ' } })).body, []);
  assert.equal(finds.length, 0);
  const res = await run(ctrl.people, { query: { q: 'a.c+' } });
  assert.deepEqual(res.body, [{ _id: AGENCY, name: 'Acme', email: 'a@x.ae', role: 'agency' }]);
  const rx = finds[0].$or[0].name;
  assert.equal(rx.source, 'a\\.c\\+');
  assert.equal(rx.flags, 'i');
  assert.deepEqual(finds[0].role, { $in: ['agent', 'agency'] });
  assert.equal(finds[0].isActive, true);
});

test('options: agencies and super agents by name; nationalities and locations cleaned and sorted', async (t) => {
  t.mock.method(User, 'find', (f) => query(f.role === 'agency'
    ? [{ _id: 'z', name: 'Zeta' }, { _id: 'b', companyName: 'Beta LLC' }, { _id: 'm', email: 'm@x.ae' }]
    : [{ _id: 's', name: 'Sam' }, { _id: 'c', name: 'Omar', companyName: 'City Finance', isSmallAgency: true }]));
  t.mock.method(User, 'distinct', async (field) => (field === 'nationality' ? ['UAE', null, '', 'India', ' India'] : ['Dubai', 'Abu Dhabi', null]));
  const res = await run(ctrl.options, {});
  assert.deepEqual(res.body, {
    agencies: [{ _id: 'b', name: 'Beta LLC' }, { _id: 'm', name: 'm@x.ae' }, { _id: 'z', name: 'Zeta' }],
    superAgents: [{ _id: 'c', name: 'City Finance', isSmallAgency: true }, { _id: 's', name: 'Sam', isSmallAgency: false }],
    nationalities: ['India', 'UAE'],
    locations: ['Abu Dhabi', 'Dubai'],
  });
});

// ── App push tokens (notification.controller.js) ─────────────────────

test('device: a bad token or platform -> 400, nothing saved', async (t) => {
  const upsert = t.mock.method(PushDevice, 'updateOne', async () => ({}));
  for (const body of [
    { token: 'abc', platform: 'ios' },
    { token: 'ExponentPushToken[]', platform: 'ios' },
    { token: { $ne: null }, platform: 'ios' },
    { token: 'ExponentPushToken[xyz]', platform: 'web' },
    {},
  ]) {
    const res = await run(notificationCtrl.registerDevice, { user: { _id: AGENT }, body });
    assert.equal(res.statusCode, 400, JSON.stringify(body));
  }
  assert.equal(upsert.mock.callCount(), 0);
});

test('device: upsert by token moves it to the signed-in user, prefs default on', async (t) => {
  const upsert = t.mock.method(PushDevice, 'updateOne', async () => ({}));
  const res = await run(notificationCtrl.registerDevice, {
    user: { _id: AGENT },
    body: { token: 'ExpoPushToken[abc-123]', platform: 'android', prefs: { referrals: false } },
  });
  assert.deepEqual(res.body, { ok: true });
  assert.deepEqual(upsert.mock.calls[0].arguments, [
    { token: 'ExpoPushToken[abc-123]' },
    { $set: { user: AGENT, platform: 'android', prefs: { referrals: false, rewards: true } } },
    { upsert: true },
  ]);
  // Without prefs the saved switches are left as they are
  await run(notificationCtrl.registerDevice, { user: { _id: AGENT }, body: { token: 'ExponentPushToken[x]', platform: 'ios' } });
  assert.deepEqual(upsert.mock.calls[1].arguments[1], { $set: { user: AGENT, platform: 'ios' } });
});

test('device unregister: deletes only this user\'s token', async (t) => {
  const del = t.mock.method(PushDevice, 'deleteOne', async () => ({ deletedCount: 1 }));
  const res = await run(notificationCtrl.unregisterDevice, { user: { _id: AGENT }, body: { token: 'ExpoPushToken[abc]' } });
  assert.deepEqual(res.body, { ok: true });
  assert.deepEqual(del.mock.calls[0].arguments[0], { token: 'ExpoPushToken[abc]', user: AGENT });
  assert.equal((await run(notificationCtrl.unregisterDevice, { user: { _id: AGENT }, body: {} })).statusCode, 400);
});
