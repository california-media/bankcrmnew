const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { getIO } = require('./io');
const { sendPushForNotifications } = require('./push');

function formatStatus(s) {
  return s.replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

async function getAdminIds() {
  const admins = await User.find({ role: 'admin' }).select('_id').lean();
  return admins.map((a) => String(a._id));
}

// Agency Coordinators work the agency-wide pages, so they get a copy of
// every notification sent to their agency's account.
async function getCoordinatorIds(agencyIds) {
  if (!agencyIds.length) return [];
  const coordinators = await User.find({
    role: 'employee',
    employeeType: 'coordinator',
    isActive: true,
    agency: { $in: agencyIds },
  }).select('_id').lean();
  return coordinators.map((c) => String(c._id));
}

// data.noCoordinatorCopy skips the automatic Coordinator copies — for
// things Coordinators can't open (e.g. invoices).
async function createAndEmit(recipientIds, data, actorId) {
  const { type, title, body, lead, invoice, noCoordinatorCopy } = data;
  const actorStr = actorId ? String(actorId) : null;
  const baseIds = recipientIds.filter(Boolean).map(String).filter((id) => mongoose.Types.ObjectId.isValid(id));
  const agencyIds = baseIds.length
    ? (await User.find({ _id: { $in: baseIds }, role: 'agency' }).select('_id').lean()).map((a) => String(a._id))
    : [];
  const coordinatorIds = noCoordinatorCopy ? [] : await getCoordinatorIds(agencyIds);
  const unique = [
    ...new Set(
      [...baseIds, ...coordinatorIds].filter((id) => id !== actorStr)
    ),
  ];
  if (!unique.length) return;

  const docs = await Notification.insertMany(
    unique.map((recipient) => ({ recipient, type, title, body, lead: lead || undefined, invoice: invoice || undefined }))
  );

  const io = getIO();
  if (io) {
    docs.forEach((doc) => io.to(String(doc.recipient)).emit('notification', doc));
  }

  // Same notifications to the recipients' phones. Not awaited: a push problem
  // never slows down or breaks the action that triggered it.
  sendPushForNotifications(docs);
}

module.exports = { createAndEmit, getAdminIds, formatStatus };
