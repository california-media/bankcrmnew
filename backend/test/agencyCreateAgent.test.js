delete process.env.WABA_API_KEY; // without it no WhatsApp message can leave
const test = require('node:test');
const assert = require('node:assert/strict');
const nodemailer = require('nodemailer');
const User = require('../models/User');
const EmailSettings = require('../models/EmailSettings');
const WelcomeEmailTemplate = require('../models/WelcomeEmailTemplate');
const auth = require('../controllers/auth.controller');
const agencyAgents = require('../controllers/agent.controller');
const admin = require('../controllers/admin.controller');
const { inactiveMessage } = require('../utils/superAgent');
const router = require('../routes/smallAgency.routes');
const { encrypt } = require('../utils/secretBox');

// A small agency's owner creates an agent: the agent sets the password with a link
// from an email, so the agency never knows it. Users are held in memory, no email leaves.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'create-agent-test';
process.env.CLIENT_URL = 'https://portal.test';
const id = (c) => c.repeat(24);
const [SMALL, SUPER, FREE, PROC] = ['1', '2', 'b', '3'].map(id);
const DAY = 24 * 60 * 60 * 1000;

const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) c[m] = () => c; return c; };
// Like the database: an operator in a filter works, so a token that is not text would match.
const matches = (doc, filter) => Object.entries(filter).every(([k, want]) => {
  const have = doc[k] ?? null;
  if (want && typeof want === 'object' && !(want instanceof Date) && !want._bsontype) {
    if ('$ne' in want) return String(have) !== String(want.$ne);
    if ('$gt' in want) return have > want.$gt;
    throw new Error(`the fake database does not know ${JSON.stringify(want)}`);
  }
  return want === null ? have === null : String(have) === String(want);
});

let settings = 0; // new settings every time: a mailer kept from an earlier test is never used
function world(t, users = {}) {
  const w = { rows: {}, mails: [], saves: 0, nextId: 0 };
  const add = (u) => { w.rows[u._id] = { isActive: true, save: async function save() { w.saves += 1; return this; }, toObject() { const { save, toObject, ...o } = this; return o; }, ...u }; return w.rows[u._id]; };
  add({ _id: SMALL, role: 'agent', isSuperAgent: true, isSmallAgency: true, name: 'Sara', companyName: 'ABC <b>LLC</b>', superAgentCode: 'SASMALL1', email: 's@t.ae' });
  add({ _id: SUPER, role: 'agent', isSuperAgent: true, name: 'Super', email: 'sup@t.ae' });
  add({ _id: FREE, role: 'agent', name: 'Omar', email: 'f@t.ae' });
  add({ _id: PROC, role: 'agency', name: 'Proc', email: 'p@t.ae' });
  for (const [k, v] of Object.entries(users)) Object.assign(w.rows[k], v);
  const all = (f) => Object.values(w.rows).filter((u) => matches(u, f));
  t.mock.method(User, 'findOne', (f) => chain(all(f)[0] || null));
  t.mock.method(User, 'findById', (i) => chain(w.rows[String(i)] || null));
  t.mock.method(User, 'find', (f) => chain(all(f)));
  t.mock.method(User, 'create', async (d) => {
    if (Object.values(w.rows).some((u) => u.email === d.email)) throw Object.assign(new Error('E11000 duplicate key'), { code: 11000, keyPattern: { email: 1 } });
    w.nextId += 1;
    return add({ _id: String(w.nextId).padStart(24, 'e'), ...d });
  });
  t.mock.method(EmailSettings, 'getSingleton', async () => ({ _id: `s${settings += 1}`, updatedAt: new Date(), host: 'mail.test', user: 'u@t.ae', passEncrypted: w.noMailer ? '' : encrypt('x') }));
  t.mock.method(WelcomeEmailTemplate, 'getSingleton', async () => ({ enabled: false }));
  t.mock.method(nodemailer, 'createTransport', () => ({ sendMail: async (m) => { if (w.mailDown) throw new Error('mail server down'); w.mails.push(m); } }));
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  return w;
}
const response = () => ({ code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() {}, on() {} });
const run = async (handler, req) => { const res = response(); await handler({ params: {}, query: {}, body: {}, ...req }, res); return res; };
// Through the real route with its guards and its limit.
let lastOwner = 0;
const create = async (user, body) => {
  const res = response();
  const layer = router.stack.find((l) => l.route?.path === '/mine/agents' && l.route.methods.post);
  assert.ok(layer, 'the route is there');
  for (const { handle } of layer.route.stack) {
    let next = false;
    await handle({ params: {}, query: {}, body, user, ip: `10.0.${lastOwner}.1` }, res, () => { next = true; });
    if (!next) break;
  }
  return res;
};
const NEW = { name: ' Mona Ali ', email: ' Mona@T.ae ', phone: '050 123 4567' };
const created = (w) => Object.values(w.rows).find((u) => u.email === 'mona@t.ae');
const linkIn = (mail) => mail.html.match(/set-password\?token=([0-9a-f]{64})/)[1];

test('the owner creates an agent: active at once, theirs, without a password, and the agent gets a link', async (t) => {
  const w = world(t);
  const r = await create(w.rows[SMALL], { ...NEW, password: 'secret1', superAgent: SUPER, isSuperAgent: true, agency: PROC, role: 'admin', holdPct: 50 });
  assert.equal(r.code, 200, r.body?.message);
  const u = created(w);
  assert.deepEqual([u.role, u.isActive, String(u.superAgent), u.name, u.email, u.phone], ['agent', true, SMALL, 'Mona Ali', 'mona@t.ae', '971501234567']);
  assert.deepEqual([u.password, u.isSuperAgent, u.agency, u.referredBy, u.holdPct], [undefined, undefined, undefined, undefined, undefined], 'nothing else is taken from the request');
  assert.ok(u.referralCode);
  assert.match(u.inviteToken, /^[0-9a-f]{64}$/);
  assert.ok(Math.abs(u.inviteTokenExpires - Date.now() - 7 * DAY) < 5000);
  assert.deepEqual(r.body, { agent: { _id: u._id, name: 'Mona Ali', email: 'mona@t.ae', phone: '971501234567' }, emailSent: true });
  assert.equal(JSON.stringify(r.body).includes(u.inviteToken), false);
  assert.equal(w.mails.length, 1, 'the welcome comes later, after the password');
  assert.equal(w.mails[0].to, 'mona@t.ae');
  assert.equal(linkIn(w.mails[0]), u.inviteToken);
  assert.match(w.mails[0].html, /https:\/\/portal\.test\/set-password/);
  assert.match(w.mails[0].html, /7 days/);
  assert.match(w.mails[0].html, /Forgot password/i);
});

test('names with HTML in them are shown as text in the email', async (t) => {
  const w = world(t);
  await create(w.rows[SMALL], { ...NEW, name: '<img src=x onerror=1>' });
  assert.equal(/<img src=x|<b>LLC/.test(w.mails[0].html), false);
  assert.match(w.mails[0].html, /&lt;img src=x/);
  assert.match(w.mails[0].html, /ABC &lt;b&gt;LLC/);
});

for (const [what, change, says] of [
  ['no name', { name: ' ' }, /name/i],
  ['no email', { email: '' }, /email/i],
  ['a wrong email', { email: 'mona@' }, /email/i],
  ['no mobile number', { phone: undefined }, /mobile/i],
  ['a number from another country', { phone: '+91 98765 43210' }, /UAE mobile/i],
  ['a landline', { phone: '04 123 4567' }, /UAE mobile/i],
  ['something that is not text', { email: { $ne: null } }, /email/i],
]) {
  test(`creating an agent with ${what} is refused`, async (t) => {
    const w = world(t);
    const r = await create(w.rows[SMALL], { ...NEW, ...change });
    assert.equal(r.code, 400);
    assert.match(r.body.message, says);
    assert.equal(created(w), undefined);
    assert.equal(w.mails.length, 0);
  });
}

test('an email that is in use: the person joins with the code; nothing about them changes', async (t) => {
  const w = world(t);
  let r = await create(w.rows[SMALL], { ...NEW, email: 'F@t.ae' });
  assert.equal(r.code, 409);
  assert.equal(r.body.message, 'This email already has an account. Ask them to join with your code.');
  assert.equal(w.rows[FREE].superAgent ?? null, null);
  assert.equal(w.rows[FREE].inviteToken, undefined);
  w.rows[FREE].superAgent = SMALL;
  r = await create(w.rows[SMALL], { ...NEW, email: 'f@t.ae' });
  assert.deepEqual([r.code, r.body.message], [409, 'This person is already your agent.']);
  Object.assign(w.rows[FREE], { isDeleted: true, isActive: false });
  r = await create(w.rows[SMALL], { ...NEW, email: 'f@t.ae' });
  assert.equal(r.code, 409);
  assert.match(r.body.message, /deleted account/i);
  assert.equal(w.mails.length, 0);
});

test('pressed twice at the same moment: one agent, one email, and the second one is told why', async (t) => {
  const w = world(t);
  const [a, b] = await Promise.all([create(w.rows[SMALL], NEW), create(w.rows[SMALL], NEW)]);
  assert.deepEqual([a.code, b.code].sort(), [200, 409]);
  assert.match([a, b].find((r) => r.code === 409).body.message, /already/);
  assert.equal(w.mails.length, 1);
});

test('only a small agency creates agents', async (t) => {
  const w = world(t);
  for (const user of [w.rows[SUPER], w.rows[FREE], w.rows[PROC], { _id: id('9'), role: 'admin', adminScope: null }]) {
    assert.equal((await create(user, NEW)).code, 403);
  }
  assert.equal(created(w), undefined);
});

test('the email cannot be sent: the agent is there and the owner is told', async (t) => {
  const w = world(t);
  w.mailDown = true;
  let r = await create(w.rows[SMALL], NEW);
  assert.deepEqual([r.code, r.body.emailSent], [200, false]);
  assert.ok(created(w));
  w.mailDown = false; w.noMailer = true;
  r = await create(w.rows[SMALL], { ...NEW, email: 'two@t.ae' });
  assert.deepEqual([r.code, r.body.emailSent], [200, false], 'no email account is set up');
});

test('30 new agents in an hour, then the owner has to wait', async (t) => {
  const w = world(t);
  lastOwner += 1;
  const owner = { ...w.rows[SMALL], _id: id('5') };
  const codes = [];
  for (let i = 0; i < 31; i += 1) codes.push((await create(owner, { ...NEW, email: `a${i}@t.ae` })).code);
  assert.deepEqual([codes.filter((c) => c === 200).length, codes[30]], [30, 429]);
  assert.equal((await create(w.rows[SMALL], NEW)).code, 200, 'another owner is not stopped');
});

// ---- the link in the email ----

const invited = async (t) => { const w = world(t); await create(w.rows[SMALL], NEW); const u = created(w); return { w, u, token: u.inviteToken }; };
const setPassword = (body) => run(auth.setPassword, { body });

test('the link: shows who it is for, sets the password, signs in, works once, then comes the welcome', async (t) => {
  const { w, u, token } = await invited(t);
  const seen = await run(auth.verifyInvite, { params: { token } });
  assert.deepEqual(seen.body, { email: 'mona@t.ae', role: 'agent', name: 'Mona Ali', phone: '971501234567' });
  const r = await setPassword({ token, password: 'secret1', name: 'Mona A', phone: '0501234568' });
  assert.equal(r.code, 200, r.body?.message);
  assert.ok(r.body.token);
  assert.deepEqual([u.password, u.name, u.phone, u.isActive, u.inviteToken, String(u.superAgent)], ['secret1', 'Mona A', '971501234568', true, undefined, SMALL]);
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(w.mails.length, 2);
  assert.equal((await setPassword({ token, password: 'secret2' })).code, 400);
  assert.equal(u.password, 'secret1');
});

test('a wrong phone number or a short password does not use up the link', async (t) => {
  const { u, token } = await invited(t);
  assert.equal((await setPassword({ token, password: 'secret1', phone: '123' })).code, 400);
  assert.equal((await setPassword({ token, password: '12345' })).code, 400);
  assert.equal((await setPassword({ token, password: { a: 1 } })).code, 400);
  assert.deepEqual([u.password, u.inviteToken], [undefined, token]);
});

test('switched off or deleted before the link was used: the link does not switch the account on', async (t) => {
  for (const change of [{ isActive: false }, { isActive: false, isDeleted: true }, { isDeleted: true }]) {
    const { u, token } = await invited(t);
    Object.assign(u, change);
    assert.equal((await run(auth.verifyInvite, { params: { token } })).code, 403);
    const r = await setPassword({ token, password: 'secret1' });
    assert.equal(r.code, 403);
    assert.match(r.body.message, change.isDeleted ? /deleted/i : /deactivated/i);
    assert.deepEqual([u.password, u.isActive], [undefined, change.isActive ?? true]);
    t.mock.restoreAll();
  }
});

test('a password set another way closes the link, and the welcome is not lost', async (t) => {
  const { w, u, token } = await invited(t);
  Object.assign(u, { resetPasswordToken: 'reset-link', resetPasswordExpires: new Date(Date.now() + DAY) }); // "Forgot password"
  assert.equal((await run(auth.resetPassword, { body: { token: 'reset-link', password: 'mine1234' } })).code, 200);
  assert.deepEqual([u.password, u.inviteToken, u.inviteTokenExpires], ['mine1234', undefined, undefined]);
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(w.mails.length, 2, 'the invite and the welcome');
  assert.equal((await setPassword({ token, password: 'secret1' })).code, 400);

  // A reset later on is only a reset.
  Object.assign(u, { resetPasswordToken: 'reset-2', resetPasswordExpires: new Date(Date.now() + DAY) });
  assert.equal((await run(auth.resetPassword, { body: { token: 'reset-2', password: 'mine5678' } })).code, 200);
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(w.mails.length, 2);
});

test('the admin or the agent sets a new password: the link is closed too', async (t) => {
  for (const set of [
    (u) => run(admin.resetAgentPassword, { params: { id: u._id }, body: { password: 'admin123' } }),
    (u) => run(auth.updateProfile, { user: u, body: { newPassword: 'agent123' } }),
  ]) {
    const { u, token } = await invited(t);
    assert.equal((await set(u)).code, 200);
    assert.equal(u.inviteToken, undefined);
    assert.equal((await setPassword({ token, password: 'secret1' })).code, 400);
    t.mock.restoreAll();
  }
});

test('switched off with an open link: the sign-in says deactivated, not "check your invite email"', () => {
  assert.match(inactiveMessage({ role: 'agent', isActive: false, inviteToken: 'x' }), /deactivated/);
  assert.match(inactiveMessage({ role: 'agency', isActive: false, inviteToken: 'x' }), /invite email/);
});

test('an old link does not work', async (t) => {
  const { u, token } = await invited(t);
  u.inviteTokenExpires = new Date(Date.now() - 1);
  assert.equal((await run(auth.verifyInvite, { params: { token } })).code, 400);
  assert.equal((await setPassword({ token, password: 'secret1' })).code, 400);
});

test('an agency\'s own invite works as before: it switches the account on, and there is no welcome', async (t) => {
  const w = world(t, { [PROC]: { isActive: false, inviteToken: 'agency-link', inviteTokenExpires: new Date(Date.now() + DAY) } });
  assert.deepEqual((await run(auth.verifyInvite, { params: { token: 'agency-link' } })).body, { email: 'p@t.ae', role: 'agency' });
  const r = await setPassword({ token: 'agency-link', password: 'secret1', name: 'Proc LLC', phone: '04 123 4567' });
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual([w.rows[PROC].isActive, w.rows[PROC].name, w.rows[PROC].phone], [true, 'Proc LLC', '04 123 4567']);
  await new Promise((ok) => setTimeout(ok, 20));
  assert.equal(w.mails.length, 0);
});

// ---- nobody gets in without the link ----

test('a password is never set or reset without the token from the email', async (t) => {
  const { w, u } = await invited(t);
  Object.assign(w.rows[FREE], { password: 'original', resetPasswordToken: 'reset-link', resetPasswordExpires: new Date(Date.now() + DAY) });
  for (const token of [{ $ne: null }, { $gt: '' }, ['reset-link'], true, 1]) {
    assert.equal((await setPassword({ token, password: 'attacker1' })).code, 400);
    assert.equal((await run(auth.resetPassword, { body: { token, password: 'attacker1' } })).code, 400);
  }
  assert.deepEqual([u.password, w.rows[FREE].password], [undefined, 'original']);
  assert.equal((await run(auth.resetPassword, { body: { token: 'reset-link', password: 'newpass1' } })).code, 200, 'with the token it works');
  assert.equal(w.rows[FREE].password, 'newpass1');
});

test('a processing agency never sees the links and tokens of its agents', async (t) => {
  const w = world(t, { [FREE]: { agency: PROC, inviteToken: 'SECRET1', resetPasswordToken: 'SECRET2', emailVerifyToken: 'SECRET3', password: 'SECRET4' } });
  let hidden;
  t.mock.method(User, 'find', () => { const c = chain([]); c.select = (s) => { hidden = s.split(' '); return c; }; return c; });
  await run(agencyAgents.list, { user: w.rows[PROC] });
  for (const f of ['password', 'inviteToken', 'resetPasswordToken', 'emailVerifyToken']) assert.ok(hidden.includes(`-${f}`), f);
  const r = await run(agencyAgents.update, { user: w.rows[PROC], params: { id: FREE }, body: { name: 'Omar B' } });
  assert.equal(r.body.name, 'Omar B');
  assert.equal(JSON.stringify(r.body).includes('SECRET'), false);
});

test('the admin pages and the own profile never get the codes from the emails either', async (t) => {
  const processing = require('../controllers/agency.controller');
  const asked = [];
  const list = () => { const c = chain([]); for (const m of ['select', 'populate', 'sort', 'lean']) c[m] = (s) => { if (m === 'select') asked.push(String(s)); return c; }; return c; };
  for (const m of ['find', 'findOne', 'findById']) t.mock.method(User, m, list);
  t.mock.method(User, 'aggregate', async () => []);
  t.mock.method(require('../models/Lead'), 'aggregate', async () => []);
  for (const [what, handler, req] of [
    ['agents', admin.listAgents, { query: {} }], ['small agencies', admin.listSmallAgencies, { query: {} }], ['one agent', admin.getAgent, { params: { id: FREE } }],
    ['waiting agencies', admin.listPendingAgencies, { query: {} }], ['processing agencies', processing.list, { query: {} }], ['own profile', auth.getProfile, { user: { _id: FREE } }],
  ]) {
    asked.length = 0;
    await run(handler, req);
    for (const f of ['password', 'inviteToken', 'resetPasswordToken', 'emailVerifyToken']) assert.ok(asked[0]?.split(' ').includes(`-${f}`), `${what}: ${f}`);
  }
});
