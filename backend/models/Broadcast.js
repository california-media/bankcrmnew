const mongoose = require('mongoose');

// A manual notification sent from the admin Notification Center (history only;
// the recipients' copies are ordinary 'announcement' Notifications).
const broadcastSchema = new mongoose.Schema(
  {
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true, trim: true },
    // The cleaned audience it was sent with (services/broadcastAudience.js)
    audience: { type: mongoose.Schema.Types.Mixed },
    recipientCount: { type: Number, default: 0 },
    sentBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true }
);

broadcastSchema.index({ createdAt: -1 });

module.exports = mongoose.model('Broadcast', broadcastSchema);
