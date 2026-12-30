const test = require('node:test');
const assert = require('node:assert/strict');
const EmployeeStatus = require('../models/EmployeeStatus');
const Lead = require('../models/Lead');
const Notification = require('../models/Notification');
const PushDevice = require('../models/PushDevice');
const User = require('../models/User');
const ctrl = require('../controllers/employeeStatus.controller');
const { runCleanup, withoutName } = require('../scripts/hideNamesInAgentNotifications');

// User request 2026-12-29: agents work with MySilah, so a "Status Updated"
// notification must never tell them which agency (or who) changed the lead.
// No DB is touched: model statics/methods are stubbed per test.

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const COORDINATOR = 'cccccccccccccccccccccccc';
const AGENT = 'dddddddddddddddddddddddd';
const ADMIN = 'eeeeeeeeeeeeeeeeeeeeeeee';
const STATUS = '1111111111111111111111aa';
const LEAD = '555555555555555555555555';

const chain = (value) => ({ select: () => ({ lean: async () => value }), lean: async () => value });
const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};

async function changeStatus(t, user) {
  const lead = Lead.hydrate({ _id: LEAD, leadNumber: 'LD-1', customerName: 'Test Customer', agency: AGENCY, agent: AGENT, statusHistory: [] });
  t.mock.method(lead, 'save', async () => lead);
  t.mock.method(lead, 'populate', async () => {
    Object.defineProperty(lead, 'employeeStatus', { value: { label: 'In Process' }, configurable: true });
    return lead;
  });
  t.mock.method(Lead, 'findById', async () => lead);
  t.mock.method(Lead, 'findOne', async () => lead);
  t.mock.method(EmployeeStatus, 'findOne', async () => ({ _id: STATUS, label: 'In Process' }));
  t.mock.method(User, 'find', (q) => {
    if (q.role === 'admin') return chain([{ _id: ADMIN }]);
    if (q.role === 'agency') return chain(q._id.$in.includes(AGENCY) ? [{ _id: AGENCY }] : []);
    return chain([{ _id: COORDINATOR }]);
  });
  t.mock.method(PushDevice, 'find', () => chain([]));
  const saved = [];
  t.mock.method(Notification, 'insertMany', async (docs) => { saved.push(...docs); return docs.map((d, i) => ({ _id: `n${i}`, ...d })); });
  const res = fakeRes();
  await ctrl.setOnLead({ params: { id: LEAD }, body: { employeeStatusId: STATUS }, user }, res);
  assert.equal(res.statusCode, 200);
  return Object.fromEntries(saved.map((d) => [d.recipient, d.body]));
}

test('the agent sees the status only; admin and Coordinator still see the agency', async (t) => {
  const bodies = await changeStatus(t, { _id: AGENCY, role: 'agency', name: 'CreditMarket.ae' });
  assert.deepEqual(bodies, {
    [AGENT]: 'Test Customer — In Process',
    [ADMIN]: 'Test Customer — In Process by CreditMarket.ae',
    [COORDINATOR]: 'Test Customer — In Process by CreditMarket.ae',
  });
});

test('the agent does not see "Staff" or an admin name either', async (t) => {
  const staff = await changeStatus(t, { _id: COORDINATOR, role: 'employee', employeeType: 'coordinator', agency: AGENCY, name: 'Omar' });
  assert.equal(staff[AGENT], 'Test Customer — In Process');
  assert.equal(staff[AGENCY], 'Test Customer — In Process by Staff');
  const admin = await changeStatus(t, { _id: ADMIN, role: 'admin', name: 'Admin One' });
  assert.equal(admin[AGENT], 'Test Customer — In Process');
});

test('withoutName removes a known name at the end only', () => {
  const names = ['Staff', 'CreditMarket.ae', 'Market.ae'];
  assert.equal(withoutName('Ali — In Process by CreditMarket.ae', names), 'Ali — In Process');
  assert.equal(withoutName('Ali — Rejected by bank by Staff', names), 'Ali — Rejected by bank');
  assert.equal(withoutName('Ali — Rejected by bank', names), null);
  assert.equal(withoutName('Ali — In Process', names), null);
});

test('cleanup: only agents, dry run writes nothing, unknown names are reported', async () => {
  const docs = [
    { _id: 'a', body: 'Ali — In Process by CreditMarket.ae' },
    { _id: 'b', body: 'Sara — Approved by Old Agency Name' },
  ];
  const writes = [];
  const queries = [];
  const deps = {
    User: { find: (q) => { queries.push(q); return chain(q.role === 'agent' ? [{ _id: AGENT }] : [{ name: 'CreditMarket.ae', email: 'x@y.ae' }]); } },
    Notification: {
      find: (q) => { queries.push(q); return chain(docs); },
      bulkWrite: async (ops, opts) => { writes.push({ ops, opts }); return { modifiedCount: ops.length }; },
    },
    log: () => {},
  };
  assert.deepEqual(await runCleanup({ ...deps, dryRun: true }), { found: 1, updated: 0, unknown: 1 });
  assert.equal(writes.length, 0);
  assert.deepEqual(await runCleanup({ ...deps, dryRun: false }), { found: 1, updated: 1, unknown: 1 });
  assert.deepEqual(writes[0].ops, [{ updateOne: { filter: { _id: 'a', body: docs[0].body }, update: { $set: { body: 'Ali — In Process' } }, timestamps: false } }]);
  const q = queries.find((x) => x.type);
  assert.equal(q.type, 'employee_status_updated');
  assert.deepEqual(q.recipient, { $in: [AGENT] });
});
