const User = require('../models/User');
const { WITHOUT_SECRETS } = require('../utils/secretFields');
const { generateInviteToken } = require('../utils/token');
const { sendInviteEmail } = require('../utils/email');

const sanitizeAgency = (a) => ({
  _id: a._id,
  id: a._id,
  name: a.name,
  email: a.email,
  isActive: a.isActive,
  canViewPayouts: a.canViewPayouts,
  isDefaultAgency: a.isDefaultAgency,
  agencyCommissionModel: a.agencyCommissionModel,
  createdAt: a.createdAt,
});

/**
 * POST /api/agencies  (admin)
 * Body: { name?: string, email: string }
 * Creates an inactive agency user with an invite token. The agency adds their
 * own banks and commission rules after activating.
 */
exports.create = async (req, res) => {
  try {
    const { name, email } = req.body;
    if (!email) return res.status(400).json({ message: 'Email is required' });

    const lower = email.toLowerCase();
    const exists = await User.findOne({ email: lower });
    if (exists) return res.status(409).json({ message: 'A user with this email already exists' });

    const inviteToken = generateInviteToken();
    const inviteTokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);

    const agency = await User.create({
      name,
      email: lower,
      role: 'agency',
      inviteToken,
      inviteTokenExpires,
      isActive: false,
    });

    const inviteUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/set-password?token=${inviteToken}`;
    const result = await sendInviteEmail({ to: lower, inviteUrl });

    res.status(201).json({
      agency: sanitizeAgency(agency),
      inviteUrl: result.dev ? inviteUrl : undefined,
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * GET /api/agencies  (admin)
 */
exports.list = async (req, res) => {
  try {
    const agencies = await User.find({ role: 'agency' })
      .select(WITHOUT_SECRETS)
      .sort({ createdAt: -1 });
    res.json(agencies);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/agencies/:id  (admin)
 * Body: { name?, email? }
 */
exports.update = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    const { name, email, agencyCommissionModel } = req.body;
    if (name !== undefined) agency.name = name;
    if (email) {
      const lower = email.toLowerCase();
      const conflict = await User.findOne({ email: lower, _id: { $ne: agency._id } });
      if (conflict) return res.status(409).json({ message: 'Email already in use' });
      agency.email = lower;
    }
    if (agencyCommissionModel !== undefined) {
      if (!['wholesale', 'referral'].includes(agencyCommissionModel)) {
        return res.status(400).json({ message: 'agencyCommissionModel must be wholesale or referral' });
      }
      agency.agencyCommissionModel = agencyCommissionModel;
    }
    await agency.save();
    res.json({ agency: sanitizeAgency(agency) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/agencies/:id/reset-password  (admin)
 * Body: { password }
 */
exports.resetPassword = async (req, res) => {
  try {
    const { password } = req.body;
    if (!password || String(password).trim().length < 6) {
      return res.status(400).json({ message: 'Password must be at least 6 characters' });
    }
    const agency = await User.findOne({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    agency.password = password;
    await agency.save();
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/agencies/:id/toggle-active  (admin)
 */
exports.toggleActive = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    agency.isActive = !agency.isActive;
    await agency.save();
    res.json({ agency: sanitizeAgency(agency) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/agencies/:id/toggle-payouts  (admin)
 */
exports.togglePayouts = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });
    agency.canViewPayouts = !agency.canViewPayouts;
    await agency.save();
    res.json({ agency: sanitizeAgency(agency) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * PATCH /api/agencies/:id/toggle-default  (admin)
 * Only one agency can be default at a time.
 */
exports.toggleDefault = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });

    if (!agency.isDefaultAgency) {
      // Clear default from all others first
      await User.updateMany({ role: 'agency', _id: { $ne: agency._id } }, { isDefaultAgency: false });
    }
    agency.isDefaultAgency = !agency.isDefaultAgency;
    await agency.save();
    res.json({ agency: sanitizeAgency(agency) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * DELETE /api/agencies/:id  (admin)
 */
exports.remove = async (req, res) => {
  try {
    const agency = await User.findOneAndDelete({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/agencies/:id/resend-invite  (admin)
 */
exports.resendInvite = async (req, res) => {
  try {
    const agency = await User.findOne({ _id: req.params.id, role: 'agency' });
    if (!agency) return res.status(404).json({ message: 'Agency not found' });
    if (agency.isActive) return res.status(400).json({ message: 'Agency already activated' });

    agency.inviteToken = generateInviteToken();
    agency.inviteTokenExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
    await agency.save();

    const inviteUrl = `${process.env.CLIENT_URL || 'http://localhost:5173'}/set-password?token=${agency.inviteToken}`;
    const result = await sendInviteEmail({ to: agency.email, inviteUrl });
    res.json({ ok: true, inviteUrl: result.dev ? inviteUrl : undefined });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
