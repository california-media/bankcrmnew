// One-time: give every existing bank a short, unique code for referral links (?bank=ENBD).
// Banks with no code get one from their name; when two banks share a code, the older bank keeps it
// and the other gets a number (RAK -> RAK2). Valid, unique codes are left alone.
//
//   node scripts/backfillBankCodes.js          # show what would change (writes nothing)
//   node scripts/backfillBankCodes.js --apply  # save the changes
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const Bank = require('../models/Bank');
const { planBankCodes } = require('../utils/bankCode');

(async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI);
  const banks = await Bank.find({}, '_id name code createdAt').lean();
  const changes = planBankCodes(banks);

  console.log(`${banks.length} banks, ${changes.length} to change${apply ? '' : ' (dry run, nothing saved)'}`);
  changes.forEach((c) => console.log(`  ${c.name}: ${JSON.stringify(c.from)} -> ${c.to}`));

  if (apply) {
    for (const c of changes) {
      await Bank.updateOne({ _id: c._id }, { $set: { code: c.to } });
    }
    console.log('Saved.');
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
