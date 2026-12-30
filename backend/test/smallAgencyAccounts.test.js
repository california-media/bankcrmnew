const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const Notification = require('../models/Notification');
const PayoutCorrection = require('../models/PayoutCorrection');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const SmallAgencySlab = require('../models/SmallAgencySlab');
const SlabBonusPayout = require('../models/SlabBonusPayout');
const { accountStateOf, signupPrefill } = require('../utils/uaepassSignup');
const auth = require('../controllers/auth.controller');
const admin = require('../controllers/admin.controller');
const partner = require('../controllers/superAgent.controller');
const EmailSettings = require('../models/EmailSettings');
const WelcomeEmailTemplate = require('../models/WelcomeEmailTemplate');

// A small agency's account: sign-up, approval, switching it off and on, and who
// can join it. Users are held in memory. No DB is touched.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'accounts-test';
const id = (c) => c.repeat(24);
const [SMALL, SMALL_2, SUPER, AGENT, AGENT_2, FREE, PROC, ADMIN_ID] = ['1', '4', '2', 'a', '7', 'b', '3', '9'].map(id);
const ADMIN = { _id: ADMIN_ID, role: 'admin', adminScope: null };
const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) c[m] = () => c; return c; };

const matches = (doc, filter) => Object.entries(filter).every(([k, want]) => {
  if (k === '$or') return want.some((f) => matches(doc, f));
  const have = doc[k] ?? null;
  if (want && typeof want === 'object' && !(want instanceof mongoose.Types.ObjectId)) {
    if ('$in' in want) return want.$in.some((v) => String(v) === String(have));
    if ('$ne' in want) return String(have) !== String(want.$ne);
    if ('$gt' in want) return have > want.$gt;
  }
  return want === null ? have === null : String(have) === String(want);
});

function world(t, users = {}) {
  const w = { notes: [], created: [], rows: {}, leads: [] };
  const add = (u) => { w.rows[u._id] = { isActive: true, save: async function save() { return this; }, comparePassword: async () => true, ...u }; };
  add({ _id: SMALL, role: 'agent', isSuperAgent: true, isSmallAgency: true, name: 'ABC', superAgentCode: 'SASMALL1', email: 's@t.ae' });
  add({ _id: SMALL_2, role: 'agent', isSuperAgent: true, isSmallAgency: true, name: 'XYZ', superAgentCode: 'SASMALL2', email: 's2@t.ae' });
  add({ _id: SUPER, role: 'agent', isSuperAgent: true, name: 'Super', superAgentCode: 'SASUPER1', email: 'sup@t.ae' });
  add({ _id: AGENT, role: 'agent', name: 'Ali', superAgent: SMALL, email: 'a@t.ae' });
  add({ _id: AGENT_2, role: 'agent', name: 'Sara', superAgent: SMALL, email: 'a2@t.ae' });
  add({ _id: FREE, role: 'agent', name: 'Omar', email: 'f@t.ae' });
  add({ _id: PROC, role: 'agency', name: 'Proc', email: 'p@t.ae' });
  for (const [k, v] of Object.entries(users)) Object.assign(w.rows[k], v);
  const all = (f) => Object.values(w.rows).filter((u) => matches(u, f));
  t.mock.method(User, 'findOne', (f) => chain(all(f)[0] || null));
  t.mock.method(User, 'findById', (i) => chain(w.rows[String(i)] || null));
  t.mock.method(User, 'find', (f) => chain(all(f)));
  t.mock.method(User, 'updateMany', async (f, u) => { const hit = all(f); hit.forEach((x) => Object.assign(x, u.$set)); return { modifiedCount: hit.length }; });
  t.mock.method(User, 'findOneAndUpdate', async (f, u) => { const x = all(f)[0]; if (x) Object.assign(x, u.$set); return x || null; });
  t.mock.method(User, 'findOneAndDelete', async (f) => { const x = all(f)[0]; if (x) delete w.rows[x._id]; return x || null; });
  t.mock.method(User, 'deleteOne', async (f) => { all(f).forEach((x) => delete w.rows[x._id]); return {}; });
  t.mock.method(User, 'create', async (d) => { w.created.push(d); return { _id: id('8'), ...d }; });
  t.mock.method(User, 'exists', async (f) => (all(f)[0] ? { _id: 1 } : null));
  t.mock.method(User, 'aggregate', async () => []);
  t.mock.method(Lead, 'aggregate', async () => []);
  t.mock.method(Lead, 'exists', async (f) => (w.leads.find((l) => matches(l, f)) ? { _id: 1 } : null));
  t.mock.method(PayoutCorrection, 'exists', async () => null);
  t.mock.method(SmallAgencyRate, 'deleteMany', async (f) => { w.ratesDeleted = String(f.agency); return {}; });
  t.mock.method(SmallAgencySlab, 'deleteMany', async (f) => { w.slabsDeleted = String(f.agency); return {}; });
  t.mock.method(SlabBonusPayout, 'exists', async () => (w.bonusPaid ? { _id: 1 } : null));
  t.mock.method(Notification, 'insertMany', async (docs) => { w.notes.push(...docs); return docs; });
  return w;
}
const run = async (handler, req) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ params: {}, query: {}, body: {}, user: ADMIN, ...req }, res);
  return res;
};
const PHONE = '971501234567';
const signUp = (body) => run(auth.registerAgency, { body: {
  name: 'Sara Ali', companyName: 'ABC Services', email: 'new@t.ae', phone: PHONE, password: 'secret1', city: 'Dubai',
  phoneVerifyToken: jwt.sign({ purpose: 'phone-verify', phone: PHONE }, process.env.JWT_SECRET), ...body,
} });

// ---- sign-up ----

test('sign-up as a small agency: an agent account with a join code and the company, waiting for approval', async (t) => {
  const w = world(t);
  const r = await signUp({ accountType: 'small_agency', tradeLicense: ' 123 ' });
  assert.equal(r.code, 201, r.body?.message);
  assert.equal(r.body.accountType, 'small_agency');
  const u = w.created[0];
  assert.deepEqual([u.role, u.isSuperAgent, u.isSmallAgency, u.companyName, u.tradeLicense, u.isActive, u.registrationStatus], ['agent', true, true, 'ABC Services', '123', false, 'pending']);
  assert.ok(u.superAgentCode && u.referralCode);
});

test('sign-up as a small agency needs the company name and the name; the trade licence is optional', async (t) => {
  const w = world(t);
  assert.equal((await signUp({ accountType: 'small_agency', companyName: '  ' })).code, 400);
  assert.equal((await signUp({ accountType: 'small_agency', name: '' })).code, 400);
  assert.equal(w.created.length, 0);
  assert.equal((await signUp({ accountType: 'small_agency', tradeLicense: '' })).code, 201);
  assert.equal('tradeLicense' in w.created[0], false);
});

test('an unknown account type is refused; none at all is still an agency (the app sends none)', async (t) => {
  const w = world(t);
  assert.equal((await signUp({ accountType: 'mega_agency' })).code, 400);
  assert.equal(w.created.length, 0);
  for (const accountType of [undefined, 'agency']) {
    assert.equal((await signUp({ accountType })).code, 201);
    assert.equal(w.created.pop().role, 'agency');
  }
  assert.equal((await signUp({ accountType: 'super_agent' })).code, 201);
  const u = w.created.pop();
  assert.deepEqual([u.role, u.isSuperAgent, !!u.isSmallAgency, u.companyName], ['agent', true, false, undefined]);
});

test('UAE PASS sign-up as a small agency: a prefill, never an agent created straight away', () => {
  assert.deepEqual(accountStateOf({ account: 'small_agency' }), { account: 'small_agency' });
  assert.deepEqual(accountStateOf({ account: 'super_agent' }), { account: 'super_agent' });
  assert.deepEqual(accountStateOf({ account: 'admin' }), {});
  const p = signupPrefill({ account: 'small_agency' }, { name: 'S', email: 's@t.ae', sub: 'S1' });
  assert.deepEqual([p.account, p.email], ['small_agency', 's@t.ae']);
});

// ---- admin lists and approval ----

test('small agencies have their own list and their own pending list', async (t) => {
  world(t, { [SMALL_2]: { registrationStatus: 'pending' } });
  t.mock.method(User, 'find', (f) => { const c = chain([]); c.filter = f; world.last = f; return c; });
  await run(admin.listSmallAgencies);
  assert.deepEqual(world.last, { role: 'agent', isSmallAgency: true, registrationStatus: { $ne: 'pending' } });
  await run(admin.listSuperAgents);
  assert.deepEqual(world.last, { role: 'agent', isSuperAgent: true, isSmallAgency: { $ne: true }, registrationStatus: { $ne: 'pending' } });
  await run(admin.listPendingAgencies, { query: { type: 'small' } });
  assert.deepEqual(world.last, { role: 'agent', isSmallAgency: true, registrationStatus: 'pending' });
  await run(admin.listPendingAgencies, { query: { type: 'super' } });
  assert.deepEqual(world.last, { role: 'agent', isSuperAgent: true, isSmallAgency: { $ne: true }, registrationStatus: 'pending' });
});

test('wrong choice at sign-up: admin switches the type while it is pending, not later', async (t) => {
  const w = world(t, { [SMALL_2]: { registrationStatus: 'pending', companyName: 'XYZ' }, [SUPER]: { registrationStatus: 'pending' } });
  let r = await run(admin.setPartnerType, { params: { id: SMALL_2 }, body: { type: 'super_agent' } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.rows[SMALL_2].isSmallAgency, w.rows[SMALL_2].isSuperAgent], [false, true]);
  r = await run(admin.setPartnerType, { params: { id: SUPER }, body: { type: 'small_agency' } });
  assert.equal(r.code, 400); // a small agency is a company: its name is asked for
  r = await run(admin.setPartnerType, { params: { id: SUPER }, body: { type: 'small_agency', companyName: 'Super LLC' } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.rows[SUPER].isSmallAgency, w.rows[SUPER].companyName], [true, 'Super LLC']);
  assert.equal((await run(admin.setPartnerType, { params: { id: SMALL }, body: { type: 'super_agent' } })).code, 404);
  assert.equal((await run(admin.setPartnerType, { params: { id: SUPER }, body: { type: 'admin' } })).code, 400);
});

// ---- off and on ----

const toggle = (who) => run(admin.toggleAgentActive, { params: { id: who } });
const partnerOf = (w, who) => [w.rows[who].superAgent, w.rows[who].returnToSmallAgency].map((x) => (x ? String(x) : null));
const told = (w, who) => w.notes.filter((n) => String(n.recipient) === who).map((n) => n.title);

test('switched off: its agents go to MySilah; switched on: they come back by themselves; both times they are told', async (t) => {
  const w = world(t);
  assert.equal((await toggle(SMALL)).code, 200);
  assert.deepEqual(partnerOf(w, AGENT), [null, SMALL]);
  assert.equal(told(w, AGENT).length, 1);
  assert.equal((await toggle(SMALL)).code, 200);
  assert.deepEqual(partnerOf(w, AGENT), [SMALL, null]);
  assert.deepEqual(partnerOf(w, AGENT_2), [SMALL, null]);
  assert.equal(told(w, AGENT).length, 2);
  assert.deepEqual(told(w, FREE), []);
});

test('an agent who joined someone else meanwhile stays there', async (t) => {
  const w = world(t);
  await toggle(SMALL);
  const r = await run(partner.join, { user: w.rows[AGENT], body: { code: 'SASUPER1' } });
  assert.equal(r.code, 200, r.body?.message);
  await toggle(SMALL);
  assert.deepEqual(partnerOf(w, AGENT), [SUPER, null]);
  assert.deepEqual(partnerOf(w, AGENT_2), [SMALL, null]);
});

test('an agent who got a processing agency from admin meanwhile stays out', async (t) => {
  const w = world(t);
  await toggle(SMALL);
  await run(admin.updateAgent, { params: { id: AGENT_2 }, body: { agency: PROC } });
  await toggle(SMALL);
  assert.deepEqual(partnerOf(w, AGENT_2), [null, null]);
  assert.deepEqual(partnerOf(w, AGENT), [SMALL, null]);
});

test('saving an agent\'s other details while the small agency is off keeps the way back', async (t) => {
  const w = world(t);
  await toggle(SMALL);
  await run(admin.updateAgent, { params: { id: AGENT }, body: { name: 'Ali B', phone: '1', superAgentCode: '' } }); // as the edit form sends it
  await toggle(SMALL);
  assert.deepEqual(partnerOf(w, AGENT), [SMALL, null]);
});

test('an agent who deleted the account does not come back', async (t) => {
  const w = world(t);
  await toggle(SMALL);
  Object.assign(w.rows[AGENT], { isDeleted: true, isActive: false });
  await toggle(SMALL);
  assert.equal(partnerOf(w, AGENT)[0], null);
});

test('a super agent switched off: as before, its agents do not come back', async (t) => {
  const w = world(t, { [AGENT]: { superAgent: SUPER } });
  await toggle(SUPER);
  assert.deepEqual(partnerOf(w, AGENT), [null, null]);
  await toggle(SUPER);
  assert.deepEqual(partnerOf(w, AGENT), [null, null]);
  assert.deepEqual(w.notes, []);
});

test('rejected at sign-up, switched on later: that is an approval, never an active account marked rejected', async (t) => {
  const w = world(t, { [SMALL]: { isActive: false, registrationStatus: 'rejected', referralCode: 'REF1' } });
  t.mock.method(WelcomeEmailTemplate, 'getSingleton', async () => ({ enabled: false }));
  const welcomed = t.mock.method(EmailSettings, 'getSingleton', async () => ({})); // read once for each welcome e-mail
  let r = await run(admin.toggleAgentActive, { params: { id: SMALL } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.rows[SMALL].isActive, w.rows[SMALL].registrationStatus], [true, 'approved']);
  await new Promise(setImmediate); // the welcome is sent on its own, after the answer
  assert.equal(welcomed.mock.callCount(), 1);
  // Off and on again changes nothing more, and no second welcome.
  await run(admin.toggleAgentActive, { params: { id: SMALL } });
  await run(admin.toggleAgentActive, { params: { id: SMALL } });
  await new Promise(setImmediate);
  assert.deepEqual([w.rows[SMALL].registrationStatus, welcomed.mock.callCount()], ['approved', 1]);
});

test('an account its owner deleted cannot be switched on again', async (t) => {
  const w = world(t, { [SMALL]: { isActive: false, isDeleted: true }, [AGENT]: { isActive: false, isDeleted: true } });
  for (const who of [SMALL, AGENT]) {
    const r = await run(admin.toggleAgentActive, { params: { id: who } });
    assert.equal(r.code, 400);
    assert.match(r.body.message, /deleted/i);
    assert.equal(w.rows[who].isActive, false);
  }
});

test('the small agency deletes its own account: its agents go to MySilah for good', async (t) => {
  const w = world(t);
  const r = await run(auth.deleteAccount, { user: w.rows[SMALL], body: { password: 'x' } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(partnerOf(w, AGENT), [null, null]);
  await toggle(SMALL);
  assert.deepEqual(partnerOf(w, AGENT), [null, null]);
});

// ---- deleting ----

for (const [what, prepare] of [
  ['a lead of its own', (w) => w.leads.push({ agent: SMALL })],
  ['a lead of its agent', (w) => w.leads.push({ smallAgency: SMALL })],
  ['a debt', (w) => { w.rows[SMALL].clawbackDue = 5; }],
  ['a paid monthly bonus', (w) => { w.bonusPaid = true; }],
]) {
  test(`admin cannot delete a small agency with ${what}`, async (t) => {
    const w = world(t);
    prepare(w);
    const r = await run(admin.deleteAgent, { params: { id: SMALL } });
    assert.equal(r.code, 400);
    assert.match(r.body.message, /switch it off/i);
    assert.ok(w.rows[SMALL]);
    assert.deepEqual(partnerOf(w, AGENT), [SMALL, null]);
  });
}

test('an unused small agency can be deleted, with its amounts and slabs; its agents go to MySilah', async (t) => {
  const w = world(t);
  assert.equal((await run(admin.deleteAgent, { params: { id: SMALL } })).code, 200);
  assert.equal(w.rows[SMALL], undefined);
  assert.equal(w.ratesDeleted, SMALL);
  assert.equal(w.slabsDeleted, SMALL);
  assert.deepEqual(partnerOf(w, AGENT), [null, null]);
});

test('a normal agent is deleted as before', async (t) => {
  const w = world(t);
  w.leads.push({ agent: FREE });
  assert.equal((await run(admin.deleteAgent, { params: { id: FREE } })).code, 200);
  assert.equal(w.rows[FREE], undefined);
});

// ---- joining ----

test('lookup says which kind of partner the code belongs to', async (t) => {
  const w = world(t);
  const look = async (code) => (await run(partner.lookup, { user: w.rows[FREE], query: { code } })).body;
  w.rows[SMALL].companyName = 'ABC LLC';
  w.rows[SUPER].companyName = 'Not for the page';
  assert.deepEqual(await look('sasmall1'), { name: 'ABC', companyName: 'ABC LLC', superAgentCode: 'SASMALL1', partnerType: 'small_agency' });
  assert.deepEqual(await look('SASUPER1'), { name: 'Super', superAgentCode: 'SASUPER1', partnerType: 'super_agent' });
});

test('an old app shows a wrong promise, so it cannot join a small agency; a new one can', async (t) => {
  const w = world(t);
  w.rows[SMALL].companyName = 'ABC LLC';
  let r = await run(partner.join, { user: w.rows[FREE], body: { code: 'SASMALL1' } });
  assert.equal(r.code, 400);
  assert.match(r.body.message, /update the app or use the website/i);
  assert.equal(w.rows[FREE].superAgent ?? null, null);
  r = await run(partner.join, { user: w.rows[FREE], body: { code: 'SASMALL1', partnerType: 'small_agency' } });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(r.body.superAgent, { _id: SMALL, name: 'ABC', companyName: 'ABC LLC', superAgentCode: 'SASMALL1', isSmallAgency: true });
});

test('joining a super agent works from every version, as before', async (t) => {
  const w = world(t);
  assert.equal((await run(partner.join, { user: w.rows[FREE], body: { code: 'SASUPER1' } })).code, 200);
  assert.equal(String(w.rows[FREE].superAgent), SUPER);
});

test('a wrong code: every message names both kinds of partner, the code can be of either', async (t) => {
  const w = world(t);
  const both = /super agent or small agency/;
  const refused = async (what, call) => {
    const r = await call;
    assert.ok(r.code >= 400, what);
    assert.match(r.body.message, both, what);
  };
  await refused('look up a wrong code', run(partner.lookup, { user: w.rows[FREE], query: { code: 'NOPE' } }));
  await refused('look up without a code', run(partner.lookup, { user: w.rows[FREE], query: {} }));
  await refused('join with a wrong code', run(partner.join, { user: w.rows[FREE], body: { code: 'NOPE' } }));
  await refused('join without a code', run(partner.join, { user: w.rows[FREE], body: {} }));
  await refused('already with one', run(partner.join, { user: w.rows[AGENT], body: { code: 'SASUPER1' } }));
  await refused('admin sets a wrong code', run(admin.updateAgent, { params: { id: FREE }, body: { superAgentCode: 'NOPE' } }));
  await refused('admin adds an agent with a wrong code', run(admin.createAgent, { body: { name: 'N', email: 'n@t.ae', password: 'secret1', superAgentCode: 'NOPE' } }));
  await refused('sign-up with a wrong code', run(auth.registerAgent, { body: {
    name: 'N', email: 'n@t.ae', phone: PHONE, password: 'secret1', superAgentCode: 'NOPE',
    phoneVerifyToken: jwt.sign({ purpose: 'phone-verify', phone: PHONE }, process.env.JWT_SECRET),
  } }));
  assert.equal(w.created.length, 0);
});

test('a small agency cannot join another partner', async (t) => {
  const w = world(t);
  assert.equal((await run(partner.join, { user: w.rows[SMALL], body: { code: 'SASMALL2', partnerType: 'small_agency' } })).code, 400);
  assert.equal((await run(admin.updateAgent, { params: { id: SMALL }, body: { superAgentCode: 'SASUPER1' } })).code, 400);
});

test('a small agency is never put under a processing agency', async (t) => {
  const w = world(t);
  const r = await run(admin.updateAgent, { params: { id: SMALL }, body: { name: 'New', agency: PROC } });
  assert.equal(r.code, 400);
  assert.match(r.body.message, /small agency/i);
  assert.equal(w.rows[SMALL].agency, undefined);
  assert.equal((await run(admin.updateAgent, { params: { id: SMALL }, body: { name: 'New', agency: '' } })).code, 200, 'an empty field is fine');
});

test('admin cannot put one agent under a processing agency and a small agency', async (t) => {
  const w = world(t, { [FREE]: { agency: PROC } });
  let r = await run(admin.updateAgent, { params: { id: AGENT }, body: { agency: PROC } });
  assert.equal(r.code, 400);
  assert.match(r.body.message, /only one/i);
  r = await run(admin.updateAgent, { params: { id: FREE }, body: { superAgentCode: 'SASMALL1' } });
  assert.equal(r.code, 400);
  r = await run(admin.updateAgent, { params: { id: FREE }, body: { superAgentCode: 'SASMALL1', agency: '' } });
  assert.equal(r.code, 200, r.body?.message);
  assert.equal(String(w.rows[FREE].superAgent), SMALL);
  // Under a super agent it is allowed, as before.
  r = await run(admin.updateAgent, { params: { id: FREE }, body: { superAgentCode: 'SASUPER1', agency: PROC } });
  assert.equal(r.code, 200, r.body?.message);
});

test('sign-in and profile say it is a small agency', async (t) => {
  const w = world(t, { [SMALL]: { password: 'x', companyName: 'ABC LLC', canSetAgentRates: true } });
  const me = (await run(auth.getProfile, { user: w.rows[SMALL] })).body.user;
  assert.deepEqual([me.isSmallAgency, me.canSetAgentRates, me.companyName], [true, true, 'ABC LLC']);
  const signedIn = (await run(auth.login, { body: { email: 's@t.ae', password: 'x' } })).body.user;
  assert.deepEqual([signedIn.isSmallAgency, signedIn.canSetAgentRates], [true, true]);
});
