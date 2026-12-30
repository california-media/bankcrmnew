const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const PushDevice = require('../models/PushDevice');

// Who an admin Notification Center broadcast goes to. The filter builders are
// pure (no DB) so they can be unit-tested; resolveAudienceGroups runs them.

const TARGETS = ['everyone', 'agents', 'agencies', 'selected'];
const STAFF_TYPES = ['coordinator', 'cpv', 'sales', 'account'];
const DAY_MS = 24 * 60 * 60 * 1000;
const DUBAI_OFFSET_MS = 4 * 60 * 60 * 1000; // UTC+4, no DST

// Every recipient is an active, not self-deleted account.
const ACTIVE = { isActive: true, isDeleted: { $ne: true } };

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const oneOf = (v, list, fallback) => (list.includes(v) ? v : fallback);
const isId = (v) => typeof v === 'string' && /^[a-f\d]{24}$/i.test(v) && mongoose.Types.ObjectId.isValid(v);
const idList = (v) => (Array.isArray(v) ? [...new Set(v.filter(isId).map((id) => id.toLowerCase()))] : []);
const strList = (v) => (Array.isArray(v)
  ? [...new Set(v.filter((s) => typeof s === 'string').map((s) => s.trim()).filter((s) => s && s.length <= 100))]
  : []);

function inactiveDays(v) {
  const n = Number(v);
  return Number.isFinite(n) && v !== null && v !== '' ? Math.min(3650, Math.max(1, Math.floor(n))) : 30;
}

// 'YYYY-MM-DD' (a real calendar day) or null
function ymd(v) {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return null;
  const [y, m, d] = v.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d ? v : null;
}

// Start of that day in Dubai, as a UTC instant
function dubaiDayStart(day) {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d) - DUBAI_OFFSET_MS);
}

// Unknown or malformed values fall back to "any" / empty; never throws.
function normalizeAudience(raw) {
  const a = isObj(raw) ? raw : {};
  const agent = isObj(a.agent) ? a.agent : {};
  const agency = isObj(a.agency) ? a.agency : {};
  return {
    // No valid target = no recipients (never "everyone" by accident)
    target: oneOf(a.target, TARGETS, null),
    selectedIds: idList(a.selectedIds),
    agent: {
      agencyIds: idList(agent.agencyIds),
      superAgent: oneOf(agent.superAgent, ['any', 'only', 'small_agency', 'under'], 'any'),
      superAgentId: isId(agent.superAgentId) ? agent.superAgentId.toLowerCase() : null,
      activity: oneOf(agent.activity, ['any', 'no_leads', 'inactive_days'], 'any'),
      inactiveDays: inactiveDays(agent.inactiveDays),
      joinedFrom: ymd(agent.joinedFrom),
      joinedTo: ymd(agent.joinedTo),
      bankDetails: oneOf(agent.bankDetails, ['any', 'not_added', 'pending', 'rejected', 'approved'], 'any'),
      uaepass: oneOf(agent.uaepass, ['any', 'yes', 'no'], 'any'),
      nationalities: strList(agent.nationalities),
      owesClawback: agent.owesClawback === true,
    },
    agency: {
      commissionModel: oneOf(agency.commissionModel, ['any', 'wholesale', 'referral'], 'any'),
      locations: strList(agency.locations),
      walletInMinus: agency.walletInMinus === true,
    },
    staffTypes: Array.isArray(a.staffTypes) ? [...new Set(a.staffTypes.filter((s) => STAFF_TYPES.includes(s)))] : [],
    hasApp: oneOf(a.hasApp, ['any', 'yes', 'no'], 'any'),
  };
}

// The Lead query whose agents count as "active" (they are left out), or null
// when the activity filter is off. 'no_leads' = never sent a lead.
function activityLeadFilter(agent, now = new Date()) {
  if (agent.activity === 'no_leads') return {};
  if (agent.activity === 'inactive_days') return { createdAt: { $gte: new Date(now.getTime() - agent.inactiveDays * DAY_MS) } };
  return null;
}

// excludeIds: agents to leave out (from activityLeadFilter's Lead.distinct), or null
function buildAgentFilter(agent, excludeIds = null) {
  const f = { role: 'agent', ...ACTIVE };
  if (agent.agencyIds.length) f.agency = { $in: agent.agencyIds };
  // A small agency is stored as a super agent too: each choice picks only its own kind
  if (agent.superAgent === 'only') Object.assign(f, { isSuperAgent: true, isSmallAgency: { $ne: true } });
  if (agent.superAgent === 'small_agency') Object.assign(f, { isSuperAgent: true, isSmallAgency: true });
  if (agent.superAgent === 'under') f.superAgent = agent.superAgentId || { $ne: null };
  if (excludeIds) f._id = { $nin: excludeIds };
  if (agent.joinedFrom || agent.joinedTo) {
    f.createdAt = {};
    if (agent.joinedFrom) f.createdAt.$gte = dubaiDayStart(agent.joinedFrom);
    // Inclusive: up to the start of the next Dubai day
    if (agent.joinedTo) f.createdAt.$lt = new Date(dubaiDayStart(agent.joinedTo).getTime() + DAY_MS);
  }
  if (agent.bankDetails === 'not_added') {
    // $in null also matches a missing field
    f['bankDetails.accountNumber'] = { $in: ['', null] };
    f['bankDetails.iban'] = { $in: ['', null] };
  } else if (agent.bankDetails !== 'any') {
    f['bankDetails.verificationStatus'] = agent.bankDetails;
  }
  if (agent.uaepass === 'yes') f.uaepassSub = { $nin: ['', null] };
  if (agent.uaepass === 'no') f.uaepassSub = { $in: ['', null] };
  if (agent.nationalities.length) f.nationality = { $in: agent.nationalities };
  if (agent.owesClawback) f.clawbackDue = { $gt: 0 };
  return f;
}

function buildAgencyFilter(agency) {
  const f = { role: 'agency', ...ACTIVE };
  // A missing field is the schema default, 'wholesale'
  if (agency.commissionModel === 'referral') f.agencyCommissionModel = 'referral';
  if (agency.commissionModel === 'wholesale') f.agencyCommissionModel = { $ne: 'referral' };
  if (agency.locations.length) f.location = { $in: agency.locations };
  if (agency.walletInMinus) f.bucketBalance = { $lt: 0 };
  return f;
}

// Hand-picked people: agents and agencies only
function buildSelectedFilter(ids) {
  return { _id: { $in: ids }, role: { $in: ['agent', 'agency'] }, ...ACTIVE };
}

// The ticked staff types of every recipient agency, or null when none apply
function buildStaffFilter(staffTypes, agencyIds) {
  if (!staffTypes.length || !agencyIds.length) return null;
  return { role: 'employee', employeeType: { $in: staffTypes }, agency: { $in: agencyIds }, ...ACTIVE };
}

// "Has the app" is applied last, to every group. withDevice: Set of user ids with a PushDevice.
function applyHasApp(groups, withDevice, hasApp) {
  const keep = (id) => hasApp === 'any' || withDevice.has(id) === (hasApp === 'yes');
  const agents = groups.agents.filter(keep);
  const agencies = groups.agencies.filter(keep);
  const staff = groups.staff.filter(keep);
  const ids = [...new Set([...agents, ...agencies, ...staff])];
  return { agents, agencies, staff, ids, withApp: ids.filter((id) => withDevice.has(id)).length };
}

const idsOf = (rows) => rows.map((r) => String(r._id));

// → { audience (cleaned), agents, agencies, staff, ids, withApp }; the arrays hold user id strings.
async function resolveAudienceGroups(raw) {
  const audience = normalizeAudience(raw);
  const { target } = audience;
  let agents = [];
  let agencies = [];

  if (target === 'everyone' || target === 'agents') {
    const leadQuery = activityLeadFilter(audience.agent);
    const exclude = leadQuery ? (await Lead.distinct('agent', leadQuery)).filter(Boolean) : null;
    agents = idsOf(await User.find(buildAgentFilter(audience.agent, exclude)).select('_id').lean());
  }
  if (target === 'everyone' || target === 'agencies') {
    agencies = idsOf(await User.find(buildAgencyFilter(audience.agency)).select('_id').lean());
  }
  if (target === 'selected' && audience.selectedIds.length) {
    const people = await User.find(buildSelectedFilter(audience.selectedIds)).select('_id role').lean();
    agents = idsOf(people.filter((p) => p.role === 'agent'));
    agencies = idsOf(people.filter((p) => p.role === 'agency'));
  }

  const staffFilter = buildStaffFilter(audience.staffTypes, agencies);
  const staff = staffFilter ? idsOf(await User.find(staffFilter).select('_id').lean()) : [];

  const all = [...agents, ...agencies, ...staff];
  const withDevice = all.length
    ? new Set((await PushDevice.distinct('user', { user: { $in: all } })).map(String))
    : new Set();
  return { audience, ...applyHasApp({ agents, agencies, staff }, withDevice, audience.hasApp) };
}

// The recipients' user ids
async function resolveAudience(raw) {
  return (await resolveAudienceGroups(raw)).ids;
}

module.exports = {
  resolveAudience,
  resolveAudienceGroups,
  normalizeAudience,
  activityLeadFilter,
  buildAgentFilter,
  buildAgencyFilter,
  buildSelectedFilter,
  buildStaffFilter,
  applyHasApp,
  dubaiDayStart,
};
