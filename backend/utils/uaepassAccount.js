// Finds the MySilah account a UAE PASS login belongs to, in the order the UAE PASS assessment checklist asks for
// (Mobile Authentication Implementation Checklist V1.2, Account Linking Scenarios):
// 1. the stored UUID (the linking attribute kept after the first UAE PASS login);
// 2. the stored UAE PASS sub (accounts linked before the UUID was kept);
// 3. the Emirates ID (automatic linking);
// 4. the email.
// Attributes UAE PASS did not return are never searched for.
async function findLinkedAccount(User, { uuid, sub, emiratesId, email }) {
  const queries = [
    uuid && { uaepassUuid: uuid },
    sub && { uaepassSub: sub },
    emiratesId && { emiratesId },
    email && { email: email.toLowerCase() },
  ].filter(Boolean);
  for (const query of queries) {
    const user = await User.findOne(query);
    if (user) return user;
  }
  return null;
}

// Sign-up from a UAE PASS prefill: is this UAE PASS (its sub or its UUID) already on an account?
async function uaepassTaken(User, { uaepassSub, uaepassUuid }) {
  if (uaepassSub && (await User.findOne({ uaepassSub }))) return true;
  if (uaepassUuid && (await User.findOne({ uaepassUuid }))) return true;
  return false;
}

module.exports = { findLinkedAccount, uaepassTaken };
