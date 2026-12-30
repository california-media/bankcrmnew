// One-time: give a fixed id to every salary level of the existing cards, loans and accounts
// (see utils/productLevels). Changes only commissionBrackets[].level; no amount is touched.
// Not required: a product without ids gets them when an agreed amount is opened or saved.
//
//   node scripts/addLevelIds.js          # show what would change (writes nothing)
//   node scripts/addLevelIds.js --apply  # save the ids
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env') });
const mongoose = require('mongoose');
const { PRODUCT_TYPES, productModel, ensureLevelIds } = require('../utils/productLevels');

(async () => {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI);
  for (const type of PRODUCT_TYPES) {
    const products = await productModel(type).find({}).lean();
    const missing = products.filter((p) => (p.commissionBrackets || []).some((b) => !b.level));
    console.log(`${type}: ${products.length} products, ${missing.length} without level ids${apply ? '' : ' (dry run, nothing saved)'}`);
    if (!apply) continue;
    let saved = 0;
    for (const p of missing) {
      const after = await ensureLevelIds(type, p);
      if (after && (after.commissionBrackets || []).every((b) => b.level)) saved += 1;
      else console.log(`  not saved (changed meanwhile, run again): ${p.name}`);
    }
    console.log(`  saved: ${saved}`);
  }
  await mongoose.disconnect();
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
