import test from 'node:test';
import assert from 'node:assert/strict';
import { withScheme } from './linkUrl.js';

test('adds https:// when no scheme is typed', () => {
  assert.equal(withScheme('bank.ae/offer'), 'https://bank.ae/offer');
  assert.equal(withScheme('www.fab.ae'), 'https://www.fab.ae');
});

test('keeps links that already have a scheme', () => {
  assert.equal(withScheme('https://fab.ae'), 'https://fab.ae');
  assert.equal(withScheme('HTTP://fab.ae'), 'HTTP://fab.ae');
  assert.equal(withScheme('mailto:help@fab.ae'), 'mailto:help@fab.ae');
  assert.equal(withScheme('tel:+971600525500'), 'tel:+971600525500');
});

test('keeps links on the same site as they are', () => {
  assert.equal(withScheme('/cards/fab-cashback'), '/cards/fab-cashback');
  assert.equal(withScheme('#fees'), '#fees');
});

test('trims spaces', () => {
  assert.equal(withScheme('  fab.ae  '), 'https://fab.ae');
  assert.equal(withScheme('   '), '');
});
