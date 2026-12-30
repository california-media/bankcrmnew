const test = require('node:test');
const assert = require('node:assert/strict');
const XLSX = require('xlsx');
const Lead = require('../models/Lead');
const User = require('../models/User');
const Notification = require('../models/Notification');
const ctrl = require('../controllers/lead.controller');

// Bulk import: the "Notes" column adds a note to the lead's Notes list.
// No DB is touched: model statics/methods are stubbed per test.

const AGENCY = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const AGENT = 'dddddddddddddddddddddddd';
const COORDINATOR = { _id: 'cccccccccccccccccccccccc', role: 'employee', employeeType: 'coordinator', agency: AGENCY, name: 'Cora' };
const ADMIN = { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', role: 'admin', name: 'Admin' };

const fakeRes = () => {
  const r = { statusCode: 200, body: undefined };
  r.status = (c) => { r.statusCode = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
};
const xlsxFile = (rows) => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Leads');
  return { buffer: XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) };
};
const OLD_NOTE = { _id: '777777777777777777777777', text: 'Called the customer', author: AGENT, authorRole: 'agent', createdAt: new Date('2026-12-01T10:00:00Z') };
const leadDoc = (extra = {}) => Lead.hydrate({
  _id: '555555555555555555555555', leadNumber: 'LD-1', customerName: 'Claire', phone: '971523986818',
  agency: AGENCY, agent: AGENT, status: 'submitted', commissionStatus: 'none', statusHistory: [], leadNotes: [OLD_NOTE], ...extra,
});

function stubDb(t, lead) {
  const saved = [];
  t.mock.method(Lead, 'findOne', async (q) => (q.leadNumber === lead?.leadNumber ? lead : null));
  t.mock.method(Lead.prototype, 'save', async function save() { saved.push(this); return this; });
  t.mock.method(User, 'find', () => { const c = { select: () => c, lean: async () => [] }; return c; });
  t.mock.method(User, 'findByIdAndUpdate', async () => ({ leadCount: 1 }));
  t.mock.method(Notification, 'insertMany', async (docs) => docs);
  return saved;
}
const runImport = async (user, rows) => {
  const res = fakeRes();
  await ctrl.importLeads({ user, file: xlsxFile(rows) }, res);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(res.body.failed, []);
  return res.body;
};
const notes = (lead) => lead.leadNotes.map((n) => [n.text, String(n.author), n.authorRole]);

test('Coordinator import: Notes is added to the list with their name, older notes stay', async (t) => {
  const lead = leadDoc();
  const saved = stubDb(t, lead);
  const body = await runImport(COORDINATOR, [{ 'Lead No': 'LD-1', Notes: '  Salary slip received ', Remarks: 'Hot lead' }]);
  assert.equal(body.updated, 1);
  assert.equal(saved.length, 1);
  assert.deepEqual(notes(lead), [
    ['Called the customer', AGENT, 'agent'],
    ['Salary slip received', COORDINATOR._id, 'employee'],
  ]);
  assert.ok(lead.leadNotes[1].createdAt instanceof Date);
  assert.equal(lead.remarks, 'Hot lead');
});

test('an empty Notes cell, or no Notes column, changes nothing', async (t) => {
  const lead = leadDoc();
  stubDb(t, lead);
  await runImport(COORDINATOR, [{ 'Lead No': 'LD-1', Notes: '   ' }, { 'Lead No': 'LD-1', Remarks: 'Hot lead' }]);
  assert.deepEqual(notes(lead), [['Called the customer', AGENT, 'agent']]);
});

test('the same file imported twice does not add the note twice', async (t) => {
  const lead = leadDoc();
  stubDb(t, lead);
  const file = [{ 'Lead No': 'LD-1', Notes: 'Salary slip received' }];
  await runImport(COORDINATOR, file);
  await runImport(COORDINATOR, file);
  assert.equal(lead.leadNotes.length, 2);
});

test('a number typed in Notes is saved as text', async (t) => {
  const lead = leadDoc({ leadNotes: [] });
  stubDb(t, lead);
  await runImport(ADMIN, [{ 'Lead No': 'LD-1', Notes: 12345 }]);
  assert.deepEqual(notes(lead), [['12345', ADMIN._id, 'admin']]);
});

test('a new lead made by import gets its note too', async (t) => {
  const saved = stubDb(t, null);
  const body = await runImport(COORDINATOR, [{ 'Customer Name': 'Omar', Phone: '971501234567', Notes: 'Walk-in customer' }]);
  assert.equal(body.created, 1);
  assert.deepEqual(notes(saved[0]), [['Walk-in customer', COORDINATOR._id, 'employee']]);
});
