import test from 'node:test';
import assert from 'node:assert/strict';
import { personName, partnerKind, sharePartnerKind, leadAgent, isOwnLead, canApplyCurrentAmounts, canRejectPaid, hasPaidPart, keepNames } from './leadPartner.js';

const city = { _id: 'c1', name: 'Omar Owner', companyName: 'City Finance LLC', email: 'city@t.ae', isSuperAgent: true, isSmallAgency: true };
const sam = { _id: 's1', name: 'Sam Super', email: 'sam@t.ae', isSuperAgent: true, isSmallAgency: false };

test('a small agency is named by its company, everyone else by name', () => {
  assert.equal(personName(city), 'City Finance LLC');
  assert.equal(personName({ ...city, companyName: '' }), 'Omar Owner');
  assert.equal(personName({ name: 'Ali', companyName: 'His employer' }), 'Ali');
  assert.equal(personName({ email: 'a@b.ae' }), 'a@b.ae');
  assert.equal(personName(null), '—');
});

test('partnerKind says who it is; a plain agent has none', () => {
  assert.equal(partnerKind(city).label, 'Small Agency');
  assert.equal(partnerKind(sam).label, 'Super Agent');
  assert.equal(partnerKind({ name: 'Nora' }), null);
  assert.equal(partnerKind(undefined), null);
});

test('who gets the share: small agency, super agent, or a referral agency', () => {
  assert.equal(sharePartnerKind({ agencyOverrideAgency: city }).label, 'Small Agency');
  assert.equal(sharePartnerKind({ agencyOverrideAgency: sam }).label, 'Super Agent');
  assert.equal(sharePartnerKind({ agencyOverrideAgency: { _id: 'p1', name: 'Agency' } }).label, 'Agency');
  // The answer of an older server has no flags: the lead itself says it.
  assert.equal(sharePartnerKind({ agencyOverrideAgency: { _id: 's1', name: 'Sam' }, superAgent: 's1' }).label, 'Super Agent');
  assert.equal(sharePartnerKind({ agencyOverrideAgency: { _id: 'c1', name: 'Omar' }, superAgent: 'c1', smallAgency: 'c1' }).label, 'Small Agency');
  assert.equal(sharePartnerKind({}), null);
});

test("a small agency's own lead: the agent is the agency", () => {
  const own = leadAgent({ agent: { _id: 'c1', name: 'Omar Owner' }, smallAgency: { _id: 'c1', companyName: 'City Finance LLC' } });
  assert.equal(personName(own), 'City Finance LLC');
  assert.equal(partnerKind(own).label, 'Small Agency');
  // Its agent's lead, a normal lead, a lead without an agent.
  assert.equal(partnerKind(leadAgent({ agent: { _id: 'm1', name: 'Mina' }, smallAgency: { _id: 'c1', companyName: 'City Finance LLC' } })), null);
  assert.equal(personName(leadAgent({ agent: { _id: 'n1', name: 'Nora' }, smallAgency: null })), 'Nora');
  assert.equal(personName(leadAgent({})), '—');
});

test('an answer that names the partner by id only keeps the name already loaded', () => {
  const before = { smallAgency: city, agencyOverrideAgency: city, commission: 1 };
  const after = keepNames(before, { smallAgency: 'c1', agencyOverrideAgency: { _id: 'c1', name: 'Omar Owner' }, commission: 2 });
  assert.equal(after.smallAgency.companyName, 'City Finance LLC');
  assert.equal(after.agencyOverrideAgency.isSmallAgency, true);
  assert.equal(after.commission, 2);
  // Another partner, or none: what the server says.
  assert.equal(keepNames(before, { smallAgency: 'x9' }).smallAgency, 'x9');
  assert.equal(keepNames(before, { smallAgency: null }).smallAgency, null);
  assert.deepEqual(keepNames(null, { commission: 3 }), { commission: 3 });
});

test('an answer without clawback info keeps the one already loaded, while the status is the same', () => {
  const before = { status: 'approved', clawback: { allowed: true } };
  assert.deepEqual(keepNames(before, { status: 'approved', cpvDone: true }).clawback, { allowed: true });
  assert.deepEqual(keepNames(before, { status: 'approved', clawback: { allowed: false } }).clawback, { allowed: false });
  assert.equal('clawback' in keepNames(before, { status: 'rejected' }), false);
  assert.equal('clawback' in keepNames({ status: 'approved' }, { status: 'approved' }), false);
});

test('isOwnLead: populated or ids, and never on a lead without a small agency', () => {
  assert.equal(isOwnLead({ agent: { _id: 'c1' }, smallAgency: 'c1' }), true);
  assert.equal(isOwnLead({ agent: 'm1', smallAgency: { _id: 'c1' } }), false);
  assert.equal(isOwnLead({ agent: null, smallAgency: null }), false);
  assert.equal(isOwnLead(null), false);
});

test('Apply current amounts: super admin, small agency lead, nothing paid', () => {
  const admin = { role: 'admin' };
  const lead = { smallAgency: { _id: 'c1' }, cardProduct: { _id: 'p1' }, status: 'approved', commissionStatus: 'pending', agencyOverrideStatus: 'pending' };
  assert.equal(canApplyCurrentAmounts(lead, admin), true);
  assert.equal(canApplyCurrentAmounts({ ...lead, status: 'disbursed', commissionStatus: 'payable' }, admin), true);
  assert.equal(canApplyCurrentAmounts({ ...lead, slabBonus: { extra: 0 } }, admin), true);
  assert.equal(canApplyCurrentAmounts(lead, { role: 'admin', adminScope: 'finance' }), false);
  assert.equal(canApplyCurrentAmounts(lead, { role: 'agency' }), false);
  for (const change of [
    { smallAgency: null }, { cardProduct: null }, { status: 'draft' }, { status: 'rejected' }, { clawedBackAt: '2026-12-01' },
    { commissionStatus: 'paid' }, { commissionStatus: 'clawed_back' }, { agencyOverrideStatus: 'paid' }, { agencyOverrideStatus: 'clawed_back' },
    { slabBonus: { extra: 50 } },
  ]) assert.equal(canApplyCurrentAmounts({ ...lead, ...change }, admin), false, JSON.stringify(change));
});

test('hasPaidPart: the commission, the share or a paid monthly bonus', () => {
  assert.equal(hasPaidPart({ commissionStatus: 'payable', agencyOverrideStatus: 'pending', slabBonus: { extra: 0 } }), false);
  assert.equal(hasPaidPart({ commissionStatus: 'paid' }), true);
  assert.equal(hasPaidPart({ agencyOverrideStatus: 'clawed_back' }), true);
  assert.equal(hasPaidPart({ slabBonus: { extra: 50 } }), true);
});

test('an approved loan or account with a paid part can be rejected; a card has the clawback', () => {
  const lead = { status: 'approved', productType: 'loan', commissionStatus: 'pending', agencyOverrideStatus: 'paid' };
  assert.equal(canRejectPaid(lead), true);
  assert.equal(canRejectPaid({ ...lead, productType: 'account' }), true);
  for (const change of [{ productType: 'credit_card' }, { status: 'disbursed' }, { status: 'submitted' }, { agencyOverrideStatus: 'pending' }, { clawedBackAt: '2026-12-01' }]) {
    assert.equal(canRejectPaid({ ...lead, ...change }), false, JSON.stringify(change));
  }
});
