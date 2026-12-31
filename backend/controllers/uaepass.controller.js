const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const User = require('../models/User');
const UaepassExchange = require('../models/UaepassExchange');
const { signAuthToken, generateReferralCode } = require('../utils/token');
const { canSignIn, inactiveMessage, DEACTIVATED_MESSAGE } = require('../utils/superAgent');
const { sendPartnerWelcome } = require('../services/partnerWelcome.service');
const coins = require('../services/coins.service');
const { inviteStateOf, inviterFor } = require('../utils/uaepassInvite');
const { accountStateOf, signupPrefill } = require('../utils/uaepassSignup');
const { onDeviceStateOf, appClientStateOf, acrValuesFor, clientFor } = require('../utils/uaepassChannel');
const { findLinkedAccount, emiratesIdOwner } = require('../utils/uaepassAccount');
const {
  isAllowedAppRedirect,
  safeWebOrigin,
  appRedirectUrl,
  isValidChallenge,
  isValidVerifier,
  pkceMatches,
} = require('../utils/appRedirect');
const { sanitize, safeUser } = require('./auth.controller');

const FRONTEND_URL = process.env.CLIENT_URL             || 'http://localhost:5173';

const EXCHANGE_TTL_MS  = 120 * 1000;
const EXCHANGE_EXPIRED = 'Sign-in link expired, please try again';

// `payload` is what `state` signs: it picks the client (website or mobile) and the login (web, or the UAE PASS
// app on the same phone for the app's ?on_device=1), utils/uaepassChannel.js. The callback uses the same client.
// The UAE PASS host comes with the client too: the mobile client can be on staging while the website is live.
const buildAuthUrl = (state, payload) => {
  const { clientId, redirectUri, baseUrl } = clientFor(payload);
  const params = new URLSearchParams({
    response_type: 'code',
    client_id: clientId,
    scope: 'urn:uae:digitalid:profile:general urn:uae:digitalid:profile',
    redirect_uri: redirectUri,
    state,
    acr_values: acrValuesFor(payload),
  });
  return `${baseUrl}/authorize?${params.toString()}`;
};

// Only CLIENT_URL's origin (or one listed in UAEPASS_WEB_ORIGINS) may receive the token.
const getFrontendUrl = (req) =>
  safeWebOrigin(req.headers.referer || req.headers.referrer || req.headers.origin, FRONTEND_URL);

// App fields for the signed state: ?app_redirect= (must match UAEPASS_APP_REDIRECTS) together
// with its PKCE ?code_challenge= (S256). Without a valid challenge the app_redirect is ignored,
// so the request runs the web flow. Returns {} for the web flow.
// ?on_device=1 (the UAE PASS app is on the phone) and the mobile client choice are kept for app flows only.
const getAppState = (req) => {
  const { app_redirect: target, code_challenge: challenge } = req.query;
  if (!isAllowedAppRedirect(target) || !isValidChallenge(challenge)) return {};
  return { app_redirect: target, code_challenge: challenge, ...onDeviceStateOf(req.query), ...appClientStateOf() };
};

// app_redirect from a verified (signed) state payload, re-checked against the allowlist.
// Never an app redirect without a PKCE challenge in the same state.
const appRedirectOf = (payload) => {
  const target = payload && payload.app_redirect;
  return isAllowedAppRedirect(target) && isValidChallenge(payload.code_challenge) ? target : null;
};

// The end of the website's "Connect UAE PASS": back on the profile it was started from. `result`: linked, conflict
// (this UAE PASS is on another account), cancelled, unverified or error.
const linkResultUrl = (origin, payload, result) => `${origin}/${payload.role || 'agent'}/profile?uaepass=${result}`;
// The website's "Connect" when it took longer than the state is valid (10 minutes). Nothing is connected: only the way
// back to the profile is taken from it. Null for everything else, also for a state that we did not sign.
const lateWebLink = (state) => {
  try {
    const payload = jwt.verify(state, process.env.JWT_SECRET, { ignoreExpiration: true });
    return payload.action === 'link' && payload.exp * 1000 <= Date.now() && !appRedirectOf(payload) ? payload : null;
  } catch { return null; }
};
const isCancelled = (error) => /cancel|access_denied/i.test(String(error));

const getReturnPage = (req) => {
  try {
    const referer = req.headers.referer || req.headers.referrer || '';
    const path = new URL(referer).pathname;
    if (path.includes('login')) return 'login';
  } catch {}
  return 'register';
};

/**
 * GET /api/auth/uaepass/init
 * Redirects to UAE Pass authorization page (login / new-user flow).
 */
exports.init = (req, res) => {
  const frontendUrl = getFrontendUrl(req);
  const returnPage  = getReturnPage(req);
  // ?ref= (an agent's invite code, from an invite link) rides in the signed state to the new-account step, and so
  // does ?account=super_agent (the app's Super Referral Partner sign-up: always the prefill, utils/uaepassSignup).
  const payload = {
    ctx: 'uaepass', frontendUrl, returnPage, ...getAppState(req), ...inviteStateOf(req.query), ...accountStateOf(req.query),
  };
  const state = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '10m' });
  res.redirect(buildAuthUrl(state, payload));
};

/**
 * GET /api/auth/uaepass/link-init  (protected — must be logged in)
 * Starts UAE Pass OAuth to link to the current authenticated account.
 * Covers scenarios 1.1.2, 1.1.3, 1.2.2, 1.2.3 (manual linking).
 */
exports.linkInit = (req, res) => {
  const frontendUrl = getFrontendUrl(req);
  const payload = { ctx: 'uaepass', action: 'link', userId: req.user._id.toString(), role: req.user.role, frontendUrl };
  const state = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '10m' });
  res.redirect(buildAuthUrl(state, payload));
};

/**
 * GET /api/auth/uaepass/link-url  (protected)
 * Same as link-init but returns { url } as JSON, so the mobile app can open it.
 * ?app_redirect= (allowlisted) + ?code_challenge= (PKCE S256) send the result back to the app.
 */
exports.linkUrl = (req, res) => {
  try {
    const payload = {
      ctx: 'uaepass',
      action: 'link',
      userId: req.user._id.toString(),
      role: req.user.role,
      frontendUrl: getFrontendUrl(req),
      ...getAppState(req),
    };
    const state = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: '10m' });
    res.json({ url: buildAuthUrl(state, payload) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/uaepass/exchange  (public)
 * Body { code, code_verifier }. Swaps the single-use code from the app redirect for
 * the login response { token, user }, or { prefill } for a new user without email.
 * code_verifier must hash (S256) to the code_challenge the app sent to init / link-url.
 */
exports.exchange = async (req, res) => {
  try {
    const { code, code_verifier: verifier } = req.body || {};
    if (typeof code !== 'string' || !/^[0-9a-f]{32}$/.test(code) || !isValidVerifier(verifier)) {
      return res.status(400).json({ message: EXCHANGE_EXPIRED });
    }
    // Consume first: a wrong verifier still burns the code, so verifiers can't be brute-forced.
    const entry = await UaepassExchange.findOneAndDelete({ code, expiresAt: { $gt: new Date() } });
    if (!entry || !pkceMatches(verifier, entry.challenge)) {
      return res.status(400).json({ message: EXCHANGE_EXPIRED });
    }

    if (!entry.token) {
      if (!entry.prefill) return res.status(400).json({ message: EXCHANGE_EXPIRED });
      return res.json({ prefill: entry.prefill });
    }

    let decoded;
    try {
      decoded = jwt.verify(entry.token, process.env.JWT_SECRET);
    } catch {
      return res.status(400).json({ message: EXCHANGE_EXPIRED });
    }
    const user = await User.findById(decoded.id);
    if (!user) return res.status(400).json({ message: EXCHANGE_EXPIRED });
    if (!canSignIn(user)) return res.status(403).json({ message: inactiveMessage(user) });
    const full = await safeUser(user._id);
    if (!full) return res.status(400).json({ message: EXCHANGE_EXPIRED });
    res.json({ token: entry.token, user: sanitize(full) });
  } catch (err) {
    res.status(500).json({ message: err.message });
  }
};

/**
 * POST /api/auth/uaepass/unlink  (protected)
 * Removes UAE Pass link from the authenticated account.
 * Requires the account to have a password set so login is still possible.
 */
exports.unlink = async (req, res) => {
  try {
    const user = await User.findById(req.user._id);
    if (!user) return res.status(404).json({ message: 'User not found' });
    if (!user.uaepassSub) return res.status(400).json({ message: 'UAE Pass not linked to this account' });
    if (!user.password) {
      return res.status(400).json({
        message: 'Set a password before unlinking UAE Pass — otherwise you will be locked out',
      });
    }
    await User.findByIdAndUpdate(user._id, { $unset: { uaepassSub: '' } });
    res.json({ success: true });
  } catch (err) {
    console.error('[UAE Pass unlink]', err.message);
    res.status(500).json({ message: 'Server error' });
  }
};

/**
 * GET /api/auth/uaepass/callback
 * Handles redirect from UAE Pass.
 * Detects login vs manual-link flow via the signed state payload.
 *
 * Auto-link priority (login flow): stored UUID → uaepassSub → emiratesId with phone or email → email (utils/uaepassAccount.js)
 */
exports.callback = async (req, res) => {
  const { code, state, error, error_description } = req.query;

  // Every outcome goes through finish(): when the verified state carries an
  // allowlisted app_redirect, the app gets appRedirectUrl(app_redirect, appParams);
  // otherwise the website gets webUrl, exactly as before.
  const finish = (payload, webUrl, appParams) => {
    const appRedirect = appRedirectOf(payload);
    return res.redirect(appRedirect ? appRedirectUrl(appRedirect, appParams) : webUrl);
  };

  // Outcomes carrying a secret (login token / register prefill): the website gets webUrl
  // (unchanged, secret in the URL); the app gets only a single-use code. The secret stays
  // server-side, bound to the state's PKCE challenge, until POST /uaepass/exchange.
  const finishWithExchange = async (payload, secret, webUrl) => {
    if (appRedirectOf(payload)) {
      const exchangeCode = crypto.randomBytes(16).toString('hex');
      await UaepassExchange.create({
        code: exchangeCode,
        ...secret,
        challenge: payload.code_challenge,
        expiresAt: new Date(Date.now() + EXCHANGE_TTL_MS),
      });
      return finish(payload, null, { code: exchangeCode });
    }
    return finish(payload, webUrl, null);
  };

  // Resolve origin + returnPage from state even on error.
  // payload is only set when the state verifies, so an unsigned app_redirect is never used.
  const resolveState = (s) => {
    try {
      const payload = jwt.verify(s, process.env.JWT_SECRET);
      return {
        origin: payload.frontendUrl ? safeWebOrigin(payload.frontendUrl, FRONTEND_URL) : FRONTEND_URL,
        returnPage: payload.returnPage || 'register',
        payload,
      };
    } catch { return { origin: FRONTEND_URL, returnPage: 'register', payload: null }; }
  };
  const { origin: errorOrigin, returnPage: errorReturnPage, payload: verifiedState } = state
    ? resolveState(state)
    : { origin: FRONTEND_URL, returnPage: 'register', payload: null };
  const isLinkAction = verifiedState?.action === 'link';
  const late = lateWebLink(state);
  if (late) return finish(null, linkResultUrl(safeWebOrigin(late.frontendUrl, FRONTEND_URL), late, 'error'));

  if (error) {
    // Only the error code: UAE PASS API data is not logged (UAE PASS assessment checklist).
    console.log('[UAE Pass callback] error:', error);
    let frontendError = error;
    if (error === 'cancelledOnApp') {
      const desc = (error_description || '').toLowerCase();
      if (desc.includes('web') || (desc.includes('cancel') && desc.includes('web'))) {
        frontendError = 'cancelledOnWeb';
      }
    }
    return finish(
      verifiedState,
      isLinkAction
        ? linkResultUrl(errorOrigin, verifiedState, isCancelled(error) ? 'cancelled' : 'error')
        : `${errorOrigin}/${errorReturnPage}?uaepass_error=${encodeURIComponent(frontendError)}`,
      { uaepass_error: frontendError }
    );
  }
  if (!code || !state) {
    return finish(
      verifiedState,
      isLinkAction ? linkResultUrl(errorOrigin, verifiedState, 'error') : `${FRONTEND_URL}/register?uaepass_error=missing_params`,
      { uaepass_error: 'missing_params' }
    );
  }

  let statePayload;
  let frontendUrl = FRONTEND_URL;
  try {
    statePayload = jwt.verify(state, process.env.JWT_SECRET);
    if (statePayload.frontendUrl) frontendUrl = safeWebOrigin(statePayload.frontendUrl, FRONTEND_URL);
  } catch {
    // Unverifiable state: never trust its app_redirect — web only.
    return finish(null, `${FRONTEND_URL}/register?uaepass_error=invalid_state`, { uaepass_error: 'invalid_state' });
  }

  try {
    // Exchange authorization code for access token, with the client the authorize URL used.
    const { clientId: CLIENT_ID, clientSecret: CLIENT_SECRET, redirectUri: REDIRECT_URI, baseUrl: BASE_URL } = clientFor(statePayload);
    const credentials = Buffer.from(`${CLIENT_ID}:${CLIENT_SECRET}`).toString('base64');
    // Old x-www-form-urlencoded version (kept for quick revert if multipart doesn't work):
    // const tokenRes = await fetch(`${BASE_URL}/token`, {
    //   method: 'POST',
    //   headers: {
    //     'Content-Type': 'application/x-www-form-urlencoded',
    //     Authorization: `Basic ${credentials}`,
    //   },
    //   body: new URLSearchParams({
    //     grant_type: 'authorization_code',
    //     code,
    //     redirect_uri: REDIRECT_URI,
    //   }).toString(),
    // });
    const tokenForm = new FormData();
    tokenForm.append('grant_type', 'authorization_code');
    tokenForm.append('code', code);
    tokenForm.append('redirect_uri', REDIRECT_URI);
    const tokenReq = new Request(`${BASE_URL}/token`, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${credentials}`,
      },
      body: tokenForm,
    });
    const tokenRes = await fetch(tokenReq);

    if (!tokenRes.ok) {
      // The status and UAE PASS's error code only, never the response itself.
      const errCode = await tokenRes.json().then((b) => b && b.error, () => null);
      console.error('[UAE Pass] token exchange failed — status:', tokenRes.status, '| error:', errCode || 'unknown');
      return finish(
        statePayload,
        isLinkAction ? linkResultUrl(frontendUrl, statePayload, 'error') : `${frontendUrl}/register?uaepass_error=token_failed`,
        isLinkAction ? { uaepass: 'error' } : { uaepass_error: 'token_failed' }
      );
    }

    const { access_token } = await tokenRes.json();

    // Fetch user profile
    const infoRes = await fetch(`${BASE_URL}/userinfo`, {
      headers: { Authorization: `Bearer ${access_token}` },
    });

    if (!infoRes.ok) {
      return finish(
        statePayload,
        isLinkAction ? linkResultUrl(frontendUrl, statePayload, 'error') : `${frontendUrl}/register?uaepass_error=userinfo_failed`,
        isLinkAction ? { uaepass: 'error' } : { uaepass_error: 'userinfo_failed' }
      );
    }

    const info = await infoRes.json();
    // Never log the profile itself: it carries Emirates ID, mobile, email and names.
    console.log('[UAE Pass] userinfo received, userType:', info.userType || 'unknown');

    const userType   = info.userType || '';
    if (userType === 'SOP1') {
      return finish(
        statePayload,
        isLinkAction ? linkResultUrl(frontendUrl, statePayload, 'unverified') : `${errorOrigin}/${errorReturnPage}?uaepass_error=unverified_user`,
        { uaepass_error: 'unverified_user' }
      );
    }

    const sub        = info.sub;
    const uuid       = info.uuid || null;
    const name       = info.fullnameEN || `${info.firstnameEN || ''} ${info.lastnameEN || ''}`.trim() || '';
    const email      = info.email      || null;
    const phone      = info.mobile     || null;
    const emiratesId = info.idn || info.nationalId || info.national_id || null;
    const nationality= info.nationalityEN || null;
    const title      = info.titleEN    || null;

    // ── MANUAL LINK FLOW (scenarios 1.1.2, 1.1.3, 1.2.2, 1.2.3) ─────────────
    if (isLinkAction) {
      const targetUser = await User.findById(statePayload.userId);
      if (!canSignIn(targetUser)) return finish(statePayload, linkResultUrl(frontendUrl, statePayload, 'error'), { uaepass: 'error' });

      // Conflict: this UAE PASS (its sub or its UUID) is already on a different account. An Emirates ID that is only
      // typed there proves nothing and does not stop its real owner.
      const others = { _id: { $ne: targetUser._id } };
      const onAnother = async () => (await User.findOne({ uaepassSub: sub, ...others })) || (uuid && (await User.findOne({ uaepassUuid: uuid, ...others })));
      const conflict = () => finish(statePayload, linkResultUrl(frontendUrl, statePayload, 'conflict'), { uaepass: 'conflict' });
      if (await onAnother()) return conflict();

      const updates = { uaepassSub: sub, uaepassUuid: uuid };
      if (name        && name !== targetUser.name)                    updates.name         = name;
      if (phone       && phone !== targetUser.phone)                  updates.phone        = phone;
      if (emiratesId  && emiratesId !== targetUser.emiratesId)        updates.emiratesId   = emiratesId;
      if (nationality && nationality !== targetUser.nationality)      updates.nationality  = nationality;
      if (title       && title !== targetUser.uaepassTitle)           updates.uaepassTitle = title;
      const before = Object.fromEntries(Object.keys(updates).map((field) => [field, targetUser[field] ?? null]));
      await User.findByIdAndUpdate(targetUser._id, { $set: updates });
      // Another account connected the same UAE PASS at the same moment: this one is put back as it was.
      if (await onAnother()) {
        await User.findByIdAndUpdate(targetUser._id, { $set: before });
        return conflict();
      }
      return finish(statePayload, linkResultUrl(frontendUrl, statePayload, 'linked'), { uaepass: 'linked' });
    }

    // ── LOGIN FLOW (scenarios 1.1.1, 1.2.1, 1.3.1) ───────────────────────────
    // Auto-link priority: stored UUID → UAE PASS sub → Emirates ID with the same phone or email → email (scenarios
    // 1.1.1, 1.1.3; UAE PASS assessment checklist, Account Linking Scenarios).
    let agent = await findLinkedAccount(User, { uuid, sub, emiratesId, email, phone });

    if (agent) {
      // Deleted / deactivated / not-yet-approved accounts must not get in via UAE Pass either.
      if (!canSignIn(agent)) {
        const code = agent.isDeleted
          ? 'account_deleted'
          : inactiveMessage(agent) === DEACTIVATED_MESSAGE ? 'account_deactivated' : 'account_not_active';
        return finish(statePayload, `${errorOrigin}/${errorReturnPage}?uaepass_error=${code}`, { uaepass_error: code });
      }
      const updates = {};
      if (!agent.uaepassSub)                                          updates.uaepassSub   = sub;
      if (uuid        && uuid !== agent.uaepassUuid)                  updates.uaepassUuid  = uuid;
      if (name        && name !== agent.name)                         updates.name         = name;
      if (phone       && phone !== agent.phone)                       updates.phone        = phone;
      if (emiratesId  && emiratesId !== agent.emiratesId)             updates.emiratesId   = emiratesId;
      if (nationality && nationality !== agent.nationality)           updates.nationality  = nationality;
      if (title       && title !== agent.uaepassTitle)                updates.uaepassTitle = title;
      if (Object.keys(updates).length) await User.findByIdAndUpdate(agent._id, { $set: updates });
      const token = signAuthToken(agent);
      return await finishWithExchange(statePayload, { token }, `${frontendUrl}/auth/uaepass/callback?token=${token}`);
    }

    // The Emirates ID is on an account, but nothing else shows that it is this person's: no way in, and no second
    // account. They sign in with email and password and connect UAE PASS in the profile.
    const owner = await emiratesIdOwner(User, emiratesId);
    if (owner) {
      const [code, page] = owner.isDeleted ? ['account_deleted', errorReturnPage] : ['emirates_id_used', 'login'];
      return finish(statePayload, `${errorOrigin}/${page}?uaepass_error=${code}`, { uaepass_error: code });
    }

    // New user — no email from UAE Pass (or a Super Referral Partner sign-up) → prefill register form
    const prefillClaims = signupPrefill(statePayload, { name, phone, emiratesId, nationality, sub, uuid, email, title });
    if (prefillClaims) {
      const prefill = jwt.sign(prefillClaims, process.env.JWT_SECRET, { expiresIn: '30m' });
      return await finishWithExchange(statePayload, { prefill }, `${frontendUrl}/register?uaepass_prefill=${prefill}`);
    }

    // Create new agent directly (scenarios 1.2.1, 1.3.1)
    let refCode;
    while (true) {
      refCode = generateReferralCode();
      if (!(await User.findOne({ referralCode: refCode }))) break;
    }

    // Came from an agent's invite link: link the new account to that agent (invite reward below).
    const referredBy = await inviterFor(statePayload, User);

    agent = await User.create({
      name,
      email: email.toLowerCase(),
      phone,
      role: 'agent',
      referralCode: refCode,
      isActive: true,
      ...(referredBy ? { referredBy } : {}),
      uaepassSub: sub,
      ...(uuid         ? { uaepassUuid: uuid } : {}),
      ...(emiratesId   ? { emiratesId }        : {}),
      ...(nationality  ? { nationality }        : {}),
      ...(title        ? { uaepassTitle: title } : {}),
    });
    sendPartnerWelcome(agent).catch(() => {});
    // UAE PASS has verified the person and the account is active at once (no email to confirm), so the invite
    // reward for both sides is paid now. awardInvite does nothing without referredBy and never throws.
    coins.awardInvite(agent).catch(() => {});

    const token = signAuthToken(agent);
    return await finishWithExchange(statePayload, { token }, `${frontendUrl}/auth/uaepass/callback?token=${token}`);
  } catch (err) {
    console.error('[UAE Pass callback]', err.message);
    return finish(
      statePayload,
      isLinkAction ? linkResultUrl(frontendUrl, statePayload, 'error') : `${frontendUrl}/register?uaepass_error=server_error`,
      isLinkAction ? { uaepass: 'error' } : { uaepass_error: 'server_error' }
    );
  }
};
