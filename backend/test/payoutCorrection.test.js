const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const Notification = require('../models/Notification');
const PayoutCorrection = require('../models/PayoutCorrection');
const ctrl = require('../controllers/payoutCorrection.controller');

// A correction: money that was taken back and is due after all. No DB is touched.

const SUPER = 'ffffffffffffffffffffffff';
const ID = '6aaaaaaaaaaaaaaaaaaaaaa1';
const ADMIN = { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', role: 'admin' };

function world(t, { status = 'pending', due = 0 } = {}) {
  const row = { _id: ID, user: SUPER, amount: 50, status, reason: 'Rejection undone', lead: null };
  const seen = { claims: [], debts: [], notes: [] };
  const chain = (doc) => { const c = { select: () => c, session: () => c, populate: () => c, sort: () => c, limit: () => c, lean: async () => doc }; return c; };
  t.mock.method(mongoose.connection, 'transaction', async (fn) => fn('S'));
  t.mock.method(PayoutCorrection, 'findById', () => chain(row));
  t.mock.method(PayoutCorrection, 'find', () => chain([row]));
  t.mock.method(PayoutCorrection, 'updateOne', async (f, u, o) => {
    seen.claims.push([f, u.$set, o]);
    if (row.status !== 'pending') return { matchedCount: 0 };
    Object.assign(row, u.$set);
    return { matchedCount: 1 };
  });
  t.mock.method(User, 'findById', () => chain({ role: 'agent', clawbackDue: due }));
  t.mock.method(User, 'updateOne', async (f, u) => { seen.debts.push(u.$inc.clawbackDue); return { matchedCount: 1 }; });
  t.mock.method(User, 'find', () => chain([]));
  t.mock.method(Notification, 'insertMany', async (docs) => { seen.notes.push(...docs); return docs; });
  return seen;
}
const pay = async () => {
  const res = { statusCode: 200 };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  await ctrl.pay({ params: { id: ID }, user: ADMIN }, res);
  return res;
};

test('paying a correction: what is still owed is repaid first, the person is told', async (t) => {
  const seen = world(t, { due: 20 });
  const res = await pay();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.debts, [-20]);
  const [filter, set, opts] = seen.claims[0];
  assert.deepEqual(filter, { _id: ID, status: 'pending' });
  assert.equal(set.clawbackDeducted, 20);
  assert.equal(set.amountSent, 30);
  assert.equal(opts.session, 'S');
  assert.match(seen.notes[0].body, /AED 30/);
});

test('a second press pays nothing', async (t) => {
  const seen = world(t);
  assert.equal((await pay()).statusCode, 200);
  assert.equal((await pay()).statusCode, 400);
  assert.equal(seen.notes.length, 1);
});

test('the list names the person and the lead', async (t) => {
  world(t);
  let body;
  await ctrl.list({ user: ADMIN }, { json: (b) => { body = b; } });
  assert.equal(body.length, 1);
  assert.equal(body[0].amount, 50);
});
