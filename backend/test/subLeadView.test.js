const test = require('node:test');
const assert = require('node:assert/strict');
const Lead = require('../models/Lead');
const { redactForSuperAgent } = require('../controllers/superAgent.controller');

// A partner (super agent or small agency) opening its agent's lead gets an
// allowed list of fields: a field nobody allowed stays hidden.

const full = () => ({
  _id: '5aaaaaaaaaaaaaaaaaaaaaa1',
  leadNumber: 'LD-1', referenceNo: 'R1', customerName: 'Claire', phone: '971500000000', email: 'new@x.ae',
  productType: 'credit_card', bank: { name: 'ADCB' }, agency: { name: 'Proc' }, status: 'approved',
  customerSalary: 9000, city: 'Dubai', remarks: 'ok', notes: 'call later',
  agent: { _id: 'dddddddddddddddddddddddd', name: 'Ali', email: 'ali@x.ae', phone: '1' },
  statusHistory: [{ status: 'approved', changedBy: { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', name: 'Staff', email: 'staff@x.ae' } }],
  productHistory: [{ changedBy: { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', name: 'Staff', email: 'staff@x.ae' } }],
  disbursementReceipt: 'RC-77', disbursementReceiptFile: 'receipt.pdf', disbursementReceiptAt: new Date(),
  cpvDone: true, cpvNote: 'done', savingsFundCreditedDone: true,
  customerDetailsHistory: [{ field: 'email', from: 'old@x.ae', to: 'new@x.ae' }],
  leadNotes: [{ text: 'secret' }], documents: [{ filename: 'id.pdf' }],
  commission: 60, grossCommission: 850, commissionStatus: 'pending', agencyPaymentNote: 'bucket',
  smallAgencyRate: { brackets: [{ minimumSalary: 5000, total: 100, agentAmount: 60 }] }, smallAgency: 'x', superAgent: 'x',
  agencyOverrideAmount: 40, agencyOverrideStatus: 'pending',
  somethingNew: 'must stay hidden',
  createdAt: new Date(), updatedAt: new Date(),
  cardProduct: { name: 'Card', cardImage: 'c.png', commissionBrackets: [{ minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40 }] },
});

test('hidden: contact, change history, money, notes, documents and any unknown field', () => {
  const out = redactForSuperAgent(full());
  for (const k of ['phone', 'email', 'customerDetailsHistory', 'leadNotes', 'documents', 'commission', 'grossCommission',
    'commissionStatus', 'agencyPaymentNote', 'smallAgencyRate', 'smallAgency', 'superAgent', 'agencyOverrideAmount',
    'agencyOverrideStatus', 'somethingNew', 'disbursementReceipt', 'disbursementReceiptFile', 'disbursementReceiptAt']) assert.ok(!(k in out), k);
  const text = JSON.stringify(out);
  for (const secret of ['x.ae', '971500000000', '850', 'secret', 'id.pdf']) assert.ok(!text.includes(secret), secret);
});

test('shown: what the lead page shows today, with the partner\'s own share', () => {
  const out = redactForSuperAgent(full());
  for (const k of ['_id', 'leadNumber', 'referenceNo', 'customerName', 'productType', 'bank', 'agency', 'status', 'customerSalary',
    'city', 'remarks', 'notes', 'statusHistory', 'cpvDone', 'cpvNote', 'savingsFundCreditedDone', 'createdAt', 'updatedAt']) assert.ok(k in out, k);
  assert.deepEqual(out.agent, { _id: 'dddddddddddddddddddddddd', name: 'Ali' });
  for (const k of ['statusHistory', 'productHistory']) assert.deepEqual(out[k][0].changedBy, { _id: 'eeeeeeeeeeeeeeeeeeeeeeee', name: 'Staff' }, k);
  assert.equal(out.cardProduct.cardImage, 'c.png');
  assert.deepEqual(out.cardProduct.commissionBrackets, [{ minimumSalary: 5000, agencyOverride: 40 }]);
  assert.equal(out.myCommission, 40);
  assert.equal(out.myCommissionStatus, 'pending');
});

test('a real lead document works too', () => {
  const out = redactForSuperAgent(Lead.hydrate({ ...full(), bank: undefined, agency: undefined, agent: undefined, cardProduct: undefined, smallAgency: undefined, superAgent: undefined }));
  assert.equal(out.customerName, 'Claire');
  assert.ok(!('phone' in out));
});
