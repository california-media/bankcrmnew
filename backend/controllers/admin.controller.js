const mongoose = require('mongoose');
const User = require('../models/User');
const Lead = require('../models/Lead');
const { generateReferralCode } = require('../utils/token');
const PayoutCorrection = require('../models/PayoutCorrection');
const SmallAgencyRate = require('../models/SmallAgencyRate');
const SmallAgencySlab = require('../models/SmallAgencySlab');
const SlabBonusPayout = require('../models/SlabBonusPayout');
const {
  releaseSubAgents, bringBackSubAgents, forgetReturnTo, generateSuperAgentCode, superAgentBlockReason, movableInvites,
  closeAgentInvite,
} = require('../utils/superAgent');
const { createAndEmit } = require('../utils/notify');
const { sendPartnerWelcome } = require('../services/partnerWelcome.service');
const { stillPaid } = require('../services/commission.service');
const { tellMove } = require('../services/agencyAgents.service');
const { WITHOUT_SECRETS } = require('../utils/secretFields');

const CHANGED_MESSAGE = 'This agent was changed at the same moment. Please reload the page and try again.';
const SMALL_AGENCY_AGENTS_MESSAGE = 'Only the super admin can add an agent to a small agency or remove one';

// A clawed-back lead keeps status 'approved'/'disbursed' but no longer counts as one.
// Aggregation form: true when clawedBackAt is missing or null.
const NOT_CLAWED_BACK = { $not: ['$clawedBackAt'] };
// Aggregation form of commission.service stillPaid, for paid commissions.
const STILL_PAID = { $subtract: [{ $ifNull: ['$commission', 0] }, { $ifNull: ['$commissionTakenBack', 0] }] };

const sanitizeAgent = (user) => ({
  id: user._id,
  _id: user._id,
  name: user.name,
  email: user.email,
  phone: user.phone,
  role: user.role,
  referralCode: user.referralCode,
  isActive: user.isActive,
  createdAt: user.createdAt,
  bankDetails: user.bankDetails,
  agency: user.agency,
  isSuperAgent: !!user.isSuperAgent,
  superAgentCode: user.superAgentCode,
  isSmallAgency: !!user.isSmallAgency,
  companyName: user.companyName,
  superAgent: user.superAgent,
});

/**
 * GET /api/admin/agents  (admin)
 * Response: agents with summary counts (total leads, approved leads, paid commission).
 */
// Pending sign-ups live in the "Pending Approval" tab of their own page.
const SUPER_AGENTS = { role: 'agent', isSuperAgent: true, isSmallAgency: { $ne: true } };
const SMALL_AGENCIES = { role: 'agent', isSmallAgency: true };
const listAgentsWhere = (filter) => async (req, res) => {
  try {
    const agents = await User.find(filter)
      .select(WITHOUT_SECRETS)
      .populate('referredBy', 'name email referralCode')
      .populate('agency', 'name email')
      .populate('superAgent', 'name companyName email superAgentCode isSmallAgency')
      .sort({ createdAt: -1 });

    const ids = agents.map((a) => a._id);
    const subCounts = await User.aggregate([
      { $match: { superAgent: { $in: ids } } },
      { $group: { _id: '$superAgent', n: { $sum: 1 } } },
    ]);
    const subCountBy = Object.fromEntries(subCounts.map((c) => [String(c._id), c.n]));
    const stats = await Lead.aggregate([
      { $match: { agent: { $in: ids } } },
      {
        $group: {
          _id: '$agent',
          total: { $sum: 1 },
          approved: { $sum: { $cond: [{ $and: [{ $in: ['$status', ['approved', 'disbursed']] }, NOT_CLAWED_BACK] }, 1, 0] } },
          paidCommission: {
            $sum: { $cond: [{ $eq: ['$commissionStatus', 'paid'] }, STILL_PAID, 0] },
          },
        },
      },
    ]);
    const byAgent = Object.fromEntries(stats.map((s) => [String(s._id), s]));

    const enriched = agents.map((a) => ({
      ...a.toObject(),
      stats: byAgent[String(a._id)] || { total: 0, approved: 0, paidCommission: 0 },
      subAgentCount: subCountBy[String(a._id)] || 0,
    }));
    res.json(enriched);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
exports.listAgents = listAgentsWhere({ role: 'agent', isSuperAgent: { $ne: true } });
exports.listSuperAgents = listAgentsWhere({ ...SUPER_AGENTS, registrationStatus: { $ne: 'pending' } });
exports.listSmallAgencies = listAgentsWhere({ ...SMALL_AGENCIES, registrationStatus: { $ne: 'pending' } });

/**
 * GET /api/admin/overview  (admin)
 * Top-level counts for the admin landing page.
 */
exports.overview = async (req, res) => {
  try {
    const now = new Date();
    const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
    const startOfLastMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);

    const [agents, agencies, banks, totalLeads, approvedLeads, pendingLeads, activeLeads, cpvDoneLeads, activateDoneLeads, paidAgg, payableAgg, pipelineAgg, topAgentsAgg, productPayoutsAgg] = await Promise.all([
      User.countDocuments({ role: 'agent' }),
      User.countDocuments({ role: 'agency' }),
      require('../models/Bank').countDocuments(),
      Lead.countDocuments(),
      Lead.countDocuments({ status: 'approved', clawedBackAt: null }),
      Lead.countDocuments({ status: { $in: ['submitted', 'under_review'] } }),
      Lead.countDocuments({ status: { $in: ['submitted', 'under_review', 'assigned', 'approved'] }, clawedBackAt: null }),
      Lead.countDocuments({ cpvDone: true, clawedBackAt: null }),
      Lead.countDocuments({ activateDone: true, clawedBackAt: null }),
      Lead.aggregate([{ $match: { commissionStatus: 'paid' } }, { $group: { _id: null, sum: { $sum: STILL_PAID } } }]),
      Lead.aggregate([{ $match: { commissionStatus: 'payable' } }, { $group: { _id: null, sum: { $sum: '$commission' } } }]),
      // Clawed-back leads get their own 'clawed_back' bucket (never approved /
      // disbursed), so the stages still add up to totalLeads.
      Lead.aggregate([{ $group: { _id: { $cond: [{ $ifNull: ['$clawedBackAt', false] }, 'clawed_back', '$status'] }, count: { $sum: 1 } } }]),
      Lead.aggregate([
        { $match: { commissionStatus: 'paid' } },
        { $group: { _id: '$agent', paid: { $sum: STILL_PAID } } },
        { $sort: { paid: -1 } },
        { $limit: 5 },
        { $lookup: { from: 'users', localField: '_id', foreignField: '_id', as: 'agentDoc' } },
        { $unwind: '$agentDoc' },
        { $project: { _id: 1, name: '$agentDoc.name', email: '$agentDoc.email', companyName: '$agentDoc.companyName', isSmallAgency: '$agentDoc.isSmallAgency', paid: 1 } },
      ]),
      Lead.aggregate([
        { $match: { commissionStatus: 'paid' } },
        { $group: { _id: '$productType', paid: { $sum: STILL_PAID }, count: { $sum: 1 } } },
      ]),
    ]);

    const pipelineMap = Object.fromEntries(pipelineAgg.map((p) => [p._id, p.count]));
    const pipeline = [
      { status: 'draft', label: 'Draft', count: pipelineMap.draft || 0 },
      { status: 'submitted', label: 'Submitted', count: pipelineMap.submitted || 0 },
      { status: 'under_review', label: 'Under Review', count: pipelineMap.under_review || 0 },
      { status: 'assigned', label: 'Assigned', count: pipelineMap.assigned || 0 },
      { status: 'approved', label: 'Approved', count: pipelineMap.approved || 0 },
      { status: 'disbursed', label: 'Disbursed', count: pipelineMap.disbursed || 0 },
      { status: 'rejected', label: 'Rejected', count: pipelineMap.rejected || 0 },
    ];
    // Only when there are any. `_id` too, matching the raw group key.
    if (pipelineMap.clawed_back) {
      pipeline.push({ _id: 'clawed_back', status: 'clawed_back', label: 'Clawed Back', count: pipelineMap.clawed_back });
    }

    const [thisMonthLeads, lastMonthLeads, thisMonthPaid, lastMonthPaid, thisMonthActive, lastMonthActive] = await Promise.all([
      Lead.countDocuments({ createdAt: { $gte: startOfMonth } }),
      Lead.countDocuments({ createdAt: { $gte: startOfLastMonth, $lt: startOfMonth } }),
      Lead.aggregate([{ $match: { commissionStatus: 'paid', createdAt: { $gte: startOfMonth } } }, { $group: { _id: null, sum: { $sum: STILL_PAID } } }]),
      Lead.aggregate([{ $match: { commissionStatus: 'paid', createdAt: { $gte: startOfLastMonth, $lt: startOfMonth } } }, { $group: { _id: null, sum: { $sum: STILL_PAID } } }]),
      Lead.countDocuments({ status: { $in: ['submitted', 'under_review', 'assigned', 'approved'] }, clawedBackAt: null, createdAt: { $gte: startOfMonth } }),
      Lead.countDocuments({ status: { $in: ['submitted', 'under_review', 'assigned', 'approved'] }, clawedBackAt: null, createdAt: { $gte: startOfLastMonth, $lt: startOfMonth } }),
    ]);
    const delta = (curr, prev) => prev === 0 ? null : +((curr - prev) / prev * 100).toFixed(1);

    const PRODUCT_LABELS = { credit_card: 'Credit Card', loan: 'Loan', account: 'Account' };
    const productPayouts = productPayoutsAgg.map((p) => ({
      type: p._id,
      label: PRODUCT_LABELS[p._id] || p._id,
      paid: p.paid,
      count: p.count,
    }));

    res.json({
      agents,
      agencies,
      banks,
      totalLeads,
      approvedLeads,
      pendingLeads,
      activeLeads,
      cpvDoneLeads,
      activateDoneLeads,
      paidCommission: paidAgg[0]?.sum || 0,
      payableCommission: payableAgg[0]?.sum || 0,
      pipeline,
      topAgents: topAgentsAgg,
      productPayouts,
      trend: {
        totalLeads: delta(thisMonthLeads, lastMonthLeads),
        activeLeads: delta(thisMonthActive, lastMonthActive),
        paidCommission: delta(thisMonthPaid[0]?.sum || 0, lastMonthPaid[0]?.sum || 0),
      },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/admin/agents/:id  (admin)
 */
exports.getAgent = async (req, res) => {
  try {
    const agent = await User.findOne({ _id: req.params.id, role: 'agent' })
      .select(WITHOUT_SECRETS)
      .populate('referredBy', 'name email referralCode')
      .populate('superAgent', 'name companyName email superAgentCode isSmallAgency')
      .select('+superAgentMadeBy')
      .populate('superAgentMadeBy', 'name email')
      .populate('bankDetails.verifiedBy', 'name email');
    if (!agent) return res.status(404).json({ message: 'Agent not found' });

    const subAgents = agent.isSuperAgent
      ? await User.find({ superAgent: agent._id }).select('name email phone isActive createdAt').sort({ createdAt: -1 })
      : [];

    const leads = await Lead.find({ agent: agent._id })
      .select('status commission commissionTakenBack commissionStatus createdAt customerName bank productType loanAmount leadNumber clawedBackAt')
      .populate('bank', 'name')
      .sort({ createdAt: -1 });

    const paidLeads = leads.filter((l) => l.commissionStatus === 'paid');
    const stats = {
      total: leads.length,
      approved: leads.filter((l) => ['approved', 'disbursed'].includes(l.status) && !l.clawedBackAt).length,
      paid: paidLeads.length,
      paidCommission: paidLeads.reduce((s, l) => s + stillPaid(l), 0),
      pending: leads.filter((l) => ['submitted', 'under_review', 'assigned'].includes(l.status)).length,
    };

    // For "Make Super Agent".
    const superAgentBlock = superAgentBlockReason(agent);
    const invitedCount = superAgentBlock ? 0 : await User.countDocuments(movableInvites(agent._id));

    res.json({ agent, stats, subAgents, leads: leads.slice(0, 20), superAgentBlock, invitedCount });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/admin/agents  (admin)
 * Body: { name, email, password, phone? }
 * Response 201: { user }
 */
exports.createAgent = async (req, res) => {
  try {
    const { name, email, password, phone, superAgentCode } = req.body;
    if (!name || !email || !password)
      return res.status(400).json({ message: 'name, email, and password are required' });

    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already registered' });

    let superAgent;
    if (superAgentCode && String(superAgentCode).trim()) {
      const sa = await User.findOne({ superAgentCode: String(superAgentCode).trim().toUpperCase(), isSuperAgent: true, isActive: true });
      if (!sa) return res.status(400).json({ message: 'Invalid or inactive super agent or small agency code' });
      if (sa.isSmallAgency && req.user.adminScope) return res.status(403).json({ message: SMALL_AGENCY_AGENTS_MESSAGE });
      superAgent = sa;
    }

    const agent = await User.create({
      name,
      email: email.toLowerCase(),
      password,
      phone: phone || undefined,
      role: 'agent',
      isActive: true,
      referralCode: generateReferralCode(),
      ...(superAgent ? { superAgent: superAgent._id } : {}),
    });
    sendPartnerWelcome(agent).catch(() => {});
    if (superAgent?.isSmallAgency) await tellMove({ agent, from: null, to: superAgent, by: req.user._id });

    res.status(201).json({ user: sanitizeAgent(agent) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agents/:id  (admin)
 * Body: { name?, email?, phone? }
 */
exports.updateAgent = async (req, res) => {
  try {
    const agent = await User.findOne({ _id: req.params.id, role: 'agent' });
    if (!agent) return res.status(404).json({ message: 'Agent not found' });

    const { name, email, phone, holdPct, bankDetails, agency, superAgentCode } = req.body;
    const partnerBefore = [agent.superAgent, agent.agency].map((x) => String(x || ''));
    if (name !== undefined) agent.name = name;
    if (phone !== undefined) agent.phone = phone;
    if (holdPct !== undefined) agent.holdPct = Math.min(100, Math.max(0, Number(holdPct) || 0));
    if (agency !== undefined) {
      if (agency === null || agency === '') {
        agent.agency = undefined;
      } else {
        if (agent.isSmallAgency) return res.status(400).json({ message: 'A small agency works with MySilah directly and cannot be under a processing agency' });
        const targetAgency = await User.findOne({ _id: agency, role: 'agency' });
        if (!targetAgency) return res.status(400).json({ message: 'Target agency not found' });
        agent.agency = targetAgency._id;
      }
    }
    if (superAgentCode !== undefined) {
      if (!superAgentCode || !String(superAgentCode).trim()) {
        agent.superAgent = null;
      } else {
        if (agent.isSuperAgent) return res.status(400).json({ message: 'A super agent cannot be attached to another super agent' });
        const sa = await User.findOne({ superAgentCode: String(superAgentCode).trim().toUpperCase(), isSuperAgent: true, isActive: true });
        if (!sa) return res.status(400).json({ message: 'Invalid or inactive super agent or small agency code' });
        agent.superAgent = sa._id;
      }
    }
    // A lead of an agent under both would have two partners to pay.
    if (agent.agency && agent.superAgent && await User.exists({ _id: agent.superAgent, isSmallAgency: true })) {
      return res.status(400).json({ message: 'An agent can have only one: a processing agency or a small agency. Remove one of them first.' });
    }
    const [superAgentMoved, agencyMoved] = [agent.superAgent, agent.agency].map((x, i) => String(x || '') !== partnerBefore[i]);
    if (superAgentMoved || agencyMoved) {
      // Admin gave the agent another partner: it does not go back to a small agency that is switched on again.
      agent.returnToSmallAgency = null;
      // Not when another admin gave this agent a partner or made it a super agent since it was loaded.
      agent.$where = { isSuperAgent: agent.isSuperAgent ? true : { $ne: true }, superAgent: partnerBefore[0] || null, agency: partnerBefore[1] || null };
    }
    const partnerOf = (id) => (id ? User.findById(id).select('name companyName email isSmallAgency').lean() : null);
    const [from, to] = superAgentMoved ? await Promise.all([partnerOf(partnerBefore[0]), partnerOf(agent.superAgent)]) : [];
    const smallAgencyMove = !!(from?.isSmallAgency || to?.isSmallAgency);
    if (smallAgencyMove && req.user.adminScope) return res.status(403).json({ message: SMALL_AGENCY_AGENTS_MESSAGE });
    if (email) {
      const lower = email.toLowerCase();
      const conflict = await User.findOne({ email: lower, _id: { $ne: agent._id } });
      if (conflict) return res.status(409).json({ message: 'Email already in use' });
      agent.email = lower;
    }
    if (bankDetails !== undefined) {
      agent.bankDetails = {
        accountHolderName: bankDetails.accountHolderName ?? agent.bankDetails?.accountHolderName ?? '',
        bankName:          bankDetails.bankName          ?? agent.bankDetails?.bankName          ?? '',
        accountNumber:     bankDetails.accountNumber     ?? agent.bankDetails?.accountNumber     ?? '',
        iban:              bankDetails.iban              ?? agent.bankDetails?.iban              ?? '',
        swiftCode:         bankDetails.swiftCode         ?? agent.bankDetails?.swiftCode         ?? '',
        chequeCopy:        agent.bankDetails?.chequeCopy        ?? null,
        bankLetter:        agent.bankDetails?.bankLetter        ?? null,
        confirmedCorrect:  agent.bankDetails?.confirmedCorrect  ?? false,
        verificationStatus: agent.bankDetails?.verificationStatus ?? 'none',
        verifiedBy:        agent.bankDetails?.verifiedBy        ?? null,
        verifiedAt:        agent.bankDetails?.verifiedAt        ?? null,
        rejectReason:      agent.bankDetails?.rejectReason      ?? '',
      };
    }
    await agent.save();
    if (smallAgencyMove) await tellMove({ agent, from, to, by: req.user._id });
    res.json({ user: sanitizeAgent(agent) });
  } catch (err) {
    if (err instanceof mongoose.Error.DocumentNotFoundError) return res.status(409).json({ message: CHANGED_MESSAGE });
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agents/:id/make-super-agent  (admin)
 * Body: { moveInvited?: true } (also move the agents this one invited, see movableInvites)
 * Leads already sent keep the normal agent amount and the partner they were sent
 * under; the SA Differ counts from the next lead on.
 * Response: { superAgentCode, movedCount }
 */
exports.makeSuperAgent = async (req, res) => {
  try {
    const agent = await User.findOne({ _id: req.params.id, role: 'agent' });
    if (!agent) return res.status(404).json({ message: 'Agent not found' });
    const blocked = superAgentBlockReason(agent);
    if (blocked) return res.status(400).json({ message: blocked });

    // No lead is written: the ones already sent are listed on the agent, see
    // User.leadsBeforeSuperAgent. A draft is not sent yet, so it is a new lead.
    const sent = await Lead.find({ agent: agent._id, status: { $ne: 'draft' } }).select('_id').lean();
    const superAgentCode = await generateSuperAgentCode();
    // Only while the agent is still as checked above.
    const updated = await User.findOneAndUpdate(
      { _id: agent._id, role: 'agent', isSuperAgent: { $ne: true }, isActive: true, agency: null },
      {
        $set: {
          isSuperAgent: true, superAgentCode, superAgentSince: new Date(), superAgentMadeBy: req.user._id,
          leadsBeforeSuperAgent: sent.map((l) => l._id), superAgent: null, returnToSmallAgency: null,
        },
      },
      { new: true }
    );
    if (!updated) return res.status(409).json({ message: CHANGED_MESSAGE });

    const invited = req.body?.moveInvited === true ? await User.find(movableInvites(agent._id)).select('_id').lean() : [];
    let movedIds = [];
    if (invited.length) {
      const ids = { _id: { $in: invited.map((u) => u._id) } };
      await User.updateMany({ ...movableInvites(agent._id), ...ids }, { $set: { superAgent: agent._id } });
      // Switched off or deleted meanwhile: nobody stays under an account that is off.
      if (!(await User.exists({ _id: agent._id, isActive: true }))) await releaseSubAgents(agent._id);
      movedIds = (await User.find({ ...ids, superAgent: agent._id }).select('_id').lean()).map((u) => u._id);
      await createAndEmit(movedIds, {
        type: 'announcement',
        title: `${agent.name || 'Your inviter'} is now your super agent`,
        body: `You are now an agent of ${agent.name || 'the person who invited you'}. What you earn on your leads stays the same.`,
      }, req.user._id).catch(() => {});
    }
    await createAndEmit([agent._id], {
      type: 'announcement',
      title: 'You are now a super agent',
      body: `Your super agent code is ${superAgentCode}. Share it with your agents so they can join you. Leads you already sent keep their amount. Sign in again to see your new pages.`,
    }, req.user._id).catch(() => {});

    res.json({ superAgentCode, movedCount: movedIds.length });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agents/:id/reset-password  (admin)
 * Body: { password }
 */
exports.resetAgentPassword = async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || String(password).trim().length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }
    const agent = await User.findOne({ _id: req.params.id, role: 'agent' });
    if (!agent) return res.status(404).json({ message: 'Agent not found' });

    agent.password = password;
    closeAgentInvite(agent);
    await agent.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// A small agency's agents move to MySilah while it is switched off, and come back
// when it is switched on. They are told, because their amounts can change.
const switchSmallAgency = async (smallAgency, actorId) => {
  const name = smallAgency.companyName || smallAgency.name;
  const agentIds = smallAgency.isActive
    ? await bringBackSubAgents(smallAgency._id)
    : await releaseSubAgents(smallAgency._id, { comeBack: true });
  if (!agentIds.length) return;
  await createAndEmit(agentIds, {
    type: 'announcement',
    title: smallAgency.isActive ? `You are with ${name} again` : 'You now work directly with MySilah',
    body: smallAgency.isActive
      ? `${name} is active again and you are one of its agents again. The amount you earn on new leads can be different. Leads you already sent do not change.`
      : `${name} is not active at the moment. The amount you earn on new leads can be different. Leads you already sent do not change.`,
  }, actorId).catch(() => {});
};

/**
 * PATCH /api/admin/agents/:id/toggle-active  (admin)
 */
exports.toggleAgentActive = async (req, res) => {
  try {
    const agent = await User.findOne({ _id: req.params.id, role: 'agent' });
    if (!agent) return res.status(404).json({ message: 'Agent not found' });
    if (agent.isDeleted && !agent.isActive) return res.status(400).json({ message: 'The owner deleted this account, so it cannot be switched on again.' });
    agent.isActive = !agent.isActive;
    agent.deactivatedAt = agent.isActive ? null : new Date();
    // Rejected at sign-up and let in after all: the same as an approval.
    const approvedNow = agent.isActive && agent.registrationStatus === 'rejected';
    if (approvedNow) agent.registrationStatus = 'approved';
    await agent.save();
    if (approvedNow && agent.isSuperAgent) sendPartnerWelcome(agent).catch(() => {});
    // Deactivated super agent: sub-agents go straight to MySilah from now on
    // (leads already submitted keep their super agent, see Lead.superAgent). Done for
    // every agent: another admin can have made this one a super agent just now.
    if (agent.isSmallAgency) await switchSmallAgency(agent, req.user._id);
    else if (!agent.isActive) await releaseSubAgents(agent._id);
    res.json({ user: sanitizeAgent(agent) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/admin/agents/:id  (admin)
 */
exports.deleteAgent = async (req, res) => {
  try {
    // A small agency's leads are paid by its amounts and to its account, so one that was used stays.
    const smallAgency = await User.findOne({ _id: req.params.id, role: 'agent', isSmallAgency: true }).select('clawbackDue').lean();
    if (smallAgency) {
      const { _id } = smallAgency;
      const used = smallAgency.clawbackDue > 0
        || await Lead.exists({ $or: [{ agent: _id }, { superAgent: _id }, { smallAgency: _id }] })
        || await PayoutCorrection.exists({ user: _id })
        || await SlabBonusPayout.exists({ agency: _id });
      if (used) return res.status(400).json({ message: 'This small agency has leads or open money, so it cannot be deleted. Switch it off instead.' });
    }

    const agent = await User.findOneAndDelete({ _id: req.params.id, role: 'agent' });
    if (!agent) return res.status(404).json({ message: 'Agent not found' });
    if (agent.isSuperAgent) await releaseSubAgents(agent._id);
    if (agent.isSmallAgency) {
      await forgetReturnTo(agent._id);
      await SmallAgencyRate.deleteMany({ agency: agent._id });
      await SmallAgencySlab.deleteMany({ agency: agent._id });
    }
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/admin/agencies/pending?type=super|small  (admin)
 * Default: pending agencies. type=super: pending super agents. type=small: pending small agencies.
 */
exports.listPendingAgencies = async (req, res) => {
  try {
    const filter = { super: SUPER_AGENTS, small: SMALL_AGENCIES }[req.query.type] || { role: 'agency' };
    const agencies = await User.find({ ...filter, registrationStatus: 'pending' })
      .select(WITHOUT_SECRETS)
      .sort({ createdAt: -1 });
    res.json(agencies);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agencies/:id/approve  (admin)
 */
exports.approveAgency = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, $or: [{ role: 'agency' }, { role: 'agent', isSuperAgent: true }], registrationStatus: 'pending' });
    if (!agency) return res.status(404).json({ message: 'Pending agency not found' });
    agency.isActive = true;
    agency.registrationStatus = 'approved';
    await agency.save();
    if (agency.isSuperAgent) sendPartnerWelcome(agency).catch(() => {});
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agencies/:id/partner-type  (admin)
 * Body: { type: 'super_agent'|'small_agency', companyName? }
 * The wrong choice was made at sign-up. Only while the request is pending: later
 * there are leads and agents. A small agency needs a company name.
 */
exports.setPartnerType = async (req, res) => {
  try {
    const { type, companyName } = req.body;
    if (!['super_agent', 'small_agency'].includes(type)) return res.status(400).json({ message: 'Unknown partner type' });
    const partner = await User.findOne({ _id: req.params.id, role: 'agent', isSuperAgent: true, registrationStatus: 'pending' });
    if (!partner) return res.status(404).json({ message: 'This request is not pending any more' });
    if (String(companyName || '').trim()) partner.companyName = String(companyName).trim();
    if (type === 'small_agency' && !partner.companyName) return res.status(400).json({ message: 'Company name is required' });
    partner.isSmallAgency = type === 'small_agency';
    await partner.save();
    res.json({ user: sanitizeAgent(partner) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agencies/:id/reject  (admin)
 */
exports.rejectAgency = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, $or: [{ role: 'agency' }, { role: 'agent', isSuperAgent: true }], registrationStatus: 'pending' });
    if (!agency) return res.status(404).json({ message: 'Pending agency not found' });
    agency.registrationStatus = 'rejected';
    await agency.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/admin/blog-editors  (admin)
 */
exports.createBlogEditor = async (req, res) => {
  try {
    const { name, email, password } = req.body;
    if (!name || !email || !password)
      return res.status(400).json({ message: 'name, email, and password are required' });
    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already registered' });
    const editor = await User.create({
      name, email: email.toLowerCase(), password,
      role: 'blog_editor', isActive: true,
    });
    res.status(201).json({ _id: editor._id, name: editor.name, email: editor.email, role: editor.role });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/admin/blog-editors  (admin)
 */
exports.listBlogEditors = async (req, res) => {
  try {
    const editors = await User.find({ role: 'blog_editor' }).select('name email createdAt isActive').lean();
    res.json(editors);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PUT /api/admin/blog-editors/:id  (admin)
 */
exports.updateBlogEditor = async (req, res) => {
  try {
    const { name, email, password } = req.body;
    const editor = await User.findOne({ _id: req.params.id, role: 'blog_editor' });
    if (!editor) return res.status(404).json({ message: 'Blog editor not found' });

    if (email && email.toLowerCase() !== editor.email) {
      const exists = await User.findOne({ email: email.toLowerCase(), _id: { $ne: editor._id } });
      if (exists) return res.status(409).json({ message: 'Email already registered' });
      editor.email = email.toLowerCase();
    }
    if (name) editor.name = name;
    if (password) editor.password = password;

    await editor.save();
    res.json({ _id: editor._id, name: editor.name, email: editor.email, role: editor.role });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/admin/blog-editors/:id  (admin)
 */
exports.deleteBlogEditor = async (req, res) => {
  try {
    await User.findOneAndDelete({ _id: req.params.id, role: 'blog_editor' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

const ADMIN_SCOPES = ['coordinator', 'product', 'leads', 'finance'];
const sanitizeAdminUser = (u) => ({ _id: u._id, name: u.name, email: u.email, role: u.role, adminScope: u.adminScope, isActive: u.isActive, createdAt: u.createdAt });

/**
 * POST /api/admin/admins  (admin)
 * Create a scoped admin account (Coordinator/Product/Leads/Finance).
 * Body: { name, email, password, adminScope }
 * adminScope must be one of ADMIN_SCOPES — this endpoint never creates
 * another unscoped (Super Admin-equivalent) account.
 */
exports.createAdminUser = async (req, res) => {
  try {
    const { name, email, password, adminScope } = req.body;
    if (!name || !email || !password || !adminScope)
      return res.status(400).json({ message: 'name, email, password, and adminScope are required' });
    if (!ADMIN_SCOPES.includes(adminScope))
      return res.status(400).json({ message: `adminScope must be one of: ${ADMIN_SCOPES.join(', ')}` });
    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already registered' });
    const admin = await User.create({
      name, email: email.toLowerCase(), password,
      role: 'admin', adminScope, isActive: true,
    });
    res.status(201).json(sanitizeAdminUser(admin));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/admin/admins  (admin)
 * Lists scoped admin accounts only — the unscoped Super Admin account(s)
 * are not listed or manageable here.
 */
exports.listAdminUsers = async (req, res) => {
  try {
    const admins = await User.find({ role: 'admin', adminScope: { $in: ADMIN_SCOPES } })
      .select('name email adminScope isActive createdAt')
      .sort({ createdAt: -1 })
      .lean();
    res.json(admins);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/admins/:id  (admin)
 * Body: { name?, email?, adminScope? }
 * Scoped to adminScope-tagged accounts only — cannot target an unscoped
 * (Super Admin) account through this endpoint.
 */
exports.updateAdminUser = async (req, res) => {
  try {
    const { name, email, adminScope } = req.body;
    const admin = await User.findOne({ _id: req.params.id, role: 'admin', adminScope: { $in: ADMIN_SCOPES } });
    if (!admin) return res.status(404).json({ message: 'Scoped admin account not found' });

    if (email && email.toLowerCase() !== admin.email) {
      const conflict = await User.findOne({ email: email.toLowerCase(), _id: { $ne: admin._id } });
      if (conflict) return res.status(409).json({ message: 'Email already in use' });
      admin.email = email.toLowerCase();
    }
    if (name) admin.name = name;
    if (adminScope) {
      if (!ADMIN_SCOPES.includes(adminScope))
        return res.status(400).json({ message: `adminScope must be one of: ${ADMIN_SCOPES.join(', ')}` });
      admin.adminScope = adminScope;
    }
    await admin.save();
    res.json(sanitizeAdminUser(admin));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/admins/:id/toggle-active  (admin)
 */
exports.toggleAdminUserActive = async (req, res) => {
  try {
    const admin = await User.findOne({ _id: req.params.id, role: 'admin', adminScope: { $in: ADMIN_SCOPES } });
    if (!admin) return res.status(404).json({ message: 'Scoped admin account not found' });
    admin.isActive = !admin.isActive;
    await admin.save();
    res.json(sanitizeAdminUser(admin));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/admins/:id/reset-password  (admin)
 * Body: { password }
 */
exports.resetAdminUserPassword = async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || String(password).trim().length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }
    const admin = await User.findOne({ _id: req.params.id, role: 'admin', adminScope: { $in: ADMIN_SCOPES } });
    if (!admin) return res.status(404).json({ message: 'Scoped admin account not found' });
    admin.password = password;
    await admin.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/admin/admins/:id  (admin)
 * Scoped accounts only — an unscoped (Super Admin) account can never be
 * deleted through this endpoint, satisfying "cannot delete Super Admin
 * accounts" even before Phase 2's full backend enforcement lands.
 */
exports.deleteAdminUser = async (req, res) => {
  try {
    const deleted = await User.findOneAndDelete({ _id: req.params.id, role: 'admin', adminScope: { $in: ADMIN_SCOPES } });
    if (!deleted) return res.status(404).json({ message: 'Scoped admin account not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// ── Agency Coordinator / Account Access (admin can also create these) ──────
// Same idea as the scoped admin accounts above, but for an agency's
// Coordinator/Account Access employees — admin picks which agency the
// account belongs to. Deliberately scoped to just these two employeeTypes:
// plain CPV/Sales staff stay the agency's own business (via /api/employees),
// not something admin manages.
const AGENCY_EMPLOYEE_TYPES = ['coordinator', 'account'];
const sanitizeAgencyEmployee = (u) => ({
  _id: u._id, name: u.name, email: u.email, role: u.role, employeeType: u.employeeType,
  agency: u.agency, isActive: u.isActive, createdAt: u.createdAt,
});

/**
 * POST /api/admin/agency-employees  (admin)
 * Body: { name, email, password, employeeType, agency }
 * employeeType must be 'coordinator' or 'account'; agency must be an
 * existing agency's user id.
 */
exports.createAgencyEmployee = async (req, res) => {
  try {
    const { name, email, password, employeeType, agency } = req.body;
    if (!name || !email || !password || !employeeType || !agency)
      return res.status(400).json({ message: 'name, email, password, employeeType, and agency are required' });
    if (!AGENCY_EMPLOYEE_TYPES.includes(employeeType))
      return res.status(400).json({ message: `employeeType must be one of: ${AGENCY_EMPLOYEE_TYPES.join(', ')}` });
    const agencyDoc = await User.findOne({ _id: agency, role: 'agency' });
    if (!agencyDoc) return res.status(404).json({ message: 'Agency not found' });
    const exists = await User.findOne({ email: email.toLowerCase() });
    if (exists) return res.status(409).json({ message: 'Email already registered' });

    const employee = await User.create({
      name, email: email.toLowerCase(), password,
      role: 'employee', employeeType, agency: agencyDoc._id, isActive: true,
    });
    res.status(201).json(sanitizeAgencyEmployee(employee));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/admin/agency-employees  (admin)
 * Optional ?agency=<id> to filter to one agency.
 */
exports.listAgencyEmployees = async (req, res) => {
  try {
    const filter = { role: 'employee', employeeType: { $in: AGENCY_EMPLOYEE_TYPES } };
    if (req.query.agency) filter.agency = req.query.agency;
    const employees = await User.find(filter)
      .select('name email employeeType agency isActive createdAt')
      .populate('agency', 'name email')
      .sort({ createdAt: -1 })
      .lean();
    res.json(employees);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agency-employees/:id  (admin)
 * Body: { name?, email?, employeeType? }
 */
exports.updateAgencyEmployee = async (req, res) => {
  try {
    const { name, email, employeeType } = req.body;
    const employee = await User.findOne({ _id: req.params.id, role: 'employee', employeeType: { $in: AGENCY_EMPLOYEE_TYPES } });
    if (!employee) return res.status(404).json({ message: 'Agency employee not found' });

    if (email && email.toLowerCase() !== employee.email) {
      const conflict = await User.findOne({ email: email.toLowerCase(), _id: { $ne: employee._id } });
      if (conflict) return res.status(409).json({ message: 'Email already in use' });
      employee.email = email.toLowerCase();
    }
    if (name) employee.name = name;
    if (employeeType) {
      if (!AGENCY_EMPLOYEE_TYPES.includes(employeeType))
        return res.status(400).json({ message: `employeeType must be one of: ${AGENCY_EMPLOYEE_TYPES.join(', ')}` });
      employee.employeeType = employeeType;
    }
    await employee.save();
    res.json(sanitizeAgencyEmployee(employee));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agency-employees/:id/toggle-active  (admin)
 */
exports.toggleAgencyEmployeeActive = async (req, res) => {
  try {
    const employee = await User.findOne({ _id: req.params.id, role: 'employee', employeeType: { $in: AGENCY_EMPLOYEE_TYPES } });
    if (!employee) return res.status(404).json({ message: 'Agency employee not found' });
    employee.isActive = !employee.isActive;
    await employee.save();
    res.json(sanitizeAgencyEmployee(employee));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agency-employees/:id/reset-password  (admin)
 * Body: { password }
 */
exports.resetAgencyEmployeePassword = async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || String(password).trim().length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }
    const employee = await User.findOne({ _id: req.params.id, role: 'employee', employeeType: { $in: AGENCY_EMPLOYEE_TYPES } });
    if (!employee) return res.status(404).json({ message: 'Agency employee not found' });
    employee.password = password;
    await employee.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/admin/agency-employees/:id  (admin)
 */
exports.deleteAgencyEmployee = async (req, res) => {
  try {
    const deleted = await User.findOneAndDelete({ _id: req.params.id, role: 'employee', employeeType: { $in: AGENCY_EMPLOYEE_TYPES } });
    if (!deleted) return res.status(404).json({ message: 'Agency employee not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/admin/agents/:id/bank-docs/verify  (admin / admin coordinator)
 * Body: { action: 'approve' | 'reject', reason? }
 * Manual verification of the agent's cheque copy and/or bank letter (either is enough). Records who
 * approved it so the agent (and other admins) can see it.
 */
exports.verifyBankDocs = async (req, res) => {
  try {
    const { action, reason } = req.body;
    if (!['approve', 'reject'].includes(action)) {
      return res.status(400).json({ message: "action must be 'approve' or 'reject'" });
    }
    const agent = await User.findOne({ _id: req.params.id, role: 'agent' });
    if (!agent) return res.status(404).json({ message: 'Agent not found' });
    const bd = agent.bankDetails || {};
    if (!bd.chequeCopy && !bd.bankLetter) {
      return res.status(400).json({ message: 'Agent has not uploaded a cheque copy or bank letter' });
    }
    if (action === 'reject' && !String(reason || '').trim()) {
      return res.status(400).json({ message: 'A reason is required when rejecting' });
    }

    agent.bankDetails.verificationStatus = action === 'approve' ? 'approved' : 'rejected';
    agent.bankDetails.verifiedBy = req.user._id;
    agent.bankDetails.verifiedAt = new Date();
    agent.bankDetails.rejectReason = action === 'reject' ? String(reason).trim() : '';
    agent.markModified('bankDetails');
    await agent.save();

    try {
      await createAndEmit([String(agent._id)], {
        type: 'bank_docs',
        title: action === 'approve' ? 'Bank Documents Approved' : 'Bank Documents Rejected',
        body: action === 'approve'
          ? `Your bank documents were approved by ${req.user.name || 'MySilah'}.`
          : `Your bank documents were rejected: ${String(reason).trim()}`,
      }, req.user._id);
    } catch (_) {}

    const populated = await User.findById(agent._id).select('bankDetails').populate('bankDetails.verifiedBy', 'name email');
    res.json({ bankDetails: populated.bankDetails });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
