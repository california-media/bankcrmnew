const test = require('node:test');
const assert = require('node:assert/strict');
const PushDevice = require('../models/PushDevice');
const push = require('../utils/push');

// Phone pushes (utils/push.js). No DB and no network: PushDevice statics and the
// global fetch are stubbed per test (t.mock.method restores them).

const USER_A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const USER_B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const LEAD = '5aaaaaaaaaaaaaaaaaaaaaa1';

const doc = (id, recipient, type, extra = {}) => ({ _id: id, recipient, type, title: `T ${id}`, body: `B ${id}`, ...extra });
const device = (user, token, prefs = { referrals: true, rewards: true }) => ({ user, token, prefs });
const token = (n) => `ExponentPushToken[${n}]`;

// Stubs fetch: each call answers with reply(payload, url) and is logged.
function stubFetch(t, reply) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const payload = JSON.parse(init.body);
    calls.push({ url, init, payload });
    return { ok: true, status: 200, json: async () => reply(payload, url) };
  });
  return calls;
}
const okTickets = (messages) => ({ data: messages.map((_, i) => ({ status: 'ok', id: `ticket-${i}` })) });

test('categoryOf matches the app (categories.ts)', () => {
  const cases = {
    commission_payable: 'rewards',
    commission_paid: 'rewards',
    coins_awarded: 'rewards',
    agency_payout_submitted: 'rewards',
    hold_released: 'rewards',
    reward_clawed_back: 'rewards',
    voucher_redeemed: 'rewards',
    Redeem_code: 'rewards',
    support_ticket: 'other',
    bank_docs: 'other',
    bucket_request: 'other',
    invoice_note: 'other',
    lead_created: 'referrals',
    lead_assigned: 'referrals',
    status_changed: 'referrals',
    employee_status_updated: 'referrals',
    note_added: 'referrals',
    product_changed: 'referrals',
    referral: 'referrals',
    cpv_done: 'referrals',
    mortgage_buyout_cl_done: 'referrals',
    announcement: 'other',
    something_new: 'other',
  };
  for (const [type, cat] of Object.entries(cases)) assert.equal(push.categoryOf(type), cat, type);
});

test('buildMessages: one per phone, skips categories switched off on that phone', () => {
  const docs = [
    doc('n1', USER_A, 'status_changed', { lead: LEAD }),
    doc('n2', USER_A, 'commission_paid'),
    doc('n3', USER_A, 'announcement'),
    doc('n4', USER_B, 'cpv_done'),
  ];
  const devices = [
    device(USER_A, token('a1'), { referrals: false, rewards: true }),
    device(USER_A, token('a2'), { referrals: true, rewards: false }),
    device(USER_B, token('b1')),
  ];
  const msgs = push.buildMessages(docs, devices);
  const sent = msgs.map((m) => `${m.data.notificationId}>${m.to}`).sort();
  assert.deepEqual(sent, [
    `n1>${token('a2')}`, // a1 has referrals off
    `n2>${token('a1')}`, // a2 has rewards off
    `n3>${token('a1')}`, `n3>${token('a2')}`, // 'other' is always sent
    `n4>${token('b1')}`,
  ].sort());
  const first = msgs.find((m) => m.data.notificationId === 'n1');
  assert.deepEqual(first, {
    to: token('a2'),
    title: 'T n1',
    body: 'B n1',
    sound: 'default',
    channelId: 'default',
    priority: 'high',
    data: { notificationId: 'n1', type: 'status_changed', lead: LEAD, invoice: null },
  });
});

test('pushToDevices: sends in chunks of 100 to the Expo push API', async (t) => {
  const calls = stubFetch(t, okTickets);
  const deleteMany = t.mock.method(PushDevice, 'deleteMany', async () => ({ deletedCount: 0 }));
  const docs = Array.from({ length: 250 }, (_, i) => doc(`n${i}`, USER_A, 'announcement'));
  await push.pushToDevices(docs, [device(USER_A, token('a1'))]);
  assert.deepEqual(calls.map((c) => c.payload.length), [100, 100, 50]);
  assert.ok(calls.every((c) => c.url === 'https://exp.host/--/api/v2/push/send'));
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.equal(deleteMany.mock.callCount(), 0);
});

test('pushToDevices: EXPO_ACCESS_TOKEN is sent as a Bearer token when set', async (t) => {
  const calls = stubFetch(t, okTickets);
  const before = process.env.EXPO_ACCESS_TOKEN;
  process.env.EXPO_ACCESS_TOKEN = 'secret';
  t.after(() => { if (before === undefined) delete process.env.EXPO_ACCESS_TOKEN; else process.env.EXPO_ACCESS_TOKEN = before; });
  await push.pushToDevices([doc('n1', USER_A, 'announcement')], [device(USER_A, token('a1'))]);
  assert.equal(calls[0].init.headers.authorization, 'Bearer secret');
});

test('pushToDevices: a DeviceNotRegistered ticket deletes that token only', async (t) => {
  stubFetch(t, (messages) => ({
    data: messages.map((m) => (m.to === token('dead')
      ? { status: 'error', message: 'gone', details: { error: 'DeviceNotRegistered' } }
      : { status: 'ok', id: 'x' })),
  }));
  const deleteMany = t.mock.method(PushDevice, 'deleteMany', async () => ({ deletedCount: 1 }));
  await push.pushToDevices(
    [doc('n1', USER_A, 'announcement'), doc('n2', USER_B, 'announcement')],
    [device(USER_A, token('dead')), device(USER_B, token('live'))],
  );
  assert.equal(deleteMany.mock.callCount(), 1);
  assert.deepEqual(deleteMany.mock.calls[0].arguments[0], { token: { $in: [token('dead')] } });
});

test('pushToDevices: nothing to send when every phone switched that category off', async (t) => {
  const calls = stubFetch(t, okTickets);
  await push.pushToDevices([doc('n1', USER_A, 'commission_paid')], [device(USER_A, token('a1'), { referrals: true, rewards: false })]);
  assert.equal(calls.length, 0);
});

test('pushToDevices: an Expo outage is logged, never thrown', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => { throw new Error('network down'); });
  t.mock.method(console, 'error', () => {});
  const deleteMany = t.mock.method(PushDevice, 'deleteMany', async () => ({}));
  await push.pushToDevices([doc('n1', USER_A, 'announcement')], [device(USER_A, token('a1'))]);
  assert.equal(deleteMany.mock.callCount(), 0);
});

test('checkReceipts: a DeviceNotRegistered receipt deletes that token', async (t) => {
  const calls = stubFetch(t, () => ({
    data: { r1: { status: 'ok' }, r2: { status: 'error', details: { error: 'DeviceNotRegistered' } } },
  }));
  const deleteMany = t.mock.method(PushDevice, 'deleteMany', async () => ({ deletedCount: 1 }));
  await push.checkReceipts({ r1: token('a1'), r2: token('a2') });
  assert.equal(calls[0].url, 'https://exp.host/--/api/v2/push/getReceipts');
  assert.deepEqual(calls[0].payload, { ids: ['r1', 'r2'] });
  assert.deepEqual(deleteMany.mock.calls[0].arguments[0], { token: { $in: [token('a2')] } });
});

test('sendPushForNotifications: skipped without a DB connection (no lookups, no sends)', async (t) => {
  const find = t.mock.method(PushDevice, 'find', () => { throw new Error('should not be called'); });
  const calls = stubFetch(t, okTickets);
  await push.sendPushForNotifications([doc('n1', USER_A, 'announcement')]);
  assert.equal(find.mock.callCount(), 0);
  assert.equal(calls.length, 0);
});
