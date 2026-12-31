const mongoose = require('mongoose');
const User = require('../models/User');
const { createAndEmit } = require('../utils/notify');
const { sendAgentInviteEmail } = require('../utils/email');
const { generateInviteToken } = require('../utils/token');
const { generateUniqueReferralCode, takenEmailMessage } = require('../utils/superAgent');
const { isValidUAEPhone, normalizePhone } = require('../utils/uaePhone');
const { Refused, nameOf } = require('../utils/smallAgencyRequest');

// The agents of a small agency: who is added and removed, and who is told about it.
// Leads are never touched: a lead keeps the partner it was sent under
// (Lead.superAgent, Lead.smallAgency), so a move counts for new leads only.

const MONEY_NOTE = 'The amount you earn on new leads can be different. Leads you already sent do not change.';
const CHANGED = 'This agent was changed at the same moment. Please reload the page and try again.';
const NOT_ACTIVE = 'This small agency is not active, so no agent can be added.';

const shortAgent = (agent) => ({ _id: agent._id, name: agent.name, email: agent.email });
// Text only: a database operator sent in place of an id finds nobody.
const agentById = (agentId) => (typeof agentId === 'string' && mongoose.isValidObjectId(agentId) ? { _id: agentId, role: 'agent' } : null);

/**
 * Tells an agent, the new partner and the old one about a move. `from` / `to`: the
 * partner accounts, or null. The person who did it (`by`) gets no message. A message
 * that cannot be sent never undoes the move.
 */
const tellMove = async ({ agent, from, to, by }) => {
  const send = (who, title, body) => createAndEmit([who], { type: 'announcement', title, body, noCoordinatorCopy: true }, by).catch(() => {});
  const agentName = agent.name || agent.email;
  if (to) {
    await send(agent._id, `You are now an agent of ${nameOf(to)}`, MONEY_NOTE);
    await send(to._id, `${agentName} is now your agent`, `New leads of ${agentName} count for you.`);
  } else if (from) {
    await send(agent._id, `You are no longer an agent of ${nameOf(from)}`, `You now work directly with MySilah. ${MONEY_NOTE}`);
  }
  if (from) await send(from._id, `${agentName} is no longer your agent`, `Leads ${agentName} already sent under you stay with you. New leads do not count for you.`);
};

const addBlockReason = (agent, agency) => {
  if (agent.isSmallAgency) return 'This is a small agency itself';
  if (agent.isSuperAgent) return 'A super agent cannot be an agent of a small agency';
  if (agent.isDeleted) return 'The owner deleted this account';
  if (!agent.isActive) return 'This agent is switched off. Switch the agent on first.';
  if (agent.agency) return 'This agent is under a processing agency. Remove the Tagged Agency first (Agents, Edit).';
  if (String(agent.superAgent || '') === String(agency._id)) return 'This agent is already in this small agency';
  return null;
};

/** The super admin puts an existing agent under a small agency. */
const addAgent = async ({ agency, agentId, by }) => {
  const who = agentById(agentId);
  const agent = who && await User.findOne(who).lean();
  if (!agent) throw new Refused(404, 'Agent not found');
  if (!agency.isActive) throw new Refused(400, NOT_ACTIVE);
  const blocked = addBlockReason(agent, agency);
  if (blocked) throw new Refused(400, blocked);

  // Only while the agent is still as checked above. The answer is the agent as it was before.
  const before = await User.findOneAndUpdate(
    { ...who, isActive: true, isDeleted: { $ne: true }, isSuperAgent: { $ne: true }, agency: null, superAgent: agent.superAgent || null },
    { $set: { superAgent: agency._id, returnToSmallAgency: null } }
  ).lean();
  if (!before) throw new Refused(409, CHANGED);

  // Switched off or deleted at the same moment: nobody stays under an account that is off.
  if (!(await User.exists({ _id: agency._id, isActive: true }))) {
    await User.updateOne(
      { ...who, $or: [{ superAgent: agency._id }, { superAgent: null, returnToSmallAgency: agency._id }] },
      { $set: { superAgent: before.superAgent || null, returnToSmallAgency: before.returnToSmallAgency || null } }
    );
    throw new Refused(409, NOT_ACTIVE);
  }

  const from = before.superAgent ? await User.findById(before.superAgent).select('name companyName email').lean() : null;
  await tellMove({ agent: before, from, to: agency, by });
  return shortAgent(before);
};

/** The super admin or the owner takes an agent out. The account stays as it is. */
const removeAgent = async ({ agency, agentId, by }) => {
  const who = agentById(agentId);
  const agent = who && await User.findOneAndUpdate(
    { ...who, superAgent: agency._id },
    { $set: { superAgent: null, returnToSmallAgency: null } }
  ).lean();
  if (!agent) throw new Refused(404, 'This agent is not in this small agency');
  await tellMove({ agent, from: agency, to: null, by });
  return shortAgent(agent);
};

const INVITE_DAYS = 7;
const EMAIL_RE = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const text = (value) => (typeof value === 'string' ? value.trim() : '');

const takenMessage = (user, agency) => {
  if (user.isDeleted) return takenEmailMessage(user);
  if (String(user.superAgent || '') === String(agency._id)) return 'This person is already your agent.';
  return 'This email already has an account. Ask them to join with your code.';
};

/**
 * The owner creates an agent of their small agency. The account works at once; the
 * agent sets the password with a link from the email, so the agency never knows it.
 * `emailSent` false: the account is there, the agent uses "Forgot password".
 */
const createAgent = async ({ agency, body }) => {
  const name = text(body?.name);
  const email = text(body?.email).toLowerCase();
  const phone = text(body?.phone);
  if (!name) throw new Refused(400, 'Name is required');
  if (!EMAIL_RE.test(email)) throw new Refused(400, 'Please enter a valid email address');
  if (!isValidUAEPhone(phone)) throw new Refused(400, 'Please enter a valid UAE mobile number (05X XXX XXXX)');

  const taken = await User.findOne({ email }).select('isDeleted superAgent').lean();
  if (taken) throw new Refused(409, takenMessage(taken, agency));

  const inviteToken = generateInviteToken();
  let agent;
  try {
    agent = await User.create({
      name, email, phone: normalizePhone(phone),
      role: 'agent', isActive: true, superAgent: agency._id,
      referralCode: await generateUniqueReferralCode(),
      inviteToken, inviteTokenExpires: new Date(Date.now() + INVITE_DAYS * 24 * 60 * 60 * 1000),
    });
  } catch (err) {
    // The same email at the same moment, for example a second press on the button.
    if (err.code === 11000) throw new Refused(409, 'This email already has an account. Look in the list of your agents.');
    throw err;
  }

  const inviteUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/set-password?token=${inviteToken}`;
  const emailSent = await sendAgentInviteEmail({ to: email, name, agencyName: nameOf(agency), inviteUrl })
    .then((sent) => !sent.dev, (err) => { console.error('[Agent invite email]', String(agent._id), err.message); return false; });
  return { agent: { ...shortAgent(agent), phone: agent.phone }, emailSent };
};

module.exports = { addAgent, removeAgent, createAgent, tellMove };
