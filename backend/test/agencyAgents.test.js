const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const User = require('../models/User');
const Notification = require('../models/Notification');
const admin = require('../controllers/admin.controller');
const router = require('../routes/smallAgency.routes');

// The agents of a small agency: the super admin adds and removes them with buttons,
// the owner removes them. Users are held in memory. No DB is touched.

process.env.JWT_SECRET = process.env.JWT_SECRET || 'agency-agents-test';
const id = (c) => c.repeat(24);
const [SMALL, SMALL_2, SUPER, AGENT, OTHERS, FREE, SUPERS, PROC, ADMIN_ID] = ['1', '4', '2', 'a', '7', 'b', 'c', '3', '9'].map(id);
const ADMIN = { _id: ADMIN_ID, role: 'admin', adminScope: null };
const COORDINATOR = { _id: id('8'), role: 'admin', adminScope: 'coordinator' };

const chain = (doc) => { const c = { then: (ok, no) => Promise.resolve(doc).then(ok, no) }; for (const m of ['select', 'populate', 'sort', 'lean', 'limit']) c[m] = () => c; return c; };
const matches = (doc, filter) => Object.entries(filter).every(([k, want]) => {
  if (k === '$or') return want.some((f) => matches(doc, f));
  const have = doc[k] ?? null;
  if (want && typeof want === 'object' && !(want instanceof mongoose.Types.ObjectId) && !(want instanceof Date)) {
    if ('$in' in want) return want.$in.some((v) => String(v) === String(have));
    if ('$ne' in want) return String(have) !== String(want.$ne);
    if ('$gt' in want) return have > want.$gt;
    throw new Error(`the fake database does not know ${JSON.stringify(want)}`);
  }
  return want === null ? have === null : String(have) === String(want);
});

function world(t, users = {}) {
  const w = { notes: [], rows: {}, writes: 0 };
  const add = (u) => { w.rows[u._id] = { isActive: true, ...u }; };
  // A loaded account is a copy; save() writes it back when `$where` still fits, as mongoose does.
  const loaded = (row) => row && {
    ...row,
    async save() {
      const { save, $where, ...doc } = this;
      if ($where && !matches(w.rows[row._id], $where)) throw new mongoose.Error.DocumentNotFoundError($where);
      Object.assign(w.rows[row._id], doc);
      w.writes += 1;
      return this;
    },
  };
  add({ _id: SMALL, role: 'agent', isSuperAgent: true, isSmallAgency: true, name: 'Sara', companyName: 'ABC', superAgentCode: 'SASMALL1', email: 's@t.ae' });
  add({ _id: SMALL_2, role: 'agent', isSuperAgent: true, isSmallAgency: true, name: 'Zaid', companyName: 'XYZ', superAgentCode: 'SASMALL2', email: 's2@t.ae' });
  add({ _id: SUPER, role: 'agent', isSuperAgent: true, name: 'Super', superAgentCode: 'SASUPER1', email: 'sup@t.ae' });
  add({ _id: AGENT, role: 'agent', name: 'Ali', superAgent: SMALL, email: 'a@t.ae' });
  add({ _id: OTHERS, role: 'agent', name: 'Mona', superAgent: SMALL_2, email: 'm@t.ae' });
  add({ _id: SUPERS, role: 'agent', name: 'Huda', superAgent: SUPER, email: 'h@t.ae' });
  add({ _id: FREE, role: 'agent', name: 'Omar', email: 'f@t.ae' });
  add({ _id: PROC, role: 'agency', name: 'Proc', email: 'p@t.ae' });
  for (const [k, v] of Object.entries(users)) Object.assign(w.rows[k], v);
  const all = (f) => Object.values(w.rows).filter((u) => matches(u, f));
  t.mock.method(User, 'findOne', (f) => { const doc = loaded(all(f)[0]) || null; w.afterLoad?.(f); return chain(doc); });
  t.mock.method(User, 'findById', (i) => chain(w.rows[String(i)] || null));
  t.mock.method(User, 'find', (f) => chain(all(f)));
  t.mock.method(User, 'exists', async (f) => (all(f)[0] ? { _id: 1 } : null));
  // As mongoose does it: the answer is the account as it was before, unless { new: true }.
  t.mock.method(User, 'findOneAndUpdate', (f, u, opts = {}) => {
    const x = all(f)[0];
    if (!x) return chain(null);
    const before = { ...x };
    Object.assign(x, u.$set);
    w.writes += 1;
    w.afterWrite?.();
    return chain(opts.new ? x : before);
  });
  t.mock.method(User, 'updateOne', async (f, u) => { const x = all(f)[0]; if (x) Object.assign(x, u.$set); return { modifiedCount: x ? 1 : 0 }; });
  t.mock.method(Notification, 'insertMany', async (docs) => { w.notes.push(...docs); return docs; });
  return w;
}

// Through the real routes with their guards (all but `protect`, which needs a token).
const call = async (method, url, user, body = {}) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, set() {}, on() {} };
  for (const { route } of router.stack.filter((l) => l.route)) {
    if (!route.methods[method.toLowerCase()]) continue;
    const names = [];
    const m = url.match(new RegExp(`^${route.path.replace(/:(\w+)/g, (_, n) => { names.push(n); return '([^/]+)'; })}$`));
    if (!m) continue;
    const req = { method, params: Object.fromEntries(names.map((n, i) => [n, m[i + 1]])), query: {}, body, user, ip: '10.0.0.1' };
    for (const { handle } of route.stack) {
      let next = false;
      await handle(req, res, () => { next = true; });
      if (!next) return res;
    }
  }
  throw new Error(`no route ${method} ${url}`);
};
const run = async (handler, req) => {
  const res = { code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; } };
  await handler({ params: {}, query: {}, body: {}, user: ADMIN, ...req }, res);
  return res;
};
const add = (agentId, { agency = SMALL, user = ADMIN } = {}) => call('POST', `/${agency}/agents`, user, { agentId });
const remove = (agentId, { agency = SMALL, user = ADMIN } = {}) => call('DELETE', `/${agency}/agents/${agentId}`, user);
const partnerOf = (w, who) => (w.rows[who].superAgent ? String(w.rows[who].superAgent) : null);
const told = (w, who) => w.notes.filter((n) => String(n.recipient) === who).map((n) => n.title);

// ---- the super admin adds ----

test('super admin adds a free agent: the agent and the owner are told', async (t) => {
  const w = world(t);
  const r = await add(FREE);
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(r.body.agent, { _id: FREE, name: 'Omar', email: 'f@t.ae' });
  assert.equal(partnerOf(w, FREE), SMALL);
  assert.deepEqual(told(w, FREE), ['You are now an agent of ABC']);
  assert.deepEqual(told(w, SMALL), ['Omar is now your agent']);
  assert.equal(w.notes.length, 2);
  assert.match(w.notes.find((n) => String(n.recipient) === FREE).body, /new leads can be different.*already sent do not change/i);
});

test('an agent of another partner moves, and the old partner is told too', async (t) => {
  const w = world(t);
  for (const [who, old] of [[OTHERS, SMALL_2], [SUPERS, SUPER]]) {
    w.notes.length = 0;
    const r = await add(who);
    assert.equal(r.code, 200, r.body?.message);
    assert.equal(partnerOf(w, who), SMALL);
    assert.deepEqual(told(w, old), [`${w.rows[who].name} is no longer your agent`]);
    assert.equal(told(w, who).length, 1);
    assert.equal(w.notes.length, 3);
  }
});

test('an agent waiting for a small agency that is off does not go back there after being added here', async (t) => {
  const w = world(t, { [FREE]: { returnToSmallAgency: SMALL_2 } });
  assert.equal((await add(FREE)).code, 200);
  assert.equal(w.rows[FREE].returnToSmallAgency, null);
});

for (const [what, who, users, code, says] of [
  ['an unknown agent', id('d'), {}, 404, /not found/i],
  ['something that is no id', { $ne: null }, {}, 404, /not found/i],
  ['no agent at all', undefined, {}, 404, /not found/i],
  ['a processing agency', PROC, {}, 404, /not found/i],
  ['a switched-off agent', FREE, { [FREE]: { isActive: false } }, 400, /switched off/i],
  ['a deleted agent', FREE, { [FREE]: { isActive: false, isDeleted: true } }, 400, /deleted/i],
  ['a super agent', SUPER, {}, 400, /super agent/i],
  ['another small agency', SMALL_2, {}, 400, /small agency/i],
  ['an agent under a processing agency', FREE, { [FREE]: { agency: PROC } }, 400, /processing agency/i],
  ['an agent who is already here', AGENT, {}, 400, /already/i],
  ['anyone while the small agency is off', FREE, { [SMALL]: { isActive: false } }, 400, /not active/i],
]) {
  test(`super admin cannot add ${what}`, async (t) => {
    const w = world(t, users);
    const r = await add(who);
    assert.equal(r.code, code, r.body?.message);
    assert.match(r.body.message, says);
    assert.equal(w.writes, 0);
    assert.deepEqual(w.notes, []);
  });
}

test('the agent changed at the same moment: nothing is written', async (t) => {
  const w = world(t);
  // Another admin puts the agent under a processing agency right after it was checked.
  w.afterLoad = (f) => { if (String(f._id) === FREE) w.rows[FREE].agency = PROC; };
  const r = await add(FREE);
  assert.equal(r.code, 409);
  assert.equal(partnerOf(w, FREE), null);
  assert.deepEqual(w.notes, []);
});

test('the small agency is switched off at the same moment: the agent is back where it was', async (t) => {
  for (const released of [false, true]) {
    for (const [who, before] of [[FREE, null], [SUPERS, SUPER]]) {
      const w = world(t);
      w.afterWrite = () => {
        w.rows[SMALL].isActive = false;
        // The one who switches it off releases its agents: before or after this one was added.
        if (released) Object.assign(w.rows[who], { superAgent: null, returnToSmallAgency: SMALL });
      };
      const r = await add(who);
      assert.equal(r.code, 409);
      assert.match(r.body.message, /not active/i);
      assert.deepEqual([partnerOf(w, who), w.rows[who].returnToSmallAgency ?? null], [before, null]);
      assert.deepEqual(w.notes, []);
      t.mock.restoreAll();
    }
  }
});

// ---- removing ----

test('super admin removes an agent: the agent and the owner are told, and the agent does not come back by itself', async (t) => {
  const w = world(t, { [AGENT]: { returnToSmallAgency: SMALL } });
  const r = await remove(AGENT);
  assert.equal(r.code, 200, r.body?.message);
  assert.deepEqual(r.body.agent, { _id: AGENT, name: 'Ali', email: 'a@t.ae' });
  assert.equal(partnerOf(w, AGENT), null);
  assert.equal(w.rows[AGENT].returnToSmallAgency, null);
  assert.equal(w.rows[AGENT].isActive, true);
  assert.deepEqual(told(w, AGENT), ['You are no longer an agent of ABC']);
  assert.deepEqual(told(w, SMALL), ['Ali is no longer your agent']);
});

test('the owner removes an agent: only the agent is told', async (t) => {
  const w = world(t);
  const r = await call('DELETE', `/mine/agents/${AGENT}`, w.rows[SMALL]);
  assert.equal(r.code, 200, r.body?.message);
  assert.equal(partnerOf(w, AGENT), null);
  assert.deepEqual(told(w, AGENT), ['You are no longer an agent of ABC']);
  assert.equal(w.notes.length, 1);
});

test('nobody removes an agent who is not in that small agency', async (t) => {
  const w = world(t);
  for (const who of [OTHERS, SUPERS, FREE, id('d'), 'nonsense']) {
    assert.equal((await call('DELETE', `/mine/agents/${who}`, w.rows[SMALL])).code, 404, who);
    assert.equal((await remove(who)).code, 404, who);
  }
  assert.deepEqual([partnerOf(w, OTHERS), partnerOf(w, SUPERS), w.writes, w.notes.length], [SMALL_2, SUPER, 0, 0]);
});

test('removing twice: the second time says so', async (t) => {
  world(t);
  assert.equal((await remove(AGENT)).code, 200);
  assert.equal((await remove(AGENT)).code, 404);
});

test('a message that cannot be sent does not undo the change', async (t) => {
  const w = world(t);
  t.mock.method(Notification, 'insertMany', async () => { throw new Error('down'); });
  assert.equal((await add(FREE)).code, 200);
  assert.equal(partnerOf(w, FREE), SMALL);
});

// ---- who may ----

test('only the super admin adds and removes; only the owner uses "mine"', async (t) => {
  const w = world(t);
  const finance = { _id: id('6'), role: 'admin', adminScope: 'finance' };
  for (const user of [COORDINATOR, finance, w.rows[SMALL], w.rows[PROC], w.rows[FREE]]) {
    assert.equal((await add(FREE, { user })).code, 403);
    assert.equal((await remove(AGENT, { user })).code, 403);
  }
  for (const user of [ADMIN, COORDINATOR, w.rows[SUPER], w.rows[FREE], w.rows[PROC]]) {
    assert.equal((await call('DELETE', `/mine/agents/${SUPERS}`, user)).code, 403);
  }
  assert.equal(w.writes, 0);
});

test('the coordinator cannot move an agent into or out of a small agency with the code', async (t) => {
  const w = world(t);
  const edit = (who, body, user = COORDINATOR) => run(admin.updateAgent, { params: { id: who }, body, user });
  for (const [who, superAgentCode] of [[FREE, 'SASMALL1'], [AGENT, ''], [AGENT, null], [AGENT, 'SASMALL2'], [AGENT, 'SASUPER1'], [SUPERS, 'SASMALL1']]) {
    const r = await edit(who, { name: 'Changed', superAgentCode });
    assert.equal(r.code, 403, `${who} ${superAgentCode}`);
    assert.match(r.body.message, /only the super admin/i);
  }
  assert.deepEqual([w.writes, w.notes.length], [0, 0]);
  const r = await run(admin.createAgent, { user: COORDINATOR, body: { name: 'N', email: 'n@t.ae', password: 'secret1', superAgentCode: 'SASMALL1' } });
  assert.equal(r.code, 403);
});

test('the coordinator still saves an agent of a small agency, and still moves agents of super agents', async (t) => {
  const w = world(t);
  const edit = (who, body) => run(admin.updateAgent, { params: { id: who }, body, user: COORDINATOR });
  assert.equal((await edit(AGENT, { name: 'Ali B', superAgentCode: 'SASMALL1' })).code, 200, 'the form sends the code it was given');
  assert.equal((await edit(AGENT, { name: 'Ali C' })).code, 200);
  assert.deepEqual([w.rows[AGENT].name, partnerOf(w, AGENT)], ['Ali C', SMALL]);
  assert.equal((await edit(FREE, { superAgentCode: 'SASUPER1' })).code, 200);
  assert.equal(partnerOf(w, FREE), SUPER);
  assert.equal((await edit(FREE, { superAgentCode: '' })).code, 200);
  assert.equal(partnerOf(w, FREE), null);
  assert.deepEqual(w.notes, [], 'super agents: no messages, as before');
});

test('the code in the Edit window tells the same people as the buttons', async (t) => {
  const w = world(t);
  const edit = (who, superAgentCode) => run(admin.updateAgent, { params: { id: who }, body: { superAgentCode } });
  assert.equal((await edit(FREE, 'SASMALL1')).code, 200);
  assert.deepEqual([told(w, FREE), told(w, SMALL)], [['You are now an agent of ABC'], ['Omar is now your agent']]);
  w.notes.length = 0;
  assert.equal((await edit(FREE, 'SASMALL1')).code, 200);
  assert.deepEqual(w.notes, [], 'saved without a change');
  assert.equal((await edit(FREE, '')).code, 200);
  assert.deepEqual([told(w, FREE), told(w, SMALL)], [['You are no longer an agent of ABC'], ['Omar is no longer your agent']]);
});

test('the Edit window and the buttons at the same moment: an agent never gets two partners', async (t) => {
  const w = world(t);
  w.afterLoad = (f) => { if (String(f._id) === FREE) w.rows[FREE].superAgent = SMALL; }; // added with the button meanwhile
  const r = await run(admin.updateAgent, { params: { id: FREE }, body: { agency: PROC } });
  assert.equal(r.code, 409);
  assert.deepEqual([partnerOf(w, FREE), w.rows[FREE].agency ?? null], [SMALL, null]);
});

test('a super agent still gets a processing agency, as before', async (t) => {
  const w = world(t);
  const r = await run(admin.updateAgent, { params: { id: SUPER }, body: { agency: PROC } });
  assert.equal(r.code, 200, r.body?.message);
  assert.equal(String(w.rows[SUPER].agency), PROC);
});
