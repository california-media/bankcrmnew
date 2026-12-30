import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canSeeRates, canChangeRates, partnerName, workOutLevel, withEdit, rowState, bracketsToSave,
  hasOwnAmounts, filterRates, banksOf, historyRow,
} from './smallAgencyRates.js';

const level = (over = {}) => ({
  level: 'a', minimumSalary: 5000, bankPays: 850, normalAgent: 60, defaultTotal: 70,
  ownTotal: null, ownAgentAmount: null, checkAmount: false, ...over,
});
const row = (levels, over = {}) => ({
  product: { _id: 'p1', name: '365 Cashback', bank: { _id: 'b1', name: 'ADCB' } }, productType: 'credit_card', levels, ...over,
});

test('who may see and change the amounts', () => {
  const admin = (adminScope) => ({ role: 'admin', adminScope });
  assert.deepEqual([undefined, 'finance', 'coordinator', 'product', 'leads'].map((s) => canSeeRates(admin(s))), [true, true, false, false, false]);
  assert.deepEqual([null, 'finance', 'coordinator'].map((s) => canChangeRates(admin(s))), [true, false, false]);
  assert.equal(canSeeRates({ role: 'agent' }), false);
  assert.equal(canSeeRates(null), false);
});

test('partnerName: the company of a small agency, else name, else email', () => {
  assert.equal(partnerName({ isSmallAgency: true, companyName: 'City Finance LLC', name: 'Omar' }), 'City Finance LLC');
  assert.equal(partnerName({ isSmallAgency: true, name: 'Omar' }), 'Omar');
  assert.equal(partnerName({ isSmallAgency: false, companyName: 'Sam Trading', name: 'Sam' }), 'Sam');
  assert.equal(partnerName(null), '');
  assert.equal(partnerName({ name: 'Omar', email: 'o@t.ae' }), 'Omar');
  assert.equal(partnerName({ email: 'o@t.ae' }), 'o@t.ae');
});

test('workOutLevel: empty = the default, 0 is a real 0', () => {
  const l = workOutLevel(level());
  assert.deepEqual([l.total, l.agentAmount, l.agentTooHigh, l.agentCut, l.aboveBank], [70, 60, false, false, false]);
  const zero = workOutLevel(level({ ownTotal: 100 }), { total: 0 });
  assert.deepEqual([zero.total, zero.agentAmount, zero.agentCut], [0, 0, true]);
  assert.equal(workOutLevel(level({ ownTotal: 100 }), { total: null }).total, 70, 'emptied');
});

test('workOutLevel: a typed agent amount above the agency amount is refused, a saved one is only cut', () => {
  assert.equal(workOutLevel(level({ ownTotal: 100 }), { agentAmount: 101 }).agentTooHigh, true);
  assert.equal(workOutLevel(level({ ownTotal: 100 }), { agentAmount: 100 }).agentTooHigh, false);
  assert.equal(workOutLevel(level({ ownTotal: 100, ownAgentAmount: 60 }), { total: 50 }).agentTooHigh, true, 'the agency amount went below it');
  const saved = workOutLevel(level({ ownTotal: 50, ownAgentAmount: 60 }));
  assert.deepEqual([saved.agentTooHigh, saved.agentCut, saved.agentAmount], [false, true, 50]);
  const lowered = workOutLevel(level(), { total: 50 });
  assert.deepEqual([lowered.agentTooHigh, lowered.agentCut, lowered.agentAmount], [false, true, 50], 'the default agent amount is cut');
});

test('workOutLevel: above the bank, alone or with the slab extra', () => {
  const at = (edit, extra) => { const l = workOutLevel(level({ bankPays: 200 }), edit, extra); return [l.aboveBank, l.aboveBankWithBonus]; };
  assert.deepEqual(at({ total: 200 }), [false, false]);
  assert.deepEqual(at({ total: 201 }), [true, true]);
  assert.deepEqual(at({ total: 150 }, 50), [false, false]);
  assert.deepEqual(at({ total: 151 }, 50), [false, true]);
  const loan = workOutLevel(level({ bankPays: 1.3, ownTotal: 1.1 }), undefined, 0.2);
  assert.equal(loan.aboveBankWithBonus, false, '1.1 + 0.2 is 1.3, not a bit more');
});

test('withEdit: typing the saved amount again is no change', () => {
  const r = row([level({ ownTotal: 100 }), level({ level: 'b' })]);
  const one = withEdit({}, r, 'a', 'total', 120);
  assert.deepEqual(one, { p1: { a: { total: 120 } } });
  const two = withEdit(one, r, 'b', 'agentAmount', 0);
  assert.deepEqual(two, { p1: { a: { total: 120 }, b: { agentAmount: 0 } } });
  assert.deepEqual(withEdit(two, r, 'a', 'total', 100), { p1: { b: { agentAmount: 0 } } });
  assert.deepEqual(withEdit(one, r, 'a', 'total', 100), {});
  assert.deepEqual(withEdit({}, r, 'b', 'total', null), {});
});

test('rowState and bracketsToSave: only what was typed is sent', () => {
  const r = row([level({ ownTotal: 100 }), level({ level: 'b' })]);
  assert.deepEqual(rowState(r), { edited: false, blocked: false, canSave: false });
  const edit = { a: { total: null }, b: { agentAmount: 40 } };
  assert.deepEqual(rowState(r, edit), { edited: true, blocked: false, canSave: true });
  assert.deepEqual(bracketsToSave(r, edit), [{ level: 'a', total: null }, { level: 'b', agentAmount: 40 }]);
  assert.deepEqual(rowState(r, { b: { agentAmount: 400 } }), { edited: true, blocked: true, canSave: false });
});

test('"Check amount" can be saved as it is', () => {
  const r = row([level({ checkAmount: true }), level({ level: 'b', ownTotal: 90 })]);
  assert.equal(rowState(r).canSave, true);
  assert.deepEqual(bracketsToSave(r), [{ level: 'a' }, { level: 'b' }]);
});

test('hasOwnAmounts, filterRates, banksOf', () => {
  const rows = [row([level()]), row([level({ ownAgentAmount: 0 })], { product: { _id: 'p2', name: 'Cash+', bank: { _id: 'b2', name: 'HSBC' } } }), row([], { product: { _id: 'p3', name: 'No levels', bank: null } })];
  assert.equal(hasOwnAmounts(rows), true);
  assert.equal(hasOwnAmounts([rows[0]]), false);
  const names = (filter) => filterRates(rows, filter).map((r) => r.product.name);
  assert.deepEqual(names({}), ['365 Cashback', 'Cash+'], 'a product without salary levels has no amounts');
  assert.deepEqual(names({ bank: 'b2' }), ['Cash+']);
  assert.deepEqual(names({ search: 'adcb' }), ['365 Cashback']);
  assert.deepEqual(names({ bank: 'b2', search: 'adcb' }), []);
  assert.deepEqual(banksOf(rows), [{ value: 'b1', label: 'ADCB' }, { value: 'b2', label: 'HSBC' }]);
});

test('historyRow: amounts, permission and slabs in words', () => {
  const base = { _id: 'h', byName: 'Admin', createdAt: '2026-12-29T10:00:00Z' };
  assert.deepEqual(historyRow({
    ...base, kind: 'rate', productType: 'credit_card', productName: 'ADCB 365 Cashback',
    changes: [{ field: 'total', minimumSalary: 5000, from: null, to: 100 }, { field: 'agentAmount', minimumSalary: 5000, from: 60, to: 0 }],
  }), {
    _id: 'h', createdAt: base.createdAt, byName: 'Admin', subject: 'ADCB 365 Cashback', type: 'Cards',
    lines: [
      { label: 'Agency gets, salary from 5,000', from: 'Default', to: 'AED 100' },
      { label: 'Its agents get, salary from 5,000', from: 'AED 60', to: 'AED 0' },
    ],
  });
  assert.deepEqual(historyRow({ ...base, kind: 'rate', productType: 'loan', productName: 'Loan', changes: [{ field: 'total', minimumSalary: 0, from: 1, to: 1.2 }] }).lines, [
    { label: 'Agency gets, any salary', from: '1%', to: '1.2%' },
  ]);
  const permission = historyRow({ ...base, kind: 'permission', changes: [{ field: 'canSetAgentRates', from: false, to: true }] });
  assert.deepEqual([permission.subject, permission.lines], ["May change its agents' amounts", [{ label: '', from: 'Off', to: 'On' }]]);
  const slab = (common) => historyRow({ ...base, kind: 'slab', common, productType: 'account', changes: [{ field: 'slabs', from: null, to: { fromMonth: '2026-12', useCommon: false, countFrom: 'first', slabs: [{ from: 1, extra: 20 }] } }] });
  assert.deepEqual([slab().subject, slab().type, slab().lines], ['Slabs', 'Accounts', [{ label: '', from: '', to: 'From December 2026: 1 and more: AED 20. Counted from number 1.' }]]);
  assert.deepEqual([slab(true).subject, slab(true).lines[0].from], ['Common slabs', '']);
});
