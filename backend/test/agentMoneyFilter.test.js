const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const { hideAgentMoney } = require('../utils/agentMoneyFilter');
const { protect } = require('../middleware/auth.middleware');

// What the bank pays MySilah, and what a partner earns on top of an agent, is
// never sent to an agent, whatever the route. No DB is touched.

const AGENT = { _id: 'dddddddddddddddddddddddd', role: 'agent', isActive: true };
const SUPER = { _id: 'ffffffffffffffffffffffff', role: 'agent', isSuperAgent: true, isActive: true };
const AGENCY = { _id: 'aaaaaaaaaaaaaaaaaaaaaaaa', role: 'agency', isActive: true };

const body = () => ({
  leads: [{
    _id: new mongoose.Types.ObjectId('5aaaaaaaaaaaaaaaaaaaaaa1'),
    commission: 60,
    grossCommission: 850,
    agencyOverrideAmount: 40,
    agencyOverrideAgency: { name: 'ABC' },
    agencyOverrideStatus: 'paid',
    agencyOverridePaidAt: new Date('2026-12-01T00:00:00Z'),
    agencyOverrideClawbackDeducted: 5,
    agencyOverrideTakenBack: 1,
    smallAgency: AGENCY._id,
    smallAgencyRate: { brackets: [{ total: 100, agentAmount: 60 }] },
    slabCounts: true,
    slabBonus: { payout: AGENCY._id, month: '2026-11', extra: 50, takenBack: 0 },
    commissionPaidAt: null,
    createdAt: new Date('2026-12-02T00:00:00Z'),
    cardProduct: { name: 'Card', commissionBrackets: [{ minimumSalary: 5000, receivable: 850, payable: 60, agencyOverride: 40, agencyOverridePct: 0.2 }] },
  }],
});

test('a normal agent gets its own amount only', () => {
  const lead = hideAgentMoney(body(), AGENT).leads[0];
  assert.deepEqual(lead, {
    _id: '5aaaaaaaaaaaaaaaaaaaaaa1',
    commission: 60,
    commissionPaidAt: null,
    createdAt: '2026-12-02T00:00:00.000Z',
    cardProduct: { name: 'Card', commissionBrackets: [{ minimumSalary: 5000, payable: 60 }] },
  });
});

test('a super agent keeps the SA Differ of a product, not the bank commission', () => {
  const lead = hideAgentMoney(body(), SUPER).leads[0];
  assert.deepEqual(lead.cardProduct.commissionBrackets, [{ minimumSalary: 5000, payable: 60, agencyOverride: 40, agencyOverridePct: 0.2 }]);
  for (const k of ['grossCommission', 'agencyOverrideAmount', 'agencyOverrideAgency', 'smallAgencyRate']) assert.ok(!(k in lead), k);
});

test('mongoose documents, lists, null and plain values pass through', () => {
  const lead = Lead.hydrate({ _id: '5aaaaaaaaaaaaaaaaaaaaaa1', customerName: 'Claire', grossCommission: 850, commission: 60 });
  const [out] = hideAgentMoney([lead], AGENT);
  assert.equal(out.customerName, 'Claire');
  assert.equal(out.commission, 60);
  assert.ok(!('grossCommission' in out));
  assert.equal(hideAgentMoney(null, AGENT), null);
  assert.equal(hideAgentMoney(undefined, AGENT), undefined);
  assert.equal(hideAgentMoney('ok', AGENT), 'ok');
});

test('admin and agency answers are not touched', () => {
  const b = body();
  assert.equal(hideAgentMoney(b, AGENCY), b);
  assert.equal(hideAgentMoney(b, { role: 'admin' }), b);
});

test('every protected route filters for an agent, and only for an agent', async (t) => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
  const call = async (user) => {
    t.mock.method(User, 'findById', () => ({ select: async () => user }));
    const sent = [];
    const res = { json: (b) => { sent.push(b); return res; }, status: () => res };
    const req = { headers: { authorization: `Bearer ${jwt.sign({ id: user._id }, process.env.JWT_SECRET)}` } };
    await new Promise((ok) => protect(req, res, ok));
    res.json(body());
    return sent[0].leads[0];
  };
  assert.ok(!('grossCommission' in await call(AGENT)));
  assert.equal((await call(AGENCY)).grossCommission, 850);
});
