const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const CardProduct = require('../models/CardProduct');
const LoanProduct = require('../models/LoanProduct');
const Notification = require('../models/Notification');
const admin = require('../controllers/admin.controller');
const auth = require('../controllers/auth.controller');
const adminRoutes = require('../routes/admin.routes');
const { resolveCommissions } = require('../services/commission.service');

// An admin turns an existing agent into a super agent. Leads already sent keep the
// agent's normal amount, and no lead is written: the list of them is kept on the agent. Users and leads are held in memory. No DB is touched.

const id = (c) => c.repeat(24);
const [AGENT, OLD_SUPER, SUPER, SMALL, PROC, ADMIN_ID, CARD, LOAN] = ['a', '2', '3', '4', '5', '9', 'c', 'd'].map(id);
const [FRIEND, FRIEND_2, FRIEND_TAKEN, FRIEND_AGENCY, FRIEND_OFF, FRIEND_SUPER, FRIEND_WAITING] = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6', 'b7'].map((c) => c.repeat(12));
const ADMIN = { _id: ADMIN_ID, role: 'admin', adminScope: null };
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) c[m] = () => c; return c; };

const matches = (doc, filter) => Object.entries(filter).every(([k, want]) => {
  const have = doc[k] ?? null;
  if (want && typeof want === 'object' && !(want instanceof mongoose.Types.ObjectId)) {
    if ('$in' in want) return want.$in.some((v) => String(v) === String(have));
    if ('$ne' in want) return String(have) !== String(want.$ne);
    throw new Error(`operator not known here: ${Object.keys(want)}`);
  }
  return want === null ? have === null : String(have) === String(want);
});

function world(t, { agent = {}, leads = [] } = {}) {
  const w = { notes: [], rows: {}, leads, writes: 0 };
  const add = (u) => { w.rows[u._id] = { isActive: true, role: 'agent', ...u }; };
  add({ _id: AGENT, name: 'Talha', email: 'a@t.ae', referralCode: 'E58B6528', ...agent });
  add({ _id: OLD_SUPER, name: 'Old Super', isSuperAgent: true, superAgentCode: 'SAOLD' });
  add({ _id: SMALL, name: 'Small', isSuperAgent: true, isSmallAgency: true, superAgentCode: 'SASMALL' });
  add({ _id: PROC, name: 'Proc', role: 'agency' });
  add({ _id: FRIEND, name: 'Friend', referredBy: AGENT });
  add({ _id: FRIEND_2, name: 'Friend 2', referredBy: AGENT });
  add({ _id: FRIEND_TAKEN, name: 'Taken', referredBy: AGENT, superAgent: OLD_SUPER });
  add({ _id: FRIEND_AGENCY, name: 'With agency', referredBy: AGENT, agency: PROC });
  add({ _id: FRIEND_OFF, name: 'Off', referredBy: AGENT, isActive: false });
  add({ _id: FRIEND_SUPER, name: 'Super', referredBy: AGENT, isSuperAgent: true });
  add({ _id: FRIEND_WAITING, name: 'Waiting', referredBy: AGENT, returnToSmallAgency: SMALL });
  const all = (f) => Object.values(w.rows).filter((u) => matches(u, f));
  t.mock.method(User, 'findOne', (f) => chain(all(f)[0] || null));
  t.mock.method(User, 'findById', (i) => chain(w.rows[String(i)] || null));
  t.mock.method(User, 'find', (f) => chain(all(f)));
  t.mock.method(User, 'countDocuments', async (f) => all(f).length);
  t.mock.method(User, 'exists', async (f) => (all(f)[0] ? { _id: all(f)[0]._id } : null));
  t.mock.method(User, 'updateMany', async (f, u) => { const hit = all(f); hit.forEach((x) => Object.assign(x, u.$set)); return { modifiedCount: hit.length }; });
  t.mock.method(User, 'findOneAndUpdate', async (f, u) => { w.writes += 1; const x = all(f)[0]; if (x) Object.assign(x, u.$set); return x || null; });
  t.mock.method(Lead, 'find', (f) => chain(f.status ? w.leads.filter((l) => matches(l, f)) : []));
  for (const write of ['updateMany', 'updateOne', 'findOneAndUpdate', 'findByIdAndUpdate', 'bulkWrite']) {
    t.mock.method(Lead, write, async () => assert.fail('a lead was written'));
  }
  t.mock.method(Notification, 'insertMany', async (docs) => { w.notes.push(...docs); return docs; });
  return w;
}
const run = async (handler, req = {}) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ params: { id: AGENT }, query: {}, body: {}, user: ADMIN, ...req }, res);
  return res;
};
const make = (body) => run(admin.makeSuperAgent, { body });
const noteFor = (w, who) => w.notes.find((n) => String(n.recipient) === who);

// ---- the switch ----

test('an agent becomes a super agent with a code of its own; the referral code stays', async (t) => {
  const w = world(t);
  const r = await make();
  assert.equal(r.code, 200, r.body?.message);
  const a = w.rows[AGENT];
  assert.equal(a.isSuperAgent, true);
  assert.match(a.superAgentCode, /^SA[0-9A-Z]{6}$/);
  assert.equal(r.body.superAgentCode, a.superAgentCode);
  assert.equal(a.referralCode, 'E58B6528');
  assert.ok(!a.isSmallAgency);
});

test('who did it and when is kept, and the agent is told with the code', async (t) => {
  const w = world(t);
  await make();
  const a = w.rows[AGENT];
  assert.equal(String(a.superAgentMadeBy), ADMIN_ID);
  assert.ok(Date.now() - a.superAgentSince.getTime() < 5000);
  assert.ok(noteFor(w, AGENT).body.includes(a.superAgentCode));
});

test('the old partner is left, also a small agency the agent would go back to', async (t) => {
  const w = world(t, { agent: { superAgent: OLD_SUPER, returnToSmallAgency: SMALL } });
  assert.equal((await make()).code, 200);
  assert.equal(w.rows[AGENT].superAgent, null);
  assert.equal(w.rows[AGENT].returnToSmallAgency, null);
});

test('the leads already sent are listed on the agent (drafts are not), and no lead is changed', async (t) => {
  const leads = [
    { _id: id('6'), agent: AGENT, status: 'submitted' }, { _id: id('7'), agent: AGENT, status: 'approved' },
    { _id: id('8'), agent: AGENT, status: 'draft' }, { _id: id('0'), agent: FRIEND, status: 'submitted' },
  ];
  const before = JSON.stringify(leads);
  const w = world(t, { leads });
  assert.equal((await make()).code, 200);
  assert.deepEqual(w.rows[AGENT].leadsBeforeSuperAgent, [id('6'), id('7')]);
  assert.equal(JSON.stringify(leads), before);
});

test('one single write makes the switch, so it is never half done', async (t) => {
  const w = world(t);
  await make();
  assert.equal(w.writes, 1);
  const w2 = world(t);
  t.mock.method(Lead, 'find', () => { throw new Error('db down'); });
  assert.equal((await make()).code, 500);
  assert.deepEqual([w2.writes, !!w2.rows[AGENT].isSuperAgent], [0, false]);
});

for (const [why, agent, message] of [
  ['under a processing agency', { agency: PROC }, /agency/i],
  ['switched off', { isActive: false }, /switch/i],
  ['deleted by its owner', { isActive: false, isDeleted: true }, /deleted/i],
  ['already a super agent', { isSuperAgent: true, superAgentCode: 'SAX' }, /already/i],
  ['a small agency', { isSuperAgent: true, isSmallAgency: true, superAgentCode: 'SAX' }, /small agency/i],
]) {
  test(`refused, and nothing changes: ${why}`, async (t) => {
    const w = world(t, { agent, leads: [{ agent: AGENT, status: 'submitted' }] });
    const before = { ...w.rows[AGENT] };
    const r = await make({ moveInvited: true });
    assert.equal(r.code, 400);
    assert.match(r.body.message, message);
    assert.deepEqual(w.rows[AGENT], before);
    assert.deepEqual([w.writes, w.notes], [0, []]);
    assert.equal(w.rows[FRIEND].superAgent, undefined);
  });
}

test('only the super admin can do it, no other type of admin', () => {
  const route = adminRoutes.stack.find((l) => l.route?.path === '/agents/:id/make-super-agent').route;
  const passes = (adminScope) => {
    const guards = route.stack.slice(0, -1).map((s) => s.handle);
    const res = { status() { return this; }, json() {} };
    return guards.every((guard) => { let next = false; guard({ user: { role: 'admin', adminScope } }, res, () => { next = true; }); return next; });
  };
  assert.deepEqual([null, 'coordinator', 'product', 'leads', 'finance'].map(passes), [true, false, false, false, false]);
});

test('an unknown id is 404', async (t) => {
  world(t);
  assert.equal((await run(admin.makeSuperAgent, { params: { id: id('f') } })).code, 404);
});

test('two admins at the same moment: the second one is refused and moves nobody', async (t) => {
  const w = world(t);
  t.mock.method(User, 'findOneAndUpdate', async () => null);
  const r = await make({ moveInvited: true });
  assert.equal(r.code, 409);
  assert.equal(w.rows[FRIEND].superAgent, undefined);
  assert.equal(w.notes.length, 0);
});

// ---- the friends this agent invited ----

test('invited friends stay where they are, unless the admin ticks the box', async (t) => {
  for (const body of [undefined, {}, { moveInvited: false }, { moveInvited: 'false' }]) {
    const w = world(t);
    const r = await make(body);
    assert.equal(r.body.movedCount, 0);
    assert.equal(w.rows[FRIEND].superAgent, undefined);
    assert.equal(noteFor(w, FRIEND), undefined);
  }
});

test('box ticked: only active friends with no partner move, and they are told', async (t) => {
  const w = world(t);
  const r = await make({ moveInvited: true });
  assert.equal(r.body.movedCount, 2);
  const partner = (who) => (w.rows[who].superAgent ? String(w.rows[who].superAgent) : null);
  assert.deepEqual([FRIEND, FRIEND_2, FRIEND_TAKEN, FRIEND_AGENCY, FRIEND_OFF, FRIEND_SUPER, FRIEND_WAITING].map(partner),
    [AGENT, AGENT, OLD_SUPER, null, null, null, null]);
  assert.ok(noteFor(w, FRIEND).body.includes('Talha'));
  assert.equal(noteFor(w, FRIEND_TAKEN), undefined);
});

test('the agent page gets the number of friends that would move, and why the switch is not possible', async (t) => {
  world(t);
  const ok = (await run(admin.getAgent)).body;
  assert.deepEqual([ok.invitedCount, ok.superAgentBlock], [2, null]);
  world(t, { agent: { agency: PROC } });
  assert.match((await run(admin.getAgent)).body.superAgentBlock, /agency/i);
});

// ---- two people at the same moment ----

test('a friend who joins somebody else at that moment is not moved, counted or told', async (t) => {
  const w = world(t);
  const update = User.updateMany;
  t.mock.method(User, 'updateMany', async (...a) => { w.rows[FRIEND].superAgent ??= OLD_SUPER; return update(...a); });
  const r = await make({ moveInvited: true });
  assert.equal(r.body.movedCount, 1);
  assert.equal(String(w.rows[FRIEND].superAgent), OLD_SUPER);
  assert.equal(noteFor(w, FRIEND), undefined);
  assert.ok(noteFor(w, FRIEND_2));
});

test('switched off while the friends are moved: nobody stays under a switched-off super agent', async (t) => {
  const w = world(t);
  const update = User.updateMany;
  t.mock.method(User, 'updateMany', async (...a) => { w.rows[AGENT].isActive = false; return update(...a); });
  const r = await make({ moveInvited: true });
  assert.equal(r.code, 200);
  assert.deepEqual([r.body.movedCount, w.rows[FRIEND].superAgent, w.rows[FRIEND_2].superAgent], [0, null, null]);
  assert.equal(noteFor(w, FRIEND), undefined);
});

// The other person loaded the account just before the switch: `stale` still says "normal agent".
const loadedBefore = (t, w) => {
  const stale = {
    ...w.rows[AGENT], comparePassword: async () => true,
    save: async function save() {
      if (this.$where && !matches(w.rows[AGENT], this.$where)) throw new mongoose.Error.DocumentNotFoundError(this.$where, 'User');
      const { isActive, isDeleted, superAgent } = this;
      Object.assign(w.rows[AGENT], { isActive, isDeleted, superAgent });
    },
  };
  Object.assign(w.rows[AGENT], { isSuperAgent: true, superAgentCode: 'SANEW', superAgent: null });
  w.rows[FRIEND].superAgent = AGENT;
  const find = User.findOne;
  t.mock.method(User, 'findOne', (f) => (String(f._id) === AGENT ? chain(stale) : find(f)));
  t.mock.method(User, 'findById', () => chain(stale));
};

test('an admin switches the agent off at that moment: the friends are free again', async (t) => {
  const w = world(t);
  loadedBefore(t, w);
  assert.equal((await run(admin.toggleAgentActive)).code, 200);
  assert.deepEqual([w.rows[AGENT].isActive, w.rows[FRIEND].superAgent], [false, null]);
});

test('the agent deletes the account at that moment: the friends are free again', async (t) => {
  const w = world(t);
  loadedBefore(t, w);
  assert.equal((await run(auth.deleteAccount, { user: w.rows[AGENT], body: { password: 'x' } })).code, 200);
  assert.deepEqual([w.rows[AGENT].isDeleted, w.rows[FRIEND].superAgent], [true, null]);
});

test('an admin gives the agent a super agent at that moment: refused, never one under another', async (t) => {
  const w = world(t);
  loadedBefore(t, w);
  const r = await run(admin.updateAgent, { body: { superAgentCode: 'SAOLD' } });
  assert.equal(r.code, 409);
  assert.match(r.body.message, /reload/i);
  assert.equal(w.rows[AGENT].superAgent, null);
});

// ---- the money ----

const LEVELS = [{ minimumSalary: 5000, receivable: 300, payable: 60, agencyOverride: 40 }];
const money = async (t, lead, users) => {
  t.mock.method(User, 'findById', (i) => chain(users[String(i?._id || i)] || null));
  t.mock.method(User, 'exists', async (f) => ((users[String(f._id?._id || f._id)]?.leadsBeforeSuperAgent || []).includes(String(f.leadsBeforeSuperAgent)) ? { _id: 1 } : null));
  t.mock.method(CardProduct, 'findById', () => chain({ commissionBrackets: LEVELS }));
  t.mock.method(LoanProduct, 'findById', () => chain({ commissionBrackets: [{ minimumSalary: 5000, receivable: 3, payable: 1, agencyOverridePct: 0.5 }] }));
  const base = lead.productType === 'loan' ? { loanProduct: LOAN, loanAmount: 100000 } : { productType: 'credit_card', cardProduct: CARD };
  const m = await resolveCommissions({ agent: AGENT, customerSalary: 9000, commissionRuleVersion: 2, ...base, ...lead });
  return [m.payable, m.agencyOverride, m.agencyOverrideAgency && String(m.agencyOverrideAgency)];
};
const [SENT, NEW] = ['6', '7'].map(id);
const NOW_SUPER = {
  [AGENT]: { role: 'agent', isSuperAgent: true, superAgentSince: new Date(), leadsBeforeSuperAgent: [SENT] },
  [SUPER]: { role: 'agent', isSuperAgent: true },
};

test('a lead sent before the switch keeps the normal amount, a new one gets the SA Differ too', async (t) => {
  assert.deepEqual(await money(t, { _id: SENT }, NOW_SUPER), [60, 0, null]);
  assert.deepEqual(await money(t, { _id: NEW }, NOW_SUPER), [100, 0, null]);
  assert.deepEqual(await money(t, {}, NOW_SUPER), [100, 0, null]); // the estimate while it is being sent
  assert.deepEqual(await money(t, { _id: SENT, productType: 'loan' }, NOW_SUPER), [1000, 0, null]);
  assert.deepEqual(await money(t, { _id: NEW, productType: 'loan' }, NOW_SUPER), [1500, 0, null]);
});

test('who signed up as a super agent is paid as before, without an extra lookup', async (t) => {
  assert.deepEqual(await money(t, { _id: SENT, agent: SUPER }, NOW_SUPER), [100, 0, null]);
  assert.equal(User.exists.mock.callCount(), 0);
});

test('the lead\'s agent may be loaded with details', async (t) => {
  assert.deepEqual(await money(t, { _id: SENT, agent: { _id: AGENT, name: 'Talha' } }, NOW_SUPER), [60, 0, null]);
});

test('a lead sent under the old super agent still pays that super agent', async (t) => {
  assert.deepEqual(await money(t, { _id: SENT, superAgent: OLD_SUPER }, NOW_SUPER), [60, 40, OLD_SUPER]);
});

test('an old lead that is given to another super agent pays that one as usual', async (t) => {
  assert.deepEqual(await money(t, { _id: SENT, agent: SUPER }, NOW_SUPER), [100, 0, null]);
});

test('the User model keeps the record of the switch, and never loads the list of leads by itself', () => {
  const u = new User({ superAgentSince: new Date(5), superAgentMadeBy: ADMIN_ID, leadsBeforeSuperAgent: [SENT] });
  assert.deepEqual([u.superAgentSince.getTime(), String(u.superAgentMadeBy), u.leadsBeforeSuperAgent.map(String)], [5, ADMIN_ID, [SENT]]);
  assert.equal(User.schema.path('leadsBeforeSuperAgent').options.select, false);
  // Whole accounts are sent to processing agencies: the admin's id is only for admins.
  assert.equal(User.schema.path('superAgentMadeBy').options.select, false);
});
