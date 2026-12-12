const mongoose = require('mongoose');

// One phone that gets push notifications (an Expo push token). A token is one
// phone: signing in as someone else on it moves the token to them, so a shared
// phone never pushes to the previous user.
const pushDeviceSchema = new mongoose.Schema(
  {
    user: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    token: { type: String, required: true, unique: true },
    platform: { type: String, enum: ['ios', 'android'], required: true },
    // The app's Updates > Settings switches; off also stops that category's pushes
    prefs: {
      referrals: { type: Boolean, default: true },
      rewards: { type: Boolean, default: true },
    },
  },
  { timestamps: true }
);

module.exports = mongoose.model('PushDevice', pushDeviceSchema);
