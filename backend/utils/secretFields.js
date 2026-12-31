// Never sent out: with one of these codes (they are in the emails) somebody else could take over the account.
const SECRET_FIELDS = ['password', 'inviteToken', 'inviteTokenExpires', 'resetPasswordToken', 'resetPasswordExpires', 'emailVerifyToken', 'emailVerifyExpires'];
/** For a query: User.find(…).select(WITHOUT_SECRETS). */
const WITHOUT_SECRETS = SECRET_FIELDS.map((field) => `-${field}`).join(' ');

/** A loaded user as plain data, without them. */
const withoutSecrets = (user) => {
  const shown = user.toObject();
  SECRET_FIELDS.forEach((field) => delete shown[field]);
  return shown;
};

module.exports = { WITHOUT_SECRETS, withoutSecrets };
