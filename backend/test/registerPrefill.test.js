const test = require('node:test');
const assert = require('node:assert');
const jwt = require('jsonwebtoken');
const { resolveUaepassFields } = require('../utils/uaepassPrefill');

const SECRET = 'test-secret';
const MSG = 'UAE PASS session expired, please sign in with UAE PASS again';
const sign = (payload, opts = { expiresIn: '30m' }) => jwt.sign(payload, SECRET, opts);

test('valid prefill gives sub and emiratesId from token', () => {
  const t = sign({ sub: 'S1', emiratesId: '784-1', _uaepass: true });
  assert.deepStrictEqual(resolveUaepassFields({ uaepassPrefill: t }, SECRET), { uaepassSub: 'S1', emiratesId: '784-1' });
});
// UAE PASS assessment checklist: "UUID attribute is stored" (2026-12-08).
test('valid prefill gives the UAE PASS UUID too, when the token carries one', () => {
  const t = sign({ sub: 'S1', uuid: 'U1', emiratesId: '784-1', _uaepass: true });
  assert.deepStrictEqual(resolveUaepassFields({ uaepassPrefill: t }, SECRET), { uaepassSub: 'S1', uaepassUuid: 'U1', emiratesId: '784-1' });
});
test('valid prefill gives the UAE PASS title too, when the token carries one; a raw body title is ignored', () => {
  const t = sign({ sub: 'S1', title: 'Ms', _uaepass: true });
  assert.strictEqual(resolveUaepassFields({ uaepassPrefill: t }, SECRET).uaepassTitle, 'Ms');
  const plain = sign({ sub: 'S1', _uaepass: true });
  assert.strictEqual(resolveUaepassFields({ uaepassPrefill: plain, uaepassTitle: 'RAW' }, SECRET).uaepassTitle, undefined);
  assert.strictEqual(resolveUaepassFields({ uaepassTitle: 'RAW' }, SECRET).uaepassTitle, undefined);
});
test('a raw uaepassUuid in the body is never used', () => {
  const t = sign({ sub: 'S1', _uaepass: true });
  assert.strictEqual(resolveUaepassFields({ uaepassPrefill: t, uaepassUuid: 'RAW' }, SECRET).uaepassUuid, undefined);
});
test('verified token emiratesId wins over a typed body value', () => {
  const t = sign({ sub: 'S1', emiratesId: '784-1', _uaepass: true });
  assert.strictEqual(resolveUaepassFields({ uaepassPrefill: t, emiratesId: '784-2' }, SECRET).emiratesId, '784-1');
});
test('typed body emiratesId is used when the token has none', () => {
  const t = sign({ sub: 'S1', _uaepass: true });
  assert.strictEqual(resolveUaepassFields({ uaepassPrefill: t, emiratesId: '784-2' }, SECRET).emiratesId, '784-2');
});
test('expired token errors', () => {
  const t = sign({ sub: 'S1', _uaepass: true }, { expiresIn: '-1s' });
  assert.deepStrictEqual(resolveUaepassFields({ uaepassPrefill: t }, SECRET), { error: MSG });
});
test('garbage token errors', () => {
  assert.deepStrictEqual(resolveUaepassFields({ uaepassPrefill: 'nope' }, SECRET), { error: MSG });
});
test('wrong secret errors', () => {
  const t = jwt.sign({ sub: 'S1', _uaepass: true }, 'other');
  assert.deepStrictEqual(resolveUaepassFields({ uaepassPrefill: t }, SECRET), { error: MSG });
});
test('token without _uaepass errors', () => {
  const t = sign({ sub: 'S1' });
  assert.deepStrictEqual(resolveUaepassFields({ uaepassPrefill: t }, SECRET), { error: MSG });
});
// 2026-12-08: a UAE PASS id is only ever taken from the verified prefill token (the website used to send it raw).
test('no prefill: a raw uaepassSub is ignored, the typed emiratesId passes', () => {
  assert.deepStrictEqual(resolveUaepassFields({ uaepassSub: 'RAW', uaepassUuid: 'RAW', emiratesId: 'E' }, SECRET), { emiratesId: 'E' });
});

const { resolveVerifiedUaepass } = require('../utils/uaepassPrefill');

test('resolveVerifiedUaepass: a valid prefill gives sub and emiratesId from the token', () => {
  const t = sign({ sub: 'S1', emiratesId: '784-1', _uaepass: true });
  assert.deepStrictEqual(resolveVerifiedUaepass({ uaepassPrefill: t, emiratesId: '784-2' }, SECRET), { uaepassSub: 'S1', emiratesId: '784-1' });
});
test('resolveVerifiedUaepass: without a prefill a raw uaepassSub is ignored', () => {
  assert.deepStrictEqual(resolveVerifiedUaepass({ uaepassSub: 'RAW', emiratesId: 'E' }, SECRET), { emiratesId: 'E' });
});
test('resolveVerifiedUaepass: a bad prefill errors', () => {
  assert.deepStrictEqual(resolveVerifiedUaepass({ uaepassPrefill: 'nope' }, SECRET), { error: MSG });
});
