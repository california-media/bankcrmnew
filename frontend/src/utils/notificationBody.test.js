import test from 'node:test';
import assert from 'node:assert/strict';
import { cleanBody } from './notificationBody.js';

test('cleanBody: a clawback reason with "by" is kept whole', () => {
  const body = 'Reward of AED 500 for Sara Ali was clawed back. Cancelled by customer';
  assert.equal(cleanBody(body, 'reward_clawed_back'), body);
  const admin = 'Acme Agency clawed back LD-0042 (Sara Ali). Closed by the bank: fraud check';
  assert.equal(cleanBody(admin, 'reward_clawed_back'), admin);
});

test('cleanBody: an announcement with "by" is kept whole', () => {
  const body = 'Submit your card leads by Friday to win double coins.';
  assert.equal(cleanBody(body, 'announcement'), body);
});

test('cleanBody: other types still drop the actor suffix', () => {
  assert.equal(cleanBody('Lead LD-1 assigned by Omar Khan', 'lead_assigned'), 'Lead LD-1 assigned');
  assert.equal(cleanBody('Sara Ali submitted by Omar', 'lead_created'), 'Sara Ali');
});

test('cleanBody: a missing body is an empty line', () => {
  assert.equal(cleanBody(undefined, 'reward_clawed_back'), '');
  assert.equal(cleanBody(null, 'note_added'), '');
});
