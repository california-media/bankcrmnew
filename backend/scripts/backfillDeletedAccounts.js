/**
 * One-shot (2026-11-27): accounts deleted before the isDeleted flag had their email renamed to
 * `deleted_<timestamp>_<original>`. This gives each one back its original email and sets isDeleted, so
 * the original email is blocked for sign-in and sign-up like any newly deleted account.
 *
 * If someone has since signed up with the original email, that account is left alone and the deleted one
 * keeps its renamed email (flag set only). Those rows are listed as "conflict".
 *
 * Dry run (default, changes nothing): node backend/scripts/backfillDeletedAccounts.js
 * Apply:                             node backend/scripts/backfillDeletedAccounts.js --apply
 */
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/User');

const RENAMED = /^deleted_(\d+)_(.+)$/;

(async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI);

  const rows = await User.find({ email: { $regex: /^deleted_\d+_/ } }).select('email deactivatedAt isDeleted').lean();
  let restored = 0;
  let conflicts = 0;

  for (const row of rows) {
    const [, stamp, original] = row.email.match(RENAMED);
    const deletedAt = row.deactivatedAt || new Date(Number(stamp));
    const taken = await User.exists({ email: original, _id: { $ne: row._id } });
    const set = taken ? { isDeleted: true, deletedAt } : { isDeleted: true, deletedAt, email: original };

    console.log(`${taken ? 'conflict' : 'restore '}  ${row._id}  ${row.email}${taken ? '' : `  ->  ${original}`}`);
    if (taken) conflicts += 1;
    else restored += 1;
    if (apply) await User.updateOne({ _id: row._id }, { $set: set });
  }

  console.log(`\n${rows.length} deleted accounts: ${restored} email restored, ${conflicts} conflict (flag only).`);
  console.log(apply ? 'Applied.' : 'Dry run: nothing changed. Re-run with --apply to write.');
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
