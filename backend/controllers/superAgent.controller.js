const Lead = require('../models/Lead');
const User = require('../models/User');

// What a super agent or small agency sees of a lead its agent submitted. Only
// these fields are sent: a field added to Lead later stays hidden until it is
// added here. Never here: the customer's phone, email or their change history,
// internal notes, documents, the processing agency's receipt, staff e-mails, and
// any money except the partner's own share (sent as myCommission*).
const SHOWN_ON_SUB_LEAD = new Set([
  '_id', 'leadNumber', 'referenceNo', 'isReferral', 'source', 'createdAt', 'updatedAt',
  'customerName', 'nationality', 'city', 'visaType', 'companyName', 'jobTitle', 'yearsOfExperience', 'customerSalary',
  'productType', 'bank', 'cardProduct', 'loanProduct', 'accountProduct', 'accountType', 'loanAmount', 'loanType',
  'status', 'statusHistory', 'productHistory', 'engagementStatus', 'employeeStatus', 'consentStatus', 'loanStatus',
  'agent', 'agency', 'assignedEmployee', 'assignedCpvEmployee', 'assignedSalesEmployee',
  'notes', 'remarks', 'clawedBackAt', 'clawbackReason',
]);
// Bank milestones come in pairs (cpvDone + cpvNote, ...): read from the model so
// a new milestone shows up by itself.
Object.keys(Lead.schema.paths)
  .filter((path) => path.endsWith('Done'))
  .forEach((done) => {
    SHOWN_ON_SUB_LEAD.add(done);
    SHOWN_ON_SUB_LEAD.add(done.replace(/Done$/, 'Note'));
  });

const redactForSuperAgent = (leadDoc) => {
  const lead = leadDoc.toObject ? leadDoc.toObject() : leadDoc;
  const out = Object.fromEntries(Object.entries(lead).filter(([key]) => SHOWN_ON_SUB_LEAD.has(key)));
  const nameOnly = (person) => (person?.name ? { _id: person._id, name: person.name } : person);
  out.agent = nameOnly(out.agent);
  for (const k of ['statusHistory', 'productHistory']) {
    if (out[k]) out[k] = out[k].map((h) => ({ ...h, changedBy: nameOnly(h.changedBy) }));
  }
  // Strip agent-facing payable/receivable out of populated product brackets
  ['cardProduct', 'loanProduct', 'accountProduct'].forEach((k) => {
    if (out[k] && Array.isArray(out[k].commissionBrackets)) {
      out[k] = {
        ...out[k],
        commissionBrackets: lead.smallAgencyRate?.brackets
          // A small agency's share per level, from the amounts saved on the lead (loans: %).
          ? lead.smallAgencyRate.brackets.map((b) => ({
            minimumSalary: b.minimumSalary,
            [k === 'loanProduct' ? 'agencyOverridePct' : 'agencyOverride']: Math.round((b.total - b.agentAmount) * 10000) / 10000,
          }))
          : out[k].commissionBrackets.map((b) => ({
            minimumSalary: b.minimumSalary,
            agencyOverride: b.agencyOverride,
          })),
      };
    }
  });
  out.myCommission = lead.agencyOverrideAmount || 0;
  out.myCommissionStatus = lead.agencyOverrideStatus || 'none';
  out.myCommissionPaidAt = lead.agencyOverridePaidAt;
  return out;
};

const requireSuperAgent = (req, res) => {
  if (!req.user.isSuperAgent) {
    res.status(403).json({ message: 'Super agent access only' });
    return false;
  }
  return true;
};

/** GET /api/super-agent/leads — leads submitted by my sub-agents (no contact info, no sub-agent commission) */
exports.subAgentLeads = async (req, res) => {
  try {
    if (!requireSuperAgent(req, res)) return;
    const leads = await Lead.find({ superAgent: req.user._id, status: { $ne: 'draft' } })
      .populate('bank', 'name code')
      .populate('agent', 'name')
      .populate('agency', 'name')
      .populate('cardProduct', 'name cardType')
      .populate('loanProduct', 'name loanCategory')
      .populate('accountProduct', 'name accountCategory')
      .populate('employeeStatus', 'label color')
      .populate('consentStatus', 'label color')
      .sort({ updatedAt: -1 });
    res.json(leads.map(redactForSuperAgent));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/** GET /api/super-agent/sub-agents — read-only list of my current sub-agents */
exports.subAgents = async (req, res) => {
  try {
    if (!requireSuperAgent(req, res)) return;
    const subs = await User.find({ superAgent: req.user._id }).select('name email phone isActive createdAt').sort({ createdAt: -1 }).lean();
    const counts = await Lead.aggregate([
      { $match: { superAgent: req.user._id, status: { $ne: 'draft' } } },
      // A clawed-back lead still counts in total but not as approved ($not: clawedBackAt missing or null).
      { $group: { _id: '$agent', total: { $sum: 1 }, approved: { $sum: { $cond: [{ $and: [{ $in: ['$status', ['approved', 'disbursed']] }, { $not: ['$clawedBackAt'] }] }, 1, 0] } } } },
    ]);
    const by = Object.fromEntries(counts.map((c) => [String(c._id), c]));
    res.json({
      superAgentCode: req.user.superAgentCode,
      subAgents: subs.map((s) => ({
        _id: s._id,
        name: s.name,
        email: s.email,
        phone: s.phone,
        isActive: s.isActive,
        createdAt: s.createdAt,
        totalLeads: by[String(s._id)]?.total || 0,
        approvedLeads: by[String(s._id)]?.approved || 0,
      })),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/** GET /api/super-agent/earnings — the commission (SA differ) I earn from my sub-agents' leads */
exports.earnings = async (req, res) => {
  try {
    if (!requireSuperAgent(req, res)) return;
    const leads = await Lead.find({ agencyOverrideAgency: req.user._id })
      .populate('bank', 'name')
      .populate('agent', 'name')
      .populate('cardProduct', 'name')
      .populate('loanProduct', 'name')
      .populate('accountProduct', 'name')
      .select('leadNumber customerName status productType bank agent cardProduct loanProduct accountProduct agencyOverrideAmount agencyOverrideTakenBack agencyOverrideClawbackDeducted agencyOverrideStatus agencyOverridePaidAt updatedAt')
      .sort({ updatedAt: -1 })
      .lean();
    // The share is decided at approval: before that a lead is not in the list, however it was sent.
    const isWaiting = (l) => ['draft', 'submitted'].includes(l.status) && l.agencyOverrideStatus === 'none';
    const rows = leads.filter((l) => !isWaiting(l)).map((l) => ({
      _id: l._id,
      leadNumber: l.leadNumber,
      customerName: l.customerName,
      status: l.status,
      productType: l.productType,
      bank: l.bank,
      agent: l.agent ? { name: l.agent.name } : null,
      product: l.cardProduct || l.loanProduct || l.accountProduct || null,
      amount: l.agencyOverrideAmount,
      // Paid, then taken back: the lead was rejected or its loan became smaller.
      takenBack: l.agencyOverrideTakenBack || 0,
      // The part of the payment that repaid a debt: the rest was sent.
      clawbackDeducted: l.agencyOverrideClawbackDeducted || 0,
      paymentStatus: l.agencyOverrideStatus,
      paidAt: l.agencyOverridePaidAt,
      updatedAt: l.updatedAt,
    }));
    const sum = (st) => rows.filter((r) => r.paymentStatus === st).reduce((a, r) => a + (r.amount || 0) - r.takenBack, 0);
    const me = await User.findById(req.user._id).select('clawbackDue').lean();
    res.json({ pending: sum('pending'), paid: sum('paid'), total: sum('pending') + sum('paid'), clawbackDue: me?.clawbackDue || 0, leads: rows });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// Joining a super agent after registration is one-time: an agent who already
// has one can't switch or leave on their own (admin still can, from Agents).
// Agents under an agency stay out so a lead never has both above it.
const joinBlockReason = (user) => {
  if (user.isSmallAgency) return 'A small agency cannot join another partner';
  if (user.isSuperAgent) return 'A super agent cannot join another super agent';
  if (user.agency) return 'Agents under an agency cannot join a super agent';
  if (user.superAgent) return 'You are already attached to a super agent or small agency';
  return null;
};

const findJoinableSuperAgent = (code) =>
  User.findOne({ superAgentCode: String(code || '').trim().toUpperCase(), isSuperAgent: true, isActive: true })
    .select('name companyName superAgentCode isSmallAgency');
// A small agency goes by its company.
const companyOf = (partner) => (partner.isSmallAgency && partner.companyName ? { companyName: partner.companyName } : {});

/**
 * GET /api/super-agent/lookup?code=SA1234AB  (agent)
 * Response: { name, companyName (small agency), superAgentCode, partnerType } — shown to the agent before they confirm joining.
 * partnerType 'small_agency': the agent's own amount can change, so the page must not promise otherwise.
 */
exports.lookup = async (req, res) => {
  try {
    const blocked = joinBlockReason(req.user);
    if (blocked) return res.status(400).json({ message: blocked });
    if (!String(req.query.code || '').trim()) return res.status(400).json({ message: 'Enter a super agent or small agency code' });
    const sa = await findJoinableSuperAgent(req.query.code);
    if (!sa) return res.status(404).json({ message: 'Invalid or inactive super agent or small agency code' });
    res.json({ name: sa.name, ...companyOf(sa), superAgentCode: sa.superAgentCode, partnerType: sa.isSmallAgency ? 'small_agency' : 'super_agent' });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/super-agent/join  (agent)
 * Body: { code, partnerType } (partnerType = what the page showed; the app in the stores
 * sends none and promises that the own commission stays, which a small agency can change).
 * Attaches the agent instantly; leads they submit from now on earn this super agent its
 * differ. Already-submitted leads are unchanged.
 * Response: { superAgent: { _id, name, superAgentCode } }
 */
exports.join = async (req, res) => {
  try {
    const blocked = joinBlockReason(req.user);
    if (blocked) return res.status(400).json({ message: blocked });
    if (!String(req.body.code || '').trim()) return res.status(400).json({ message: 'Enter a super agent or small agency code' });
    const sa = await findJoinableSuperAgent(req.body.code);
    if (!sa) return res.status(404).json({ message: 'Invalid or inactive super agent or small agency code' });
    if (sa.isSmallAgency && req.body.partnerType !== 'small_agency') {
      return res.status(400).json({ message: 'This code belongs to a small agency. Please update the app or use the website to join it.' });
    }

    // Conditional update so two quick requests can't attach to two super agents
    const updated = await User.findOneAndUpdate(
      { _id: req.user._id, role: 'agent', isSuperAgent: { $ne: true }, superAgent: null, agency: null },
      { $set: { superAgent: sa._id, returnToSmallAgency: null } },
      { new: true }
    );
    if (!updated) return res.status(400).json({ message: 'You are already attached to a super agent or small agency' });
    res.json({ superAgent: { _id: sa._id, name: sa.name, ...companyOf(sa), superAgentCode: sa.superAgentCode, isSmallAgency: !!sa.isSmallAgency } });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.redactForSuperAgent = redactForSuperAgent;
