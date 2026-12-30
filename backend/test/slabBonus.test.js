const test = require('node:test');
const assert = require('node:assert/strict');
const s = require('../services/slabBonus.service');

// The sums of the monthly slab bonus. Pure: no DB.

const CARDS = [{ from: 1, extra: 0 }, { from: 51, extra: 50 }, { from: 101, extra: 100 }];
const LOANS = [{ from: 0, extra: 0 }, { from: 1_000_000, extra: 0.1 }];
const cards = (n) => Array.from({ length: n }, (_, i) => ({ _id: `c${i + 1}` }));
const loans = (...amounts) => amounts.map((loanAmount, i) => ({ _id: `l${i + 1}`, loanAmount }));
const total = (type, leads, countFrom, slabs) => s.workOut(type, leads, { countFrom, slabs }).total;

test('cards: 120 cards, both tick positions (the example in the design)', () => {
  assert.equal(total('credit_card', cards(120), 'first', CARDS), 12000);
  assert.equal(total('credit_card', cards(120), 'slab', CARDS), 50 * 0 + 50 * 50 + 20 * 100);
});

test('cards: one below, at and above a slab start', () => {
  const at = (n) => [total('credit_card', cards(n), 'first', CARDS), total('credit_card', cards(n), 'slab', CARDS)];
  assert.deepEqual(at(50), [0, 0]);
  assert.deepEqual(at(51), [2550, 50]);
  assert.deepEqual(at(100), [5000, 2500]);
  assert.deepEqual(at(101), [10100, 2600]);
});

test('loans: the total decides the slab, one loan is split over two slabs', () => {
  assert.equal(total('loan', loans(900000, 600000), 'first', LOANS), 1500);
  assert.equal(total('loan', loans(900000, 600000), 'slab', LOANS), 500);
  const { items } = s.workOut('loan', loans(900000, 600000), { countFrom: 'slab', slabs: LOANS });
  assert.deepEqual(items.map((i) => i.extra), [0, 500]);
  assert.deepEqual(items.map((i) => i.amount), [900000, 600000]);
});

test('loans: just below, at and above the slab start; no amount counts as 0', () => {
  assert.equal(total('loan', loans(999999), 'first', LOANS), 0);
  assert.equal(total('loan', loans(1000000), 'first', LOANS), 1000);
  assert.equal(total('loan', loans(1000000), 'slab', LOANS), 0);
  assert.equal(total('loan', loans(1000001, undefined), 'slab', LOANS), 0);
  assert.equal(total('loan', loans(1000100, undefined), 'slab', LOANS), 0.1);
});

test('the total is exactly the sum of the rounded parts', () => {
  const r = s.workOut('loan', loans(333333, 333333, 333334), { countFrom: 'first', slabs: [{ from: 0, extra: 0.07 }] });
  assert.equal(r.total, Math.round(r.items.reduce((sum, i) => sum + i.extra, 0) * 100) / 100);
  assert.deepEqual(r.items.map((i) => i.extra), [233.33, 233.33, 233.33]);
});

test('slab reached and what is missing to the next better one', () => {
  const r = (type, leads, slabs) => { const { reached, next, count, loanTotal } = s.workOut(type, leads, { countFrom: 'first', slabs }); return { reached, next, count, loanTotal }; };
  assert.deepEqual(r('credit_card', cards(43), CARDS), { reached: CARDS[0], next: { ...CARDS[1], missing: 8 }, count: 43, loanTotal: 0 });
  assert.deepEqual(r('credit_card', [], CARDS), { reached: null, next: { ...CARDS[1], missing: 51 }, count: 0, loanTotal: 0 });
  assert.deepEqual(r('credit_card', cards(101), CARDS).next, null);
  assert.deepEqual(r('loan', loans(400000), LOANS), { reached: LOANS[0], next: { ...LOANS[1], missing: 600000 }, count: 1, loanTotal: 400000 });
});

test('no slabs: no bonus', () => {
  assert.deepEqual(s.workOut('credit_card', cards(3), null), { items: [{ lead: 'c1', extra: 0, amount: 0 }, { lead: 'c2', extra: 0, amount: 0 }, { lead: 'c3', extra: 0, amount: 0 }], total: 0, count: 3, loanTotal: 0, reached: null, next: null });
  assert.equal(total('credit_card', cards(3), 'first', []), 0);
});

// ---- which slabs apply ----

const A = 'aaaaaaaaaaaaaaaaaaaaaaaa';
const B = 'bbbbbbbbbbbbbbbbbbbbbbbb';
const set = (agency, fromMonth, extra, more = {}) => ({ agency, productType: 'credit_card', fromMonth, countFrom: 'first', slabs: [{ from: 1, extra }], ...more });

test('slabsFor: the newest set that has started; the own one before the common one', () => {
  const sets = [set(null, '2026-10', 10), set(null, '2026-12', 12), set(A, '2026-11', 99), set(A, '2027-01', 0, { useCommon: true, slabs: [] })];
  const extra = (agency, month) => s.slabsFor(sets, agency, 'credit_card', month)?.slabs[0].extra;
  assert.equal(extra(B, '2026-09'), undefined);
  assert.equal(extra(B, '2026-11'), 10);
  assert.equal(extra(B, '2026-12'), 12);
  assert.equal(extra(A, '2026-10'), 10);
  assert.equal(extra(A, '2026-12'), 99);
  assert.equal(extra(A, '2027-02'), 12, 'back to the common set');
  assert.equal(s.slabsFor(sets, A, 'credit_card', '2026-12').source, 'own');
  assert.equal(s.slabsFor(sets, A, 'credit_card', '2027-02').source, 'common');
  assert.equal(s.slabsFor(sets, A, 'loan', '2026-12'), null, 'each product type has its own');
});

test('checkSlabs: what admin may save', () => {
  const bad = (type, slabs) => assert.throws(() => s.checkSlabs(type, slabs), (e) => e.status === 400, JSON.stringify(slabs));
  assert.deepEqual(s.checkSlabs('credit_card', [{ from: '1', extra: '0' }, { from: 51, extra: 50.256 }]), [{ from: 1, extra: 0 }, { from: 51, extra: 50.26 }]);
  assert.deepEqual(s.checkSlabs('loan', [{ from: 0, extra: 0.0512 }]), [{ from: 0, extra: 0.0512 }]);
  assert.deepEqual(s.checkSlabs('account', []), []);
  bad('credit_card', 'x');
  bad('credit_card', [{ from: 2, extra: 1 }]); // starts at 1
  bad('loan', [{ from: 1, extra: 1 }]); // starts at 0
  bad('credit_card', [{ from: 1, extra: 1 }, { from: 1, extra: 2 }]); // rising
  bad('credit_card', [{ from: 1, extra: 1 }, { from: 50.5, extra: 2 }]); // whole numbers
  bad('credit_card', [{ from: 1, extra: -1 }]);
  bad('credit_card', [{ from: 1, extra: '' }]);
  bad('loan', [{ from: 0, extra: 101 }]);
  bad('credit_card', [1, 2, 3, 4, 5].map((from) => ({ from, extra: from }))); // at most 4
});

// ---- which leads count in which month ----

const at = (iso, more = {}) => ({ status: 'approved', changedAt: new Date(iso), ...more });
const lead = (_id, history, more = {}) => ({ _id, smallAgency: A, productType: 'credit_card', status: 'approved', statusHistory: history, ...more });
const ids = (month, leads, records = []) => s.leadsOfMonth(leads, month, records).map((l) => l._id);

test('leadsOfMonth: Dubai time decides the month', () => {
  const leads = [
    lead('last-second', [at('2026-11-30T19:59:59.999Z')]), // 23:59:59 in Dubai
    lead('first-second', [at('2026-11-30T20:00:00.000Z')]), // 00:00 on 1 December in Dubai
  ];
  assert.deepEqual(ids('2026-11', leads), ['last-second']);
  assert.deepEqual(ids('2026-12', leads), ['first-second']);
});

test('leadsOfMonth: latest real approval, in order of approval; the ones that do not count', () => {
  const leads = [
    lead('b', [at('2026-11-20T08:00:00Z')]),
    lead('a', [at('2026-11-02T08:00:00Z')]),
    lead('again', [at('2026-10-05T08:00:00Z'), { status: 'submitted', changedAt: new Date('2026-10-06T08:00:00Z') }, at('2026-11-10T08:00:00Z')]),
    lead('rejected', [at('2026-11-03T08:00:00Z')], { status: 'rejected' }),
    lead('clawed', [at('2026-11-03T08:00:00Z')], { clawedBackAt: new Date() }),
    lead('agency-was-off', [at('2026-11-03T08:00:00Z')], { slabCounts: false }),
    lead('excel-disbursed', [], { status: 'disbursed' }), // no approval date
    lead('disbursed', [at('2026-11-05T08:00:00Z'), { status: 'disbursed', changedAt: new Date('2026-12-05T08:00:00Z') }], { status: 'disbursed' }),
    lead('undone-rejection', [at('2026-11-04T08:00:00Z'), at('2026-12-01T08:00:00Z', { restored: true })]),
  ];
  assert.deepEqual(ids('2026-11', leads), ['a', 'undone-rejection', 'disbursed', 'again', 'b']);
  assert.deepEqual(ids('2026-10', leads), []);
  assert.deepEqual(ids('2026-12', leads), []);
});

test('leadsOfMonth: a lead with a paid extra never counts again', () => {
  const paid = lead('x', [at('2026-11-04T08:00:00Z')], { slabBonus: { payout: 'p', month: '2026-11', extra: 50 } });
  assert.deepEqual(ids('2026-11', [paid]), []);
  assert.deepEqual(ids('2026-12', [paid]), []);
});

test('leadsOfMonth: a rejection undone after its month was paid counts in the month it came back', () => {
  const record = { agency: A, productType: 'credit_card', month: '2026-11', items: [{ lead: 'was-in', extra: 0 }] };
  const back = [at('2026-11-04T08:00:00Z'), at('2026-12-06T08:00:00Z', { restored: true })];
  const leads = [lead('was-out', back), lead('was-in', back), lead('late', [at('2026-11-04T08:00:00Z')])];
  assert.deepEqual(ids('2026-12', leads, [record]), ['was-out']);
  assert.deepEqual(ids('2026-11', leads, [record]), [], 'a paid month gets no more leads');
  assert.deepEqual(ids('2026-11', leads), ['late', 'was-in', 'was-out'], 'approved at the same moment: always the same order');
});

test('leadsOfMonth: counted in a paid month without an extra, sent again and approved again: not a second time', () => {
  const record = { agency: A, productType: 'credit_card', month: '2026-11', items: [{ lead: 'x', extra: 0 }] };
  const leads = [lead('x', [at('2026-11-04T08:00:00Z'), { status: 'submitted', changedAt: new Date('2026-12-02T08:00:00Z') }, at('2026-12-03T08:00:00Z')])];
  assert.deepEqual(ids('2026-12', leads, [record]), []);
});

// ---- rows ----

const sets = [{ agency: null, productType: 'credit_card', fromMonth: '2026-01', countFrom: 'first', slabs: [{ from: 1, extra: 5 }] }];
const rows = (leads, records = [], more = {}) => s.monthRows({ leads, records, sets, today: new Date('2026-12-29T10:00:00Z'), ...more });

test('monthRows: running, to pay, paid; newest month first', () => {
  const leads = [
    lead('nov1', [at('2026-11-04T08:00:00Z')], { agencyPaymentStatus: 'received' }),
    lead('nov2', [at('2026-11-05T08:00:00Z')], { agencyPaymentStatus: 'pending' }),
    lead('dec', [at('2026-12-04T08:00:00Z')]),
    lead('oct', [at('2026-10-04T08:00:00Z')], { slabBonus: { payout: 'p', month: '2026-10', extra: 5, takenBack: 5 }, status: 'rejected' }),
    lead('other', [at('2026-12-04T08:00:00Z')], { smallAgency: B }),
    lead('loan', [at('2026-11-04T08:00:00Z')], { productType: 'loan', loanAmount: 1000 }),
  ];
  const records = [{ _id: 'p', agency: A, productType: 'credit_card', month: '2026-10', count: 1, loanTotal: 0, countFrom: 'first', slabs: [{ from: 1, extra: 5 }], items: [{ lead: 'oct', extra: 5 }], total: 5, clawbackDeducted: 2, amountSent: 3, paidAt: new Date('2026-11-02T08:00:00Z') }];
  const list = rows(leads, records).map((r) => [r.month, r.productType, r.agencyId, r.status, r.count, r.total, r.waitingForBank, r.takenBack]);
  assert.deepEqual(list, [
    ['2026-12', 'credit_card', A, 'running', 1, 5, 1, 0],
    ['2026-12', 'credit_card', B, 'running', 1, 5, 1, 0],
    ['2026-11', 'credit_card', A, 'pending', 2, 10, 1, 0],
    ['2026-11', 'loan', A, 'none', 1, 0, 1, 0],
    ['2026-10', 'credit_card', A, 'paid', 1, 5, 0, 5],
  ]);
  const paid = rows(leads, records)[4].paid;
  assert.equal(paid.amountSent, 3);
  assert.equal(paid.clawbackDeducted, 2);
});

test('the 51st card reaches the next slab; one of them rejected or clawed back: back to the slab before', () => {
  const two = [{ agency: null, productType: 'credit_card', fromMonth: '2026-01', countFrom: 'first', slabs: [{ from: 1, extra: 0 }, { from: 51, extra: 50 }] }];
  const month = Array.from({ length: 51 }, (_, i) => lead(`n${i}`, [at(`2026-12-0${1 + (i % 9)}T08:00:00Z`)]));
  const row = (leads) => { const r = rows(leads, [], { sets: two })[0]; return [r.count, r.reached.from, r.total]; };
  assert.deepEqual(row(month), [51, 51, 2550]);
  assert.deepEqual(row(month.map((l, i) => (i === 7 ? { ...l, status: 'rejected' } : l))), [50, 1, 0]);
  assert.deepEqual(row(month.map((l, i) => (i === 7 ? { ...l, clawedBackAt: new Date() } : l))), [50, 1, 0]);
  // The month has ended but the bonus is not paid yet: the same.
  const january = { today: new Date('2027-01-05T08:00:00Z'), sets: two };
  const ended = rows(month.map((l, i) => (i === 7 ? { ...l, status: 'rejected' } : l)), [], january)[0];
  assert.deepEqual([ended.status, ended.count, ended.total], ['none', 50, 0]);
});
