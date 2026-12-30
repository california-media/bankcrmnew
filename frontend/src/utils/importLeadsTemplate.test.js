import test from 'node:test';
import assert from 'node:assert/strict';
import { HEADERS } from './importLeadsTemplate.js';

test('import template has a Remarks and a Notes column', () => {
  assert.ok(HEADERS.includes('Remarks'));
  assert.ok(HEADERS.includes('Notes'));
});
