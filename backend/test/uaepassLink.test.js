// Connect UAE PASS in the website's profile, and what a UAE PASS sign-in does with an Emirates ID that is already on
// an account (controllers/uaepass.controller.js). UAE PASS itself is played by the test: nothing leaves the computer.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
delete process.env.WABA_API_KEY;

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const uaepass = require('../controllers/uaepass.controller');
const auth = require('../controllers/auth.controller');

const WEB = process.env.CLIENT_URL || 'http://localhost:5173';
const APP = { app_redirect: 'mysilah://uaepass?flow=abc', code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM' };
const id = (c) => c.repeat(24);
const [ME, OTHER] = [id('a'), id('b')];
const IDN = '784199012345671';
const INFO = { sub: 'sub-me', uuid: 'uuid-me', userType: 'SOP3', fullnameEN: 'Ali Hassan', email: 'ali.pass@t.ae', mobile: '971501234567', idn: IDN, nationalityEN: 'ARE' };

const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'lean']) c[m] = () => c; return c; };
const matches = (doc, filter) => Object.entries(filter).every(([k, want]) => {
  const have = doc[k] ?? null;
  if (want instanceof RegExp) return want.test(have || '');
  if (want && typeof want === 'object' && '$ne' in want) return String(have) !== String(want.$ne);
  return String(have) === String(want);
});

function world(t, { me = {}, other, info = INFO, tokenOk = true, infoOk = true } = {}) {
  const w = { rows: { [ME]: { _id: ME, role: 'agent', isActive: true, name: 'Ali', email: 'ali@t.ae', phone: '971501234567', ...me } }, created: [] };
  if (other) w.rows[OTHER] = { _id: OTHER, role: 'agent', isActive: true, name: 'Sara', email: 'sara@t.ae', phone: '971509999999', ...other };
  for (const row of Object.values(w.rows)) row.save = async function save() { return this; };
  const all = (f) => Object.values(w.rows).filter((u) => matches(u, f));
  t.mock.method(User, 'findOne', (f) => chain(all(f)[0] || null));
  t.mock.method(User, 'find', (f) => chain(all(f)));
  t.mock.method(User, 'findById', (i) => chain(w.rows[String(i)] || null));
  t.mock.method(User, 'findByIdAndUpdate', async (i, u) => Object.assign(w.rows[String(i)], u.$set));
  t.mock.method(User, 'create', async (d) => { w.created.push(d); return { _id: id('c'), ...d }; });
  t.mock.method(global, 'fetch', async (req) => {
    const url = typeof req === 'string' ? req : req.url;
    if (url.endsWith('/token')) return { ok: tokenOk, status: tokenOk ? 200 : 400, json: async () => (tokenOk ? { access_token: 'x' } : { error: 'invalid_grant' }) };
    if (url.endsWith('/userinfo')) return { ok: infoOk, json: async () => info };
    throw new Error(`unexpected call ${url}`);
  });
  t.mock.method(console, 'log', () => {});
  t.mock.method(console, 'error', () => {});
  return w;
}

const urlOf = (handler, req) => { let out; handler(req, { json: (b) => { out = b.url; }, redirect: (u) => { out = u; } }); return new URL(out); };
const stateFor = (w, query = {}) => urlOf(uaepass.linkUrl, { user: w.rows[ME], query, headers: {} }).searchParams.get('state');
const back = async (query) => { let to; await uaepass.callback({ query, headers: {} }, { redirect: (u) => { to = u; } }); return to; };
const link = (w, query = { code: 'c1' }) => back({ state: stateFor(w), ...query });
// The website and the API are on two domains: the browser sends only the website's address, not which page it was.
const signIn = (query = {}) => back({ code: 'c1', state: urlOf(uaepass.init, { query, headers: { referer: `${WEB}/` } }).searchParams.get('state') });

// ---- connect ----

test('connect: UAE PASS is saved on the account and the agent is back on the profile', async (t) => {
  const w = world(t);
  assert.equal(await link(w), `${WEB}/agent/profile?uaepass=linked`);
  const me = w.rows[ME];
  assert.deepEqual([me.uaepassSub, me.uaepassUuid, me.emiratesId, me.name, me.email], ['sub-me', 'uuid-me', IDN, 'Ali Hassan', 'ali@t.ae']);
});

test('after that the UAE PASS sign-in opens this account, also with another email and phone in UAE PASS', async (t) => {
  const w = world(t, { info: { ...INFO, email: 'new@t.ae', mobile: '971507777777' } });
  await link(w);
  const to = new URL(await signIn());
  assert.equal(to.pathname, '/auth/uaepass/callback');
  assert.equal(jwt.verify(to.searchParams.get('token'), process.env.JWT_SECRET).id, ME);
  assert.deepEqual(w.created, []);
});

test('connect: every other end also comes back to the profile, with the reason', async (t) => {
  for (const [what, options, query, result] of [
    ['on another account (sub)', { other: { uaepassSub: 'sub-me' } }, undefined, 'conflict'],
    ['on another account (UUID)', { other: { uaepassUuid: 'uuid-me', uaepassSub: 'older-sub' } }, undefined, 'conflict'],
    ['not verified yet', { info: { ...INFO, userType: 'SOP1' } }, undefined, 'unverified'],
    ['cancelled in the UAE PASS app', {}, { error: 'cancelledOnApp', error_description: 'x' }, 'cancelled'],
    ['cancelled on the page', {}, { error: 'access_denied' }, 'cancelled'],
    ['another UAE PASS error', {}, { error: 'server_error' }, 'error'],
    ['nothing came back', {}, {}, 'error'],
    ['the code was not accepted', { tokenOk: false }, undefined, 'error'],
    ['no profile from UAE PASS', { infoOk: false }, undefined, 'error'],
    ['the account was switched off meanwhile', { me: { isActive: false } }, undefined, 'error'],
  ]) {
    const w = world(t, options);
    assert.equal(await link(w, query), `${WEB}/agent/profile?uaepass=${result}`, what);
    assert.deepEqual([w.rows[ME].uaepassSub, w.rows[ME].name], [undefined, 'Ali'], what);
    t.mock.restoreAll();
  }
});

test('an Emirates ID that somebody else only typed does not stop the real owner from connecting', async (t) => {
  const w = world(t, { other: { emiratesId: IDN } });
  assert.equal(await link(w), `${WEB}/agent/profile?uaepass=linked`);
  assert.equal(jwt.verify(new URL(await signIn()).searchParams.get('token'), process.env.JWT_SECRET).id, ME);
});

test('another role comes back to its own profile', async (t) => {
  const w = world(t, { me: { role: 'agency' } });
  assert.equal(await link(w), `${WEB}/agency/profile?uaepass=linked`);
});

test('connect: longer than 10 minutes at UAE PASS ends on the profile with a text, and connects nothing', async (t) => {
  const w = world(t);
  const late = (payload) => jwt.sign({ ctx: 'uaepass', action: 'link', userId: ME, role: 'agent', frontendUrl: WEB, exp: Math.floor(Date.now() / 1000) - 60, ...payload }, process.env.JWT_SECRET);
  assert.equal(await back({ code: 'c1', state: late() }), `${WEB}/agent/profile?uaepass=error`);
  assert.equal(await back({ error: 'access_denied', state: late() }), `${WEB}/agent/profile?uaepass=error`);
  assert.equal(await back({ code: 'c1', state: late({ frontendUrl: 'https://evil.test' }) }), `${WEB}/agent/profile?uaepass=error`);
  assert.equal(w.rows[ME].uaepassSub, undefined);
  // Everything else as before: a sign-in, the app, and a state somebody else signed.
  const old = `${WEB}/register?uaepass_error=invalid_state`;
  assert.equal(await back({ code: 'c1', state: late({ action: undefined }) }), old);
  assert.equal(await back({ code: 'c1', state: late(APP) }), old);
  assert.equal(await back({ code: 'c1', state: jwt.sign({ action: 'link', userId: ME, role: 'agent', frontendUrl: WEB }, 'wrong') }), old);
});

test('connect: two accounts connect the same UAE PASS at the same moment: this one is put back as it was', async (t) => {
  const w = world(t, { me: { emiratesId: '784-1980-7654321-1' }, other: {} });
  const write = User.findByIdAndUpdate;
  let first = true;
  t.mock.method(User, 'findByIdAndUpdate', async (i, u) => {
    if (first) { first = false; w.rows[OTHER].uaepassSub = 'sub-me'; } // the other one is written just before
    return write(i, u);
  });
  assert.equal(await link(w), `${WEB}/agent/profile?uaepass=conflict`);
  const me = w.rows[ME];
  assert.deepEqual([me.uaepassSub, me.uaepassUuid, me.name, me.phone, me.emiratesId], [null, null, 'Ali', '971501234567', '784-1980-7654321-1']);
});

test('the app gets the same answers as before', async (t) => {
  const appBack = (w, query) => back({ state: stateFor(w, APP), ...query });
  for (const [options, query, params] of [
    [{}, { code: 'c1' }, 'uaepass=linked'],
    [{ other: { uaepassSub: 'sub-me' } }, { code: 'c1' }, 'uaepass=conflict'],
    [{ tokenOk: false }, { code: 'c1' }, 'uaepass=error'],
    [{ info: { ...INFO, userType: 'SOP1' } }, { code: 'c1' }, 'uaepass_error=unverified_user'],
    [{}, { error: 'access_denied' }, 'uaepass_error=access_denied'],
    [{}, {}, 'uaepass_error=missing_params'],
  ]) {
    const w = world(t, options);
    assert.equal(await appBack(w, query), `mysilah://uaepass?flow=abc&${params}`);
    t.mock.restoreAll();
  }
});

// ---- signing in with an Emirates ID that is already on an account ----

test('sign-in: an Emirates ID alone opens nothing and makes no second account; the login page says what to do', async (t) => {
  const w = world(t, { other: { emiratesId: '784-1990-1234567-1' }, me: { phone: '971502222222' } });
  assert.equal(await signIn(), `${WEB}/login?uaepass_error=emirates_id_used`);
  assert.equal(w.rows[OTHER].uaepassSub, undefined);
  assert.deepEqual(w.created, []);
  // The app's Super Referral Partner sign-up: refused here, not after filling in the whole form.
  assert.equal(await signIn({ account: 'small_agency' }), `${WEB}/login?uaepass_error=emirates_id_used`);
});

test('sign-in: the Emirates ID of a deleted account says that', async (t) => {
  world(t, { other: { emiratesId: IDN, isDeleted: true, isActive: false }, me: { phone: '971502222222' } });
  assert.equal(await signIn(), `${WEB}/register?uaepass_error=account_deleted`);
});

test('sign-in: Emirates ID and the same phone open the account, as before', async (t) => {
  const w = world(t, { me: { emiratesId: '784-1990-1234567-1', phone: '0501234567' } });
  assert.equal(jwt.verify(new URL(await signIn()).searchParams.get('token'), process.env.JWT_SECRET).id, ME);
  assert.equal(w.rows[ME].uaepassUuid, 'uuid-me');
});

// ---- typing an Emirates ID ----

const run = async (handler, req) => { const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } }; await handler({ params: {}, query: {}, body: {}, ...req }, res); return res; };
const PHONE = '971508888888';
const phoneVerifyToken = () => jwt.sign({ purpose: 'phone-verify', phone: PHONE }, process.env.JWT_SECRET);

test('sign-up: an Emirates ID that is on an account is refused, however it is written', async (t) => {
  const w = world(t, { other: { emiratesId: IDN } });
  for (const [register, extra] of [[auth.registerAgent, {}], [auth.registerAgency, { companyName: 'ABC' }]]) {
    for (const emiratesId of [IDN, '784-1990-1234567-1']) {
      const r = await run(register, { body: { name: 'N', email: 'n@t.ae', phone: PHONE, password: 'secret1', phoneVerifyToken: phoneVerifyToken(), emiratesId, ...extra } });
      assert.equal(r.code, 409, r.body?.message);
      assert.match(r.body.message, /Emirates ID/);
    }
  }
  assert.deepEqual(w.created, []);
});

const save = (w, body) => run(auth.updateProfile, { user: w.rows[ME], body });

test('profile: an agent cannot type a customer\'s Emirates ID and mobile to receive their UAE PASS sign-in', async (t) => {
  const w = world(t, { me: { phone: '971502222222', emiratesId: '784-1980-7654321-1' } });
  for (const body of [{ phone: '971501234567', emiratesId: IDN }, { phone: '971501234567' }, { emiratesId: IDN }, { emiratesId: '' }]) {
    const r = await save(w, { name: 'New', ...body });
    assert.equal(r.code, 400, JSON.stringify(body));
    assert.match(r.body.message, /cannot be changed here/);
  }
  assert.deepEqual([w.rows[ME].phone, w.rows[ME].emiratesId, w.rows[ME].name], ['971502222222', '784-1980-7654321-1', 'Ali']);
  assert.equal(new URL(await signIn()).searchParams.get('token') && w.created.length, 1, 'the customer gets an own account');
  // Saved without a change (as an older page sends it), or only a new password: fine.
  assert.equal((await save(w, { name: 'New', phone: '971502222222', emiratesId: '784198076543211' })).code, 200);
  assert.equal((await save(w, { newPassword: 'secret2' })).code, 200);
  assert.deepEqual([w.rows[ME].name, w.rows[ME].password], ['New', 'secret2']);
});

test('profile of the other roles: not the Emirates ID of another account', async (t) => {
  const w = world(t, { me: { role: 'agency' }, other: { emiratesId: IDN } });
  const r = await save(w, { name: 'New', emiratesId: '784-1990-1234567-1' });
  assert.equal(r.code, 409);
  assert.match(r.body.message, /Emirates ID/);
  assert.equal(w.rows[ME].emiratesId, undefined);
  assert.equal((await save(w, { phone: '04 123 4567', emiratesId: '784-1991-1234567-1' })).code, 200);
  assert.deepEqual([w.rows[ME].emiratesId, w.rows[ME].phone], ['784-1991-1234567-1', '04 123 4567']);
});

test('profile of the other roles: no value is saved as empty, not as the word "null"', async (t) => {
  const w = world(t, { me: { role: 'agency', emiratesId: IDN } });
  assert.equal((await save(w, { phone: null, emiratesId: null })).code, 200);
  assert.deepEqual([w.rows[ME].phone, w.rows[ME].emiratesId], ['', null]);
});

test('profile of the other roles: an Emirates ID that came from UAE PASS stays', async (t) => {
  const w = world(t, { me: { role: 'agency', emiratesId: IDN, uaepassSub: 'sub-me' } });
  for (const emiratesId of ['784-1991-1234567-1', '']) {
    const r = await save(w, { emiratesId });
    assert.equal(r.code, 400);
    assert.match(r.body.message, /UAE PASS/);
    assert.equal(w.rows[ME].emiratesId, IDN);
  }
  const r = await save(w, { name: 'New name', emiratesId: '784-1990-1234567-1' }); // as the form sends it
  assert.deepEqual([r.code, w.rows[ME].name, w.rows[ME].emiratesId], [200, 'New name', IDN]);
});

test('profile: saving something else is never stopped by an old double Emirates ID', async (t) => {
  const w = world(t, { me: { role: 'agency', emiratesId: IDN }, other: { emiratesId: IDN } });
  const r = await save(w, { name: 'New name', emiratesId: IDN });
  assert.deepEqual([r.code, w.rows[ME].name], [200, 'New name']);
});
