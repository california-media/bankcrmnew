import test from 'node:test';
import assert from 'node:assert/strict';
import { LEAD_VIEWS, getLeadView, CLAWED_BACK, effectiveStatus, countsAsApproved } from './leadViews.js';

const now = new Date().toISOString();
const approved = { status: 'approved', createdAt: now, cpvDone: true, activateDone: true };
const disbursed = { status: 'disbursed', createdAt: now, cpvDone: true, activateDone: true };
const clawedApproved = { ...approved, clawedBackAt: now, commissionStatus: 'clawed_back' };
const clawedDisbursed = { ...disbursed, clawedBackAt: now, commissionStatus: 'clawed_back' };
const matches = (key, lead) => LEAD_VIEWS[key].match(lead);

test('clawed_back view: only leads with clawedBackAt', () => {
  assert.equal(getLeadView('clawed_back').label, 'Clawed back');
  assert.equal(matches('clawed_back', clawedApproved), true);
  assert.equal(matches('clawed_back', clawedDisbursed), true);
  assert.equal(matches('clawed_back', approved), false);
  assert.equal(matches('clawed_back', { status: 'rejected' }), false);
});

test('approved views keep approved / disbursed leads', () => {
  assert.equal(matches('approved', approved), true);
  assert.equal(matches('approved', disbursed), true);
  assert.equal(matches('approved_only', approved), true);
  assert.equal(matches('disbursed', disbursed), true);
  assert.equal(matches('month_approved', approved), true);
  assert.equal(matches('in_pipeline', approved), true);
  assert.equal(matches('cpv_done', approved), true);
  assert.equal(matches('activated', approved), true);
});

test('approved, pipeline and milestone views leave clawed-back leads out', () => {
  for (const key of ['approved', 'approved_only', 'disbursed', 'month_approved', 'in_pipeline', 'cpv_done', 'activated']) {
    assert.equal(matches(key, clawedApproved), false, `${key} / approved`);
    assert.equal(matches(key, clawedDisbursed), false, `${key} / disbursed`);
  }
});

test('a clawed-back lead still counts as submitted and in All', () => {
  assert.equal(matches('all', clawedApproved), true);
  assert.equal(matches('month_submitted', clawedApproved), true);
});

test('month_approved still needs this month', () => {
  assert.equal(matches('month_approved', { status: 'approved', createdAt: '2000-01-01T00:00:00Z' }), false);
});

test('label and colour match the app: red "Clawed back"', () => {
  assert.deepEqual(CLAWED_BACK, { key: 'clawed_back', label: 'Clawed back', color: 'red' });
});

test('effectiveStatus: clawed back wins over approved / disbursed', () => {
  assert.equal(effectiveStatus(clawedApproved), 'clawed_back');
  assert.equal(effectiveStatus(clawedDisbursed), 'clawed_back');
  assert.equal(effectiveStatus(approved), 'approved');
  assert.equal(effectiveStatus({ status: 'submitted' }), 'submitted');
  assert.equal(effectiveStatus({ status: 'approved', commissionStatus: 'clawed_back' }), 'approved');
  assert.equal(effectiveStatus(undefined), undefined);
});

test('countsAsApproved: approved / disbursed, never a clawed-back lead', () => {
  assert.equal(countsAsApproved(approved), true);
  assert.equal(countsAsApproved(disbursed), true);
  assert.equal(countsAsApproved(clawedApproved), false);
  assert.equal(countsAsApproved(clawedDisbursed), false);
  assert.equal(countsAsApproved({ status: 'rejected' }), false);
  assert.equal(countsAsApproved({ status: 'submitted' }), false);
});
