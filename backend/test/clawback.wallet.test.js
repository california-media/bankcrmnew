const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const Lead = require('../models/Lead');
const Invoice = require('../models/Invoice');
const Clawback = require('../models/Clawback');
const BucketRequest = require('../models/BucketRequest');
const AgencyPayout = require('../models/AgencyPayout');
const Notification = require('../models/Notification');
const s = require('../services/clawback.service');
const agencyPayoutCtrl = require('../controllers/agencyPayout.controller');

// An agency's clawback debt (clawbackDue) and its wallet (bucketBalance):
// every wallet credit repays the debt first (creditWallet), and what it owes on
// a clawback is taken from the wallet right away (takeFromWallet). Plus the
// paid-invoice rule (a lead on a paid invoice counts as paid by the agency).
// No DB is touched: model statics are stubbed per test.

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const ADMIN = 'eeeeeeeeeeeeeeeeeeeeeeee';
const LEAD_1 = '5aaaaaaaaaaaaaaaaaaaaaa1';

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

const chainOf = (value) => {
  const q = { select: () => q, lean: () => q, populate: () => q, then: (ok, ko) => Promise.resolve(value).then(ok, ko) };
  return q;
};

// The agency in the DB. User writes apply to it the way MongoDB would:
// conditional $gte filters, $inc. `log` keeps every write in order.
function stubAgency(t, { bucketBalance = 0, clawbackDue = 0 } = {}) {
  const db = { bucketBalance, clawbackDue, log: [], reads: 0 };
  t.mock.method(User, 'findById', (id) => {
    db.reads += 1;
    return chainOf(String(id) === AGENCY ? { _id: AGENCY, bucketBalance: db.bucketBalance, clawbackDue: db.clawbackDue } : null);
  });
  t.mock.method(User, 'updateOne', async (filter, update) => {
    db.log.push(['updateOne', filter, update]);
    const short = Object.entries(filter).some(([k, c]) => c?.$gte !== undefined && db[k] < c.$gte);
    if (String(filter._id) !== AGENCY || short) return { acknowledged: true, matchedCount: 0, modifiedCount: 0 };
    for (const [k, v] of Object.entries(update.$inc || {})) db[k] += v;
    return { acknowledged: true, matchedCount: 1, modifiedCount: 1 };
  });
  t.mock.method(User, 'findByIdAndUpdate', async (id, update, opts) => {
    db.log.push(['findByIdAndUpdate', String(id), update, opts]);
    for (const [k, v] of Object.entries(update.$inc || {})) db[k] += v;
    return { _id: id, bucketBalance: db.bucketBalance, clawbackDue: db.clawbackDue };
  });
  t.mock.method(User, 'findOneAndUpdate', async (filter, update, opts) => {
    db.log.push(['findOneAndUpdate', filter, update, opts]);
    const short = Object.entries(filter).some(([k, c]) => c?.$gte !== undefined && db[k] < c.$gte);
    if (String(filter._id) !== AGENCY || short) return null;
    for (const [k, v] of Object.entries(update.$inc || {})) db[k] += v;
    return { _id: AGENCY, bucketBalance: db.bucketBalance, clawbackDue: db.clawbackDue };
  });
  return db;
}

// ── creditWallet ────────────────────────────────────────────────────

const AFTER = { returnDocument: 'after' };

test('creditWallet: no debt → all of it added with one $inc', async (t) => {
  const db = stubAgency(t, { bucketBalance: 100 });
  assert.deepEqual(await s.creditWallet(AGENCY, 500), { repaid: 0, added: 500, bucketBalance: 600 });
  assert.deepEqual(db.log, [['findOneAndUpdate', { _id: AGENCY }, { $inc: { bucketBalance: 500 } }, AFTER]]);
});

test('creditWallet: debt 300, credit 500 → 300 repays the debt, 200 added, both in ONE conditional write', async (t) => {
  const db = stubAgency(t, { bucketBalance: 0, clawbackDue: 300 });
  assert.deepEqual(await s.creditWallet(AGENCY, 500), { repaid: 300, added: 200, bucketBalance: 200 });
  assert.deepEqual(db.log, [[
    'findOneAndUpdate',
    { _id: AGENCY, clawbackDue: { $gte: 300 } },
    { $inc: { bucketBalance: 200, clawbackDue: -300 } },
    AFTER,
  ]]);
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [200, 0]);
});

test('creditWallet: debt bigger than the credit → all of it repays the debt, the wallet does not move', async (t) => {
  const db = stubAgency(t, { bucketBalance: 40, clawbackDue: 800 });
  assert.deepEqual(await s.creditWallet(AGENCY, 500), { repaid: 500, added: 0, bucketBalance: 40 });
  assert.deepEqual(db.log.map((l) => l[2]), [{ $inc: { bucketBalance: 0, clawbackDue: -500 } }]);
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [40, 300]);
});

test('creditWallet: repayDebt false (money not confirmed by admin) → a plain credit, the debt is not read or touched', async (t) => {
  const db = stubAgency(t, { bucketBalance: 100, clawbackDue: 300 });
  assert.deepEqual(await s.creditWallet(AGENCY, 500, { repayDebt: false }), { repaid: 0, added: 500, bucketBalance: 600 });
  assert.equal(db.reads, 0);
  assert.deepEqual(db.log, [['findOneAndUpdate', { _id: AGENCY }, { $inc: { bucketBalance: 500 } }, AFTER]]);
  assert.equal(db.clawbackDue, 300);
});

test('creditWallet: a debit only goes out while the wallet holds it (conditional $inc)', async (t) => {
  const db = stubAgency(t, { bucketBalance: 1000, clawbackDue: 150 });
  assert.deepEqual(await s.creditWallet(AGENCY, 0, { debit: 300 }), { repaid: 0, added: 0, bucketBalance: 700 });
  assert.deepEqual(db.log, [['findOneAndUpdate', { _id: AGENCY, bucketBalance: { $gte: 300 } }, { $inc: { bucketBalance: -300 } }, AFTER]]);
  assert.equal(db.reads, 0, 'nothing coming in: the debt is not read');
  assert.equal(db.clawbackDue, 150);
});

test('creditWallet: the wallet does not hold the debit → null, nothing written, never negative', async (t) => {
  for (const bucketBalance of [299, 0, -50]) {
    const db = stubAgency(t, { bucketBalance, clawbackDue: 150 });
    assert.equal(await s.creditWallet(AGENCY, 0, { debit: 300 }), null);
    assert.equal(await s.creditWallet(AGENCY, 200, { debit: 300 }), null, 'a credit in the same write does not lift the condition');
    assert.deepEqual([db.bucketBalance, db.clawbackDue], [bucketBalance, 150]);
  }
});

test('creditWallet: a debit with a credit that repays debt → one write with both conditions', async (t) => {
  const db = stubAgency(t, { bucketBalance: 1000, clawbackDue: 150 });
  assert.deepEqual(await s.creditWallet(AGENCY, 200, { debit: 300 }), { repaid: 150, added: 50, bucketBalance: 750 });
  assert.deepEqual(db.log, [[
    'findOneAndUpdate',
    { _id: AGENCY, clawbackDue: { $gte: 150 }, bucketBalance: { $gte: 300 } },
    { $inc: { bucketBalance: -250, clawbackDue: -150 } },
    AFTER,
  ]]);
  assert.equal(db.clawbackDue, 0);
});

test('creditWallet: nothing in, nothing out → reads the balance, no write', async (t) => {
  const db = stubAgency(t, { bucketBalance: 70 });
  assert.deepEqual(await s.creditWallet(AGENCY, 0), { repaid: 0, added: 0, bucketBalance: 70 });
  assert.equal(db.log.length, 0);
});

test('creditWallet: the agency is missing → null, nothing written, no debt put back', async (t) => {
  const db = stubAgency(t, { clawbackDue: 300 });
  const OTHER = '0bbbbbbbbbbbbbbbbbbbbbbb';
  assert.equal(await s.creditWallet(OTHER, 500), null);
  assert.equal(await s.creditWallet(OTHER, 0), null);
  assert.equal(db.log.filter((l) => l[0] === 'updateOne').length, 0);
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [0, 300]);
});

test('creditWallet: the debt changed between read and write → re-reads and repays what is there', async (t) => {
  const db = stubAgency(t, { bucketBalance: 0, clawbackDue: 300 });
  const real = User.findOneAndUpdate;
  let first = true;
  t.mock.method(User, 'findOneAndUpdate', async (...args) => {
    if (first) { first = false; db.clawbackDue = 100; } // another credit repaid 200 meanwhile
    return real(...args);
  });
  assert.deepEqual(await s.creditWallet(AGENCY, 500), { repaid: 100, added: 400, bucketBalance: 400 });
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [400, 0]);
});

test('creditWallet: still racing after the retry → credits it all without repaying (the debt waits)', async (t) => {
  const db = stubAgency(t, { bucketBalance: 0, clawbackDue: 300 });
  const real = User.findOneAndUpdate;
  t.mock.method(User, 'findOneAndUpdate', async (filter, ...rest) => {
    if (filter.clawbackDue) return null; // the debt keeps changing
    return real(filter, ...rest);
  });
  assert.deepEqual(await s.creditWallet(AGENCY, 500), { repaid: 0, added: 500, bucketBalance: 500 });
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [500, 300]);
});

test('creditWallet: the write throws → the error is thrown and nothing is put back by hand (one write, both or neither)', async (t) => {
  const db = stubAgency(t, { clawbackDue: 300 });
  t.mock.method(User, 'findOneAndUpdate', async () => { throw new Error('write failed'); });
  await assert.rejects(() => s.creditWallet(AGENCY, 500), /write failed/);
  assert.equal(db.log.filter((l) => l[0] === 'updateOne').length, 0, 'no separate debt write to undo');
  assert.equal(db.clawbackDue, 300);
});

// ── takeFromWallet ──────────────────────────────────────────────────

test('takeFromWallet: wallet covers it all → takes what is owed, conditional $inc', async (t) => {
  const db = stubAgency(t, { bucketBalance: 1000 });
  assert.equal(await s.takeFromWallet(AGENCY, 300), 300);
  assert.deepEqual(db.log, [['updateOne', { _id: AGENCY, bucketBalance: { $gte: 300 } }, { $inc: { bucketBalance: -300 } }]]);
  assert.equal(db.bucketBalance, 700);
});

test('takeFromWallet: wallet smaller than the debt → takes the balance, wallet at 0', async (t) => {
  const db = stubAgency(t, { bucketBalance: 120 });
  assert.equal(await s.takeFromWallet(AGENCY, 300), 120);
  assert.equal(db.bucketBalance, 0);
});

test('takeFromWallet: wallet at 0 or below → takes nothing, no write, never negative', async (t) => {
  for (const bucketBalance of [0, -50]) {
    const db = stubAgency(t, { bucketBalance });
    assert.equal(await s.takeFromWallet(AGENCY, 300), 0);
    assert.equal(db.log.length, 0);
    assert.equal(db.bucketBalance, bucketBalance);
  }
  const db = stubAgency(t, { bucketBalance: 500 });
  assert.equal(await s.takeFromWallet(AGENCY, 0), 0);
  assert.equal(await s.takeFromWallet(null, 300), 0);
  assert.equal(db.reads, 0);
});

test('takeFromWallet: the wallet changed between read and write → re-reads once and takes what is there', async (t) => {
  const db = stubAgency(t, { bucketBalance: 500 });
  const real = User.updateOne;
  let first = true;
  t.mock.method(User, 'updateOne', async (...args) => {
    if (first) { first = false; db.bucketBalance = 100; } // a bucket payment lands between our read and write
    return real(...args);
  });
  assert.equal(await s.takeFromWallet(AGENCY, 300), 100);
  assert.equal(db.bucketBalance, 0);
});

test('takeFromWallet: still racing after the retry → takes nothing (it stays as debt)', async (t) => {
  stubAgency(t, { bucketBalance: 500 });
  t.mock.method(User, 'updateOne', async () => ({ acknowledged: true, matchedCount: 0 }));
  assert.equal(await s.takeFromWallet(AGENCY, 300), 0);
});

test('walletCover: min of a positive balance and what is owed', () => {
  assert.equal(s.walletCover(500, 100), 100);
  assert.equal(s.walletCover(60, 100), 60);
  assert.equal(s.walletCover(0, 100), 0);
  assert.equal(s.walletCover(-300, 100), 0);
  assert.equal(s.walletCover(undefined, 100), 0);
  assert.equal(s.walletCover(500, 0), 0);
});

test('clawbackDebtNote: wallet history wording', () => {
  assert.equal(s.clawbackDebtNote(1250), 'AED 1,250 used for clawback debt');
});

// ── Wallet top-up approval (BucketRequest) ──────────────────────────

// The request in the DB: findOneAndUpdate applies the `status: 'pending'`
// condition the way MongoDB would (a second approval does not match).
// `coordinator`: the agency has an active Coordinator (createAndEmit copies to it unless noCoordinatorCopy).
const COORD = '7aaaaaaaaaaaaaaaaaaaaaa7';
function stubApproval(t, { amount, wallet, agency = { _id: AGENCY, name: 'Prime' }, coordinator = false }) {
  const db = stubAgency(t, wallet);
  const seen = { db, notifications: [], requestUpdates: [], approvals: [] };
  const request = { _id: 'r1', agency, amount, status: 'pending' };
  seen.request = request;
  t.mock.method(BucketRequest, 'findOneAndUpdate', (filter, update, opts) => {
    seen.approvals.push([filter, update, opts]);
    const hit = filter._id === request._id && request.status === filter.status;
    if (hit) Object.assign(request, update.$set);
    const q = { populate: () => q, then: (ok, ko) => Promise.resolve(hit ? request : null).then(ok, ko) };
    return q;
  });
  t.mock.method(BucketRequest, 'exists', async (f) => (f._id === request._id ? { _id: request._id } : null));
  t.mock.method(BucketRequest, 'updateOne', async (...args) => { seen.requestUpdates.push(args); return { acknowledged: true }; });
  t.mock.method(User, 'find', (f) => chainOf(
    f.role === 'agency' ? (f._id?.$in || []).filter((id) => String(id) === AGENCY).map((_id) => ({ _id }))
      : coordinator && f.employeeType === 'coordinator' ? [{ _id: COORD }]
        : [],
  ));
  t.mock.method(Notification, 'insertMany', async (docs) => { seen.notifications.push(...docs); return docs; });
  return seen;
}

const approve = async () => {
  const res = fakeRes();
  await agencyPayoutCtrl.approveBucketRequest({ user: { _id: ADMIN, role: 'admin' }, params: { id: 'r1' } }, res);
  return res;
};

const reject = async (reason) => {
  const res = fakeRes();
  await agencyPayoutCtrl.rejectBucketRequest({ user: { _id: ADMIN, role: 'admin' }, params: { id: 'r1' }, body: { reason } }, res);
  return res;
};

test('approve top-up: no debt → all of it added, no wallet note', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 100 } });
  const res = await approve();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.equal(seen.db.bucketBalance, 600);
  assert.equal(seen.requestUpdates.length, 0);
  assert.equal(seen.request.walletNote, undefined);
  assert.equal(seen.notifications[0].body, 'AED 500 added to your wallet');
});

test('clawback with an empty wallet, then a top-up: the top-up repays the debt first', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 0 } });
  // The clawback: the agency owes 100, its wallet is empty → all of it is debt.
  const fromWallet = await s.takeFromWallet(AGENCY, 100);
  assert.equal(fromWallet, 0);
  await User.updateOne({ _id: AGENCY }, { $inc: { clawbackDue: 100 - fromWallet } });
  assert.equal(seen.db.clawbackDue, 100);

  const res = await approve();
  assert.equal(res.statusCode, 200, JSON.stringify(res.body));
  assert.deepEqual([seen.db.bucketBalance, seen.db.clawbackDue], [400, 0]);
  assert.equal(seen.request.status, 'approved');
  assert.equal(seen.approvals.length, 1, 'approved before the money moves');
  assert.deepEqual(seen.requestUpdates, [[{ _id: 'r1' }, { $set: { clawbackRepaid: 100, walletNote: 'AED 100 used for clawback debt' } }]]);
  assert.equal(res.body.request.clawbackRepaid, 100);
  assert.equal(res.body.request.walletNote, 'AED 100 used for clawback debt');
  assert.equal(seen.notifications[0].title, 'Wallet Top-Up Approved');
  assert.equal(seen.notifications[0].body, 'AED 400 added to your wallet — AED 100 used for clawback debt');
});

test('approve top-up smaller than the debt: all of it repays the debt, nothing added', async (t) => {
  const seen = stubApproval(t, { amount: 50, wallet: { bucketBalance: 0, clawbackDue: 100 } });
  const res = await approve();
  assert.equal(res.statusCode, 200);
  assert.deepEqual([seen.db.bucketBalance, seen.db.clawbackDue], [0, 50]);
  assert.equal(seen.request.walletNote, 'AED 50 used for clawback debt');
  assert.equal(seen.notifications[0].body, 'AED 50 top-up used for clawback debt');
});

test('approve top-up: two approvals at once → only one matches the pending request, the wallet is credited once', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 100 } });
  const [a, b] = await Promise.all([approve(), approve()]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 400]);
  assert.deepEqual([a, b].find((r) => r.statusCode === 400).body, { message: 'Already reviewed' });
  assert.equal(seen.db.bucketBalance, 600, 'credited once');
  assert.equal(seen.notifications.length, 1);
  const [filter, update] = seen.approvals[0];
  assert.deepEqual(filter, { _id: 'r1', status: 'pending' });
  assert.equal(update.$set.status, 'approved');
  assert.equal(update.$set.reviewedBy, ADMIN);
});

test('approve top-up: an unknown request → 404; one already reviewed → 400, nothing credited', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 100 } });
  const unknown = fakeRes();
  await agencyPayoutCtrl.approveBucketRequest({ user: { _id: ADMIN, role: 'admin' }, params: { id: 'nope' } }, unknown);
  assert.equal(unknown.statusCode, 404);
  seen.request.status = 'rejected';
  const res = await approve();
  assert.equal(res.statusCode, 400);
  assert.equal(seen.db.bucketBalance, 100);
  assert.equal(seen.db.log.length, 0);
});

test('approve top-up: the agency is gone → 404, the request goes back to pending, nothing credited', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 100 }, agency: null });
  const res = await approve();
  assert.equal(res.statusCode, 404);
  assert.equal(seen.db.bucketBalance, 100);
  const [[filter, update]] = seen.requestUpdates;
  assert.equal(filter.status, 'approved');
  assert.deepEqual(update.$set, { status: 'pending' });
});

test('Wallet Top-Up Approved / Rejected: the agency gets it, its Coordinator does not (wallet money, clawback debt)', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 0, clawbackDue: 100 }, coordinator: true });
  const res = await approve();
  assert.equal(res.statusCode, 200);
  assert.deepEqual(seen.notifications.map((n) => [String(n.recipient), n.title]), [[AGENCY, 'Wallet Top-Up Approved']]);

  const rejected = stubApproval(t, { amount: 300, wallet: {}, coordinator: true });
  const rej = await reject();
  assert.equal(rej.statusCode, 200);
  assert.deepEqual(rejected.notifications.map((n) => [String(n.recipient), n.title]), [[AGENCY, 'Wallet Top-Up Rejected']]);
});

// Reject is conditional too (still pending): a second review is refused.
test('reject top-up after it was approved → 400 "Already reviewed", it stays approved, the wallet keeps the credit', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 100 } });
  assert.equal((await approve()).statusCode, 200);
  const res = await reject('wrong receipt');
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'Already reviewed' });
  assert.equal(seen.request.status, 'approved');
  assert.equal(seen.request.rejectionReason, undefined);
  assert.equal(seen.db.bucketBalance, 600);
  assert.deepEqual(seen.notifications.map((n) => n.title), ['Wallet Top-Up Approved']);
});

test('reject top-up twice at once → only one matches the pending request, the other gets "Already reviewed"', async (t) => {
  const seen = stubApproval(t, { amount: 500, wallet: { bucketBalance: 100 } });
  const [a, b] = await Promise.all([reject('blurry receipt'), reject('blurry receipt')]);
  assert.deepEqual([a.statusCode, b.statusCode].sort(), [200, 400]);
  assert.deepEqual([a, b].find((r) => r.statusCode === 400).body, { message: 'Already reviewed' });
  assert.equal([a, b].find((r) => r.statusCode === 200).body.message, 'Rejected');
  const [filter, update] = seen.approvals[0];
  assert.deepEqual(filter, { _id: 'r1', status: 'pending' });
  assert.equal(update.$set.status, 'rejected');
  assert.equal(update.$set.reviewedBy, ADMIN);
  assert.equal(seen.request.rejectionReason, 'blurry receipt');
  assert.equal(seen.notifications.length, 1);
  assert.equal(seen.db.log.length, 0, 'no money moves on a reject');

  const unknown = fakeRes();
  await agencyPayoutCtrl.rejectBucketRequest({ user: { _id: ADMIN, role: 'admin' }, params: { id: 'nope' }, body: {} }, unknown);
  assert.equal(unknown.statusCode, 404);
});

// ── Agency bill payment overage (submitPayout) ──────────────────────

function stubSubmit(t, wallet, grossCommission = 800) {
  const db = stubAgency(t, wallet);
  t.mock.method(User, 'findById', (id) => {
    db.reads += 1;
    return chainOf(User.hydrate({ _id: id, role: 'agency', name: 'Prime', bucketBalance: db.bucketBalance, clawbackDue: db.clawbackDue }));
  });
  t.mock.method(User, 'find', () => chainOf([]));
  const lead = Lead.hydrate({ _id: LEAD_1, agency: AGENCY, agent: AGENCY, customerName: 'C', grossCommission, agencyPaymentStatus: 'pending' });
  t.mock.method(Lead, 'find', () => chainOf([lead]));
  const leadUpdates = [];
  t.mock.method(Lead, 'updateMany', async (...args) => { leadUpdates.push(args); return { matchedCount: 1, modifiedCount: 1 }; });
  const payouts = [];
  t.mock.method(AgencyPayout, 'create', async (doc) => { payouts.push(doc); return doc; });
  t.mock.method(Notification, 'insertMany', async (docs) => docs);
  return { db, payouts, leadUpdates };
}

const submit = async (body) => {
  const res = fakeRes();
  await agencyPayoutCtrl.submitPayout({ user: { _id: AGENCY, role: 'agency' }, body: { leadIds: [LEAD_1], ...body } }, res);
  return res;
};

test('submitPayout: the overage (amount the agency typed, not confirmed) is a plain credit, it never repays clawback debt', async (t) => {
  const { db, payouts } = stubSubmit(t, { bucketBalance: 5000, clawbackDue: 150 });
  // Bill 800: 700 paid + 300 from the bucket → 200 overage.
  const res = await submit({ amountPaid: 700, bucketUsedAmount: 300 });
  assert.equal(res.statusCode, 201, JSON.stringify(res.body));
  assert.deepEqual(db.log.map((l) => l.slice(1, 3)), [
    [{ _id: AGENCY, bucketBalance: { $gte: 300 } }, { $inc: { bucketBalance: -300 } }],
    [{ _id: AGENCY }, { $inc: { bucketBalance: 200 } }],
  ]);
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [4900, 150], 'the debt is untouched');
  assert.equal(res.body.bucketBalance, 4900);
  assert.equal(payouts[0].bucketUsed, 300);
  assert.equal(payouts[0].bucketAdded, 200, 'all of the overage went into the bucket');
  assert.equal(payouts[0].clawbackRepaid, undefined);
  assert.equal(payouts[0].walletNote, undefined);
});

// A commission in % can have more than two decimals, and the app sends the wallet amount as it is.
for (const [why, balance, left] of [
  ['the wallet pays the rounded bill', 5000, 3334.57],
  ['the wallet holds just the bill', 1665.426, 0],
]) {
  test(`submitPayout: a bill of 1,665.426 paid from the wallet is received at once: ${why}`, async (t) => {
    const { db, payouts, leadUpdates } = stubSubmit(t, { bucketBalance: balance }, 1665.426);
    const res = await submit({ amountPaid: 0, bucketUsedAmount: 1665.4260000000002 });
    assert.equal(res.statusCode, 201, JSON.stringify(res.body));
    assert.equal(leadUpdates[0][1].agencyPaymentStatus, 'received', 'not open for a second payment');
    assert.equal(Math.round(db.bucketBalance * 1000) / 1000, left);
    assert.deepEqual([payouts[0].totalSelected, payouts[0].bucketAdded], [1665.43, 0]);
  });
}

test('submitPayout: the wallet no longer holds the bucket used → 400 "Not enough in the wallet", no lead marked, nothing written', async (t) => {
  const { db, payouts, leadUpdates } = stubSubmit(t, { bucketBalance: 300 });
  // The read sees 300; another bucket payment takes 250 before our write.
  const real = User.findOneAndUpdate;
  let first = true;
  t.mock.method(User, 'findOneAndUpdate', async (...args) => {
    if (first) { first = false; db.bucketBalance = 50; }
    return real(...args);
  });
  const res = await submit({ amountPaid: 500, bucketUsedAmount: 300 });
  assert.equal(res.statusCode, 400);
  assert.deepEqual(res.body, { message: 'Not enough in the wallet' });
  assert.equal(db.bucketBalance, 50, 'never negative');
  assert.equal(leadUpdates.length, 0);
  assert.equal(payouts.length, 0);
});

test('submitPayout: the lead write fails after the bucket was taken → the bucket used is put back, error 500', async (t) => {
  const { db, payouts } = stubSubmit(t, { bucketBalance: 1000, clawbackDue: 40 });
  t.mock.method(Lead, 'updateMany', async () => { throw new Error('leads down'); });
  const res = await submit({ amountPaid: 500, bucketUsedAmount: 300 });
  assert.equal(res.statusCode, 500);
  assert.deepEqual([db.bucketBalance, db.clawbackDue], [1000, 40], 'put back as a plain credit, debt untouched');
  assert.equal(payouts.length, 0);
});

// ── Decision 1 in the rules ─────────────────────────────────────────

test('planClawback: invoicePaid makes a pending lead paid (refund, netting); refunded once with received', () => {
  const base = { agent: 'a1', commission: 400, grossCommission: 600, commissionStatus: 'pending', agencyPaymentStatus: 'pending' };
  const ctx = { clawingAgencyId: 'ag1' };
  assert.deepEqual(s.planClawback(base, ctx).agency, { paymentStatus: 'cancelled', refund: 0, netted: 0, owes: 0 });
  assert.deepEqual(s.planClawback(base, { ...ctx, invoicePaid: true }).agency, { paymentStatus: 'refunded', refund: 600, netted: 0, owes: 0 });
  assert.deepEqual(
    s.planClawback({ ...base, agencyPaymentStatus: 'received' }, { ...ctx, invoicePaid: true }).agency,
    { paymentStatus: 'refunded', refund: 600, netted: 0, owes: 0 },
  );
  // Its own lead on a paid invoice: its reward is netted as on any paid lead.
  const own = s.planClawback({ ...base, agent: 'ag1', commissionStatus: 'paid' }, { ...ctx, invoicePaid: true });
  assert.deepEqual(own.agency, { paymentStatus: 'refunded', refund: 200, netted: 400, owes: 0 });
  // An override paid to it is netted too.
  const override = s.planClawback(
    { ...base, agencyOverrideAgency: 'ag1', agencyOverrideAmount: 50, agencyOverrideStatus: 'paid' },
    { ...ctx, invoicePaid: true },
  );
  assert.deepEqual(override.agency, { paymentStatus: 'refunded', refund: 550, netted: 50, owes: 0 });
});

test('paidInvoiceLeadIds: leads on a paid invoice of THEIR agency, as `lead` or in `leads`; nothing asked → no query', async (t) => {
  let filter;
  const find = t.mock.method(Invoice, 'find', (f) => {
    filter = f;
    return chainOf([{ lead: LEAD_1 }, { leads: ['l2', 'not-asked'] }]);
  });
  const paid = await s.paidInvoiceLeadIds([LEAD_1, 'l2', 'l3'], AGENCY);
  assert.deepEqual([...paid].sort(), [LEAD_1, 'l2'].sort());
  assert.equal(filter.status, 'paid');
  assert.equal(filter.agency, AGENCY, 'another agency\'s invoice never counts');
  assert.deepEqual(filter.$or, [{ lead: { $in: [LEAD_1, 'l2', 'l3'] } }, { leads: { $in: [LEAD_1, 'l2', 'l3'] } }]);
  assert.equal((await s.paidInvoiceLeadIds([], AGENCY)).size, 0);
  assert.equal((await s.paidInvoiceLeadIds([LEAD_1], null)).size, 0, 'no agency → nothing counts, no query');
  assert.equal(find.mock.callCount(), 1);
});

test('reason constants and model defaults', () => {
  assert.equal(s.PERIOD_ENDED_MESSAGE, 'The clawback period for this lead has ended');
  assert.equal(s.AWAITING_CONFIRMATION_MESSAGE, 'Wait until admin confirms your payment for this lead');
  assert.equal(new Clawback({}).agencyTakenFromWallet, 0);
  assert.equal(new BucketRequest({}).clawbackRepaid, 0);
  assert.equal(new AgencyPayout({}).clawbackRepaid, 0);
});
