/* eslint-disable no-console */
// One-off, idempotent: agents' saved "Status Updated" notifications used to end with
// who changed the lead ("… by CreditMarket.ae"). Agents must not see the agency, so
// the name is cut off. Only agents' notifications, and only a name that belongs to an
// agency, admin or employee today; anything else that looks like a name is counted, not changed.
// Run on the server from backend/ (needs MONGO_URI in .env):
//   node scripts/hideNamesInAgentNotifications.js --dry-run
//   node scripts/hideNamesInAgentNotifications.js

const USAGE = `Usage:
  node scripts/hideNamesInAgentNotifications.js [--dry-run]

  --dry-run   count the notifications that would change, write nothing`;

/** The body without " by <name>" at its end, or null when it does not end with a known name. */
function withoutName(body, names) {
  const ending = names.map((n) => ` by ${n}`).filter((e) => body.endsWith(e)).sort((a, b) => b.length - a.length)[0];
  return ending ? body.slice(0, -ending.length) : null;
}

// All DB access goes through the injected models so it can be tested with fakes.
async function runCleanup({ User, Notification, dryRun, log = console.log }) {
  const agents = await User.find({ role: 'agent' }).select('_id').lean();
  const others = await User.find({ role: { $ne: 'agent' } }).select('name email').lean();
  const names = [...new Set(['Staff', ...others.flatMap((u) => [u.name, u.email])].filter(Boolean))];
  const docs = await Notification.find({
    type: 'employee_status_updated',
    recipient: { $in: agents.map((a) => a._id) },
    body: / by /,
  }).select('body').lean();

  const ops = [];
  let unknown = 0;
  docs.forEach((d) => {
    const body = withoutName(d.body, names);
    if (body === null) { unknown += 1; return; }
    // The body in the filter: never overwrite one that changed meanwhile.
    ops.push({ updateOne: { filter: { _id: d._id, body: d.body }, update: { $set: { body } }, timestamps: false } });
  });
  log(`${dryRun ? '[DRY RUN] ' : ''}${ops.length} notification(s) end with a name; ${unknown} contain " by " with no known name (left alone)`);
  if (dryRun || !ops.length) return { found: ops.length, updated: 0, unknown };
  const r = await Notification.bulkWrite(ops, { ordered: false });
  log(`Cleaned ${r.modifiedCount}`);
  return { found: ops.length, updated: r.modifiedCount, unknown };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) { console.log(USAGE); return 0; }
  const bad = args.filter((a) => a !== '--dry-run');
  if (bad.length) { console.error(`Unknown argument: ${bad.join(', ')}\n\n${USAGE}`); return 1; }
  require('dotenv').config();
  if (!process.env.MONGO_URI) { console.error('MONGO_URI is not set (check .env)'); return 1; }
  const mongoose = require('mongoose');
  let code = 0;
  try {
    await mongoose.connect(process.env.MONGO_URI, { autoIndex: false, autoCreate: false });
    await runCleanup({ User: require('../models/User'), Notification: require('../models/Notification'), dryRun: args.includes('--dry-run') });
  } catch (e) {
    console.error('Error:', e.message);
    code = 1;
  } finally {
    await mongoose.disconnect();
  }
  return code;
}

module.exports = { runCleanup, withoutName };

if (require.main === module) main().then((code) => { process.exitCode = code; });
