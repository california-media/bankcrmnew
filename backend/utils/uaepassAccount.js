// Finds the MySilah account a UAE PASS login belongs to, in the order the UAE PASS assessment checklist asks for
// (Mobile Authentication Implementation Checklist V1.2, Account Linking Scenarios):
// 1. the stored UUID (the linking attribute kept after the first UAE PASS login);
// 2. the stored UAE PASS sub (accounts linked before the UUID was kept);
// 3. the Emirates ID together with the same mobile number or email (automatic linking). Never the Emirates ID alone:
//    anyone can type any Emirates ID at sign-up, and its real owner would then be signed in to that account. The
//    mobile number counts for agents only: they verify it at sign-up and cannot change it, other roles type both;
// 4. the email.
// Attributes UAE PASS did not return are never searched for.
async function findLinkedAccount(User, { uuid, sub, emiratesId, email, phone }) {
  const byUaepassId = (uuid && (await User.findOne({ uaepassUuid: uuid }))) || (sub && (await User.findOne({ uaepassSub: sub })));
  if (byUaepassId) return byUaepassId;

  const mail = email ? email.toLowerCase() : null;
  const mobile = mobileEnd(phone);
  const samePerson = (user) => (mobile && user.role === 'agent' && mobileEnd(user.phone) === mobile) || (mail && user.email === mail);
  return (await withEmiratesId(User, emiratesId)).find(samePerson)
    || (mail && (await User.findOne({ email: mail })))
    || null;
}

// 0501234567, 971501234567 and +971 50 123 4567 are the same mobile number.
const mobileEnd = (phone) => {
  const digits = String(phone || '').replace(/\D/g, '');
  return digits.length >= 9 ? digits.slice(-9) : null;
};

// The accounts with this Emirates ID, however it was typed: 784199012345671 or 784-1990-1234567-1. Deleted ones last.
async function withEmiratesId(User, emiratesId, exceptId) {
  const digits = String(emiratesId || '').replace(/\D/g, '');
  if (!digits) return [];
  const users = await User.find({
    emiratesId: new RegExp(`^\\D*${digits.split('').join('\\D*')}\\D*$`),
    ...(exceptId ? { _id: { $ne: exceptId } } : {}),
  });
  return [...users].sort((a, b) => Number(!!a.isDeleted) - Number(!!b.isDeleted));
}

/** The account this Emirates ID is already on, or null. `exceptId`: the person's own account. */
async function emiratesIdOwner(User, emiratesId, exceptId) {
  return (await withEmiratesId(User, emiratesId, exceptId))[0] || null;
}

/** Whether two Emirates IDs are the same, dashes and spaces aside. */
const sameEmiratesId = (a, b) => String(a || '').replace(/\D/g, '') === String(b || '').replace(/\D/g, '');

// Sign-up from a UAE PASS prefill: is this UAE PASS (its sub or its UUID) already on an account?
async function uaepassTaken(User, { uaepassSub, uaepassUuid }) {
  if (uaepassSub && (await User.findOne({ uaepassSub }))) return true;
  if (uaepassUuid && (await User.findOne({ uaepassUuid }))) return true;
  return false;
}

module.exports = { findLinkedAccount, uaepassTaken, emiratesIdOwner, sameEmiratesId };
