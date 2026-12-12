const mongoose = require('mongoose');
const PushDevice = require('../models/PushDevice');

// Phone pushes for in-app notifications, through the Expo Push Service (one API
// for iOS and Android). Plain fetch, no SDK: nothing new to install on deploy.
const SEND_URL = 'https://exp.host/--/api/v2/push/send';
const RECEIPTS_URL = 'https://exp.host/--/api/v2/push/getReceipts';
const SEND_CHUNK = 100;      // Expo's limit per send request
const RECEIPT_CHUNK = 1000;  // Expo's limit per receipts request
const RECEIPT_DELAY_MS = 15 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;

// Mirrors the app's src/features/notifications/categories.ts (the Updates tabs
// and switches) — keep the two in step.
const REWARD_TYPES = new Set([
  'commission_payable',
  'commission_paid',
  'coins_awarded',
  'agency_payout_submitted',
  'hold_released',
  'reward_clawed_back',
]);
const OTHER_TYPES = new Set(['support_ticket', 'bank_docs', 'bucket_request', 'invoice_note', 'announcement']);
const REFERRAL_TYPES = new Set([
  'lead_created',
  'lead_assigned',
  'status_changed',
  'employee_status_updated',
  'note_added',
  'product_changed',
  'referral',
]);

function categoryOf(type) {
  if (REWARD_TYPES.has(type) || /voucher|redeem/i.test(type)) return 'rewards';
  if (OTHER_TYPES.has(type)) return 'other';
  if (REFERRAL_TYPES.has(type) || /_done$/.test(type)) return 'referrals';
  return 'other';
}

// 'other' (support, announcements, ...) has no switch; a missing pref = on.
function isTypeEnabled(type, prefs) {
  const c = categoryOf(type);
  return c === 'other' || prefs?.[c] !== false;
}

// One message per (notification, recipient's phone), minus switched-off categories.
function buildMessages(docs, devices) {
  const byUser = new Map();
  devices.forEach((d) => {
    const key = String(d.user);
    if (!byUser.has(key)) byUser.set(key, []);
    byUser.get(key).push(d);
  });
  const messages = [];
  docs.forEach((doc) => {
    (byUser.get(String(doc.recipient)) || []).forEach((device) => {
      if (!isTypeEnabled(doc.type, device.prefs)) return;
      messages.push({
        to: device.token,
        title: doc.title,
        body: doc.body,
        sound: 'default',
        channelId: 'default',
        priority: 'high',
        data: {
          notificationId: String(doc._id),
          type: doc.type,
          lead: doc.lead ? String(doc.lead) : null,
          invoice: doc.invoice ? String(doc.invoice) : null,
        },
      });
    });
  });
  return messages;
}

const chunk = (list, size) => {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
};

async function postJson(url, payload) {
  const headers = { accept: 'application/json', 'content-type': 'application/json' };
  if (process.env.EXPO_ACCESS_TOKEN) headers.authorization = `Bearer ${process.env.EXPO_ACCESS_TOKEN}`;
  const res = await fetch(url, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) throw new Error(`HTTP ${res.status} ${json?.errors?.[0]?.message || ''}`.trim());
  return json;
}

// Expo says the app is gone from that phone (uninstalled / push turned off): the token never comes back.
async function dropTokens(tokens) {
  if (!tokens.length) return;
  await PushDevice.deleteMany({ token: { $in: [...new Set(tokens)] } });
}

// Sends in chunks of 100. Returns { ticketId: token } for the messages Expo accepted.
async function sendMessages(messages) {
  const accepted = {};
  const dead = [];
  for (const part of chunk(messages, SEND_CHUNK)) {
    try {
      const json = await postJson(SEND_URL, part);
      // Tickets come back in the same order as the messages
      (json?.data || []).forEach((ticket, i) => {
        const token = part[i]?.to;
        if (!token) return;
        if (ticket?.status === 'ok' && ticket.id) accepted[ticket.id] = token;
        else if (ticket?.details?.error === 'DeviceNotRegistered') dead.push(token);
      });
    } catch (err) {
      console.error('[push] send failed:', err.message);
    }
  }
  await dropTokens(dead);
  return accepted;
}

// A delivery problem only shows in the receipt (Apple / Google's answer), fetched later.
async function checkReceipts(accepted) {
  const dead = [];
  for (const ids of chunk(Object.keys(accepted), RECEIPT_CHUNK)) {
    try {
      const json = await postJson(RECEIPTS_URL, { ids });
      Object.entries(json?.data || {}).forEach(([id, receipt]) => {
        if (receipt?.details?.error === 'DeviceNotRegistered' && accepted[id]) dead.push(accepted[id]);
      });
    } catch (err) {
      console.error('[push] receipts failed:', err.message);
    }
  }
  await dropTokens(dead);
}

async function pushToDevices(docs, devices) {
  const messages = buildMessages(docs, devices);
  if (!messages.length) return;
  const accepted = await sendMessages(messages);
  if (!Object.keys(accepted).length) return;
  // Best effort: a restart before then loses this check, which is fine.
  setTimeout(() => {
    checkReceipts(accepted).catch((err) => console.error('[push] receipts failed:', err.message));
  }, RECEIPT_DELAY_MS).unref();
}

// Called (not awaited) by createAndEmit for every notification it saves. Never throws.
// Skipped without a DB connection: unit tests stub the models and have none.
async function sendPushForNotifications(docs) {
  try {
    if (mongoose.connection.readyState !== 1 || !docs?.length) return;
    const users = [...new Set(docs.map((d) => String(d.recipient)))];
    const devices = await PushDevice.find({ user: { $in: users } }).select('user token prefs').lean();
    await pushToDevices(docs, devices);
  } catch (err) {
    console.error('[push] failed:', err.message);
  }
}

module.exports = {
  sendPushForNotifications,
  pushToDevices,
  buildMessages,
  sendMessages,
  checkReceipts,
  categoryOf,
  isTypeEnabled,
};
