const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../models/User');
const Lead = require('../models/Lead');
const PushDevice = require('../models/PushDevice');
const aud = require('../services/broadcastAudience');

// Notification Center audience (services/broadcastAudience.js). The filter
// builders are pure; resolveAudienceGroups runs with stubbed model statics, no DB.

const AGENCY_1 = 'a1a1a1a1a1a1a1a1a1a1a1a1';
const AGENCY_2 = 'a2a2a2a2a2a2a2a2a2a2a2a2';
const AGENT_1 = 'd1d1d1d1d1d1d1d1d1d1d1d1';
const AGENT_2 = 'd2d2d2d2d2d2d2d2d2d2d2d2';
const SUPER = '5a5a5a5a5a5a5a5a5a5a5a5a';
const STAFF_1 = 'e1e1e1e1e1e1e1e1e1e1e1e1';
const ACTIVE = { isActive: true, isDeleted: { $ne: true } };

const agentOpts = (extra = {}) => aud.normalizeAudience({ target: 'agents', agent: extra }).agent;
const agencyOpts = (extra = {}) => aud.normalizeAudience({ target: 'agencies', agency: extra }).agency;
const query = (value) => {
  const q = { select: () => q, lean: () => q, then: (ok, ko) => Promise.resolve(value).then(ok, ko) };
  return q;
};

test('normalizeAudience: unknown values fall back to any / empty, bad ids are dropped', () => {
  const a = aud.normalizeAudience({
    target: 'hackers',
    selectedIds: [AGENT_1, 'nope', 'aaaaaaaaaaaa', { $gt: '' }, AGENT_1],
    agent: { superAgent: 'boss', activity: 'sleepy', inactiveDays: 99999, bankDetails: 'gold', uaepass: 1, nationalities: ['  India ', '', 5], owesClawback: 'yes' },
    agency: { commissionModel: 'x', locations: 'Dubai', walletInMinus: 1 },
    staffTypes: ['coordinator', 'admin', 'coordinator'],
    hasApp: 'maybe',
  });
  assert.equal(a.target, null);
  assert.deepEqual(a.selectedIds, [AGENT_1]);
  assert.equal(a.agent.superAgent, 'any');
  assert.equal(a.agent.activity, 'any');
  assert.equal(a.agent.inactiveDays, 3650);
  assert.equal(a.agent.bankDetails, 'any');
  assert.equal(a.agent.uaepass, 'any');
  assert.deepEqual(a.agent.nationalities, ['India']);
  assert.equal(a.agent.owesClawback, false);
  assert.deepEqual(a.agency, { commissionModel: 'any', locations: [], walletInMinus: false });
  assert.deepEqual(a.staffTypes, ['coordinator']);
  assert.equal(a.hasApp, 'any');
  assert.equal(aud.normalizeAudience(null).target, null);
  assert.equal(agentOpts({ inactiveDays: 0 }).inactiveDays, 1);
  assert.equal(agentOpts({}).inactiveDays, 30);
  assert.equal(agentOpts({ joinedFrom: '2026-02-30' }).joinedFrom, null);
});

test('buildAgentFilter: no filters = every active agent', () => {
  assert.deepEqual(aud.buildAgentFilter(agentOpts()), { role: 'agent', ...ACTIVE });
});

test('buildAgentFilter: agencies, super agent, bank, UAE PASS, nationality, clawback', () => {
  assert.deepEqual(aud.buildAgentFilter(agentOpts({ agencyIds: [AGENCY_1] })).agency, { $in: [AGENCY_1] });
  assert.equal(aud.buildAgentFilter(agentOpts({ superAgent: 'only' })).isSuperAgent, true);
  // A small agency is stored as a super agent too, but each choice picks only its own kind
  assert.deepEqual(aud.buildAgentFilter(agentOpts({ superAgent: 'only' })).isSmallAgency, { $ne: true });
  const small = aud.buildAgentFilter(agentOpts({ superAgent: 'small_agency' }));
  assert.equal(small.isSmallAgency, true);
  assert.equal(small.isSuperAgent, true);
  assert.equal(aud.buildAgentFilter(agentOpts()).isSmallAgency, undefined);
  assert.equal(aud.buildAgentFilter(agentOpts({ superAgent: 'under', superAgentId: SUPER })).superAgent, SUPER);
  assert.deepEqual(aud.buildAgentFilter(agentOpts({ superAgent: 'under' })).superAgent, { $ne: null });
  assert.equal(aud.buildAgentFilter(agentOpts({ superAgent: 'any', superAgentId: SUPER })).superAgent, undefined);

  const notAdded = aud.buildAgentFilter(agentOpts({ bankDetails: 'not_added' }));
  assert.deepEqual(notAdded['bankDetails.accountNumber'], { $in: ['', null] });
  assert.deepEqual(notAdded['bankDetails.iban'], { $in: ['', null] });
  assert.equal(notAdded['bankDetails.verificationStatus'], undefined);
  for (const s of ['pending', 'rejected', 'approved']) {
    assert.equal(aud.buildAgentFilter(agentOpts({ bankDetails: s }))['bankDetails.verificationStatus'], s);
  }

  assert.deepEqual(aud.buildAgentFilter(agentOpts({ uaepass: 'yes' })).uaepassSub, { $nin: ['', null] });
  assert.deepEqual(aud.buildAgentFilter(agentOpts({ uaepass: 'no' })).uaepassSub, { $in: ['', null] });
  assert.deepEqual(aud.buildAgentFilter(agentOpts({ nationalities: ['India', 'UAE'] })).nationality, { $in: ['India', 'UAE'] });
  assert.deepEqual(aud.buildAgentFilter(agentOpts({ owesClawback: true })).clawbackDue, { $gt: 0 });
});

test('buildAgentFilter: joined dates are whole Dubai days, inclusive', () => {
  const f = aud.buildAgentFilter(agentOpts({ joinedFrom: '2026-12-01', joinedTo: '2026-12-10' }));
  assert.equal(f.createdAt.$gte.toISOString(), '2026-11-30T20:00:00.000Z');
  assert.equal(f.createdAt.$lt.toISOString(), '2026-12-10T20:00:00.000Z');
  const onlyTo = aud.buildAgentFilter(agentOpts({ joinedTo: '2026-12-31' }));
  assert.deepEqual(Object.keys(onlyTo.createdAt), ['$lt']);
  assert.equal(onlyTo.createdAt.$lt.toISOString(), '2026-12-31T20:00:00.000Z');
});

test('activity: no leads / inactive N days leave out the agents found by Lead.distinct', () => {
  const now = new Date('2026-12-12T00:00:00Z');
  assert.equal(aud.activityLeadFilter(agentOpts(), now), null);
  assert.deepEqual(aud.activityLeadFilter(agentOpts({ activity: 'no_leads' }), now), {});
  assert.deepEqual(
    aud.activityLeadFilter(agentOpts({ activity: 'inactive_days', inactiveDays: 10 }), now),
    { createdAt: { $gte: new Date('2026-12-02T00:00:00Z') } },
  );
  assert.deepEqual(aud.buildAgentFilter(agentOpts(), [AGENT_1])._id, { $nin: [AGENT_1] });
});

test('buildAgencyFilter: commission model, locations, wallet in minus', () => {
  assert.deepEqual(aud.buildAgencyFilter(agencyOpts()), { role: 'agency', ...ACTIVE });
  assert.equal(aud.buildAgencyFilter(agencyOpts({ commissionModel: 'referral' })).agencyCommissionModel, 'referral');
  // A missing field = the schema default, wholesale
  assert.deepEqual(aud.buildAgencyFilter(agencyOpts({ commissionModel: 'wholesale' })).agencyCommissionModel, { $ne: 'referral' });
  assert.deepEqual(aud.buildAgencyFilter(agencyOpts({ locations: ['Dubai'] })).location, { $in: ['Dubai'] });
  assert.deepEqual(aud.buildAgencyFilter(agencyOpts({ walletInMinus: true })).bucketBalance, { $lt: 0 });
});

test('buildSelectedFilter: only active agents and agencies among the picked ids', () => {
  assert.deepEqual(aud.buildSelectedFilter([AGENT_1, AGENCY_1]), {
    _id: { $in: [AGENT_1, AGENCY_1] }, role: { $in: ['agent', 'agency'] }, ...ACTIVE,
  });
});

test('buildStaffFilter: ticked staff types of the recipient agencies, none when nothing applies', () => {
  assert.deepEqual(aud.buildStaffFilter(['coordinator', 'account'], [AGENCY_1]), {
    role: 'employee', employeeType: { $in: ['coordinator', 'account'] }, agency: { $in: [AGENCY_1] }, ...ACTIVE,
  });
  assert.equal(aud.buildStaffFilter([], [AGENCY_1]), null);
  assert.equal(aud.buildStaffFilter(['coordinator'], []), null);
});

test('applyHasApp: applied last to every group; withApp counts the final recipients', () => {
  const groups = { agents: [AGENT_1, AGENT_2], agencies: [AGENCY_1], staff: [STAFF_1] };
  const withDevice = new Set([AGENT_1, STAFF_1]);
  const any = aud.applyHasApp(groups, withDevice, 'any');
  assert.deepEqual(any.ids, [AGENT_1, AGENT_2, AGENCY_1, STAFF_1]);
  assert.equal(any.withApp, 2);
  const yes = aud.applyHasApp(groups, withDevice, 'yes');
  assert.deepEqual([yes.agents, yes.agencies, yes.staff], [[AGENT_1], [], [STAFF_1]]);
  assert.equal(yes.withApp, 2);
  const no = aud.applyHasApp(groups, withDevice, 'no');
  assert.deepEqual(no.ids, [AGENT_2, AGENCY_1]);
  assert.equal(no.withApp, 0);
});

// resolveAudienceGroups with the User / Lead / PushDevice queries stubbed
function stubDb(t, { agents = [], agencies = [], selected = [], staff = [], leadAgents = [], devices = [] } = {}) {
  const seen = { userFinds: [], leadDistinct: [], deviceDistinct: [] };
  t.mock.method(User, 'find', (f) => {
    seen.userFinds.push(f);
    if (f._id?.$in) return query(selected);
    if (f.role === 'agent') return query(agents.map((_id) => ({ _id })));
    if (f.role === 'agency') return query(agencies.map((_id) => ({ _id })));
    if (f.role === 'employee') return query(staff.map((_id) => ({ _id })));
    return query([]);
  });
  t.mock.method(Lead, 'distinct', async (field, f) => { seen.leadDistinct.push([field, f]); return [...leadAgents, null]; });
  t.mock.method(PushDevice, 'distinct', async (field, f) => { seen.deviceDistinct.push([field, f]); return devices; });
  return seen;
}

test('resolveAudienceGroups: everyone = agents + agencies + ticked staff of those agencies', async (t) => {
  const seen = stubDb(t, { agents: [AGENT_1], agencies: [AGENCY_1], staff: [STAFF_1], devices: [AGENCY_1] });
  const g = await aud.resolveAudienceGroups({ target: 'everyone', staffTypes: ['coordinator'] });
  assert.deepEqual(g.ids, [AGENT_1, AGENCY_1, STAFF_1]);
  assert.equal(g.withApp, 1);
  const staffQuery = seen.userFinds.find((f) => f.role === 'employee');
  assert.deepEqual(staffQuery.agency, { $in: [AGENCY_1] });
  assert.deepEqual(staffQuery.employeeType, { $in: ['coordinator'] });
  assert.equal(seen.leadDistinct.length, 0);
});

test('resolveAudienceGroups: agents only — no agency or staff lookups; activity excludes active agents', async (t) => {
  const seen = stubDb(t, { agents: [AGENT_2], leadAgents: [AGENT_1] });
  const g = await aud.resolveAudienceGroups({ target: 'agents', agent: { activity: 'no_leads' }, staffTypes: ['coordinator'] });
  assert.deepEqual(g.ids, [AGENT_2]);
  assert.deepEqual(seen.leadDistinct, [['agent', {}]]);
  assert.equal(seen.userFinds.length, 1);
  assert.deepEqual(seen.userFinds[0]._id, { $nin: [AGENT_1] });
});

test('resolveAudienceGroups: selected people split into agents and agencies, staff of picked agencies', async (t) => {
  const seen = stubDb(t, {
    selected: [{ _id: AGENT_1, role: 'agent' }, { _id: AGENCY_2, role: 'agency' }],
    staff: [STAFF_1],
  });
  const g = await aud.resolveAudienceGroups({ target: 'selected', selectedIds: [AGENT_1, AGENCY_2, 'bad'], staffTypes: ['account'] });
  assert.deepEqual([g.agents, g.agencies, g.staff], [[AGENT_1], [AGENCY_2], [STAFF_1]]);
  assert.deepEqual(seen.userFinds[0]._id, { $in: [AGENT_1, AGENCY_2] });
});

test('resolveAudienceGroups: hasApp yes keeps only people with a registered phone', async (t) => {
  stubDb(t, { agents: [AGENT_1, AGENT_2], devices: [AGENT_2] });
  const g = await aud.resolveAudienceGroups({ target: 'agents', hasApp: 'yes' });
  assert.deepEqual(g.ids, [AGENT_2]);
  assert.equal(g.withApp, 1);
});

test('resolveAudienceGroups / resolveAudience: no valid target = nobody, no queries', async (t) => {
  const seen = stubDb(t, { agents: [AGENT_1] });
  assert.deepEqual(await aud.resolveAudience({ target: 'all' }), []);
  assert.deepEqual(await aud.resolveAudience(undefined), []);
  assert.equal(seen.userFinds.length, 0);
  assert.equal(seen.deviceDistinct.length, 0);
});
