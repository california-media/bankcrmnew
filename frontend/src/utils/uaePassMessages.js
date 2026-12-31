// What the website says about UAE PASS (backend controllers/uaepass.controller.js).

/** Signing in with UAE PASS: the Emirates ID is on an account that UAE PASS cannot open. Used by Login and Register. */
export const ACCOUNT_ERRORS = {
  emirates_id_used: 'This Emirates ID is already on an account. Log in with email and password, then connect UAE PASS in your profile. If it is not your account, contact support@mysilah.ae',
  account_deleted: 'This account was deleted and cannot be used again. For help, contact support@mysilah.ae',
};

const CONNECT_RESULTS = {
  linked: { type: 'success', text: 'UAE PASS is connected. Next time you can sign in with UAE PASS.' },
  cancelled: { type: 'info', text: 'UAE PASS was cancelled. Nothing was changed.' },
  conflict: { type: 'error', text: 'This UAE PASS is already connected to another account. For help, contact support@mysilah.ae' },
  unverified: { type: 'error', text: 'Your UAE PASS account is not verified yet. Upgrade it in the UAE PASS app, then try again.' },
  error: { type: 'error', text: 'UAE PASS could not be connected. Please try again.' },
};

/** The result of "Connect UAE PASS" (?uaepass= on the profile) as { type, text }, null without one. */
export const connectResult = (code) => {
  if (!code) return null;
  return Object.hasOwn(CONNECT_RESULTS, code) ? CONNECT_RESULTS[code] : CONNECT_RESULTS.error;
};
