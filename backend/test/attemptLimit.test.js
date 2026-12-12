const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { limitAttempts } = require('../middleware/attemptLimit');

// Login, OTP and password-reset endpoints refuse too many attempts (429), so
// passwords and OTP codes can't be guessed and reset emails / WhatsApp OTPs
// can't be used to spam. In memory, per server process.

const MIN = 60 * 1000;

function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms) => { t += ms; } };
}

// Runs one request through the limiter, then "answers" it with `status`.
function run(limiter, { ip = '1.2.3.4', body = {} } = {}, status = 401) {
  const req = { ip, body };
  const res = new EventEmitter();
  res.statusCode = 200;
  res.headers = {};
  res.set = (k, v) => { res.headers[k] = v; return res; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; res.emit('finish'); return res; };
  let passed = false;
  limiter(req, res, () => {
    passed = true;
    res.statusCode = status;
    res.emit('finish');
  });
  return { passed, status: res.statusCode, body: res.body, headers: res.headers };
}

const login = (c) => limitAttempts({
  windowMs: 15 * MIN, perIp: 20, perAccount: 5, account: (req) => req.body.email,
  failuresOnly: true, resetOnSuccess: true, now: c.now,
});

test('login: the 6th wrong password for one account in 15 minutes is refused', () => {
  const c = clock();
  const lim = login(c);
  for (let i = 0; i < 5; i += 1) assert.equal(run(lim, { body: { email: 'a@x.ae' } }).passed, true);
  const r = run(lim, { body: { email: 'a@x.ae' } });
  assert.equal(r.passed, false);
  assert.equal(r.status, 429);
  assert.match(r.body.message, /Too many attempts\. Please wait 15 minutes/);
  assert.equal(r.headers['Retry-After'], '900');
});

test('login: the email is matched case-insensitively and trimmed', () => {
  const c = clock();
  const lim = login(c);
  for (let i = 0; i < 5; i += 1) run(lim, { body: { email: i % 2 ? ' A@X.ae ' : 'a@x.ae' } });
  assert.equal(run(lim, { body: { email: 'a@X.AE' } }).status, 429);
});

test('login: the block lifts once the oldest wrong try is 15 minutes old', () => {
  const c = clock();
  const lim = login(c);
  for (let i = 0; i < 5; i += 1) { run(lim, { body: { email: 'a@x.ae' } }); c.advance(MIN); }
  const blocked = run(lim, { body: { email: 'a@x.ae' } });
  assert.match(blocked.body.message, /wait 10 minutes/);
  c.advance(10 * MIN - 1);
  assert.equal(run(lim, { body: { email: 'a@x.ae' } }).status, 429);
  c.advance(1);
  assert.equal(run(lim, { body: { email: 'a@x.ae' } }).passed, true);
});

test('login: a successful login is not counted and clears the account count', () => {
  const c = clock();
  const lim = login(c);
  for (let i = 0; i < 4; i += 1) run(lim, { body: { email: 'a@x.ae' } });
  run(lim, { body: { email: 'a@x.ae' } }, 200);
  for (let i = 0; i < 5; i += 1) assert.equal(run(lim, { body: { email: 'a@x.ae' } }).passed, true);
  assert.equal(run(lim, { body: { email: 'a@x.ae' } }).status, 429);
});

test('login: other accounts are not blocked by one account, but one network is capped', () => {
  const c = clock();
  const lim = login(c);
  for (let i = 0; i < 6; i += 1) run(lim, { body: { email: 'a@x.ae' } });
  assert.equal(run(lim, { body: { email: 'b@x.ae' } }).passed, true);
  for (let i = 0; i < 20; i += 1) run(lim, { ip: '9.9.9.9', body: { email: `u${i}@x.ae` } });
  assert.equal(run(lim, { ip: '9.9.9.9', body: { email: 'new@x.ae' } }).status, 429);
  assert.equal(run(lim, { ip: '8.8.8.8', body: { email: 'new@x.ae' } }).passed, true);
});

test('IPv6 addresses of one network share a limit', () => {
  const c = clock();
  const lim = limitAttempts({ windowMs: 15 * MIN, perIp: 2, failuresOnly: true, now: c.now });
  run(lim, { ip: '2001:db8:1:2::a' });
  run(lim, { ip: '2001:db8:1:2::b' });
  assert.equal(run(lim, { ip: '2001:db8:1:2::c' }).status, 429);
});

test('sending (OTP, reset email): every request counts, not only failures', () => {
  const c = clock();
  const lim = limitAttempts({ windowMs: 60 * MIN, perIp: 5, perAccount: 3, account: (req) => req.body.email, failuresOnly: false, now: c.now });
  for (let i = 0; i < 3; i += 1) assert.equal(run(lim, { body: { email: 'a@x.ae' } }, 200).passed, true);
  assert.equal(run(lim, { body: { email: 'a@x.ae' } }, 200).status, 429);
});

test('a request without the account field is limited by network only', () => {
  const c = clock();
  const lim = login(c);
  for (let i = 0; i < 10; i += 1) assert.equal(run(lim, { body: {} }, 400).passed, true);
});

test('the auth routes have their limits in front', () => {
  const router = require('../routes/auth.routes');
  const guarded = (path) => {
    const layer = router.stack.find((l) => l.route?.path === path && l.route.methods.post);
    assert.ok(layer, path);
    return layer.route.stack.length > 1 && layer.route.stack[0].name === 'attemptLimit';
  };
  for (const p of ['/login', '/verify-otp', '/send-otp', '/forgot-password', '/reset-password']) {
    assert.equal(guarded(p), true, p);
  }
});
