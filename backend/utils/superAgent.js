const User = require('../models/User');
const { generateReferralCode } = require('./token');

const DEACTIVATED_MESSAGE =
  'Your account has been deactivated. Kindly contact support for activation on support@mysilah.ae';
const DELETED_MESSAGE =
  'This account was deleted and cannot be used again. For help, contact support@mysilah.ae';
const DELETED_EMAIL_MESSAGE =
  'This email belongs to a deleted account and cannot be used again. Please use a different email.';

const generateSuperAgentCode = async () => {
  while (true) {
    const code = `SA${generateReferralCode().slice(0, 6)}`;
    if (!(await User.findOne({ superAgentCode: code }))) return code;
  }
};

const generateUniqueReferralCode = async () => {
  while (true) {
    const code = generateReferralCode();
    if (!(await User.findOne({ referralCode: code }))) return code;
  }
};

// Why an inactive account can't log in, as a user-facing message.
// Distinguishes "never activated yet" from "was active, now deactivated".
const inactiveMessage = (user) => {
  if (user.isDeleted) return DELETED_MESSAGE;
  if (user.registrationStatus === 'pending') return 'Account pending admin approval.';
  if (user.registrationStatus === 'rejected') return 'Account registration was rejected. Contact support.';
  if (user.emailVerifyToken) return 'Please verify your email address using the link we sent you before logging in.';
  // An agent of a small agency is active from the start: switched off is switched off, also with an open invite.
  if (user.inviteToken && user.role !== 'agent') return 'Account not activated. Check your invite email.';
  return DEACTIVATED_MESSAGE;
};

// An agent has a password now, so the invite link must not set another one. Not saved here.
// Returns whether a link was open. An agency's link also activates it, so that one stays.
const closeAgentInvite = (user) => {
  if (user.role !== 'agent' || !user.inviteToken) return false;
  user.inviteToken = undefined;
  user.inviteTokenExpires = undefined;
  return true;
};

// Whether this account may sign in or use a token. A deleted account never can, even if an admin
// switches it back to active.
const canSignIn = (user) => !!user && !!user.isActive && !user.isDeleted;

// The 409 message when a sign-up uses an email that already has an account.
const takenEmailMessage = (user) => (user.isDeleted ? DELETED_EMAIL_MESSAGE : 'Email already registered');

// Called whenever a super agent goes inactive. Leads already submitted keep
// the super agent (locked on the lead); from now on their sub-agents belong to
// MySilah directly, so new leads earn the super agent nothing.
// `comeBack` (a small agency switched off by admin): each agent remembers it, see
// bringBackSubAgents. Returns the ids of the agents then.
const releaseSubAgents = async (superAgentId, { comeBack = false } = {}) => {
  if (!comeBack) return User.updateMany({ superAgent: superAgentId }, { $set: { superAgent: null } });
  const agents = await User.find({ superAgent: superAgentId }).select('_id').lean();
  await User.updateMany({ superAgent: superAgentId }, { $set: { superAgent: null, returnToSmallAgency: superAgentId } });
  return agents.map((a) => a._id);
};

// A small agency is switched on again: its agents come back, except those who have
// another partner or a processing agency by now, or deleted their account.
// Returns the ids of the ones that came back.
const bringBackSubAgents = async (smallAgencyId) => {
  const waiting = {
    returnToSmallAgency: smallAgencyId, role: 'agent', superAgent: null, agency: null,
    isSuperAgent: { $ne: true }, isDeleted: { $ne: true },
  };
  const agents = await User.find(waiting).select('_id').lean();
  await User.updateMany(waiting, { $set: { superAgent: smallAgencyId, returnToSmallAgency: null } });
  await forgetReturnTo(smallAgencyId);
  return agents.map((a) => a._id);
};
const forgetReturnTo = async (smallAgencyId) =>
  User.updateMany({ returnToSmallAgency: smallAgencyId }, { $set: { returnToSmallAgency: null } });

// Why an admin can't make this agent a super agent, null when it is possible.
// Under a processing agency: taking that link away would also change who earns on
// the leads already sent, so the admin removes it first, knowingly.
const superAgentBlockReason = (agent) => {
  if (agent.isSmallAgency) return 'This is a small agency';
  if (agent.isSuperAgent) return 'This agent is already a super agent';
  if (agent.isDeleted) return 'The owner deleted this account';
  if (!agent.isActive) return 'This agent is switched off. Switch the agent on first.';
  if (agent.agency) return 'This agent is under a processing agency. Remove the Tagged Agency first (Agents, Edit).';
  return null;
};

// The agents this one invited who can move under them: active and with no partner.
const movableInvites = (agentId) => ({
  referredBy: agentId, role: 'agent', isActive: true, isDeleted: { $ne: true },
  isSuperAgent: { $ne: true }, superAgent: null, agency: null, returnToSmallAgency: null,
});

// Whose lead a newly submitted lead of this agent is. `superAgent`: the agent's
// partner, only while that one is active. `smallAgency`: that partner when it is a
// small agency, or the submitter when the small agency sends the lead itself.
// `agentUser` needs role, superAgent and isSmallAgency.
const NO_PARTNER = { superAgent: null, smallAgency: null };
const resolvePartner = async (agentUser) => {
  if (agentUser?.role !== 'agent') return NO_PARTNER;
  if (agentUser.isSmallAgency) return { superAgent: null, smallAgency: agentUser._id };
  if (!agentUser.superAgent) return NO_PARTNER;
  const partner = await User.findOne({ _id: agentUser.superAgent, isSuperAgent: true, isActive: true }).select('_id isSmallAgency').lean();
  if (!partner) return NO_PARTNER;
  return { superAgent: partner._id, smallAgency: partner.isSmallAgency ? partner._id : null };
};

module.exports = {
  DEACTIVATED_MESSAGE,
  DELETED_EMAIL_MESSAGE,
  DELETED_MESSAGE,
  canSignIn,
  closeAgentInvite,
  takenEmailMessage,
  generateSuperAgentCode,
  generateUniqueReferralCode,
  inactiveMessage,
  releaseSubAgents,
  bringBackSubAgents,
  forgetReturnTo,
  resolvePartner,
  superAgentBlockReason,
  movableInvites,
};
