const Notification = require('../models/Notification');
const PushDevice = require('../models/PushDevice');

const PUSH_TOKEN_RE = /^Expo(nent)?PushToken\[[^\]]+\]$/;
const isPushToken = (t) => typeof t === 'string' && t.length <= 255 && PUSH_TOKEN_RE.test(t);

exports.list = async (req, res) => {
  try {
    const notifications = await Notification.find({ recipient: req.user._id })
      .sort({ createdAt: -1 })
      .limit(50)
      .lean();
    res.json(notifications);
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

exports.markRead = async (req, res) => {
  try {
    const { ids, all } = req.body;
    const filter = { recipient: req.user._id };
    if (all) {
      filter.isRead = false;
    } else {
      if (!Array.isArray(ids) || !ids.length)
        return res.status(400).json({ message: 'ids array required' });
      filter._id = { $in: ids };
    }
    await Notification.updateMany(filter, { isRead: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// PUT /api/notifications/device { token, platform, prefs? }
// Upsert by token: the token now belongs to whoever is signed in on that phone.
exports.registerDevice = async (req, res) => {
  try {
    const { token, platform, prefs } = req.body || {};
    if (!isPushToken(token)) return res.status(400).json({ message: 'Invalid push token' });
    if (!['ios', 'android'].includes(platform)) return res.status(400).json({ message: 'platform must be ios or android' });
    const set = { user: req.user._id, platform };
    // Missing or malformed switch = on (same as the app's parsePrefs)
    if (prefs && typeof prefs === 'object') {
      set.prefs = { referrals: prefs.referrals !== false, rewards: prefs.rewards !== false };
    }
    await PushDevice.updateOne({ token }, { $set: set }, { upsert: true });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

// POST /api/notifications/device/unregister { token } — on sign-out. Only the
// signed-in user's own token is removed.
exports.unregisterDevice = async (req, res) => {
  try {
    const { token } = req.body || {};
    if (typeof token !== 'string' || !token) return res.status(400).json({ message: 'token required' });
    await PushDevice.deleteOne({ token, user: req.user._id });
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};
