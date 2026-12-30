import test from 'node:test';
import assert from 'node:assert/strict';
import { PRODUCT_LABELS, countByProduct, loanKindLabel, productNameOf, paidByProduct } from './productTypes.js';

test('all three kinds of product have a name', () => {
  assert.deepEqual(PRODUCT_LABELS, { credit_card: 'Credit Card', loan: 'Loan', account: 'Account' });
});

test('countByProduct counts accounts as their own kind', () => {
  const leads = ['credit_card', 'account', 'loan', 'account', undefined].map((productType) => ({ productType }));
  assert.deepEqual(countByProduct(leads), [
    { name: 'Credit Card', value: 1 }, { name: 'Loan', value: 1 }, { name: 'Account', value: 2 },
  ]);
});

test('loanKindLabel names every kind of loan; only a personal loan is called one', () => {
  assert.deepEqual(['mortgage', 'business', 'investor', 'auto_loan', 'pos_loan', 'personal', 'buyout'].map(loanKindLabel),
    ['Mortgage', 'Business Loan', 'Investor Loan', 'Car Loan', 'POS Loan', 'Personal Loan', 'Personal Loan']);
});

test('productNameOf: the name of the product of a lead, also of an account; else its kind', () => {
  assert.equal(productNameOf({ productType: 'credit_card', cardProduct: { name: 'Gold Card' } }), 'Gold Card');
  assert.equal(productNameOf({ productType: 'loan', loanProduct: { name: 'Salary Loan' } }), 'Salary Loan');
  assert.equal(productNameOf({ productType: 'account', accountProduct: { name: 'Smart Savings' } }), 'Smart Savings');
  assert.equal(productNameOf({ productType: 'account' }), 'Account');
  assert.equal(productNameOf({ productType: 'loan', loanProduct: {} }), 'Loan');
  assert.equal(productNameOf({}), undefined);
});

test('paid per product: cards, loans and accounts add up to the total', () => {
  const paid = (productType, grossCommission) => ({ productType, grossCommission, commissionStatus: 'paid' });
  const leads = [paid('credit_card', 850), paid('loan', 2000), paid('account', 1500), paid('account', 500), { ...paid('loan', 9), commissionStatus: 'pending' }];
  assert.deepEqual(paidByProduct(leads), [
    { type: 'credit_card', label: 'Credit Card', count: 1, amount: 850 },
    { type: 'loan', label: 'Loan', count: 1, amount: 2000 },
    { type: 'account', label: 'Account', count: 2, amount: 2000 },
  ]);
});
