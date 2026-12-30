// Run: npm test (node --test). The matcher is plain JS so it runs without a browser.
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  agentSearchPages,
  highlightRanges,
  indexLeads,
  indexPages,
  indexProducts,
  normalizeText,
  searchIndex,
  searchWords,
} from './globalSearch.js';

const leads = [
  {
    _id: 'l1', customerName: 'Omar Haddad', leadNumber: 'LD-3A6E12-0292', phone: '+971 50 123 4567',
    email: 'omar@example.com', productType: 'credit_card', cardProduct: { name: 'ADCB 365 Cashback' },
    bank: { name: 'ADCB' }, status: 'approved',
  },
  {
    _id: 'l2', customerName: 'Sara Khan', leadNumber: 'LD-3A6E12-0300', phone: '0559876543',
    productType: 'loan', loanProduct: { name: 'Al Islami Personal Finance' }, bank: { name: 'Dubai Islamic Bank' },
    status: 'under_review',
  },
  { _id: 'l3', customerName: 'Khalid Omar', leadNumber: 'LD-3A6E12-0301', productType: 'account', status: 'rejected' },
];
const productLabel = (l) => l.cardProduct?.name || l.loanProduct?.name || { account: 'Account' }[l.productType];
const leadIndex = indexLeads(leads, productLabel);
const ids = (r) => r.items.map((x) => x._id);

test('normalizeText folds case, accents, Arabic letter variants and spaces', () => {
  assert.equal(normalizeText('  Crédit   CARD '), 'credit card');
  assert.equal(normalizeText('أحمد'), 'احمد');
});

test('a phone typed any way becomes its local digits', () => {
  assert.deepEqual(searchWords('050 123 4567'), ['501234567']);
  assert.deepEqual(searchWords('+971 50 123 4567'), ['501234567']);
  assert.deepEqual(searchWords('00971501234567'), ['501234567']);
});

test('every typed word must be in the row', () => {
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('omar adcb'), 10)), ['l1']);
});

test('leads match by name, lead number with or without dashes, phone, email, product, bank and status', () => {
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('LD-3A6E12-0300'), 10)), ['l2']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('3a6e120300'), 10)), ['l2']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('0501234567'), 10)), ['l1']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('omar@example'), 10)), ['l1']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('cashback'), 10)), ['l1']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('dubai islamic'), 10)), ['l2']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('under review'), 10)), ['l2']);
});

test('names that start with the first word rank first', () => {
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('omar'), 10)), ['l1', 'l3']);
  assert.deepEqual(ids(searchIndex(leadIndex, searchWords('khalid'), 10)), ['l3']);
});

test('the limit cuts the rows but the total counts every match', () => {
  const r = searchIndex(leadIndex, searchWords('ld'), 2);
  assert.equal(r.items.length, 2);
  assert.equal(r.total, 3);
});

test('an empty query matches nothing', () => {
  assert.deepEqual(searchIndex(leadIndex, searchWords('   '), 10), { items: [], total: 0 });
});

test('products match name, bank, category label and type words', () => {
  const products = [
    { _id: 'p1', name: 'Wio Credit Card', productType: 'credit_card', cardType: 'cashback', bank: { name: 'Wio Bank' } },
    { _id: 'p2', name: 'Drive Finance', productType: 'loan', loanCategory: 'auto_loan', loanType: 'Islamic', bank: { name: 'DIB' } },
  ];
  const categoryLabel = (p) => (p.productType === 'loan' ? 'Car Loan' : 'Credit Card');
  const index = indexProducts(products, categoryLabel);
  assert.deepEqual(ids(searchIndex(index, searchWords('car loan'), 10)), ['p2']);
  assert.deepEqual(ids(searchIndex(index, searchWords('auto'), 10)), ['p2']);
  assert.deepEqual(ids(searchIndex(index, searchWords('islamic'), 10)), ['p2']);
  assert.deepEqual(ids(searchIndex(index, searchWords('cashback wio'), 10)), ['p1']);
});

test('pages: super agents also get their sub-agent pages', () => {
  const agent = agentSearchPages({ isSuperAgent: false }).map((p) => p.path);
  const superAgent = agentSearchPages({ isSuperAgent: true }).map((p) => p.path);
  assert.ok(!agent.includes('/agent/sub-agents'));
  assert.ok(superAgent.includes('/agent/sub-agents'));
  assert.ok(superAgent.includes('/agent/sub-agent-leads'));
  assert.ok(agent.every((path) => path.startsWith('/agent') || path === '/terms'));
});

test('pages: a small agency has agents, never sub-agents, and Agent Amounts only with the permission', () => {
  const words = (o) => agentSearchPages(o).map((p) => `${p.title} ${p.sub}`).join(' | ');
  const agency = words({ isSuperAgent: true, isSmallAgency: true });
  assert.match(agency, /My Agents/);
  assert.match(agency, /Agents' Leads/);
  assert.doesNotMatch(agency, /sub-agent|super agent|Agent Amounts/i);
  assert.match(words({ isSuperAgent: true, isSmallAgency: true, canSetAgentRates: true }), /Agent Amounts/);
  assert.match(words({ isSuperAgent: true, canSetAgentRates: true }), /My Sub-Agents/);
  assert.doesNotMatch(words({ isSuperAgent: true, canSetAgentRates: true }), /Agent Amounts/);
});

test('pages match their title and description', () => {
  const index = indexPages(agentSearchPages({ isSuperAgent: false }));
  assert.equal(searchIndex(index, searchWords('payouts'), 10).items[0].path, '/agent/commissions');
});

test('highlightRanges marks every word, merged, ignoring case', () => {
  assert.deepEqual(highlightRanges('Omar Haddad', ['omar', 'had']), [[0, 4], [5, 8]]);
  assert.deepEqual(highlightRanges('aaa', ['aa']), [[0, 3]]);
  assert.deepEqual(highlightRanges('Omar', ['zz']), []);
});
