import test from 'node:test';
import assert from 'node:assert/strict';
import { needsCustomerLink, customerLinkUrl, customerLinkWhatsApp, customerLinkTimeLeft, linkFormValues, linkProduct } from './customerLink.js';

test('only an agent with a product on the referral form sends a link', () => {
  assert.equal(needsCustomerLink('agent', { referralVisible: true }), true);
  assert.equal(needsCustomerLink('agent', { referralVisible: false }), false);
  assert.equal(needsCustomerLink('agent', {}), false);
  assert.equal(needsCustomerLink('agent', null), false);
  assert.equal(needsCustomerLink('agency', { referralVisible: true }), false);
});

const LINK = { token: 'aB_1-x', customerName: 'Sara & Co', phone: '971501234567', productName: 'TouchPoints', bankName: 'ADCB' };

test('the address carries the token only', () => {
  assert.equal(customerLinkUrl('aB_1-x', 'https://app.mysilah.ae'), 'https://app.mysilah.ae/apply/aB_1-x');
});

test('WhatsApp opens the customer\'s chat with the link in the message', () => {
  const url = new URL(customerLinkWhatsApp(LINK, 'https://app.mysilah.ae'));
  assert.equal(url.origin + url.pathname, 'https://wa.me/971501234567');
  const text = url.searchParams.get('text');
  assert.match(text, /Sara & Co/);
  assert.match(text, /ADCB TouchPoints/);
  assert.match(text, /https:\/\/app\.mysilah\.ae\/apply\/aB_1-x$/);
});

test('the message does not repeat a bank name the product name already starts with', () => {
  const text = new URL(customerLinkWhatsApp({ ...LINK, productName: 'ADCB 365 Cashback Credit Card' }, 'https://app.mysilah.ae')).searchParams.get('text');
  assert.match(text, /your ADCB 365 Cashback Credit Card application/);
  assert.equal(linkProduct({ bankName: 'ADCB', productName: 'ADCBonus Card' }), 'ADCB ADCBonus Card');
});

test('a new link reads 7 days on a computer whose clock is a little behind the server', () => {
  assert.equal(customerLinkTimeLeft('2027-01-05T10:05:00Z', new Date('2026-12-29T10:00:00Z')), '7 days left');
});

test('time left reads in days, then hours, then expired', () => {
  const now = new Date('2026-12-29T10:00:00Z');
  const at = (h) => new Date(now.getTime() + h * 3600000).toISOString();
  assert.equal(customerLinkTimeLeft(at(168), now), '7 days left');
  assert.equal(customerLinkTimeLeft(at(167.9), now), '7 days left');
  assert.equal(customerLinkTimeLeft(at(30), now), '2 days left');
  assert.equal(customerLinkTimeLeft(at(24), now), '1 day left');
  assert.equal(customerLinkTimeLeft(at(5), now), '5 hours left');
  assert.equal(customerLinkTimeLeft(at(0.2), now), '1 hour left');
  assert.equal(customerLinkTimeLeft(at(0), now), 'Expired');
});

test('the customer\'s form starts with the saved details, the phone without 971, and the product', () => {
  assert.deepEqual(linkFormValues({
    productType: 'credit_card', product: { _id: 'c1' },
    details: { customerName: 'Sara', phone: '971501234567', email: 's@x.com', salary: 9000 },
  }), { customerName: 'Sara', phone: '501234567', email: 's@x.com', salary: 9000, cardProduct: 'c1' });
  assert.deepEqual(linkFormValues({
    productType: 'loan', product: { _id: 'l1' }, loanAmount: 100000, loanType: 'mortgage_new',
    details: { customerName: 'Sara', phone: '971501234567' },
  }), { customerName: 'Sara', phone: '501234567', loanProduct: 'l1', loanAmount: 100000, loanType: 'mortgage_new' });
});
