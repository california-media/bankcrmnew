import test from 'node:test';
import assert from 'node:assert/strict';
import { canBeAdded, agentOptions } from './agencyAgents.js';

const ABC = { _id: 'abc', isSmallAgency: true, name: 'Sara', companyName: 'ABC LLC' };
const free = { _id: 'a1', name: 'Omar', email: 'omar@t.ae', phone: '971501234567', isActive: true };

test('who can be added to a small agency', () => {
  assert.equal(canBeAdded(free, 'abc'), true);
  assert.equal(canBeAdded({ ...free, superAgent: { _id: 'xyz' } }, 'abc'), true, 'an agent of another partner moves');
  for (const [why, agent] of [
    ['already here', { ...free, superAgent: ABC }],
    ['switched off', { ...free, isActive: false }],
    ['deleted', { ...free, isDeleted: true }],
    ['a super agent', { ...free, isSuperAgent: true }],
    ['under a processing agency', { ...free, agency: { _id: 'p' } }],
  ]) assert.equal(canBeAdded(agent, 'abc'), false, why);
});

test('the list to pick from: name, email and phone can be searched, and the partner is named', () => {
  const list = [
    { ...free, superAgent: ABC },
    { _id: 'a2', name: 'Zaid', email: 'zaid@t.ae', isActive: true, superAgent: { _id: 'xyz', isSmallAgency: true, name: 'Mona', companyName: 'XYZ' } },
    { _id: 'a3', email: 'noname@t.ae', isActive: true },
    { _id: 'a4', name: 'Ali', email: 'ali@t.ae', phone: '971509999999', isActive: true, superAgent: null },
  ];
  const options = agentOptions(list, 'abc');
  assert.deepEqual(options.map((o) => o.value), ['a4', 'a3', 'a2'], 'sorted by name; the one already here is left out');
  assert.deepEqual(options.map((o) => o.name), ['Ali', 'noname@t.ae', 'Zaid']);
  assert.deepEqual(options.map((o) => o.partner), ['', '', 'XYZ']);
  assert.match(options[0].search, /ali@t\.ae.*971509999999/);
  assert.equal(options[1].label, 'noname@t.ae');
  assert.equal(options[2].label, 'Zaid · zaid@t.ae');
});
