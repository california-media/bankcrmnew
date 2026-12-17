const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isValidBankCode, codeFromName, withSuffix, uniqueBankCode, bankCodeTaken, planBankCodes,
} = require('../utils/bankCode');

test('codeFromName: initials, all-caps words kept whole, skip small words', () => {
  assert.equal(codeFromName('Abu Dhabi Commercial Bank'), 'ADCB');
  assert.equal(codeFromName('Emirates NBD'), 'ENBD');
  assert.equal(codeFromName('Commercial Bank of Dubai'), 'CBD');
  assert.equal(codeFromName('First Abu Dhabi Bank'), 'FADB');
  assert.equal(codeFromName('Liv. by Emirates NBD'), 'LENBD');
  assert.equal(codeFromName('Mashreq Al Islami'), 'MAI');
});

test('codeFromName: one word is the word itself, cut to 8, symbols dropped', () => {
  assert.equal(codeFromName('RAKBANK'), 'RAKBANK');
  assert.equal(codeFromName('Liv.'), 'LIV');
  assert.equal(codeFromName('Standardchartered'), 'STANDARD');
  assert.equal(codeFromName('ADCB'), 'ADCB');
});

test('codeFromName: falls back to BANK when nothing usable', () => {
  assert.equal(codeFromName(''), 'BANK');
  assert.equal(codeFromName('بنك'), 'BANK');
  assert.equal(codeFromName('X'), 'BANK');
});

test('isValidBankCode: letters and numbers, 2-12 long', () => {
  assert.equal(isValidBankCode('ENBD'), true);
  assert.equal(isValidBankCode('Aafaq'), true);
  assert.equal(isValidBankCode('RAK2'), true);
  assert.equal(isValidBankCode('E'), false);
  assert.equal(isValidBankCode('EN BD'), false);
  assert.equal(isValidBankCode('EN-BD'), false);
  assert.equal(isValidBankCode('ABCDEFGHIJKLM'), false);
  assert.equal(isValidBankCode(''), false);
  assert.equal(isValidBankCode(null), false);
});

test('withSuffix: adds the first free number, case ignored', () => {
  assert.equal(withSuffix('ADCB', new Set()), 'ADCB');
  assert.equal(withSuffix('ADCB', new Set(['adcb'])), 'ADCB2');
  assert.equal(withSuffix('ADCB', new Set(['adcb', 'adcb2'])), 'ADCB3');
});

test('uniqueBankCode: skips codes other banks have, not the bank itself', async () => {
  const banks = [{ _id: 'a', code: 'ENBD' }, { _id: 'b', code: 'enbd2' }, { _id: 'c', code: '' }];
  const Bank = { find: () => ({ lean: async () => banks }) };
  assert.equal(await uniqueBankCode(Bank, 'Emirates NBD'), 'ENBD3');
  assert.equal(await uniqueBankCode(Bank, 'Emirates NBD', 'a'), 'ENBD');
  assert.equal(await uniqueBankCode(Bank, 'Wio Bank'), 'WB');
});

test('bankCodeTaken: case-insensitive exact match, excluding the bank itself', async () => {
  let seen;
  const Bank = { exists: async (f) => { seen = f; return f.code.test('ENBD') ? { _id: 'x' } : null; } };
  assert.equal(await bankCodeTaken(Bank, 'enbd', 'me'), true);
  assert.deepEqual(seen._id, { $ne: 'me' });
  assert.equal(seen.code.test('ENBD2'), false);
  assert.equal(await bankCodeTaken(Bank, 'ADCB'), false);
});

test('planBankCodes: fills blanks, older bank keeps a shared code, others get a number', () => {
  const at = (d) => new Date(`2026-01-${d}T00:00:00Z`);
  const changes = planBankCodes([
    { _id: '1', name: 'National Bank of Ras Al Khaimah', code: 'RAK', createdAt: at('01') },
    { _id: '2', name: 'RAKBANK', code: 'RAK', createdAt: at('02') },
    { _id: '3', name: 'RAKBank', code: 'rak', createdAt: at('03') },
    { _id: '4', name: 'Abu Dhabi Islamic Bank', code: 'ADIB', createdAt: at('04') },
    { _id: '5', name: 'ADIB', code: '', createdAt: at('05') },
    { _id: '6', name: 'Mashreq', code: null, createdAt: at('06') },
    { _id: '7', name: 'Odd', code: 'O-D-D', createdAt: at('07') },
    { _id: '8', name: 'Emirates NBD', code: 'ENBD', createdAt: at('08') },
  ]);
  assert.deepEqual(changes.map((c) => [c._id, c.from, c.to]), [
    ['2', 'RAK', 'RAK2'],
    ['3', 'rak', 'rak3'],
    ['5', '', 'ADIB2'],
    ['6', null, 'MASHREQ'],
    ['7', 'O-D-D', 'ODD'],
  ]);
});

test('planBankCodes: nothing to change when every code is valid and different', () => {
  assert.deepEqual(planBankCodes([
    { _id: '1', name: 'A Bank', code: 'AB' },
    { _id: '2', name: 'C Bank', code: 'CB' },
  ]), []);
});
