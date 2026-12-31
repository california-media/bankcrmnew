const { makeRateLimiter } = require('../utils/rateLimit');
const { networkKey } = require('../utils/inviteMatch');

// Refuses too many attempts on login, OTP and password-reset endpoints (429), so
// passwords and OTP codes can't be guessed and reset emails / WhatsApp OTPs can't
// be used to spam. Counted per network (IPv6 by /64) and, when `account` is given,
// per account (email or phone from the body). In memory, per server process.
//
//   failuresOnly: count only answers 400–499 (a wrong password / code), not successes
//   resetOnSuccess: a successful answer clears the account's count
function limitAttempts({
  windowMs, perIp, perAccount, account, failuresOnly = true, resetOnSuccess = false, now = () => Date.now(),
}) {
  const byNetwork = makeRateLimiter({ windowMs, max: perIp, now });
  const byAccount = perAccount ? makeRateLimiter({ windowMs, max: perAccount, now }) : null;

  return function attemptLimit(req, res, next) {
    const net = networkKey(req.ip) || 'unknown';
    const raw = byAccount && account ? account(req) : null;
    const acc = typeof raw === 'string' && raw.trim() ? raw.trim().toLowerCase() : null;

    const wait = Math.max(byNetwork.waitMs(net), acc ? byAccount.waitMs(acc) : 0);
    if (wait > 0) {
      const minutes = Math.max(1, Math.ceil(wait / 60000));
      res.set('Retry-After', String(Math.ceil(wait / 1000)));
      return res.status(429).json({
        message: `Too many attempts. Please wait ${minutes} minute${minutes === 1 ? '' : 's'} and try again.`,
      });
    }

    const count = () => {
      byNetwork.hit(net);
      if (acc) byAccount.hit(acc);
    };
    if (!failuresOnly) {
      count();
      return next();
    }
    res.on('finish', () => {
      if (res.statusCode >= 400 && res.statusCode < 500) count();
      else if (res.statusCode < 400 && resetOnSuccess && acc) byAccount.clear(acc);
    });
    return next();
  };
}

const MIN = 60 * 1000;
const email = (req) => req.body?.email;
const phone = (req) => req.body?.phone;

// The limits in front of the auth routes (routes/auth.routes.js).
const authLimits = {
  login: limitAttempts({ windowMs: 15 * MIN, perIp: 20, perAccount: 5, account: email, resetOnSuccess: true }),
  verifyOtp: limitAttempts({ windowMs: 15 * MIN, perIp: 20, perAccount: 5, account: phone }),
  sendOtp: [
    limitAttempts({ windowMs: 15 * MIN, perIp: 5, failuresOnly: false }),
    limitAttempts({ windowMs: 60 * MIN, perIp: 1000, perAccount: 5, account: phone, failuresOnly: false }),
  ],
  forgotPassword: [
    limitAttempts({ windowMs: 15 * MIN, perIp: 5, failuresOnly: false }),
    limitAttempts({ windowMs: 60 * MIN, perIp: 1000, perAccount: 3, account: email, failuresOnly: false }),
  ],
  resetPassword: limitAttempts({ windowMs: 15 * MIN, perIp: 10 }),
};

// New agents created by the owner of a small agency: each one sends an email.
const createAgentLimit = limitAttempts({
  windowMs: 60 * MIN, perIp: 100, perAccount: 30, account: (req) => String(req.user._id), failuresOnly: false,
});

module.exports = { limitAttempts, authLimits, createAgentLimit };
