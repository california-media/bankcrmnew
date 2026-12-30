const User = require('../models/User');
const Broadcast = require('../models/Broadcast');
// Called through the module objects so tests can stub them
const notify = require('../utils/notify');
const broadcastAudience = require('../services/broadcastAudience');

// Admin Notification Center (super admin only): send a manual notification to
// a chosen audience — it lands in the website bell, the app's Updates list and
// as a phone push (createAndEmit does all three).

const ACTIVE = { isActive: true, isDeleted: { $ne: true } };
const TITLE_MAX = 80;
const BODY_MAX = 500;

const displayName = (u) => u.name || u.companyName || u.email;
const byName = (a, b) => String(a.name).localeCompare(String(b.name), undefined, { sensitivity: 'base' });
const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const cleanSorted = (values) => [...new Set(values.filter((v) => typeof v === 'string').map((v) => v.trim()).filter(Boolean))]
  .sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
const text = (v) => (typeof v === 'string' ? v.trim() : '');

const summary = (g) => ({
  count: g.ids.length,
  agents: g.agents.length,
  agencies: g.agencies.length,
  staff: g.staff.length,
  withApp: g.withApp,
});

// GET /api/admin/broadcasts/options — choices for the filter panels
exports.options = async (req, res) => {
  try {
    const [agencies, superAgents, nationalities, locations] = await Promise.all([
      User.find({ role: 'agency', ...ACTIVE }).select('name companyName email').lean(),
      User.find({ role: 'agent', isSuperAgent: true, ...ACTIVE }).select('name companyName email isSmallAgency').lean(),
      User.distinct('nationality', { role: 'agent', ...ACTIVE }),
      User.distinct('location', { role: 'agency', ...ACTIVE }),
    ]);
    res.json({
      agencies: agencies.map((a) => ({ _id: a._id, name: displayName(a) })).sort(byName),
      superAgents: superAgents.map((s) => ({
        _id: s._id,
        name: (s.isSmallAgency && s.companyName) || s.name || s.email,
        isSmallAgency: !!s.isSmallAgency,
      })).sort(byName),
      nationalities: cleanSorted(nationalities),
      locations: cleanSorted(locations),
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/admin/broadcasts/people?q= — "Selected people" search: active agents and agencies
exports.people = async (req, res) => {
  try {
    const q = text(req.query?.q).slice(0, 100);
    if (q.length < 2) return res.json([]);
    const rx = new RegExp(escapeRegex(q), 'i');
    const people = await User.find({
      role: { $in: ['agent', 'agency'] },
      ...ACTIVE,
      $or: [{ name: rx }, { email: rx }, { phone: rx }, { companyName: rx }],
    })
      .select('name companyName email role')
      .sort({ name: 1 })
      .limit(20)
      .lean();
    res.json(people.map((p) => ({ _id: p._id, name: displayName(p), email: p.email, role: p.role })));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/admin/broadcasts/preview { audience } — the live "Goes to N people" count
exports.preview = async (req, res) => {
  try {
    const groups = await broadcastAudience.resolveAudienceGroups(req.body?.audience);
    res.json(summary(groups));
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/admin/broadcasts { title, body, audience }
exports.send = async (req, res) => {
  try {
    const title = text(req.body?.title);
    const body = text(req.body?.body);
    if (!title || title.length > TITLE_MAX) {
      return res.status(400).json({ message: `Title is required (up to ${TITLE_MAX} characters)` });
    }
    if (!body || body.length > BODY_MAX) {
      return res.status(400).json({ message: `Message is required (up to ${BODY_MAX} characters)` });
    }
    const groups = await broadcastAudience.resolveAudienceGroups(req.body?.audience);
    if (!groups.ids.length) return res.status(400).json({ message: 'No one matches this audience' });

    const broadcast = await Broadcast.create({
      title,
      body,
      audience: groups.audience,
      recipientCount: groups.ids.length,
      sentBy: req.user._id,
    });
    // Coordinators get no automatic copy; staff only when ticked in the audience.
    await notify.createAndEmit(groups.ids, { type: 'announcement', title, body, noCoordinatorCopy: true }, req.user._id);

    const doc = typeof broadcast.toObject === 'function' ? broadcast.toObject() : broadcast;
    res.status(201).json({
      broadcast: { ...doc, sentBy: { _id: req.user._id, name: req.user.name, email: req.user.email } },
    });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// GET /api/admin/broadcasts — history, newest first
exports.list = async (req, res) => {
  try {
    const broadcasts = await Broadcast.find()
      .sort({ createdAt: -1 })
      .limit(100)
      .populate('sentBy', 'name email')
      .lean();
    res.json(broadcasts);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
