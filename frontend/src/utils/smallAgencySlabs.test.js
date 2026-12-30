import test from 'node:test';
import assert from 'node:assert/strict';
import {
  slabEndText, slabsError, exampleText, slabsInWords, slabSetInWords, addSlab,
  setInMonth, slabDraft, slabDraftChanged, slabMonthNote,
} from './smallAgencySlabs.js';

const CARDS = [{ from: 1, extra: 0 }, { from: 51, extra: 50 }, { from: 101, extra: 100 }];
const LOANS = [{ from: 0, extra: 0 }, { from: 1000000, extra: 0.1 }];

test('a slab ends where the next one starts', () => {
  assert.deepEqual(CARDS.map((_, i) => slabEndText(CARDS, i, 'credit_card')), ['to 50', 'to 100', 'and more']);
  assert.deepEqual(LOANS.map((_, i) => slabEndText(LOANS, i, 'loan')), ['to below AED 1,000,000', 'and more']);
  assert.equal(slabEndText([{ from: 1, extra: 0 }, { from: null, extra: null }], 0, 'account'), '');
});

test('slabsError: what cannot be saved', () => {
  assert.equal(slabsError([], 'credit_card'), null, 'no slabs = no bonus');
  assert.equal(slabsError(CARDS, 'credit_card'), null);
  assert.equal(slabsError(LOANS, 'loan'), null);
  assert.match(slabsError([{ from: 1, extra: null }], 'credit_card'), /Fill in/);
  assert.match(slabsError([{ from: 1, extra: 0 }, { from: null, extra: 5 }], 'credit_card'), /Fill in/);
  assert.match(slabsError([{ from: 1, extra: 0 }, { from: 1, extra: 5 }], 'credit_card'), /higher than the one before/);
  assert.match(slabsError([{ from: 1, extra: 0 }, { from: 50.5, extra: 5 }], 'account'), /whole number/);
  assert.match(slabsError([{ from: 0, extra: 101 }], 'loan'), /100%/);
});

test('addSlab: the first one starts at 1 (loans at 0)', () => {
  assert.deepEqual(addSlab([], 'credit_card'), [{ from: 1, extra: 0 }]);
  assert.deepEqual(addSlab([], 'loan'), [{ from: 0, extra: 0 }]);
  assert.deepEqual(addSlab([{ from: 1, extra: 0 }], 'credit_card'), [{ from: 1, extra: 0 }, { from: null, extra: null }]);
});

test('exampleText: worked out from the slabs and the tick', () => {
  assert.equal(
    exampleText({ slabs: CARDS, countFrom: 'first' }, 'credit_card'),
    'Example: 110 cards in the month = 110 × AED 100 = AED 11,000 bonus.',
  );
  assert.equal(
    exampleText({ slabs: CARDS, countFrom: 'slab' }, 'credit_card'),
    'Example: 110 cards in the month = 50 × AED 0 + 50 × AED 50 + 10 × AED 100 = AED 3,500 bonus.',
  );
  assert.equal(
    exampleText({ slabs: LOANS, countFrom: 'first' }, 'loan'),
    'Example: loans of AED 1,500,000 in the month = 0.1% of AED 1,500,000 = AED 1,500 bonus.',
  );
  assert.equal(
    exampleText({ slabs: LOANS, countFrom: 'slab' }, 'loan'),
    'Example: loans of AED 1,500,000 in the month = 0% of AED 1,000,000 + 0.1% of AED 500,000 = AED 500 bonus.',
  );
  assert.equal(exampleText({ slabs: [], countFrom: 'first' }, 'loan'), 'No slabs: there is no bonus for loans.');
  assert.equal(exampleText({ slabs: [{ from: 1, extra: null }], countFrom: 'first' }, 'account'), '', 'not filled in yet');
});

test('slabs in words', () => {
  assert.equal(slabsInWords({ slabs: CARDS, countFrom: 'first' }, 'credit_card'), '1 to 50: no extra. 51 to 100: AED 50. 101 and more: AED 100. Counted from number 1.');
  assert.equal(slabsInWords({ slabs: LOANS, countFrom: 'slab' }, 'loan'), "AED 0 to below AED 1,000,000: no extra. AED 1,000,000 and more: 0.1%. Counted from the slab's first amount.");
  assert.equal(slabsInWords({ slabs: [{ from: 1, extra: 0 }, { from: 2, extra: 25 }], countFrom: 'first' }, 'account'), '1: no extra. 2 and more: AED 25. Counted from number 1.');
  assert.equal(slabsInWords({ slabs: [], countFrom: 'first' }, 'loan'), 'No slabs, no bonus.');
});

test('a saved set in words: own, back to common', () => {
  const own = { fromMonth: '2026-12', useCommon: false, countFrom: 'first', slabs: [{ from: 1, extra: 20 }] };
  assert.equal(slabSetInWords(own, 'account'), 'From December 2026: 1 and more: AED 20. Counted from number 1.');
  assert.equal(slabSetInWords({ fromMonth: '2027-01', useCommon: true, slabs: [] }, 'account'), 'From January 2027: common slabs.');
});

const own = (fromMonth, extra, more = {}) => ({ fromMonth, useCommon: false, countFrom: 'slab', slabs: [{ from: 1, extra }], ...more });

test('setInMonth: the newest set that has started', () => {
  const sets = [own('2026-12', 12), own('2026-10', 10)];
  assert.equal(setInMonth(sets, '2026-09'), null);
  assert.equal(setInMonth(sets, '2026-11').slabs[0].extra, 10);
  assert.equal(setInMonth(sets, '2027-03').slabs[0].extra, 12);
});

test('slabDraft: an agency without own slabs starts on the common ones', () => {
  const common = { fromMonth: '2026-01', countFrom: 'first', slabs: CARDS };
  assert.deepEqual(slabDraft({ sets: [], common }, '2026-12', true), { fromMonth: '2026-12', useCommon: true, countFrom: 'first', slabs: CARDS });
  assert.deepEqual(slabDraft({ sets: [own('2026-11', 9)], common }, '2026-12', true), { fromMonth: '2026-12', useCommon: false, countFrom: 'slab', slabs: [{ from: 1, extra: 9 }] });
  assert.equal(slabDraft({ sets: [own('2026-12', 0, { useCommon: true, slabs: [] }), own('2026-11', 9)], common }, '2026-12', true).useCommon, true);
  assert.deepEqual(slabDraft({ sets: [] }, '2026-12', false), { fromMonth: '2026-12', useCommon: false, countFrom: 'first', slabs: [] }, 'the common set itself');
});

test('slabDraftChanged: compared with what counts in the picked month', () => {
  const data = { sets: [own('2026-12', 9)], common: null };
  const draft = slabDraft(data, '2026-12', true);
  assert.equal(slabDraftChanged(draft, data, true), false);
  assert.equal(slabDraftChanged({ ...draft, countFrom: 'first' }, data, true), true);
  assert.equal(slabDraftChanged({ ...draft, slabs: [{ from: 1, extra: 10 }] }, data, true), true);
  assert.equal(slabDraftChanged({ ...draft, fromMonth: '2026-10' }, data, true), true, 'the same slabs, but earlier');
  assert.equal(slabDraftChanged({ ...draft, fromMonth: '2027-02' }, data, true), false);
  assert.equal(slabDraftChanged({ ...draft, useCommon: true }, data, true), true);
  const onCommon = slabDraft({ sets: [], common: null }, '2026-12', true);
  assert.equal(slabDraftChanged({ ...onCommon, slabs: [{ from: 1, extra: 1 }] }, { sets: [], common: null }, true), false, 'hidden rows do not count');
});

test('slabMonthNote: what the chosen month means', () => {
  const sets = [own('2026-12', 12), own('2026-08', 8)];
  assert.equal(slabMonthNote(sets, '2026-12', '2026-12'), 'December 2026 is still running: the whole month uses the new slabs.');
  assert.equal(
    slabMonthNote(sets, '2026-10', '2026-12'),
    'Bonuses from October 2026 that are not paid yet are worked out with the new slabs. Paid ones stay as they are. From December 2026 the slabs saved for that month are used.',
  );
  assert.equal(slabMonthNote([], '2027-01', '2026-12'), 'The new slabs start in January 2027. Until then nothing changes.');
});
