import test from 'node:test';
import assert from 'node:assert/strict';
import { isClawedBack, clawbackNote, clawbackConfirmText, clawbackBlockedReason } from './leadClawback.js';

const fmt = (d) => `D(${d})`;

test('isClawedBack: only when clawedBackAt is set', () => {
  assert.equal(isClawedBack({ clawedBackAt: '2026-11-20T10:00:00Z' }), true);
  assert.equal(isClawedBack({ clawedBackAt: null }), false);
  assert.equal(isClawedBack({}), false);
  assert.equal(isClawedBack(null), false);
});

test('clawbackNote: date and reason, like the app', () => {
  const note = clawbackNote({ clawedBackAt: '2026-11-20', clawbackReason: 'Cancelled by customer' }, fmt);
  assert.equal(note, 'Clawed back on D(2026-11-20): Cancelled by customer');
});

test('clawbackNote: no reason leaves out ": reason"', () => {
  assert.equal(clawbackNote({ clawedBackAt: '2026-11-20' }, fmt), 'Clawed back on D(2026-11-20)');
  assert.equal(clawbackNote({ clawedBackAt: '2026-11-20', clawbackReason: '   ' }, fmt), 'Clawed back on D(2026-11-20)');
});

test('clawbackNote: null when not clawed back', () => {
  assert.equal(clawbackNote({ clawbackReason: 'x' }, fmt), null);
});

const amt = (n) => `AED ${Number(n).toLocaleString()}`;

test('clawbackConfirmText: paid lead with a refund', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: 500 }),
    `The agent's reward for this lead is taken back. ${amt(500)} goes back to your wallet.`,
  );
});

test('clawbackConfirmText: unpaid lead comes off the bill', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: false, refund: 0 }),
    "The agent's reward for this lead is cancelled. The lead is taken off your bill.",
  );
});

test('clawbackConfirmText: paid lead with no refund says nothing about the bill', () => {
  assert.equal(clawbackConfirmText({ paidByAgency: true }), "The agent's reward for this lead is taken back.");
});

test('clawbackConfirmText: netted part of the refund', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: 300, netted: 200 }),
    `The agent's reward for this lead is taken back. ${amt(300)} goes back to your wallet. ${amt(200)} is kept to cover the reward you received.`,
  );
});

test('clawbackConfirmText: fromWallet line', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: false, fromWallet: 150 }),
    `The agent's reward for this lead is cancelled. The lead is taken off your bill. ${amt(150)} will be taken from your wallet to cover the reward you received.`,
  );
});

test('clawbackConfirmText: owe line says it comes from the wallet', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, owe: 1200 }),
    `The agent's reward for this lead is taken back. You will owe ${amt(1200)}; it will be taken from your wallet as money comes in.`,
  );
});

test('clawbackConfirmText: all lines in order (refund, netted, fromWallet, owe)', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: 100, netted: 50, fromWallet: 75, owe: 25 }),
    [
      "The agent's reward for this lead is taken back.",
      `${amt(100)} goes back to your wallet.`,
      `${amt(50)} is kept to cover the reward you received.`,
      `${amt(75)} will be taken from your wallet to cover the reward you received.`,
      `You will owe ${amt(25)}; it will be taken from your wallet as money comes in.`,
    ].join(' '),
  );
});

test('clawbackConfirmText: amounts given as strings are read as numbers', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: '1000', fromWallet: '20' }),
    `The agent's reward for this lead is taken back. ${amt(1000)} goes back to your wallet. ${amt(20)} will be taken from your wallet to cover the reward you received.`,
  );
});

test('clawbackConfirmText: never says "bucket"', () => {
  const text = clawbackConfirmText({ paidByAgency: true, refund: 100, refundToDebt: 40, netted: 50, fromWallet: 75, owe: 25 });
  assert.doesNotMatch(text, /bucket/i);
});

test('clawbackConfirmText: part of the refund pays the clawback debt', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: 500, refundToDebt: 200 }),
    `The agent's reward for this lead is taken back. ${amt(500)} goes back to your wallet; ${amt(200)} of it pays your clawback debt.`,
  );
});

test('clawbackConfirmText: the whole refund pays the clawback debt', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: 500, refundToDebt: 500 }),
    `The agent's reward for this lead is taken back. Your ${amt(500)} refund pays your clawback debt.`,
  );
  // More than the refund (should not happen) reads as the whole refund.
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: '500', refundToDebt: '900' }),
    `The agent's reward for this lead is taken back. Your ${amt(500)} refund pays your clawback debt.`,
  );
});

test('clawbackConfirmText: refundToDebt is ignored when there is no refund', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: false, refundToDebt: 300 }),
    "The agent's reward for this lead is cancelled. The lead is taken off your bill.",
  );
});

test('clawbackConfirmText: refundToDebt line keeps the other lines after it', () => {
  assert.equal(
    clawbackConfirmText({ paidByAgency: true, refund: 100, refundToDebt: 30, netted: 50, owe: 25 }),
    [
      "The agent's reward for this lead is taken back.",
      `${amt(100)} goes back to your wallet; ${amt(30)} of it pays your clawback debt.`,
      `${amt(50)} is kept to cover the reward you received.`,
      `You will owe ${amt(25)}; it will be taken from your wallet as money comes in.`,
    ].join(' '),
  );
});

test('clawbackConfirmText: missing fields count as 0 / not paid', () => {
  const unpaid = "The agent's reward for this lead is cancelled. The lead is taken off your bill.";
  assert.equal(clawbackConfirmText({}), unpaid);
  assert.equal(clawbackConfirmText(undefined), unpaid);
  assert.equal(clawbackConfirmText(null), unpaid);
  assert.equal(clawbackConfirmText({ refund: null, netted: 'x', fromWallet: undefined, owe: -5 }), unpaid);
});

test('clawbackBlockedReason: reason when clawback is not allowed', () => {
  const lead = { clawback: { allowed: false, reason: 'Wait until admin confirms your payment for this lead' } };
  assert.equal(clawbackBlockedReason(lead), 'Wait until admin confirms your payment for this lead');
  assert.equal(clawbackBlockedReason({ clawback: { allowed: false, reason: '  Period ended  ' } }), 'Period ended');
});

test('clawbackBlockedReason: null when allowed, no reason, no clawback info, or already clawed back', () => {
  assert.equal(clawbackBlockedReason({ clawback: { allowed: true, reason: 'x' } }), null);
  assert.equal(clawbackBlockedReason({ clawback: { allowed: false } }), null);
  assert.equal(clawbackBlockedReason({ clawback: { allowed: false, reason: '   ' } }), null);
  assert.equal(clawbackBlockedReason({}), null);
  assert.equal(clawbackBlockedReason(null), null);
  assert.equal(
    clawbackBlockedReason({ clawedBackAt: '2026-11-20', clawback: { allowed: false, reason: 'Already clawed back' } }),
    null,
  );
});
